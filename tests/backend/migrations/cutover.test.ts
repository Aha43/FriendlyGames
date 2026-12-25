// The owner's cutover (#133), against the real local backend. This file changes the one global
// switch, so it runs in the serial suite, after the parallel tests, and always leaves the switch
// at "allowed". It uses the very statements `make cutover-challenges` runs (scripts/cutover-*.sql).
//
// After the cutover a legacy immediate start that would create a NEW game is refused with the
// message the v0.6.0 site shows as written; a retry of a start made before it is recovered; and
// the cutover is atomic with creation: the tests hold each side's lock and prove both orderings.
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { C, OLD, challenge, connect, get, post } from '../challenge-kit';
import { call, db, move, newPlayer, randomUUID, resign, startGame, type TestPlayer } from '../client';

const sql = db();
const other = db();
afterAll(async () => {
  await sql.end();
  await other.end();
});

const statement = (name: string) => readFileSync(new URL(`../../../scripts/cutover-${name}.sql`, import.meta.url), 'utf8');
const refuse = () => sql.unsafe(statement('refuse'));
const allow = () => sql.unsafe(statement('allow'));
const state = async () => (await sql.unsafe(statement('status')))[0].value as string;
afterEach(async () => {
  await allow();
});

const REFUSED = { status: 422, body: { error: { code: 'unsupported_game', message: 'Starting a game has changed. Reload the page to update.' } } };
const rows = async (p: TestPlayer) =>
  (await sql`select (select count(*) from games where created_by = ${p.id})::int as games,
                    (select count(*) from game_invitations i join games g on g.id = i.game_id where g.created_by = ${p.id})::int as invitations,
                    (select count(*) from game_participants where player_id = ${p.id})::int as seats`)[0];

async function friends() {
  const [arne, harald, ingrid] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
  await connect(arne, harald);
  await connect(arne, ingrid);
  return { arne, harald, ingrid };
}

describe('the cutover statements', () => {
  it('change only the switch, are repeatable, and can be undone', async () => {
    expect(await state()).toBe('allowed');
    expect((await get(undefined, '/contract')).body.contract.legacyStarts).toBe('allowed');
    const first = await refuse();
    expect(first).toEqual([{ key: 'legacy_starts', value: 'refused', updated_at: expect.any(Date) }]);
    expect(await refuse()).toEqual([]); // already refused: nothing to do, and the time is not moved
    expect((await sql`select updated_at from api_settings`)[0].updated_at).toEqual(first[0].updated_at);
    expect((await get(undefined, '/contract')).body).toEqual({ contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, wordDuel: true, statements: true, moveGrace: true, legacyStarts: 'refused' } });
    expect(await allow()).toEqual([{ key: 'legacy_starts', value: 'allowed', updated_at: expect.any(Date) }]);
    expect(await allow()).toEqual([]);
    expect(await state()).toBe('allowed');
    expect(await sql`select count(*)::int as n from api_settings`).toEqual([{ n: 1 }]);
  });
});

describe('after the cutover', () => {
  it('a new legacy start of any kind is refused with the reload message, and nothing is written', async () => {
    const { arne, harald, ingrid } = await friends();
    const { game } = await startGame(arne, harald);
    await resign(arne, game.id, game.revision);
    const before = await rows(arne);
    await refuse();

    const starts: Record<string, unknown>[] = [
      { friendEmail: 'someone@example.test' },
      { type: 'chess960', friendEmail: 'someone@example.test' },
      { friendPlayerId: harald.id },
      { type: 'chess960', friendPlayerId: harald.id },
      { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] },
      { type: 'yatzy', mode: 'forced', friendPlayerIds: [harald.id] },
    ];
    for (const body of starts) {
      for (const suffix of [OLD, C, '']) {
        if (suffix === '' && body.type) continue; // a client without `types` only knows chess
        expect(await post(arne, `/games${suffix}`, { requestId: randomUUID(), ...body })).toEqual(REFUSED);
        expect(await post(arne, `/games${suffix}`, body)).toEqual(REFUSED); // the oldest clients sent no request ID
      }
    }
    for (const suffix of [OLD, C]) expect(await post(harald, `/games/${game.id}/rematch${suffix}`)).toEqual(REFUSED);
    expect(await rows(arne)).toEqual(before);
    expect(await sql`select count(*)::int as n from games where rematch_of = ${game.id}`).toEqual([{ n: 0 }]);

    // Refused only for what would have been allowed: mistakes are still told as before.
    expect((await post(arne, `/games${OLD}`, { requestId: 'x', friendPlayerId: harald.id })).body.error.code).toBe('bad_request');
    expect((await post(arne, `/games${OLD}`, { requestId: randomUUID(), type: 'go', friendPlayerId: harald.id })).body.error.code).toBe('unsupported_game_type');
    expect((await post(arne, `/games/${randomUUID()}/rematch${OLD}`)).body.error.code).toBe('game_not_found');

    // The new way works, for the same people.
    const made = await challenge(arne, { friendPlayerId: harald.id });
    expect((await post(harald, `/challenges/${made.challenge.id}/accept${C}`)).body.game).toMatchObject({ status: 'active' });
    const rematch = await post(harald, `/challenges${C}`, { requestId: randomUUID(), rematchOf: game.id });
    expect(rematch.status).toBe(201);

    // Undone: the old starts work again.
    await allow();
    expect((await post(arne, `/games${OLD}`, { requestId: randomUUID(), friendPlayerId: harald.id })).status).toBe(201);
  });

  it('existing games are untouched: playing, joining an old link, renewing it, history and deletion', async () => {
    const { arne, harald } = await friends();
    const { game } = await startGame(arne, harald);
    const waiting = await post(arne, `/games${OLD}`, { requestId: randomUUID(), friendEmail: 'kari@example.test' });
    const finished = await startGame(harald, arne);
    await resign(arne, finished.game.id, finished.game.revision);
    await refuse();

    expect((await move(arne, game.id, game.revision, 'e2e4')).status).toBe(200);
    expect((await move(arne, waiting.body.game.id, 0, 'd2d4')).status).toBe(200); // White may still open an old waiting game
    const renewed = await post(arne, `/games/${waiting.body.game.id}/invitation${OLD}`);
    expect(renewed.status).toBe(200);
    expect((await get(arne, `/games/${waiting.body.game.id}/invitation${OLD}`)).body.invitation.invitedEmail).toBe('kari@example.test');
    const joined = await post(harald, `/invitations/redeem${OLD}`, { token: renewed.body.invitation.token });
    expect(joined.body.game).toMatchObject({ status: 'active', yourSeat: 'black', chess: { moves: ['d2d4'] } });
    expect((await get(arne, `/history${OLD}`)).body.history[0]).toMatchObject({ opponent: { id: harald.id }, losses: 1 });
    expect((await call('DELETE', `/games/${finished.game.id}${OLD}&warned=`, { credential: arne.credential })).status).toBe(200);
    expect((await get(arne, `/games${OLD}`)).body.games).toHaveLength(2);
  });

  it('a start made before it is recovered by its request ID, a different request under that ID is refused untouched, and a deleted one says so', async () => {
    const { arne, harald, ingrid } = await friends();
    const byEmail = { requestId: randomUUID(), friendEmail: `kari-${randomUUID().slice(0, 8)}@example.test` };
    const byPlayer = { requestId: randomUUID(), type: 'chess960', friendPlayerId: harald.id };
    const table = { requestId: randomUUID(), type: 'yatzy', mode: 'forced', friendPlayerIds: [ingrid.id, harald.id] };
    const gone = { requestId: randomUUID(), friendPlayerId: harald.id };
    const made = { email: await post(arne, `/games${OLD}`, byEmail), player: await post(arne, `/games${OLD}`, byPlayer), table: await post(arne, `/games${OLD}`, table), gone: await post(arne, `/games${OLD}`, gone) };
    for (const m of Object.values(made)) expect(m.status).toBe(201);
    const rematchSource = await startGame(arne, ingrid);
    await resign(arne, rematchSource.game.id, rematchSource.game.revision);
    const rematch = await post(ingrid, `/games/${rematchSource.game.id}/rematch${OLD}`);
    expect(rematch.status).toBe(201);
    await resign(arne, made.gone.body.game.id, 0);
    expect((await call('DELETE', `/games/${made.gone.body.game.id}${OLD}&warned=`, { credential: arne.credential })).status).toBe(200);
    const before = await rows(arne);

    await refuse();
    // The lost answers, asked for again after the cutover: the same games.
    const email = await post(arne, `/games${OLD}`, byEmail);
    expect(email).toMatchObject({ status: 200, body: { duplicate: true, game: { id: made.email.body.game.id, status: 'waiting' } } });
    const link = email.body.invitation.token as string;
    expect(link).not.toBe(made.email.body.invitation.token); // a fresh link, as before the cutover
    expect((await post(harald, `/invitations/redeem${OLD}`, { token: made.email.body.invitation.token })).status).toBe(404);
    expect(await post(arne, `/games${OLD}`, byPlayer)).toMatchObject({ status: 200, body: { duplicate: true, invitation: null, game: { id: made.player.body.game.id, type: 'chess960' } } });
    expect(await post(arne, `/games${C}`, table)).toMatchObject({ status: 200, body: { duplicate: true, game: { id: made.table.body.game.id, players: { p2: { id: ingrid.id }, p3: { id: harald.id } } } } });
    expect(await post(arne, `/games/${rematchSource.game.id}/rematch${OLD}`)).toMatchObject({ status: 200, body: { duplicate: true, game: { id: rematch.body.game.id } } });

    // The same ID for something else: refused as a reused ID, and the invitation is byte for byte as it was.
    const [invitation] = await sql`select md5(i::text) as hash from game_invitations i where game_id = ${made.email.body.game.id}`;
    for (const body of [
      { requestId: byEmail.requestId, friendEmail: 'someone.else@example.test' },
      { requestId: byEmail.requestId, friendPlayerId: harald.id },
      { requestId: byEmail.requestId, type: 'chess960', friendEmail: byEmail.friendEmail },
      { requestId: byPlayer.requestId, type: 'chess960', friendPlayerId: ingrid.id },
      { requestId: table.requestId, type: 'yatzy', mode: 'free', friendPlayerIds: [ingrid.id, harald.id] },
      { requestId: table.requestId, type: 'yatzy', mode: 'forced', friendPlayerIds: [harald.id, ingrid.id] },
    ]) {
      expect(await post(arne, `/games${OLD}`, body)).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
    }
    expect(await sql`select md5(i::text) as hash from game_invitations i where game_id = ${made.email.body.game.id}`).toEqual([invitation]);
    // The fresh link from the recovery still works: the reuse attempts did not replace it.
    expect((await post(harald, `/invitations/redeem${OLD}`, { token: link })).status).toBe(200);

    // Deleted before the retry: "deleted", before and after the cutover, never a new game.
    expect(await post(arne, `/games${OLD}`, gone)).toMatchObject({ status: 410, body: { error: { code: 'game_deleted' } } });
    expect(await post(arne, `/games${OLD}`, { ...gone, friendPlayerId: ingrid.id })).toMatchObject({ status: 410, body: { error: { code: 'game_deleted' } } });
    // Another player's request under the same ID is their own new start: refused.
    expect(await post(harald, `/games${OLD}`, { requestId: byPlayer.requestId, type: 'chess960', friendPlayerId: arne.id })).toEqual(REFUSED);
    expect(await rows(arne)).toEqual(before);
  });
});

describe('the cutover is atomic with creation', () => {
  /** Waits until the backend `pid` is blocked on a lock. */
  async function blocked(pid: number) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const [{ waiting }] = await other`select cardinality(pg_blocking_pids(${pid}::int)) > 0 as waiting`;
      if (waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Expected the statement to wait for a lock');
  }
  /** Waits until some API request is blocked behind the backend `holder`. */
  async function queuedBehind(holder: number, count = 1) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const [{ n }] = await other`select count(*)::int as n from pg_stat_activity a where ${holder}::int = any(pg_blocking_pids(a.pid))`;
      if (n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Expected a request to queue behind the lock');
  }

  it('creation first: a start under way commits its game, and the cutover waits for it', async () => {
    const { arne, harald } = await friends();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((resolve) => (locked = resolve));
    // Hold the guest's player row: the start has read "allowed" and taken its shared lock on the
    // switch when it stops here, at seating the guest.
    const holder = sql.begin(async (tx) => {
      const [{ pid }] = await tx`select pg_backend_pid() as pid from players where id = ${harald.id} for update`;
      locked(pid as number);
      await held;
    });
    const pid = await isLocked;
    try {
      const starting = post(arne, `/games${OLD}`, { requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id] });
      await queuedBehind(pid);
      let cutPid!: (pid: number) => void;
      const cutting = new Promise<number>((resolve) => (cutPid = resolve));
      const cutover = other.begin(async (tx) => {
        cutPid((await tx`select pg_backend_pid() as pid`)[0].pid as number);
        return await tx.unsafe(statement('refuse'));
      });
      await blocked(await cutting); // the cutover waits for the start that is under way
      expect(await state()).toBe('allowed');
      release();
      await holder;
      const started = await starting;
      expect(started).toMatchObject({ status: 201, body: { game: { status: 'active', type: 'yatzy' } } });
      expect(await cutover).toEqual([expect.objectContaining({ value: 'refused' })]);
      expect(await state()).toBe('refused');
      // The game it made is an ordinary game; the next start is refused.
      expect((await get(harald, `/games${OLD}`)).body.games).toHaveLength(1);
      expect(await post(arne, `/games${OLD}`, { requestId: randomUUID(), friendPlayerId: harald.id })).toEqual(REFUSED);
    } finally {
      release();
      await holder.catch(() => undefined);
    }
  });

  it('cutover first: a start that arrives while it commits waits, then is refused and writes nothing', async () => {
    for (const commit of [true, false]) {
      const { arne, harald } = await friends();
      // A finished game to ask a rematch of, made before the switch is held.
      const { game } = await startGame(arne, harald);
      await resign(arne, game.id, game.revision);
      const before = await rows(arne);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked!: (pid: number) => void;
      const isLocked = new Promise<number>((resolve) => (locked = resolve));
      const undone = new Error('cutover not committed');
      const holder = sql.begin(async (tx) => {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        await tx.unsafe(statement('refuse'));
        locked(pid as number);
        await held;
        if (!commit) throw undone;
      });
      const pid = await isLocked;
      try {
        const body = { requestId: randomUUID(), friendPlayerId: harald.id };
        const starting = post(arne, `/games${OLD}`, body);
        await queuedBehind(pid); // the start waits on the switch
        const rematching = post(harald, `/games/${game.id}/rematch${OLD}`);
        await queuedBehind(pid, 2); // and so does the rematch
        release();
        await (commit ? holder : holder.catch((e) => expect(e).toBe(undone)));
        if (commit) {
          expect(await starting).toEqual(REFUSED);
          expect(await rows(arne)).toEqual(before);
          expect(await rematching).toEqual(REFUSED);
          // Its retry is refused too: there is no game to recover.
          expect(await post(arne, `/games${OLD}`, body)).toEqual(REFUSED);
        } else {
          // The cutover was abandoned: the start that waited goes through.
          expect(await starting).toMatchObject({ status: 201, body: { game: { status: 'active' } } });
          expect((await rematching).status).toBe(201);
        }
      } finally {
        release();
        await holder.catch(() => undefined);
        await allow();
      }
    }
  });
});
