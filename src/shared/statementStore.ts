// The statements at the games this page has open (#189), as the server last told them, and the
// player's own writes that have not been answered. Kept in memory only, for the player the
// browser holds: never in storage, an address or a log, and gone on a reload. Filled by the game
// request every page already makes (see `gameApi.getGame`) and by the answers to the player's own
// writes; a page shows them through the hooks below and carries nothing itself.
//
// It outlives the page that shows it on purpose: a write whose answer never came is still unknown
// after the player has left the game and come back, and so is its request, to be sent again.
// It does not outlive the session: everything here is dropped when the browser changes hands.
import { useSyncExternalStore } from 'react';
import { listenForStatements, statementOrder, type Statements, type StatementWrite } from './gameApi';
import { listenForSessionChange, loadIdentity, storedIs } from './identity';

/** A write of the player's own that is on its way (`unanswered: false`) or whose answer never came. */
export type OwnWrite = StatementWrite & { unanswered: boolean; retried: boolean };

interface Entry {
  statements: Statements | null;
  /** `statements` as text, to tell a change from a repeat. */
  text: string;
  /** The order of the request whose answer `statements` is. */
  order: number;
  write: OwnWrite | null;
  /**
   * Something else stood after a write went unanswered: nobody can tell whether it was ever shown.
   * Kept until the player has read it.
   */
  cannotTell: boolean;
  /** Counts the writes that turned out to have arrived: an editor opened before one closes with it. */
  arrivals: number;
}
/** What a page reads of the player's own writes at a game. */
export interface OwnWrites {
  write: OwnWrite | null;
  cannotTell: boolean;
  arrivals: number;
}

const known = new Map<string, Entry>();
const listeners = new Set<() => void>();
const key = (credential: string, gameId: string) => `${credential} ${gameId}`;
const changed = () => listeners.forEach((listener) => listener());

/** Only the signed-in player's: anything kept for another credential goes, whoever asks. */
function entryFor(credential: string, gameId: string, make: boolean): Entry | null {
  for (const k of known.keys()) if (!k.startsWith(`${credential} `)) known.delete(k);
  if (!storedIs(credential)) {
    known.clear();
    return null;
  }
  let entry = known.get(key(credential, gameId)) ?? null;
  if (!entry && make) {
    entry = { statements: null, text: '', order: 0, write: null, cannotTell: false, arrivals: 0 };
    known.set(key(credential, gameId), entry);
  }
  return entry;
}

/**
 * What the server said, in answer to the request of this `order`.
 *
 * Answers can arrive out of order, and an older one must not undo a newer one (a read that was
 * on its way when a clear was answered would bring the text back on screen). The two halves of
 * an answer are judged each by what can be known about it:
 *
 * - the player's own statement by its version, which only ever grows: a lower one is older,
 *   whenever it was asked for, and a higher one is newer, whenever it was asked for;
 * - what the others say by the order the requests were made in, since nothing else is known
 *   about another author (no version, no time, by decision 0005).
 *
 * So an answer with a lower own version is dropped whole. One to an earlier request that brings
 * a higher own version (a write begun before a poll, answered after it) gives the player's own
 * half and keeps the others' as shown. One to an earlier request that brings nothing newer is
 * dropped. Anything else replaces what is shown.
 *
 * An unchanged answer changes nothing, so a poll that brings nothing new redraws and announces
 * nothing. A changed one also settles a write that went unanswered: once the player's version
 * has moved past the one it was written against, it either holds that write or something else.
 */
export function tellStatements(credential: string, gameId: string, statements: Statements, order: number = statementOrder()): void {
  const entry = entryFor(credential, gameId, true);
  if (!entry) return;
  const shown = entry.statements;
  if (shown) {
    if (statements.you.version < shown.you.version) return;
    if (order < entry.order) {
      // At most newer about the player, older about the rest: only the player's half is taken. `canClear` goes with the player's own text.
      statements = { ...shown, you: statements.you, canClear: statements.canClear };
    } else entry.order = order;
  } else entry.order = order;
  const text = JSON.stringify(statements);
  if (entry.text === text) return;
  entry.statements = statements;
  entry.text = text;
  const write = entry.write;
  if (write?.unanswered && statements.you.version > write.expectedVersion) {
    const arrived = statements.you.version === write.expectedVersion + 1 && (write.op === 'clear' ? statements.you.text === null : statements.you.text === write.text);
    entry.write = null;
    if (arrived) entry.arrivals += 1;
    else entry.cannotTell = true;
  }
  changed();
}

/**
 * Take a write as the one in hand. False, and nothing taken, if another is on its way or
 * unanswered: one at a time, however fast the presses come. A retry is the same request again.
 */
export function beginWrite(credential: string, gameId: string, write: StatementWrite, retried: boolean): boolean {
  const entry = entryFor(credential, gameId, true);
  if (!entry) return false;
  const held = entry.write;
  if (held && !(held.unanswered && retried && held.requestId === write.requestId)) return false;
  entry.write = { ...write, unanswered: false, retried };
  changed();
  return true;
}

/** The write in hand got an answer (of any kind). `arrived`: it was saved, so an editor open for it closes. */
export function writeAnswered(credential: string, gameId: string, requestId: string, arrived: boolean): void {
  const entry = entryFor(credential, gameId, false);
  if (!entry || entry.write?.requestId !== requestId) return;
  entry.write = null;
  if (arrived) entry.arrivals += 1;
  changed();
}

/**
 * The write in hand was sent again after going unanswered, and refused because something else
 * stands now: nobody can tell whether the first sending was ever shown. Said here, not on the
 * page, so it is still there to read if the player had left the game when the refusal came.
 */
export function writeCannotBeTold(credential: string, gameId: string, requestId: string): void {
  const entry = entryFor(credential, gameId, false);
  if (!entry || entry.write?.requestId !== requestId) return;
  entry.write = null;
  entry.cannotTell = true;
  changed();
}

/** The write in hand got no answer: it stays, with its request, until that is known. */
export function writeUnanswered(credential: string, gameId: string, requestId: string): void {
  const entry = entryFor(credential, gameId, false);
  if (!entry || entry.write?.requestId !== requestId) return;
  entry.write = { ...entry.write, unanswered: true };
  // What is already shown may settle it at once.
  const shown = entry.statements;
  if (shown && shown.you.version > entry.write.expectedVersion) {
    const write = entry.write;
    const arrived = shown.you.version === write.expectedVersion + 1 && (write.op === 'clear' ? shown.you.text === null : shown.you.text === write.text);
    entry.write = null;
    if (arrived) entry.arrivals += 1;
    else entry.cannotTell = true;
  }
  changed();
}

/** The player has read that nobody can tell. */
export function acknowledgeCannotTell(credential: string, gameId: string): void {
  const entry = entryFor(credential, gameId, false);
  if (!entry?.cannotTell) return;
  entry.cannotTell = false;
  changed();
}

/** Forget everything: when the browser changes hands, and between tests. */
export function forgetStatements(): void {
  known.clear();
  changed();
}

listenForStatements(tellStatements);
// This tab logged out, or another player entered here: what is kept for anyone but the player
// now stored goes at once, also if the same player enters again before anything is asked.
listenForSessionChange(() => {
  const now = loadIdentity()?.credential;
  let dropped = false;
  for (const k of known.keys()) if (now === undefined || !k.startsWith(`${now} `)) dropped = known.delete(k) || dropped;
  if (dropped) changed();
});
// Another tab logged out, or another player entered there: nothing kept here is theirs.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    // The identity changed (or all storage was cleared). Other keys are not the session's.
    if (event.key === null || event.key === 'friendlygames.identity') forgetStatements();
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const current = (credential: string, gameId: string) => (storedIs(credential) ? (known.get(key(credential, gameId)) ?? null) : null);

/** The statements at one game for one player, or null until the server has told them. */
export function useStatementsOf(credential: string, gameId: string): Statements | null {
  return useSyncExternalStore(subscribe, () => current(credential, gameId)?.statements ?? null);
}

const NONE: OwnWrites = { write: null, cannotTell: false, arrivals: 0 };
const snapshots = new WeakMap<Entry, OwnWrites>();
/** The player's own writes at one game: the one in hand, and what became of an unanswered one. */
export function useOwnWrites(credential: string, gameId: string): OwnWrites {
  return useSyncExternalStore(subscribe, () => {
    const entry = current(credential, gameId);
    if (!entry) return NONE;
    const last = snapshots.get(entry);
    if (last && last.write === entry.write && last.cannotTell === entry.cannotTell && last.arrivals === entry.arrivals) return last;
    const next = { write: entry.write, cannotTell: entry.cannotTell, arrivals: entry.arrivals };
    snapshots.set(entry, next);
    return next;
  });
}
