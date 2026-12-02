// Cancelling a waiting game nobody joined (#133), against the real local backend. Only its
// creator may, it records no result, and joining and cancelling have one outcome between them.
import { afterAll, describe, expect, it } from 'vitest';
import { C, OLD, db, get, post } from './challenge-kit';
import { call, move, newPlayer, randomUUID, type TestPlayer } from './client';

const sql = db();
afterAll(() => sql.end());

async function waiting(type = 'chess') {
  const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
  const requestId = randomUUID();
  const body = { requestId, type, friendEmail: harald.email };
  const created = await post(arne, `/games${C}`, body);
  expect(created.status).toBe(201);
  return { arne, harald, body, gameId: created.body.game.id as string, token: created.body.invitation.token as string };
}
const join = (player: TestPlayer, token: string) => post(player, `/invitations/redeem${C}`, { token });

describe('cancelling a waiting game', () => {
  it('removes it, its link and a saved opening; a late creation retry cannot bring it back', async () => {
    const { arne, harald, body, gameId, token } = await waiting();
    expect((await move(arne, gameId, 0, 'e2e4')).status).toBe(200); // White may open while waiting (legacy behaviour)
    // Level 2 is told it may cancel; an older client's view is exactly as before.
    expect((await get(arne, `/games/${gameId}${C}`)).body.game.canCancel).toBe(true);
    expect((await get(arne, `/games${C}`)).body.games[0].canCancel).toBe(true);
    expect('canCancel' in (await get(arne, `/games/${gameId}${OLD}`)).body.game).toBe(false);
    expect('canCancel' in (await get(arne, `/games${OLD}`)).body.games[0]).toBe(false);

    const cancelled = await post(arne, `/games/${gameId}/cancel${C}`);
    expect(cancelled).toEqual({ status: 200, body: { cancelled: true, gameId } });
    expect(await sql`select count(*)::int as n from games where id = ${gameId}`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from game_invitations where game_id = ${gameId}`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from game_actions where game_id = ${gameId}`).toEqual([{ n: 0 }]);
    expect((await get(arne, `/games${C}`)).body.games).toEqual([]);
    // No result, no history, nobody new to play with.
    expect((await get(arne, `/history${C}`)).body).toEqual({ history: [], tables: [] });
    expect((await get(arne, '/opponents?friends=1')).body.opponents).toEqual([]);

    // The link is dead, and the request that made the game is answered "deleted", again and again.
    expect(await join(harald, token)).toMatchObject({ status: 404, body: { error: { code: 'invitation_not_found' } } });
    for (let i = 0; i < 2; i++) expect(await post(arne, `/games${C}`, body)).toMatchObject({ status: 410, body: { error: { code: 'game_deleted' } } });
    expect(await post(arne, `/games/${gameId}/cancel${C}`)).toMatchObject({ status: 404, body: { error: { code: 'game_not_found' } } });
    expect(await sql`select count(*)::int as n from games where created_by = ${arne.id}`).toEqual([{ n: 0 }]);
  });

  it('is refused once someone has joined, and is only ever the creator’s', async () => {
    const { arne, harald, gameId, token } = await waiting('chess960');
    const outsider = await newPlayer('Outsider');
    expect(await post(outsider, `/games/${gameId}/cancel${C}`)).toMatchObject({ status: 404, body: { error: { code: 'game_not_found' } } });
    expect((await post(undefined, `/games/${gameId}/cancel${C}`)).status).toBe(401);
    expect((await join(harald, token)).status).toBe(200);
    expect((await get(arne, `/games/${gameId}${C}`)).body.game.canCancel).toBe(false);
    expect((await get(harald, `/games/${gameId}${C}`)).body.game.canCancel).toBe(false);
    const late = await post(arne, `/games/${gameId}/cancel${C}`);
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'already_joined', game: { id: gameId, status: 'active', canCancel: false } } } });
    expect(await post(harald, `/games/${gameId}/cancel${C}`)).toMatchObject({ status: 403, body: { error: { code: 'not_creator' } } });
    expect((await get(harald, `/games/${gameId}${C}`)).body.game).toMatchObject({ status: 'active', players: { white: { id: arne.id }, black: { id: harald.id } } });

    // Not for a table, which never waits; and not for a game of a type the client does not read.
    const yatzy = await post(arne, `/games${C}`, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id] });
    expect(await post(arne, `/games/${yatzy.body.game.id}/cancel${C}`)).toMatchObject({ status: 422, body: { error: { code: 'unsupported_action' } } });
    expect((await get(arne, `/games/${yatzy.body.game.id}${C}`)).body.game.canCancel).toBe(false);
    const other = await waiting('chess960');
    expect(await post(other.arne, `/games/${other.gameId}/cancel?types=chess&contract=2`)).toMatchObject({ status: 422, body: { error: { code: 'unsupported_game' } } });
    expect(await sql`select count(*)::int as n from games where id = ${other.gameId}`).toEqual([{ n: 1 }]);
  });

  /** Sends `first`, then `second`, each queued on the game's invitation row before the other may proceed. */
  async function inOrder<A, B>(gameId: string, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
    const queued = async (holder: number, count: number) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        const [{ n }] = await sql`
          select count(*)::int as n from pg_stat_activity a
           where pg_blocking_pids(a.pid) && array(
                   select ${holder}::int
                   union
                   select b.pid from pg_stat_activity b where ${holder}::int = any(pg_blocking_pids(b.pid)))`;
        if (n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`Expected ${count} request(s) queued for the invitation`);
    };
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((resolve) => (locked = resolve));
    const holder = sql.begin(async (tx) => {
      const [{ pid }] = await tx`select pg_backend_pid() as pid from game_invitations where game_id = ${gameId} for update`;
      locked(pid as number);
      await held;
    });
    const pid = await isLocked;
    try {
      const a = first();
      await queued(pid, 1);
      const b = second();
      await queued(pid, 2);
      release();
      await holder;
      return [await a, await b];
    } finally {
      release();
      await holder.catch(() => undefined);
    }
  }

  it('join first: the game is on and the cancellation is refused with it', async () => {
    for (let round = 0; round < 3; round++) {
      const { arne, harald, gameId, token } = await waiting();
      const [joined, cancelled] = await inOrder(gameId, () => join(harald, token), () => post(arne, `/games/${gameId}/cancel${C}`));
      expect(joined).toMatchObject({ status: 200, body: { game: { status: 'active', yourSeat: 'black' } } });
      expect(cancelled).toMatchObject({ status: 409, body: { error: { code: 'already_joined', game: { id: gameId, status: 'active', players: { black: { id: harald.id } } } } } });
      expect(await sql`select status, (select count(*)::int from game_participants p where p.game_id = g.id) as seats from games g where id = ${gameId}`).toEqual([{ status: 'active', seats: 2 }]);
    }
  });

  it('cancel first: the game is gone and the join finds no invitation', async () => {
    for (let round = 0; round < 3; round++) {
      const { arne, harald, gameId, token } = await waiting();
      const [cancelled, joined] = await inOrder(gameId, () => post(arne, `/games/${gameId}/cancel${C}`), () => join(harald, token));
      expect(cancelled).toEqual({ status: 200, body: { cancelled: true, gameId } });
      expect(joined).toMatchObject({ status: 404, body: { error: { code: 'invitation_not_found' } } });
      expect(await sql`select count(*)::int as n from games where id = ${gameId}`).toEqual([{ n: 0 }]);
      expect((await call('GET', `/games${C}`, { credential: harald.credential })).body.games).toEqual([]);
      expect(await sql`select count(*)::int as n from game_participants where player_id = ${harald.id}`).toEqual([{ n: 0 }]);
    }
  });
});
