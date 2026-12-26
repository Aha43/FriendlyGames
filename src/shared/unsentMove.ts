// What is remembered about a chess move that was held back and never sent (#191).
//
// While a move waits its five seconds, nothing about it exists anywhere but on the page. If
// the page is left, hidden, reloaded or closed in that time, the move is not sent, and the
// player is told so when they are back at the game: by name, until they dismiss it.
//
// Only that notice is kept, and only the least it needs: the move's name as shown ("Qd4"),
// which game, which player, and why. Never the action, a request ID or a credential: nothing
// here can send the move, and the page never tries to make it again.
//
// It belongs to one session: the player as signed in when the move was held. Another player
// in this browser, the same player signed in again, and a logout here or in another tab all
// end it. To tell, the note carries a short fingerprint of the session's credential (32 bits
// of a hash, from which the credential cannot be recovered) and is only ever read against
// the credential this browser holds now. The credential itself is never written here.
//
// It is kept in the tab's session storage, so it is there after an ordinary return to the
// game and after a reload, and gone with the tab. A note is written the moment a move starts
// waiting and removed when it is sent or undone, so a page that dies without a word (a crash,
// a tab discarded in the background, a browser that fires no event on closing) still leaves
// the truth behind for a restored tab: that move was never sent. A tab that is closed for good
// leaves nothing, and needs nothing: no request existed.
import { useSyncExternalStore } from 'react';
import { listenForSessionChange, loadIdentity, storedIs } from './identity';

/** Why a held move was not sent. */
export type UnsentReason =
  /** The page was left, hidden or suspended before it was sent. */
  | 'left'
  /** The page ended without saying so (found waiting when the game was opened again). */
  | 'closed'
  /** The game changed on the server first. */
  | 'changed';

export interface UnsentMove {
  /** The move as the player saw it named, e.g. "Qd4" or "O-O". */
  name: string;
  reason: UnsentReason;
  /** When it was given up (ms), to tell a later reading of the game from an earlier one. */
  at: number;
}

/** Whose note it is: the session it was written in. Only `credential`'s fingerprint is ever stored. */
export interface Session {
  credential: string;
  playerId: string;
}

type Entry = { name: string; state: 'held' } | ({ state: 'unsent' } & UnsentMove);
interface Stored {
  /** A fingerprint of the session's credential: see the top of this file. */
  session: string;
  playerId: string;
  games: Record<string, Entry>;
}

const KEY = 'friendlygames.unsentMove';
// Storage can be unavailable (private modes, disabled): then the notice lives for the page only.
let memory: Stored | null = null;
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

/** FNV-1a, 32 bits: enough to tell one session from the next, far too little to give a credential back. */
function fingerprint(credential: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < credential.length; i++) {
    hash ^= credential.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function read(): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw === null) return memory;
    const parsed = JSON.parse(raw) as Stored;
    return typeof parsed?.session === 'string' && typeof parsed.playerId === 'string' && parsed.games && typeof parsed.games === 'object' ? parsed : null;
  } catch {
    return memory;
  }
}
function write(next: Stored | null) {
  memory = next;
  try {
    if (next) window.sessionStorage.setItem(KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Kept in memory.
  }
  changed();
}
/** Whether what is kept was written in this session, which must also be the one the browser holds now. */
const ofSession = (kept: Stored | null, who: Session): kept is Stored =>
  !!kept && kept.playerId === who.playerId && kept.session === fingerprint(who.credential) && storedIs(who.credential);

function set(who: Session, gameId: string, entry: Entry | null) {
  // A session the browser no longer holds writes nothing.
  if (!storedIs(who.credential)) return;
  const current = read();
  const games = ofSession(current, who) ? { ...current.games } : {};
  if (entry) games[gameId] = entry;
  else delete games[gameId];
  write(Object.keys(games).length ? { session: fingerprint(who.credential), playerId: who.playerId, games } : null);
}
const entryOf = (who: Session, gameId: string): Entry | null => {
  const current = read();
  return ofSession(current, who) ? (current.games[gameId] ?? null) : null;
};

/** A move has started waiting on this page. */
export function holdStarted(who: Session, gameId: string, name: string): void {
  set(who, gameId, { name, state: 'held' });
}

/** The waiting move was sent or undone: there is nothing to tell. */
export function holdEnded(who: Session, gameId: string): void {
  if (entryOf(who, gameId)?.state === 'held') set(who, gameId, null);
}

/** The waiting move was given up without being sent. */
export function holdUnsent(who: Session, gameId: string, name: string, reason: UnsentReason, at = Date.now()): void {
  set(who, gameId, { state: 'unsent', name, reason, at });
}

/**
 * Called once when a game's page opens: a move still noted as waiting belongs to a page that is
 * gone, and was never sent.
 */
export function adoptOrphan(who: Session, gameId: string): void {
  const entry = entryOf(who, gameId);
  // Dated just before now: the reading of the game that follows is the later one.
  if (entry?.state === 'held') set(who, gameId, { state: 'unsent', name: entry.name, reason: 'closed', at: Date.now() - 1 });
}

export function dismissUnsent(who: Session, gameId: string): void {
  if (entryOf(who, gameId)?.state === 'unsent') set(who, gameId, null);
}

/** Nothing of any session is kept. Also for tests. */
export function forgetUnsent(): void {
  if (read() || memory) write(null);
}

/**
 * What is kept goes the moment its session ends: a logout, another player, or the same player
 * signed in again, in this tab or in another. Whatever the browser holds now is the judge.
 */
function dropIfSessionEnded() {
  const kept = read();
  if (!kept) return;
  const now = loadIdentity();
  if (!now || now.playerId !== kept.playerId || fingerprint(now.credential) !== kept.session) write(null);
}
// This tab changed the identity.
listenForSessionChange(dropIfSessionEnded);
// Another tab did: this tab's storage hears of it, and its own notes go too.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === 'friendlygames.identity') dropIfSessionEnded();
  });
}

let cache: { key: string; value: UnsentMove | null } | null = null;
function notice(who: Session, gameId: string): UnsentMove | null {
  // The session is checked on every reading, so a notice whose session ended while no event
  // reached this tab (it was reloading, say) is not shown either.
  const live = storedIs(who.credential);
  const key = `${version} ${live} ${who.playerId} ${fingerprint(who.credential)} ${gameId}`;
  if (cache?.key === key) return cache.value;
  const entry = live ? entryOf(who, gameId) : null;
  const value = entry?.state === 'unsent' ? { name: entry.name, reason: entry.reason, at: entry.at } : null;
  cache = { key, value };
  return value;
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The notice for this session at this game, if a move of this player's was held here and not sent. */
export function useUnsentMove(who: Session, gameId: string): UnsentMove | null {
  return useSyncExternalStore(subscribe, () => notice(who, gameId));
}
