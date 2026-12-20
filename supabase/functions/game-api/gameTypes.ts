// Game types (#53). The common service (api.ts) owns players, invitations, transactions,
// revisions, request IDs, results and history; a small adapter per stored (game_type,
// schema_version) owns that type's start, saved payload, legal actions, turn and outcome.
// A static registry picks the adapter; there is no plugin discovery. Chess and Fischer Random
// are chess-family (White/Black seats, white/black/draw results, pairwise history, resignation,
// rematch, email invitations). Yatzy (#85) is a table of two to four ordered seats with one
// ranking per table; its adapter says which of the common flows apply. Word duel (#176) is a
// duel of two seats who act independently and may each see only their own side of it: its
// adapter is given the caller's seat for everything it shows (docs/decisions/0004-word-duel.md).
import {
  applyMove,
  gameStatus,
  newGame,
  outcomeOf,
  replay,
  type GameRecord,
  type GameResult,
  type PromotionPiece,
  type Termination,
} from '../_shared/chess/game.ts';
import * as fischer from '../_shared/chess960/rules.ts';
import { randomStartIndex, startFen } from '../_shared/chess960/start.ts';
import * as duelRules from '../_shared/wordduel/rules.ts';
import * as yatzyRules from '../_shared/yatzy/rules.ts';

export type ChessSeat = 'white' | 'black';
export type TableSeat = 'p1' | 'p2' | 'p3' | 'p4';
export type Seat = ChessSeat | TableSeat;

export type GameStatus = 'waiting' | 'active' | 'finished';

/** One row of game_participants. */
export interface SeatedPlayer {
  seat: string;
  playerId: string;
}

/** An action the adapter defines (a resignation is common and never reaches it). */
export type TypedAction = { type: string } & Record<string, unknown>;

/** How an accepted action is stored in game_actions. */
export interface StoredAction {
  kind: string;
  move: string | null;
}

/** The two seats of a duel: `p1` is the challenger. */
export type DuelSeat = 'p1' | 'p2';

/**
 * How a game ended: a chess result; `scored` for a Yatzy table (its ranking is in the view); or,
 * for a duel, the winning seat, `draw`, or `none` when it ended before it began (`left-setup`).
 */
export type Outcome = {
  result: GameResult | 'scored' | DuelSeat | 'none';
  termination: Termination | 'scorecards-complete' | 'duel-complete' | 'left-setup';
};

export type ApplyResult =
  | {
      payload: unknown;
      outcome: Outcome | null;
      stored: StoredAction;
      /**
       * Duel family: whether this step is something both players are told. Only then may the
       * saved game's time of last change move. Absent means yes, as for every other type.
       */
      shared?: boolean;
    }
  // `withView`: the refusal is about where the game stands, so the answer carries the caller's view.
  | { error: { status: number; code: string; message: string; withView?: boolean } };

export interface GameTypeAdapter {
  type: string;
  schemaVersion: number;
  /**
   * `chess`: two seats (White/Black), created for an email or one previous opponent, with
   * resignation, rematch and per-opponent history. `table`: ordered seats p1.., created for a
   * roster of previous opponents, with none of those and one ranking per table. `duel`: two
   * seats p1/p2, started only by an accepted challenge, no turns: each player acts when they
   * may, and is shown only what `view` makes for their seat.
   */
  family: 'chess' | 'table' | 'duel';
  /** The saved payload of a new game (`options` are the type's own, already validated). */
  create(options?: unknown): unknown;
  /**
   * Whether the saved game and its seated players fit this type: a readable record, the right
   * kind of seats, their count and order, and the right player in the first seat. A game that
   * fails is never shown, played, counted or continued (its rows are left untouched).
   */
  seatsValid(payload: unknown, roster: SeatedPlayer[], createdBy: string, status: GameStatus): boolean;
  /** The seat to move in a saved payload; null when nobody is to move (a finished table). */
  turn(payload: unknown): Seat | null;
  moveCount(payload: unknown): number;
  /**
   * The type-specific part of a game view, merged into it (e.g. `{ chess: {…} }`). `seat` is the
   * caller's. Chess and Yatzy show everyone the same and ignore it; a duel requires it.
   */
  view(payload: unknown, seat?: Seat): Record<string, unknown>;
  /** A request's action in this type's shape, or null if it is not one (the API answers 400). */
  parseAction(raw: Record<string, unknown> | undefined): TypedAction | null;
  /**
   * Whether the action stored earlier under the same request ID is this request's action. It is
   * decided from what the request asks for, never from the board now: a retry may arrive after
   * the turn or the castling rights have changed. A duel keeps no word in the action log, so it
   * is also given the saved game and the caller's seat, to compare with the one stored copy.
   */
  isRetryOf(earlier: StoredAction, action: TypedAction, payload?: unknown, seat?: Seat): boolean;
  /** Plays an action for `seat` (already known to be the side to move). Nothing is saved on error. */
  apply(payload: unknown, seat: Seat, action: TypedAction): ApplyResult;
  /**
   * What a client must declare to read games stored this way, beyond asking for the type: a
   * token the API adds to the client's `types` from its contract level (#135). A client
   * without it is answered as for any game it cannot read (`unsupported_game`, left out of
   * lists), so it never draws a board, a turn or a ranking it would get wrong.
   */
  needs?: string;
  /**
   * Table family only (#135): `seat` leaves the table, on or off their turn. (A chess-family
   * resignation is decided by the common service and never reaches the adapter.) The payload
   * may be saved under another schema version of the same type, which the result then names.
   */
  resign?(payload: unknown, seat: Seat): ApplyResult & { schemaVersion?: number };
  /**
   * Duel family only: what the caller is given in place of the saved row's own counters. The
   * row's revision counts both players' steps and is never sent; `revision` here changes exactly
   * when the caller's view does, `moveCount` is the caller's own guesses, and `canAct` says
   * whether the game waits for something only the caller can do.
   */
  caller?(payload: unknown, seat: Seat): { revision: number; moveCount: number; canAct: boolean };
  /**
   * Duel family only: the action by which a player who is going away (a deleted profile) ends
   * the game as it stands now; null when it is over. Asked of the rules, never guessed.
   */
  departure?(payload: unknown): TypedAction | null;
}

// ---------- standard chess (chess.js), schema 1: unchanged since the first release ----------

type ChessPayload = { initialFen: string; moves: string[] };
const SQUARE = /^[a-h][1-8]$/;
const PROMOTIONS = ['q', 'r', 'b', 'n'];

/** `{type: 'move', from, to, promotion?}` with valid squares, or null. */
function parseMove(raw: Record<string, unknown> | undefined): TypedAction | null {
  if (raw?.type !== 'move') return null;
  const { from, to, promotion } = raw;
  const valid =
    typeof from === 'string' && SQUARE.test(from) &&
    typeof to === 'string' && SQUARE.test(to) &&
    (promotion === undefined || (typeof promotion === 'string' && PROMOTIONS.includes(promotion)));
  return valid ? { type: 'move', from, to, ...(promotion ? { promotion } : {}) } : null;
}

const uciOf = (action: TypedAction) => `${action.from}${action.to}${action.promotion ?? ''}`;
const ILLEGAL_MOVE = { status: 422, code: 'illegal_move', message: 'That move is not allowed.' } as const;
const record = (payload: unknown): GameRecord => ({ schemaVersion: 1, ...(payload as ChessPayload) });
const chessTurn = (payload: unknown): Seat => (replay(record(payload)).turn() === 'w' ? 'white' : 'black');

/**
 * Chess-family seats by status: while the invitation is open (`waiting`) only the creator's
 * White seat; once active or finished, exactly White and Black.
 */
const chessSeatsValid = (_payload: unknown, roster: SeatedPlayer[], _createdBy: string, status: GameStatus) => {
  const seats = roster.map(({ seat }) => seat).sort();
  return status === 'waiting' ? seats.join() === 'white' : seats.join() === 'black,white';
};

export const chess: GameTypeAdapter = {
  type: 'chess',
  schemaVersion: 1,
  family: 'chess',
  seatsValid: chessSeatsValid,
  create() {
    const { initialFen, moves } = newGame();
    return { initialFen, moves };
  },
  turn: chessTurn,
  moveCount: (payload) => (payload as ChessPayload).moves.length,
  view: (payload) => ({ chess: { ...(payload as ChessPayload), turn: chessTurn(payload) } }),
  parseAction: parseMove,
  isRetryOf: (earlier, action) => earlier.kind === 'move' && earlier.move === uciOf(action),
  apply(payload, _seat, action) {
    const next = applyMove(record(payload), action.from as string, action.to as string, action.promotion as PromotionPiece | undefined);
    if (!next) return { error: ILLEGAL_MOVE };
    return {
      payload: { initialFen: next.initialFen, moves: next.moves },
      outcome: outcomeOf(gameStatus(replay(next))),
      stored: { kind: 'move', move: uciOf(action) },
    };
  },
};

// ---------- Fischer Random (chessops), schema 1: docs/decisions/0001-chess960-engine.md ----------

// Saved like chess, { initialFen, moves }, with the version in games.schema_version. The start
// is Shredder-FEN; a castle is saved as the king onto its own rook ("f1h1").
type FischerPayload = { initialFen: string; moves: string[] };
const fischerRecord = (payload: unknown): fischer.Chess960Record => ({
  schemaVersion: fischer.SCHEMA_VERSION,
  ...(payload as FischerPayload),
});
const fischerTurn = (payload: unknown): Seat => fischer.replay(fischerRecord(payload)).turn;

/**
 * The side of a saved castle, from the saved move alone: the king moves onto its own rook,
 * and the kingside rook is the one to the king's right (higher file), wherever it started.
 */
export const castleSideOf = (uci: string): fischer.CastleSide => (uci.charCodeAt(2) > uci.charCodeAt(0) ? 'kingside' : 'queenside');

const FISCHER_ERRORS: Record<fischer.ActionError, { status: number; code: string; message: string }> = {
  bad_square: { status: 400, code: 'bad_request', message: 'That is not a square.' },
  illegal_move: ILLEGAL_MOVE,
  use_castle_action: { status: 422, code: 'use_castle_action', message: 'To castle, use the castle action.' },
  illegal_castle: { status: 422, code: 'illegal_castle', message: 'You can’t castle on that side now.' },
  game_over: { status: 409, code: 'game_finished', message: 'This game is over.' },
};

function fischerOutcome(record: fischer.Chess960Record): Outcome | null {
  const status = fischer.status(record);
  if (status.kind === 'checkmate') return { result: status.winner === 'w' ? 'white' : 'black', termination: 'checkmate' };
  if (status.kind === 'draw') return { result: 'draw', termination: status.reason };
  return null;
}

export const chess960: GameTypeAdapter = {
  type: 'chess960',
  schemaVersion: fischer.SCHEMA_VERSION,
  family: 'chess',
  seatsValid: chessSeatsValid,
  // Called once per new game, inside the insert: a retried creation or rematch finds the saved
  // game and its start, and never draws a new one.
  create: () => ({ initialFen: startFen(randomStartIndex()), moves: [] }),
  turn: fischerTurn,
  moveCount: (payload) => (payload as FischerPayload).moves.length,
  view: (payload) => ({ chess960: { ...(payload as FischerPayload), turn: fischerTurn(payload) } }),
  parseAction(raw) {
    if (raw?.type === 'castle') {
      return raw.side === 'kingside' || raw.side === 'queenside' ? { type: 'castle', side: raw.side } : null;
    }
    return parseMove(raw);
  },
  isRetryOf(earlier, action) {
    if (action.type === 'castle') return earlier.kind === 'castle' && earlier.move !== null && castleSideOf(earlier.move) === action.side;
    return earlier.kind === 'move' && earlier.move === uciOf(action);
  },
  apply(payload, _seat, action) {
    const applied = fischer.applyAction(fischerRecord(payload), action as fischer.Chess960Action);
    if ('error' in applied) return { error: FISCHER_ERRORS[applied.error] };
    return {
      payload: { initialFen: applied.record.initialFen, moves: applied.record.moves },
      outcome: fischerOutcome(applied.record),
      stored: { kind: action.type === 'castle' ? 'castle' : 'move', move: applied.move },
    };
  },
};

// ---------- Yatzy, schema 1 and 2: docs/decisions/0002-yatzy-format.md, 0003-yatzy-resignation.md ----------

// Saved as { mode, players, log } with the version in games.schema_version. The log holds every
// throw (kept positions and the five dice the server rolled) and every scored row; scores, token
// balances and the turn in progress are replayed from it, never stored or sent by a client.
//
// Schema 2 (#135) is the same record whose log may also hold resignations. A table is created
// as schema 1 and stays so until someone resigns; that resignation saves it as schema 2. So a
// client or a server from before #135 keeps reading every table it can read correctly, and
// finds a table with a resigned seat to be one it cannot read, which both already handle.
type YatzyPayload = { mode: yatzyRules.Mode; players: number; log: yatzyRules.LogEntry[] };
type YatzySchema = yatzyRules.YatzyRecord['schemaVersion'];
const recordOf = (payload: unknown, schemaVersion: YatzySchema): yatzyRules.YatzyRecord => ({ schemaVersion, ...(payload as YatzyPayload) });

/** What a client declares (by contract level 3) to read a Yatzy table with a resigned seat. */
export const READS_RESIGNED_TABLES = 'yatzy@2';

export const TABLE_SEATS: readonly TableSeat[] = ['p1', 'p2', 'p3', 'p4'];
const seatOf = (index: number): TableSeat => TABLE_SEATS[index];

function stateOf(payload: unknown, schemaVersion: YatzySchema): yatzyRules.YatzyState {
  const state = yatzyRules.replay(recordOf(payload, schemaVersion));
  // Only this server writes these payloads, each one checked by the same rules before saving.
  if ('error' in state) throw new Error(`unreadable Yatzy record: ${state.error.code}`);
  return state;
}

/** One die, 1–6, each equally likely: bytes that would bias the result are drawn again. */
export function rollDice(count: number): yatzyRules.Die[] {
  const dice: yatzyRules.Die[] = [];
  while (dice.length < count) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 252 && dice.length < count) dice.push(((byte % 6) + 1) as yatzyRules.Die);
    }
  }
  return dice;
}

/** The intent a retried throw or score is compared with, saved as the action's notation. */
const keepNotation = (keep: number[]) => `keep:${keep.join('')}`;
const rowNotation = (row: string) => `row:${row}`;

// Shapes are refused with 400 before this; these are requests the rules do not allow now.
const YATZY_ERRORS: Record<string, { status: number; message: string }> = {
  game_finished: { status: 409, message: 'This game is over.' },
  bad_keep: { status: 422, message: 'The first throw rolls all five dice; later throws keep up to four.' },
  no_tokens: { status: 422, message: 'You have no banked throws left.' },
  not_thrown: { status: 422, message: 'Throw the dice before scoring.' },
  row_used: { status: 422, message: 'That row is already scored.' },
  row_order: { status: 422, message: 'Forced order: score the next row on the card.' },
  already_resigned: { status: 409, message: 'You have already resigned from this table.' },
};

/** `roll` supplies new dice; only tests replace it. `schemaVersion` 2 reads tables with resignations. */
export function yatzyAdapter(roll: (count: number) => yatzyRules.Die[] = rollDice, schemaVersion: YatzySchema = 1): GameTypeAdapter {
  const yatzyRecord = (payload: unknown) => recordOf(payload, schemaVersion);
  const yatzyState = (payload: unknown) => stateOf(payload, schemaVersion);
  const withResignations = schemaVersion === yatzyRules.RESIGNATION_SCHEMA;
  const failure = (error: yatzyRules.RuleError) => {
    const known = YATZY_ERRORS[error.code] ?? { status: 422, message: error.message };
    return { error: { status: known.status, code: error.code, message: known.message } };
  };
  const ended = (state: yatzyRules.YatzyState): Outcome | null =>
    state.finished ? { result: 'scored', termination: state.endedBy === 'resignation' ? 'resignation' : 'scorecards-complete' } : null;
  return {
    type: 'yatzy',
    schemaVersion,
    family: 'table',
    ...(withResignations ? { needs: READS_RESIGNED_TABLES } : {}),
    create(options) {
      const { mode, players } = options as { mode: yatzyRules.Mode; players: number };
      const { log } = yatzyRules.newRecord(mode, players);
      return { mode, players, log } satisfies YatzyPayload;
    },
    // A record the rules can replay (so two to four players), seated exactly p1..pN for its N
    // players, with the host (the creator) in p1: turn order starts with the host.
    seatsValid(payload, roster, createdBy, status) {
      // Everyone is seated when a table is created: it is never waiting for anyone.
      if (status === 'waiting' || typeof payload !== 'object' || payload === null) return false;
      const state = yatzyRules.replay(yatzyRecord(payload));
      if ('error' in state || roster.length !== state.players.length) return false;
      const sorted = [...roster].sort((a, b) => a.seat.localeCompare(b.seat));
      return sorted.every(({ seat }, index) => seat === TABLE_SEATS[index]) && sorted[0].playerId === createdBy;
    },
    turn(payload) {
      const { current } = yatzyState(payload);
      return current === null ? null : seatOf(current);
    },
    moveCount: (payload) => (payload as YatzyPayload).log.length,
    view(payload) {
      const state = yatzyState(payload);
      return {
        yatzy: {
          mode: state.mode,
          current: state.current === null ? null : seatOf(state.current),
          // The turn in progress: the latest committed throw, what was kept for it, and its number.
          turn: state.turn,
          players: state.players.map((player, index) => ({
            seat: seatOf(index),
            scores: player.scores,
            upperSum: yatzyRules.upperSum(player),
            bonus: yatzyRules.upperBonus(player),
            total: yatzyRules.total(player),
            tokens: player.tokens,
            // Schema 2 only: this player left the table. Their scores are as recorded, no more.
            ...(withResignations ? { resigned: player.resigned } : {}),
          })),
          // Ranked by total, then unused tokens; equal on both share a place. Only once finished.
          // A resigned player has no standing and is never a winner.
          standings: state.finished
            ? yatzyRules.standings(state).map(({ seat, ...rest }) => ({ seat: seatOf(seat), ...rest }))
            : null,
          winners: state.finished ? yatzyRules.winners(state).map(seatOf) : null,
          ...(withResignations
            ? {
                // The seats that resigned, in seat order: not ranked, among themselves or at all.
                resigned: yatzyRules.resigned(state).map(seatOf),
                // How it ended, once finished: 'resignation' when one player was left.
                endedBy: state.endedBy,
              }
            : {}),
        },
      };
    },
    // { type: 'throw', keep: [positions] } or { type: 'score', row }. Nothing else is read: a
    // request that carries dice, points or tokens is refused, never trusted or ignored.
    parseAction(raw) {
      if (raw?.type === 'throw') {
        if (Object.keys(raw).some((key) => key !== 'type' && key !== 'keep')) return null;
        const keep = yatzyRules.normalizeKeep(raw.keep ?? []);
        return keep ? { type: 'throw', keep } : null;
      }
      if (raw?.type === 'score') {
        if (Object.keys(raw).some((key) => key !== 'type' && key !== 'row')) return null;
        return typeof raw.row === 'string' && (yatzyRules.ROWS as readonly string[]).includes(raw.row)
          ? { type: 'score', row: raw.row }
          : null;
      }
      return null;
    },
    isRetryOf(earlier, action) {
      if (action.type === 'throw') return earlier.kind === 'throw' && earlier.move === keepNotation(action.keep as number[]);
      return earlier.kind === 'score' && earlier.move === rowNotation(action.row as string);
    },
    apply(payload, _seat, action) {
      const record = yatzyRecord(payload);
      const applied =
        action.type === 'throw'
          ? yatzyRules.applyThrow(record, action.keep, roll)
          : yatzyRules.applyScore(record, action.row as yatzyRules.Row);
      if ('error' in applied) return failure(applied.error);
      const { mode, players, log } = applied.record;
      return {
        payload: { mode, players, log } satisfies YatzyPayload,
        outcome: ended(applied.state),
        stored:
          action.type === 'throw'
            ? { kind: 'throw', move: keepNotation(action.keep as number[]) }
            : { kind: 'score', move: rowNotation(action.row as string) },
      };
    },
    resign(payload, seat) {
      const applied = yatzyRules.applyResign(yatzyRecord(payload), TABLE_SEATS.indexOf(seat as TableSeat));
      if ('error' in applied) return failure(applied.error);
      const { mode, players, log } = applied.record;
      return {
        payload: { mode, players, log } satisfies YatzyPayload,
        outcome: ended(applied.state),
        stored: { kind: 'resign', move: null },
        schemaVersion: applied.record.schemaVersion,
      };
    },
  };
}

export const yatzy = yatzyAdapter();
/** Tables with a resigned seat (#135). Never created as such: a resignation makes one. */
export const yatzyResigned = yatzyAdapter(rollDice, yatzyRules.RESIGNATION_SCHEMA);

/** A new table's options from a creation request, or null if they are not valid. */
export function yatzyOptions(mode: unknown, players: number): { mode: yatzyRules.Mode; players: number } | null {
  if (mode !== 'forced' && mode !== 'free') return null;
  if (players < yatzyRules.MIN_PLAYERS || players > yatzyRules.MAX_PLAYERS) return null;
  return { mode, players };
}

// ---------- Word duel, schema 1: docs/decisions/0004-word-duel.md ----------

// Saved whole as the rules' own record, { schemaVersion, language, log }: the log holds both
// secret words and every guess, and is the ONLY place a word is kept. Nothing here returns the
// payload, or anything made from it without a seat: `view` and `caller` are per caller, and the
// action log gets a kind and, for a guess, its number.
export const DUEL_SEATS: readonly DuelSeat[] = ['p1', 'p2'];
const duelIndex = (seat: Seat | undefined): duelRules.SeatIndex => {
  const index = DUEL_SEATS.indexOf(seat as DuelSeat);
  // Never a default seat: a view made for the wrong player would show them the other's word.
  if (index < 0) throw new Error('a Word duel is read for one of its two seats');
  return index as duelRules.SeatIndex;
};

function duelState(payload: unknown): duelRules.WordDuelState {
  const state = duelRules.replay(payload);
  // Only this server writes these records, each one checked by the same rules before saving.
  // The message names the fault and nothing of the record.
  if ('error' in state) throw new Error('unreadable Word duel record');
  return state;
}

// Requests the rules do not allow now. A word that is not one is the player's to correct (422);
// the rest say where the game stands (409).
const DUEL_REFUSALS: Record<string, number> = {
  game_finished: 409,
  word_locked: 409,
  not_started: 409,
  no_guesses_left: 409,
  phase_changed: 409,
  word_length: 422,
  word_letters: 422,
};
/** The game moved from one phase to the next under the request: the caller is shown where it is now. */
const DUEL_SHOWS_GAME = ['phase_changed'];

const attemptNotation = (attempt: number) => `attempt:${attempt}`;

function duelOutcome(state: duelRules.WordDuelState): Outcome | null {
  const ended = state.outcome;
  if (ended === null) return null;
  if (ended.kind === 'none') return { result: 'none', termination: 'left-setup' };
  if (ended.kind === 'forfeit') return { result: DUEL_SEATS[ended.winner], termination: 'resignation' };
  return { result: ended.winner === null ? 'draw' : DUEL_SEATS[ended.winner], termination: 'duel-complete' };
}

/** A new duel's options from a challenge, or null if they are not valid. */
export function duelOptions(language: unknown): { language: duelRules.Language } | null {
  return duelRules.isLanguage(language) ? { language } : null;
}

const only = (raw: Record<string, unknown>, ...keys: string[]) => Object.keys(raw).every((key) => keys.includes(key));

export const wordduel: GameTypeAdapter = {
  type: 'wordduel',
  schemaVersion: duelRules.SCHEMA_VERSION,
  family: 'duel',
  create: (options) => duelRules.newRecord((options as { language: duelRules.Language }).language),
  // A record the rules can replay, seated exactly p1 and p2, the challenger (the creator) in p1.
  // Both are seated when the challenge is accepted: a duel is never waiting for anyone.
  seatsValid(payload, roster, createdBy, status) {
    if (status === 'waiting' || 'error' in duelRules.replay(payload)) return false;
    const sorted = [...roster].sort((a, b) => a.seat.localeCompare(b.seat));
    return sorted.map(({ seat }) => seat).join() === DUEL_SEATS.join() && sorted[0].playerId === createdBy;
  },
  // Nobody is "to move", and there is no count that both players may be given: see `caller`.
  turn: () => null,
  moveCount: () => 0,
  view: (payload, seat) => ({ wordduel: duelRules.viewFor(duelState(payload), duelIndex(seat)) }),
  caller(payload, seat) {
    const state = duelState(payload);
    const index = duelIndex(seat);
    return {
      revision: duelRules.versionFor(state, index),
      moveCount: state.seats[index].guesses.length,
      canAct: duelRules.awaited(state, index),
    };
  },
  departure(payload) {
    const how = duelRules.departure(duelState(payload));
    return how ? { type: how } : null;
  },
  // { type: 'word', word } · { type: 'guess', word, attempt } · { type: 'leave' } · { type: 'resign' }.
  // Nothing else is read. Whether the word is one is for the rules (422), not the shape (400).
  parseAction(raw) {
    if (raw?.type === 'word') return only(raw, 'type', 'word') && typeof raw.word === 'string' ? { type: 'word', word: raw.word } : null;
    if (raw?.type === 'guess') {
      const attempt = raw.attempt;
      const numbered = Number.isInteger(attempt) && (attempt as number) >= 1 && (attempt as number) <= duelRules.MAX_GUESSES;
      return only(raw, 'type', 'word', 'attempt') && typeof raw.word === 'string' && numbered ? { type: 'guess', word: raw.word, attempt } : null;
    }
    if (raw?.type === 'leave' || raw?.type === 'resign') return only(raw, 'type') ? { type: raw.type } : null;
    return null;
  },
  // The action log holds no word: a locked word is compared with the seat's secret in the saved
  // game, a guess with the guess the stored attempt number names there.
  isRetryOf(earlier, action, payload, seat) {
    if (earlier.kind !== action.type) return false;
    if (action.type === 'leave' || action.type === 'resign') return true;
    const state = duelState(payload);
    const mine = state.seats[duelIndex(seat)];
    const asked = duelRules.normalizeWord(state.language, action.word);
    if (action.type === 'word') {
      // After an ending with no result the word is gone and cannot be compared: the retry is
      // answered with the game as it is, and nothing can be learned or written by it.
      if (mine.secret === null) return true;
      return 'word' in asked && asked.word === mine.secret;
    }
    if (earlier.move !== attemptNotation(action.attempt as number)) return false;
    return 'word' in asked && asked.word === mine.guesses[(action.attempt as number) - 1]?.word;
  },
  apply(payload, seat, action) {
    const record = payload as duelRules.WordDuelRecord;
    const index = duelIndex(seat);
    const before = duelRules.replay(record);
    const refused = (error: duelRules.RuleError) => ({
      error: { status: DUEL_REFUSALS[error.code] ?? 422, code: error.code, message: error.message, ...(DUEL_SHOWS_GAME.includes(error.code) ? { withView: true } : {}) },
    });
    if ('error' in before) return refused(before.error);
    if (action.type === 'guess') {
      // The precondition is the caller's own progress, never the row's revision: the guess says
      // which of the caller's six it is. Only a caller who may guess at all is asked; anyone
      // else is told why not by the rules below.
      const mine = before.seats[index];
      if (before.phase === 'playing' && !mine.done && action.attempt !== mine.guesses.length + 1) {
        return { error: { status: 409, code: 'stale_progress', message: 'Your board has changed. Look at it again before you guess.', withView: true } };
      }
    }
    const applied =
      action.type === 'word'
        ? duelRules.applyWord(record, index, action.word)
        : action.type === 'guess'
          ? duelRules.applyGuess(record, index, action.word)
          : action.type === 'leave'
            ? duelRules.applyLeave(record, index)
            : duelRules.applyResign(record, index);
    if ('error' in applied) return refused(applied.error);
    return {
      payload: applied.record,
      outcome: duelOutcome(applied.state),
      stored: { kind: action.type, move: action.type === 'guess' ? attemptNotation(action.attempt as number) : null },
      shared: duelRules.sharedEvent(before, applied.state),
    };
  },
};

// ---------- registry ----------

// Order matters for `creatableAdapter`: the first adapter of a type is the one new games get.
const ADAPTERS: GameTypeAdapter[] = [chess, chess960, yatzy, yatzyResigned, wordduel];

/** Types new games can be created as (by a client that reads them). */
export const ENABLED_TYPES: readonly string[] = ['chess', 'chess960', 'yatzy', 'wordduel'];

/** The adapter for a stored game, or null when this server cannot read it (kept untouched). */
export function adapterFor(type: string, schemaVersion: number): GameTypeAdapter | null {
  return ADAPTERS.find((a) => a.type === type && a.schemaVersion === schemaVersion) ?? null;
}

/** The adapter new games of `type` are created with, or null if the type is not enabled. */
export function creatableAdapter(type: string): GameTypeAdapter | null {
  return ENABLED_TYPES.includes(type) ? (ADAPTERS.find((a) => a.type === type) ?? null) : null;
}

/**
 * The types a client can read, from its `types` query parameter (#53): e.g. `types=chess,chess960`.
 * Omitted means chess only, which is what every client before #53 expects (it reads `.chess`).
 * Unknown names are ignored, so a newer client can ask for types an older server lacks.
 */
/** Whether a client that declared `types` (with any tokens its contract level adds) reads `adapter`'s games. */
export const clientReads = (adapter: GameTypeAdapter, types: string[]): boolean =>
  types.includes(adapter.type) && (adapter.needs === undefined || types.includes(adapter.needs));

export function clientTypes(url: URL): string[] {
  const asked = url.searchParams.get('types');
  if (asked === null) return ['chess'];
  return asked.split(',').map((t) => t.trim()).filter((t) => ADAPTERS.some((a) => a.type === t));
}
