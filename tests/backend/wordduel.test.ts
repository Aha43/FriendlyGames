// Word duel on the real backend (#176; contract: docs/decisions/0004-word-duel.md): starting by
// challenge, locking words, guessing independently, every outcome, and what each player is sent.
// Privacy is asserted on the bytes the API answered with, never on a helper's idea of them.
import { afterAll, describe, expect, it } from 'vitest';
import { cluesFor } from '../../supabase/functions/_shared/wordduel/rules';
import {
  act, call, connect, D, everywhere, get, guess, locked, newDuel, newPlayer, post, randomUUID, sql, startDuel, stored, V06, V08, viewOf, WRONG,
  type ApiResponse, type TestPlayer,
} from './duel-kit'; // prettier-ignore

afterAll(() => sql.end());

const text = (answer: ApiResponse) => JSON.stringify(answer.body);
/** Nothing of the saved game's own bookkeeping is ever in an answer. */
const noRecord = (answer: ApiResponse) => {
  expect(text(answer)).not.toMatch(/"payload"|"log"|"secret"/);
};

describe('starting a Word duel', () => {
  it('starts only when the challenged player accepts: two seats, in setup, each with a word to lock', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    await connect(arne, harald);
    const requestId = randomUUID();
    const body = { requestId, type: 'wordduel', language: 'no', friendPlayerId: harald.id };
    const made = await post(arne, `/challenges${D}`, body);
    expect(made.status).toBe(201);
    expect(made.body.challenge).toMatchObject({ type: 'wordduel', language: 'no', mode: null, state: 'pending', gameId: null });
    expect(made.body.challenge.seats.map((s: { seat: string }) => s.seat)).toEqual(['p1', 'p2']);
    // Nothing exists but the challenge: no game for either player.
    expect((await get(arne, `/games${D}`)).body.games).toEqual([]);

    // The same request again finds the same challenge; the language is part of what was asked.
    const again = await post(arne, `/challenges${D}`, body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, challenge: { id: made.body.challenge.id, language: 'no' } });
    const other = await post(arne, `/challenges${D}`, { ...body, language: 'en' });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('request_id_reused');

    const incoming = await get(harald, `/challenges${D}`);
    expect(incoming.body.incoming).toMatchObject([{ id: made.body.challenge.id, type: 'wordduel', language: 'no' }]);
    const accepted = await post(harald, `/challenges/${made.body.challenge.id}/accept${D}`);
    expect(accepted.status).toBe(200);
    const game = accepted.body.game;
    expect(game).toMatchObject({
      type: 'wordduel', schemaVersion: 1, status: 'active', result: null, termination: null, revision: 0, moveCount: 0, turn: null, canAct: true,
      yourSeat: 'p2', players: { p1: { id: arne.id }, p2: { id: harald.id } },
      wordduel: { language: 'no', phase: 'setup', seat: 1, you: { status: 'choosing', word: null, guesses: [], guessesLeft: 6 }, opponent: { status: 'choosing' }, moves: ['word', 'leave'], nextGuess: null, outcome: null, version: 0 },
    }); // prettier-ignore
    expect(Object.keys(game.wordduel.opponent)).toEqual(['status']);
    // Accepting again, and the host asking, find the one game.
    expect((await post(harald, `/challenges/${made.body.challenge.id}/accept${D}`)).body.game.id).toBe(game.id);
    expect((await get(arne, `/games${D}`)).body.games.map((g: { id: string }) => g.id)).toEqual([game.id]);
    expect((await viewOf(arne, game.id)).yourSeat).toBe('p1');
    const row = await stored(game.id);
    expect(row.payload).toEqual({ schemaVersion: 1, language: 'no', log: [] });
    expect(row.revision).toBe(0);
  });

  it('by email and link: the preview names the language, and the one who accepts takes the second seat', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const made = await post(arne, `/challenges${D}`, { requestId: randomUUID(), type: 'wordduel', language: 'en', friendEmail: harald.email });
    expect(made.status).toBe(201);
    const token = made.body.link.token as string;
    // Signed out and signed in, the holder of the link sees who asks, what game, and which language.
    const preview = await post(undefined, `/challenges/link/preview${D}`, { token });
    expect(preview.body.challenge).toEqual({ host: { displayName: arne.name }, type: 'wordduel', language: 'en', state: 'open' });
    const accepted = await post(harald, `/challenges/link/accept${D}`, { token });
    expect(accepted.status).toBe(200);
    expect(accepted.body.game).toMatchObject({ type: 'wordduel', yourSeat: 'p2', wordduel: { language: 'en', phase: 'setup' } });
    expect(accepted.body.game.players.p1.id).toBe(arne.id);
  });

  it('asks for a language, and for nothing a duel does not have', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    await connect(arne, harald);
    const ask = (body: Record<string, unknown>) => post(arne, `/challenges${D}`, { requestId: randomUUID(), friendPlayerId: harald.id, ...body });
    for (const language of [undefined, 'sv', 'EN', 'nb', 5, null]) {
      const refused = await ask({ type: 'wordduel', language });
      expect(refused.status).toBe(400);
      expect(refused.body.error.message).toBe('"language" must be "en" or "no".');
    }
    expect((await ask({ type: 'wordduel', language: 'en', mode: 'free' })).status).toBe(400);
    expect((await post(arne, `/challenges${D}`, { requestId: randomUUID(), type: 'wordduel', language: 'en', friendPlayerIds: [harald.id] })).status).toBe(400);
    // A language is a duel's own option.
    const chess = await ask({ type: 'chess', language: 'en' });
    expect(chess.status).toBe(400);
    expect(chess.body.error.message).toBe('"language" is for Word duel, not this game type.');
    expect((await get(arne, `/challenges${D}`)).body.outgoing).toEqual([]);
    // A client that did not ask for the type cannot start one.
    const old = await post(arne, `/challenges${V08}`, { requestId: randomUUID(), type: 'wordduel', language: 'en', friendPlayerId: harald.id });
    expect(old.status).toBe(400);
    expect(old.body.error.code).toBe('unsupported_game_type');
  });

  it('has no other way in: no immediate start, no legacy rematch, nothing to join or cancel', async () => {
    const duel = await newDuel();
    const { host: arne, guest: harald } = duel;
    // The legacy immediate start, which the local stack still allows for chess: never for a duel.
    const before = (await get(arne, `/games${D}`)).body.games.length;
    for (const body of [{ type: 'wordduel', friendPlayerId: harald.id }, { type: 'wordduel', language: 'en', friendEmail: harald.email }]) {
      const refused = await post(arne, `/games${D}`, { requestId: randomUUID(), ...body });
      expect(refused.status).toBe(422);
      expect(refused.body.error).toMatchObject({ code: 'unsupported_action', message: 'This game starts with a challenge that the other player accepts.' });
    }
    expect((await get(arne, `/games${D}`)).body.games).toHaveLength(before);
    for (const [method, path] of [['POST', 'invitation'], ['GET', 'invitation'], ['POST', 'cancel']] as const) {
      const refused = await call(method, `/games/${duel.id}/${path}${D}`, { credential: arne.credential });
      expect([403, 409, 422]).toContain(refused.status);
      noRecord(refused);
    }
    // Finished, it is still not rematched by the legacy route: only by a new challenge.
    await act(arne, duel.id, { type: 'leave' });
    const rematch = await post(arne, `/games/${duel.id}/rematch${D}`);
    expect(rematch.status).toBe(422);
    expect(rematch.body.error.code).toBe('unsupported_action');
    const [{ n }] = await sql`select count(*)::int as n from games where rematch_of = ${duel.id}`;
    expect(n).toBe(0);
  });
});

describe('playing a Word duel', () => {
  it('locks one word each, in Norwegian as typed, and tells each player only that the other has', async () => {
    const duel = await newDuel('no');
    const { host: arne, guest: harald } = duel;
    // Typed lower case, the Å as A + combining ring: stored and shown composed, upper case.
    const first = await act(arne, duel.id, { type: 'word', word: ' gra\u030ate ' });
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBe(false);
    expect(first.body.game).toMatchObject({ revision: 1, canAct: false, wordduel: { phase: 'setup', you: { status: 'playing', word: 'GR\u00c5TE' }, opponent: { status: 'choosing' }, moves: ['leave'], nextGuess: null } });
    // Harald sees that Arne has locked, and nothing of the word, anywhere.
    for (const answer of [await get(harald, `/games/${duel.id}${D}`), await get(harald, `/games${D}`), await get(harald, `/history${D}`), await get(harald, `/challenges/${duel.challengeId}${D}`)]) {
      expect(answer.status).toBe(200);
      expect(text(answer)).not.toMatch(/GR\u00c5TE|gra/i);
      noRecord(answer);
    }
    expect((await viewOf(harald, duel.id)).wordduel).toMatchObject({ you: { status: 'choosing', word: null }, opponent: { status: 'playing' }, moves: ['word', 'leave'], version: 1 });
    // A locked word cannot be replaced.
    const second = await act(arne, duel.id, { type: 'word', word: 'ørret' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('word_locked');
    const theirs = await act(harald, duel.id, { type: 'word', word: 'ørret' });
    expect(theirs.body.game.wordduel).toMatchObject({ phase: 'playing', you: { status: 'playing', word: 'ØRRET', guessesLeft: 6 }, opponent: { status: 'playing' }, moves: ['guess', 'resign'], nextGuess: 1 });
    expect(text(theirs)).not.toContain('GR\u00c5TE');
    const row = await stored(duel.id);
    expect(row.payload.log).toEqual([{ type: 'word', seat: 0, word: 'GR\u00c5TE' }, { type: 'word', seat: 1, word: 'ØRRET' }]);
    expect(row.actions.map(({ kind, move, revision }) => [kind, move, revision])).toEqual([['word', null, 1], ['word', null, 2]]);
  });

  it('is won by the only solver; until both have finished, no answer anywhere holds the other player’s word, guesses or count', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const { host: arne, guest: harald } = duel;
    // Everything either player can read while the game runs, as serialized.
    const everything = async (p: TestPlayer) =>
      [await get(p, `/games/${duel.id}${D}`), await get(p, `/games${D}`), await get(p, `/history${D}`), await get(p, `/opponents?friends=1`), await get(p, `/challenges/${duel.challengeId}${D}`), await get(p, `/profile/deletion${D}`)];
    const hidden = async (p: TestPlayer, pattern: RegExp) => {
      for (const answer of await everything(p)) {
        expect(answer.status).toBe(200);
        expect(text(answer)).not.toMatch(pattern);
        noRecord(answer);
      }
    };
    // Arne guesses at CRANE and must never see it; Harald guesses at PLANT.
    const one = await act(arne, duel.id, { type: 'guess', word: 'trace', attempt: 1 });
    expect(one.status).toBe(200);
    expect(one.body.game).toMatchObject({ revision: 3, moveCount: 1, canAct: true });
    expect(one.body.game.wordduel.you.guesses).toEqual([{ word: 'TRACE', clues: cluesFor('CRANE', 'TRACE') }]);
    expect(text(one)).not.toMatch(/CRANE|"opponent":\{"status":"playing",/);
    expect(one.body.game.wordduel.opponent).toEqual({ status: 'playing' });
    await hidden(arne, /CRANE/);
    // Harald uses all six without finding it. His answers never hold PLANT, or Arne's guess.
    for (const [i, word] of WRONG.entries()) {
      const made = await act(harald, duel.id, { type: 'guess', word, attempt: i + 1 });
      expect(made.status).toBe(200);
      expect(text(made)).not.toMatch(/PLANT|TRACE/);
      expect(made.body.game.moveCount).toBe(i + 1);
      // Nothing Arne is sent moves on any of the first five; on the sixth Harald is "finished".
      const seen = (await viewOf(arne, duel.id));
      expect(seen.revision).toBe(i < 5 ? 3 : 4);
      expect(seen.moveCount).toBe(1);
      expect(seen.wordduel.opponent).toEqual({ status: i < 5 ? 'playing' : 'finished' });
      expect(JSON.stringify(seen)).not.toMatch(/SLOTH|BRICK|JUMPY|VIXEN|WALTZ|FUDGY/);
    }
    await hidden(arne, /CRANE|SLOTH|FUDGY/);
    await hidden(harald, /PLANT|TRACE/);
    const waiting = await viewOf(harald, duel.id);
    expect(waiting).toMatchObject({ status: 'active', result: null, canAct: false, wordduel: { you: { status: 'finished', guessesLeft: 0 }, moves: ['resign'], nextGuess: null, outcome: null } });
    // A seventh guess is refused and changes nothing.
    const seventh = await act(harald, duel.id, { type: 'guess', word: 'PLANT', attempt: 6 });
    expect(seventh.status).toBe(409);
    expect(seventh.body.error.code).toBe('no_guesses_left');
    expect(text(seventh)).not.toMatch(/TRACE|CRANE/);

    // Arne finds it on his second guess: both have finished, and everything is shown to both.
    const won = await act(arne, duel.id, { type: 'guess', word: 'crane', attempt: 2 });
    expect(won.body.game).toMatchObject({ status: 'finished', result: 'p1', termination: 'duel-complete', canAct: false, canDelete: true, moveCount: 2 });
    expect(won.body.game.wordduel).toMatchObject({
      phase: 'finished', moves: [], outcome: { kind: 'complete', winner: 'you' },
      you: { word: 'PLANT', guesses: [{ word: 'TRACE' }, { word: 'CRANE', clues: ['correct', 'correct', 'correct', 'correct', 'correct'] }] },
      opponent: { status: 'finished', word: 'CRANE', guesses: WRONG.map((word) => ({ word, clues: cluesFor('PLANT', word) })) },
    }); // prettier-ignore
    expect((await viewOf(harald, duel.id)).wordduel).toMatchObject({ outcome: { kind: 'complete', winner: 'opponent' }, opponent: { word: 'PLANT', guesses: [{ word: 'TRACE' }, { word: 'CRANE' }] } });
    // The duel is its own record: beside the chess tallies, not in them.
    const history = await get(arne, `/history${D}`);
    expect(history.body.history).toEqual([]);
    expect(history.body.duels).toMatchObject([{ gameType: 'wordduel', opponent: { id: harald.id }, wins: 1, draws: 0, losses: 0, noResult: 0, games: [{ id: duel.id, outcome: 'win', termination: 'duel-complete', yourSeat: 'p1', moveCount: 2 }] }]);
    expect((await get(harald, `/history${D}`)).body.duels).toMatchObject([{ opponent: { id: arne.id }, wins: 0, losses: 1, games: [{ outcome: 'loss', moveCount: 6 }] }]);
    noRecord(history);
    // Finished, it takes nothing more.
    for (const action of [{ type: 'guess', word: 'PLANT', attempt: 3 }, { type: 'resign' }, { type: 'leave' }, { type: 'word', word: 'OTHER' }]) {
      const late = await act(arne, duel.id, action);
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('game_finished');
    }
    // The action log never held a word: a kind and, for a guess, its number.
    const row = await stored(duel.id);
    expect(row.actions.map(({ kind, move }) => `${kind}${move ? ` ${move}` : ''}`)).toEqual(['word', 'word', 'guess attempt:1', ...WRONG.map((_, i) => `guess attempt:${i + 1}`), 'guess attempt:2']);
    expect(await everywhere('CRANE')).toEqual(['games']);
  });

  it('is a draw when neither solves or both need the same number, and fewer guesses beat more', async () => {
    const play = async (hostGuesses: string[], guestGuesses: string[]) => {
      const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
      for (const word of hostGuesses) await guess(duel.host, duel.id, word);
      for (const word of guestGuesses) await guess(duel.guest, duel.id, word);
      return [await viewOf(duel.host, duel.id), await viewOf(duel.guest, duel.id), duel] as const;
    };
    const [same, sameOther] = await play(['SLOTH', 'CRANE'], ['BRICK', 'PLANT']);
    expect(same).toMatchObject({ status: 'finished', result: 'draw', termination: 'duel-complete', wordduel: { outcome: { kind: 'complete', winner: null } } });
    expect(sameOther.wordduel.outcome).toEqual({ kind: 'complete', winner: null });
    const [, fewer, fast] = await play(['SLOTH', 'BRICK', 'CRANE'], ['PLANT']);
    expect(fewer).toMatchObject({ result: 'p2', wordduel: { outcome: { kind: 'complete', winner: 'you' } } });
    const [none, , drawn] = await play(WRONG, WRONG);
    expect(none).toMatchObject({ result: 'draw', wordduel: { outcome: { kind: 'complete', winner: null } } });
    expect((await get(drawn.host, `/history${D}`)).body.duels[0]).toMatchObject({ wins: 0, draws: 1, losses: 0, noResult: 0 });
    expect((await get(fast.host, `/history${D}`)).body.duels[0]).toMatchObject({ losses: 1, games: [{ outcome: 'loss', moveCount: 3 }] });
  });

  it('lets each player guess whenever they may: the other’s guesses neither refuse mine nor show in what I am sent', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const { host: arne, guest: harald } = duel;
    const mine = await viewOf(arne, duel.id);
    const before = await stored(duel.id);
    const listBefore = (await get(arne, `/games${D}`)).body.games;
    // Harald makes three guesses. Arne has read nothing since.
    for (const word of WRONG.slice(0, 3)) await guess(harald, duel.id, word);
    const after = await stored(duel.id);
    // The saved row counted them; its time of last change did not move, and nothing Arne is sent did.
    expect(after.revision).toBe(before.revision + 3);
    expect(after.updated_at.getTime()).toBe(before.updated_at.getTime());
    expect(await viewOf(arne, duel.id)).toEqual(mine);
    expect((await get(arne, `/games${D}`)).body.games).toEqual(listBefore);
    // Arne's first guess, sent as his first: accepted, whatever the row's revision is by now. A
    // revision from before, sent as an older site would, is not read.
    const made = await post(arne, `/games/${duel.id}/actions${D}`, { requestId: randomUUID(), expectedRevision: 0, action: { type: 'guess', word: 'SLOTH', attempt: 1 } });
    expect(made.status).toBe(200);
    expect(made.body.game).toMatchObject({ revision: mine.revision + 1, moveCount: 1, updatedAt: mine.updatedAt });
    expect(text(made)).not.toMatch(/BRICK|JUMPY|CRANE/);
    // His own ordinary guess does not move the shared time either; a guess that ends his board does.
    expect((await stored(duel.id)).updated_at.getTime()).toBe(before.updated_at.getTime());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const solved = await guess(arne, duel.id, 'CRANE');
    expect(new Date(solved.updatedAt).getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect((await viewOf(harald, duel.id)).wordduel.opponent).toEqual({ status: 'finished' });
    expect((await viewOf(harald, duel.id)).updatedAt).toBe(solved.updatedAt);
  });

  it('refuses what cannot be done now, and changes nothing by it', async () => {
    const duel = await newDuel();
    const { host: arne, guest: harald } = duel;
    const unchanged = async (run: () => Promise<ApiResponse>, status: number, code: string) => {
      const before = await stored(duel.id);
      const answer = await run();
      expect([answer.status, answer.body.error?.code]).toEqual([status, code]);
      noRecord(answer);
      const after = await stored(duel.id);
      expect({ ...after, text: undefined }).toEqual({ ...before, text: undefined });
      return answer;
    };
    // Shapes (400): nothing but the action's own fields, a word that is text, an attempt from 1 to 6.
    for (const action of [
      { type: 'word' }, { type: 'word', word: 5 }, { type: 'word', word: 'PLANT', attempt: 1 }, { type: 'word', word: 'PLANT', clues: [] },
      { type: 'guess', word: 'PLANT' }, { type: 'guess', word: 'PLANT', attempt: 0 }, { type: 'guess', word: 'PLANT', attempt: 7 }, { type: 'guess', word: 'PLANT', attempt: '1' }, { type: 'guess', word: 'PLANT', attempt: 1.5 },
      { type: 'leave', word: 'PLANT' }, { type: 'resign', seat: 'p2' }, { type: 'move', from: 'e2', to: 'e4' }, { type: 'peek' }, undefined,
    ]) {
      await unchanged(() => post(arne, `/games/${duel.id}/actions${D}`, { requestId: randomUUID(), action }), 400, 'bad_request');
    } // prettier-ignore
    await unchanged(() => post(arne, `/games/${duel.id}/actions${D}`, { requestId: randomUUID(), expectedRevision: -1, action: { type: 'leave' } }), 400, 'bad_request');
    await unchanged(() => post(arne, `/games/${duel.id}/actions${D}`, { requestId: 'nope', action: { type: 'leave' } }), 400, 'bad_request');
    // Words that are not words of the language (422): no attempt used, no action row, and the
    // message never repeats what was typed.
    for (const word of ['', 'PLAN', 'PLANTS', 'PLÅNT', 'PL NT', 'pla1t', 'ÉCLAT']) {
      const refused = await unchanged(() => act(arne, duel.id, { type: 'word', word }), 422, [...word.trim()].length === 5 ? 'word_letters' : word.match(/^[A-Za-z]*$/) ? 'word_length' : 'word_letters');
      if (word) expect(refused.body.error.message).not.toContain(word);
    }
    // Before both words are locked nobody guesses or resigns.
    await unchanged(() => act(arne, duel.id, { type: 'guess', word: 'CRANE', attempt: 1 }), 409, 'not_started');
    const early = await unchanged(() => act(arne, duel.id, { type: 'resign' }), 409, 'phase_changed');
    expect(early.body.error.game).toMatchObject({ id: duel.id, wordduel: { phase: 'setup', moves: ['word', 'leave'] } });
    await locked(duel, 'PLANT', 'CRANE');
    // After, nobody leaves: it would be a resignation now, and is never turned into one.
    const late = await unchanged(() => act(harald, duel.id, { type: 'leave' }), 409, 'phase_changed');
    expect(late.body.error.game).toMatchObject({ wordduel: { phase: 'playing', moves: ['guess', 'resign'] } });
    expect(text(late)).not.toContain('PLANT');
    await unchanged(() => act(arne, duel.id, { type: 'guess', word: 'CRÅNE', attempt: 1 }), 422, 'word_letters');
    await unchanged(() => act(arne, duel.id, { type: 'guess', word: 'CRAN', attempt: 1 }), 422, 'word_length');
    // A guess that is not the caller's next: refused with the caller's own view, and only that.
    await guess(harald, duel.id, 'SLOTH');
    await guess(arne, duel.id, 'BRICK');
    for (const attempt of [1, 3, 6]) {
      const stale = await unchanged(() => act(arne, duel.id, { type: 'guess', word: 'CRANE', attempt }), 409, 'stale_progress');
      expect(stale.body.error.game).toMatchObject({ id: duel.id, revision: 3, moveCount: 1, wordduel: { nextGuess: 2, you: { guesses: [{ word: 'BRICK' }] }, opponent: { status: 'playing' } } });
      expect(text(stale)).not.toMatch(/SLOTH|CRANE"|"word":"CRANE/);
      expect(Object.keys(stale.body.error.game.wordduel.opponent)).toEqual(['status']);
    }
  });

  it('answers a repeated request with the game as the caller may see it now, and refuses the same ID for anything else', async () => {
    const duel = await newDuel('no');
    const { host: arne, guest: harald } = duel;
    const wordId = randomUUID();
    const first = await act(arne, duel.id, { type: 'word', word: 'gråte' }, wordId);
    expect(first.body.duplicate).toBe(false);
    // The answer was lost: the same request, also typed another way that is the same word.
    for (const word of ['gråte', 'GRÅTE', 'gra\u030ate ']) {
      const again = await act(arne, duel.id, { type: 'word', word }, wordId);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ duplicate: true, game: { revision: 1, wordduel: { you: { word: 'GRÅTE' } } } });
    }
    // The same ID for another word, or another action: refused, and the locked word stays.
    for (const action of [{ type: 'word', word: 'ØRRET' }, { type: 'word', word: 'nope' }, { type: 'leave' }, { type: 'guess', word: 'GRÅTE', attempt: 1 }]) {
      const reused = await act(arne, duel.id, action, wordId);
      expect([reused.status, reused.body.error.code]).toEqual([409, 'request_id_reused']);
    }
    // The other player cannot use it to learn anything: the ID is the caller's own.
    const probe = await act(harald, duel.id, { type: 'word', word: 'GRÅTE' }, wordId);
    expect(probe.body).toMatchObject({ duplicate: false, game: { wordduel: { you: { word: 'GRÅTE' }, phase: 'playing' } } });

    const guessId = randomUUID();
    const made = await act(arne, duel.id, { type: 'guess', word: 'blåbæ', attempt: 1 }, guessId);
    expect(made.body.game.moveCount).toBe(1);
    await guess(arne, duel.id, 'ØRRET');
    await guess(harald, duel.id, 'SLOTH');
    // A late repeat of the first guess: no second attempt is used, and the view is today's.
    const repeat = await act(arne, duel.id, { type: 'guess', word: 'BLÅBÆ', attempt: 1 }, guessId);
    expect(repeat.body).toMatchObject({ duplicate: true, game: { moveCount: 2, wordduel: { you: { status: 'playing', guesses: [{ word: 'BLÅBÆ' }, { word: 'ØRRET' }] }, opponent: { status: 'playing' } } } });
    expect(text(repeat)).not.toContain('SLOTH');
    for (const action of [{ type: 'guess', word: 'ØRRET', attempt: 1 }, { type: 'guess', word: 'BLÅBÆ', attempt: 2 }, { type: 'resign' }]) {
      const reused = await act(arne, duel.id, action, guessId);
      expect([reused.status, reused.body.error.code]).toEqual([409, 'request_id_reused']);
    }
    // The same guess under a NEW request ID is not a repeat: it names an attempt already made.
    const resent = await act(arne, duel.id, { type: 'guess', word: 'BLÅBÆ', attempt: 1 });
    expect([resent.status, resent.body.error.code]).toEqual([409, 'stale_progress']);
    expect((await stored(duel.id)).actions.filter((a) => a.player === arne.id && a.kind === 'guess')).toHaveLength(2);
    // Finished by a resignation; its repeat finds the finished game.
    const resignId = randomUUID();
    expect((await act(harald, duel.id, { type: 'resign' }, resignId)).body.game.result).toBe('p1');
    expect((await act(harald, duel.id, { type: 'resign' }, resignId)).body).toMatchObject({ duplicate: true, game: { status: 'finished', result: 'p1' } });
  });

  it('ends with no result when someone leaves before both words are locked, and keeps no word', async () => {
    const duel = await newDuel();
    const { host: arne, guest: harald } = duel;
    // Words no other test uses, so that looking through every table says something about this game.
    const lockId = randomUUID();
    await act(arne, duel.id, { type: 'word', word: 'GLYPH' }, lockId);
    expect(await everywhere('GLYPH')).toEqual(['games']);
    const leaveId = randomUUID();
    const left = await act(harald, duel.id, { type: 'leave' }, leaveId);
    expect(left.status).toBe(200);
    expect(left.body.game).toMatchObject({
      status: 'finished', result: 'none', termination: 'left-setup', canDelete: true, canAct: false,
      wordduel: { phase: 'finished', outcome: { kind: 'none', leftBy: 'you' }, you: { word: null, guesses: [] }, opponent: { status: 'finished' }, moves: [] },
    }); // prettier-ignore
    expect(Object.keys(left.body.game.wordduel.opponent)).toEqual(['status']);
    // The word went with the game, in that same write: from the row, and so from everywhere.
    expect(await everywhere('GLYPH')).toEqual([]);
    const row = await stored(duel.id);
    expect(row.payload.log).toEqual([{ type: 'word', seat: 0, word: null }, { type: 'leave', seat: 1 }]);
    expect(row.actions.map(({ kind, move }) => [kind, move])).toEqual([['word', null], ['leave', null]]);
    // Arne is told who left; his own word is gone for him too.
    const seen = await viewOf(arne, duel.id);
    expect(seen.wordduel).toMatchObject({ outcome: { kind: 'none', leftBy: 'opponent' }, you: { word: null } });
    // Not a win, a loss or a draw: listed, and counted on its own.
    for (const p of [arne, harald]) {
      const { duels } = (await get(p, `/history${D}`)).body;
      expect(duels).toMatchObject([{ wins: 0, draws: 0, losses: 0, noResult: 1, games: [{ id: duel.id, outcome: 'none', termination: 'left-setup', moveCount: 0 }] }]);
    }
    // A late repeat of the lock cannot be compared any more: answered with the game as it is,
    // whatever word it carries, and nothing is written.
    for (const word of ['GLYPH', 'NYMPH']) {
      const late = await act(arne, duel.id, { type: 'word', word }, lockId);
      expect(late.body).toMatchObject({ duplicate: true, game: { status: 'finished', result: 'none' } });
    }
    expect((await act(harald, duel.id, { type: 'leave' }, leaveId)).body.duplicate).toBe(true);
    expect((await stored(duel.id)).text).toBe(row.text);
    expect(await everywhere('NYMPH')).toEqual([]);
  });

  it('is forfeited by resigning once both words are locked, also after finishing one’s own guesses', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const { host: arne, guest: harald } = duel;
    await guess(arne, duel.id, 'CRANE'); // Arne has solved and waits
    await guess(harald, duel.id, 'SLOTH');
    const resigned = await act(arne, duel.id, { type: 'resign' });
    expect(resigned.body.game).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation', wordduel: { outcome: { kind: 'forfeit', winner: 'opponent' }, opponent: { word: 'CRANE', guesses: [{ word: 'SLOTH' }] } } });
    expect((await viewOf(harald, duel.id)).wordduel).toMatchObject({ outcome: { kind: 'forfeit', winner: 'you' }, opponent: { word: 'PLANT', guesses: [{ word: 'CRANE' }] } });
    expect((await get(harald, `/history${D}`)).body.duels[0]).toMatchObject({ wins: 1, games: [{ outcome: 'win', termination: 'resignation' }] });
    expect((await stored(duel.id)).actions.at(-1)).toMatchObject({ kind: 'resign', move: null });
  });
});

describe('who may see a Word duel', () => {
  it('nobody but its two players: for anyone else it does not exist', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const outsider = await newPlayer('Ingrid');
    await connect(outsider, duel.host);
    for (const answer of [
      await get(outsider, `/games/${duel.id}${D}`),
      await act(outsider, duel.id, { type: 'guess', word: 'CRANE', attempt: 1 }),
      await act(outsider, duel.id, { type: 'resign' }),
      await get(outsider, `/games/${duel.id}/deletion${D}`),
      await call('DELETE', `/games/${duel.id}${D}`, { credential: outsider.credential }),
      await post(outsider, `/challenges${D}`, { requestId: randomUUID(), rematchOf: duel.id }),
      await get(outsider, `/challenges/${duel.challengeId}${D}`),
    ]) {
      expect(answer.status).toBe(404);
      expect(text(answer)).not.toMatch(/PLANT|CRANE|wordduel/);
    }
    for (const path of [`/games${D}`, `/history${D}`, `/challenges${D}`, `/notices${D}`]) expect(text(await get(outsider, path))).not.toMatch(/PLANT|CRANE|wordduel/);
    // Signed out: nothing at all.
    expect((await get(undefined, `/games/${duel.id}${D}`)).status).toBe(401);
    expect((await stored(duel.id)).revision).toBe(2);
  });

  it('a site that does not ask for the type is sent none of it, and can change none of it', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const { host: arne, guest: harald } = duel;
    await guess(arne, duel.id, 'SLOTH');
    const finished = await locked(await startDuel(arne, harald), 'BRICK', 'JUMPY');
    await act(harald, finished.id, { type: 'resign' });
    const before = await stored(duel.id);
    for (const old of [V08, V06, '']) {
      const level2 = old !== V06 && old !== '';
      // Lists, history and challenges leave it out; the people met in it are still there.
      for (const path of [`/games${old}`, `/history${old}`, ...(level2 ? [`/challenges${old}`, `/notices${old}`] : [])]) {
        const answer = await get(arne, path);
        expect(answer.status).toBe(200);
        expect(text(answer)).not.toMatch(/wordduel|PLANT|CRANE|SLOTH|BRICK|JUMPY|duels/);
      }
      expect((await get(arne, `/history${old}`)).body).toEqual({ history: [], ...(old === '' ? {} : { tables: [] }) });
      const opponents = await get(arne, `/opponents${old === '' ? '?' : `${old}&`}friends=1`);
      expect(opponents.body.opponents).toMatchObject([{ id: harald.id, sharedGames: 2 }]);
      // Asked for directly, each is refused whole with the answer such a site already shows.
      for (const answer of [
        await get(arne, `/games/${duel.id}${old}`),
        await get(arne, `/games/${finished.id}${old}`),
        await post(arne, `/games/${duel.id}/actions${old}`, { requestId: randomUUID(), expectedRevision: 0, action: { type: 'resign' } }),
        await post(arne, `/games/${duel.id}/actions${old}`, { requestId: randomUUID(), action: { type: 'guess', word: 'CRANE', attempt: 2 } }),
        await get(arne, `/games/${finished.id}/deletion${old}`),
        await call('DELETE', `/games/${finished.id}${old}`, { credential: arne.credential }),
        await post(arne, `/games/${finished.id}/rematch${old}`),
        ...(level2 ? [await post(arne, `/challenges${old}`, { requestId: randomUUID(), rematchOf: finished.id }), await get(arne, `/challenges/${duel.challengeId}${old}`)] : []),
      ]) {
        expect([answer.status, answer.body.error.code]).toEqual([422, 'unsupported_game']);
        expect(answer.body.error.message).toBe('This game needs a newer version of FriendlyGames. Reload the page to update.');
        expect(text(answer)).not.toMatch(/PLANT|CRANE|SLOTH|BRICK|JUMPY|wordduel/);
      }
    }
    const after = await stored(duel.id);
    expect(after.text).toBe(before.text);
    expect(after.revision).toBe(before.revision);
    expect((await stored(finished.id)).status).toBe('finished');
    expect((await sql`select count(*)::int as n from challenges where rematch_of = ${finished.id}`)[0].n).toBe(0);
  });
});

describe('the order of a player’s games', () => {
  it('is the same on every read, also where games share a time and at the 200th place', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const duel = await startDuel(arne, harald);
    // 204 chess games that all last changed at the same instant, made as rows: the API is asked
    // only to list them.
    const at = new Date(Date.now() - 60_000).toISOString();
    const ids = (
      await sql<{ id: string }[]>`
        insert into games (game_type, schema_version, status, payload, created_by, created_at, updated_at)
        select 'chess', 1, 'active', '{"initialFen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","moves":[]}'::jsonb, ${arne.id}, ${at}, ${at}
          from generate_series(1, 204)
        returning id`
    ).map(({ id }) => id);
    await sql`insert into game_participants (game_id, player_id, seat) select id, ${arne.id}, 'white' from games where id = any(${ids}::uuid[])`;
    await sql`insert into game_participants (game_id, player_id, seat) select id, ${harald.id}, 'black' from games where id = any(${ids}::uuid[])`;
    const expected = [duel.id, ...[...ids].sort().reverse()].slice(0, 200);
    const read = async (p: TestPlayer) => ((await get(p, `/games${D}`)).body.games as { id: string }[]).map((g) => g.id);
    const first = await read(arne);
    expect(first).toHaveLength(200);
    expect(first).toEqual(expected);
    for (let i = 0; i < 3; i++) expect(await read(arne)).toEqual(first);
    expect(await read(harald)).toEqual(first);
    // An ordinary guess in the duel moves nothing in it: not the order, not who is inside the cap.
    await locked(duel);
    const afterLocks = await read(arne);
    await guess(harald, duel.id, 'SLOTH');
    expect(await read(arne)).toEqual(afterLocks);
    expect(afterLocks).toEqual(expected);
    // A site that does not ask for duels has its 200 chosen without them.
    expect(((await get(arne, `/games${V08}`)).body.games as { id: string }[]).map((g) => g.id)).toEqual([...ids].sort().reverse().slice(0, 200));
  });
});

describe('the contract', () => {
  it('says the backend knows Word duel', async () => {
    expect((await get(undefined, '/contract')).body.contract).toMatchObject({ level: 3, wordDuel: true });
  });
});
