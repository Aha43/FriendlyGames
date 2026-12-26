// Browser client for the game-api Edge Function (contract: docs/backend.md).
// Never log request headers or bodies: they carry the device credential and invitation tokens.
import { SUPPORTED_TYPES } from '../games/registry';

export type Seat = 'white' | 'black';

export interface PlayerSummary {
  id: string;
  displayName: string;
}

export interface SharedGame {
  id: string;
  /** The game type; only types this client asked for are sent (see src/games/registry.ts). */
  type: string;
  schemaVersion: number;
  status: 'waiting' | 'active' | 'finished';
  result: 'white' | 'black' | 'draw' | null;
  termination:
    | 'checkmate'
    | 'resignation'
    | 'stalemate'
    | 'insufficient-material'
    | 'threefold-repetition'
    | 'fifty-move-rule'
    | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  players: Record<Seat, PlayerSummary | null>;
  yourSeat: Seat;
  /** The seat to move, for any type. */
  turn: Seat;
  /** Moves played so far, for any type. */
  moveCount: number;
  /** Standard chess only. */
  chess?: { initialFen: string; moves: string[]; turn: Seat };
  /** Fischer Random (Chess960) only: Shredder-FEN start, UCI moves, a castle as king onto rook. */
  chess960?: { initialFen: string; moves: string[]; turn: Seat };
  /** The game started from this one with "Play again", if any. */
  rematchGameId: string | null;
  /**
   * Whether this player may delete the game now (#93): any participant, once it is finished.
   * Absent from a backend that cannot delete, which is how the client knows not to offer it.
   */
  canDelete?: boolean;
  /** Whether this player may cancel the game now (#133): its creator, while nobody has joined. */
  canCancel?: boolean;
  /**
   * Whether moves in this game wait five seconds, with Undo, before they are sent (#190, #191).
   * Fixed when the game was set up. A backend from before the setting sends no such field:
   * that means unconfirmed, not "on", and such a game is played with moves sent at once.
   */
  moveGrace?: boolean;
}

/** A seat at a table (Yatzy): turn order, `p1` being the host. */
export type TableSeat = 'p1' | 'p2' | 'p3' | 'p4';

/** One player's card as the server replays it. */
export interface YatzyCard {
  seat: TableSeat;
  /** Rows scored so far, by row name (see `@shared/yatzy/rules.ts`). */
  scores: Record<string, number>;
  upperSum: number;
  bonus: number;
  total: number;
  /** Banked throws. */
  tokens: number;
  /** Only on a table someone resigned from: this player left. Their scores are as recorded. */
  resigned?: boolean;
}

export interface YatzyStanding {
  seat: TableSeat;
  total: number;
  tokens: number;
  /** 1 for the winner(s); equal on points and tokens share a place. */
  place: number;
}

export interface YatzyView {
  mode: 'forced' | 'free';
  current: TableSeat | null;
  /** The turn in progress: the latest committed throw, the positions kept for it, its number. */
  turn: { throws: number; dice: number[] | null; kept: number[] };
  players: YatzyCard[];
  /** Once finished: the players who did not resign, ranked. A resigned player has no standing. */
  standings: YatzyStanding[] | null;
  winners: TableSeat[] | null;
  /** Only on a table someone resigned from (#135): those seats, in seat order (not ranked). */
  resigned?: TableSeat[];
  /** Only on such a table, once finished: one player was left, or the remaining cards were full. */
  endedBy?: 'resignation' | 'scorecards' | null;
}

/** A Yatzy table (#85): two to four seated players, one ranking for the table. */
export interface TableGame {
  id: string;
  type: 'yatzy';
  schemaVersion: number;
  status: 'active' | 'finished';
  result: 'scored' | null;
  termination: 'scorecards-complete' | 'resignation' | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  players: Partial<Record<TableSeat, PlayerSummary>>;
  yourSeat: TableSeat;
  /** The seat to act; null once finished. */
  turn: TableSeat | null;
  /** Throws and scores so far. */
  moveCount: number;
  yatzy: YatzyView;
  rematchGameId: null;
  /** As for chess games: sent by a backend that can delete, true once the table is finished. */
  canDelete?: boolean;
}

/** The two seats of a Word duel: `p1` is the challenger. */
export type DuelSeat = 'p1' | 'p2';
export type DuelLanguage = 'en' | 'no';
export type DuelClue = 'correct' | 'present' | 'absent';
/** A guess and what the server says about each of its letters. The clues are never worked out here. */
export interface DuelGuess {
  word: string;
  clues: DuelClue[];
}

/**
 * One player's own side of a Word duel (#176), as the server makes it for them. Nothing about
 * the other player's word, guesses or number of guesses is in it until the game has ended with
 * a result: then, and only then, `opponent` carries their word and guesses.
 */
export interface DuelView {
  language: DuelLanguage;
  phase: 'setup' | 'playing' | 'finished';
  you: {
    status: 'choosing' | 'playing' | 'finished';
    /** The word this player locked for the other to find; null until locked, and after a game with no result. */
    word: string | null;
    guesses: DuelGuess[];
    guessesLeft: number;
  };
  opponent: { status: 'choosing' | 'playing' | 'finished'; word?: string; guesses?: DuelGuess[] };
  /** What this player may do now. */
  moves: ('word' | 'guess' | 'leave' | 'resign')[];
  /** The number the next guess is sent with; null when no guess can be made. */
  nextGuess: number | null;
  outcome:
    | null
    /** Both finished: who needed fewer guesses, or null for a draw. */
    | { kind: 'complete'; winner: 'you' | 'opponent' | null }
    /** Someone resigned after both words were locked. */
    | { kind: 'forfeit'; winner: 'you' | 'opponent' }
    /** Someone left before both words were locked: no result, and no word is kept or shown. */
    | { kind: 'none'; leftBy: 'you' | 'opponent' };
}

/** A Word duel (#176, #177): two players, each guessing the other's five-letter word on their own. */
export interface DuelGame {
  id: string;
  type: 'wordduel';
  schemaVersion: number;
  status: 'active' | 'finished';
  result: DuelSeat | 'draw' | 'none' | null;
  termination: 'duel-complete' | 'resignation' | 'left-setup' | null;
  /** This player's own version of the game: it changes exactly when what they are shown does. */
  revision: number;
  createdAt: string;
  /** Moves only on what both players are told: a word locked, a player finishing, the end. */
  updatedAt: string;
  players: Partial<Record<DuelSeat, PlayerSummary & { deleted?: boolean }>>;
  yourSeat: DuelSeat;
  /** Nobody is "to move" in a duel. */
  turn: null;
  /** This player's own guesses. */
  moveCount: number;
  /** Whether the game waits for something only this player can do: lock a word, or guess. */
  canAct: boolean;
  wordduel: DuelView;
  rematchGameId: string | null;
  canDelete?: boolean;
}

/** Any game the server sends this client. */
export type AnyGame = SharedGame | TableGame | DuelGame;

export const isTable = (game: AnyGame): game is TableGame => game.type === 'yatzy';
export const isDuel = (game: AnyGame): game is DuelGame => game.type === 'wordduel';

/** Finished duels with one opponent: a record of its own, never part of a chess tally (#176). */
export interface DuelHistoryEntry {
  gameType: string;
  opponent: PlayerSummary & { deleted?: boolean };
  wins: number;
  draws: number;
  losses: number;
  /** Games that ended before both words were locked. Not draws, and in no tally. */
  noResult: number;
  games: {
    id: string;
    finishedAt: string;
    outcome: 'win' | 'loss' | 'draw' | 'none';
    termination: NonNullable<DuelGame['termination']>;
    yourSeat: DuelSeat;
    /** This player's own guesses. */
    moveCount: number;
  }[];
}

export type DuelAction = { type: 'word'; word: string } | { type: 'guess'; word: string; attempt: number } | { type: 'leave' } | { type: 'resign' };

/** A finished table in the history: its own ranking, never part of a chess tally. */
export interface TableResult {
  id: string;
  gameType: string;
  finishedAt: string;
  yourSeat: TableSeat;
  players: Partial<Record<TableSeat, PlayerSummary>>;
  result: { yatzy: YatzyView };
}

export type TableAction = { type: 'throw'; keep: number[] } | { type: 'score'; row: string } | { type: 'resign' };

export interface HistoryEntry {
  gameType: string;
  opponent: PlayerSummary;
  wins: number;
  draws: number;
  losses: number;
  games: {
    id: string;
    finishedAt: string;
    outcome: 'win' | 'loss' | 'draw';
    termination: NonNullable<SharedGame['termination']>;
    yourSeat: Seat;
    moveCount: number;
  }[];
}

/** Someone the player has sat at a game with (#72): listed by the server, never typed or searched. */
export interface PreviousOpponent {
  id: string;
  displayName: string;
  /** Games the two share, of any type (including types this client cannot show). */
  sharedGames: number;
  /** The latest time any shared game was created, joined or had an action; null without a shared game. */
  lastSharedGameUpdatedAt: string | null;
  /** When the two connected through an accepted friend invitation (#110); null if they have not. */
  connectedAt?: string | null;
}

/** One of the player's own friend invitations that nobody has accepted yet (#110). Its link is never listed. */
export interface PendingFriendInvitation {
  id: string;
  createdAt: string;
  expiresAt: string;
}

/** What the holder of a friend link is shown before accepting: who invites, and where the link stands for them. */
export interface FriendInvitationPreview {
  inviter: { displayName: string };
  /** `open`: can be accepted. `own`: the viewer made it. `accepted`: the viewer already accepted it. */
  state: 'open' | 'own' | 'accepted';
}

/** One seat of a challenge (#133): the seat in the game to be, who sits there, and whether they are ready. */
export interface ChallengeSeat {
  position: number;
  /** White/Black for chess; p1–p4 at a table; p1/p2 in a duel. */
  seat: Seat | TableSeat;
  /** Null for a link seat nobody has taken yet. */
  player: PlayerSummary | null;
  response: 'host' | 'accepted' | 'pending';
}

/**
 * A challenge (#133): an invitation to a new game that starts only once every invited player
 * has accepted. It is not a game and is never in the games list.
 */
export interface Challenge {
  id: string;
  type: string;
  /** Yatzy: "forced" or "free"; otherwise null. */
  mode: 'forced' | 'free' | null;
  /** Word duel only: the language both words and all guesses are in. */
  language?: DuelLanguage;
  /** Chess and Fischer Random on a backend that knows the setting (#190): Undo before sending, or not. */
  moveGrace?: boolean;
  state: 'pending' | 'started' | 'declined' | 'cancelled';
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** The finished game this is a rematch of, while that game exists. */
  rematchOf: string | null;
  host: PlayerSummary;
  /** In turn order. */
  seats: ChallengeSeat[];
  yourResponse: 'host' | 'accepted' | 'pending';
  /** How many invited players have not accepted yet. */
  awaiting: number;
  /** The game, once everyone has accepted. */
  gameId: string | null;
  /** Host only, while the link's seat is open: the address typed when inviting. */
  invitedEmail?: string;
}

/** What the holder of a challenge link sees before deciding (#133). */
export interface ChallengeLinkPreview {
  host: { displayName: string };
  type: string;
  /** Word duel only. */
  language?: DuelLanguage;
  /** Chess and Fischer Random on a backend that knows the setting (#190). */
  moveGrace?: boolean;
  /** `open`: can be answered. `own`: the viewer sent it. Otherwise where the viewer's own answer stands. */
  state: 'open' | 'own' | 'accepted' | 'started' | 'declined' | 'cancelled';
  challengeId?: string;
  gameId?: string | null;
}

/** A friendly reason offered when declining. */
export type DeclinePreset = 'unknown_game' | 'no_time';
export type DeclineReason = { preset: DeclinePreset } | { text: string } | Record<string, never>;

/** A challenge the reader hosted or had accepted ended without a game (#133). Kept until acknowledged. */
export interface Notice {
  id: string;
  kind: 'challenge_declined' | 'challenge_cancelled';
  createdAt: string;
  challengeId: string;
  type: string;
  mode: 'forced' | 'free' | null;
  /** Word duel only. */
  language?: DuelLanguage;
  /** Who declined or cancelled; null when it ended without anyone doing so. */
  actor: { displayName: string } | null;
  reason: { preset: DeclinePreset | null; text: string | null } | null;
}

/** What the backend offers (#133). A backend from before challenges has no such answer (404). */
/**
 * The statements at a game as the server shows them to one seated player (#188): the player's
 * own with its version, the others' current text by seat and nothing else about them.
 */
export interface Statements {
  you: { text: string | null; version: number };
  others: { seat: string; text: string }[];
  /** Publishing and replacing: while the game is not finished. */
  canPublish: boolean;
  /** Clearing one's own current text: also once the game is over. */
  canClear: boolean;
  limits: { characters: number; lineBreaks: number };
}

export interface Contract {
  level: number;
  challenges: boolean;
  /** A backend that lets a player resign from a Yatzy table (#135). */
  yatzyResignation?: boolean;
  /** A backend that can delete a player's profile (#137). */
  profileDeletion?: boolean;
  /** A backend that can end this browser's credential when the player logs out (#174). */
  logout?: boolean;
  /** A backend that knows Word duel (#176). Without it the site does not offer the game. */
  wordDuel?: boolean;
  /** A backend that keeps statements at games (#188). Without it the site shows none and asks for none. */
  statements?: boolean;
  /** A backend that knows the chess grace setting (#190). Without it the site offers no choice, sends none and holds no move. */
  moveGrace?: boolean;
  /** `refused` once the owner has cut over: games then start through challenges only. */
  legacyStarts: 'allowed' | 'refused';
}

/** Who a challenge is for. */
export type ChallengeTarget =
  /** `moveGrace`: chess types only, and only to a backend whose contract names the setting (#190). */
  | { type: string; friendPlayerId: string; moveGrace?: boolean }
  | { type: string; friendEmail: string; moveGrace?: boolean }
  | { type: 'yatzy'; mode: 'forced' | 'free'; friendPlayerIds: string[] }
  | { type: 'wordduel'; language: DuelLanguage; friendPlayerId: string }
  | { type: 'wordduel'; language: DuelLanguage; friendEmail: string }
  | { rematchOf: string };

export type GameAction =
  | { type: 'move'; from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n' }
  /** Fischer Random only: castling is never sent as a king move. */
  | { type: 'castle'; side: 'kingside' | 'queenside' }
  | { type: 'resign' };

interface Named {
  displayName: string;
}

/** What deleting the player's profile would do right now (#137), and the token that stands for it. */
export interface ProfileDeletion {
  impact: {
    /** Ongoing chess and Fischer Random games: the opponent wins each by resignation. */
    resigns: { gameId: string; type: string; opponent: Named | null }[];
    /** Ongoing Yatzy tables, and what leaving does to each by the resignation rules. */
    leavesTables: {
      gameId: string;
      type: string;
      mode: string | null;
      others: Named[];
      effect: 'others_play_on' | 'last_player_wins' | 'ends_by_scorecards';
      winner: Named | null;
      winners: Named[] | null;
    }[];
    /** Own games from before challenges that nobody joined: removed. */
    cancelsWaitingGames: { gameId: string; type: string }[];
    /** Pending challenges: cancelled as host, declined as guest; `told` get a notice. */
    cancelsChallenges: { challengeId: string; type: string; role: 'host' | 'guest'; told: Named[] }[];
    /**
     * Word duels under way (#176), from a backend that knows them. `no_result`: a word is still to
     * be locked, so nobody wins and no word is shown. `forfeit`: both are locked, the opponent wins.
     */
    endsDuels?: { gameId: string; type: string; language: DuelLanguage | null; opponent: Named | null; effect: 'no_result' | 'forfeit' }[];
    keeps: { finishedGames: number };
    removes: { connections: number; friendInvitations: number; devices: number };
  };
  impactToken: string;
  irreversible: true;
}

/** The server answered with an error. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly game?: AnyGame,
    /** With `deletion_changed` (#93): who deleting the game affects now. */
    readonly deletion?: { gameId: string; removesFromPlayWith: PlayerSummary[] },
    /** With `challenge_closed` and `challenge_started` (#133): the challenge as it now stands. */
    readonly challenge?: Challenge,
    /** With `impact_changed` (#138): what deleting the profile would do now. */
    readonly profileDeletion?: ProfileDeletion,
    /** With a refused statement write (#188): the statements as they stand now. */
    readonly statements?: Statements,
    /** With `statement_characters` (#188): the kind of character refused. Never the text. */
    readonly kind?: string,
  ) {
    super(message);
  }
}

/** The server could not be reached, or did not answer in time. Nothing is known to be saved. */
export class NetworkError extends Error {
  constructor(
    message: string,
    /** True when no answer came within the time limit (as opposed to a refused or dropped connection). */
    readonly timedOut = false,
  ) {
    super(message);
  }
}

/**
 * The request was not sent, or its answer was not handed on: its credential is no longer the one
 * this browser holds (#174). Another tab logged out, or someone else entered there. To a page it
 * is a request that got no answer; the app then shows whoever the browser holds now. A write may
 * have been carried out for the earlier player, who finds it when they are back.
 */
export class SessionEndedError extends NetworkError {}

// Asked before every request that carries a credential, once the app has said how (#174): a tab
// whose player has left the browser sends nothing more for that player, also when no event told it.
let sessionGuard: ((credential: string) => boolean) | null = null;
export function guardSessions(guard: ((credential: string) => boolean) | null): void {
  sessionGuard = guard;
}

const TIMEOUT_MS = 10_000;
/** The backend contract this client knows (docs/backend.md, "Client declaration"). */
export const CONTRACT_LEVEL = 3;

/** Configured URL, or the local Supabase stack on the host serving the page (works from a phone on the LAN). */
export function apiBaseUrl(): string {
  const configured = import.meta.env.VITE_GAME_API_URL as string | undefined;
  if (configured) return configured.replace(/\/+$/, '');
  return `${window.location.protocol}//${window.location.hostname}:56321/functions/v1/game-api`;
}

/**
 * How a request may be repeated after a momentary server failure.
 * - 'safe': repeating cannot do anything twice (reads, and writes the server deduplicates by
 *   request ID or by design). Repeated after network failures and 500/502/503/504.
 * - 'never': not repeated automatically. For writes the server cannot deduplicate: no status
 *   (not even 503) proves the server did not apply them, so only the player decides to try again.
 */
type Repeat = 'safe' | 'never';

/** Pauses before each repeat. Short: these failures are a server worker restarting. */
export const RETRY_DELAYS_MS = [400, 1200];

function repeatable(error: unknown, repeat: Repeat): boolean {
  if (repeat === 'never') return false;
  if (error instanceof ApiError) return [500, 502, 503, 504].includes(error.status);
  // A timeout already cost 10 s; repeating it would leave the player waiting far too long.
  return error instanceof NetworkError && !error.timedOut;
}

async function request<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  credential?: string,
  body?: unknown,
  repeat: Repeat = 'safe',
  /** For the two requests made on purpose with a credential the browser has already forgotten. */
  afterLeaving = false,
): Promise<T> {
  // Every game request says which game types this client can show (#53); the server sends no
  // others. It also declares the contract level this client knows (#133): 2 is challenges.
  const url = path === '/players' ? path : `${path}${path.includes('?') ? '&' : '?'}types=${SUPPORTED_TYPES.join(',')}&contract=${CONTRACT_LEVEL}`;
  // Asked before sending and again when the answer is there: the browser may have changed hands
  // while the request was under way. Its answer, good or bad, is then the earlier player's. It is
  // dropped here, for every page at once, and never reaches whoever the page shows next.
  const left = () => credential !== undefined && !afterLeaving && sessionGuard !== null && !sessionGuard(credential);
  const gone = () => new SessionEndedError('This browser is no longer signed in as that player.');
  for (let attempt = 0; ; attempt++) {
    if (left()) throw gone();
    try {
      const answer = await attemptRequest<T>(method, url, credential, body);
      if (left()) throw gone();
      return answer;
    } catch (error) {
      if (error instanceof SessionEndedError) throw error;
      if (left()) throw gone();
      if (attempt >= RETRY_DELAYS_MS.length || !repeatable(error, repeat)) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

async function attemptRequest<T>(method: 'GET' | 'POST' | 'DELETE', path: string, credential?: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(credential ? { 'X-Device-Credential': credential } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new NetworkError('Could not reach the game server.', controller.signal.aborted);
  } finally {
    clearTimeout(timer);
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // fall through with null
  }
  if (!response.ok) {
    const error = (
      data as {
        error?: { code?: string; message?: string; game?: AnyGame; deletion?: ApiError['deletion']; challenge?: Challenge; statements?: Statements; kind?: string };
      } | null
    )?.error;
    const game = error?.game ? withCommonFields(error.game) : undefined;
    const deletion = Array.isArray(error?.deletion?.removesFromPlayWith) ? error.deletion : undefined;
    const challenge = error?.challenge && Array.isArray(error.challenge.seats) ? error.challenge : undefined;
    // The same key carries what a profile deletion would do (`impact_changed`): told apart by shape.
    const profile = (error?.deletion as unknown as ProfileDeletion | undefined)?.impact ? (error!.deletion as unknown as ProfileDeletion) : undefined;
    const statements = isStatements(error?.statements) ? error.statements : undefined;
    const kind = typeof error?.kind === 'string' ? error.kind : undefined;
    throw new ApiError(response.status, error?.code ?? 'unknown', error?.message ?? 'Request failed.', game, deletion, challenge, profile, statements, kind);
  }
  if (data && typeof data === 'object') {
    const body = data as { game?: AnyGame; games?: AnyGame[] };
    if (body.game) body.game = withCommonFields(body.game);
    if (Array.isArray(body.games)) body.games = body.games.map(withCommonFields);
  }
  return data as T;
}

/**
 * A backend from before #53 sends chess games without the common `turn` and `moveCount`.
 * The web client publishes on merge, before the owner deploys the backend, so fill them in
 * from the chess view rather than show "undefined moves" in the meantime.
 */
function withCommonFields(game: AnyGame): AnyGame {
  if (isTable(game) || isDuel(game)) return game;
  const chess: SharedGame = game;
  if ((chess.turn !== undefined && chess.moveCount !== undefined) || !chess.chess) return chess;
  return { ...chess, turn: chess.turn ?? chess.chess.turn, moveCount: chess.moveCount ?? chess.chess.moves.length };
}

/** Whether this is the statements of a game in the shape the site reads; anything else is not shown. */
function isStatements(value: unknown): value is Statements {
  const s = value as Statements | undefined;
  return (
    !!s &&
    typeof s === 'object' &&
    !!s.you &&
    (s.you.text === null || typeof s.you.text === 'string') &&
    Number.isInteger(s.you.version) &&
    Array.isArray(s.others) &&
    s.others.every((other) => typeof other?.seat === 'string' && typeof other.text === 'string')
  );
}

// Statements (#189). A backend that keeps them says so in its contract; only then is a game
// asked for with its statements, in the same request the page already makes. What comes back is
// handed to whoever listens (the statement store), so no page has to carry it.
let statementsOffered = false;
export function offerStatements(offered: boolean): void {
  statementsOffered = offered;
}
type StatementSink = (credential: string, gameId: string, statements: Statements, order: number) => void;
let statementSink: StatementSink | null = null;
export function listenForStatements(sink: StatementSink | null): void {
  statementSink = sink;
}
// Every request that can bring statements back takes a number when it is made. Answers do not
// always come back in the order they were asked for; the listener uses the number to keep an
// older answer from replacing a newer one.
let asked = 0;
export function statementOrder(): number {
  asked += 1;
  return asked;
}
function heard<T extends { statements?: Statements }>(credential: string, gameId: string, answer: T, order: number): T {
  if (isStatements(answer.statements)) statementSink?.(credential, gameId, answer.statements, order);
  else delete answer.statements;
  return answer;
}

/** A statement write: always against the version the author was editing. */
export type StatementWrite = { requestId: string; expectedVersion: number } & ({ op: 'publish'; text: string } | { op: 'clear' });

export const gameApi = {
  /**
   * Email entry (prototype, #29): opens the player with this email in this browser, or creates one
   * when `displayName` is given and the email is new (`player_not_found` without it). Safe to
   * repeat: a repeat reaches the same player and leaves the player's other browsers signed in.
   */
  enterPlayer: (email: string, displayName?: string) =>
    request<{ player: PlayerSummary & { email: string }; deviceCredential: string; created: boolean }>(
      'POST',
      '/players',
      undefined,
      displayName === undefined ? { email } : { email, displayName },
    ),
  me: (credential: string) => request<{ player: PlayerSummary & { email: string } }>('GET', '/me', credential),
  /**
   * Log out (#174): the server ends this credential, and nothing else. Sent once and never
   * repeated by itself. `401` means the credential already does not work, which is the same
   * result; no answer at all leaves it unknown whether it was ended.
   */
  logOut: (credential: string) => request<{ loggedOut: true }>('POST', '/logout', credential, undefined, 'never', true),
  listGames: (credential: string) => request<{ games: AnyGame[] }>('GET', '/games', credential),
  /**
   * Finished chess-family games per opponent with an exact tally, and finished tables on their
   * own list (absent from a backend before #85).
   */
  history: (credential: string) => request<{ history: HistoryEntry[]; tables?: TableResult[]; duels?: DuelHistoryEntry[] }>('GET', '/history', credential),
  /** A new game with the same two players, colours swapped. Both players asking get the same game. */
  rematch: (credential: string, id: string) =>
    request<{ game: SharedGame; duplicate: boolean }>('POST', `/games/${encodeURIComponent(id)}/rematch`, credential),
  getGame: async (credential: string, id: string) => {
    const order = statementOrder();
    return heard(credential, id, await request<{ game: AnyGame; statements?: Statements }>('GET', `/games/${encodeURIComponent(id)}${statementsOffered ? '?statements=1' : ''}`, credential), order);
  },
  /**
   * Publish, replace or clear the player's own statement at a game (#188). The server recognises
   * an exact repeat of the latest write by its request ID, so repeating after a lost answer is
   * safe; an older write repeated is answered `stale_statement` and is never applied.
   */
  writeStatement: async (credential: string, id: string, write: StatementWrite) => {
    const order = statementOrder();
    try {
      return heard(credential, id, await request<{ statements: Statements; duplicate: boolean }>('POST', `/games/${encodeURIComponent(id)}/statement?statements=1`, credential, write), order);
    } catch (e) {
      // A refusal that says how the statement stands is news of it too.
      if (e instanceof ApiError && e.statements) statementSink?.(credential, id, e.statements, order);
      throw e;
    }
  },
  /**
   * Retrying with the same requestId (and the same friend and type) finds the same game;
   * `invitation` is null once the friend has joined.
   */
  createGame: (credential: string, friendEmail: string, requestId: string, type: string = 'chess') =>
    request<{ game: SharedGame; invitation: { token: string } | null; duplicate: boolean }>('POST', '/games', credential, {
      friendEmail,
      requestId,
      type,
    }),
  /** Everyone the player has sat at a game with, most recent shared activity first (#72). */
  /**
   * Also friends connected by an accepted invitation who share no game yet (#110): this client
   * asks for them with `friends=1` and shows "No games together yet" for them.
   */
  listOpponents: (credential: string) => request<{ opponents: PreviousOpponent[] }>('GET', '/opponents?friends=1', credential),
  /**
   * A new friend link (#110): for one friend, no game and no email. Retrying with the same
   * requestId finds the same invitation and gets a new link for it (the first may never have
   * arrived, and links are stored hashed), so it never makes a second invitation.
   */
  createFriendInvitation: (credential: string, requestId: string) =>
    request<{ invitation: PendingFriendInvitation & { token: string }; duplicate: boolean }>('POST', '/friend-invitations', credential, { requestId }),
  /** The player's own pending friend invitations, oldest first, with the cap and lifetime. */
  listFriendInvitations: (credential: string) =>
    request<{ invitations: PendingFriendInvitation[]; limit: number; validDays: number }>('GET', '/friend-invitations', credential),
  /**
   * A new link and a fresh lifetime for one pending invitation, in the same slot; its old link
   * stops working. Repeating it only replaces again, so it is safe after a lost answer.
   */
  replaceFriendInvitation: (credential: string, id: string) =>
    request<{ invitation: PendingFriendInvitation & { token: string } }>('POST', `/friend-invitations/${encodeURIComponent(id)}/replacement`, credential),
  /** Who is inviting, for the holder of a friend link; works before the holder has a player. The token goes in the body, not the address. */
  previewFriendInvitation: (token: string, credential?: string) =>
    request<{ invitation: FriendInvitationPreview }>('POST', '/friend-invitations/preview', credential, { token }),
  /** Accept a friend link: the two are connected, no game is made. The same player accepting again gets the same answer. */
  acceptFriendInvitation: (credential: string, token: string) =>
    request<{ friend: PlayerSummary; duplicate: boolean }>('POST', '/friend-invitations/accept', credential, { token }),
  /**
   * A game with a previous opponent, by player ID (#72): active at once, creator White, opponent
   * Black, no invitation. Retrying with the same requestId (same opponent and type) finds the same game.
   */
  createGameWith: (credential: string, friendPlayerId: string, requestId: string, type: string = 'chess') =>
    request<{ game: SharedGame; invitation: null; duplicate: boolean }>('POST', '/games', credential, {
      friendPlayerId,
      requestId,
      type,
    }),
  /**
   * A Yatzy table (#85) with one to three previous opponents, by player ID, seated after the
   * host in the order given and active at once. Retrying with the same requestId (same mode and
   * ordered roster) finds the same table.
   */
  createTable: (credential: string, mode: 'forced' | 'free', friendPlayerIds: string[], requestId: string) =>
    request<{ game: TableGame; invitation: null; duplicate: boolean }>('POST', '/games', credential, {
      type: 'yatzy',
      mode,
      friendPlayerIds,
      requestId,
    }),
  /** A throw or a score at a table. Retrying with the same requestId and intent is answered once. */
  submitTableAction: (credential: string, id: string, requestId: string, expectedRevision: number, action: TableAction) =>
    request<{ game: TableGame; duplicate: boolean }>('POST', `/games/${encodeURIComponent(id)}/actions`, credential, {
      requestId,
      expectedRevision,
      action,
    }),
  /**
   * A step in a Word duel (#176): lock a word, guess, leave or resign. No revision is sent: a
   * guess names which of the player's own six it is, and the other player's guesses never refuse
   * it. Repeating the same request ID with the same action is answered once, with the game as
   * it is now. The word travels in the body only.
   */
  submitDuelAction: (credential: string, id: string, requestId: string, action: DuelAction) =>
    request<{ game: DuelGame; duplicate: boolean }>('POST', `/games/${encodeURIComponent(id)}/actions`, credential, { requestId, action }),
  /**
   * What deleting a finished game would do, for the confirmation (#93): the co-players who would
   * leave this player's "Play with" list because it is the last game they share.
   */
  deletionPreview: (credential: string, id: string) =>
    request<{ deletion: { gameId: string; removesFromPlayWith: PlayerSummary[] } }>(
      'GET',
      `/games/${encodeURIComponent(id)}/deletion`,
      credential,
    ),
  /**
   * Delete a finished game for everyone (#93). `warned` is who the confirmation said would leave
   * "Play with"; if that is no longer who would, nothing is deleted (`409 deletion_changed`, with
   * the current list). Never repeated automatically: a repeat after a lost reply would be told
   * "not found", which the caller must be the one to interpret.
   */
  deleteGame: (credential: string, id: string, warned: string[]) =>
    request<{ deleted: true; gameId: string; removesFromPlayWith: PlayerSummary[] }>(
      'DELETE',
      `/games/${encodeURIComponent(id)}?warned=${warned.map(encodeURIComponent).join(',')}`,
      credential,
      undefined,
      'never',
    ),
  /**
   * The recipient email of the creator's own game that nobody has joined yet (#110, #113). For
   * anyone else, or once someone has joined, the server refuses.
   */
  pendingInvitation: (credential: string, gameId: string) =>
    request<{ invitation: { gameId: string; invitedEmail: string; createdAt: string } }>('GET', `/games/${encodeURIComponent(gameId)}/invitation`, credential),
  /** A new invitation link for the creator of a game nobody has joined; earlier links stop working. */
  renewInvitation: (credential: string, id: string) =>
    request<{ game: SharedGame; invitation: { token: string } }>(
      'POST',
      `/games/${encodeURIComponent(id)}/invitation`,
      credential,
    ),
  redeemInvitation: (credential: string, token: string) =>
    request<{ game: SharedGame }>('POST', '/invitations/redeem', credential, { token }),
  // ---------- challenges (#133, #134): every invited player accepts before a game starts ----------

  /** What this backend offers. `404` (an ApiError) from a backend before challenges. No credential. */
  contract: () => request<{ contract: Contract }>('GET', '/contract'),
  /**
   * A new challenge. Retrying with the same requestId and target finds the same challenge (with
   * a fresh link while a link seat is open), and never makes one again after it was declined,
   * cancelled or its game deleted. `link` is for a challenge by email, to send by hand.
   */
  createChallenge: (credential: string, requestId: string, target: ChallengeTarget) =>
    request<{ challenge: Challenge; link: { token: string } | null; duplicate: boolean }>('POST', '/challenges', credential, { requestId, ...target }),
  /** Pending challenges: those awaiting this player's answer, and those they sent or have accepted. */
  listChallenges: (credential: string) => request<{ incoming: Challenge[]; outgoing: Challenge[]; limit: number }>('GET', '/challenges', credential),
  getChallenge: (credential: string, id: string) => request<{ challenge: Challenge }>('GET', `/challenges/${encodeURIComponent(id)}`, credential),
  /** Accept: repeatable. `game` is set once this was the last acceptance, and on every repeat after it. */
  acceptChallenge: (credential: string, id: string) =>
    request<{ challenge: Challenge; game: AnyGame | null }>('POST', `/challenges/${encodeURIComponent(id)}/accept`, credential),
  /** Decline, with an optional reason: repeatable by the same player. Ends the challenge for everyone. */
  declineChallenge: (credential: string, id: string, reason: DeclineReason) =>
    request<{ challenge: Challenge }>('POST', `/challenges/${encodeURIComponent(id)}/decline`, credential, reason),
  /** The host cancels their own pending challenge: repeatable. */
  cancelChallenge: (credential: string, id: string) =>
    request<{ challenge: Challenge }>('POST', `/challenges/${encodeURIComponent(id)}/cancel`, credential),
  /** Who invites the holder of a challenge link, and to what. Works before the holder has a player. The token goes in the body. */
  previewChallengeLink: (token: string, credential?: string) =>
    request<{ challenge: ChallengeLinkPreview }>('POST', '/challenges/link/preview', credential, { token }),
  /** Take the link's seat and accept in one step: repeatable by the same player. */
  acceptChallengeLink: (credential: string, token: string) =>
    request<{ challenge: Challenge; game: AnyGame | null }>('POST', '/challenges/link/accept', credential, { token }),
  /** Take the link's seat and decline in one step: repeatable by the same player. */
  declineChallengeLink: (credential: string, token: string, reason: DeclineReason) =>
    request<{ challenge: Challenge }>('POST', '/challenges/link/decline', credential, { token, ...reason }),
  // ---------- deleting the player's own profile (#137, #138) ----------

  /** What deleting the profile would do now. Changes nothing. */
  profileDeletionPreview: (credential: string) => request<{ deletion: ProfileDeletion }>('GET', '/profile/deletion', credential),
  /**
   * Delete the profile. The typed email travels in the body only, never in the address. The
   * server remembers a completed request for 24 hours by this credential and `requestId`, so a
   * repeat after a lost answer is told it was done (`duplicate`) and can do nothing else: safe
   * to repeat. `409 impact_changed` (with the current preview) and `422` delete nothing.
   */
  deleteProfile: (credential: string, requestId: string, email: string, impactToken: string) =>
    request<{ deleted: true; duplicate?: boolean }>('POST', '/profile/deletion', credential, { requestId, email, impactToken }),
  /**
   * Ask whether an earlier deletion request went through, when its answer was lost. It carries
   * no email and no confirmation, so it cannot delete anything: a completed request answers
   * `deleted`, a profile that is still there answers `422`, and `401` means this browser is
   * signed out (which is also what a completed deletion looks like after a day).
   */
  profileDeletionOutcome: (credential: string, requestId: string) =>
    request<{ deleted: true; duplicate?: boolean }>('POST', '/profile/deletion', credential, { requestId }, 'safe', true),
  /** Notices not yet acknowledged, oldest first. */
  listNotices: (credential: string) => request<{ notices: Notice[] }>('GET', '/notices', credential),
  /** Read and done: the notice and its reason are deleted. Repeatable. */
  acknowledgeNotice: (credential: string, id: string) =>
    request<{ acknowledged: true }>('POST', `/notices/${encodeURIComponent(id)}/acknowledge`, credential),
  /**
   * Cancel a waiting game nobody joined (creator only): the game, its link and any saved opening
   * are deleted and no result is recorded. `409 already_joined` (with the game) if someone joined
   * first. Never repeated automatically: after a lost reply a repeat is told "not found", which
   * the caller must be the one to interpret.
   */
  cancelWaitingGame: (credential: string, id: string) =>
    request<{ cancelled: true; gameId: string }>('POST', `/games/${encodeURIComponent(id)}/cancel`, credential, undefined, 'never'),
  submitAction: (credential: string, id: string, requestId: string, expectedRevision: number, action: GameAction) =>
    request<{ game: SharedGame; duplicate: boolean }>('POST', `/games/${encodeURIComponent(id)}/actions`, credential, {
      requestId,
      expectedRevision,
      action,
    }),
};
