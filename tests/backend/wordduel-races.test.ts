// Word duel when two requests meet (#176). The two players act independently, on one saved row:
// both orders of every pair that could collide are forced here, without timing, by holding one
// request's transaction open until the database reports the other waiting for it (race-kit.ts).
// The requests sent together without an order are there as well, to show nothing is lost.
import { afterAll, describe, expect, it } from 'vitest';
import { act, D, guess, lock, locked, newDuel, randomUUID, sql, stored, viewOf, WRONG, type TestPlayer } from './duel-kit';
import { races, send, type Send } from './race-kit';

afterAll(() => sql.end());
const firstThen = races(sql);

const action = (api: Send, p: TestPlayer, gameId: string, body: Record<string, unknown>, requestId: string = randomUUID()) =>
  api('POST', `/games/${gameId}/actions${D}`, { credential: p.credential, body: { requestId, action: body } });
const text = (value: unknown) => JSON.stringify(value);

describe('two players acting at the same moment', () => {
  it('both lock their words: whichever is saved first, both are kept and guessing begins', async () => {
    for (const order of ['host first', 'guest first'] as const) {
      const duel = await newDuel();
      const [a, b] = order === 'host first' ? [duel.host, duel.guest] : [duel.guest, duel.host];
      const words = new Map([[duel.host.id, 'PLANT'], [duel.guest.id, 'CRANE']]);
      const [first, second] = await firstThen(
        (api) => action(api, a, duel.id, { type: 'word', word: words.get(a.id) }),
        () => action(send, b, duel.id, { type: 'word', word: words.get(b.id) }),
      );
      // The first was answered before the second was saved: it saw the other still choosing.
      expect(first.body.game.wordduel).toMatchObject({ phase: 'setup', you: { word: words.get(a.id) }, opponent: { status: 'choosing' } });
      expect(second.body.game.wordduel).toMatchObject({ phase: 'playing', you: { word: words.get(b.id) }, opponent: { status: 'playing' }, nextGuess: 1 });
      expect(text(first.body)).not.toContain(words.get(b.id));
      expect(text(second.body)).not.toContain(words.get(a.id));
      const row = await stored(duel.id);
      expect(row.revision).toBe(2);
      expect(row.payload.log).toHaveLength(2);
      expect(row.actions.map((entry) => [entry.kind, entry.revision, entry.player])).toEqual([['word', 1, a.id], ['word', 2, b.id]]);
    }
  });

  it('both guess: the second is applied to what the first saved, is refused by nothing, and is told nothing of it', async () => {
    for (const order of ['host first', 'guest first'] as const) {
      const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
      const [a, b] = order === 'host first' ? [duel.host, duel.guest] : [duel.guest, duel.host];
      const [first, second] = await firstThen(
        (api) => action(api, a, duel.id, { type: 'guess', word: 'SLOTH', attempt: 1 }),
        () => action(send, b, duel.id, { type: 'guess', word: 'BRICK', attempt: 1 }),
      );
      for (const [answer, own, other] of [[first, 'SLOTH', 'BRICK'], [second, 'BRICK', 'SLOTH']] as const) {
        expect(answer.status).toBe(200);
        // Each is the caller's first guess and their fourth step of the game as they know it,
        // whichever was saved first: nothing in the answer counts the other player's guess.
        expect(answer.body.game).toMatchObject({ revision: 3, moveCount: 1, wordduel: { nextGuess: 2, you: { guesses: [{ word: own }] }, opponent: { status: 'playing' } } });
        expect(text(answer.body)).not.toContain(other);
      }
      const row = await stored(duel.id);
      expect(row.revision).toBe(4);
      expect(row.payload.log.slice(2)).toEqual([
        { type: 'guess', seat: a === duel.host ? 0 : 1, word: 'SLOTH' },
        { type: 'guess', seat: b === duel.host ? 0 : 1, word: 'BRICK' },
      ]);
    }
  });

  it('six rounds of guesses sent together lose none and count none twice', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    for (const [i, word] of WRONG.entries()) {
      const answers = await Promise.all([duel.host, duel.guest].map((p) => act(p, duel.id, { type: 'guess', word, attempt: i + 1 })));
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect(answers.map((answer) => answer.body.game.moveCount)).toEqual([i + 1, i + 1]);
    }
    const row = await stored(duel.id);
    expect(row).toMatchObject({ status: 'finished', result: 'draw', termination: 'duel-complete', revision: 14 });
    expect(row.actions.map((entry) => entry.revision)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    for (const p of [duel.host, duel.guest]) {
      const mine = row.actions.filter((entry) => entry.player === p.id && entry.kind === 'guess').map((entry) => entry.move);
      expect(mine).toEqual([1, 2, 3, 4, 5, 6].map((n) => `attempt:${n}`));
    }
  });
});

describe('one player’s request sent twice', () => {
  it('the same request in two copies makes one guess; the copy that waited is answered as a repeat', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const requestId = randomUUID();
    const body = { type: 'guess', word: 'SLOTH', attempt: 1 };
    const [first, second] = await firstThen(
      (api) => action(api, duel.host, duel.id, body, requestId),
      () => action(send, duel.host, duel.id, body, requestId),
    );
    expect(first.body).toMatchObject({ duplicate: false, game: { moveCount: 1 } });
    expect(second.body).toMatchObject({ duplicate: true, game: { moveCount: 1, revision: 3 } });
    expect((await stored(duel.id)).actions.filter((entry) => entry.kind === 'guess')).toHaveLength(1);
  });

  it('two different guesses for the same attempt, as from two tabs: one is made, the other is shown the board and nothing is resent', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const [first, second] = await firstThen(
      (api) => action(api, duel.host, duel.id, { type: 'guess', word: 'SLOTH', attempt: 1 }),
      () => action(send, duel.host, duel.id, { type: 'guess', word: 'BRICK', attempt: 1 }),
    );
    expect(first.status).toBe(200);
    expect([second.status, second.body.error.code]).toEqual([409, 'stale_progress']);
    expect(second.body.error.game.wordduel).toMatchObject({ nextGuess: 2, you: { guesses: [{ word: 'SLOTH' }] } });
    const row = await stored(duel.id);
    expect(row.text).not.toContain('BRICK');
    expect(row.revision).toBe(3);
  });

  it('two different words locked at once: one is kept, and the other is nowhere', async () => {
    const duel = await newDuel();
    const [first, second] = await firstThen(
      (api) => action(api, duel.host, duel.id, { type: 'word', word: 'QUILT' }),
      () => action(send, duel.host, duel.id, { type: 'word', word: 'KNACK' }),
    );
    expect(first.body.game.wordduel.you.word).toBe('QUILT');
    expect([second.status, second.body.error.code]).toEqual([409, 'word_locked']);
    expect(text(second.body)).not.toMatch(/QUILT|KNACK/);
    expect((await stored(duel.id)).payload.log).toEqual([{ type: 'word', seat: 0, word: 'QUILT' }]);
    const [{ n }] = await sql`select count(*)::int as n from games where payload::text like '%KNACK%'`;
    expect(n).toBe(0);
  });
});

describe('the second word against leaving', () => {
  it('the word first: the game is on, and the one who meant to leave is shown that it would now be a resignation', async () => {
    const duel = await newDuel();
    await lock(duel.host, duel.id, 'PLANT');
    const leaveId = randomUUID();
    const [word, leave] = await firstThen(
      (api) => action(api, duel.guest, duel.id, { type: 'word', word: 'CRANE' }),
      () => action(send, duel.host, duel.id, { type: 'leave' }, leaveId),
    );
    expect(word.body.game.wordduel.phase).toBe('playing');
    expect([leave.status, leave.body.error.code]).toEqual([409, 'phase_changed']);
    expect(leave.body.error.game).toMatchObject({ status: 'active', wordduel: { phase: 'playing', moves: ['guess', 'resign'], you: { word: 'PLANT' }, opponent: { status: 'playing' } } });
    expect(text(leave.body)).not.toContain('CRANE');
    // Nothing was turned into a resignation: the game goes on, and the refused request left no trace.
    const row = await stored(duel.id);
    expect(row).toMatchObject({ status: 'active', result: null, revision: 2 });
    expect(row.actions.map((entry) => entry.kind)).toEqual(['word', 'word']);
    // The player decides again, knowingly: the same request ID may now carry the resignation.
    expect((await act(duel.host, duel.id, { type: 'resign' }, leaveId)).body.game).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation' });
  });

  it('leaving first: there is no result, and the word that arrived after it is never saved', async () => {
    const duel = await newDuel();
    await lock(duel.host, duel.id, 'FJORD');
    const [leave, word] = await firstThen(
      (api) => action(api, duel.host, duel.id, { type: 'leave' }),
      () => action(send, duel.guest, duel.id, { type: 'word', word: 'WHISK' }),
    );
    expect(leave.body.game).toMatchObject({ status: 'finished', result: 'none', wordduel: { outcome: { kind: 'none', leftBy: 'you' } } });
    expect([word.status, word.body.error.code]).toEqual([409, 'game_finished']);
    const row = await stored(duel.id);
    expect(row).toMatchObject({ status: 'finished', result: 'none', termination: 'left-setup', revision: 2 });
    expect(row.text).not.toMatch(/FJORD|WHISK/);
    expect(await viewOf(duel.guest, duel.id)).toMatchObject({ wordduel: { outcome: { kind: 'none', leftBy: 'opponent' }, you: { word: null } } });
  });

  it('both leave at once: one leaving ends it, and the other finds it ended', async () => {
    const duel = await newDuel();
    const [first, second] = await firstThen(
      (api) => action(api, duel.host, duel.id, { type: 'leave' }),
      () => action(send, duel.guest, duel.id, { type: 'leave' }),
    );
    expect(first.body.game.result).toBe('none');
    expect([second.status, second.body.error.code]).toEqual([409, 'game_finished']);
    expect((await stored(duel.id)).actions.map((entry) => entry.kind)).toEqual(['leave']);
  });
});

describe('the last guess against a resignation', () => {
  it('the guess that ends the game first: it stands, and the resignation finds the game over', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    await guess(duel.guest, duel.id, 'PLANT');
    const [last, resign] = await firstThen(
      (api) => action(api, duel.host, duel.id, { type: 'guess', word: 'CRANE', attempt: 1 }),
      () => action(send, duel.guest, duel.id, { type: 'resign' }),
    );
    expect(last.body.game).toMatchObject({ status: 'finished', result: 'draw', termination: 'duel-complete' });
    expect([resign.status, resign.body.error.code]).toEqual([409, 'game_finished']);
    expect(await stored(duel.id)).toMatchObject({ result: 'draw', termination: 'duel-complete' });
  });

  it('the resignation first: the forfeit stands, and the guess is not made', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    await guess(duel.guest, duel.id, 'PLANT');
    const [resign, last] = await firstThen(
      (api) => action(api, duel.guest, duel.id, { type: 'resign' }),
      () => action(send, duel.host, duel.id, { type: 'guess', word: 'CRANE', attempt: 1 }),
    );
    expect(resign.body.game).toMatchObject({ status: 'finished', result: 'p1', termination: 'resignation' });
    expect([last.status, last.body.error.code]).toEqual([409, 'game_finished']);
    const row = await stored(duel.id);
    expect(row).toMatchObject({ result: 'p1', termination: 'resignation' });
    expect(row.actions.at(-1)).toMatchObject({ kind: 'resign' });
  });
});
