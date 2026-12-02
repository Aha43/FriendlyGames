// Challenges under concurrency (#133), against the real local backend. Every transition of one
// challenge takes its row lock, so two requests are decided in order: the tests hold that lock
// from a second connection, queue two requests behind it in a chosen order, and release.
import { afterAll, describe, expect, it } from 'vitest';
import { C, challenge, db, get, post, table } from './challenge-kit';
import { newPlayer, randomUUID, resign, startGame, type ApiResponse } from './client';

const sql = db();
afterAll(() => sql.end());

/** Waits until `count` transactions queue behind `holder`: on its lock, or behind one that is. */
async function queued(holder: number, count: number) {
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
  throw new Error(`Expected ${count} request(s) queued behind the lock`);
}

/** Sends `first`, then `second`, each queued on the challenge's row before the other may proceed. */
async function inOrder(challengeId: string, first: () => Promise<ApiResponse>, second: () => Promise<ApiResponse>) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((resolve) => (locked = resolve));
  const holder = sql.begin(async (tx) => {
    const [{ pid }] = await tx`select pg_backend_pid() as pid from challenges where id = ${challengeId} for update`;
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
    return [await a, await b] as const;
  } finally {
    release();
    await holder.catch(() => undefined);
  }
}

const gamesOf = async (hostId: string) => (await sql`select count(*)::int as n from games where created_by = ${hostId}`)[0].n as number;

describe('the last acceptance against a decline', () => {
  it('accept first: the game starts and the decline is told so', async () => {
    const { host, guests: [harald, ingrid] } = await table(2);
    const { challenge: made } = await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    await post(harald, `/challenges/${made.id}/accept${C}`);
    const [accepted, declined] = await inOrder(made.id, () => post(ingrid, `/challenges/${made.id}/accept${C}`), () => post(harald, `/challenges/${made.id}/decline${C}`, { preset: 'no_time' }));
    expect(accepted).toMatchObject({ status: 200, body: { challenge: { state: 'started' }, game: { status: 'active' } } });
    expect(declined).toMatchObject({ status: 409, body: { error: { code: 'challenge_started', game: { id: accepted.body.game.id } } } });
    expect(await gamesOf(host.id)).toBe(1);
    expect((await get(host, `/notices${C}`)).body.notices).toEqual([]);
  });

  it('decline first: there is no game, and the acceptance is told so', async () => {
    const { host, guests: [harald, ingrid] } = await table(2);
    const { challenge: made } = await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    await post(harald, `/challenges/${made.id}/accept${C}`);
    const [declined, accepted] = await inOrder(made.id, () => post(harald, `/challenges/${made.id}/decline${C}`), () => post(ingrid, `/challenges/${made.id}/accept${C}`));
    expect(declined).toMatchObject({ status: 200, body: { challenge: { state: 'declined' } } });
    expect(accepted).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed', challenge: { state: 'declined' } } } });
    expect(await gamesOf(host.id)).toBe(0);
    expect((await get(host, `/notices${C}`)).body.notices).toHaveLength(1);
    // Ingrid had not accepted when it was declined: her refused acceptance left no trace.
    expect((await get(ingrid, `/notices${C}`)).body.notices).toEqual([]);
    expect(await sql`select accepted_at is not null as accepted from challenge_seats where challenge_id = ${made.id} order by position`).toEqual([{ accepted: true }, { accepted: true }, { accepted: false }]);
  });
});

describe('the last acceptance against the host cancelling', () => {
  it('cancel first: no game; accept first: the game, and the cancel is told so', async () => {
    for (const cancelFirst of [true, false]) {
      const { host, guests: [guest] } = await table(1);
      const { challenge: made } = await challenge(host, { friendPlayerId: guest.id });
      const accept = () => post(guest, `/challenges/${made.id}/accept${C}`);
      const cancel = () => post(host, `/challenges/${made.id}/cancel${C}`);
      const [first, second] = await inOrder(made.id, cancelFirst ? cancel : accept, cancelFirst ? accept : cancel);
      if (cancelFirst) {
        expect(first).toMatchObject({ status: 200, body: { challenge: { state: 'cancelled' } } });
        expect(second).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed' } } });
        expect(await gamesOf(host.id)).toBe(0);
      } else {
        expect(first).toMatchObject({ status: 200, body: { game: { status: 'active' } } });
        expect(second).toMatchObject({ status: 409, body: { error: { code: 'challenge_started', game: { id: first.body.game.id } } } });
        expect(await gamesOf(host.id)).toBe(1);
      }
      expect((await get(guest, `/notices${C}`)).body.notices).toEqual([]); // had not accepted before the cancel, or the game started
    }
  });
});

describe('several acceptances at once', () => {
  it('all four seats accepting together start exactly one game, and each is answered with it', async () => {
    for (let round = 0; round < 3; round++) {
      const { host, guests } = await table(3);
      const { challenge: made } = await challenge(host, { type: 'yatzy', mode: 'forced', friendPlayerIds: guests.map((g) => g.id) });
      const answers = await Promise.all([...guests, ...guests].map((g) => post(g, `/challenges/${made.id}/accept${C}`)));
      expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(await gamesOf(host.id)).toBe(1);
      const final = await Promise.all(guests.map((g) => post(g, `/challenges/${made.id}/accept${C}`)));
      expect(new Set(final.map((a) => a.body.game.id)).size).toBe(1);
      expect(await sql`select count(*)::int as n from game_participants where game_id = ${final[0].body.game.id}`).toEqual([{ n: 4 }]);
    }
  });

  it('two players answering one link: one takes the seat, the other is told it is used', async () => {
    for (let round = 0; round < 6; round++) {
      const [host, a, b] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
      const made = await challenge(host, { friendEmail: `kari.${randomUUID().slice(0, 8)}@example.test` });
      const token = made.link!.token;
      const second = round % 2 ? 'decline' : 'accept';
      const [first, other] = await inOrder(made.challenge.id, () => post(a, `/challenges/link/accept${C}`, { token }), () => post(b, `/challenges/link/${second}${C}`, { token }));
      expect(first).toMatchObject({ status: 200, body: { game: { status: 'active', players: { black: { id: a.id } } } } });
      expect(other).toMatchObject({ status: 409, body: { error: { code: 'invitation_used' } } });
      expect(await gamesOf(host.id)).toBe(1);
      expect(await sql`select player_id from challenge_seats where challenge_id = ${made.challenge.id} and position = 1`).toEqual([{ player_id: a.id }]);
    }
  });
});

describe('creating at once', () => {
  it('the same request sent several times is one challenge, and each sender gets it', async () => {
    const { host, guests: [guest] } = await table(1);
    const requestId = randomUUID();
    const answers = await Promise.all(Array.from({ length: 5 }, () => post(host, `/challenges${C}`, { requestId, friendPlayerId: guest.id })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(answers.map((a) => a.body.challenge.id)).size).toBe(1);
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 1 }]);
    expect(await sql`select count(*)::int as n from challenge_seats where challenge_id = ${answers[0].body.challenge.id}`).toEqual([{ n: 2 }]);
  });

  it('both players asking for the same rematch at once get one challenge; neither has accepted for the other', async () => {
    for (let round = 0; round < 6; round++) {
      const [white, black] = [await newPlayer('Arne'), await newPlayer('Harald')];
      const { game } = await startGame(white, black);
      await resign(white, game.id, game.revision);
      const [a, b] = await Promise.all([white, black].map((p) => post(p, `/challenges${C}`, { requestId: randomUUID(), rematchOf: game.id })));
      expect([a.status, b.status].sort()).toEqual([200, 201]);
      expect(a.body.challenge.id).toBe(b.body.challenge.id);
      expect(await sql`select count(*)::int as n from challenges where rematch_of = ${game.id}`).toEqual([{ n: 1 }]);
      expect(await sql`select count(*)::int as n from games where rematch_of = ${game.id}`).toEqual([{ n: 0 }]);
      // The one whose request came second is the guest and still has to answer.
      const guest = a.status === 200 ? a : b;
      expect(guest.body.challenge).toMatchObject({ state: 'pending', yourResponse: 'pending', awaiting: 1 });
    }
  });
});
