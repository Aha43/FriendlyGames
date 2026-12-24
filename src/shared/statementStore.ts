// The statements at the games this page has open (#189), as the server last told them. Kept in
// memory only, for the player the browser holds: never in storage, an address or a log. Filled
// by the game request every page already makes (see `gameApi.getGame`) and by the answers to
// the player's own writes; a page shows them through `useStatementsOf` and carries nothing.
import { useSyncExternalStore } from 'react';
import { listenForStatements, type Statements } from './gameApi';

const known = new Map<string, { statements: Statements; text: string }>();
const listeners = new Set<() => void>();
const key = (credential: string, gameId: string) => `${credential} ${gameId}`;

/** What the server said: kept only if it differs, so an unchanged poll redraws and announces nothing. */
export function tellStatements(credential: string, gameId: string, statements: Statements): void {
  const text = JSON.stringify(statements);
  if (known.get(key(credential, gameId))?.text === text) return;
  // Another player's statements are not kept beside this one's: the browser has changed hands.
  for (const k of known.keys()) if (!k.startsWith(`${credential} `)) known.delete(k);
  known.set(key(credential, gameId), { statements, text });
  listeners.forEach((listener) => listener());
}

/** Forget everything: for tests, and when nobody is signed in. */
export function forgetStatements(): void {
  known.clear();
  listeners.forEach((listener) => listener());
}

listenForStatements(tellStatements);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The statements at one game for one player, or null until the server has told them. */
export function useStatementsOf(credential: string, gameId: string): Statements | null {
  return useSyncExternalStore(subscribe, () => known.get(key(credential, gameId))?.statements ?? null);
}
