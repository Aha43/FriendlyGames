// The chess grace setting (#190), against the real local backend: whether a shared Chess or
// Fischer Random game offers Undo before a move is sent. Chosen when the challenge is made,
// shown before it is accepted, given to the game by the database, inherited by a rematch, and
// never changed. The server holds no move: the setting is told, not enforced.
import { afterAll, describe, expect, it } from 'vitest';
import { connect, db, finishAndDelete, get, post, table } from './challenge-kit';
import { call, move, newPlayer, randomUUID, startGame, type TestPlayer } from './client';
import { deleteProfile } from './profile-kit';

const sql = db();
afterAll(() => sql.end());

/** The current site: every game type, contract level 3. */
const N = '?types=chess,chess960,yatzy,wordduel&contract=3';
/** The v0.6.0 site: no contract declared, three types. */
const OLD = '?types=chess,chess960,yatzy';

const create = (host: TestPlayer, body: Record<string, unknown>, requestId: string = randomUUID()) => post(host, `/challenges${N}`, { requestId, ...body });
const accept = (guest: TestPlayer, id: string) => post(guest, `/challenges/${id}/accept${N}`);
/** Resign, as today's site sends it (the shared helper declares no types, so it cannot act in Fischer Random). */
const resign = (p: TestPlayer, gameId: string, revision: number) =>
  post(p, `/games/${gameId}/actions${N}`, { requestId: randomUUID(), expectedRevision: revision, action: { type: 'resign' } });
const gameOf = async (p: TestPlayer, id: string, suffix = N) => (await get(p, `/games/${id}${suffix}`)).body.game;
const optionsOf = async (challengeId: string) => (await sql`select options from challenges where id = ${challengeId}`)[0]?.options as Record<string, unknown> | null;
const columnOf = async (gameId: string) => (await sql`select move_grace from games where id = ${gameId}`)[0]?.move_grace as boolean | undefined;
const rowOf = async (gameId: string) => (await sql`select g::text as row from games g where id = ${gameId}`)[0]?.row as string;
/** A database refusal, by its SQLSTATE; "ok" if the statement went through. */
const refusal = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};
const CHECK = '23514';
const UNIQUE = '23505';

/** A started chess-family game with the setting as given (left out: not sent at all). */
async function started(grace: boolean | undefined, type = 'chess') {
  const { host, guests: [guest] } = await table(1);
  const made = await create(host, { type, friendPlayerId: guest.id, ...(grace === undefined ? {} : { moveGrace: grace }) });
  expect(made.status).toBe(201);
  const accepted = await accept(guest, made.body.challenge.id);
  expect(accepted.status).toBe(200);
  return { host, guest, challengeId: made.body.challenge.id as string, game: accepted.body.game as { id: string; revision: number; moveGrace?: boolean } };
}
/** The same, finished by White resigning. */
async function finished(grace: boolean | undefined, type = 'chess') {
  const made = await started(grace, type);
  expect((await resign(made.host, made.game.id, made.game.revision)).status).toBe(200);
  return made;
}
const deleteGame = async (by: TestPlayer, gameId: string) => {
  const preview = await get(by, `/games/${gameId}/deletion${N}`);
  const warned = (preview.body.deletion.removesFromPlayWith as { id: string }[]).map((p) => p.id).join(',');
  expect((await call('DELETE', `/games/${gameId}${N}&warned=${warned}`, { credential: by.credential })).status).toBe(200);
};

describe('what this backend says it offers', () => {
  it('names the grace setting in its contract', async () => {
    expect((await get(undefined, '/contract')).body.contract).toMatchObject({ level: 3, moveGrace: true });
  });
});

describe('choosing the setting when a challenge is made', () => {
  it('is on unless turned off, for both chess types, and stored only when off', async () => {
    const { host, guests: [guest] } = await table(1);
    for (const type of ['chess', 'chess960']) {
      for (const [sent, shown] of [[undefined, true], [true, true], [false, false]] as const) {
        const made = await create(host, { type, friendPlayerId: guest.id, ...(sent === undefined ? {} : { moveGrace: sent }) });
        expect([made.status, made.body.challenge.moveGrace], `${type} ${sent}`).toEqual([201, shown]);
        const id = made.body.challenge.id as string;
        // Absent means on; only "off" is written.
        expect(await optionsOf(id)).toEqual(shown ? { via: 'player' } : { via: 'player', grace: false });
        // The guest sees it before answering: on the challenge, and in the list.
        expect((await get(guest, `/challenges/${id}${N}`)).body.challenge).toMatchObject({ state: 'pending', yourResponse: 'pending', moveGrace: shown });
        const incoming = (await get(guest, `/challenges${N}`)).body.incoming as { id: string; moveGrace?: boolean }[];
        expect(incoming.find((c) => c.id === id)?.moveGrace).toBe(shown);
        const outgoing = (await get(host, `/challenges${N}`)).body.outgoing as { id: string; moveGrace?: boolean }[];
        expect(outgoing.find((c) => c.id === id)?.moveGrace).toBe(shown);
        expect((await post(host, `/challenges/${id}/cancel${N}`)).status).toBe(200);
      }
    }
  });

  it('refuses anything but true or false, and the setting for a game that is not chess: nothing is made', async () => {
    const { host, guests } = await table(2);
    const count = async () => (await sql`select count(*)::int as n from challenges where created_by = ${host.id}`)[0].n as number;
    const refused = async (body: Record<string, unknown>) => {
      const r = await create(host, body);
      return [r.status, r.body.error?.code, r.body.error?.message];
    };
    for (const bad of ['false', 'true', 0, 1, null, {}, []]) {
      expect(await refused({ type: 'chess', friendPlayerId: guests[0].id, moveGrace: bad }), JSON.stringify(bad)).toEqual([400, 'bad_request', '"moveGrace" must be true or false.']);
      expect(await refused({ rematchOf: randomUUID(), moveGrace: bad }), JSON.stringify(bad)).toEqual([400, 'bad_request', '"moveGrace" must be true or false.']);
    }
    const unrelated = '"moveGrace" is for Chess and Fischer Random, not this game type.';
    for (const moveGrace of [true, false]) {
      expect(await refused({ type: 'yatzy', mode: 'free', friendPlayerIds: guests.map((g) => g.id), moveGrace })).toEqual([400, 'bad_request', unrelated]);
      expect(await refused({ type: 'wordduel', language: 'en', friendPlayerId: guests[0].id, moveGrace })).toEqual([400, 'bad_request', unrelated]);
    }
    expect(await count()).toBe(0);
    // Other types say nothing of it, anywhere.
    const yatzy = await create(host, { type: 'yatzy', mode: 'free', friendPlayerIds: guests.map((g) => g.id) });
    const duel = await create(host, { type: 'wordduel', language: 'no', friendPlayerId: guests[0].id });
    for (const made of [yatzy, duel]) {
      expect(made.status).toBe(201);
      expect(made.body.challenge).not.toHaveProperty('moveGrace');
      expect(await optionsOf(made.body.challenge.id)).not.toHaveProperty('grace');
    }
    const game = (await accept(guests[0], duel.body.challenge.id)).body.game;
    expect(game).not.toHaveProperty('moveGrace');
    expect(await columnOf(game.id)).toBe(true);
  });

  it('is shown on a link before anyone accepts, signed in or not', async () => {
    const host = await newPlayer('Arne');
    const guest = await newPlayer('Harald');
    for (const [sent, shown] of [[false, false], [undefined, true]] as const) {
      const made = await create(host, { type: 'chess960', friendEmail: `venn-${randomUUID()}@example.test`, ...(sent === undefined ? {} : { moveGrace: sent }) });
      expect([made.status, made.body.challenge.moveGrace]).toEqual([201, shown]);
      const token = made.body.link.token as string;
      expect((await post(undefined, `/challenges/link/preview${N}`, { token })).body.challenge).toEqual({ host: { displayName: host.name }, type: 'chess960', moveGrace: shown, state: 'open' });
      expect((await post(guest, `/challenges/link/preview${N}`, { token })).body.challenge).toMatchObject({ type: 'chess960', moveGrace: shown, state: 'open' });
      expect((await post(host, `/challenges/link/preview${N}`, { token })).body.challenge).toMatchObject({ moveGrace: shown, state: 'own' });
      const accepted = await post(guest, `/challenges/link/accept${N}`, { token });
      expect([accepted.status, accepted.body.game?.moveGrace]).toEqual([200, shown]);
      // Afterwards the one who answered still reads the same.
      expect((await post(guest, `/challenges/link/preview${N}`, { token })).body.challenge).toMatchObject({ moveGrace: shown, state: 'started' });
    }
    // A Word duel link names its language and no grace setting.
    await connect(host, guest);
    const duel = await create(host, { type: 'wordduel', language: 'en', friendEmail: `duell-${randomUUID()}@example.test` });
    expect((await post(undefined, `/challenges/link/preview${N}`, { token: duel.body.link.token })).body.challenge).toEqual({ host: { displayName: host.name }, type: 'wordduel', language: 'en', state: 'open' });
  });

  it('is told with the notice of a declined or cancelled challenge, for chess only', async () => {
    const { host, guests } = await table(2);
    const off = await create(host, { friendPlayerId: guests[0].id, moveGrace: false });
    const on = await create(host, { type: 'chess960', friendPlayerId: guests[0].id });
    const yatzy = await create(host, { type: 'yatzy', mode: 'forced', friendPlayerIds: guests.map((g) => g.id) });
    for (const made of [off, on, yatzy]) expect((await post(guests[0], `/challenges/${made.body.challenge.id}/decline${N}`, {})).status).toBe(200);
    const notices = (await get(host, `/notices${N}`)).body.notices as { challengeId: string; moveGrace?: boolean }[];
    const of = (made: typeof off) => notices.find((n) => n.challengeId === made.body.challenge.id)!;
    expect(of(off)).toMatchObject({ kind: 'challenge_declined', type: 'chess', moveGrace: false });
    expect(of(on)).toMatchObject({ kind: 'challenge_declined', type: 'chess960', moveGrace: true });
    expect(of(yatzy)).toMatchObject({ kind: 'challenge_declined', type: 'yatzy', mode: 'forced' });
    expect(of(yatzy)).not.toHaveProperty('moveGrace');
  });
});

describe('the game that starts', () => {
  it('has the challenge’s setting, for both players, on every read, and to an older site too', async () => {
    for (const [sent, shown] of [[false, false], [true, true], [undefined, true]] as const) {
      const { host, guest, challengeId, game } = await started(sent, sent === false ? 'chess960' : 'chess');
      expect(game.moveGrace).toBe(shown);
      expect(await columnOf(game.id)).toBe(shown);
      for (const p of [host, guest]) {
        expect((await gameOf(p, game.id)).moveGrace).toBe(shown);
        expect(((await get(p, `/games${N}`)).body.games as { id: string; moveGrace?: boolean }[]).find((g) => g.id === game.id)?.moveGrace).toBe(shown);
        // A site from before challenges reads the same game, with one more field it does not know.
        expect(await gameOf(p, game.id, OLD)).toMatchObject({ id: game.id, status: 'active', moveGrace: shown });
      }
      expect((await get(host, `/challenges/${challengeId}${N}`)).body.challenge).toMatchObject({ state: 'started', gameId: game.id, moveGrace: shown });
    }
  });

  it('a game started the earlier way, and one from before the setting, is on', async () => {
    const white = await newPlayer('Arne');
    const black = await newPlayer('Harald');
    const { game: legacy } = await startGame(white, black);
    expect(await columnOf(legacy.id)).toBe(true);
    expect((await gameOf(white, legacy.id, OLD)).moveGrace).toBe(true);
    expect((await gameOf(black, legacy.id)).moveGrace).toBe(true);
  });

  it('holds no move on the server whatever the setting: a move sent is a move made, at once', async () => {
    for (const grace of [false, true]) {
      const { host, guest, game } = await started(grace);
      const made = await move(host, game.id, game.revision, 'e2e4');
      expect([made.status, made.body.game.moveCount, made.body.game.moveGrace]).toEqual([200, 1, grace]);
      expect((await gameOf(guest, game.id)).moveCount).toBe(1);
    }
  });

  it('keeps its setting when the challenge it came from is reduced to a tombstone, which holds no setting', async () => {
    const { host, challengeId, game } = await started(false);
    expect(await optionsOf(challengeId)).toEqual({ via: 'player', grace: false });
    await finishAndDelete(host, game.id);
    const [left] = await sql`select c::text as row, options, game_type from challenges c where id = ${challengeId}`;
    expect([left.options, left.game_type]).toEqual([null, null]);
    expect(left.row).not.toContain('grace');
  });
});

describe('a retry of the request that made a challenge', () => {
  it('left out and true are the same request; another setting under the same ID is a reused ID', async () => {
    const { host, guests: [guest] } = await table(1);
    const count = async () => (await sql`select count(*)::int as n from challenges where created_by = ${host.id}`)[0].n as number;
    const again = async (requestId: string, moveGrace: boolean | undefined) => {
      const r = await create(host, { type: 'chess', friendPlayerId: guest.id, ...(moveGrace === undefined ? {} : { moveGrace }) }, requestId);
      return r.status === 200 ? ['duplicate', r.body.duplicate, r.body.challenge.moveGrace] : [r.status, r.body.error.code];
    };
    for (const [first, same, other] of [
      [undefined, [undefined, true], [false]],
      [true, [undefined, true], [false]],
      [false, [false], [undefined, true]],
    ] as const) {
      const requestId = randomUUID();
      const made = await create(host, { type: 'chess', friendPlayerId: guest.id, ...(first === undefined ? {} : { moveGrace: first }) }, requestId);
      expect(made.status).toBe(201);
      const shown = first !== false;
      for (const moveGrace of same) expect(await again(requestId, moveGrace), `${first} then ${moveGrace}`).toEqual(['duplicate', true, shown]);
      for (const moveGrace of other) expect(await again(requestId, moveGrace), `${first} then ${moveGrace}`).toEqual([409, 'request_id_reused']);
      expect((await get(host, `/challenges/${made.body.challenge.id}${N}`)).body.challenge).toMatchObject({ state: 'pending', revision: 0, moveGrace: shown });
    }
    expect(await count()).toBe(3);
  });

  it('after the game was deleted the answer is "deleted", whatever setting the retry names', async () => {
    const { host, guest, game } = await started(false);
    const requestId = (await sql`select create_request_id from challenges where game_id = ${game.id}`)[0].create_request_id as string;
    await finishAndDelete(host, game.id);
    for (const moveGrace of [false, true, undefined]) {
      const r = await create(host, { type: 'chess', friendPlayerId: guest.id, ...(moveGrace === undefined ? {} : { moveGrace }) }, requestId);
      expect([r.status, r.body.error.code], String(moveGrace)).toEqual([410, 'game_deleted']);
    }
  });

  it('after the invited address was removed: the same setting is answered as before, another is a reused ID', async () => {
    const host = await newPlayer('Harald');
    const invited = await newPlayer('Arne');
    const requestId = randomUUID();
    const body = { type: 'chess', friendEmail: invited.email, moveGrace: false };
    const made = await create(host, body, requestId);
    expect(made.status).toBe(201);
    await deleteProfile(invited);
    // The address can no longer be compared: this address and any other get the same answer.
    for (const friendEmail of [invited.email, `en-annen-${randomUUID()}@example.test`]) {
      const same = await create(host, { ...body, friendEmail }, requestId);
      expect([same.status, same.body.error.code]).toEqual([409, 'invitation_recipient_removed']);
      expect(same.body.error.challenge).toMatchObject({ id: made.body.challenge.id, state: 'pending', recipientRemoved: true, moveGrace: false });
      for (const moveGrace of [true, undefined]) {
        const other = await create(host, { type: 'chess', friendEmail, ...(moveGrace === undefined ? {} : { moveGrace }) }, requestId);
        expect([other.status, other.body.error.code], String(moveGrace)).toEqual([409, 'request_id_reused']);
      }
    }
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 1 }]);
  });
});

describe('a rematch', () => {
  const ask = (p: TestPlayer, rematchOf: string, extra: Record<string, unknown> = {}, requestId: string = randomUUID()) => create(p, { rematchOf, ...extra }, requestId);
  const pendingFor = async (sourceId: string) => (await sql`select id from challenges where rematch_source = ${sourceId}`).map((r) => r.id as string);

  it('inherits the finished game’s setting, whichever player asks and whether or not the request says so; both converge on one challenge', async () => {
    for (const grace of [false, true]) {
      for (const type of ['chess', 'chess960']) {
        const { host, guest, game } = await finished(grace, type);
        // The guest asks first, saying nothing (as the v0.9.0 site does); the host then names the inherited value.
        const first = await ask(guest, game.id);
        expect([first.status, first.body.challenge.moveGrace, first.body.challenge.rematchOf], `${type} ${grace}`).toEqual([201, grace, game.id]);
        const second = await ask(host, game.id, { moveGrace: grace });
        expect([second.status, second.body.duplicate, second.body.challenge.id, second.body.challenge.moveGrace]).toEqual([200, true, first.body.challenge.id, grace]);
        expect(await pendingFor(game.id)).toEqual([first.body.challenge.id]);
        expect(await optionsOf(first.body.challenge.id)).toEqual(grace ? { via: 'rematch' } : { via: 'rematch', grace: false });
        const again = await accept(host, first.body.challenge.id);
        expect([again.status, again.body.game.moveGrace, again.body.game.type]).toEqual([200, grace, type]);
        expect(await columnOf(again.body.game.id)).toBe(grace);
      }
    }
  });

  it('and so does its own rematch, and the one after that', async () => {
    const first = await finished(false);
    const { host, guest } = first;
    let game = first.game;
    for (let round = 0; round < 3; round++) {
      const made = await ask(round % 2 ? guest : host, game.id);
      expect([made.status, made.body.challenge.moveGrace]).toEqual([201, false]);
      const next = (await accept(round % 2 ? host : guest, made.body.challenge.id)).body.game as typeof game;
      expect(next.moveGrace).toBe(false);
      // Colours swap each time: whoever is White now resigns.
      const white = (await gameOf(host, next.id)).yourSeat === 'white' ? host : guest;
      expect((await resign(white, next.id, next.revision)).status).toBe(200);
      game = next;
    }
  });

  it('refuses a request that asks for the other setting: nothing is made, joined or answered with the rematch', async () => {
    for (const grace of [false, true]) {
      const { host, guest, game } = await finished(grace);
      const refused = async (p: TestPlayer) => {
        const r = await ask(p, game.id, { moveGrace: !grace });
        return [r.status, r.body.error?.code, r.body.error?.moveGrace];
      };
      expect(await refused(host)).toEqual([409, 'rematch_setting_fixed', grace]);
      expect(await pendingFor(game.id)).toEqual([]);
      // Also while the other player's request waits: not joined to it.
      const waiting = await ask(guest, game.id);
      expect(await refused(host)).toEqual([409, 'rematch_setting_fixed', grace]);
      expect(await sql`select 1 from challenge_request_aliases where challenge_id = ${waiting.body.challenge.id}`).toHaveLength(0);
      // And once the rematch has started: still the setting, not the game.
      expect((await accept(host, waiting.body.challenge.id)).status).toBe(200);
      expect(await refused(guest)).toEqual([409, 'rematch_setting_fixed', grace]);
      expect((await ask(guest, game.id, { moveGrace: grace })).body.error.code).toBe('rematch_exists');
    }
  });

  it('a retry is answered from the challenge’s stored setting, before the finished game is looked for, also after that game is gone', async () => {
    const { host, guest, game } = await finished(false);
    const [mine, theirs] = [randomUUID(), randomUUID()];
    const made = await ask(host, game.id, {}, mine);
    const joined = await ask(guest, game.id, {}, theirs);
    expect([made.status, joined.status, joined.body.challenge.id]).toEqual([201, 200, made.body.challenge.id]);
    const retry = async (p: TestPlayer, id: string, extra: Record<string, unknown>) => {
      const r = await ask(p, game.id, extra, id);
      return r.status === 200 ? [200, r.body.duplicate, r.body.challenge.id, r.body.challenge.moveGrace] : [r.status, r.body.error.code];
    };
    const same = [200, true, made.body.challenge.id, false];
    const check = async () => {
      // Left out means inherited, never "true"; the stored setting named is the same request; the other is not.
      for (const [p, id] of [[host, mine], [guest, theirs]] as const) {
        expect(await retry(p, id, {})).toEqual(same);
        expect(await retry(p, id, { moveGrace: false })).toEqual(same);
        expect(await retry(p, id, { moveGrace: true })).toEqual([409, 'request_id_reused']);
      }
    };
    await check();
    // The finished game is deleted while the challenge waits: the challenge still knows.
    await deleteGame(guest, game.id);
    expect(await sql`select rematch_of, rematch_source, options from challenges where id = ${made.body.challenge.id}`).toEqual([{ rematch_of: null, rematch_source: game.id, options: { via: 'rematch', grace: false } }]);
    await check();
    // A new request for the deleted game finds no game; the waiting challenge still starts, off.
    expect((await ask(guest, game.id)).body.error.code).toBe('game_not_found');
    const startedGame = await accept(guest, made.body.challenge.id);
    expect([startedGame.status, startedGame.body.game.moveGrace, startedGame.body.challenge.rematchOf]).toEqual([200, false, null]);
    expect(await columnOf(startedGame.body.game.id)).toBe(false);
    await check();
  });

  it('made the earlier, direct way inherits too', async () => {
    const { host, guest, game } = await finished(false, 'chess960');
    const legacy = await post(guest, `/games/${game.id}/rematch${OLD}`);
    expect([legacy.status, legacy.body.game.moveGrace]).toEqual([201, false]);
    expect(await columnOf(legacy.body.game.id)).toBe(false);
    expect((await gameOf(host, legacy.body.game.id)).moveGrace).toBe(false);
  });

  it('of a Word duel takes no setting', async () => {
    const { host, guests: [guest] } = await table(1);
    const made = await create(host, { type: 'wordduel', language: 'en', friendPlayerId: guest.id });
    const game = (await accept(guest, made.body.challenge.id)).body.game;
    for (const [p, word] of [[host, 'PLANT'], [guest, 'CRANE']] as const) {
      expect((await post(p, `/games/${game.id}/actions${N}`, { requestId: randomUUID(), action: { type: 'word', word } })).status).toBe(200);
    }
    expect((await post(host, `/games/${game.id}/actions${N}`, { requestId: randomUUID(), action: { type: 'resign' } })).status).toBe(200);
    const unrelated = [400, 'bad_request', '"moveGrace" is for Chess and Fischer Random, not this game type.'];
    const named = async (p: TestPlayer, moveGrace: boolean, requestId?: string) => {
      const r = await ask(p, game.id, { moveGrace }, requestId);
      return [r.status, r.body.error?.code, r.body.error?.message];
    };
    for (const moveGrace of [true, false]) expect(await named(guest, moveGrace)).toEqual(unrelated);
    const [mine, theirs] = [randomUUID(), randomUUID()];
    const again = await ask(guest, game.id, {}, mine);
    expect(again.status).toBe(201);
    expect(again.body.challenge).not.toHaveProperty('moveGrace');
    expect((await ask(host, game.id, {}, theirs)).body.challenge.id).toBe(again.body.challenge.id);
    // A retry of either player's request is held to the same rule as a new one (review of #197):
    // naming the setting is refused, by the type of the challenge the request led to, and
    // leaving it out is the same request as before.
    const retries = async () => {
      for (const [p, id] of [[guest, mine], [host, theirs]] as const) {
        for (const moveGrace of [true, false]) expect(await named(p, moveGrace, id), `${moveGrace}`).toEqual(unrelated);
        const same = await ask(p, game.id, {}, id);
        expect([same.status, same.body.duplicate, same.body.challenge.id]).toEqual([200, true, again.body.challenge.id]);
      }
    };
    await retries();
    // Also once the finished duel is gone: the challenge's own type decides.
    await deleteGame(host, game.id);
    await retries();
    // And once the rematch itself was played and deleted, "deleted" comes first, whatever is named.
    const rematch = (await accept(host, again.body.challenge.id)).body.game as { id: string };
    for (const [p, word] of [[guest, 'PLANT'], [host, 'CRANE']] as const) {
      expect((await post(p, `/games/${rematch.id}/actions${N}`, { requestId: randomUUID(), action: { type: 'word', word } })).status).toBe(200);
    }
    expect((await post(host, `/games/${rematch.id}/actions${N}`, { requestId: randomUUID(), action: { type: 'resign' } })).status).toBe(200);
    await deleteGame(guest, rematch.id);
    for (const [p, id] of [[guest, mine], [host, theirs]] as const) {
      for (const extra of [{}, { moveGrace: true }, { moveGrace: false }]) {
        const r = await ask(p, game.id, extra, id);
        expect([r.status, r.body.error.code], JSON.stringify(extra)).toEqual([410, 'game_deleted']);
      }
    }
  });

  it('asked for by both players at once is one challenge with the inherited setting', async () => {
    for (let i = 0; i < 3; i++) {
      const { host, guest, game } = await finished(false);
      const answers = await Promise.all([ask(host, game.id), ask(guest, game.id, { moveGrace: false })]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
      expect(new Set(answers.map((a) => a.body.challenge.id)).size).toBe(1);
      expect(answers.map((a) => a.body.challenge.moveGrace)).toEqual([false, false]);
      expect(await pendingFor(game.id)).toHaveLength(1);
    }
  });
});

describe('what the database itself enforces, whatever function writes', () => {
  it('a challenge’s setting cannot be added, removed or changed; everything else about it still can', async () => {
    const { host, guests: [guest] } = await table(1);
    const off = (await create(host, { friendPlayerId: guest.id, moveGrace: false })).body.challenge.id as string;
    const on = (await create(host, { friendPlayerId: guest.id })).body.challenge.id as string;
    expect(await refusal(() => sql`update challenges set options = options - 'grace' where id = ${off}`)).toBe(CHECK);
    expect(await refusal(() => sql`update challenges set options = options || '{"grace": false}'::jsonb where id = ${on}`)).toBe(CHECK);
    // Only "off", and only for chess, is a value at all.
    expect(await refusal(() => sql`update challenges set options = options || '{"grace": true}'::jsonb where id = ${on}`)).toBe(CHECK);
    expect(await refusal(() => sql`insert into challenges (created_by, create_request_id, game_type, options) values (${host.id}, ${randomUUID()}, 'chess', '{"via": "player", "grace": true}')`)).toBe(CHECK);
    expect(await refusal(() => sql`insert into challenges (created_by, create_request_id, game_type, options) values (${host.id}, ${randomUUID()}, 'yatzy', '{"via": "table", "mode": "free", "grace": false}')`)).toBe(CHECK);
    expect(await refusal(() => sql`update challenges set revision = revision + 1, updated_at = now(), options = options || '{"via": "player"}'::jsonb where id = any(${[off, on]}::uuid[])`)).toBe('ok');
    expect([await optionsOf(off), await optionsOf(on)]).toEqual([{ via: 'player', grace: false }, { via: 'player' }]);
  });

  it('a rematch challenge takes the finished game’s setting whatever it is given', async () => {
    const off = await finished(false);
    const on = await finished(true);
    const insert = async (source: typeof off, options: object) =>
      (await sql`insert into challenges (created_by, create_request_id, game_type, options, rematch_of, rematch_source)
                 values (${source.host.id}, ${randomUUID()}, 'chess', ${sql.json(options as never)}, ${source.game.id}, ${source.game.id}) returning options`)[0].options;
    // As an earlier function writes it: no setting at all.
    expect(await insert(off, { via: 'rematch' })).toEqual({ via: 'rematch', grace: false });
    await sql`delete from challenges where rematch_source = ${off.game.id}`;
    expect(await insert(on, { via: 'rematch', grace: false })).toEqual({ via: 'rematch' });
  });

  it('the transfer happens once: no later change to the challenge, and nothing else, changes the game — fresh, after moves, or finished', async () => {
    for (const grace of [false, true]) {
      const { host, guest, challengeId, game } = await started(grace);
      const touch = () => sql`update challenges set revision = revision + 1, updated_at = now() where id = ${challengeId}`;
      const stages = {
        fresh: async () => undefined,
        moved: async () => void expect((await move(host, game.id, game.revision, 'e2e4')).status).toBe(200),
        finished: async () => void expect((await resign(guest, game.id, (await gameOf(guest, game.id)).revision)).status).toBe(200),
      };
      for (const [stage, reach] of Object.entries(stages)) {
        await reach();
        const before = await rowOf(game.id);
        // The challenge is updated, as accepting, answering and listing do: the game is as it was.
        expect(await refusal(touch), stage).toBe('ok');
        expect(await rowOf(game.id), stage).toBe(before);
        // The challenge's own setting cannot be turned, so there is nothing new to transfer.
        expect(await refusal(() => sql`update challenges set options = ${sql.json((grace ? { via: 'player', grace: false } : { via: 'player' }) as never)} where id = ${challengeId}`), stage).toBe(CHECK);
        // Unlinking and linking again is not a way round it.
        expect(await refusal(() => sql`update challenges set game_id = null where id = ${challengeId}`), stage).toBe(CHECK);
        // The game's setting itself: refused directly, to either value.
        expect(await refusal(() => sql`update games set move_grace = ${!grace} where id = ${game.id}`), stage).toBe(CHECK);
        expect(await refusal(() => sql`update games set move_grace = move_grace where id = ${game.id}`), stage).toBe(stage === 'finished' ? CHECK : 'ok');
        // Nor can the game be made unsettled again, to take a setting a second time.
        expect(await refusal(() => sql`update games set move_grace_fixed = false where id = ${game.id}`), stage).toBe(CHECK);
        // Another challenge with the other setting cannot be pointed at the game.
        expect(
          await refusal(() => sql`insert into challenges (created_by, create_request_id, game_type, options, state, game_id)
                                  values (${host.id}, ${randomUUID()}, 'chess', ${sql.json((grace ? { via: 'player', grace: false } : { via: 'player' }) as never)}, 'started', ${game.id})`),
          stage,
        ).toBe(UNIQUE);
        expect(await columnOf(game.id), stage).toBe(grace);
        expect(await rowOf(game.id), stage).toBe(before);
      }
      // Finished: the record is exactly as it ended.
      expect((await gameOf(host, game.id)).moveGrace).toBe(grace);
    }
  });

  it('the first link is the only one that counts: the challenge cannot be unlinked from a living game, and with it tombstoned or deleted by hand no other can turn the setting (review of #197)', async () => {
    const rollback = new Error('rolled back');
    for (const grace of [false, true]) {
      const { host, challengeId, game } = await started(grace);
      const before = await rowOf(game.id);
      expect((await sql`select move_grace_fixed, revision from games where id = ${game.id}`)[0]).toEqual({ move_grace_fixed: true, revision: 0 });
      const { game: elsewhere } = await started(grace);
      const withChoice = (off: boolean) => sql.json((off ? { via: 'player', grace: false } : { via: 'player' }) as never);

      // Cancelled and unlinked, unlinked as if its game were deleted while it lives, or moved to another game: refused.
      expect(await refusal(() => sql`update challenges set state = 'cancelled', game_id = null where id = ${challengeId}`)).toBe(CHECK);
      expect(await refusal(() => sql`update challenges set game_id = null, game_deleted_at = now() where id = ${challengeId}`)).toBe(CHECK);
      expect(await refusal(() => sql`update challenges set game_id = ${elsewhere.id} where id = ${challengeId}`)).toBe(CHECK);
      expect((await sql`select state, game_id from challenges where id = ${challengeId}`)[0]).toEqual({ state: 'started', game_id: game.id });

      // Taken out of the way all the same, in the two ways plain SQL still can: reduced to a
      // tombstone as a deletion would, or the row deleted. The game remembers that it is settled.
      for (const removed of ['tombstoned', 'deleted'] as const) {
        await expect(
          sql.begin(async (tx) => {
            if (removed === 'tombstoned') {
              await tx`update challenges set game_deleted_at = now(), game_id = null, game_type = null, options = null, rematch_of = null, rematch_source = null where id = ${challengeId}`;
            } else {
              await tx`delete from challenges where id = ${challengeId}`;
            }
            expect(await tx`select 1 from challenges where game_id = ${game.id}`).toHaveLength(0);
            const link = (off: boolean) =>
              refusal(() =>
                tx.savepoint(async (inner) => {
                  const [made] = await inner`insert into challenges (created_by, create_request_id, game_type, options) values (${host.id}, ${randomUUID()}, 'chess', ${withChoice(off)}) returning id`;
                  await inner`update challenges set state = 'started', game_id = ${game.id} where id = ${made.id}`;
                }),
              );
            // Another challenge with the other choice is refused the link; the game is as it was.
            expect(await link(grace), removed).toBe(CHECK);
            expect((await tx`select g::text as row from games g where id = ${game.id}`)[0].row, removed).toBe(before);
            // Nor can the game be turned or reopened directly.
            expect(await refusal(() => tx.savepoint((inner) => inner`update games set move_grace = ${!grace} where id = ${game.id}`)), removed).toBe(CHECK);
            expect(await refusal(() => tx.savepoint((inner) => inner`update games set move_grace_fixed = false where id = ${game.id}`)), removed).toBe(CHECK);
            // One with the same choice may name it: nothing changes.
            expect(await link(!grace), removed).toBe('ok');
            expect((await tx`select g::text as row from games g where id = ${game.id}`)[0].row, removed).toBe(before);
            throw rollback;
          }),
        ).rejects.toBe(rollback);
      }
      expect(await rowOf(game.id)).toBe(before);
      expect(await columnOf(game.id)).toBe(grace);
    }
  });

  it('a game that no challenge names cannot be given a setting, and a game of another type cannot be off', async () => {
    const white = await newPlayer('Arne');
    const black = await newPlayer('Harald');
    const { game: legacy } = await startGame(white, black);
    expect(await refusal(() => sql`update games set move_grace = false where id = ${legacy.id}`)).toBe(CHECK);
    // Not even through a challenge made up for it afterwards, once something has been done in the game.
    expect((await move(white, legacy.id, legacy.revision, 'e2e4')).status).toBe(200);
    expect(
      await refusal(() =>
        sql.begin(async (tx) => {
          const [made] = await tx`insert into challenges (created_by, create_request_id, game_type, options) values (${white.id}, ${randomUUID()}, 'chess', '{"via": "player", "grace": false}') returning id`;
          await tx`update challenges set state = 'started', game_id = ${legacy.id} where id = ${made.id}`;
        }),
      ),
    ).toBe(CHECK);
    expect(await columnOf(legacy.id)).toBe(true);
    expect(await sql`select 1 from challenges where game_id = ${legacy.id}`).toHaveLength(0);
    const { host, guests } = await table(2);
    const yatzy = (await post(host, `/games${N}`, { type: 'yatzy', mode: 'free', friendPlayerIds: guests.map((g) => g.id), requestId: randomUUID() })).body.game;
    expect(await refusal(() => sql`insert into games (game_type, schema_version, status, payload, created_by, move_grace)
                                   select game_type, schema_version, status, payload, created_by, false from games where id = ${yatzy.id}`)).toBe(CHECK);
  });

  it('the finished-game guard is as it was: deleting the game a finished rematch follows detaches it and changes nothing else', async () => {
    const { host, guest, game } = await finished(false);
    const made = await create(guest, { rematchOf: game.id });
    const rematch = (await accept(host, made.body.challenge.id)).body.game as { id: string; revision: number };
    expect((await resign(guest, rematch.id, rematch.revision)).status).toBe(200);
    const before = (await sql`select to_jsonb(g) - 'rematch_of' as row, rematch_of from games g where id = ${rematch.id}`)[0];
    expect(before.rematch_of).toBe(game.id);
    await deleteGame(host, game.id);
    const after = (await sql`select to_jsonb(g) - 'rematch_of' as row, rematch_of from games g where id = ${rematch.id}`)[0];
    expect([after.rematch_of, after.row]).toEqual([null, before.row]);
    expect(after.row.move_grace).toBe(false);
    // Still nothing else may change in a finished game: not the setting, not anything.
    expect(await refusal(() => sql`update games set move_grace = true where id = ${rematch.id}`)).toBe(CHECK);
    expect(await refusal(() => sql`update games set updated_at = now() where id = ${rematch.id}`)).toBe(CHECK);
  });
});

describe('a deleted profile', () => {
  it('leaves each game its setting: the pending challenge ends, the active game is finished by the deletion, the finished one is untouched', async () => {
    for (const leaver of ['host', 'guest'] as const) {
      const done = await finished(false);
      const { host, guest } = done;
      const going = leaver === 'host' ? host : guest;
      const staying = leaver === 'host' ? guest : host;
      const active = await create(host, { type: 'chess960', friendPlayerId: guest.id, moveGrace: false });
      const activeGame = (await accept(guest, active.body.challenge.id)).body.game as { id: string };
      const pending = await create(host, { friendPlayerId: guest.id, moveGrace: false });
      const finishedRow = await rowOf(done.game.id);

      await deleteProfile(going);

      expect(await rowOf(done.game.id), leaver).toBe(finishedRow);
      expect([await columnOf(done.game.id), await columnOf(activeGame.id)], leaver).toEqual([false, false]);
      const read = await gameOf(staying, activeGame.id);
      expect([read.status, read.moveGrace], leaver).toEqual(['finished', false]);
      expect((await gameOf(staying, done.game.id)).moveGrace).toBe(false);
      // The challenge that had not started never becomes a game.
      expect(await sql`select state, game_id from challenges where id = ${pending.body.challenge.id}`).not.toEqual([{ state: 'started', game_id: expect.anything() }]);
      expect(await sql`select count(*)::int as n from games g join game_participants p on p.game_id = g.id where p.player_id = ${staying.id}`).toEqual([{ n: 2 }]);
    }
  });
});
