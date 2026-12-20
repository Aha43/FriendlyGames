// Word duel rules (#175; Sprint 12). Dependency-free and deterministic: no randomness, no clock,
// no dictionary. The same module is meant for the Edge Function (which alone ever holds the
// secret words) and for tests; a browser gets nothing from here but the word format check and
// the caller's view the server made with `viewFor`.
//
// Two players each set a secret five-letter word for the other. Both words lock before either
// may guess. Each then has six guesses at the other's word, independently: no turns, no clock.
// One solver beats a non-solver; if both solve, fewer guesses wins; otherwise a draw. Leaving
// before both words are locked ends the game with no result; after that it is a forfeit.

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;
export const SCHEMA_VERSION = 1;

export const LANGUAGES = ['en', 'no'] as const;
/** `en`: A–Z. `no`: A–Z and Æ Ø Å (Bokmål and Nynorsk alike). */
export type Language = (typeof LANGUAGES)[number];
/** 0 is the first seat (the challenger), 1 the second. Nothing in the rules prefers either. */
export type SeatIndex = 0 | 1;
/** The clue for one letter of a guess. */
export type Clue = 'correct' | 'present' | 'absent';

export type RuleError = { code: string; message: string };

// ---------- words ----------

// The letters of each language, as explicit code points: lower case to its upper case. Case is
// mapped by this table and by nothing else. JavaScript's own case functions follow Unicode's
// full mappings, under which "ß" becomes "SS" (one letter turning into two) and "İ" lower-cases
// to two code points; neither may ever stand in for a letter here.
const ASCII: [number, number][] = Array.from({ length: 26 }, (_, i) => [0x61 + i, 0x41 + i]);
const NORWEGIAN: [number, number][] = [
  [0xe6, 0xc6], // æ Æ
  [0xf8, 0xd8], // ø Ø
  [0xe5, 0xc5], // å Å
];
function table(pairs: [number, number][]): Map<number, string> {
  const letters = new Map<number, string>();
  for (const [lower, upper] of pairs) {
    letters.set(lower, String.fromCodePoint(upper));
    letters.set(upper, String.fromCodePoint(upper));
  }
  return letters;
}
const LETTERS: Record<Language, Map<number, string>> = { en: table(ASCII), no: table([...ASCII, ...NORWEGIAN]) };

/** The alphabet of a language, upper case, in keyboard order of the extra letters. */
export function alphabet(language: Language): string[] {
  return [...new Set(LETTERS[language].values())];
}

export const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language);

// Surrounding white space is dropped: the Unicode White_Space characters, spelled out so that the
// set is the same in every runtime. Nothing else is removed, and nothing inside the word.
const SPACE = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i)]);

const WORD_LENGTH_ERROR: RuleError = { code: 'word_length', message: `A word has exactly ${WORD_LENGTH} letters.` };
const WORD_LETTERS_ERROR = (language: Language): RuleError => ({
  code: 'word_letters',
  message: language === 'no' ? 'Only the letters A–Z, Æ, Ø and Å can be used.' : 'Only the letters A–Z can be used.',
});

/**
 * A word or a guess as it is compared and stored: surrounding white space dropped, NFC, upper
 * case by the table above, exactly five letters of the language. Anything else is refused, never
 * repaired: no letter is transliterated (é is not E, ö is not Ø), and a sixth letter is an error.
 * The message never repeats the input.
 */
export function normalizeWord(language: Language, input: unknown): { word: string } | { error: RuleError } {
  if (typeof input !== 'string') return { error: WORD_LETTERS_ERROR(language) };
  // NFC first: "A" + combining ring is Å, and the Ångström sign is Å. Only then is anything counted.
  let points = Array.from(input.normalize('NFC'), (char) => char.codePointAt(0)!);
  let start = 0;
  let end = points.length;
  while (start < end && SPACE.has(points[start])) start++;
  while (end > start && SPACE.has(points[end - 1])) end--;
  points = points.slice(start, end);
  const letters = points.map((point) => LETTERS[language].get(point));
  if (letters.some((letter) => letter === undefined)) return { error: WORD_LETTERS_ERROR(language) };
  if (letters.length !== WORD_LENGTH) return { error: WORD_LENGTH_ERROR };
  return { word: letters.join('') };
}

/** Whether a stored word is exactly what `normalizeWord` would have stored. */
const isCanonical = (language: Language, word: unknown): word is string => {
  if (typeof word !== 'string') return false;
  const normal = normalizeWord(language, word);
  return 'word' in normal && normal.word === word;
};

/**
 * The clues for a guess against a target (both canonical). Letters in the right place are
 * marked first. Each remaining letter of the guess, left to right, is `present` only while the
 * target still has an unmatched copy of it; every further copy is `absent`.
 */
export function cluesFor(target: string, guess: string): Clue[] {
  const t = Array.from(target);
  const g = Array.from(guess);
  const clues: Clue[] = g.map(() => 'absent');
  const left = new Map<string, number>();
  for (let i = 0; i < g.length; i++) {
    if (g[i] === t[i]) clues[i] = 'correct';
    else left.set(t[i], (left.get(t[i]) ?? 0) + 1);
  }
  for (let i = 0; i < g.length; i++) {
    if (clues[i] === 'correct') continue;
    const copies = left.get(g[i]) ?? 0;
    if (copies > 0) {
      clues[i] = 'present';
      left.set(g[i], copies - 1);
    }
  }
  return clues;
}

// ---------- the saved record ----------

/**
 * One thing that happened, in the order it was accepted.
 * - `word`: the seat locked its secret word (the word the OTHER seat guesses at). `null` only in
 *   a game that ended before both words were locked: the words are dropped with it.
 * - `guess`: the seat's guess at the other seat's word.
 * - `leave`: the seat left before both words were locked. The game ends with no result.
 * - `resign`: the seat gave up after both words were locked. The other seat wins.
 */
export type LogEntry =
  | { type: 'word'; seat: SeatIndex; word: string | null }
  | { type: 'guess'; seat: SeatIndex; word: string }
  | { type: 'leave'; seat: SeatIndex }
  | { type: 'resign'; seat: SeatIndex };

/** The whole saved game. It is the one place a word is kept. It is never a client view. */
export interface WordDuelRecord {
  schemaVersion: typeof SCHEMA_VERSION;
  language: Language;
  log: LogEntry[];
}

export type Phase = 'setup' | 'playing' | 'finished';
/**
 * What anyone at the table may know about a seat while the game runs. `choosing`: has not locked
 * a word. `playing`: has locked one and may still guess (or waits for the other word to be
 * locked). `finished`: guesses no more, without saying why.
 */
export type SeatStatus = 'choosing' | 'playing' | 'finished';

export type Outcome =
  /** Both finished guessing. `winner` null: a draw. */
  | { kind: 'complete'; winner: SeatIndex | null }
  /** `by` gave up after both words were locked; the other seat wins. */
  | { kind: 'forfeit'; winner: SeatIndex; by: SeatIndex }
  /** `by` left before both words were locked: no winner, no loser, no draw. */
  | { kind: 'none'; by: SeatIndex };

export interface SeatState {
  /** The word this seat set for the other. Null until locked, and after a no-result ending. */
  secret: string | null;
  locked: boolean;
  /** This seat's guesses at the other seat's word, with their clues. */
  guesses: { word: string; clues: Clue[] }[];
  solved: boolean;
  /** Solved, or out of guesses. */
  done: boolean;
}

export interface WordDuelState {
  language: Language;
  phase: Phase;
  seats: [SeatState, SeatState];
  outcome: Outcome | null;
}

const RECORD_KEYS = 'language,log,schemaVersion';

export function newRecord(language: Language): WordDuelRecord {
  return { schemaVersion: SCHEMA_VERSION, language, log: [] };
}

const other = (seat: SeatIndex): SeatIndex => (seat === 0 ? 1 : 0);
const isSeat = (value: unknown): value is SeatIndex => value === 0 || value === 1;
const invalid = (message: string): { error: RuleError } => ({ error: { code: 'invalid_record', message } });

function blank(language: Language): WordDuelState {
  const seat = (): SeatState => ({ secret: null, locked: false, guesses: [], solved: false, done: false });
  return { language, phase: 'setup', seats: [seat(), seat()], outcome: null };
}

/** Who won once both have finished guessing: the only solver, or the one with fewer guesses. */
function completed(seats: [SeatState, SeatState]): Outcome {
  const [a, b] = seats;
  let winner: SeatIndex | null = null;
  if (a.solved !== b.solved) winner = a.solved ? 0 : 1;
  else if (a.solved && b.solved && a.guesses.length !== b.guesses.length) winner = a.guesses.length < b.guesses.length ? 0 : 1;
  return { kind: 'complete', winner };
}

/** Why `seat` may not do this now, or null if it may. Decided before the word itself is looked at. */
function refusal(state: WordDuelState, seat: SeatIndex, type: LogEntry['type']): RuleError | null {
  if (state.phase === 'finished') return { code: 'game_finished', message: 'This game is over.' };
  const mine = state.seats[seat];
  if (type === 'word') return mine.locked ? { code: 'word_locked', message: 'Your word is locked and cannot be changed.' } : null;
  if (type === 'leave') {
    return state.phase === 'setup' ? null : { code: 'phase_changed', message: 'Both words are locked now: leaving would be a resignation.' };
  }
  if (state.phase !== 'playing') {
    return type === 'guess'
      ? { code: 'not_started', message: 'Both words must be locked before anyone can guess.' }
      : { code: 'phase_changed', message: 'The words are not both locked: there is nothing to resign from yet.' };
  }
  if (type === 'guess' && mine.done) {
    return { code: 'no_guesses_left', message: mine.solved ? 'You have already found the word.' : 'You have used all your guesses.' };
  }
  return null;
}

/** One accepted entry on top of a state. The entry is trusted to be well formed (see `replay`). */
function step(state: WordDuelState, entry: LogEntry): RuleError | null {
  const refused = refusal(state, entry.seat, entry.type);
  if (refused) return refused;
  const mine = state.seats[entry.seat];
  if (entry.type === 'word') {
    mine.locked = true;
    mine.secret = entry.word;
    if (state.seats[0].locked && state.seats[1].locked) state.phase = 'playing';
  } else if (entry.type === 'leave') {
    state.phase = 'finished';
    state.outcome = { kind: 'none', by: entry.seat };
    // The words set so far go with the game: nobody guessed at them, and nobody will see them.
    for (const seat of state.seats) seat.secret = null;
  } else if (entry.type === 'resign') {
    state.phase = 'finished';
    state.outcome = { kind: 'forfeit', winner: other(entry.seat), by: entry.seat };
  } else {
    const target = state.seats[other(entry.seat)].secret!;
    mine.guesses.push({ word: entry.word, clues: cluesFor(target, entry.word) });
    mine.solved = entry.word === target;
    mine.done = mine.solved || mine.guesses.length === MAX_GUESSES;
    if (state.seats[0].done && state.seats[1].done) {
      state.phase = 'finished';
      state.outcome = completed(state.seats);
    }
  }
  return null;
}

/**
 * The game a saved record describes, or an error for a record that is not one: a wrong version
 * or language, an entry of the wrong shape, a word that is not canonical, or an entry the rules
 * would not have accepted at that point. A record that fails is never shown, played or counted.
 */
export function replay(record: unknown): WordDuelState | { error: RuleError } {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return invalid('Not a saved Word duel.');
  // Exactly these three fields. Anything else is not part of a saved game, and could be a place
  // for a word to sit where no rule looks: it would outlive the clean-up of a no-result ending.
  if (Object.keys(record).sort().join() !== RECORD_KEYS) return invalid('A saved Word duel with a field it should not have.');
  const { schemaVersion, language, log } = record as Partial<WordDuelRecord>;
  if (schemaVersion !== SCHEMA_VERSION) return invalid('An unknown version of a saved Word duel.');
  if (!isLanguage(language)) return invalid('A saved Word duel in an unknown language.');
  if (!Array.isArray(log)) return invalid('A saved Word duel without its history.');
  // A game that ended with no result has dropped its words: every `word` entry then holds null,
  // and holds null in no other record.
  const last = log[log.length - 1] as LogEntry | undefined;
  const dropped = typeof last === 'object' && last !== null && last.type === 'leave';
  const state = blank(language);
  for (const raw of log as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return invalid('A saved Word duel with a broken entry.');
    const entry = raw as LogEntry;
    if (!isSeat(entry.seat)) return invalid('A saved Word duel with an unknown seat.');
    const keys = Object.keys(entry).sort().join();
    if (entry.type === 'word' || entry.type === 'guess') {
      if (keys !== 'seat,type,word') return invalid('A saved Word duel with a broken entry.');
      const absent = entry.type === 'word' && dropped && entry.word === null;
      if (!absent && !isCanonical(language, entry.word)) return invalid('A saved Word duel with a word that is not one.');
      if (entry.type === 'word' && dropped && entry.word !== null) return invalid('A game with no result that kept a word.');
    } else if (entry.type === 'leave' || entry.type === 'resign') {
      if (keys !== 'seat,type') return invalid('A saved Word duel with a broken entry.');
    } else return invalid('A saved Word duel with an unknown entry.');
    const refused = step(state, entry);
    if (refused) return invalid('A saved Word duel that the rules would not have allowed.');
  }
  return state;
}

// ---------- playing ----------

type Applied = { record: WordDuelRecord; state: WordDuelState } | { error: RuleError };

function accept(record: WordDuelRecord, entry: LogEntry): Applied {
  const state = replay(record);
  if ('error' in state) return state;
  const refused = step(state, entry);
  if (refused) return { error: refused };
  let log = [...record.log, entry];
  // Leaving before both words are locked takes the words out of the record itself.
  if (entry.type === 'leave') log = log.map((e) => (e.type === 'word' ? { ...e, word: null } : e));
  // Built from the three fields, never copied whole: what is saved is what was validated.
  return { record: { schemaVersion: SCHEMA_VERSION, language: record.language, log }, state };
}

/** A word or a guess: whether the seat may make one now is decided first, then the word itself. */
function withWord(record: WordDuelRecord, seat: SeatIndex, type: 'word' | 'guess', input: unknown): Applied {
  const state = replay(record);
  if ('error' in state) return state;
  const refused = refusal(state, seat, type);
  if (refused) return { error: refused };
  const normal = normalizeWord(record.language, input);
  return 'error' in normal ? normal : accept(record, { type, seat, word: normal.word });
}

/** `seat` locks its secret word. It cannot be changed afterwards. */
export const applyWord = (record: WordDuelRecord, seat: SeatIndex, input: unknown): Applied => withWord(record, seat, 'word', input);

/**
 * `seat` guesses at the other seat's word. Every accepted guess uses one of the six, also a
 * word guessed before. A guess that is not a word of the language is refused and uses nothing.
 */
export const applyGuess = (record: WordDuelRecord, seat: SeatIndex, input: unknown): Applied => withWord(record, seat, 'guess', input);

/** `seat` leaves before both words are locked: no result, and the words are dropped. */
export const applyLeave = (record: WordDuelRecord, seat: SeatIndex): Applied => accept(record, { type: 'leave', seat });

/** `seat` gives up after both words are locked, also after finishing its own guesses: the other seat wins. */
export const applyResign = (record: WordDuelRecord, seat: SeatIndex): Applied => accept(record, { type: 'resign', seat });

/**
 * How a player who is going away (a deleted profile) ends the game, by the phase it is in at
 * that moment: `leave` before both words are locked, `resign` after. Null in a finished game.
 */
export function departure(state: WordDuelState): 'leave' | 'resign' | null {
  return state.phase === 'setup' ? 'leave' : state.phase === 'playing' ? 'resign' : null;
}

// ---------- what a player may see ----------

export function statusOf(state: WordDuelState, seat: SeatIndex): SeatStatus {
  const s = state.seats[seat];
  // "finished" says only that the seat guesses no more: solved and out of guesses look the same.
  if (state.phase === 'finished' || s.done) return 'finished';
  return s.locked ? 'playing' : 'choosing';
}

/** What the caller may do now. */
export type Move = 'word' | 'guess' | 'leave' | 'resign';
export function movesFor(state: WordDuelState, seat: SeatIndex): Move[] {
  if (state.phase === 'finished') return [];
  if (state.phase === 'setup') return state.seats[seat].locked ? ['leave'] : ['word', 'leave'];
  return state.seats[seat].done ? ['resign'] : ['guess', 'resign'];
}

/** Whether the game waits for something only this seat can do (resigning or leaving aside). */
export function awaited(state: WordDuelState, seat: SeatIndex): boolean {
  const moves = movesFor(state, seat);
  return moves.includes('word') || moves.includes('guess');
}

export interface Board {
  /** The word this seat set for the other seat to guess. */
  word: string | null;
  guesses: { word: string; clues: Clue[] }[];
}

/** The game as ONE seat may see it. Made on the server; nothing else of the record leaves it. */
export interface WordDuelView {
  language: Language;
  phase: Phase;
  /** The caller's own seat. */
  seat: SeatIndex;
  /** The caller's word (set for the opponent) and the caller's own guesses with their clues. */
  you: Board & { status: SeatStatus; guessesLeft: number };
  /**
   * The opponent: one of three words until the game is over. Their word (the caller's target),
   * their guesses and how many they have made are present ONLY in a game that both finished or
   * that was resigned after both words were locked. Never in a game with no result.
   */
  opponent: { status: SeatStatus } & Partial<Board>;
  moves: Move[];
  /** The caller's own progress: the number the next guess must name (1–6), or null. */
  nextGuess: number | null;
  /** Null while the game runs. Seats are relative to the caller: `you`, `opponent`, or nobody. */
  outcome: null | { kind: 'complete'; winner: 'you' | 'opponent' | null } | { kind: 'forfeit'; winner: 'you' | 'opponent' } | { kind: 'none'; leftBy: 'you' | 'opponent' };
  /**
   * A number that changes exactly when something in this view changes, and never otherwise: in
   * particular not when the opponent makes a guess that does not end their guessing. It is the
   * `revision` the caller is given; the saved game's own revision is never sent.
   */
  version: number;
}

export function viewFor(state: WordDuelState, seat: SeatIndex): WordDuelView {
  const me = state.seats[seat];
  const them = state.seats[other(seat)];
  const who = (s: SeatIndex) => (s === seat ? 'you' : 'opponent');
  const revealed = state.outcome !== null && state.outcome.kind !== 'none';
  const outcome: WordDuelView['outcome'] =
    state.outcome === null
      ? null
      : state.outcome.kind === 'none'
        ? { kind: 'none', leftBy: who(state.outcome.by) }
        : state.outcome.kind === 'forfeit'
          ? { kind: 'forfeit', winner: who(state.outcome.winner) }
          : { kind: 'complete', winner: state.outcome.winner === null ? null : who(state.outcome.winner) };
  return {
    language: state.language,
    phase: state.phase,
    seat,
    you: {
      status: statusOf(state, seat),
      word: me.secret,
      guesses: me.guesses.map((guess) => ({ word: guess.word, clues: [...guess.clues] })),
      guessesLeft: state.phase === 'finished' || me.done ? 0 : MAX_GUESSES - me.guesses.length,
    },
    opponent: {
      status: statusOf(state, other(seat)),
      ...(revealed ? { word: them.secret, guesses: them.guesses.map((guess) => ({ word: guess.word, clues: [...guess.clues] })) } : {}),
    },
    moves: movesFor(state, seat),
    nextGuess: state.phase === 'playing' && !me.done ? me.guesses.length + 1 : null,
    outcome,
    version: versionFor(state, seat),
  };
}

/**
 * The caller's version of the game: one step for each thing the caller did or may be told.
 * Their own word and guesses, the opponent locking a word, the opponent finishing, the game
 * ending. An ordinary guess by the opponent moves nothing here.
 */
export function versionFor(state: WordDuelState, seat: SeatIndex): number {
  const me = state.seats[seat];
  const them = state.seats[other(seat)];
  return (me.locked ? 1 : 0) + me.guesses.length + (them.locked ? 1 : 0) + (them.done ? 1 : 0) + (state.phase === 'finished' ? 1 : 0);
}

/**
 * Whether going from `before` to `after` is something BOTH players are told: a word locked, a
 * seat finishing its guesses, the game ending. Only then may anything shared move: the saved
 * game's time of last change, and with it the order of both players' lists. An ordinary guess is
 * the guesser's own business and must leave all of that where it was.
 */
export function sharedEvent(before: WordDuelState, after: WordDuelState): boolean {
  return before.phase !== after.phase || ([0, 1] as const).some((seat) => statusOf(before, seat) !== statusOf(after, seat));
}
