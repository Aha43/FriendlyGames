// Word duel fixtures (#175): the same tables are run by the unit tests (Node) and, through
// `runSelfCheck`, inside the Edge runtime (Deno), where the words are really checked. What must
// agree between runtimes is mostly Unicode: normalization, white space and case.
import {
  applyGuess,
  applyLeave,
  applyResign,
  applyWord,
  cluesFor,
  newRecord,
  normalizeWord,
  replay,
  viewFor,
  type Clue,
  type Language,
  type SeatIndex,
  type WordDuelRecord,
} from './rules.ts';

/** [language, input, the canonical word] or [language, input, null, the error code]. */
export type WordCase = [Language, string, string] | [Language, string, null, 'word_length' | 'word_letters'];

// Escapes are used wherever two inputs would look alike in an editor.
export const WORD_CASES: WordCase[] = [
  // plain
  ['en', 'crane', 'CRANE'],
  ['en', 'CRANE', 'CRANE'],
  ['en', 'CrAnE', 'CRANE'],
  ['no', 'crane', 'CRANE'],
  ['no', 'blåbæ', 'BLÅBÆ'],
  ['no', 'ØRRET', 'ØRRET'],
  ['no', 'ærlig', 'ÆRLIG'],
  ['no', 'ÆØÅæø', 'ÆØÅÆØ'],
  // surrounding white space is dropped; inside, it is not a letter
  ['en', '  crane ', 'CRANE'],
  ['en', '\tcrane\r\n', 'CRANE'],
  ['en', '\u00a0crane\u3000', 'CRANE'], // no-break space, ideographic space
  ['en', '\u2003crane\u202f', 'CRANE'], // em space, narrow no-break space
  ['en', 'cra ne', null, 'word_letters'],
  ['en', 'cr ne', null, 'word_letters'],
  ['en', '\u200bcrane', null, 'word_letters'], // zero-width space is not white space
  ['en', 'crane\ufeff', null, 'word_letters'], // nor is a byte-order mark
  ['en', 'cra\u00adne', null, 'word_letters'], // soft hyphen
  // exactly five
  ['en', '', null, 'word_length'],
  ['en', '     ', null, 'word_length'],
  ['en', 'cran', null, 'word_length'],
  ['en', 'cranes', null, 'word_length'],
  ['en', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', null, 'word_length'],
  ['no', 'blåbær', null, 'word_length'],
  // not letters
  ['en', 'cr4ne', null, 'word_letters'],
  ['en', '12345', null, 'word_letters'],
  ['en', 'cra-e', null, 'word_letters'],
  ['en', "can't", null, 'word_letters'],
  ['en', 'cran.', null, 'word_letters'],
  ['en', 'cra_e', null, 'word_letters'],
  ['en', '😀😀😀😀😀', null, 'word_letters'],
  ['en', 'cran😀', null, 'word_letters'],
  // the Norwegian letters belong to Norwegian only
  ['en', 'ærlig', null, 'word_letters'],
  ['en', 'børse', null, 'word_letters'],
  ['en', 'gråte', null, 'word_letters'],
  // Å: composed, decomposed (A + combining ring) and the Ångström sign are one letter after NFC
  ['no', 'gr\u00e5te', 'GRÅTE'],
  ['no', 'gra\u030ate', 'GRÅTE'],
  ['no', 'GRA\u030aTE', 'GRÅTE'],
  ['no', 'gr\u212bte', 'GRÅTE'],
  ['no', 'gr\u00c5te', 'GRÅTE'],
  ['en', 'gra\u030ate', null, 'word_letters'], // still Å, and English has none
  // five letters is counted after NFC, not before
  ['no', 'a\u030aa\u030aa\u030aa\u030aa\u030a', 'ÅÅÅÅÅ'],
  ['no', 'a\u030aaaaa', 'ÅAAAA'],
  // Ø and Æ have no decomposition: look-alikes are other characters and are refused
  ['no', 'bo\u0338rse', null, 'word_letters'], // o + combining long solidus
  ['no', 'b\u2205rse', null, 'word_letters'], // empty-set sign
  ['no', 'b\u0153rse', null, 'word_letters'], // œ
  ['no', 'aerli', 'AERLI'], // "ae" is two letters, never Æ
  ['no', 'b\u00f6rse', null, 'word_letters'], // ö is not Ø
  ['no', 'b\u00e4rse', null, 'word_letters'], // ä is not Æ
  // no accent is stripped
  ['en', 'caf\u00e9s', null, 'word_letters'], // é
  ['en', 'cafe\u0301s', null, 'word_letters'], // e + combining acute, which NFC makes é
  ['no', 'id\u00e9er', null, 'word_letters'],
  ['en', 'na\u00efve', null, 'word_letters'],
  ['en', 'pi\u00f1at', null, 'word_letters'],
  // letters whose case mapping is not one-to-one, or not what it seems
  ['en', 'stra\u00df', null, 'word_letters'], // five characters, and ß is not a letter here
  ['en', 'gro\u00dfe', null, 'word_letters'], // ß: upper-cases to "SS", which would make six letters
  ['en', 'gro\u1e9ee', null, 'word_letters'], // capital ẞ
  ['en', '\u0130stan', null, 'word_letters'], // İ: lower-cases to two code points
  ['en', 'k\u0131sm\u0131', null, 'word_letters'], // dotless ı: upper-cases to I
  ['en', '\ufb01nch', null, 'word_letters'], // the "fi" ligature: four characters that upper-case to five letters
  ['en', '\ufb01ncha', null, 'word_letters'],
  ['en', '\u01c6ungl', null, 'word_letters'], // the ǆ digraph
  ['en', '\u212aings', 'KINGS'], // the Kelvin sign IS the letter K to NFC, as the Ångström sign is Å
  // look-alikes from other scripts and widths
  ['en', '\u0441rane', null, 'word_letters'], // Cyrillic с
  ['en', '\u0391BCDE', null, 'word_letters'], // Greek Α
  ['en', '\uff43rane', null, 'word_letters'], // fullwidth c
  ['en', '\uff21\uff22\uff23\uff24\uff25', null, 'word_letters'],
];

/** [target, guess, clues as five letters: c correct, p present, a absent]. Worked out by hand. */
export type ClueCase = [string, string, string];

export const CLUE_CASES: ClueCase[] = [
  // no repeated letters
  ['CRANE', 'CRANE', 'ccccc'],
  ['CRANE', 'SLOTH', 'aaaaa'],
  ['CRANE', 'NACRE', 'ppppc'],
  ['CRANE', 'REACT', 'ppcpa'],
  ['CRANE', 'CRATE', 'cccac'],
  ['CRANE', 'TRACE', 'accpc'],
  // one letter five times in the guess
  ['CRANE', 'EEEEE', 'aaaac'],
  ['EERIE', 'EEEEE', 'ccaac'],
  ['SLOTH', 'EEEEE', 'aaaaa'],
  ['AAAAA', 'AAAAA', 'ccccc'],
  ['AAAAA', 'BBBBB', 'aaaaa'],
  ['AAAAB', 'BBBBB', 'aaaac'],
  ['BAAAA', 'BBBBB', 'caaaa'],
  ['LEVEL', 'EEEEE', 'acaca'],
  ['ROBOT', 'OOOOO', 'acaca'],
  ['ABBEY', 'BBBBB', 'accaa'],
  ['ALLOY', 'LLLLL', 'accaa'],
  // more copies in the guess than in the target: only as many are marked as the target has
  ['CRANE', 'ERASE', 'accac'],
  ['CRANE', 'EERIE', 'aapac'],
  ['ABBEY', 'KEBAB', 'apcpp'],
  ['ABBEY', 'BABES', 'ppcca'],
  ['LEVEL', 'ELLEE', 'pppca'],
  ['ALLOY', 'LLAMA', 'pcpaa'],
  ['ROBOT', 'OTTER', 'ppaap'],
  ['HELLO', 'LLAMA', 'ppaaa'],
  // more copies in the target than in the guess
  ['EERIE', 'CRANE', 'apaac'],
  ['LLAMA', 'ALLOY', 'pcpaa'],
  ['GEESE', 'ELEGY', 'pacpa'],
  // an exact match and a misplaced copy of the same letter
  ['SPEED', 'ERASE', 'paapp'],
  ['SPEED', 'ABIDE', 'aaapp'],
  ['SPEED', 'STEAL', 'cacaa'],
  ['SPEED', 'CREPE', 'aacpp'],
  ['SPEED', 'EEEED', 'aaccc'],
  ['SPEED', 'DEEDS', 'ppcap'],
  ['ROBOT', 'BOOST', 'pcpac'],
  ['BANAL', 'ANNAL', 'paccc'],
  // the exact match takes the target's only copy, though a misplaced copy comes first in the guess
  ['CRANE', 'NANNY', 'apaca'],
  ['HELLO', 'LOLLY', 'apcca'],
  // the Norwegian letters are letters like any other
  ['BLÅBÆ', 'ÆBLÅB', 'ppppp'],
  ['ØRRET', 'RØRER', 'ppcca'],
  ['ÅÅÅÆØ', 'ÅÆØÅÅ', 'cpppp'],
];

const LETTER: Record<string, Clue> = { c: 'correct', p: 'present', a: 'absent' };
export const cluesOf = (pattern: string): Clue[] => Array.from(pattern, (letter) => LETTER[letter]);

/**
 * The clue rule stated a second time, as counting, without the two passes of `cluesFor`:
 * `correct` exactly where the letters agree; and for every letter, among the places that do not
 * agree, as many `present` as the smaller of its copies in the guess and in the target, given to
 * the leftmost of them.
 */
export function cluesByCounting(target: string, guess: string): Clue[] {
  const t = Array.from(target);
  const g = Array.from(guess);
  return g.map((letter, i) => {
    if (letter === t[i]) return 'correct';
    const inTarget = t.filter((other, j) => other === letter && g[j] !== other).length;
    const before = g.slice(0, i).filter((other, j) => other === letter && t[j] !== other).length;
    return before < inTarget ? 'present' : 'absent';
  });
}

/** Every word of `length` letters over `letters`. */
export function wordsOver(letters: string[], length: number): string[] {
  let words = [''];
  for (let i = 0; i < length; i++) words = words.flatMap((word) => letters.map((letter) => word + letter));
  return words;
}

// ---------- whole games ----------

export type Play = ['word' | 'guess', SeatIndex, string] | ['leave' | 'resign', SeatIndex];

/** Plays a script; throws on the first refused step, naming it. */
export function play(language: Language, script: Play[]): WordDuelRecord {
  let record = newRecord(language);
  script.forEach(([type, seat, word], index) => {
    const result =
      type === 'word' ? applyWord(record, seat, word) : type === 'guess' ? applyGuess(record, seat, word) : type === 'leave' ? applyLeave(record, seat) : applyResign(record, seat);
    if ('error' in result) throw new Error(`step ${index + 1} (${type}, seat ${seat}) refused: ${result.error.code}`);
    record = result.record;
  });
  return record;
}

const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];
/** Seat 0 sets `first` (seat 1's target), seat 1 sets `second`; then each guesses as scripted. */
const opening = (first: string, second: string): Play[] => [
  ['word', 0, first],
  ['word', 1, second],
];
const misses = (seat: SeatIndex, count: number): Play[] => WRONG.slice(0, count).map((word) => ['guess', seat, word]);

/** [name, script, what the finished game is]. Seat 0's word is PLANT, seat 1's is CRANE. */
export const GAMES: [string, Play[], { kind: 'complete' | 'forfeit' | 'none'; winner?: SeatIndex | null; by?: SeatIndex }][] = [
  ['both solve, seat 0 in fewer', [...opening('PLANT', 'CRANE'), ...misses(0, 1), ['guess', 0, 'CRANE'], ...misses(1, 3), ['guess', 1, 'PLANT']], { kind: 'complete', winner: 0 }],
  ['both solve, seat 1 in fewer, seat 0 finishing first', [...opening('PLANT', 'CRANE'), ...misses(0, 4), ['guess', 0, 'CRANE'], ['guess', 1, 'PLANT']], { kind: 'complete', winner: 1 }],
  ['both solve in the same number', [...opening('PLANT', 'CRANE'), ...misses(0, 2), ...misses(1, 2), ['guess', 1, 'PLANT'], ['guess', 0, 'CRANE']], { kind: 'complete', winner: null }],
  ['both solve at the sixth guess', [...opening('PLANT', 'CRANE'), ...misses(0, 5), ...misses(1, 5), ['guess', 0, 'CRANE'], ['guess', 1, 'PLANT']], { kind: 'complete', winner: null }],
  ['only seat 1 solves, at its last guess', [...opening('PLANT', 'CRANE'), ...misses(0, 6), ...misses(1, 5), ['guess', 1, 'PLANT']], { kind: 'complete', winner: 1 }],
  ['only seat 0 solves, at its first guess', [...opening('PLANT', 'CRANE'), ['guess', 0, 'CRANE'], ...misses(1, 6)], { kind: 'complete', winner: 0 }],
  ['neither solves', [...opening('PLANT', 'CRANE'), ...misses(1, 6), ...misses(0, 6)], { kind: 'complete', winner: null }],
  ['the same word set by both, solved in one each', [...opening('CRANE', 'CRANE'), ['guess', 0, 'CRANE'], ['guess', 1, 'CRANE']], { kind: 'complete', winner: null }],
  ['seat 1 resigns with guesses left', [...opening('PLANT', 'CRANE'), ...misses(1, 2), ['resign', 1]], { kind: 'forfeit', winner: 0, by: 1 }],
  ['seat 0 resigns after solving, while seat 1 still guesses', [...opening('PLANT', 'CRANE'), ['guess', 0, 'CRANE'], ...misses(1, 1), ['resign', 0]], { kind: 'forfeit', winner: 1, by: 0 }],
  ['seat 1 resigns before any guess', [...opening('PLANT', 'CRANE'), ['resign', 1]], { kind: 'forfeit', winner: 0, by: 1 }],
  ['seat 0 leaves before any word', [['leave', 0]], { kind: 'none', by: 0 }],
  ['seat 1 leaves after seat 0 locked a word', [['word', 0, 'PLANT'], ['leave', 1]], { kind: 'none', by: 1 }],
  ['seat 0 leaves after locking its own word', [['word', 0, 'PLANT'], ['leave', 0]], { kind: 'none', by: 0 }],
];

// ---------- one check for every runtime ----------

type Fail = (message: string) => void;

const CHECKS: Record<string, (fail: Fail) => void> = {
  'word format': (fail) => {
    for (const [language, input, word, code] of WORD_CASES) {
      const result = normalizeWord(language, input);
      const got = 'word' in result ? result.word : result.error.code;
      if (got !== (word ?? code)) fail(`${language} ${JSON.stringify(input)}: expected ${word ?? code}, got ${got}`);
    }
  },
  'clues by hand': (fail) => {
    for (const [target, guess, pattern] of CLUE_CASES) {
      const got = cluesFor(target, guess).map((clue) => clue[0]).join('');
      if (got !== pattern) fail(`${target}/${guess}: expected ${pattern}, got ${got}`);
    }
  },
  'clues by counting, every pair over three letters': (fail) => {
    const words = wordsOver(['A', 'B', 'Å'], 5);
    let wrong = 0;
    for (const target of words) for (const guess of words) if (cluesFor(target, guess).join() !== cluesByCounting(target, guess).join()) wrong++;
    if (wrong > 0) fail(`${wrong} of ${words.length ** 2} pairs differ`);
  },
  'whole games': (fail) => {
    for (const [name, script, expected] of GAMES) {
      const state = replay(play('en', script));
      if ('error' in state) {
        fail(`${name}: not replayable`);
        continue;
      }
      const outcome = state.outcome;
      const same =
        outcome !== null &&
        outcome.kind === expected.kind &&
        (outcome.kind === 'none' ? outcome.by === expected.by : outcome.winner === expected.winner) &&
        (outcome.kind !== 'forfeit' || outcome.by === expected.by);
      if (!same) fail(`${name}: got ${JSON.stringify(outcome)}`);
    }
  },
  'no word of the other seat before the end': (fail) => {
    const record = play('no', [['word', 0, 'gråte'], ['word', 1, 'ørret'], ['guess', 1, 'GRÅTT'], ['guess', 0, 'SLOTH']]);
    const state = replay(record);
    if ('error' in state) return fail('not replayable');
    for (const seat of [0, 1] as const) {
      const sent = JSON.stringify(viewFor(state, seat));
      const hidden = seat === 0 ? ['ØRRET', 'GRÅTT'] : ['GRÅTE', 'SLOTH'];
      for (const word of hidden) if (sent.includes(word)) fail(`seat ${seat} is sent ${word}`);
    }
    if (state.seats[0].secret !== 'GRÅTE') fail('the decomposed word was not stored composed');
  },
};

/** Runs every check; an empty `failures` list means the rules hold in this runtime. */
export function runSelfCheck(): { checks: number; failures: string[] } {
  const failures: string[] = [];
  for (const [name, check] of Object.entries(CHECKS)) {
    try {
      check((message) => failures.push(`${name}: ${message}`));
    } catch (error) {
      failures.push(`${name}: threw ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { checks: Object.keys(CHECKS).length, failures };
}
