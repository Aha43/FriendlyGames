// The Word duel adapter (#176): what stands between the saved game, which holds both secret
// words, and everything the API sends or stores elsewhere. The rules themselves are proved in
// _shared/wordduel/rules.test.ts; these are the adapter's own promises.
import { describe, expect, it } from 'vitest';
import { play, type Play } from '../_shared/wordduel/fixtures.ts';
import { adapterFor, clientReads, clientTypes, creatableAdapter, duelOptions, ENABLED_TYPES, wordduel, type ApplyResult, type TypedAction } from './gameTypes.ts';

const OPEN: Play[] = [['word', 0, 'PLANT'], ['word', 1, 'CRANE']];
const roster = [
  { seat: 'p1', playerId: 'host' },
  { seat: 'p2', playerId: 'guest' },
];
const done = (result: ApplyResult) => {
  if ('error' in result) throw new Error(`refused: ${result.error.code}`);
  return result;
};
const refused = (result: ApplyResult) => {
  if (!('error' in result)) throw new Error('accepted');
  return result.error;
};

describe('the registry', () => {
  it('knows the type, creates it, and gives it only to a client that asks for it', () => {
    expect(adapterFor('wordduel', 1)).toBe(wordduel);
    expect(adapterFor('wordduel', 2)).toBeNull();
    expect(creatableAdapter('wordduel')).toBe(wordduel);
    expect(ENABLED_TYPES).toContain('wordduel');
    expect(clientReads(wordduel, ['chess', 'chess960', 'yatzy', 'yatzy@2'])).toBe(false);
    expect(clientReads(wordduel, ['wordduel'])).toBe(true);
    expect(clientTypes(new URL('http://x/games?types=chess,wordduel,nonsense'))).toEqual(['chess', 'wordduel']);
    expect(clientTypes(new URL('http://x/games'))).toEqual(['chess']);
  });

  it('starts a duel as an empty record in one of the two languages', () => {
    expect(duelOptions('no')).toEqual({ language: 'no' });
    for (const language of ['nb', 'EN', '', undefined, null, 1]) expect(duelOptions(language)).toBeNull();
    expect(wordduel.create(duelOptions('no'))).toEqual({ schemaVersion: 1, language: 'no', log: [] });
  });
});

describe('seats', () => {
  it('are exactly p1 and p2, the creator in p1, in a record the rules can read, and never waiting', () => {
    const record = play('en', OPEN);
    expect(wordduel.seatsValid(record, roster, 'host', 'active')).toBe(true);
    expect(wordduel.seatsValid(record, [...roster].reverse(), 'host', 'finished')).toBe(true);
    expect(wordduel.seatsValid(record, roster, 'guest', 'active')).toBe(false);
    expect(wordduel.seatsValid(record, roster, 'host', 'waiting')).toBe(false);
    expect(wordduel.seatsValid(record, [roster[0]], 'host', 'active')).toBe(false);
    expect(wordduel.seatsValid(record, [...roster, { seat: 'p3', playerId: 'third' }], 'host', 'active')).toBe(false);
    expect(wordduel.seatsValid(record, [{ seat: 'white', playerId: 'host' }, { seat: 'black', playerId: 'guest' }], 'host', 'active')).toBe(false);
    for (const broken of [null, {}, { ...record, extraWord: 'PLANT' }, { ...record, schemaVersion: 2 }, { initialFen: 'x', moves: [] }]) {
      expect(wordduel.seatsValid(broken, roster, 'host', 'active')).toBe(false);
    }
  });
});

describe('what leaves the saved game', () => {
  const record = play('en', [...OPEN, ['guess', 0, 'TRACE'], ['guess', 1, 'SLOTH'], ['guess', 1, 'BRICK']]);

  it('is made for one seat, and for no default seat: without one, or with a seat that is not the duel’s, nothing is made', () => {
    expect(JSON.stringify(wordduel.view(record, 'p1'))).not.toMatch(/CRANE|SLOTH|BRICK/);
    expect(JSON.stringify(wordduel.view(record, 'p2'))).not.toMatch(/PLANT|TRACE/);
    for (const seat of [undefined, 'white', 'p3'] as const) {
      expect(() => wordduel.view(record, seat)).toThrow('a Word duel is read for one of its two seats');
      expect(() => wordduel.caller!(record, seat as never)).toThrow();
    }
  });

  it('has no count or turn for both players: the caller gets their own version, their own guesses, and whether it waits for them', () => {
    expect(wordduel.turn(record)).toBeNull();
    expect(wordduel.moveCount(record)).toBe(0);
    expect(wordduel.caller!(record, 'p1')).toEqual({ revision: 3, moveCount: 1, canAct: true });
    expect(wordduel.caller!(record, 'p2')).toEqual({ revision: 4, moveCount: 2, canAct: true });
    const setup = play('en', [['word', 0, 'PLANT']]);
    expect(wordduel.caller!(setup, 'p1')).toEqual({ revision: 1, moveCount: 0, canAct: false });
    expect(wordduel.caller!(setup, 'p2')).toEqual({ revision: 1, moveCount: 0, canAct: true });
  });

  it('never names the record in an error it throws', () => {
    for (const run of [() => wordduel.view({ ...record, extraWord: 'PLANT' }, 'p1'), () => wordduel.caller!({ log: 'CRANE' }, 'p1'), () => wordduel.departure!({ ...record, schemaVersion: 9 })]) {
      expect(run).toThrow('unreadable Word duel record');
      expect(run).not.toThrow(/PLANT|CRANE/);
    }
  });

  it('is stored in the action log as a kind and, for a guess, its number: never a word', () => {
    const steps: [unknown, 'p1' | 'p2', TypedAction][] = [
      [play('en', []), 'p1', { type: 'word', word: 'plant' }],
      [record, 'p1', { type: 'guess', word: 'crane', attempt: 2 }],
      [record, 'p2', { type: 'guess', word: 'JUMPY', attempt: 3 }],
      [play('en', [['word', 0, 'PLANT']]), 'p2', { type: 'leave' }],
      [record, 'p2', { type: 'resign' }],
    ];
    expect(steps.map(([payload, seat, action]) => done(wordduel.apply(payload, seat, action)).stored)).toEqual([
      { kind: 'word', move: null },
      { kind: 'guess', move: 'attempt:2' },
      { kind: 'guess', move: 'attempt:3' },
      { kind: 'leave', move: null },
      { kind: 'resign', move: null },
    ]);
  });
});

describe('actions', () => {
  it('are read strictly: the action’s own fields and nothing else', () => {
    expect(wordduel.parseAction({ type: 'word', word: 'plant' })).toEqual({ type: 'word', word: 'plant' });
    expect(wordduel.parseAction({ type: 'guess', word: 'plant', attempt: 6 })).toEqual({ type: 'guess', word: 'plant', attempt: 6 });
    expect(wordduel.parseAction({ type: 'leave' })).toEqual({ type: 'leave' });
    expect(wordduel.parseAction({ type: 'resign' })).toEqual({ type: 'resign' });
    for (const raw of [
      undefined, {}, { type: 'word' }, { type: 'word', word: ['PLANT'] }, { type: 'word', word: 'PLANT', seat: 0 }, { type: 'guess', word: 'PLANT' },
      { type: 'guess', word: 'PLANT', attempt: 0 }, { type: 'guess', word: 'PLANT', attempt: 7 }, { type: 'guess', word: 'PLANT', attempt: 1.5 }, { type: 'guess', word: 'PLANT', attempt: '1' },
      { type: 'guess', word: 'PLANT', attempt: 1, clues: [] }, { type: 'leave', why: 'x' }, { type: 'resign', word: 'PLANT' }, { type: 'move', from: 'e2', to: 'e4' }, { type: 'throw', keep: [] },
    ]) {
      expect(wordduel.parseAction(raw as never)).toBeNull();
    } // prettier-ignore
  });

  it('say whether a step is something both players are told, and how the game ended', () => {
    const playing = play('en', OPEN);
    expect(done(wordduel.apply(play('en', []), 'p1', { type: 'word', word: 'PLANT' }))).toMatchObject({ shared: true, outcome: null });
    expect(done(wordduel.apply(playing, 'p1', { type: 'guess', word: 'SLOTH', attempt: 1 }))).toMatchObject({ shared: false, outcome: null });
    expect(done(wordduel.apply(playing, 'p1', { type: 'guess', word: 'CRANE', attempt: 1 }))).toMatchObject({ shared: true, outcome: null });
    const last = play('en', [...OPEN, ['guess', 0, 'CRANE']]);
    expect(done(wordduel.apply(last, 'p2', { type: 'guess', word: 'PLANT', attempt: 1 }))).toMatchObject({ shared: true, outcome: { result: 'draw', termination: 'duel-complete' } });
    expect(done(wordduel.apply(last, 'p2', { type: 'resign' }))).toMatchObject({ shared: true, outcome: { result: 'p1', termination: 'resignation' } });
    expect(done(wordduel.apply(play('en', [...OPEN, ['guess', 1, 'PLANT'], ['guess', 0, 'SLOTH'], ['guess', 0, 'BRICK'], ['guess', 0, 'JUMPY'], ['guess', 0, 'VIXEN'], ['guess', 0, 'WALTZ']]), 'p1', { type: 'guess', word: 'FUDGY', attempt: 6 })).outcome).toEqual({ result: 'p2', termination: 'duel-complete' });
    const left = done(wordduel.apply(play('en', [['word', 0, 'PLANT']]), 'p2', { type: 'leave' }));
    expect(left).toMatchObject({ shared: true, outcome: { result: 'none', termination: 'left-setup' } });
    expect(JSON.stringify(left.payload)).not.toContain('PLANT');
  });

  it('ask a guess for the caller’s own next number, once the caller may guess at all', () => {
    const playing = play('en', [...OPEN, ['guess', 0, 'SLOTH'], ['guess', 1, 'BRICK'], ['guess', 1, 'JUMPY']]);
    for (const attempt of [1, 3, 6]) {
      expect(refused(wordduel.apply(playing, 'p1', { type: 'guess', word: 'CRANE', attempt }))).toMatchObject({ status: 409, code: 'stale_progress', withView: true });
    }
    expect(done(wordduel.apply(playing, 'p1', { type: 'guess', word: 'CRANE', attempt: 2 })).stored.move).toBe('attempt:2');
    // The other seat's count is its own: p2's next is its third.
    expect(done(wordduel.apply(playing, 'p2', { type: 'guess', word: 'PLANT', attempt: 3 })).stored.move).toBe('attempt:3');
    // Who may not guess is told why, whatever number they sent.
    expect(refused(wordduel.apply(play('en', [['word', 0, 'PLANT']]), 'p1', { type: 'guess', word: 'CRANE', attempt: 4 }))).toMatchObject({ status: 409, code: 'not_started' });
    expect(refused(wordduel.apply(play('en', [...OPEN, ['guess', 0, 'CRANE']]), 'p1', { type: 'guess', word: 'CRANE', attempt: 5 }))).toMatchObject({ status: 409, code: 'no_guesses_left' });
    expect(refused(wordduel.apply(play('en', [...OPEN, ['resign', 0]]), 'p1', { type: 'guess', word: 'CRANE', attempt: 1 }))).toMatchObject({ status: 409, code: 'game_finished' });
    // The number is checked before the word: a stale request is not told its word was bad.
    expect(refused(wordduel.apply(playing, 'p1', { type: 'guess', word: 'nope', attempt: 1 })).code).toBe('stale_progress');
    expect(refused(wordduel.apply(playing, 'p1', { type: 'guess', word: 'nope', attempt: 2 }))).toMatchObject({ status: 422, code: 'word_length' });
  });

  it('show the game only with the refusals that are about where it stands', () => {
    const setup = play('en', [['word', 0, 'PLANT']]);
    expect(refused(wordduel.apply(setup, 'p1', { type: 'resign' }))).toMatchObject({ status: 409, code: 'phase_changed', withView: true });
    expect(refused(wordduel.apply(play('en', OPEN), 'p1', { type: 'leave' }))).toMatchObject({ status: 409, code: 'phase_changed', withView: true });
    expect(refused(wordduel.apply(setup, 'p1', { type: 'word', word: 'OTHER' }))).toEqual({ status: 409, code: 'word_locked', message: 'Your word is locked and cannot be changed.' });
    expect(refused(wordduel.apply(setup, 'p2', { type: 'word', word: 'PLÅNT' }))).toEqual({ status: 422, code: 'word_letters', message: 'Only the letters A–Z can be used.' });
  });
});

describe('a repeated request', () => {
  const record = play('no', [['word', 0, 'GRÅTE'], ['word', 1, 'ØRRET'], ['guess', 0, 'BLÅBÆ'], ['guess', 0, 'ÆRLIG']]);

  it('is the same request when it asks for the same word, compared with the one copy in the saved game', () => {
    const word = { kind: 'word', move: null };
    expect(wordduel.isRetryOf(word, { type: 'word', word: 'gra\u030ate' }, record, 'p1')).toBe(true);
    expect(wordduel.isRetryOf(word, { type: 'word', word: 'ØRRET' }, record, 'p1')).toBe(false);
    expect(wordduel.isRetryOf(word, { type: 'word', word: 'ØRRET' }, record, 'p2')).toBe(true);
    expect(wordduel.isRetryOf(word, { type: 'word', word: 'nope' }, record, 'p1')).toBe(false);
    expect(wordduel.isRetryOf(word, { type: 'leave' }, record, 'p1')).toBe(false);
    const first = { kind: 'guess', move: 'attempt:1' };
    expect(wordduel.isRetryOf(first, { type: 'guess', word: 'blåbæ', attempt: 1 }, record, 'p1')).toBe(true);
    expect(wordduel.isRetryOf(first, { type: 'guess', word: 'ÆRLIG', attempt: 1 }, record, 'p1')).toBe(false);
    expect(wordduel.isRetryOf(first, { type: 'guess', word: 'BLÅBÆ', attempt: 2 }, record, 'p1')).toBe(false);
    expect(wordduel.isRetryOf({ kind: 'guess', move: 'attempt:2' }, { type: 'guess', word: 'ÆRLIG', attempt: 2 }, record, 'p1')).toBe(true);
    expect(wordduel.isRetryOf(first, { type: 'word', word: 'BLÅBÆ' }, record, 'p1')).toBe(false);
    expect(wordduel.isRetryOf({ kind: 'resign', move: null }, { type: 'resign' }, record, 'p1')).toBe(true);
    expect(wordduel.isRetryOf({ kind: 'resign', move: null }, { type: 'leave' }, record, 'p1')).toBe(false);
  });

  it('of a lock, after the game ended with no result, cannot be compared and is answered whatever it carries', () => {
    const ended = play('en', [['word', 0, 'PLANT'], ['leave', 1]]);
    for (const word of ['PLANT', 'OTHER', 'nope']) expect(wordduel.isRetryOf({ kind: 'word', move: null }, { type: 'word', word }, ended, 'p1')).toBe(true);
  });
});

describe('going away', () => {
  it('is leaving before both words are locked, resigning after, and nothing in a finished game', () => {
    expect(wordduel.departure!(play('en', []))).toEqual({ type: 'leave' });
    expect(wordduel.departure!(play('en', [['word', 0, 'PLANT']]))).toEqual({ type: 'leave' });
    expect(wordduel.departure!(play('en', OPEN))).toEqual({ type: 'resign' });
    expect(wordduel.departure!(play('en', [...OPEN, ['guess', 0, 'CRANE']]))).toEqual({ type: 'resign' });
    expect(wordduel.departure!(play('en', [...OPEN, ['resign', 0]]))).toBeNull();
    expect(wordduel.departure!(play('en', [['leave', 0]]))).toBeNull();
  });
});
