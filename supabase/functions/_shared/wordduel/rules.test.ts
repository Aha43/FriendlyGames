// Word duel rules (#175). The fixture tables are also run inside the Edge runtime
// (tests/backend/wordduel-runtime.test.ts); here they are run one case at a time, with the
// rules that have no table: eligibility, saved records, outcomes and what each player may see.
import { describe, expect, it } from 'vitest';
import { CLUE_CASES, GAMES, WORD_CASES, cluesByCounting, cluesOf, play, runSelfCheck, wordsOver, type Play } from './fixtures';
import {
  MAX_GUESSES,
  alphabet,
  applyGuess,
  applyLeave,
  applyResign,
  applyWord,
  awaited,
  cluesFor,
  departure,
  movesFor,
  newRecord,
  normalizeWord,
  replay,
  sharedEvent,
  statusOf,
  versionFor,
  viewFor,
  type LogEntry,
  type SeatIndex,
  type WordDuelRecord,
  type WordDuelState,
} from './rules';

const stateOf = (record: unknown): WordDuelState => {
  const state = replay(record);
  if ('error' in state) throw new Error(`not replayable: ${state.error.message}`);
  return state;
};
const errorOf = (result: { error: { code: string } } | object) => ('error' in result ? result.error.code : null);
const SEATS = [0, 1] as const;
const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];
/** Seat 0 has set PLANT (seat 1's target), seat 1 CRANE (seat 0's target). */
const started = (): WordDuelRecord => play('en', [['word', 0, 'plant'], ['word', 1, 'crane']]);
const guesses = (record: WordDuelRecord, seat: SeatIndex, words: string[]) =>
  words.reduce((now, word) => {
    const next = applyGuess(now, seat, word);
    if ('error' in next) throw new Error(next.error.code);
    return next.record;
  }, record);

describe('the fixtures as one check', () => {
  it('pass in this runtime', () => {
    expect(runSelfCheck()).toEqual({ checks: 5, failures: [] });
  });
});

describe('a word or a guess', () => {
  it.each(WORD_CASES.map((c): [string, string, string | null, string | undefined] => [c[0], c[1], c[2], c[3]]))('%s %j → %s %s', (language, input, word, code) => {
    const result = normalizeWord(language as 'en' | 'no', input);
    if (word !== null) expect(result).toEqual({ word });
    else expect(errorOf(result)).toBe(code);
  });

  it('has the alphabet of its language and no other letter', () => {
    expect(alphabet('en').join('')).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    expect(alphabet('no').join('')).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZÆØÅ');
  });

  it('accepts a code point only if it is a letter of the language, for every code point of the first plane', () => {
    // Each candidate alone among four As. NFC may turn one code point into a letter (the Kelvin
    // and Ångström signs) or into something else; white space at an end is dropped, leaving four.
    for (const language of ['en', 'no'] as const) {
      const accepted: string[] = [];
      for (let point = 0; point <= 0xffff; point++) {
        if (point >= 0xd800 && point <= 0xdfff) continue; // lone surrogates are not characters
        const result = normalizeWord(language, `AA${String.fromCodePoint(point)}AA`);
        if ('word' in result) accepted.push(String.fromCodePoint(point));
      }
      const letters = alphabet(language);
      const lower = language === 'no' ? 'abcdefghijklmnopqrstuvwxyzæøå' : 'abcdefghijklmnopqrstuvwxyz';
      const signs = language === 'no' ? ['\u212a', '\u212b'] : ['\u212a']; // Kelvin (K), Ångström (Å)
      expect(accepted.sort()).toEqual([...letters, ...lower, ...signs].sort());
    }
  });

  it('is refused, never repaired or cut: nothing of the input is in the message', () => {
    for (const input of ['cranes', 'caf\u00e9s', 'secret word', 'ÆØÅÆØ']) {
      const result = normalizeWord('en', input);
      expect('error' in result && JSON.stringify(result.error)).not.toContain(input);
      expect('error' in result && result.error.message).toMatch(/^(A word has exactly 5 letters\.|Only the letters A–Z can be used\.)$/);
    }
    expect(normalizeWord('no', 'caf\u00e9s')).toEqual({ error: { code: 'word_letters', message: 'Only the letters A–Z, Æ, Ø and Å can be used.' } });
  });

  it.each([null, undefined, 12345, ['c', 'r', 'a', 'n', 'e'], { word: 'crane' }, true])('is a string: %j is refused', (input) => {
    expect(errorOf(normalizeWord('en', input))).toBe('word_letters');
  });

  it('is the same word however it was typed, and stays what it is when normalized again', () => {
    const ways = ['gr\u00e5te', 'GR\u00c5TE', 'gra\u030ate', 'GRA\u030aTE', 'gr\u212bte', ' gr\u00e5te\n'];
    const words = ways.map((way) => normalizeWord('no', way));
    for (const result of words) expect(result).toEqual({ word: 'GR\u00c5TE' });
    expect(normalizeWord('no', 'GR\u00c5TE')).toEqual({ word: 'GR\u00c5TE' });
    expect(Array.from('GR\u00c5TE')).toHaveLength(5);
  });
});

describe('clues', () => {
  it.each(CLUE_CASES)('%s guessed as %s → %s', (target, guess, pattern) => {
    expect(cluesFor(target, guess)).toEqual(cluesOf(pattern));
  });

  it('agree with the rule stated as counting, for every pair of words over three letters', () => {
    const words = wordsOver(['A', 'B', 'Å'], 5);
    expect(words).toHaveLength(243);
    for (const target of words) for (const guess of words) expect(cluesFor(target, guess), `${target}/${guess}`).toEqual(cluesByCounting(target, guess));
  });

  it('hold what a clue must: all correct only for the word itself, and never more marks for a letter than the target has', () => {
    const words = wordsOver(['A', 'B', 'C'], 5);
    for (const target of words) {
      for (const guess of words) {
        const clues = cluesFor(target, guess);
        expect(clues.every((clue) => clue === 'correct')).toBe(guess === target);
        for (const letter of ['A', 'B', 'C']) {
          const marked = clues.filter((clue, i) => guess[i] === letter && clue !== 'absent').length;
          const inTarget = Array.from(target).filter((other) => other === letter).length;
          const inGuess = Array.from(guess).filter((other) => other === letter).length;
          expect(marked).toBe(Math.min(inTarget, inGuess));
        }
      }
    }
  });
});

describe('setting the words', () => {
  it('each seat locks one word, in either order, and guessing starts only when both have', () => {
    for (const first of SEATS) {
      const second = first === 0 ? 1 : 0;
      let record = newRecord('en');
      expect(stateOf(record).phase).toBe('setup');
      expect(errorOf(applyGuess(record, first, 'crane'))).toBe('not_started');
      record = (applyWord(record, first, ' Plant ') as { record: WordDuelRecord }).record;
      expect(stateOf(record)).toMatchObject({ phase: 'setup' });
      expect(stateOf(record).seats[first]).toMatchObject({ locked: true, secret: 'PLANT' });
      // One word locked is not a game yet: neither may guess, not even the one who is ready.
      for (const seat of SEATS) expect(errorOf(applyGuess(record, seat, 'crane'))).toBe('not_started');
      record = (applyWord(record, second, 'crane') as { record: WordDuelRecord }).record;
      expect(stateOf(record).phase).toBe('playing');
      for (const seat of SEATS) expect(movesFor(stateOf(record), seat)).toEqual(['guess', 'resign']);
    }
  });

  it('a locked word cannot be changed, replaced or set again, in setup or later', () => {
    const one = play('en', [['word', 0, 'plant']]);
    expect(errorOf(applyWord(one, 0, 'crane'))).toBe('word_locked');
    expect(errorOf(applyWord(one, 0, 'plant'))).toBe('word_locked');
    const both = started();
    for (const seat of SEATS) expect(errorOf(applyWord(both, seat, 'other'))).toBe('word_locked');
    expect(stateOf(both).seats.map((seat) => seat.secret)).toEqual(['PLANT', 'CRANE']);
  });

  it('a word that is not one is refused and locks nothing', () => {
    const record = newRecord('en');
    for (const input of ['cran', 'cranes', 'cr4ne', 'ærlig', '']) {
      const result = applyWord(record, 0, input);
      expect('error' in result).toBe(true);
    }
    expect(record.log).toEqual([]);
    expect(errorOf(applyWord(newRecord('no'), 0, 'ærlig'))).toBeNull();
  });
});

describe('guessing', () => {
  it('each seat has six guesses of its own, in any order between the two, and a seventh is refused', () => {
    let record = started();
    // Interleaved every which way: nobody waits for anybody.
    const order: SeatIndex[] = [1, 1, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1];
    const used = [0, 0];
    for (const seat of order) record = guesses(record, seat, [WRONG[used[seat]++]]);
    const state = stateOf(record);
    expect(state.seats.map((seat) => seat.guesses.length)).toEqual([MAX_GUESSES, MAX_GUESSES]);
    expect(state.phase).toBe('finished');
    const five = guesses(started(), 0, WRONG.slice(0, 5));
    const six = guesses(five, 0, [WRONG[5]]);
    expect(errorOf(applyGuess(six, 0, 'crane'))).toBe('no_guesses_left');
    expect(stateOf(six).seats[1].guesses).toEqual([]); // the other seat has all of its own left
    expect(movesFor(stateOf(six), 1)).toEqual(['guess', 'resign']);
  });

  it('every accepted guess uses one, also a word guessed before; a refused one uses none', () => {
    let record = guesses(started(), 0, ['sloth', 'SLOTH', ' sloth ']);
    expect(stateOf(record).seats[0].guesses.map((guess) => guess.word)).toEqual(['SLOTH', 'SLOTH', 'SLOTH']);
    for (const input of ['slot', 'sloths', 'sl0th', 'sl th', 'caf\u00e9s', 'ærlig']) {
      const result = applyGuess(record, 0, input);
      expect('error' in result).toBe(true);
    }
    expect(stateOf(record).seats[0].guesses).toHaveLength(3);
    record = guesses(record, 0, ['brick']);
    expect(viewFor(stateOf(record), 0).nextGuess).toBe(5);
  });

  it('a guess is compared with the other seat’s word, never with the guesser’s own', () => {
    const record = guesses(started(), 0, ['plant']); // seat 0 guesses its own word at seat 1's CRANE
    const [guess] = stateOf(record).seats[0].guesses;
    expect(guess.clues).toEqual(cluesFor('CRANE', 'PLANT'));
    expect(stateOf(record).seats[0].solved).toBe(false);
  });

  it('a seat that solved guesses no more, and waits for the other', () => {
    const record = guesses(started(), 0, ['sloth', 'crane']);
    const state = stateOf(record);
    expect(state.seats[0]).toMatchObject({ solved: true, done: true });
    expect(state.phase).toBe('playing');
    expect(errorOf(applyGuess(record, 0, 'brick'))).toBe('no_guesses_left');
    expect(movesFor(state, 0)).toEqual(['resign']);
    expect(awaited(state, 0)).toBe(false);
    expect(awaited(state, 1)).toBe(true);
    expect(state.outcome).toBeNull();
  });
});

describe('how a game ends', () => {
  it.each(GAMES)('%s', (_name, script, expected) => {
    const state = stateOf(play('en', script));
    expect(state.phase).toBe('finished');
    expect(state.outcome).toMatchObject(expected);
    for (const seat of SEATS) {
      expect(movesFor(state, seat)).toEqual([]);
      expect(statusOf(state, seat)).toBe('finished');
    }
  });

  it('the number of guesses decides only between two solvers', () => {
    // Seat 0 fails in six; seat 1 solves in six: the solver wins, however many it took.
    const record = play('en', [['word', 0, 'plant'], ['word', 1, 'crane'], ...WRONG.map((word): Play => ['guess', 0, word]), ...WRONG.slice(0, 5).map((word): Play => ['guess', 1, word]), ['guess', 1, 'plant']]);
    expect(stateOf(record).outcome).toEqual({ kind: 'complete', winner: 1 });
  });

  it('leaving is for setup and resigning for after it: each is refused in the other phase, and changes nothing', () => {
    const setup = play('en', [['word', 0, 'plant']]);
    for (const seat of SEATS) {
      expect(errorOf(applyResign(setup, seat))).toBe('phase_changed');
      expect(errorOf(applyLeave(started(), seat))).toBe('phase_changed');
    }
    expect(errorOf(applyResign(newRecord('en'), 0))).toBe('phase_changed');
    expect(departure(stateOf(setup))).toBe('leave');
    expect(departure(stateOf(started()))).toBe('resign');
    expect(departure(stateOf(play('en', [['leave', 0]])))).toBeNull();
  });

  // The race the contract must make deterministic: the second word and a leave arrive together.
  // Whichever is saved first decides, and the other is then refused; it is never turned into the
  // other kind of ending behind the player's back.
  it('a lock and a leave that cross: the order they are saved in decides, and the loser is refused', () => {
    const one = play('en', [['word', 0, 'plant']]);
    const lockFirst = applyWord(one, 1, 'crane') as { record: WordDuelRecord };
    expect(errorOf(applyLeave(lockFirst.record, 0))).toBe('phase_changed');
    expect(stateOf(lockFirst.record).phase).toBe('playing');
    const leaveFirst = applyLeave(one, 0) as { record: WordDuelRecord };
    expect(errorOf(applyWord(leaveFirst.record, 1, 'crane'))).toBe('game_finished');
    expect(stateOf(leaveFirst.record).outcome).toEqual({ kind: 'none', by: 0 });
  });

  it('a finished game takes nothing more, however it ended', () => {
    for (const [, script] of GAMES) {
      const record = play('en', script);
      for (const seat of SEATS) {
        for (const attempt of [applyGuess(record, seat, 'crane'), applyWord(record, seat, 'crane'), applyLeave(record, seat), applyResign(record, seat)]) {
          expect(errorOf(attempt)).toBe('game_finished');
        }
      }
      // Also for an input that is not a word: the game being over comes first.
      expect(errorOf(applyGuess(record, 0, '!!'))).toBe('game_finished');
    }
  });
});

describe('a game that ends with no result', () => {
  it.each([
    ['nobody had locked a word', [['leave', 1]] as Play[]],
    ['the other seat had locked one', [['word', 0, 'plant'], ['leave', 1]] as Play[]],
    ['the leaver had locked one', [['word', 0, 'plant'], ['leave', 0]] as Play[]],
  ])('drops the words from the record itself: %s', (_name, script) => {
    const record = play('en', script);
    expect(JSON.stringify(record)).not.toContain('PLANT');
    for (const entry of record.log) if (entry.type === 'word') expect(entry.word).toBeNull();
    const state = stateOf(record);
    expect(state.outcome?.kind).toBe('none');
    expect(state.seats.map((seat) => seat.secret)).toEqual([null, null]);
    // What is left still says who had locked a word, and it replays.
    expect(state.seats[0].locked).toBe(script[0][0] === 'word');
    for (const seat of SEATS) {
      const view = viewFor(state, seat);
      expect(JSON.stringify(view)).not.toContain('PLANT');
      expect(view.you.word).toBeNull();
      expect(view.opponent).toEqual({ status: 'finished' });
      expect(view.outcome).toEqual({ kind: 'none', leftBy: seat === script[script.length - 1][1] ? 'you' : 'opponent' });
    }
  });

  // Found in review of #182: a field the rules do not know must not ride along through the
  // clean-up. A record with one is refused before anything is replayed or written...
  it.each([
    ['in setup, to be left', [['word', 0, 'plant']] as Play[]],
    ['before any word', [] as Play[]],
    ['while playing', [['word', 0, 'plant'], ['word', 1, 'crane']] as Play[]],
  ])('a record with an unknown field %s is refused by every step, and nothing is produced from it', (_name, script) => {
    const tainted = { ...play('en', script), extraWord: 'PLANT' } as unknown as WordDuelRecord;
    expect(errorOf(replay(tainted))).toBe('invalid_record');
    for (const result of [applyLeave(tainted, 1), applyLeave(tainted, 0), applyResign(tainted, 0), applyWord(tainted, 1, 'crane'), applyGuess(tainted, 0, 'crane')]) {
      expect(errorOf(result)).toBe('invalid_record');
      expect('record' in result).toBe(false);
      expect(JSON.stringify(result)).not.toContain('PLANT');
    }
  });

  // ...and what a step returns is built from the three known fields alone, whatever it was given.
  it('every step returns a record of exactly the three fields', () => {
    let record = newRecord('en');
    for (const [type, seat, word] of [['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'sloth'], ['resign', 1]] as Play[]) {
      const next = type === 'word' ? applyWord(record, seat, word) : type === 'guess' ? applyGuess(record, seat, word) : applyResign(record, seat);
      if ('error' in next) throw new Error(next.error.code);
      record = next.record;
      expect(Object.keys(record).sort()).toEqual(['language', 'log', 'schemaVersion']);
    }
    const left = applyLeave(play('en', [['word', 0, 'plant']]), 1);
    expect('record' in left && Object.keys(left.record).sort()).toEqual(['language', 'log', 'schemaVersion']);
    expect(JSON.stringify(left)).not.toContain('PLANT');
  });

  it('is not a draw, a win or a forfeit', () => {
    const outcome = stateOf(play('en', [['word', 0, 'plant'], ['leave', 1]])).outcome!;
    expect(outcome).toEqual({ kind: 'none', by: 1 });
    expect('winner' in outcome).toBe(false);
  });
});

describe('a saved record', () => {
  const good = (): WordDuelRecord => guesses(started(), 0, ['sloth']);
  const withLog = (log: unknown[]): unknown => ({ schemaVersion: 1, language: 'en', log });

  it('replays to the same game every time, and applying to it never changes it', () => {
    const record = good();
    const copy = JSON.parse(JSON.stringify(record));
    expect(replay(record)).toEqual(replay(copy));
    applyGuess(record, 1, 'brick');
    applyResign(record, 0);
    applyGuess(record, 0, 'x');
    expect(record).toEqual(copy);
    // And it survives being stored as JSON.
    expect(stateOf(JSON.parse(JSON.stringify(play('no', [['word', 0, 'gra\u030ate'], ['word', 1, 'ørret'], ['guess', 0, 'ØRRET']])))).seats[0].solved).toBe(true);
  });

  it('stores each word once, canonical, and no clue', () => {
    const record = good();
    expect(record).toEqual({
      schemaVersion: 1,
      language: 'en',
      log: [
        { type: 'word', seat: 0, word: 'PLANT' },
        { type: 'word', seat: 1, word: 'CRANE' },
        { type: 'guess', seat: 0, word: 'SLOTH' },
      ],
    });
  });

  const entry = (e: object) => e as LogEntry;
  it.each<[string, unknown]>([
    ['nothing', null],
    ['a string', 'PLANT'],
    ['a list', []],
    ['another version', { ...good(), schemaVersion: 2 }],
    ['no version', { language: 'en', log: [] }],
    ['another language', { ...good(), language: 'sv' }],
    ['no language', { schemaVersion: 1, log: [] }],
    ['no history', { schemaVersion: 1, language: 'en' }],
    ['a history that is not a list', { schemaVersion: 1, language: 'en', log: {} }],
    ['an extra field beside the three', { ...good(), extraWord: 'PLANT' }],
    ['an extra field that is empty', { ...good(), note: null }],
    ['a second history under another name', { ...good(), history: good().log }],
    ['an extra field in a game with no result', { schemaVersion: 1, language: 'en', log: [{ type: 'word', seat: 0, word: null }, { type: 'leave', seat: 1 }], kept: 'PLANT' }],
    ['an entry that is not one', withLog([null])],
    ['an entry of an unknown kind', withLog([{ type: 'peek', seat: 0 }])],
    ['a third seat', withLog([{ type: 'word', seat: 2, word: 'PLANT' }])],
    ['a seat named as text', withLog([{ type: 'word', seat: '0', word: 'PLANT' }])],
    ['a word in lower case', withLog([{ type: 'word', seat: 0, word: 'plant' }])],
    ['a word with space around it', withLog([{ type: 'word', seat: 0, word: ' PLANT' }])],
    ['a word of four letters', withLog([{ type: 'word', seat: 0, word: 'PLAN' }])],
    ['a word of six letters', withLog([{ type: 'word', seat: 0, word: 'PLANTS' }])],
    ['a word that is a number', withLog([{ type: 'word', seat: 0, word: 12345 }])],
    ['a word left decomposed', { schemaVersion: 1, language: 'no', log: [{ type: 'word', seat: 0, word: 'GRA\u030aTE' }] }],
    ['a Norwegian letter in an English game', withLog([{ type: 'word', seat: 0, word: 'ÆRLIG' }])],
    ['a word entry without its word', withLog([{ type: 'word', seat: 0 }])],
    ['a missing word in a game that went on', withLog([{ type: 'word', seat: 0, word: null }, { type: 'word', seat: 1, word: 'CRANE' }])],
    ['a missing word in a game that was resigned', withLog([{ type: 'word', seat: 0, word: null }, { type: 'word', seat: 1, word: 'CRANE' }, { type: 'resign', seat: 0 }])],
    ['a kept word in a game with no result', withLog([{ type: 'word', seat: 0, word: 'PLANT' }, { type: 'leave', seat: 1 }])],
    ['an entry with something extra', withLog([{ type: 'word', seat: 0, word: 'PLANT', note: 'x' }])],
    ['a leave that carries a word', withLog([{ type: 'leave', seat: 0, word: 'PLANT' }])],
    ['a guess with clues stored', withLog([...good().log.slice(0, 2), { type: 'guess', seat: 0, word: 'SLOTH', clues: [] }])],
    ['a second word for one seat', withLog([{ type: 'word', seat: 0, word: 'PLANT' }, { type: 'word', seat: 0, word: 'CRANE' }])],
    ['a guess before both words', withLog([{ type: 'word', seat: 0, word: 'PLANT' }, { type: 'guess', seat: 1, word: 'PLANT' }])],
    ['a guess with no word', withLog([...good().log.slice(0, 2), { type: 'guess', seat: 0, word: null }])],
    ['a seventh guess', withLog([...good().log.slice(0, 2), ...[...WRONG, 'CRANE'].map((word) => entry({ type: 'guess', seat: 0, word }))])],
    ['a guess after solving', withLog([...good().log.slice(0, 2), { type: 'guess', seat: 0, word: 'CRANE' }, { type: 'guess', seat: 0, word: 'SLOTH' }])],
    ['a resignation during setup', withLog([{ type: 'word', seat: 0, word: 'PLANT' }, { type: 'resign', seat: 1 }])],
    ['a leave after both words', withLog([...good().log.slice(0, 2), { type: 'leave', seat: 0 }])],
    ['anything after the end', withLog([...good().log.slice(0, 2), { type: 'resign', seat: 0 }, { type: 'guess', seat: 1, word: 'PLANT' }])],
    ['two endings', withLog([{ type: 'leave', seat: 0 }, { type: 'leave', seat: 1 }])],
  ])('is refused whole when it holds %s', (_name, record) => {
    const result = replay(record);
    expect('error' in result && result.error.code).toBe('invalid_record');
    // The refusal says nothing of what the record holds.
    expect(JSON.stringify(result)).not.toMatch(/PLANT|CRANE|SLOTH/);
    if (typeof record === 'object' && record !== null && !Array.isArray(record)) {
      expect(errorOf(applyGuess(record as WordDuelRecord, 0, 'crane'))).toBe('invalid_record');
      expect(errorOf(applyLeave(record as WordDuelRecord, 0))).toBe('invalid_record');
    }
  });
});

// The privacy rules of the contract, checked on every moment of every scripted game and of an
// interleaved one: for each seat, what `viewFor` hands out and nothing else.
describe('what each player is sent', () => {
  const INTERLEAVED: Play[] = [
    ['word', 1, 'crane'],
    ['word', 0, 'plant'],
    ['guess', 1, 'sloth'],
    ['guess', 0, 'brick'],
    ['guess', 1, 'plane'],
    ['guess', 1, 'plant'],
    ['guess', 0, 'jumpy'],
    ['guess', 0, 'crane'],
  ];
  const scripts: [string, Play[]][] = [['interleaved', INTERLEAVED], ...GAMES.map(([name, script]): [string, Play[]] => [name, script])];
  /** Every moment of a script: the record after each step. */
  const moments = (script: Play[]) => script.map((_, i) => ({ step: script[i], before: play('en', script.slice(0, i)), after: play('en', script.slice(0, i + 1)) }));

  it.each(scripts)('%s: never a word or a count of the other seat before the end, and both boards after it', (_name, script) => {
    for (const { after } of moments(script)) {
      const state = stateOf(after);
      for (const seat of SEATS) {
        const them = state.seats[seat === 0 ? 1 : 0];
        const view = viewFor(state, seat);
        const sent = JSON.stringify(view);
        const revealed = state.outcome !== null && state.outcome.kind !== 'none';
        if (revealed) {
          expect(view.opponent.word).toBe(them.secret);
          expect(view.opponent.guesses).toEqual(them.guesses);
        } else {
          // Their word is the caller's target; their guesses are their own business.
          expect(Object.keys(view.opponent)).toEqual(['status']);
          if (them.secret && them.secret !== state.seats[seat].secret && !state.seats[seat].guesses.some((guess) => guess.word === them.secret)) {
            expect(sent).not.toContain(them.secret);
          }
          for (const guess of them.guesses) {
            const own = [state.seats[seat].secret, ...state.seats[seat].guesses.map((mine) => mine.word)];
            if (!own.includes(guess.word)) expect(sent).not.toContain(guess.word);
          }
          expect(sent).not.toMatch(/"solved"|"done"|"secret"/);
        }
        // Always their own: the word they set and every guess with its clues.
        expect(view.you.word).toBe(state.seats[seat].secret);
        expect(view.you.guesses).toEqual(state.seats[seat].guesses);
        expect(view.seat).toBe(seat);
      }
    }
  });

  it.each(scripts)('%s: an ordinary guess by the other seat changes nothing a player is sent', (_name, script) => {
    for (const { step, before, after } of moments(script)) {
      const [type, by] = step;
      const was = stateOf(before);
      const now = stateOf(after);
      const watcher = by === 0 ? 1 : 0;
      const ordinary = type === 'guess' && !now.seats[by].done;
      if (ordinary) {
        expect(viewFor(now, watcher)).toEqual(viewFor(was, watcher));
        expect(versionFor(now, watcher)).toBe(versionFor(was, watcher));
        // Nothing shared may move either: the time of last change, and with it list order.
        expect(sharedEvent(was, now)).toBe(false);
      } else {
        // A lock, a seat finishing, an ending: both are told, and something shared may move.
        expect(sharedEvent(was, now)).toBe(true);
        expect(versionFor(now, watcher)).toBeGreaterThan(versionFor(was, watcher));
      }
      // The one who acted always sees their own step.
      expect(versionFor(now, by)).toBeGreaterThan(versionFor(was, by));
      expect(viewFor(now, by)).not.toEqual(viewFor(was, by));
    }
  });

  it.each(scripts)('%s: the version a player is given changes exactly when their view does', (_name, script) => {
    for (const { before, after } of moments(script)) {
      for (const seat of SEATS) {
        const { version: was, ...viewWas } = viewFor(stateOf(before), seat);
        const { version: now, ...viewNow } = viewFor(stateOf(after), seat);
        expect(now >= was).toBe(true);
        expect(now !== was).toBe(JSON.stringify(viewNow) !== JSON.stringify(viewWas));
      }
    }
  });

  it('a seat that solved and a seat that ran out look the same to the other, at every number of guesses', () => {
    for (let count = 1; count <= MAX_GUESSES; count++) {
      const solved = guesses(started(), 0, [...WRONG.slice(0, count - 1), 'crane']);
      expect(stateOf(solved).seats[0].solved).toBe(true);
      const watching = viewFor(stateOf(solved), 1);
      expect(watching.opponent).toEqual({ status: 'finished' });
      // The same as against a seat that used all six without finding it.
      const failed = guesses(started(), 0, WRONG);
      expect(stateOf(failed).seats[0].solved).toBe(false);
      expect(viewFor(stateOf(failed), 1)).toEqual(watching);
    }
  });

  it('the public status of a seat: choosing, then playing, then finished', () => {
    const steps: [Play[], [string, string]][] = [
      [[], ['choosing', 'choosing']],
      [[['word', 1, 'crane']], ['choosing', 'playing']],
      [[['word', 1, 'crane'], ['word', 0, 'plant']], ['playing', 'playing']],
      [[['word', 1, 'crane'], ['word', 0, 'plant'], ['guess', 0, 'sloth']], ['playing', 'playing']],
      [[['word', 1, 'crane'], ['word', 0, 'plant'], ['guess', 0, 'crane']], ['finished', 'playing']],
      [[['word', 1, 'crane'], ['word', 0, 'plant'], ['resign', 1]], ['finished', 'finished']],
    ];
    for (const [script, statuses] of steps) expect(SEATS.map((seat) => statusOf(stateOf(play('en', script)), seat))).toEqual(statuses);
  });

  it('says what the caller may do, whether the game waits for them, and which guess comes next', () => {
    const setup = stateOf(play('en', [['word', 0, 'plant']]));
    expect(viewFor(setup, 0)).toMatchObject({ phase: 'setup', moves: ['leave'], nextGuess: null, you: { word: 'PLANT', status: 'playing', guessesLeft: 6 } });
    expect(viewFor(setup, 1)).toMatchObject({ phase: 'setup', moves: ['word', 'leave'], nextGuess: null, you: { word: null, status: 'choosing' }, opponent: { status: 'playing' } });
    expect([awaited(setup, 0), awaited(setup, 1)]).toEqual([false, true]);
    const playing = stateOf(guesses(started(), 1, ['sloth', 'brick']));
    expect(viewFor(playing, 1)).toMatchObject({ moves: ['guess', 'resign'], nextGuess: 3, you: { guessesLeft: 4 } });
    expect(viewFor(playing, 0)).toMatchObject({ moves: ['guess', 'resign'], nextGuess: 1, you: { guessesLeft: 6 } });
    expect([awaited(playing, 0), awaited(playing, 1)]).toEqual([true, true]);
  });

  it('after the end both see both boards, and the result from their own side', () => {
    const state = stateOf(play('en', [['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'sloth'], ['guess', 0, 'crane'], ['guess', 1, 'plant']]));
    const [a, b] = SEATS.map((seat) => viewFor(state, seat));
    expect(a.outcome).toEqual({ kind: 'complete', winner: 'opponent' });
    expect(b.outcome).toEqual({ kind: 'complete', winner: 'you' });
    expect(a.opponent).toMatchObject({ word: 'CRANE', guesses: [{ word: 'PLANT', clues: cluesOf('ccccc') }] });
    expect(b.opponent).toMatchObject({ word: 'PLANT', guesses: [{ word: 'SLOTH' }, { word: 'CRANE' }] });
    expect(b.opponent.guesses).toEqual(a.you.guesses);
    const forfeit = stateOf(play('en', [['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'sloth'], ['resign', 0]]));
    expect(viewFor(forfeit, 0).outcome).toEqual({ kind: 'forfeit', winner: 'opponent' });
    expect(viewFor(forfeit, 1)).toMatchObject({ outcome: { kind: 'forfeit', winner: 'you' }, opponent: { word: 'PLANT', guesses: [{ word: 'SLOTH' }] } });
    const draw = stateOf(play('en', [['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'crane'], ['guess', 1, 'plant']]));
    for (const seat of SEATS) expect(viewFor(draw, seat).outcome).toEqual({ kind: 'complete', winner: null });
  });

  it('a view is a copy: changing it changes nothing of the game', () => {
    const state = stateOf(guesses(started(), 0, ['sloth']));
    const view = viewFor(state, 0);
    view.you.guesses[0].clues[0] = 'correct';
    view.you.guesses.pop();
    expect(viewFor(state, 0).you.guesses).toEqual([{ word: 'SLOTH', clues: cluesFor('CRANE', 'SLOTH') }]);
  });
});
