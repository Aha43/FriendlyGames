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
// It is kept in the tab's session storage, so it is there after an ordinary return to the
// game and after a reload, and gone with the tab. A note is written the moment a move starts
// waiting and removed when it is sent or undone, so a page that dies without a word (a crash,
// a tab discarded in the background, a browser that fires no event on closing) still leaves
// the truth behind for a restored tab: that move was never sent. A tab that is closed for good
// leaves nothing, and needs nothing: no request existed.
import { useSyncExternalStore } from 'react';
import { listenForSessionChange, loadIdentity } from './identity';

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

type Entry = { name: string; state: 'held' } | ({ state: 'unsent' } & UnsentMove);
interface Stored {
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

function read(): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw === null) return memory;
    const parsed = JSON.parse(raw) as Stored;
    return typeof parsed?.playerId === 'string' && parsed.games && typeof parsed.games === 'object' ? parsed : null;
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
function set(playerId: string, gameId: string, entry: Entry | null) {
  const current = read();
  const games = current?.playerId === playerId ? { ...current.games } : {};
  if (entry) games[gameId] = entry;
  else delete games[gameId];
  write(Object.keys(games).length ? { playerId, games } : null);
}
const entryOf = (playerId: string, gameId: string): Entry | null => {
  const current = read();
  return current?.playerId === playerId ? (current.games[gameId] ?? null) : null;
};

/** A move has started waiting on this page. */
export function holdStarted(playerId: string, gameId: string, name: string): void {
  set(playerId, gameId, { name, state: 'held' });
}

/** The waiting move was sent or undone: there is nothing to tell. */
export function holdEnded(playerId: string, gameId: string): void {
  if (entryOf(playerId, gameId)?.state === 'held') set(playerId, gameId, null);
}

/** The waiting move was given up without being sent. */
export function holdUnsent(playerId: string, gameId: string, name: string, reason: UnsentReason, at = Date.now()): void {
  set(playerId, gameId, { state: 'unsent', name, reason, at });
}

/**
 * Called once when a game's page opens: a move still noted as waiting belongs to a page that is
 * gone, and was never sent.
 */
export function adoptOrphan(playerId: string, gameId: string): void {
  const entry = entryOf(playerId, gameId);
  // Dated just before now: the reading of the game that follows is the later one.
  if (entry?.state === 'held') set(playerId, gameId, { state: 'unsent', name: entry.name, reason: 'closed', at: Date.now() - 1 });
}

export function dismissUnsent(playerId: string, gameId: string): void {
  if (entryOf(playerId, gameId)?.state === 'unsent') set(playerId, gameId, null);
}

/** Another session, or none: nothing of the last one is shown to it. Also for tests. */
export function forgetUnsent(): void {
  if (read() || memory) write(null);
}

// Only the player it was written for is ever shown it; when this tab changes hands it goes at once.
listenForSessionChange(() => {
  const current = read();
  if (current && loadIdentity()?.playerId !== current.playerId) write(null);
});

let cache: { key: string; value: UnsentMove | null } | null = null;
function notice(playerId: string, gameId: string): UnsentMove | null {
  const key = `${version} ${playerId} ${gameId}`;
  if (cache?.key === key) return cache.value;
  const entry = entryOf(playerId, gameId);
  const value = entry?.state === 'unsent' ? { name: entry.name, reason: entry.reason, at: entry.at } : null;
  cache = { key, value };
  return value;
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The notice for this player at this game, if a move of theirs was held here and not sent. */
export function useUnsentMove(playerId: string, gameId: string): UnsentMove | null {
  return useSyncExternalStore(subscribe, () => notice(playerId, gameId));
}
