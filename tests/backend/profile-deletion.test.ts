// Deleting a profile (#137), against the real local backend: the preview, the typed-email
// confirmation, what the deletion does to games, tables, waiting games and challenges, what is
// removed and what the other players keep, other players' invitations to the deleted address
// and their retries, and recovery after a lost answer. Orderings of concurrent requests are in
// profile-deletion-races.test.ts.
import { afterAll, describe, expect, it } from 'vitest';
import { resign as resignChess } from './client';
import { C, challenge } from './challenge-kit';
import {
  act, anotherDevice, call, connect, deleteProfile, deletion, everywhere, fingerprint, gameOf, get, legacyGame, N, newPlayer, post, preview,
  randomUUID, sql, yatzyTable, type TestPlayer,
} from './profile-kit'; // prettier-ignore

afterAll(() => sql.end());

const DELETED = { displayName: 'Deleted player', deleted: true };
const tokenHash = async (table: 'game_invitations' | 'challenge_links', id: string) =>
  (await sql`select encode(token_hash, 'hex') as hash from ${sql(table)} where ${sql(table === 'game_invitations' ? 'game_id' : 'challenge_id')} = ${id}`)[0].hash as string;

describe('the contract and the preview', () => {
  it('says the backend offers profile deletion, and previews only for the signed-in player', async () => {
    expect((await call('GET', '/contract')).body.contract).toMatchObject({ level: 3, profileDeletion: true });
    expect((await call('GET', `/profile/deletion${N}`)).status).toBe(401);
    expect((await call('POST', `/profile/deletion${N}`, { body: { requestId: randomUUID(), email: 'x@example.test', impactToken: 'x' } })).status).toBe(401);
  });

  it('lists what would happen, by kind, and changes nothing', async () => {
    const arne = await newPlayer('Arne');
    const [harald, ingrid, william, sigrid] = [await newPlayer('Harald'), await newPlayer('Ingrid'), await newPlayer('William'), await newPlayer('Sigrid')];
    for (const friend of [harald, ingrid, william, sigrid]) await connect(arne, friend);
    await connect(harald, ingrid);
    const chess = await legacyGame(arne, harald);
    const fischer = await legacyGame(ingrid, arne, 'chess960');
    const three = await yatzyTable(arne, [harald, ingrid]);
    const two = await yatzyTable(william, [arne], 'forced');
    const left = await yatzyTable(arne, [harald, sigrid]);
    await act(arne, left.id, 0, { type: 'resign' });
    const waiting = await post(arne, `/games${N}`, { friendEmail: 'nobody-yet@example.test', requestId: randomUUID() });
    const hosted = await challenge(arne, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    await post(harald, `/challenges/${hosted.challenge.id}/accept${C}`);
    const invited = await challenge(harald, { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id, ingrid.id] });
    await post(ingrid, `/challenges/${invited.challenge.id}/accept${C}`);
    const finished = await legacyGame(arne, sigrid);
    await resignChess(sigrid, finished.id, finished.revision);
    await post(arne, '/friend-invitations', { requestId: randomUUID() });
    await anotherDevice(arne);

    const before = await fingerprint([arne.id, harald.id, ingrid.id, william.id, sigrid.id]);
    const { impact, impactToken, irreversible } = await preview(arne);
    expect(irreversible).toBe(true);
    expect(impactToken).toMatch(/^[0-9a-f]{64}$/);
    const byId = <T extends { gameId: string }>(list: T[]) => [...list].sort((a, b) => a.gameId.localeCompare(b.gameId));
    expect(byId(impact.resigns)).toEqual(
      byId([
        { gameId: chess.id, type: 'chess', opponent: { displayName: harald.name } },
        { gameId: fischer.id, type: 'chess960', opponent: { displayName: ingrid.name } },
      ]),
    );
    // The table already resigned from is not there at all.
    expect(byId(impact.leavesTables)).toEqual(
      byId([
        { gameId: three.id, type: 'yatzy', mode: 'free', others: [{ displayName: harald.name }, { displayName: ingrid.name }], effect: 'others_play_on', winner: null, winners: null },
        { gameId: two.id, type: 'yatzy', mode: 'forced', others: [{ displayName: william.name }], effect: 'last_player_wins', winner: { displayName: william.name }, winners: [{ displayName: william.name }] },
      ]),
    );
    expect(impact.cancelsWaitingGames).toEqual([{ gameId: waiting.body.game.id, type: 'chess' }]);
    const challenges = [...impact.cancelsChallenges].sort((a: { role: string }, b: { role: string }) => b.role.localeCompare(a.role));
    expect(challenges).toEqual([
      { challengeId: hosted.challenge.id, type: 'yatzy', role: 'host', told: [{ displayName: harald.name }] },
      { challengeId: invited.challenge.id, type: 'yatzy', role: 'guest', told: [{ displayName: harald.name }, { displayName: ingrid.name }] },
    ]);
    expect(impact.keeps).toEqual({ finishedGames: 1 });
    expect(impact.removes).toEqual({ connections: 4, friendInvitations: 1, devices: 2 });
    // Asked again: the same, and the same token. Nothing was written.
    expect(await preview(arne)).toEqual({ impact, impactToken, irreversible });
    expect(await fingerprint([arne.id, harald.id, ingrid.id, william.id, sigrid.id])).toEqual(before);
    // No emails, credentials or IDs of other players in it.
    const text = JSON.stringify(impact);
    for (const other of [harald, ingrid, william, sigrid]) {
      expect(text).not.toContain(other.email);
      expect(text).not.toContain(other.id);
    }
  });
});

describe('the confirmation', () => {
  it('needs the player’s own email, typed, and refuses anything else before writing', async () => {
    const arne = await newPlayer('Arne');
    const other = await newPlayer('Harald');
    const before = await fingerprint([arne.id]);
    for (const [email, code] of [[undefined, 'email_required'], ['', 'email_required'], ['   ', 'email_required'], [42, 'email_required'], [other.email, 'email_mismatch'], [`x${arne.email}`, 'email_mismatch']] as const) {
      const refused = await post(arne, `/profile/deletion${N}`, await deletion(arne, { email }));
      expect(refused.status, String(email)).toBe(422);
      expect(refused.body.error.code, String(email)).toBe(code);
    }
    expect((await post(arne, `/profile/deletion${N}`, await deletion(arne, { requestId: 'nope' }))).status).toBe(400);
    expect((await post(arne, `/profile/deletion${N}`, await deletion(arne, { impactToken: undefined }))).status).toBe(400);
    expect(await fingerprint([arne.id])).toEqual(before);
    expect((await get(arne, '/me')).status).toBe(200);
  });

  it('accepts the email in another case and with spaces around it, as the address is compared everywhere', async () => {
    const arne = await newPlayer('Arne');
    const answer = await post(arne, `/profile/deletion${N}`, await deletion(arne, { email: `  ${arne.email.toUpperCase()} ` }));
    expect(answer).toMatchObject({ status: 200, body: { deleted: true } });
  });

  it('refuses a confirmation of something else than what would now happen, with what would, and writes nothing', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    await connect(arne, harald);
    const confirmed = await deletion(arne);
    // A challenge arrives after the player looked.
    const arrived = await challenge(harald, { friendPlayerId: arne.id });
    const before = await fingerprint([arne.id, harald.id]);
    const refused = await post(arne, `/profile/deletion${N}`, confirmed);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('impact_changed');
    expect(refused.body.error.deletion.impact.cancelsChallenges).toEqual([
      { challengeId: arrived.challenge.id, type: 'chess', role: 'guest', told: [{ displayName: harald.name }] },
    ]);
    expect(await fingerprint([arne.id, harald.id])).toEqual(before);
    expect((await get(harald, `/challenges/${arrived.challenge.id}${C}`)).body.challenge.state).toBe('pending');
    // A smaller impact is refused as well: the player confirms what will happen.
    const again = { ...confirmed, requestId: randomUUID(), impactToken: refused.body.error.deletion.impactToken };
    await post(harald, `/challenges/${arrived.challenge.id}/cancel${C}`);
    expect((await post(arne, `/profile/deletion${N}`, again)).body.error.code).toBe('impact_changed');
    // Someone else to be told is a change too (review of 603344f): as a guest at a table for
    // three, the player looked while only the host would get a notice; then the other guest accepted.
    const ingrid = await newPlayer('Ingrid');
    for (const friend of [arne, ingrid]) await connect(harald, friend);
    const forThree = await challenge(harald, { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id, ingrid.id] });
    const looked = await deletion(arne);
    expect((await preview(arne)).impact.cancelsChallenges).toEqual([
      { challengeId: forThree.challenge.id, type: 'yatzy', role: 'guest', told: [{ displayName: harald.name }] },
    ]);
    expect((await post(ingrid, `/challenges/${forThree.challenge.id}/accept${C}`)).body).toMatchObject({ challenge: { state: 'pending' }, game: null });
    const untold = await fingerprint([arne.id, harald.id, ingrid.id]);
    const changed = await post(arne, `/profile/deletion${N}`, looked);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('impact_changed');
    expect(changed.body.error.deletion.impactToken).not.toBe(looked.impactToken);
    expect(changed.body.error.deletion.impact.cancelsChallenges).toEqual([
      { challengeId: forThree.challenge.id, type: 'yatzy', role: 'guest', told: [{ displayName: harald.name }, { displayName: ingrid.name }] },
    ]);
    expect(await fingerprint([arne.id, harald.id, ingrid.id])).toEqual(untold);
    expect((await get(ingrid, `/notices${C}`)).body.notices).toEqual([]);
    await post(harald, `/challenges/${forThree.challenge.id}/cancel${C}`);
    // A move in a game is not a change of impact.
    const game = await legacyGame(arne, harald);
    const withGame = await deletion(arne);
    expect((await act(arne, game.id, game.revision, { type: 'move', from: 'e2', to: 'e4' })).status).toBe(200);
    expect(await post(arne, `/profile/deletion${N}`, withGame)).toMatchObject({ status: 200, body: { deleted: true } });
  });
});

describe('what the deletion does to games', () => {
  it('resigns active chess and Fischer Random games: the opponent wins by resignation and keeps the game', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const asWhite = await legacyGame(arne, harald);
    await act(arne, asWhite.id, asWhite.revision, { type: 'move', from: 'e2', to: 'e4' });
    const asBlack = await legacyGame(harald, arne, 'chess960');
    await deleteProfile(arne);

    const first = await gameOf(harald, asWhite.id);
    expect(first).toMatchObject({ status: 'finished', result: 'black', termination: 'resignation', revision: asWhite.revision + 2, yourSeat: 'black' });
    expect(first.players.white).toEqual({ id: arne.id, ...DELETED });
    expect(first.players.black).toEqual({ id: harald.id, displayName: harald.name });
    expect(first.chess.moves).toEqual(['e2e4']);
    expect(await gameOf(harald, asBlack.id)).toMatchObject({ status: 'finished', result: 'white', termination: 'resignation' });
    const actions = await sql`select kind, move, player_id from game_actions where game_id = ${asWhite.id} order by revision`;
    expect(actions.map((a) => [a.kind, a.move, a.player_id])).toEqual([['move', 'e2e4', arne.id], ['resign', null, arne.id]]);

    // In Harald's history: two wins, against a player with no name of theirs.
    const history = (await get(harald, `/history${N}`)).body.history as { gameType: string; opponent: unknown; wins: number; losses: number }[];
    expect(history.map((h) => [h.gameType, h.opponent, h.wins, h.losses]).sort()).toEqual([
      ['chess', { id: arne.id, ...DELETED }, 1, 0],
      ['chess960', { id: arne.id, ...DELETED }, 1, 0],
    ]);
    // He can still delete a finished game, by the usual rules.
    const asked = await get(harald, `/games/${asWhite.id}/deletion${N}`);
    expect(asked.body.deletion.removesFromPlayWith).toEqual([]);
    expect((await call('DELETE', `/games/${asWhite.id}${N}&warned=`, { credential: harald.credential })).status).toBe(200);
    expect((await gameOf(harald, asBlack.id)).status).toBe('finished');
  });

  it('leaves Yatzy tables by the resignation rule: the others play on, the last one wins, and seats are told apart', async () => {
    const arne = await newPlayer('Arne');
    const [harald, ingrid, william] = [await newPlayer('Harald'), await newPlayer('Ingrid'), await newPlayer('William')];
    for (const friend of [harald, ingrid, william]) await connect(arne, friend);
    await connect(harald, ingrid);
    const three = await yatzyTable(harald, [arne, ingrid]);
    await act(harald, three.id, 0, { type: 'throw', keep: [] });
    const two = await yatzyTable(arne, [william], 'forced');
    await deleteProfile(arne);

    const going = await gameOf(harald, three.id);
    expect(going).toMatchObject({ status: 'active', schemaVersion: 2, turn: 'p1', revision: 2 });
    expect(going.yatzy).toMatchObject({ resigned: ['p2'], endedBy: null });
    expect(going.yatzy.turn.throws).toBe(1); // Harald's turn in progress is his, untouched
    expect(going.players.p2).toEqual({ id: arne.id, displayName: 'Deleted player (seat 2)', deleted: true });
    expect((await act(harald, three.id, 2, { type: 'score', row: 'chance' })).body.game.turn).toBe('p3');

    const ended = await gameOf(william, two.id);
    expect(ended).toMatchObject({ status: 'finished', result: 'scored', termination: 'resignation' });
    expect(ended.yatzy).toMatchObject({ winners: ['p2'], resigned: ['p1'], endedBy: 'resignation' });
    expect(ended.players.p1.displayName).toBe('Deleted player (seat 1)');

    // Ingrid deletes too: two deleted players at one table, each with their own label, no old name.
    await deleteProfile(ingrid);
    const after = await gameOf(harald, three.id);
    expect(after).toMatchObject({ status: 'finished', termination: 'resignation', yatzy: { winners: ['p1'], resigned: ['p2', 'p3'] } });
    expect([after.players.p2.displayName, after.players.p3.displayName]).toEqual(['Deleted player (seat 2)', 'Deleted player (seat 3)']);
    expect(JSON.stringify(after)).not.toContain(arne.name);
    expect(JSON.stringify(after)).not.toContain(ingrid.name);
  });

  it('does not resign a second time from a table the player had already resigned from', async () => {
    const arne = await newPlayer('Arne');
    const [harald, ingrid] = [await newPlayer('Harald'), await newPlayer('Ingrid')];
    for (const friend of [harald, ingrid]) await connect(arne, friend);
    const table = await yatzyTable(arne, [harald, ingrid]);
    await act(arne, table.id, 0, { type: 'throw', keep: [] });
    await act(arne, table.id, 1, { type: 'score', row: 'chance' });
    await act(arne, table.id, 2, { type: 'resign' });
    const [before] = await sql`select md5(g::text) as game, (select count(*)::int from game_actions a where a.game_id = g.id) as actions from games g where g.id = ${table.id}`;
    expect((await preview(arne)).impact.leavesTables).toEqual([]);
    await deleteProfile(arne);
    const [after] = await sql`select md5(g::text) as game, (select count(*)::int from game_actions a where a.game_id = g.id) as actions from games g where g.id = ${table.id}`;
    expect(after).toEqual(before);
    // The others continue, with the earlier scores and resignation as they were.
    const going = await gameOf(harald, table.id);
    expect(going).toMatchObject({ status: 'active', turn: 'p2', yatzy: { resigned: ['p1'] } });
    expect(going.yatzy.players[0].scores.chance).toBeGreaterThan(0);
    expect((await act(harald, table.id, 3, { type: 'throw', keep: [] })).status).toBe(200);
  });

  it('removes a waiting game nobody joined, with no result; its link is dead', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const waiting = await post(arne, `/games${N}`, { friendEmail: harald.email, requestId: randomUUID() });
    await act(arne, waiting.body.game.id, 0, { type: 'move', from: 'e2', to: 'e4' });
    await deleteProfile(arne);
    expect(await sql`select 1 from games where id = ${waiting.body.game.id}`).toHaveLength(0);
    expect((await post(harald, `/invitations/redeem${N}`, { token: waiting.body.invitation.token })).status).toBe(404);
    expect((await get(harald, `/history${N}`)).body.history).toEqual([]);
    expect(await everywhere(harald.email)).toEqual(['player_contacts']);
  });
});

describe('what the deletion does to pending challenges', () => {
  it('cancels the player’s own and declines those of others, with the usual notices under no name of theirs', async () => {
    const arne = await newPlayer('Arne');
    const [harald, ingrid] = [await newPlayer('Harald'), await newPlayer('Ingrid')];
    for (const friend of [harald, ingrid]) await connect(arne, friend);
    await connect(harald, ingrid);
    const hosted = await challenge(arne, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    await post(harald, `/challenges/${hosted.challenge.id}/accept${C}`);
    const invited = await challenge(ingrid, { type: 'yatzy', mode: 'forced', friendPlayerIds: [arne.id, harald.id] });
    await post(arne, `/challenges/${invited.challenge.id}/accept${C}`); // accepted guests may still leave
    const byLink = await challenge(arne, { friendEmail: 'someone-new@example.test' });
    await deleteProfile(arne);

    expect((await sql`select state, closed_by from challenges where id = ${hosted.challenge.id}`)[0]).toMatchObject({ state: 'cancelled', closed_by: arne.id });
    expect((await sql`select state from challenges where id = ${invited.challenge.id}`)[0].state).toBe('declined');
    expect((await sql`select state from challenges where id = ${byLink.challenge.id}`)[0].state).toBe('cancelled');
    for (const player of [harald, ingrid]) expect((await get(player, `/challenges${C}`)).body).toMatchObject({ incoming: [], outgoing: [] });
    expect(await sql`select 1 from games where created_by = ${arne.id}`).toHaveLength(0);

    // Harald had accepted Arne's: told it was cancelled. He had not answered Ingrid's: not told.
    const haralds = (await get(harald, `/notices${C}`)).body.notices;
    expect(haralds).toMatchObject([{ kind: 'challenge_cancelled', challengeId: hosted.challenge.id, actor: { displayName: 'Deleted player' }, reason: null }]);
    // Ingrid hosted the other: told it was declined, without a reason.
    const ingrids = (await get(ingrid, `/notices${C}`)).body.notices;
    expect(ingrids).toMatchObject([{ kind: 'challenge_declined', challengeId: invited.challenge.id, actor: { displayName: 'Deleted player' }, reason: null }]);
    expect(JSON.stringify([haralds, ingrids])).not.toContain(arne.name);
    // The link of the player's own challenge is closed, and its typed address is not kept.
    expect((await post(harald, `/challenges/link/preview${C}`, { token: byLink.link!.token })).status).toBe(404);
    expect(await everywhere('someone-new@example.test')).toEqual([]);
  });
});

describe('what is removed, and what a deleted player is afterwards', () => {
  it('signs out every device, frees the email and the name, and leaves no trace of either', async () => {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const phone = await anotherDevice(arne);
    const harald = await newPlayer('Harald');
    const bystanders = [await newPlayer('Ingrid'), await newPlayer('William')];
    await legacyGame(bystanders[0], bystanders[1]);
    await connect(bystanders[0], bystanders[1]);
    await connect(arne, harald);
    await connect(arne, bystanders[0]);
    const game = await legacyGame(arne, harald);
    await resignChess(harald, game.id, game.revision);
    await post(arne, '/friend-invitations', { requestId: randomUUID() });
    const untouched = await fingerprint(bystanders.map((b) => b.id));

    await deleteProfile(tablet);
    for (const device of [arne, tablet, phone]) {
      for (const path of ['/me', `/games${N}`, `/history${N}`, '/opponents', `/challenges${C}`, `/profile/deletion${N}`]) {
        expect((await get(device, path)).status, path).toBe(401);
      }
      expect((await post(device, `/games${N}`, { friendEmail: 'x@example.test' })).status).toBe(401);
    }
    // Stored: an anonymous row under the same ID, and nothing that identified the player.
    const [row] = await sql`select display_name, deleted_at from players where id = ${arne.id}`;
    expect(row.display_name).toMatch(/^Deleted player [0-9a-f]{12}$/);
    expect(row.deleted_at).not.toBeNull();
    expect(await everywhere(arne.email)).toEqual([]);
    expect(await everywhere(arne.name)).toEqual([]);
    for (const table of ['player_contacts', 'player_credentials', 'friend_invitations', 'player_notices'] as const) {
      expect(await sql`select 1 from ${sql(table)} t where position(${arne.id} in t::text) > 0`, table).toHaveLength(0);
    }
    expect(await sql`select 1 from player_connections where player_low = ${arne.id} or player_high = ${arne.id}`).toHaveLength(0);
    // Unrelated players, their game and their connection: byte for byte as before.
    expect(await fingerprint(bystanders.map((b) => b.id))).toEqual(untouched);

    // Nobody can find, pick, invite, seat, challenge or rematch them.
    expect((await get(harald, '/opponents?friends=1')).body.opponents).toEqual([]);
    for (const body of [{ friendPlayerId: arne.id }, { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id] }]) {
      for (const path of [`/games${N}`, `/challenges${C}`]) {
        const refused = await post(harald, path, { requestId: randomUUID(), ...body });
        expect(refused.status, path).toBe(404);
        expect(refused.body.error.code).toBe('opponent_not_found');
      }
    }
    for (const path of [`/games/${game.id}/rematch${N}`, `/challenges${C}`]) {
      const refused = await post(harald, path, path.includes('rematch') ? undefined : { requestId: randomUUID(), rematchOf: game.id });
      expect(refused.status, path).toBe(404);
      expect(refused.body.error.code, path).toBe('opponent_not_found');
    }
    expect(await sql`select 1 from games where rematch_of = ${game.id}`).toHaveLength(0);
    expect(await sql`select 1 from challenges where rematch_of = ${game.id}`).toHaveLength(0);
    // Harald keeps the finished game.
    expect((await gameOf(harald, game.id)).players.white).toEqual({ id: arne.id, ...DELETED });

    // The same email, later: a new player, with nothing of the old one.
    const again = await call('POST', '/players', { body: { email: arne.email } });
    expect(again.status).toBe(404); // an unknown address: a name is asked for, as on a first visit
    const fresh = await call('POST', '/players', { body: { email: arne.email, displayName: arne.name } });
    expect(fresh.status).toBe(201); // and the old name is free
    expect(fresh.body.player.id).not.toBe(arne.id);
    const reborn = { ...arne, id: fresh.body.player.id as string, credential: fresh.body.deviceCredential as string };
    expect((await get(reborn, `/games${N}`)).body.games).toEqual([]);
    expect((await get(reborn, `/history${N}`)).body.history).toEqual([]);
    expect((await get(reborn, '/opponents?friends=1')).body.opponents).toEqual([]);
    expect((await gameOf(reborn, game.id))).toBeUndefined();
    expect((await gameOf(harald, game.id)).players.white).toEqual({ id: arne.id, ...DELETED });
  });

  it('never lets a live player be called what a deleted one is shown as', async () => {
    for (const name of ['Deleted player', 'deleted PLAYER 12', '  Deleted player (seat 2)']) {
      const refused = await call('POST', '/players', { body: { email: `d-${randomUUID()}@example.test`, displayName: name } });
      expect(refused.status, name).toBe(409);
      expect(refused.body.error.code).toBe('name_taken');
    }
    expect((await call('POST', '/players', { body: { email: `d-${randomUUID()}@example.test`, displayName: `Undeleted ${randomUUID().slice(0, 8)}` } })).status).toBe(201);
  });

  it('a seat that survives authorizes nobody: the old ID is a stranger’s business', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const game = await legacyGame(arne, harald);
    await deleteProfile(arne);
    const stranger = await newPlayer('Stranger');
    expect((await get(stranger, `/games/${game.id}${N}`)).status).toBe(404);
    expect((await call('DELETE', `/games/${game.id}${N}&warned=`, { credential: stranger.credential })).status).toBe(404);
    expect((await call('GET', `/games/${game.id}${N}`, { credential: 'A'.repeat(43) })).status).toBe(401);
    expect((await gameOf(harald, game.id)).status).toBe('finished');
  });
});

describe('other players’ invitations to the deleted address', () => {
  /** Harald invites Arne's address in every way, in several states; Ingrid invites someone else. */
  async function invitations() {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const ingrid = await newPlayer('Ingrid');
    const shouted = arne.email.toUpperCase();
    const legacy = { requestId: randomUUID(), friendEmail: ` ${shouted} `, type: 'chess' };
    const waiting = await post(harald, `/games${N}`, legacy);
    const link = { type: 'chess960', friendEmail: arne.email };
    const open = await challenge(harald, link);
    const closed = await challenge(harald, { friendEmail: arne.email });
    await post(harald, `/challenges/${closed.challenge.id}/cancel${C}`);
    const joined = await legacyGame(harald, arne); // redeemed by Arne: the row still holds the address
    const unrelated = await challenge(ingrid, { friendEmail: 'someone-else@example.test' });
    return { arne, harald, ingrid, legacy, waiting: waiting.body, link, open, closed, joined, unrelated };
  }

  it('lose the address, in every state and spelling, and nothing else; creators are told so and links still work', async () => {
    const { arne, harald, ingrid, waiting, open, closed, joined, unrelated } = await invitations();
    const hashes = { waiting: await tokenHash('game_invitations', waiting.game.id), open: await tokenHash('challenge_links', open.challenge.id) };
    expect((await get(harald, `/games/${waiting.game.id}/invitation${N}`)).body.invitation.invitedEmail).toBe(arne.email);
    expect((await get(harald, `/challenges/${open.challenge.id}${C}`)).body.challenge.invitedEmail).toBe(arne.email);
    await deleteProfile(arne);

    expect(await everywhere(arne.email)).toEqual([]);
    expect(await sql`select game_id from game_invitations where recipient_removed_at is not null and game_id = any(${[waiting.game.id, joined.id]}::uuid[])`).toHaveLength(2);
    expect(await sql`select 1 from challenge_links where recipient_removed_at is not null and challenge_id = any(${[open.challenge.id, closed.challenge.id]}::uuid[])`).toHaveLength(2);
    // Tokens, seats and states are as they were.
    expect(await tokenHash('game_invitations', waiting.game.id)).toBe(hashes.waiting);
    expect(await tokenHash('challenge_links', open.challenge.id)).toBe(hashes.open);
    // Someone else's invitation to someone else: untouched.
    expect((await get(ingrid, `/challenges/${unrelated.challenge.id}${C}`)).body.challenge).toMatchObject({ invitedEmail: 'someone-else@example.test' });
    expect((await get(ingrid, `/challenges/${unrelated.challenge.id}${C}`)).body.challenge).not.toHaveProperty('recipientRemoved');

    // The creator's views say that no address is stored, and show none.
    const challengeView = (await get(harald, `/challenges/${open.challenge.id}${C}`)).body.challenge;
    expect(challengeView).toMatchObject({ state: 'pending', recipientRemoved: true });
    expect(challengeView).not.toHaveProperty('invitedEmail');
    const listed = (await get(harald, `/challenges${C}`)).body.outgoing;
    expect(listed).toMatchObject([{ id: open.challenge.id, recipientRemoved: true }]);
    const legacyRead = await get(harald, `/games/${waiting.game.id}/invitation${N}`);
    expect(legacyRead.status).toBe(409);
    expect(legacyRead.body.error).toMatchObject({ code: 'invitation_recipient_removed', recipientRemoved: true, gameId: waiting.game.id });
    expect((await gameOf(harald, waiting.game.id)).status).toBe('waiting');

    // The links work for whoever holds them: a new player with the same address, and anyone else.
    const reborn = await call('POST', '/players', { body: { email: arne.email, displayName: `New-${randomUUID().slice(0, 12)}` } });
    const newcomer: TestPlayer = { id: reborn.body.player.id, name: reborn.body.player.displayName, email: arne.email, credential: reborn.body.deviceCredential };
    expect((await post(newcomer, `/invitations/redeem${N}`, { token: waiting.invitation.token })).body.game).toMatchObject({ status: 'active' });
    const friend = await newPlayer('William');
    expect((await post(friend, `/challenges/link/accept${C}`, { token: open.link!.token })).body.game).toMatchObject({ status: 'active' });
  });

  it('a creation retry is answered invitation_recipient_removed: nothing created, nothing rotated, no address compared', async () => {
    const { arne, harald, legacy, waiting, link, open } = await invitations();
    await deleteProfile(arne);
    const counts = async () =>
      // Harald's own only: other test files write to the same database at the same time.
      (await sql`select (select count(*)::int from games where created_by = ${harald.id}) as games,
                        (select count(*)::int from challenges where created_by = ${harald.id}) as challenges,
                        (select count(*)::int from game_invitations i join games g on g.id = i.game_id where g.created_by = ${harald.id}) as invitations,
                        (select count(*)::int from challenge_links l join challenges c on c.id = l.challenge_id where c.created_by = ${harald.id}) as links`)[0];
    const before = { counts: await counts(), legacy: await tokenHash('game_invitations', waiting.game.id), link: await tokenHash('challenge_links', open.challenge.id) };

    // With the original address, and with a different one: the same answer for both.
    for (const friendEmail of [legacy.friendEmail, arne.email, 'another-address@example.test']) {
      const game = await post(harald, `/games${N}`, { ...legacy, friendEmail });
      expect(game.status, friendEmail).toBe(409);
      expect(game.body.error).toMatchObject({ code: 'invitation_recipient_removed', game: { id: waiting.game.id, status: 'waiting' } });
      expect(game.body.error.message).toBe('The address for this invitation is no longer stored. The game is still there: open it to copy its link or to make a new one.');
      const made = await post(harald, `/challenges${C}`, { requestId: open.requestId, ...link, friendEmail });
      expect(made.status, friendEmail).toBe(409);
      expect(made.body.error).toMatchObject({ code: 'invitation_recipient_removed', challenge: { id: open.challenge.id, state: 'pending', recipientRemoved: true } });
      for (const answer of [game, made]) {
        const text = JSON.stringify(answer.body);
        expect(text).not.toContain('token');
        expect(text).not.toContain(arne.email);
        expect(text).not.toContain('another-address');
        expect(answer.body).not.toHaveProperty('duplicate');
      }
    }
    // Another type or kind under the same ID is a different request, as always.
    expect((await post(harald, `/games${N}`, { ...legacy, type: 'chess960' })).body.error.code).toBe('request_id_reused');
    expect((await post(harald, `/challenges${C}`, { requestId: open.requestId, type: 'chess', friendEmail: arne.email })).body.error.code).toBe('request_id_reused');
    expect((await post(harald, `/challenges${C}`, { requestId: open.requestId, type: 'chess960', friendPlayerId: arne.id })).body.error.code).toBe('request_id_reused');

    expect({ counts: await counts(), legacy: await tokenHash('game_invitations', waiting.game.id), link: await tokenHash('challenge_links', open.challenge.id) }).toEqual(before);
    // The links issued before still work.
    expect((await post(harald, `/challenges/link/preview${C}`, { token: open.link!.token })).body.challenge.state).toBe('own');
    const friend = await newPlayer('William');
    expect((await post(friend, `/challenges/link/preview${C}`, { token: open.link!.token })).body.challenge.state).toBe('open');
    expect(await everywhere('another-address@example.test')).toEqual([]);
  });

  it('a new link is made only by asking: renewal replaces the link, stores no address and keeps the flag', async () => {
    const { arne, harald, waiting, open } = await invitations();
    await deleteProfile(arne);
    const friend = await newPlayer('William');

    const renewedGame = await post(harald, `/games/${waiting.game.id}/invitation${N}`);
    expect(renewedGame.status).toBe(200);
    expect((await post(friend, `/invitations/redeem${N}`, { token: waiting.invitation.token })).status).toBe(404); // the old link is dead
    expect((await sql`select invited_email, recipient_removed_at from game_invitations where game_id = ${waiting.game.id}`)[0]).toMatchObject({ invited_email: '' });
    expect((await get(harald, `/games/${waiting.game.id}/invitation${N}`)).body.error.code).toBe('invitation_recipient_removed');

    const renewed = await post(harald, `/challenges/${open.challenge.id}/link${C}`);
    expect(renewed.status).toBe(200);
    expect(renewed.body.challenge).toMatchObject({ id: open.challenge.id, state: 'pending', recipientRemoved: true });
    expect(renewed.body.link.token).not.toBe(open.link!.token);
    expect((await post(friend, `/challenges/link/accept${C}`, { token: open.link!.token })).status).toBe(404);
    expect((await sql`select invited_email, recipient_removed_at is not null as flagged from challenge_links where challenge_id = ${open.challenge.id}`)[0]).toEqual({ invited_email: null, flagged: true });
    expect((await post(friend, `/challenges/link/accept${C}`, { token: renewed.body.link.token })).body.game).toMatchObject({ status: 'active' });
    expect((await post(friend, `/invitations/redeem${N}`, { token: renewedGame.body.invitation.token })).body.game).toMatchObject({ status: 'active' });
    expect(await everywhere(arne.email)).toEqual([]);
  });

  it('after someone else has joined through the link, a retry still gets that answer, with the started game', async () => {
    const { arne, harald, legacy, waiting, link, open } = await invitations();
    await deleteProfile(arne);
    const friend = await newPlayer('William');
    expect((await post(friend, `/invitations/redeem${N}`, { token: waiting.invitation.token })).status).toBe(200);
    expect((await post(friend, `/challenges/link/accept${C}`, { token: open.link!.token })).status).toBe(200);
    const games = async () => (await sql`select count(*)::int as n from games where created_by = ${harald.id}`)[0].n;
    const before = await games();

    const game = await post(harald, `/games${N}`, legacy);
    expect(game.status).toBe(409);
    expect(game.body.error).toMatchObject({ code: 'invitation_recipient_removed', game: { id: waiting.game.id, status: 'active' } });
    const made = await post(harald, `/challenges${C}`, { requestId: open.requestId, ...link });
    expect(made.status).toBe(409);
    expect(made.body.error).toMatchObject({ code: 'invitation_recipient_removed', challenge: { id: open.challenge.id, state: 'started' } });
    expect(await games()).toBe(before);
  });

  it('once such an invitation is closed or its game deleted, a retry answers as it always did for that state', async () => {
    const { arne, harald, closed } = await invitations();
    await deleteProfile(arne);
    const retried = await post(harald, `/challenges${C}`, { requestId: closed.requestId, friendEmail: arne.email });
    expect(retried.status).toBe(410);
    expect(retried.body.error.code).toBe('challenge_closed');
  });
});

describe('a new link for a pending challenge (POST /challenges/:id/link)', () => {
  it('is for the host of a pending challenge sent by link, while nobody has answered through it', async () => {
    const harald = await newPlayer('Harald');
    const [ingrid, william] = [await newPlayer('Ingrid'), await newPlayer('William')];
    await connect(harald, ingrid);
    const made = await challenge(harald, { friendEmail: 'a-friend@example.test' });
    const byName = await challenge(harald, { friendPlayerId: ingrid.id });

    expect((await post(undefined, `/challenges/${made.challenge.id}/link${C}`)).status).toBe(401);
    expect((await post(ingrid, `/challenges/${made.challenge.id}/link${C}`)).status).toBe(404); // not hers to see
    expect((await post(ingrid, `/challenges/${byName.challenge.id}/link${C}`)).body.error.code).toBe('not_host');
    expect((await post(harald, `/challenges/${byName.challenge.id}/link${C}`)).body.error.code).toBe('no_link');
    expect((await post(harald, `/challenges/${randomUUID()}/link${C}`)).status).toBe(404);
    expect((await post(harald, `/challenges/${made.challenge.id}/link?types=chess`)).status).toBe(422); // a client from before challenges

    const renewed = await post(harald, `/challenges/${made.challenge.id}/link${C}`);
    expect(renewed).toMatchObject({ status: 200, body: { challenge: { id: made.challenge.id, state: 'pending', invitedEmail: 'a-friend@example.test' } } });
    expect(renewed.body.challenge).not.toHaveProperty('recipientRemoved');
    expect((await post(william, `/challenges/link/preview${C}`, { token: made.link!.token })).status).toBe(404);
    expect((await post(william, `/challenges/link/preview${C}`, { token: renewed.body.link.token })).body.challenge.state).toBe('open');

    // Declined through the link: answered, so no new link; then closed.
    const second = await challenge(harald, { friendEmail: 'b-friend@example.test' });
    await post(william, `/challenges/link/accept${C}`, { token: renewed.body.link.token });
    const started = await post(harald, `/challenges/${made.challenge.id}/link${C}`);
    expect(started.body.error).toMatchObject({ code: 'challenge_started', game: { status: 'active' } });
    await post(harald, `/challenges/${second.challenge.id}/cancel${C}`);
    expect((await post(harald, `/challenges/${second.challenge.id}/link${C}`)).body.error.code).toBe('challenge_closed');
    expect(await sql`select 1 from challenges where created_by = ${harald.id}`).toHaveLength(3);
  });
});

describe('recovery after a lost answer', () => {
  it('answers a repeat of the request that deleted the profile, on that route only, and lets nobody in', async () => {
    const arne = await newPlayer('Arne');
    const tablet = await anotherDevice(arne);
    const request = await deletion(arne);
    expect(await post(arne, `/profile/deletion${N}`, request)).toMatchObject({ status: 200, body: { deleted: true } });
    // The same request again, even with a wrong email and token: it already happened.
    for (const repeat of [request, { ...request, email: 'wrong@example.test', impactToken: 'x' }, { requestId: request.requestId }]) {
      const again = await post(arne, `/profile/deletion${N}`, repeat);
      expect(again).toMatchObject({ status: 200, body: { deleted: true, duplicate: true } });
    }
    // Nothing else accepts that credential, and no other credential or request ID is recognised.
    for (const path of ['/me', `/games${N}`, `/profile/deletion${N}`, '/opponents']) expect((await get(arne, path)).status, path).toBe(401);
    expect((await post(arne, `/profile/deletion${N}`, { ...request, requestId: randomUUID() })).status).toBe(401);
    expect((await post(tablet, `/profile/deletion${N}`, request)).status).toBe(401);
    expect((await call('POST', `/profile/deletion${N}`, { credential: randomUUID().replaceAll('-', '') + 'unknown-device', body: request })).status).toBe(401);
    // What is stored is a hash of both together: neither the credential nor the request ID.
    const [row] = await sql`select encode(deletion_proof, 'hex') as proof from players where id = ${arne.id}`;
    expect(row.proof).toMatch(/^[0-9a-f]{64}$/);
    expect(await everywhere(arne.credential)).toEqual([]);
    expect(await everywhere(request.requestId)).toEqual([]);
  });

  it('is not honoured after 24 hours: the answer is the same 401 as for any unknown credential, and the proof is cleared', async () => {
    const arne = await newPlayer('Arne');
    const request = await deletion(arne);
    await post(arne, `/profile/deletion${N}`, request);
    await sql`update players set deletion_proof_at = now() - interval '23 hours 59 minutes' where id = ${arne.id}`;
    expect((await post(arne, `/profile/deletion${N}`, request)).body).toEqual({ deleted: true, duplicate: true });
    await sql`update players set deletion_proof_at = now() - interval '24 hours 1 second' where id = ${arne.id}`;
    const late = await post(arne, `/profile/deletion${N}`, request);
    expect(late.status).toBe(401);
    expect(late.body.error).toEqual({ code: 'unauthenticated', message: 'A valid device credential is required.' });
    // That request cleared it.
    expect((await sql`select deletion_proof, deletion_proof_at, deleted_at is not null as deleted from players where id = ${arne.id}`)[0]).toEqual({
      deletion_proof: null,
      deletion_proof_at: null,
      deleted: true,
    });
    // And no sign-up happened by itself: the address belongs to nobody.
    expect(await sql`select 1 from player_contacts where lower(email) = ${arne.email}`).toHaveLength(0);
  });
});
