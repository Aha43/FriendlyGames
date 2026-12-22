// Where each thing in Your games belongs (#156). Every game and challenge is in exactly one tab,
// decided from what the backend already says; nothing here asks it for more.
import { duelView, tableView } from '../games/registry';
import { hasResigned } from '../games/yatzy';
import { isDuel, isTable, type AnyGame, type DuelHistoryEntry, type HistoryEntry, type TableResult } from './gameApi';

/**
 * The backend returns at most this many games, of every status, newest activity first, and does
 * not say when it left some out. From this many on, lists and counts may be incomplete.
 */
export const GAMES_LIMIT = 200;

/**
 * A game where the player can act now: their turn, and they have not resigned from the table.
 * A Word duel has no turns: it needs the player while they have a word to lock or a guess to
 * make, as the server says (`canAct`). Both players can be needed by the same duel at once.
 */
export function needsYou(game: AnyGame): boolean {
  if (isDuel(game)) return game.status !== 'finished' && game.canAct === true;
  if (game.status === 'finished' || game.turn === null || game.turn !== game.yourSeat) return false;
  return !isTable(game) || !hasResigned(game.yatzy, game.yourSeat);
}

/** A Yatzy table the player resigned from that the others are still playing: theirs to watch. */
export function watching(game: AnyGame): boolean {
  return isTable(game) && game.status !== 'finished' && hasResigned(game.yatzy, game.yourSeat);
}

/**
 * Ongoing games, split by whose move it is. A legacy waiting game is the player's to act on only
 * while their opening move is still open; a table they resigned from is never theirs.
 */
export function splitOngoing(games: AnyGame[]): { yours: AnyGame[]; theirs: AnyGame[] } {
  const ongoing = games.filter((game) => game.status !== 'finished' && (!isTable(game) || tableView(game)) && (!isDuel(game) || duelView(game)));
  return { yours: ongoing.filter(needsYou), theirs: ongoing.filter((game) => !needsYou(game)) };
}

/** Finished games, each once: chess-family games across every friend and type, Yatzy tables, and Word duels (a no-result one too). */
export function finishedCount(history: HistoryEntry[], tables: TableResult[], duels: DuelHistoryEntry[] = []): number {
  const games = (entries: { games: unknown[] }[]) => entries.reduce((sum, entry) => sum + entry.games.length, 0);
  return games(history) + tables.length + games(duels);
}

/** What a tab's count can honestly say. */
export type TabCount =
  /** Every source loaded. */
  | { kind: 'known'; count: number }
  /** Some of it loaded and some could not be: there are at least this many. */
  | { kind: 'atLeast'; count: number; missing: string }
  /** Nothing to count from yet. */
  | { kind: 'loading' }
  /** Nothing could be loaded. */
  | { kind: 'unknown' };

/** One source of a tab: its items if it ever loaded, and whether it is still on its way. */
export interface Source {
  /** How many it contributes; `null` when it has never loaded. */
  count: number | null;
  /** Never loaded, and the last try failed. */
  failed: boolean;
  /** What is missing, in words, when it is: "challenges". */
  name: string;
}

export function tabCount(sources: Source[]): TabCount {
  const loaded = sources.filter((s) => s.count !== null);
  const failed = sources.filter((s) => s.count === null && s.failed);
  if (loaded.length === sources.length) return { kind: 'known', count: loaded.reduce((n, s) => n + (s.count ?? 0), 0) };
  if (failed.length === 0) return { kind: 'loading' };
  if (loaded.length === 0) return { kind: 'unknown' };
  // Something is still loading as well: the number can only grow, so it is still "at least".
  return { kind: 'atLeast', count: loaded.reduce((n, s) => n + (s.count ?? 0), 0), missing: failed.map((s) => s.name).join(' and ') };
}

/** The count as shown on the tab. Never a zero for something that did not load. */
export function countText(count: TabCount): string {
  return count.kind === 'known' ? String(count.count) : count.kind === 'atLeast' ? `${count.count}+` : count.kind === 'loading' ? '…' : '?';
}

/** The same in words, with its unit, for the tab's name: "9 games and challenges". */
export function countWords(count: TabCount, unit: (n: number) => string): string {
  if (count.kind === 'known') return unit(count.count);
  if (count.kind === 'atLeast') return `at least ${unit(count.count)}; ${count.missing} could not be loaded`;
  return count.kind === 'loading' ? 'count not known yet' : 'count could not be loaded';
}
