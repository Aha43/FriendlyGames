// Challenges under concurrency (#133), against the real local backend. Every transition of one
// challenge takes its row lock, so two requests are decided in order: the tests hold that lock
// from a second connection, queue two requests behind it in a chosen order, and release.
import { afterAll, describe, expect, it } from 'vitest';
import { C, challenge, db, get, post, table } from './challenge-kit';
import { call, newPlayer, randomUUID, resign, startGame, type ApiResponse } from './client';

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

/** Sends `first`, then `second`, each queued on the challenge's row (or the player's) before the other may proceed. */
async function inOrder(lockedId: string, first: () => Promise<ApiResponse>, second: () => Promise<ApiResponse>, table: 'challenges' | 'players' = 'challenges') {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((resolve) => (locked = resolve));
  const holder = sql.begin(async (tx) => {
    // A player's row is held as creation holds it (FOR NO KEY UPDATE), so that the caller guard's
    // FOR KEY SHARE (#137) passes and the requests queue where they did before: on the cap lock.
    const [{ pid }] =
      table === 'players'
        ? await tx`select pg_backend_pid() as pid from players where id = ${lockedId} for no key update`
        : await tx`select pg_backend_pid() as pid from ${tx(table)} where id = ${lockedId} for update`;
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

describe('a link the host replaces while its holder answers (review of #144)', () => {
  it('replacement first: the old link starts nothing and declines nothing; only the new one works', async () => {
    for (const answer of ['accept', 'decline'] as const) {
      const [host, friend] = [await newPlayer('Arne'), await newPlayer('Harald')];
      const email = `kari.${randomUUID().slice(0, 8)}@example.test`;
      const made = await challenge(host, { friendEmail: email });
      const old = made.link!.token;
      const [replaced, answered] = await inOrder(
        made.challenge.id,
        () => post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: email }),
        () => post(friend, `/challenges/link/${answer}${C}`, { token: old }),
      );
      expect(replaced).toMatchObject({ status: 200, body: { duplicate: true, challenge: { state: 'pending' } } });
      expect(answered).toEqual({ status: 404, body: { error: { code: 'challenge_not_found', message: 'Challenge not found.' } } });
      // Nothing happened through the old link: no game, no seat taken, no notice.
      expect(await gamesOf(host.id)).toBe(0);
      expect(await sql`select player_id, accepted_at from challenge_seats where challenge_id = ${made.challenge.id} and position = 1`).toEqual([{ player_id: null, accepted_at: null }]);
      expect(await sql`select claimed_by from challenge_links where challenge_id = ${made.challenge.id}`).toEqual([{ claimed_by: null }]);
      expect((await get(host, `/challenges/${made.challenge.id}${C}`)).body.challenge).toMatchObject({ state: 'pending', awaiting: 1 });
      expect((await get(host, `/notices${C}`)).body.notices).toEqual([]);
      expect((await post(friend, `/challenges/link/preview${C}`, { token: old })).status).toBe(404);
      // The link the host now holds is the one that works.
      const fresh = replaced.body.link.token as string;
      expect(fresh).not.toBe(old);
      expect((await post(friend, `/challenges/link/accept${C}`, { token: fresh })).body).toMatchObject({ challenge: { state: 'started' }, game: { status: 'active' } });
      expect(await gamesOf(host.id)).toBe(1);
    }
  });

  it('answer first: the game starts through the link as it was, and the retry finds it started with no link to give', async () => {
    const [host, friend] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const email = `kari.${randomUUID().slice(0, 8)}@example.test`;
    const made = await challenge(host, { friendEmail: email });
    const [answered, retried] = await inOrder(
      made.challenge.id,
      () => post(friend, `/challenges/link/accept${C}`, { token: made.link!.token }),
      () => post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: email }),
    );
    expect(answered).toMatchObject({ status: 200, body: { game: { status: 'active' } } });
    expect(retried).toMatchObject({ status: 200, body: { duplicate: true, link: null, challenge: { state: 'started', gameId: answered.body.game.id } } });
    expect(await gamesOf(host.id)).toBe(1);
  });
});

describe('identical requests at the limit (review of #144)', () => {
  it('with 19 waiting, the same request sent twice is one challenge and both get it', async () => {
    const { host, guests: [guest] } = await table(1);
    for (let i = 0; i < 19; i++) await challenge(host, { friendPlayerId: guest.id });
    // Deterministic: both are queued on the host's row before either may go on. Each already
    // holds the caller guard's FOR KEY SHARE (#137) and waits for the cap's FOR NO KEY UPDATE:
    // with FOR SHARE as the guard, two such requests would deadlock here. Which of them is let
    // through first is the database's choice; the other must find the challenge it made.
    const requestId = randomUUID();
    const body = { requestId, type: 'chess960', friendPlayerId: guest.id };
    const both = await inOrder(host.id, () => post(host, `/challenges${C}`, body), () => post(host, `/challenges${C}`, body), 'players');
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const first = both.find((r) => r.status === 201)!;
    const second = both.find((r) => r.status === 200)!;
    expect(second.body).toEqual({ ...first.body, duplicate: true });
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id} and state = 'pending'`).toEqual([{ n: 20 }]);
    // The limit itself still holds, for a request that really is another one.
    expect(await post(host, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: guest.id })).toMatchObject({ status: 409, body: { error: { code: 'challenge_limit' } } });
    expect(await post(host, `/challenges${C}`, body)).toMatchObject({ status: 200, body: { duplicate: true } }); // and a retry at the limit is still a retry

    // Undirected, a few times over: never a limit answer for the request that fits.
    for (let round = 0; round < 4; round++) {
      const { host: other, guests: [friend] } = await table(1);
      for (let i = 0; i < 19; i++) await challenge(other, { friendPlayerId: friend.id });
      const same = { requestId: randomUUID(), friendPlayerId: friend.id };
      const answers = await Promise.all([post(other, `/challenges${C}`, same), post(other, `/challenges${C}`, same), post(other, `/challenges${C}`, same)]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 201]);
      expect(new Set(answers.map((a) => a.body.challenge.id)).size).toBe(1);
    }
  });
});

describe('a rematch request that joined the other player’s challenge (review of #144)', () => {
  async function finished() {
    const [white, black] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const { game } = await startGame(white, black);
    await resign(white, game.id, game.revision);
    return { white, black, sourceId: game.id as string };
  }

  it('is remembered by its own request ID: after a cancel its retry says closed and makes nothing', async () => {
    for (const how of ['sequential', 'concurrent'] as const) {
      const { white, black, sourceId } = await finished();
      const ask = (player: typeof white, requestId: string) => post(player, `/challenges${C}`, { requestId, rematchOf: sourceId });
      const [a, b] = [randomUUID(), randomUUID()];
      const answers = how === 'sequential' ? [await ask(white, a), await ask(black, b)] : await Promise.all([ask(white, a), ask(black, b)]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 201]);
      const id = answers[0].body.challenge.id as string;
      expect(answers[1].body.challenge.id).toBe(id);
      const host = answers[0].status === 201 ? white : black;
      const [guest, guestRequest] = host === white ? [black, b] : [white, a];
      // While it waits, the guest's retry is the same challenge, still unanswered by them.
      expect(await ask(guest, guestRequest)).toMatchObject({ status: 200, body: { duplicate: true, link: null, challenge: { id, state: 'pending', yourResponse: 'pending' } } });

      expect((await post(host, `/challenges/${id}/cancel${C}`)).body.challenge.state).toBe('cancelled');
      for (let i = 0; i < 2; i++) {
        expect(await ask(guest, guestRequest)).toMatchObject({ status: 410, body: { error: { code: 'challenge_closed', challenge: { id, state: 'cancelled' } } } });
      }
      expect(await ask(host, host === white ? a : b)).toMatchObject({ status: 410, body: { error: { code: 'challenge_closed' } } });
      expect(await sql`select count(*)::int as n from challenges where rematch_source = ${sourceId}`).toEqual([{ n: 1 }]);
      // A new request, deliberately, is a new challenge; the old IDs stay what they were.
      const again = await ask(guest, randomUUID());
      expect(again.status).toBe(201);
      expect(again.body.challenge.id).not.toBe(id);
      expect(await ask(guest, guestRequest)).toMatchObject({ status: 410, body: { error: { code: 'challenge_closed', challenge: { id } } } });
    }
  });

  it('follows that challenge through start and deletion, and is not another player’s or another game’s', async () => {
    const { white, black, sourceId } = await finished();
    const other = await finished();
    const [a, b] = [randomUUID(), randomUUID()];
    const made = await post(white, `/challenges${C}`, { requestId: a, rematchOf: sourceId });
    const joined = await post(black, `/challenges${C}`, { requestId: b, rematchOf: sourceId });
    expect([made.status, joined.status]).toEqual([201, 200]);
    const id = made.body.challenge.id as string;
    // The joined request ID under anything else is a reused ID, and nothing is made.
    expect(await post(black, `/challenges${C}`, { requestId: b, friendPlayerId: white.id })).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
    // The same ID from the other player of another game is that player's own request.
    expect((await post(other.black, `/challenges${C}`, { requestId: b, rematchOf: other.sourceId })).status).toBe(201);

    const started = await post(black, `/challenges/${id}/accept${C}`);
    const gameId = started.body.game.id as string;
    expect(await post(black, `/challenges${C}`, { requestId: b, rematchOf: sourceId })).toMatchObject({ status: 200, body: { duplicate: true, challenge: { id, state: 'started', gameId } } });

    // Finished and deleted: both request IDs say so, for good.
    const game = (await get(black, `/games/${gameId}${C}`)).body.game;
    await resign(black, gameId, game.revision);
    expect((await call('DELETE', `/games/${gameId}${C}&warned=`, { credential: white.credential })).status).toBe(200);
    const gone = { status: 410, body: { error: { code: 'game_deleted', message: 'That game was deleted. Start a new one if you want to play again.' } } };
    expect(await post(black, `/challenges${C}`, { requestId: b, rematchOf: sourceId })).toEqual(gone);
    expect(await post(white, `/challenges${C}`, { requestId: a, rematchOf: sourceId })).toEqual(gone);
    expect(await sql`select count(*)::int as n from challenges where id = ${id} and rematch_source is null and game_deleted_at is not null`).toEqual([{ n: 1 }]);
  });
});

describe('a rematch request after its source game was deleted (review of #144)', () => {
  it('is still the request it was: the same game is a retry, any other game under that ID is refused', async () => {
    const [white, black] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const finish = async () => {
      const { game } = await startGame(white, black);
      await resign(white, game.id, game.revision);
      return game.id as string;
    };
    const [first, second] = [await finish(), await finish()];
    const requestId = randomUUID();
    const made = await post(white, `/challenges${C}`, { requestId, rematchOf: first });
    expect(made.status).toBe(201);
    const id = made.body.challenge.id as string;
    expect((await call('DELETE', `/games/${first}${C}&warned=`, { credential: black.credential })).status).toBe(200);
    expect(await sql`select rematch_of, rematch_source from challenges where id = ${id}`).toEqual([{ rematch_of: null, rematch_source: first }]);

    // Another game, or anything else, under the same request ID: refused, and nothing changes.
    for (const body of [{ rematchOf: second }, { rematchOf: randomUUID() }, { friendPlayerId: black.id }]) {
      expect(await post(white, `/challenges${C}`, { requestId, ...body })).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
    }
    expect(await sql`select count(*)::int as n from challenges where created_by = ${white.id}`).toEqual([{ n: 1 }]);
    // The request as it was made is still a retry, although its game is gone.
    expect(await post(white, `/challenges${C}`, { requestId, rematchOf: first })).toMatchObject({ status: 200, body: { duplicate: true, challenge: { id, state: 'pending', rematchOf: null } } });
    // And the challenge can still be answered: the seats were fixed when it was made.
    expect((await post(black, `/challenges/${id}/accept${C}`)).body).toMatchObject({ challenge: { state: 'started' }, game: { status: 'active', players: { white: { id: black.id } } } });
    expect(await post(white, `/challenges${C}`, { requestId, rematchOf: second })).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
  });
});
