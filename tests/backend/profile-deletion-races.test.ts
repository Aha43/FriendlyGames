// Profile deletion against concurrent requests (#137), in both orders and without timing.
//
// One side runs the real request handler inside a transaction that the test holds open: it has
// done its work and holds its locks, but has not committed. The other request is then sent to
// the server and the test waits until the database reports it blocked by that transaction. Only
// then is the first side committed, and both answers and the stored rows are checked.
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../supabase/functions/game-api/api';
import { type ApiResponse, resign as resignChess } from './client';
import { C, challenge } from './challenge-kit';
import {
  act, anotherDevice, call, connect, deleteProfile, deletion, everywhere, gameOf, get, legacyGame, N, newPlayer, post, randomUUID, sql, yatzyTable,
  type TestPlayer,
} from './profile-kit'; // prettier-ignore

afterAll(() => sql.end());

type Send = (method: string, path: string, options?: { credential?: string; body?: unknown }) => Promise<ApiResponse>;

/** The API on a transaction: its own transactions become savepoints, so nothing commits. */
function apiOn(tx: TransactionSql): Send {
  const database = new Proxy(tx, {
    get: (target, prop) => (prop === 'begin' ? (fn: (t: TransactionSql) => unknown) => target.savepoint(fn) : Reflect.get(target, prop)),
  }) as unknown as Sql;
  return async (method, path, options = {}) => {
    const response = await handleRequest(
      new Request(`http://api.test/functions/v1/game-api${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(options.credential ? { 'x-device-credential': options.credential } : {}) },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      database,
      { allowedOrigins: null, commit: null },
    );
    return { status: response.status, body: await response.json() };
  };
}

/** How many sessions the database reports as blocked by `holder`. */
async function blockedBy(holder: number): Promise<number> {
  const [{ n }] = await sql`select count(*)::int as n from pg_stat_activity b where ${holder}::int = any(pg_blocking_pids(b.pid))`;
  return n;
}
async function waitsFor(holder: number, count = 1) {
  for (let i = 0; i < 400; i++) {
    if ((await blockedBy(holder)) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Expected ${count} request(s) to wait for the open transaction`);
}

/**
 * `first` runs to its end inside an open transaction; `second` is sent and must be waiting for
 * it before it commits. Returns both answers, in that order.
 */
async function firstThen(first: (api: Send) => Promise<ApiResponse>, second: () => Promise<ApiResponse>, options: { rollback?: boolean } = {}) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let report!: (value: { pid: number; answer: ApiResponse }) => void;
  let fail!: (error: unknown) => void;
  const ready = new Promise<{ pid: number; answer: ApiResponse }>((resolve, reject) => ((report = resolve), (fail = reject)));
  const undo = new Error('rolled back by the test');
  const open = sql
    .begin(async (tx) => {
      try {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        report({ pid: pid as number, answer: await first(apiOn(tx)) });
      } catch (error) {
        fail(error);
        throw error;
      }
      await gate;
      if (options.rollback) throw undo;
    })
    .catch((error) => {
      if (error !== undo) throw error;
    });
  try {
    const { pid, answer } = await ready;
    const pending = second();
    await waitsFor(pid);
    release();
    await open;
    return [answer, await pending] as const;
  } finally {
    release();
    await open.catch(() => undefined);
  }
}

const remove = (api: Send, player: TestPlayer, request: Record<string, unknown>) =>
  api('POST', `/profile/deletion${N}`, { credential: player.credential, body: request });
const send: Send = (method, path, options) => call(method as 'GET', path, options);
const isDeleted = async (player: TestPlayer) => (await sql`select deleted_at is not null as gone from players where id = ${player.id}`)[0].gone as boolean;
const UNAUTHENTICATED = { status: 401, body: { error: { code: 'unauthenticated' } } };

describe('email entry on another device', () => {
  it('entry first: that device is signed in, and signed out again with the others', async () => {
    const arne = await newPlayer('Arne');
    const request = await deletion(arne);
    const [entered, deleted] = await firstThen((api) => api('POST', '/players', { body: { email: arne.email } }), () => remove(send, arne, request));
    expect(entered.status).toBe(200);
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
    expect((await get({ ...arne, credential: entered.body.deviceCredential }, '/me')).status).toBe(401);
    expect(await sql`select 1 from player_credentials where player_id = ${arne.id}`).toHaveLength(0);
  });

  it('deletion first: the address is nobody’s, so it is a first visit and a new player', async () => {
    const arne = await newPlayer('Arne');
    const request = await deletion(arne);
    const [deleted, entered] = await firstThen((api) => remove(api, arne, request), () => send('POST', '/players', { body: { email: arne.email } }));
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
    expect(entered).toMatchObject({ status: 404, body: { error: { code: 'player_not_found' } } });
    expect(await sql`select 1 from player_credentials where player_id = ${arne.id}`).toHaveLength(0);

    // The same with a name given: created while the deletion is still open, it waits, and is new.
    const ingrid = await newPlayer('Ingrid');
    const game = await legacyGame(ingrid, await newPlayer('William'));
    const again = await deletion(ingrid);
    const name = `New-${randomUUID().slice(0, 12)}`;
    const [, created] = await firstThen((api) => remove(api, ingrid, again), () => send('POST', '/players', { body: { email: ingrid.email, displayName: name } }));
    expect(created.status).toBe(201);
    expect(created.body.player.id).not.toBe(ingrid.id);
    const fresh = { ...ingrid, id: created.body.player.id, credential: created.body.deviceCredential };
    expect((await get(fresh, `/games${N}`)).body.games).toEqual([]);
    expect((await get(fresh, `/games/${game.id}${N}`)).status).toBe(404);
  });
});

describe('an invitation to the address', () => {
  for (const kind of ['challenge link', 'legacy game'] as const) {
    const invite = (api: Send, host: TestPlayer, email: string, requestId = randomUUID()) =>
      kind === 'challenge link'
        ? api('POST', `/challenges${C}`, { credential: host.credential, body: { requestId, friendEmail: email } })
        : api('POST', `/games${N}`, { credential: host.credential, body: { requestId, friendEmail: email } });
    const stored = async (host: TestPlayer) =>
      kind === 'challenge link'
        ? (await sql`select l.invited_email, l.recipient_removed_at is not null as removed from challenge_links l join challenges c on c.id = l.challenge_id where c.created_by = ${host.id}`)[0]
        : (await sql`select i.invited_email, i.recipient_removed_at is not null as removed from game_invitations i join games g on g.id = i.game_id where g.created_by = ${host.id}`)[0];

    it(`${kind}, invitation first: the deletion waits for it and removes the address`, async () => {
      const arne = await newPlayer('Arne');
      const harald = await newPlayer('Harald');
      const request = await deletion(arne);
      const [invited, deleted] = await firstThen((api) => invite(api, harald, arne.email.toUpperCase()), () => remove(send, arne, request));
      expect(invited.status).toBe(201);
      expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
      expect(await stored(harald)).toEqual({ invited_email: kind === 'challenge link' ? null : '', removed: true });
      expect(await everywhere(arne.email)).toEqual([]);
    });

    it(`${kind}, deletion first: the invitation waits, and is one to an address that is nobody’s, kept as typed`, async () => {
      const arne = await newPlayer('Arne');
      const harald = await newPlayer('Harald');
      const request = await deletion(arne);
      const [deleted, invited] = await firstThen((api) => remove(api, arne, request), () => invite(send, harald, arne.email));
      expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
      expect(invited.status).toBe(201);
      expect(await stored(harald)).toEqual({ invited_email: arne.email, removed: false });
      expect(await everywhere(arne.email)).toEqual([kind === 'challenge link' ? 'challenge_links' : 'game_invitations']);
      // It is not connected to the deleted player in any way, and a retry of it is an ordinary retry.
      expect(await sql`select 1 from player_contacts where lower(email) = ${arne.email}`).toHaveLength(0);
      // One made well after the deletion is the same.
      const later = await invite(send, await newPlayer('Ingrid'), arne.email);
      expect(later.status).toBe(201);
      expect(JSON.stringify(later.body)).not.toContain('recipientRemoved');
    });
  }
});

describe('deleting a finished game, from the same player’s other device', () => {
  async function finished() {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const game = await legacyGame(arne, harald);
    await resignChess(harald, game.id, game.revision);
    return { arne, tablet: await anotherDevice(arne), harald, game };
  }
  const removeGame = (api: Send, player: TestPlayer, gameId: string) => api('DELETE', `/games/${gameId}${N}&warned=`, { credential: player.credential });

  it('game deletion first: the game is deleted by the usual rules, and the profile deletion goes on', async () => {
    const { arne, tablet, harald, game } = await finished();
    const request = await deletion(arne);
    const [gone, deleted] = await firstThen((api) => removeGame(api, tablet, game.id), () => remove(send, arne, request));
    expect(gone.status).toBe(200);
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } }); // finished games are not part of what was confirmed
    expect(await sql`select 1 from games where id = ${game.id}`).toHaveLength(0);
    expect((await get(harald, `/games/${game.id}${N}`)).status).toBe(404);
  });

  it('profile deletion first: the queued game deletion is refused, and the other player still has the game', async () => {
    const { arne, tablet, harald, game } = await finished();
    const [before] = await sql`select md5(g::text) as game, (select md5(string_agg(a::text, '|' order by a.revision)) from game_actions a where a.game_id = g.id) as actions from games g where g.id = ${game.id}`;
    const request = await deletion(arne);
    const [deleted, refused] = await firstThen((api) => remove(api, arne, request), () => removeGame(send, tablet, game.id));
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
    expect(refused).toMatchObject(UNAUTHENTICATED);
    const [after] = await sql`select md5(g::text) as game, (select md5(string_agg(a::text, '|' order by a.revision)) from game_actions a where a.game_id = g.id) as actions from games g where g.id = ${game.id}`;
    expect(after).toEqual(before);
    const kept = await gameOf(harald, game.id);
    expect(kept).toMatchObject({ status: 'finished', result: 'white' });
    expect(kept.players.white).toEqual({ id: arne.id, displayName: 'Deleted player', deleted: true });
    // The survivor may still delete it.
    expect((await call('DELETE', `/games/${game.id}${N}&warned=`, { credential: harald.credential })).status).toBe(200);
  });

  it('the preview of such a deletion waits and is refused in the same way', async () => {
    const { arne, tablet, game } = await finished();
    const request = await deletion(arne);
    const [, refused] = await firstThen((api) => remove(api, arne, request), () => send('GET', `/games/${game.id}/deletion${N}`, { credential: tablet.credential }));
    expect(refused).toMatchObject(UNAUTHENTICATED);
  });
});

describe('a request that was authenticated before the deletion and then waited', () => {
  /** Arne with a second device, and one of each thing he could act on. */
  async function situation() {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const [harald, ingrid] = [await newPlayer('Harald'), await newPlayer('Ingrid')];
    for (const friend of [harald, ingrid]) await connect(arne, friend);
    const chess = await legacyGame(arne, harald);
    const table = await yatzyTable(arne, [harald, ingrid]);
    const invited = await challenge(harald, { friendPlayerId: arne.id });
    const declined = await challenge(arne, { type: 'chess960', friendPlayerId: ingrid.id });
    await post(ingrid, `/challenges/${declined.challenge.id}/decline${C}`, { preset: 'no_time' });
    const [notice] = (await get(arne, `/notices${C}`)).body.notices;
    const friendLink = await post(await newPlayer('William'), '/friend-invitations', { requestId: randomUUID() });
    return { arne, tablet, harald, ingrid, chess, table, invited, notice, friendToken: friendLink.body.invitation.token as string };
  }
  type Situation = Awaited<ReturnType<typeof situation>>;
  const queued: [string, (s: Situation) => Promise<ApiResponse>][] = [
    ['a move', (s) => act(s.tablet, s.chess.id, s.chess.revision, { type: 'move', from: 'e2', to: 'e4' })],
    ['a resignation', (s) => act(s.tablet, s.chess.id, s.chess.revision, { type: 'resign' })],
    ['a Yatzy throw', (s) => act(s.tablet, s.table.id, 0, { type: 'throw', keep: [] })],
    ['a challenge acceptance', (s) => post(s.tablet, `/challenges/${s.invited.challenge.id}/accept${C}`)],
    ['a challenge decline', (s) => post(s.tablet, `/challenges/${s.invited.challenge.id}/decline${C}`, { text: 'no' })],
    ['a new challenge', (s) => post(s.tablet, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: s.harald.id })],
    ['a new legacy game', (s) => post(s.tablet, `/games${N}`, { requestId: randomUUID(), friendPlayerId: s.harald.id })],
    ['a new friend link', (s) => post(s.tablet, '/friend-invitations', { requestId: randomUUID() })],
    ['a friend-link acceptance', (s) => post(s.tablet, '/friend-invitations/accept', { token: s.friendToken })],
    ['a notice dismissal', (s) => post(s.tablet, `/notices/${s.notice.id}/acknowledge${C}`)],
  ];

  for (const [what, request] of queued) {
    it(`${what}: refused with 401, and nothing of it is written`, async () => {
      const s = await situation();
      const confirmed = await deletion(s.arne);
      const [deleted, refused] = await firstThen((api) => remove(api, s.arne, confirmed), () => request(s));
      expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
      expect(refused, what).toMatchObject(UNAUTHENTICATED);
      // Exactly what the deletion itself did, and no more.
      const chess = await gameOf(s.harald, s.chess.id);
      expect(chess).toMatchObject({ status: 'finished', result: 'black', termination: 'resignation', revision: s.chess.revision + 1 });
      expect(chess.chess.moves).toEqual([]);
      const table = await gameOf(s.harald, s.table.id);
      expect(table).toMatchObject({ status: 'active', revision: 1, yatzy: { resigned: ['p1'] } });
      expect(table.yatzy.turn.throws).toBe(0);
      expect((await sql`select state from challenges where id = ${s.invited.challenge.id}`)[0].state).toBe('declined');
      expect((await get(s.harald, `/notices${C}`)).body.notices).toMatchObject([{ kind: 'challenge_declined', reason: null }]);
      expect(await sql`select 1 from games where created_by = ${s.arne.id} and status <> 'finished' and id <> ${s.table.id}`).toHaveLength(0);
      expect(await sql`select 1 from challenges where created_by = ${s.arne.id} and state = 'pending'`).toHaveLength(0);
      expect(await sql`select 1 from friend_invitations where created_by = ${s.arne.id} or accepted_by = ${s.arne.id}`).toHaveLength(0);
      expect(await sql`select 1 from player_connections where player_low = ${s.arne.id} or player_high = ${s.arne.id}`).toHaveLength(0);
    });
  }

  it('a move saved first: the deletion waits for it and then resigns the game after that move', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const chess = await legacyGame(arne, harald);
    const request = await deletion(arne);
    const [moved, deleted] = await firstThen(
      (api) => api('POST', `/games/${chess.id}/actions${N}`, { credential: arne.credential, body: { requestId: randomUUID(), expectedRevision: chess.revision, action: { type: 'move', from: 'e2', to: 'e4' } } }),
      () => remove(send, arne, request),
    );
    expect(moved.status).toBe(200);
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } }); // a move is not a change of impact
    const after = await gameOf(harald, chess.id);
    expect(after).toMatchObject({ status: 'finished', result: 'black', termination: 'resignation', revision: chess.revision + 2 });
    expect(after.chess.moves).toEqual(['e2e4']);
  });

  it('a Yatzy throw and score saved first: kept, and the table is then left', async () => {
    for (const action of ['throw', 'score'] as const) {
      const arne = await newPlayer('Arne');
      const [harald, ingrid] = [await newPlayer('Harald'), await newPlayer('Ingrid')];
      for (const friend of [harald, ingrid]) await connect(arne, friend);
      const table = await yatzyTable(arne, [harald, ingrid]);
      let revision = 0;
      if (action === 'score') revision = (await act(arne, table.id, 0, { type: 'throw', keep: [] })).body.game.revision;
      const request = await deletion(arne);
      const body = { requestId: randomUUID(), expectedRevision: revision, action: action === 'throw' ? { type: 'throw', keep: [] } : { type: 'score', row: 'chance' } };
      const [played, deleted] = await firstThen((api) => api('POST', `/games/${table.id}/actions${N}`, { credential: arne.credential, body }), () => remove(send, arne, request));
      expect(played.status).toBe(200);
      expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
      const after = await gameOf(harald, table.id);
      expect(after).toMatchObject({ status: 'active', revision: revision + 2, turn: 'p2', yatzy: { resigned: ['p1'] } });
      if (action === 'score') expect(after.yatzy.players[0].scores.chance).toBeGreaterThan(0);
    }
  });
});

describe('a pending challenge that changes while the profile is deleted', () => {
  async function hosted() {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const made = await challenge(arne, { friendPlayerId: harald.id });
    return { arne, harald, made };
  }
  const state = async (id: string) => (await sql`select state from challenges where id = ${id}`)[0].state as string;

  it('the last acceptance first: there is a game now, so the confirmation no longer fits and nothing is deleted', async () => {
    const { arne, harald, made } = await hosted();
    const request = await deletion(arne);
    const [accepted, refused] = await firstThen((api) => api('POST', `/challenges/${made.challenge.id}/accept${C}`, { credential: harald.credential }), () => remove(send, arne, request));
    expect(accepted).toMatchObject({ status: 200, body: { game: { status: 'active' } } });
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'impact_changed' } } });
    expect(refused.body.error.deletion.impact).toMatchObject({ resigns: [{ gameId: accepted.body.game.id, opponent: { displayName: harald.name } }], cancelsChallenges: [] });
    expect(await isDeleted(arne)).toBe(false);
    expect((await gameOf(arne, accepted.body.game.id)).status).toBe('active');
    // Confirming what is now true goes through.
    const again = { ...request, requestId: randomUUID(), impactToken: refused.body.error.deletion.impactToken };
    expect(await remove(send, arne, again)).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await gameOf(harald, accepted.body.game.id)).toMatchObject({ status: 'finished', termination: 'resignation', result: 'black' });
  });

  it('the deletion first: the acceptance finds the challenge closed, and no game starts', async () => {
    const { arne, harald, made } = await hosted();
    const request = await deletion(arne);
    const [deleted, accepted] = await firstThen((api) => remove(api, arne, request), () => post(harald, `/challenges/${made.challenge.id}/accept${C}`));
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
    expect(accepted).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed' } } });
    expect(await state(made.challenge.id)).toBe('cancelled');
    expect(await sql`select 1 from game_participants where player_id = ${arne.id}`).toHaveLength(0);
  });

  it('a decline by the guest, and a cancel by another host, in both orders', async () => {
    // Guest declines Arne's challenge first: no longer pending, so the impact differs.
    const one = await hosted();
    const first = await deletion(one.arne);
    const [declined, refused] = await firstThen(
      (api) => api('POST', `/challenges/${one.made.challenge.id}/decline${C}`, { credential: one.harald.credential, body: {} }),
      () => remove(send, one.arne, first),
    );
    expect(declined.status).toBe(200);
    expect(refused.body.error.code).toBe('impact_changed');
    expect(await isDeleted(one.arne)).toBe(false);

    // Deletion first: the guest's decline finds it closed.
    const two = await hosted();
    const second = await deletion(two.arne);
    const [, late] = await firstThen((api) => remove(api, two.arne, second), () => post(two.harald, `/challenges/${two.made.challenge.id}/decline${C}`, {}));
    expect(late.body.error.code).toBe('challenge_closed');
    expect(await state(two.made.challenge.id)).toBe('cancelled');

    // Arne as guest, the host cancels: first, then second.
    for (const order of ['cancel first', 'deletion first'] as const) {
      const arne = await newPlayer('Arne');
      const harald = await newPlayer('Harald');
      await connect(arne, harald);
      const made = await challenge(harald, { friendPlayerId: arne.id });
      const request = await deletion(arne);
      if (order === 'cancel first') {
        const [, answer] = await firstThen((api) => api('POST', `/challenges/${made.challenge.id}/cancel${C}`, { credential: harald.credential }), () => remove(send, arne, request));
        expect(answer.body.error.code).toBe('impact_changed');
        expect(await state(made.challenge.id)).toBe('cancelled');
      } else {
        const [, answer] = await firstThen((api) => remove(api, arne, request), () => post(harald, `/challenges/${made.challenge.id}/cancel${C}`));
        expect(answer.body.error.code).toBe('challenge_closed');
        expect(await state(made.challenge.id)).toBe('declined');
      }
    }
  });

  it('a new challenge that names the player, in both orders', async () => {
    for (const order of ['challenge first', 'deletion first'] as const) {
      const arne = await newPlayer('Arne');
      const harald = await newPlayer('Harald');
      await connect(arne, harald);
      const request = await deletion(arne);
      const body = { requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id] };
      if (order === 'challenge first') {
        const [made, answer] = await firstThen((api) => api('POST', `/challenges${C}`, { credential: harald.credential, body }), () => remove(send, arne, request));
        expect(made.status).toBe(201);
        expect(answer.body.error).toMatchObject({ code: 'impact_changed', deletion: { impact: { cancelsChallenges: [{ challengeId: made.body.challenge.id, role: 'guest' }] } } });
        expect(await isDeleted(arne)).toBe(false);
      } else {
        const [, made] = await firstThen((api) => remove(api, arne, request), () => post(harald, `/challenges${C}`, body));
        expect(made).toMatchObject({ status: 404, body: { error: { code: 'opponent_not_found' } } });
        expect(await sql`select 1 from challenges where created_by = ${harald.id}`).toHaveLength(0);
      }
    }
  });

  it('a challenge link claimed by the player’s other device, in both orders', async () => {
    for (const order of ['claim first', 'deletion first'] as const) {
      const arne = await newPlayer('Arne');
      const tablet = await anotherDevice(arne);
      const harald = await newPlayer('Harald');
      const link = await challenge(harald, { friendEmail: 'whoever@example.test' });
      const request = await deletion(arne);
      const decline = (api: Send) => api('POST', `/challenges/link/decline${C}`, { credential: tablet.credential, body: { token: link.link!.token } });
      if (order === 'claim first') {
        // He declines it through the link: closed before the deletion looks, so nothing changed for it.
        const [answered, deleted] = await firstThen(decline, () => remove(send, arne, request));
        expect(answered.status).toBe(200);
        expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
      } else {
        const [, answered] = await firstThen((api) => remove(api, arne, request), () => decline(send));
        expect(answered).toMatchObject(UNAUTHENTICATED);
        expect(await state(link.challenge.id)).toBe('pending');
        expect((await sql`select claimed_by from challenge_links where challenge_id = ${link.challenge.id}`)[0].claimed_by).toBeNull();
      }
    }
  });

  it('a challenge the player’s other device creates first: the confirmation no longer fits', async () => {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const request = await deletion(arne);
    const [made, refused] = await firstThen(
      (api) => api('POST', `/challenges${C}`, { credential: tablet.credential, body: { requestId: randomUUID(), friendPlayerId: harald.id } }),
      () => remove(send, arne, request),
    );
    expect(made.status).toBe(201);
    expect(refused.body.error.code).toBe('impact_changed');
    expect(await isDeleted(arne)).toBe(false);
  });
});

describe('two deletion requests', () => {
  it('from two devices: one deletes; the other, a different request, is simply no longer signed in', async () => {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const [a, b] = [await deletion(arne), await deletion(tablet)];
    const [first, second] = await firstThen((api) => remove(api, arne, a), () => remove(send, tablet, b));
    expect(first).toMatchObject({ status: 200, body: { deleted: true } });
    expect(second).toMatchObject(UNAUTHENTICATED);
    expect(await isDeleted(arne)).toBe(true);
    // Only the request that did it has a proof.
    expect((await remove(send, arne, a)).body).toEqual({ deleted: true, duplicate: true });
    expect((await remove(send, tablet, b)).status).toBe(401);
  });

  it('the same request sent twice: the one that waited is told it is done, and nothing happens twice', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const chess = await legacyGame(arne, harald);
    const request = await deletion(arne);
    const [first, second] = await firstThen((api) => remove(api, arne, request), () => remove(send, arne, request));
    expect(first).toMatchObject({ status: 200, body: { deleted: true } });
    expect(second).toMatchObject({ status: 200, body: { deleted: true, duplicate: true } });
    expect(await sql`select kind from game_actions where game_id = ${chess.id}`).toEqual([{ kind: 'resign' }]);
    expect((await gameOf(harald, chess.id)).revision).toBe(chess.revision + 1);
  });

  it('a deletion that is rolled back leaves everything as it was, and the queued one then goes through', async () => {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const [a, b] = [await deletion(arne), await deletion(tablet)];
    const [first, second] = await firstThen((api) => remove(api, arne, a), () => remove(send, tablet, b), { rollback: true });
    expect(first.status).toBe(200); // inside the transaction that was then rolled back
    expect(second).toMatchObject({ status: 200, body: { deleted: true } });
    expect((await remove(send, arne, a)).status).toBe(401); // that request never deleted anything
  });
});

describe('a new challenge link against an answer through the old one', () => {
  it('in both orders: the link is replaced or the seat is taken, never both', async () => {
    const harald = await newPlayer('Harald');
    const william = await newPlayer('William');
    const one = await challenge(harald, { friendEmail: 'one@example.test' });
    const [accepted, renewed] = await firstThen(
      (api) => api('POST', `/challenges/link/accept${C}`, { credential: william.credential, body: { token: one.link!.token } }),
      () => post(harald, `/challenges/${one.challenge.id}/link${C}`),
    );
    expect(accepted).toMatchObject({ status: 200, body: { game: { status: 'active' } } });
    expect(renewed).toMatchObject({ status: 409, body: { error: { code: 'challenge_started' } } });

    const two = await challenge(harald, { friendEmail: 'two@example.test' });
    const [link, late] = await firstThen(
      (api) => api('POST', `/challenges/${two.challenge.id}/link${C}`, { credential: harald.credential }),
      () => post(william, `/challenges/link/accept${C}`, { token: two.link!.token }),
    );
    expect(link.status).toBe(200);
    expect(late.status).toBe(404); // the old link is no link once the new one is committed
    expect((await sql`select state from challenges where id = ${two.challenge.id}`)[0].state).toBe('pending');
    expect((await post(william, `/challenges/link/accept${C}`, { token: link.body.link.token })).body.game).toMatchObject({ status: 'active' });
  });
});

describe('locks that used to be able to cross', () => {
  /** Holds a player's row as creation's cap lock does, until `second` is queued behind it too. */
  async function bothQueuedOnCap(playerId: string, first: () => Promise<ApiResponse>, second: () => Promise<ApiResponse>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((resolve) => (locked = resolve));
    const holder = sql.begin(async (tx) => {
      const [{ pid }] = await tx`select pg_backend_pid() as pid from players where id = ${playerId} for no key update`;
      locked(pid as number);
      await gate;
    });
    const pid = await isLocked;
    try {
      const a = first();
      await waitsFor(pid, 1);
      const b = second();
      await waitsFor(pid, 2);
      release();
      await holder;
      return [await a, await b];
    } finally {
      release();
      await holder.catch(() => undefined);
    }
  }

  it('two creations by one player, both past the caller guard and both waiting for the cap lock: no deadlock, both answered', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    // The server repeats a request the database ended as a deadlock victim, so the answers alone
    // would not show one. The database's own count does. (With FOR SHARE as the caller guard, each
    // of two such requests holds a lock that the other's FOR NO KEY UPDATE needs.)
    const deadlocks = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500)); // statistics are reported shortly after a transaction ends
      await sql`select pg_stat_clear_snapshot()`;
      return (await sql`select deadlocks::int as n from pg_stat_database where datname = current_database()`)[0].n as number;
    };
    const before = await deadlocks();
    const challenges = await bothQueuedOnCap(
      arne.id,
      () => post(arne, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: harald.id }),
      () => post(arne, `/challenges${C}`, { requestId: randomUUID(), type: 'chess960', friendPlayerId: harald.id }),
    );
    expect(challenges.map((r) => r.status)).toEqual([201, 201]);
    const links = await bothQueuedOnCap(
      arne.id,
      () => post(arne, '/friend-invitations', { requestId: randomUUID() }),
      () => post(arne, '/friend-invitations', { requestId: randomUUID() }),
    );
    expect(links.map((r) => r.status)).toEqual([201, 201]);
    // And the same request twice is still one.
    const requestId = randomUUID();
    const same = await bothQueuedOnCap(arne.id, () => post(arne, '/friend-invitations', { requestId }), () => post(arne, '/friend-invitations', { requestId }));
    expect(same.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await deadlocks()).toBe(before);
    // The one that connected him to Harald, the two above, and one for the repeated request.
    expect(await sql`select 1 from friend_invitations where created_by = ${arne.id}`).toHaveLength(4);
  });

  it('a real deadlock with another player’s transaction: one side is ended and repeated, and the result is one of the two legal ones', async () => {
    // Another player's transaction holds the challenge and then reads the deleting player's row
    // (as seating them does); the deletion holds that row and waits for the challenge.
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const made = await challenge(arne, { friendPlayerId: harald.id });
    const request = await deletion(arne);
    let outcome: 'other transaction ended' | 'other transaction went on' = 'other transaction went on';
    let deleting!: Promise<ApiResponse>;
    await sql
      .begin(async (tx) => {
        const [{ pid }] = await tx`select pg_backend_pid() as pid from challenges where id = ${made.challenge.id} for update`;
        deleting = remove(send, arne, request);
        await waitsFor(pid as number);
        // Now the cycle: this waits for the row the deletion holds.
        await tx`select public.refuse_deleted_player(${arne.id})`;
      })
      .catch((error: { code?: string }) => {
        if (error.code !== '40P01' && error.code !== 'P0D01') throw error;
        outcome = 'other transaction ended';
      });
    const deleted = await deleting;
    // Whichever the database ended, the deletion is complete and whole: never half of it.
    expect(deleted, outcome).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await isDeleted(arne)).toBe(true);
    expect((await sql`select state from challenges where id = ${made.challenge.id}`)[0].state).toBe('cancelled');
    expect(await sql`select 1 from player_credentials where player_id = ${arne.id}`).toHaveLength(0);
    expect((await get(harald, `/challenges${C}`)).body).toMatchObject({ incoming: [], outgoing: [] });
  });
});

describe('unrelated players', () => {
  it('are untouched by someone else’s deletion, whatever was going on', async () => {
    const arne = await newPlayer('Arne');
    const [harald, ingrid] = [await newPlayer('Harald'), await newPlayer('Ingrid')];
    await connect(harald, ingrid);
    const theirs = await legacyGame(harald, ingrid);
    const [before] = await sql`select md5(string_agg(g::text, '|' order by g.id)) as games from games g where g.id = ${theirs.id}`;
    await deleteProfile(arne);
    const [after] = await sql`select md5(string_agg(g::text, '|' order by g.id)) as games from games g where g.id = ${theirs.id}`;
    expect(after).toEqual(before);
    expect((await get(harald, '/opponents?friends=1')).body.opponents).toHaveLength(1);
  });
});
