// Challenges (#133), against the real local backend: every invited player accepts before a new
// game starts. A challenge is its own record; the game exists only once the last guest accepted.
import { afterAll, describe, expect, it } from 'vitest';
import { C, OLD, challenge, connect, db, finishAndDelete, get, post, startedChess, table } from './challenge-kit';
import { call, newPlayer, randomUUID, resign, startGame, type TestPlayer } from './client';

const sql = db();
afterAll(() => sql.end());

const ids = (list: { id: string }[]) => list.map((c) => c.id);
const lists = async (p: TestPlayer) => (await get(p, `/challenges${C}`)).body as { incoming: { id: string }[]; outgoing: { id: string }[] };
const games = async (p: TestPlayer) => (await get(p, `/games${C}`)).body.games as { id: string }[];
const opponents = async (p: TestPlayer) => ((await get(p, '/opponents?friends=1')).body.opponents as { id: string }[]).map((o) => o.id);
const notices = async (p: TestPlayer) => (await get(p, `/notices${C}`)).body.notices as any[];

describe('the contract a client declares', () => {
  it('says what this backend offers, to anyone', async () => {
    expect(await get(undefined, '/contract')).toEqual({ status: 200, body: { contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, wordDuel: true, statements: true, moveGrace: true, legacyStarts: 'allowed' } } });
  });

  it('keeps every challenge route from a client that has not declared level 2, with the reload message', async () => {
    const { host, guests } = await table(1);
    const made = await challenge(host, { friendPlayerId: guests[0].id });
    const refused = { status: 422, body: { error: { code: 'unsupported_game', message: 'This needs a newer version of FriendlyGames. Reload the page to update.' } } };
    for (const suffix of [OLD, '?types=chess&contract=1', '?types=chess&contract=x', '?types=chess&contract=0']) {
      expect(await post(host, `/challenges${suffix}`, { requestId: randomUUID(), friendPlayerId: guests[0].id })).toEqual(refused);
      expect(await get(guests[0], `/challenges${suffix}`)).toEqual(refused);
      expect(await get(guests[0], `/challenges/${made.challenge.id}${suffix}`)).toEqual(refused);
      for (const step of ['accept', 'decline', 'cancel']) expect(await post(guests[0], `/challenges/${made.challenge.id}/${step}${suffix}`)).toEqual(refused);
      for (const step of ['preview', 'accept', 'decline']) expect(await post(guests[0], `/challenges/link/${step}${suffix}`, { token: 'x'.repeat(43) })).toEqual(refused);
      expect(await get(guests[0], `/notices${suffix}`)).toEqual(refused);
      expect(await post(guests[0], `/notices/${randomUUID()}/acknowledge${suffix}`)).toEqual(refused);
      expect(await post(host, `/games/${randomUUID()}/cancel${suffix}`)).toEqual(refused);
    }
    // Nothing was answered or changed for the guest.
    expect((await get(guests[0], `/challenges/${made.challenge.id}${C}`)).body.challenge).toMatchObject({ state: 'pending', awaiting: 1 });
    // A newer client is served as level 2.
    expect((await get(guests[0], '/challenges?types=chess&contract=7')).status).toBe(200);
  });
});

describe('a chess challenge to someone you may play with', () => {
  it('is not a game until the guest accepts: then the game starts as a direct start does', async () => {
    const { host, guests: [guest] } = await table(1);
    const before = { host: await opponents(host), guest: await opponents(guest) };
    const requestId = randomUUID();
    const made = await post(host, `/challenges${C}`, { requestId, type: 'chess960', friendPlayerId: guest.id });
    expect(made.status).toBe(201);
    const id = made.body.challenge.id as string;
    expect(made.body).toEqual({
      duplicate: false,
      link: null,
      challenge: {
        id,
        type: 'chess960',
        mode: null,
        moveGrace: true,
        state: 'pending',
        revision: 0,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        rematchOf: null,
        host: { id: host.id, displayName: host.name },
        seats: [
          { position: 0, seat: 'white', player: { id: host.id, displayName: host.name }, response: 'host' },
          { position: 1, seat: 'black', player: { id: guest.id, displayName: guest.name }, response: 'pending' },
        ],
        yourResponse: 'host',
        awaiting: 1,
        gameId: null,
      },
    });

    // No game, for anyone, through any list; and the people each may play with are as before.
    for (const p of [host, guest]) {
      expect(await games(p)).toEqual([]);
      expect((await get(p, `/games${OLD}`)).body.games).toEqual([]);
      expect((await get(p, `/history${C}`)).body).toEqual({ history: [], tables: [] });
    }
    expect(await opponents(host)).toEqual(before.host);
    expect(await opponents(guest)).toEqual(before.guest);
    expect(ids((await lists(host)).outgoing)).toEqual([id]);
    expect((await lists(host)).incoming).toEqual([]);
    expect(ids((await lists(guest)).incoming)).toEqual([id]);
    expect((await get(guest, `/challenges/${id}${C}`)).body.challenge).toMatchObject({ yourResponse: 'pending', host: { id: host.id } });
    expect(await sql`select count(*)::int as n from games where created_by = ${host.id}`).toEqual([{ n: 0 }]);

    // The same request again is the same challenge.
    const again = await post(host, `/challenges${C}`, { requestId, type: 'chess960', friendPlayerId: guest.id });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...made.body, duplicate: true });

    // The host accepting changes nothing: they were ready by creating.
    expect((await post(host, `/challenges/${id}/accept${C}`)).body).toMatchObject({ game: null, challenge: { state: 'pending', awaiting: 1, revision: 0 } });

    const accepted = await post(guest, `/challenges/${id}/accept${C}`);
    expect(accepted.status).toBe(200);
    const gameId = accepted.body.game.id as string;
    expect(accepted.body.challenge).toMatchObject({ state: 'started', gameId, awaiting: 0, yourResponse: 'accepted' });
    expect(accepted.body.game).toMatchObject({
      type: 'chess960',
      status: 'active',
      revision: 0,
      moveCount: 0,
      yourSeat: 'black',
      turn: 'white',
      players: { white: { id: host.id, displayName: host.name }, black: { id: guest.id, displayName: guest.name } },
      rematchGameId: null,
    });
    // Every repeat, by either player, answers the same; nothing is made twice.
    expect((await post(guest, `/challenges/${id}/accept${C}`)).body).toEqual(accepted.body);
    expect((await post(host, `/challenges/${id}/accept${C}`)).body.game.id).toBe(gameId);
    const retry = await post(host, `/challenges${C}`, { requestId, type: 'chess960', friendPlayerId: guest.id });
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ duplicate: true, link: null, challenge: { id, state: 'started', gameId } });
    expect(await sql`select count(*)::int as n from games where created_by = ${host.id}`).toEqual([{ n: 1 }]);

    // It is an ordinary game now, also for an old client; the challenge is in no list.
    expect(ids(await games(host))).toEqual([gameId]);
    expect(ids((await get(guest, `/games${OLD}`)).body.games)).toEqual([gameId]);
    expect(await lists(host)).toMatchObject({ incoming: [], outgoing: [] });
    expect(await lists(guest)).toMatchObject({ incoming: [], outgoing: [] });
    expect(await notices(host)).toEqual([]);
    const moved = await call('POST', `/games/${gameId}/actions${OLD}`, {
      credential: host.credential,
      body: { requestId: randomUUID(), expectedRevision: 0, action: { type: 'resign' } },
    });
    expect(moved.status).toBe(200);
  });

  it('is only for people you may play with, and never for yourself', async () => {
    const [arne, stranger] = [await newPlayer('Arne'), await newPlayer('Stranger')];
    const refused = { status: 404, body: { error: { code: 'opponent_not_found', message: expect.any(String) } } };
    expect(await post(arne, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: stranger.id })).toEqual(refused);
    expect(await post(arne, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: arne.id })).toEqual(refused);
    expect(await post(arne, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: randomUUID() })).toEqual(refused);
    expect(await post(arne, `/challenges${C}`, { requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [stranger.id] })).toEqual(refused);
    expect(await sql`select count(*)::int as n from challenges where created_by = ${arne.id}`).toEqual([{ n: 0 }]);
  });

  it('refuses malformed requests before anything is written', async () => {
    const { host, guests: [guest] } = await table(1);
    const bad = async (body: Record<string, unknown>) => (await post(host, `/challenges${C}`, body)).body.error?.code;
    expect(await bad({ friendPlayerId: guest.id })).toBe('bad_request'); // a request ID is required
    expect(await bad({ requestId: 'x', friendPlayerId: guest.id })).toBe('bad_request');
    expect(await bad({ requestId: randomUUID(), friendPlayerId: guest.id, friendEmail: 'a@example.test' })).toBe('bad_request');
    expect(await bad({ requestId: randomUUID() })).toBe('bad_request'); // no target
    expect(await bad({ requestId: randomUUID(), type: 'yatzy', friendPlayerIds: [guest.id] })).toBe('bad_request'); // no mode
    expect(await bad({ requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [guest.id, guest.id] })).toBe('bad_request');
    expect(await bad({ requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerId: guest.id })).toBe('bad_request');
    expect(await bad({ requestId: randomUUID(), type: 'chess', mode: 'free', friendPlayerId: guest.id })).toBe('bad_request');
    expect(await bad({ requestId: randomUUID(), type: 'go', friendPlayerId: guest.id })).toBe('unsupported_game_type');
    expect(await bad({ requestId: randomUUID(), rematchOf: randomUUID(), friendPlayerId: guest.id })).toBe('bad_request');
    expect((await post(host, '/challenges?types=chess&contract=2', { requestId: randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [guest.id] })).body.error.code).toBe('unsupported_game_type');
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 0 }]);
  });

  it('a request ID names one challenge: anything else under it is refused and changes nothing', async () => {
    const { host, guests: [harald, ingrid] } = await table(2);
    const made = await challenge(host, { friendPlayerId: harald.id });
    const other = async (body: Record<string, unknown>) => await post(host, `/challenges${C}`, { requestId: made.requestId, ...body });
    for (const body of [
      { friendPlayerId: ingrid.id },
      { type: 'chess960', friendPlayerId: harald.id },
      { friendEmail: harald.email },
      { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id] },
    ]) {
      expect(await other(body)).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
    }
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 1 }]);
    expect((await get(host, `/challenges/${made.challenge.id}${C}`)).body.challenge).toEqual(made.challenge);
    // The same ID from another player is that player's own request: the key is creator and ID.
    await connect(harald, ingrid);
    const theirs = await post(harald, `/challenges${C}`, { requestId: made.requestId, friendPlayerId: ingrid.id });
    expect(theirs.status).toBe(201);
    expect(theirs.body.challenge.id).not.toBe(made.challenge.id);
  });

  it('allows 20 waiting challenges per host; cancelling one makes room', async () => {
    const { host, guests: [guest] } = await table(1);
    const made: string[] = [];
    for (let i = 0; i < 20; i++) made.push((await challenge(host, { friendPlayerId: guest.id })).challenge.id);
    const full = await post(host, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: guest.id });
    expect(full).toMatchObject({ status: 409, body: { error: { code: 'challenge_limit' } } });
    expect((await get(host, `/challenges${C}`)).body).toMatchObject({ limit: 20 });
    expect((await lists(host)).outgoing).toHaveLength(20);
    // Twenty at once on top of nineteen: exactly one fits.
    expect((await post(host, `/challenges/${made[0]}/cancel${C}`)).status).toBe(200);
    const rush = await Promise.all(Array.from({ length: 6 }, () => post(host, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: guest.id })));
    expect(rush.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    // The guest hosts none: their own limit is untouched.
    expect((await post(guest, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: host.id })).status).toBe(201);
  });
});

describe('a Yatzy challenge for a table', () => {
  it('starts when the last of three guests accepts, with the mode and the order the host chose', async () => {
    const { host, guests: [harald, ingrid, william] } = await table(3);
    const made = await challenge(host, { type: 'yatzy', mode: 'forced', friendPlayerIds: [william.id, harald.id, ingrid.id] });
    const id = made.challenge.id as string;
    expect(made.challenge).toMatchObject({
      type: 'yatzy',
      mode: 'forced',
      awaiting: 3,
      seats: [
        { position: 0, seat: 'p1', player: { id: host.id }, response: 'host' },
        { position: 1, seat: 'p2', player: { id: william.id }, response: 'pending' },
        { position: 2, seat: 'p3', player: { id: harald.id }, response: 'pending' },
        { position: 3, seat: 'p4', player: { id: ingrid.id }, response: 'pending' },
      ],
    });
    // Each acceptance is seen by everyone at the table; nobody can throw meanwhile, because there is no game.
    const first = await post(harald, `/challenges/${id}/accept${C}`);
    expect(first.body).toMatchObject({ game: null, challenge: { state: 'pending', awaiting: 2, yourResponse: 'accepted' } });
    expect(ids((await lists(harald)).outgoing)).toEqual([id]); // answered: no longer awaiting Harald
    expect(ids((await lists(ingrid)).incoming)).toEqual([id]);
    expect((await get(host, `/challenges/${id}${C}`)).body.challenge.seats.map((s: { response: string }) => s.response)).toEqual(['host', 'pending', 'accepted', 'pending']);
    expect((await post(william, `/challenges/${id}/accept${C}`)).body).toMatchObject({ game: null, challenge: { awaiting: 1 } });
    for (const p of [host, harald, ingrid, william]) expect(await games(p)).toEqual([]);

    const last = await post(ingrid, `/challenges/${id}/accept${C}`);
    expect(last.body.challenge).toMatchObject({ state: 'started', awaiting: 0 });
    expect(last.body.game).toMatchObject({
      type: 'yatzy',
      status: 'active',
      yourSeat: 'p4',
      turn: 'p1',
      players: { p1: { id: host.id }, p2: { id: william.id }, p3: { id: harald.id }, p4: { id: ingrid.id } },
      yatzy: { mode: 'forced' },
    });
    for (const p of [host, harald, ingrid, william]) expect(ids(await games(p))).toEqual([last.body.game.id]);
    // The guests did not know each other; sharing the table is what connects them now, as for any table.
    expect(await opponents(harald)).toEqual(expect.arrayContaining([host.id, ingrid.id, william.id]));
  });

  it('one decline ends it for everyone: the host and those who had accepted are told, with the reason', async () => {
    const { host, guests: [harald, ingrid, william] } = await table(3);
    const made = await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id, william.id] });
    const id = made.challenge.id as string;
    await post(harald, `/challenges/${id}/accept${C}`);
    const before = await opponents(harald);

    const declined = await post(ingrid, `/challenges/${id}/decline${C}`, { text: '  Not\ttonight,\nsorry   later?  ' });
    expect(declined.status).toBe(200);
    expect(declined.body.challenge).toMatchObject({ state: 'declined', gameId: null, awaiting: 2 });
    // The same player repeating it gets the same answer, also with another reason: nothing changes.
    expect((await post(ingrid, `/challenges/${id}/decline${C}`, { preset: 'no_time' })).body).toEqual(declined.body);

    const told = { id: expect.any(String), kind: 'challenge_declined', createdAt: expect.any(String), challengeId: id, type: 'yatzy', mode: 'free', actor: { displayName: ingrid.name }, reason: { preset: null, text: 'Not tonight, sorry later?' } };
    expect(await notices(host)).toEqual([told]);
    expect(await notices(harald)).toEqual([told]); // had accepted
    expect(await notices(william)).toEqual([]); // had not answered: it just leaves their list
    expect(await notices(ingrid)).toEqual([]); // the one who declined
    for (const p of [host, harald, ingrid, william]) {
      expect(await lists(p)).toMatchObject({ incoming: [], outgoing: [] });
      expect(await games(p)).toEqual([]);
    }
    // No game, no loss, no new acquaintance.
    expect(await opponents(harald)).toEqual(before);
    expect((await get(harald, `/history${C}`)).body).toEqual({ history: [], tables: [] });

    // Too late for everyone else, with the state to show.
    for (const [player, step] of [[william, 'accept'], [harald, 'accept'], [william, 'decline'], [host, 'cancel']] as const) {
      const late = await post(player, `/challenges/${id}/${step}${C}`);
      expect(late).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed', challenge: { id, state: 'declined' } } } });
    }
    // The host's creation retry never brings it back.
    const retry = await post(host, `/challenges${C}`, { requestId: made.requestId, type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id, william.id] });
    expect(retry).toMatchObject({ status: 410, body: { error: { code: 'challenge_closed', challenge: { id, state: 'declined' } } } });
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 1 }]);

    // Acknowledging deletes the notice and its reason; it is each reader's own.
    const [mine] = await notices(host);
    expect((await post(harald, `/notices/${mine.id}/acknowledge${C}`)).body).toEqual({ acknowledged: true }); // not Harald's: nothing happens
    expect(await notices(host)).toHaveLength(1);
    expect((await post(host, `/notices/${mine.id}/acknowledge${C}`)).body).toEqual({ acknowledged: true });
    expect((await post(host, `/notices/${mine.id}/acknowledge${C}`)).body).toEqual({ acknowledged: true });
    expect(await notices(host)).toEqual([]);
    expect(await notices(harald)).toHaveLength(1);
    expect(await sql`select count(*)::int as n from player_notices where id = ${mine.id}`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from player_notices where challenge_id = ${id} and reason_text is not null`).toEqual([{ n: 1 }]);
    expect((await post(host, `/notices/nope/acknowledge${C}`)).status).toBe(404);
  });

  it('takes a preset or a short plain text as the reason, never both, and no reason at all is fine', async () => {
    const { host, guests: [guest] } = await table(1);
    const fresh = async () => (await challenge(host, { friendPlayerId: guest.id })).challenge.id as string;
    const decline = async (body?: unknown) => await post(guest, `/challenges/${await fresh()}/decline${C}`, body);
    const reasonOfLast = async () => (await notices(host)).at(-1).reason;

    for (const body of [{ preset: 'no_time', text: 'x' }, { preset: 'because' }, { preset: 1 }, { text: 5 }, { text: 'x'.repeat(201) }]) {
      expect(await decline(body)).toMatchObject({ status: 400, body: { error: { code: 'bad_request' } } });
    }
    expect(await notices(host)).toEqual([]);
    expect((await decline()).status).toBe(200);
    expect(await reasonOfLast()).toBeNull();
    expect((await decline({ text: ' \n\t ' })).status).toBe(200);
    expect(await reasonOfLast()).toBeNull();
    expect((await decline({ preset: 'unknown_game' })).status).toBe(200);
    expect(await reasonOfLast()).toEqual({ preset: 'unknown_game', text: null });
    const long = `${'å'.repeat(199)}😀`; // 200 characters, more bytes and code units
    expect((await decline({ text: long })).status).toBe(200);
    expect(await reasonOfLast()).toEqual({ preset: null, text: long });
    expect((await decline({ text: '<b>hei</b> &amp; "x"' })).status).toBe(200);
    expect(await reasonOfLast()).toEqual({ preset: null, text: '<b>hei</b> &amp; "x"' }); // stored as typed: plain text, shown as text
  });
});

describe('who may end a waiting challenge, and until when', () => {
  it('the host cancels; a guest who accepted may still decline; once it has started neither can', async () => {
    const { host, guests: [harald, ingrid] } = await table(2);
    const made = await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    const id = made.challenge.id as string;
    await post(harald, `/challenges/${id}/accept${C}`);
    expect(await post(harald, `/challenges/${id}/cancel${C}`)).toMatchObject({ status: 403, body: { error: { code: 'not_host' } } });
    expect(await post(host, `/challenges/${id}/decline${C}`)).toMatchObject({ status: 409, body: { error: { code: 'host_cancels' } } });
    expect((await get(host, `/challenges/${id}${C}`)).body.challenge.state).toBe('pending');

    const cancelled = await post(host, `/challenges/${id}/cancel${C}`);
    expect(cancelled.body.challenge).toMatchObject({ state: 'cancelled', gameId: null });
    expect((await post(host, `/challenges/${id}/cancel${C}`)).body).toEqual(cancelled.body); // repeatable
    expect(await notices(harald)).toEqual([expect.objectContaining({ kind: 'challenge_cancelled', actor: { displayName: host.name }, reason: null, challengeId: id })]);
    expect(await notices(ingrid)).toEqual([]);
    expect(await notices(host)).toEqual([]);
    expect(await post(ingrid, `/challenges/${id}/accept${C}`)).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed' } } });

    // A guest who accepted changes their mind before the last answer.
    const second = (await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] })).challenge.id as string;
    await post(harald, `/challenges/${second}/accept${C}`);
    expect((await post(harald, `/challenges/${second}/decline${C}`, { preset: 'no_time' })).body.challenge.state).toBe('declined');
    expect((await notices(host)).at(-1)).toMatchObject({ kind: 'challenge_declined', actor: { displayName: harald.name }, reason: { preset: 'no_time', text: null } });

    // After the start there is a game: declining and cancelling are refused and show it.
    const third = (await challenge(host, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] })).challenge.id as string;
    await post(harald, `/challenges/${third}/accept${C}`);
    const started = await post(ingrid, `/challenges/${third}/accept${C}`);
    const gameId = started.body.game.id as string;
    for (const [player, step] of [[harald, 'decline'], [ingrid, 'decline'], [host, 'cancel']] as const) {
      expect(await post(player, `/challenges/${third}/${step}${C}`)).toMatchObject({
        status: 409,
        body: { error: { code: 'challenge_started', challenge: { id: third, state: 'started', gameId }, game: { id: gameId, status: 'active' } } },
      });
    }
    expect((await get(host, `/games/${gameId}${C}`)).body.game).toMatchObject({ status: 'active', moveCount: 0 });
  });

  it('is closed to everyone else: outsiders and signed-out callers learn nothing', async () => {
    const { host, guests: [guest] } = await table(1);
    const outsider = await newPlayer('Outsider');
    const made = await challenge(host, { friendPlayerId: guest.id });
    const id = made.challenge.id as string;
    const none = { status: 404, body: { error: { code: 'challenge_not_found', message: 'Challenge not found.' } } };
    expect(await get(outsider, `/challenges/${id}${C}`)).toEqual(none);
    for (const step of ['accept', 'decline', 'cancel']) expect(await post(outsider, `/challenges/${id}/${step}${C}`)).toEqual(none);
    expect(await get(outsider, `/challenges/${randomUUID()}${C}`)).toEqual(none);
    expect(await lists(outsider)).toMatchObject({ incoming: [], outgoing: [] });
    for (const path of [`/challenges${C}`, `/challenges/${id}${C}`, `/notices${C}`]) expect((await get(undefined, path)).status).toBe(401);
    for (const step of ['accept', 'decline', 'cancel']) expect((await post(undefined, `/challenges/${id}/${step}${C}`)).status).toBe(401);
    expect((await post(undefined, `/challenges${C}`, { requestId: randomUUID(), friendPlayerId: guest.id })).status).toBe(401);
    expect((await get(guest, `/challenges/${id}${C}`)).body.challenge).toMatchObject({ state: 'pending', awaiting: 1 });
    // A client that does not read the type cannot act on it, and does not list it.
    const chess960 = (await challenge(host, { type: 'chess960', friendPlayerId: guest.id })).challenge.id as string;
    expect(await post(guest, `/challenges/${chess960}/accept?types=chess&contract=2`)).toMatchObject({ status: 422, body: { error: { code: 'unsupported_game' } } });
    expect(ids((await get(guest, '/challenges?types=chess&contract=2')).body.incoming)).toEqual([id]);
    // No answer about a challenge carries anybody's email.
    const answers = [await get(host, `/challenges${C}`), await get(guest, `/challenges${C}`), await get(guest, `/challenges/${id}${C}`), await post(guest, `/challenges/${id}/accept${C}`)];
    expect(JSON.stringify(answers.map((a) => a.body))).not.toContain('example.test');
  });
});

describe('a chess challenge by email: a link the host sends', () => {
  async function linked(type = 'chess') {
    const [host, friend] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const invited = `Kari.${randomUUID().slice(0, 8)}@Example.test`;
    const made = await challenge(host, { type, friendEmail: invited });
    return { host, friend, invited, made, id: made.challenge.id as string, token: made.link!.token };
  }

  it('shows its holder who invites them, signed out too, and only the host the address', async () => {
    const { host, friend, invited, made, id, token } = await linked('chess960');
    expect(made.challenge).toMatchObject({
      state: 'pending',
      awaiting: 1,
      seats: [{ seat: 'white', player: { id: host.id } }, { position: 1, seat: 'black', player: null, response: 'pending' }],
      invitedEmail: invited.toLowerCase(),
    });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only the hash is stored.
    const [stored] = await sql`select encode(token_hash, 'escape') as hash, octet_length(token_hash) as bytes from challenge_links where challenge_id = ${id}`;
    expect(stored.bytes).toBe(32);
    expect(String(stored.hash)).not.toContain(token);

    const open = { status: 200, body: { challenge: { host: { displayName: host.name }, type: 'chess960', moveGrace: true, state: 'open' } } };
    expect(await post(undefined, `/challenges/link/preview${C}`, { token })).toEqual(open);
    expect(await post(friend, `/challenges/link/preview${C}`, { token })).toEqual(open);
    expect((await post(host, `/challenges/link/preview${C}`, { token })).body.challenge).toEqual({ host: { displayName: host.name }, type: 'chess960', moveGrace: true, state: 'own', challengeId: id });
    // The preview answers nobody anything about the address, and nothing is taken by looking.
    expect(JSON.stringify((await post(friend, `/challenges/link/preview${C}`, { token })).body)).not.toContain('@');
    expect((await get(host, `/challenges/${id}${C}`)).body.challenge.seats[1].player).toBeNull();
    // Until the friend answers they have no part in it; signed out, nobody can answer.
    expect((await get(friend, `/challenges/${id}${C}`)).status).toBe(404);
    expect((await lists(friend)).incoming).toEqual([]);
    for (const step of ['accept', 'decline']) expect((await post(undefined, `/challenges/link/${step}${C}`, { token })).status).toBe(401);
    for (const step of ['accept', 'decline']) expect(await post(host, `/challenges/link/${step}${C}`, { token })).toMatchObject({ status: 409, body: { error: { code: 'own_challenge' } } });
    expect((await post(friend, `/challenges/link/preview?types=chess&contract=2`, { token })).body.error.code).toBe('unsupported_game');
  });

  it('accepting takes the seat and starts the game in one step; the link then serves nobody else', async () => {
    const { host, friend, invited, id, token } = await linked();
    const late = await newPlayer('Late');
    const unknown = await post(late, `/challenges/link/preview${C}`, { token: 'A'.repeat(43) });
    expect(unknown).toEqual({ status: 404, body: { error: { code: 'challenge_not_found', message: 'Challenge not found.' } } });

    const accepted = await post(friend, `/challenges/link/accept${C}`, { token });
    expect(accepted.status).toBe(200);
    const gameId = accepted.body.game.id as string;
    expect(accepted.body.challenge).toMatchObject({ id, state: 'started', gameId, seats: [{ player: { id: host.id } }, { player: { id: friend.id, displayName: friend.name }, response: 'accepted' }] });
    expect(accepted.body.game).toMatchObject({ status: 'active', yourSeat: 'black', players: { white: { id: host.id }, black: { id: friend.id } } });
    expect((await post(friend, `/challenges/link/accept${C}`, { token })).body).toEqual(accepted.body); // a lost answer, asked again
    expect(JSON.stringify(accepted.body)).not.toContain(invited.toLowerCase());
    // The host's view no longer carries the address once the seat is taken.
    expect((await get(host, `/challenges/${id}${C}`)).body.challenge.invitedEmail).toBeUndefined();

    // For anyone else the link is exactly an unknown link when looked at, and used when tried.
    expect(await post(late, `/challenges/link/preview${C}`, { token })).toEqual(unknown);
    expect(await post(undefined, `/challenges/link/preview${C}`, { token })).toEqual(unknown);
    for (const step of ['accept', 'decline']) expect(await post(late, `/challenges/link/${step}${C}`, { token })).toMatchObject({ status: 409, body: { error: { code: 'invitation_used' } } });
    expect((await post(friend, `/challenges/link/preview${C}`, { token })).body.challenge).toMatchObject({ state: 'started', challengeId: id, gameId });
    // Playing together is what makes them known to each other; the link itself connected nobody.
    expect(await opponents(host)).toEqual([friend.id]);
    expect(await sql`select count(*)::int as n from player_connections where player_low in (${host.id}, ${friend.id})`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from game_invitations where game_id = ${gameId}`).toEqual([{ n: 0 }]);
  });

  it('declining through the link tells the host who and why, and connects nobody', async () => {
    const { host, friend, id, token } = await linked();
    const declined = await post(friend, `/challenges/link/decline${C}`, { token, preset: 'unknown_game' });
    expect(declined.body.challenge).toMatchObject({ id, state: 'declined', gameId: null });
    expect((await post(friend, `/challenges/link/decline${C}`, { token })).body).toEqual(declined.body);
    expect(await notices(host)).toEqual([expect.objectContaining({ kind: 'challenge_declined', actor: { displayName: friend.name }, reason: { preset: 'unknown_game', text: null } })]);
    expect(await opponents(host)).toEqual([]);
    expect(await opponents(friend)).toEqual([]);
    expect(await games(friend)).toEqual([]);
    const other = await newPlayer('Other');
    expect((await post(other, `/challenges/link/preview${C}`, { token })).status).toBe(404);
    expect(await post(friend, `/challenges/link/accept${C}`, { token })).toMatchObject({ status: 409, body: { error: { code: 'challenge_closed', challenge: { state: 'declined' } } } });
    expect((await post(other, `/challenges/link/accept${C}`, { token })).body.error.code).toBe('invitation_used');
  });

  it('a lost creation answer is recovered with a fresh link; the earlier one stops working', async () => {
    const { host, friend, invited, made, id, token } = await linked();
    const again = await post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: invited.toUpperCase() });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, challenge: { id, state: 'pending' } });
    const fresh = again.body.link.token as string;
    expect(fresh).not.toBe(token);
    expect((await post(friend, `/challenges/link/preview${C}`, { token })).status).toBe(404);
    expect((await post(friend, `/challenges/link/accept${C}`, { token })).status).toBe(404);
    expect(await post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: 'someone.else@example.test' })).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
    // After the host cancels, the link is like any unknown link and can no longer be answered.
    expect((await post(host, `/challenges/${id}/cancel${C}`)).body.challenge.state).toBe('cancelled');
    expect((await post(friend, `/challenges/link/preview${C}`, { token: fresh })).status).toBe(404);
    expect(await post(friend, `/challenges/link/accept${C}`, { token: fresh })).toEqual({ status: 409, body: { error: { code: 'challenge_closed', message: expect.any(String) } } });
    expect(await post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: invited })).toMatchObject({ status: 410, body: { error: { code: 'challenge_closed' } } });
    expect(await notices(host)).toEqual([]);
    expect(await notices(friend)).toEqual([]);
  });
});

describe('a rematch is a challenge too', () => {
  async function finished() {
    const [white, black] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const { game } = await startGame(white, black);
    await resign(white, game.id, game.revision);
    return { white, black, sourceId: game.id as string };
  }

  it('both players asking is one challenge, and asking is not accepting', async () => {
    const { white, black, sourceId } = await finished();
    const first = await post(black, `/challenges${C}`, { requestId: randomUUID(), rematchOf: sourceId });
    expect(first.status).toBe(201);
    const id = first.body.challenge.id as string;
    // Colours swap; the asker hosts.
    expect(first.body.challenge).toMatchObject({
      type: 'chess',
      rematchOf: sourceId,
      seats: [
        { position: 0, seat: 'white', player: { id: black.id }, response: 'host' },
        { position: 1, seat: 'black', player: { id: white.id }, response: 'pending' },
      ],
    });
    const second = await post(white, `/challenges${C}`, { requestId: randomUUID(), rematchOf: sourceId });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ duplicate: true, challenge: { id, state: 'pending', yourResponse: 'pending', awaiting: 1 } });
    expect(await sql`select count(*)::int as n from challenges where rematch_of = ${sourceId}`).toEqual([{ n: 1 }]);
    expect(await games(white)).toHaveLength(1); // still only the finished game

    const accepted = await post(white, `/challenges/${id}/accept${C}`);
    const gameId = accepted.body.game.id as string;
    expect(accepted.body.game).toMatchObject({ status: 'active', players: { white: { id: black.id }, black: { id: white.id } } });
    expect((await get(white, `/games/${sourceId}${C}`)).body.game.rematchGameId).toBe(gameId);
    // From now on every request for that rematch is told it exists.
    for (const player of [white, black]) {
      expect(await post(player, `/challenges${C}`, { requestId: randomUUID(), rematchOf: sourceId })).toMatchObject({
        status: 409,
        body: { error: { code: 'rematch_exists', game: { id: gameId } } },
      });
    }
    expect(await sql`select count(*)::int as n from games where rematch_of = ${sourceId}`).toEqual([{ n: 1 }]);
  });

  it('is only for a finished chess-family game of your own', async () => {
    const [white, black, outsider] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Outsider')];
    const { game } = await startGame(white, black);
    const ask = async (player: TestPlayer, rematchOf: string) => (await post(player, `/challenges${C}`, { requestId: randomUUID(), rematchOf })).body.error?.code;
    expect(await ask(white, game.id)).toBe('not_finished');
    expect(await ask(outsider, game.id)).toBe('game_not_found');
    expect(await ask(white, randomUUID())).toBe('game_not_found');
    expect(await ask(white, 'nope')).toBe('game_not_found');
    const yatzy = await post(white, `/games${C}`, { type: 'yatzy', mode: 'free', friendPlayerIds: [black.id] });
    expect(await ask(white, yatzy.body.game.id)).toBe('unsupported_action');
    expect(await sql`select count(*)::int as n from challenges where created_by = ${white.id}`).toEqual([{ n: 0 }]);
  });

  it('survives the deletion of the game it is a rematch of, and a legacy rematch made meanwhile ends it', async () => {
    const { white, black, sourceId } = await finished();
    const made = await post(white, `/challenges${C}`, { requestId: randomUUID(), rematchOf: sourceId });
    const id = made.body.challenge.id as string;
    // An old tab starts the rematch the old way while the challenge waits.
    const legacy = await post(black, `/games/${sourceId}/rematch${OLD}`);
    expect(legacy.status).toBe(201);
    const refused = await post(black, `/challenges/${id}/accept${C}`);
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'rematch_exists', game: { id: legacy.body.game.id } } } });
    expect((await get(white, `/challenges/${id}${C}`)).body.challenge.state).toBe('cancelled');
    expect(await notices(white)).toEqual([expect.objectContaining({ kind: 'challenge_cancelled', actor: null, reason: null })]);
    expect(await sql`select count(*)::int as n from games where rematch_of = ${sourceId}`).toEqual([{ n: 1 }]);

    // The source deleted while its rematch challenge waits: the seats were fixed when it was made.
    const again = await finished();
    const waiting = await post(again.black, `/challenges${C}`, { requestId: randomUUID(), rematchOf: again.sourceId });
    const preview = await get(again.white, `/games/${again.sourceId}/deletion${C}`);
    const warned = (preview.body.deletion.removesFromPlayWith as { id: string }[]).map((p) => p.id).join(',');
    expect((await call('DELETE', `/games/${again.sourceId}${C}&warned=${warned}`, { credential: again.white.credential })).status).toBe(200);
    const started = await post(again.white, `/challenges/${waiting.body.challenge.id}/accept${C}`);
    expect(started.body.challenge).toMatchObject({ state: 'started', rematchOf: null });
    expect(started.body.game).toMatchObject({ status: 'active', players: { white: { id: again.black.id }, black: { id: again.white.id } } });
  });
});

describe('a challenge whose game was deleted', () => {
  const GONE = { status: 410, body: { error: { code: 'game_deleted', message: 'That game was deleted. Start a new one if you want to play again.' } } };

  it('answers "deleted" and nothing else, to its creator’s retry and to anyone who presents its ID', async () => {
    const { host, guests: [guest] } = await table(1);
    const outsider = await newPlayer('Outsider');
    const { challenge: made, requestId, game } = await startedChess(host, guest);
    await finishAndDelete(host, game.id);

    // The creator's retry: the request ID stays used and never makes anything again.
    for (let i = 0; i < 2; i++) expect(await post(host, `/challenges${C}`, { requestId, friendPlayerId: guest.id })).toEqual(GONE);
    expect(await post(host, `/challenges${C}`, { requestId, friendEmail: 'other@example.test' })).toEqual(GONE); // whatever it now asks for
    expect(await sql`select count(*)::int as n from challenges where created_by = ${host.id}`).toEqual([{ n: 1 }]);
    expect(await sql`select count(*)::int as n from games where created_by = ${host.id}`).toEqual([{ n: 0 }]);

    // The same generic answer for a former participant and for anyone else who has the ID.
    for (const player of [host, guest, outsider]) {
      expect(await get(player, `/challenges/${made.id}${C}`)).toEqual(GONE);
      for (const step of ['accept', 'decline', 'cancel']) expect(await post(player, `/challenges/${made.id}/${step}${C}`)).toEqual(GONE);
      expect(await lists(player)).toMatchObject({ incoming: [], outgoing: [] });
      expect(await notices(player)).toEqual([]);
    }
    expect((await get(undefined, `/challenges/${made.id}${C}`)).status).toBe(401);

    // What is left: the ID, the creator and request ID, and that it happened. No roster, type, options or actor.
    const [left] = await sql`select to_jsonb(c) - 'created_at' - 'updated_at' - 'game_deleted_at' - 'revision' as row, c.game_deleted_at from challenges c where id = ${made.id}`;
    expect(left.row).toEqual({ id: made.id, created_by: host.id, create_request_id: requestId, game_type: null, options: null, rematch_of: null, rematch_source: null, state: 'started', game_id: null, closed_by: null });
    expect(left.game_deleted_at).toBeInstanceOf(Date);
    expect(await sql`select count(*)::int as n from challenge_seats where challenge_id = ${made.id}`).toEqual([{ n: 0 }]);
  });

  it('keeps only the hash of its link: answering it says "deleted", looking at it says nothing', async () => {
    const [host, friend, outsider] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Outsider')];
    const invited = `kari.${randomUUID().slice(0, 8)}@example.test`;
    const made = await challenge(host, { friendEmail: invited });
    const token = made.link!.token;
    const accepted = await post(friend, `/challenges/link/accept${C}`, { token });
    await finishAndDelete(host, accepted.body.game.id);

    for (const player of [friend, outsider, host]) {
      for (const step of ['accept', 'decline']) expect(await post(player, `/challenges/link/${step}${C}`, { token })).toEqual(GONE);
    }
    // A preview cannot be told from a link that never existed, signed in or not.
    const unknown = await post(undefined, `/challenges/link/preview${C}`, { token: 'B'.repeat(43) });
    for (const viewer of [undefined, friend, outsider, host]) expect(await post(viewer, `/challenges/link/preview${C}`, { token })).toEqual(unknown);
    expect(await post(host, `/challenges${C}`, { requestId: made.requestId, friendEmail: invited })).toEqual(GONE);
    const [link] = await sql`select invited_email, claimed_by, claimed_at, octet_length(token_hash) as bytes from challenge_links where challenge_id = ${made.challenge.id}`;
    expect(link).toEqual({ invited_email: null, claimed_by: null, claimed_at: null, bytes: 32 });
    expect(JSON.stringify(await sql`select to_jsonb(c) as row from challenges c where id = ${made.challenge.id}`)).not.toContain('example.test');
  });
});
