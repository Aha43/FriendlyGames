// Word duel in the flows every game shares (#176): deleting a profile in each phase, deleting a
// finished game, playing again, notices, and what a site from before Word duel (v0.8.0) is
// answered where it is not simply sent nothing.
import { afterAll, describe, expect, it } from 'vitest';
import {
  act, call, connect, D, get, guess, lock, locked, newDuel, newPlayer, post, randomUUID, sql, startDuel, stored, V08, viewOf,
  type ApiResponse, type TestPlayer,
} from './duel-kit'; // prettier-ignore
import { races, send, type Send } from './race-kit';

afterAll(() => sql.end());
const firstThen = races(sql);
const text = (value: unknown) => JSON.stringify(value);

const preview = async (p: TestPlayer, query = D) => get(p, `/profile/deletion${query}`);
const confirmed = async (p: TestPlayer) => ({ requestId: randomUUID(), email: p.email, impactToken: (await preview(p)).body.deletion.impactToken as string });
const remove = (api: Send, p: TestPlayer, body: Record<string, unknown>, query = D) => api('POST', `/profile/deletion${query}`, { credential: p.credential, body });
const isDeleted = async (p: TestPlayer) => (await sql`select deleted_at is not null as gone from players where id = ${p.id}`)[0].gone as boolean;
const UPDATE = 'This game needs a newer version of FriendlyGames. Reload the page to update.';

describe('deleting a profile during a Word duel', () => {
  it('before both words are locked: no result, no word kept or shown, and the seat becomes anonymous', async () => {
    const duel = await newDuel('no');
    const { host: arne, guest: harald } = duel;
    await lock(arne, duel.id, 'KVIST');
    await lock(harald, (await startDuel(harald, arne)).id, 'MYGGE'); // a second duel, the other way round
    const shown = await preview(harald);
    expect(shown.status).toBe(200);
    expect(shown.body.deletion.impact).toMatchObject({ resigns: [], leavesTables: [], cancelsWaitingGames: [], cancelsChallenges: [] });
    expect(shown.body.deletion.impact.endsDuels).toHaveLength(2);
    expect(shown.body.deletion.impact.endsDuels).toContainEqual({ gameId: duel.id, type: 'wordduel', language: 'no', opponent: { displayName: arne.name }, effect: 'no_result' });
    // What is confirmed names the game and the effect: never a word, a guess or a count.
    expect(text(shown.body)).not.toMatch(/KVIST|MYGGE|guess|"log"|payload/);

    expect((await remove(send, harald, await confirmed(harald))).body).toEqual({ deleted: true });
    expect(await isDeleted(harald)).toBe(true);
    const row = await stored(duel.id);
    expect(row).toMatchObject({ status: 'finished', result: 'none', termination: 'left-setup', revision: 2 });
    expect(row.payload.log).toEqual([{ type: 'word', seat: 0, word: null }, { type: 'leave', seat: 1 }]);
    expect(row.actions.map(({ kind, move, player }) => [kind, move, player])).toEqual([['word', null, arne.id], ['leave', null, harald.id]]);
    // Both words went with the games, the deleted player's own included.
    const [{ n }] = await sql`select count(*)::int as n from games where payload::text ~ 'KVIST|MYGGE'`;
    expect(n).toBe(0);
    const seen = await viewOf(arne, duel.id);
    expect(seen).toMatchObject({ status: 'finished', result: 'none', players: { p2: { displayName: 'Deleted player', deleted: true } }, wordduel: { outcome: { kind: 'none', leftBy: 'opponent' }, you: { word: null } } });
    expect(text(seen)).not.toContain(harald.name);
    const { duels } = (await get(arne, `/history${D}`)).body;
    expect(duels).toMatchObject([{ opponent: { displayName: 'Deleted player', deleted: true }, wins: 0, losses: 0, draws: 0, noResult: 2 }]);
    // The same email later is a new player with none of it.
    const again = await call('POST', '/players', { body: { email: harald.email, displayName: `Harald-${randomUUID().slice(0, 8)}` } });
    expect(again.status).toBe(201);
    expect((await call('GET', `/games${D}`, { credential: again.body.deviceCredential })).body.games).toEqual([]);
    expect((await call('GET', `/history${D}`, { credential: again.body.deviceCredential })).body).toEqual({ history: [], tables: [], duels: [] });
  });

  it('after both words are locked: the opponent wins by forfeit, exactly once, also when the deleted player had finished guessing', async () => {
    const [arne, harald, ingrid] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
    await connect(arne, harald);
    await connect(arne, ingrid);
    const first = await locked(await startDuel(arne, harald), 'PLANT', 'CRANE');
    const second = await locked(await startDuel(ingrid, arne), 'BRICK', 'JUMPY');
    await guess(arne, second.id, 'BRICK'); // Arne has solved this one and waits for Ingrid
    await guess(harald, first.id, 'SLOTH');
    const kept = await locked(await startDuel(arne, harald), 'VIXEN', 'WALTZ');
    await act(harald, kept.id, { type: 'resign' }); // finished already: kept as it is

    const shown = await preview(arne);
    expect(shown.body.deletion.impact.endsDuels).toEqual([first, second].map((d) => ({ gameId: d.id, type: 'wordduel', language: 'en', opponent: { displayName: d === first ? harald.name : ingrid.name }, effect: 'forfeit' })).sort((a, b) => a.gameId.localeCompare(b.gameId)));
    expect(shown.body.deletion.impact.keeps).toEqual({ finishedGames: 1 });
    expect(text(shown.body)).not.toMatch(/PLANT|CRANE|BRICK|JUMPY|SLOTH/);
    const before = await stored(kept.id);
    expect((await remove(send, arne, await confirmed(arne))).body).toEqual({ deleted: true });

    expect(await stored(first.id)).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation' });
    expect(await stored(second.id)).toMatchObject({ status: 'finished', result: 'p1', termination: 'resignation' });
    for (const id of [first.id, second.id]) {
      const resigns = (await stored(id)).actions.filter((entry) => entry.kind === 'resign');
      expect(resigns).toHaveLength(1);
      expect(resigns[0]).toMatchObject({ player: arne.id, move: null });
    }
    // The game Harald now sees: he won, both boards are shown, and the other seat has no name.
    expect(await viewOf(harald, first.id)).toMatchObject({
      result: 'p2', players: { p1: { displayName: 'Deleted player', deleted: true } },
      wordduel: { outcome: { kind: 'forfeit', winner: 'you' }, opponent: { word: 'PLANT', guesses: [] }, you: { word: 'CRANE', guesses: [{ word: 'SLOTH' }] } },
    }); // prettier-ignore
    expect((await viewOf(ingrid, second.id)).wordduel).toMatchObject({ outcome: { kind: 'forfeit', winner: 'you' }, opponent: { word: 'JUMPY', guesses: [{ word: 'BRICK' }] } });
    // The finished one is untouched, to the byte.
    expect((await stored(kept.id)).text).toBe(before.text);
    expect((await get(harald, `/history${D}`)).body.duels).toMatchObject([{ opponent: { deleted: true }, wins: 1, losses: 1 }]);
  });

  it('asks again when the effect has changed since the player looked: a second word locked turns no result into a forfeit', async () => {
    const duel = await newDuel();
    const { host: arne, guest: harald } = duel;
    await lock(arne, duel.id, 'PLANT');
    const looked = await confirmed(arne);
    await lock(harald, duel.id, 'CRANE');
    const refused = await remove(send, arne, looked);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'impact_changed']);
    expect(refused.body.error.deletion.impact.endsDuels).toEqual([{ gameId: duel.id, type: 'wordduel', language: 'en', opponent: { displayName: harald.name }, effect: 'forfeit' }]);
    expect(text(refused.body)).not.toMatch(/PLANT|CRANE/);
    expect(await isDeleted(arne)).toBe(false);
    expect(await stored(duel.id)).toMatchObject({ status: 'active', revision: 2 });
    // The opponent's guesses change nothing the player confirmed: the token they now hold stays good.
    const again = { requestId: randomUUID(), email: arne.email, impactToken: refused.body.error.deletion.impactToken };
    await guess(harald, duel.id, 'SLOTH');
    await guess(harald, duel.id, 'BRICK');
    expect((await preview(arne)).body.deletion.impactToken).toBe(again.impactToken);
    expect((await remove(send, arne, again)).body).toEqual({ deleted: true });
    expect(await stored(duel.id)).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation' });
  });

  it('the second word first, the deletion waiting: nothing is deleted, and the player is shown the forfeit to confirm', async () => {
    const duel = await newDuel();
    await lock(duel.host, duel.id, 'PLANT');
    const looked = await confirmed(duel.host);
    const [word, deletion] = await firstThen(
      (api) => api('POST', `/games/${duel.id}/actions${D}`, { credential: duel.guest.credential, body: { requestId: randomUUID(), action: { type: 'word', word: 'CRANE' } } }),
      () => remove(send, duel.host, looked),
    );
    expect(word.body.game.wordduel.phase).toBe('playing');
    expect([deletion.status, deletion.body.error.code]).toEqual([409, 'impact_changed']);
    expect(deletion.body.error.deletion.impact.endsDuels).toMatchObject([{ effect: 'forfeit' }]);
    expect(await isDeleted(duel.host)).toBe(false);
    expect(await stored(duel.id)).toMatchObject({ status: 'active', result: null, revision: 2 });
  });

  it('the deletion first, the second word waiting: no result, and the word that came after is never saved', async () => {
    const duel = await newDuel();
    await lock(duel.host, duel.id, 'FLASK');
    const looked = await confirmed(duel.host);
    const [deletion, word] = await firstThen(
      (api) => remove(api, duel.host, looked),
      () => send('POST', `/games/${duel.id}/actions${D}`, { credential: duel.guest.credential, body: { requestId: randomUUID(), action: { type: 'word', word: 'GRIMY' } } }),
    );
    expect(deletion.body).toEqual({ deleted: true });
    expect([word.status, word.body.error.code]).toEqual([409, 'game_finished']);
    const row = await stored(duel.id);
    expect(row).toMatchObject({ status: 'finished', result: 'none', termination: 'left-setup' });
    expect(row.text).not.toMatch(/FLASK|GRIMY/);
  });

  it('a resignation first, the deletion waiting: the game is over already, so the confirmation no longer fits and nothing is deleted', async () => {
    const duel = await locked(await newDuel(), 'PLANT', 'CRANE');
    const looked = await confirmed(duel.host);
    const [resign, deletion] = await firstThen(
      (api) => api('POST', `/games/${duel.id}/actions${D}`, { credential: duel.host.credential, body: { requestId: randomUUID(), action: { type: 'resign' } } }),
      () => remove(send, duel.host, looked),
    );
    expect(resign.body.game.result).toBe('p2');
    expect([deletion.status, deletion.body.error.code]).toEqual([409, 'impact_changed']);
    expect(deletion.body.error.deletion.impact).toMatchObject({ endsDuels: [], keeps: { finishedGames: 1 } });
    expect((await stored(duel.id)).actions.filter((entry) => entry.kind === 'resign')).toHaveLength(1);
  });
});

describe('a site from before Word duel (v0.8.0) and profile deletion', () => {
  it('is refused, whole, while a duel is under way, and is not held back by finished ones', async () => {
    const duel = await newDuel();
    const { host: arne, guest: harald } = duel;
    await lock(arne, duel.id, 'PLANT');
    const everything = async () => text(await sql`
      select (select md5(string_agg(p::text, '|' order by id)) from players p where id in (${arne.id}, ${harald.id})) as players,
             (select md5(string_agg(c::text, '|' order by credential_hash)) from player_credentials c where player_id in (${arne.id}, ${harald.id})) as credentials,
             (select md5(string_agg(g::text, '|' order by id)) from games g where id = ${duel.id}) as games,
             (select count(*)::int from game_actions where game_id = ${duel.id}) as actions`);
    const before = await everything();
    for (const p of [arne, harald]) {
      for (const phase of ['now', 'again'] as const) {
        const shown = await preview(p, V08);
        expect([shown.status, shown.body.error.code, shown.body.error.message]).toEqual([422, 'unsupported_game', UPDATE]);
        expect(text(shown.body)).not.toMatch(/wordduel|PLANT|endsDuels/);
        // Even with a token a newer site was given for this very deletion: refused, nothing done.
        const attempt = await remove(send, p, await confirmed(p), V08);
        expect([attempt.status, attempt.body.error.code]).toEqual([422, 'unsupported_game']);
        expect(text(attempt.body)).not.toMatch(/wordduel|PLANT/);
        void phase;
      }
      expect(await isDeleted(p)).toBe(false);
      expect((await get(p, `/me${V08}`)).status).toBe(200);
    }
    expect(await everything()).toBe(before);
    // Also once both words are locked, where the effect would be a forfeit.
    await lock(harald, duel.id, 'CRANE');
    expect((await preview(harald, V08)).status).toBe(422);
    // The duel over, the same site deletes the profile as it always could, and is sent exactly
    // the impact it knows: no part about duels.
    await act(arne, duel.id, { type: 'resign' });
    const free = await preview(harald, V08);
    expect(free.status).toBe(200);
    expect(Object.keys(free.body.deletion.impact).sort()).toEqual(['cancelsChallenges', 'cancelsWaitingGames', 'keeps', 'leavesTables', 'removes', 'resigns']);
    expect(free.body.deletion.impact.keeps).toEqual({ finishedGames: 1 });
    const done = await remove(send, harald, { requestId: randomUUID(), email: harald.email, impactToken: free.body.deletion.impactToken }, V08);
    expect(done.body).toEqual({ deleted: true });
    expect(await stored(duel.id)).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation' });
  });

  it('is refused as well while a challenge to a duel is open, as its host or its guest, and a site that knows the type closes it', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    await connect(arne, harald);
    const made = await post(arne, `/challenges${D}`, { requestId: randomUUID(), type: 'wordduel', language: 'no', friendPlayerId: harald.id });
    for (const p of [arne, harald]) {
      const shown = await preview(p, V08);
      expect([shown.status, shown.body.error.code]).toEqual([422, 'unsupported_game']);
      expect(text(shown.body)).not.toContain('wordduel');
    }
    const known = await preview(harald);
    expect(known.body.deletion.impact).toMatchObject({ endsDuels: [], cancelsChallenges: [{ challengeId: made.body.challenge.id, type: 'wordduel', role: 'guest', told: [{ displayName: arne.name }] }] });
    expect((await remove(send, harald, await confirmed(harald))).body).toEqual({ deleted: true });
    expect((await get(arne, `/challenges/${made.body.challenge.id}${D}`)).body.challenge.state).toBe('declined');
  });
});

describe('notices about a Word duel challenge', () => {
  it('are kept for a site that knows the type and not sent to one that does not', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    await connect(arne, harald);
    const chess = await post(arne, `/challenges${D}`, { requestId: randomUUID(), type: 'chess', friendPlayerId: harald.id });
    const duel = await post(arne, `/challenges${D}`, { requestId: randomUUID(), type: 'wordduel', language: 'no', friendPlayerId: harald.id });
    for (const made of [chess, duel]) expect((await post(harald, `/challenges/${made.body.challenge.id}/decline${D}`, { preset: 'no_time' })).status).toBe(200);
    // The older site: the chess notice, as before, and nothing of the other.
    const old = await get(arne, `/notices${V08}`);
    expect(old.body.notices).toMatchObject([{ type: 'chess', challengeId: chess.body.challenge.id }]);
    expect(Object.keys(old.body.notices[0]).sort()).toEqual(['actor', 'challengeId', 'createdAt', 'id', 'kind', 'mode', 'moveGrace', 'reason', 'type']);
    expect(text(old.body)).not.toContain('wordduel');
    // Not deleted and not marked read by that: the site that knows the type gets both.
    const both = await get(arne, `/notices${D}`);
    expect(both.body.notices).toMatchObject([
      { type: 'chess' },
      { type: 'wordduel', language: 'no', kind: 'challenge_declined', challengeId: duel.body.challenge.id, actor: { displayName: harald.name }, reason: { preset: 'no_time' } },
    ]);
    const duelNotice = both.body.notices[1].id as string;
    expect((await post(arne, `/notices/${duelNotice}/acknowledge${D}`)).body).toEqual({ acknowledged: true });
    expect((await get(arne, `/notices${D}`)).body.notices).toHaveLength(1);
  });
});

describe('deleting a finished Word duel', () => {
  it('either player may: the game, its seats, its actions and its words are gone, and a late repeat of its challenge is told so', async () => {
    // Met only through this duel, by a link: deleting it takes each from the other's "Play with".
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const requestId = randomUUID();
    const challenge = { requestId, type: 'wordduel', language: 'en', friendEmail: harald.email };
    const made = await post(arne, `/challenges${D}`, challenge);
    const gameId = (await post(harald, `/challenges/link/accept${D}`, { token: made.body.link.token })).body.game.id as string;
    await lock(arne, gameId, 'OZONE');
    // Not while it is going on.
    expect((await call('DELETE', `/games/${gameId}${D}`, { credential: harald.credential })).body.error.code).toBe('not_finished');
    await lock(harald, gameId, 'EPOXY');
    await guess(arne, gameId, 'EPOXY');
    await guess(harald, gameId, 'OZONE');
    expect((await viewOf(harald, gameId)).canDelete).toBe(true);

    const warning = await get(harald, `/games/${gameId}/deletion${D}`);
    expect(warning.body.deletion).toEqual({ gameId, removesFromPlayWith: [{ id: arne.id, displayName: arne.name }] });
    // Without having been warned, nothing is deleted.
    const unwarned = await call('DELETE', `/games/${gameId}${D}`, { credential: harald.credential });
    expect([unwarned.status, unwarned.body.error.code]).toEqual([409, 'deletion_changed']);
    const deleted = await call('DELETE', `/games/${gameId}${D}&warned=${arne.id}`, { credential: harald.credential });
    expect(deleted.body).toMatchObject({ deleted: true, gameId });

    const [left] = await sql`
      select (select count(*)::int from games where id = ${gameId}) as games,
             (select count(*)::int from game_participants where game_id = ${gameId}) as seats,
             (select count(*)::int from game_actions where game_id = ${gameId}) as actions,
             (select count(*)::int from games where payload::text ~ 'OZONE|EPOXY') as words`;
    expect(left).toEqual({ games: 0, seats: 0, actions: 0, words: 0 });
    for (const p of [arne, harald]) {
      expect((await get(p, `/games/${gameId}${D}`)).status).toBe(404);
      expect((await get(p, `/history${D}`)).body.duels).toEqual([]);
    }
    // The challenge it came from is a tombstone: its request can never make the game again.
    const late = await post(arne, `/challenges${D}`, challenge);
    expect([late.status, late.body.error.code]).toEqual([410, 'game_deleted']);
    expect((await get(arne, `/opponents?friends=1`)).body.opponents).toEqual([]);
  });
});

describe('playing a Word duel again', () => {
  it('is a new challenge in the same language, from either player, that the other accepts: a fresh game with nothing of the old one', async () => {
    const duel = await locked(await newDuel('no'), 'KVIST', 'MYGGE');
    const { host: arne, guest: harald } = duel;
    // Not while it is going on.
    expect((await post(arne, `/challenges${D}`, { requestId: randomUUID(), rematchOf: duel.id })).body.error.code).toBe('not_finished');
    await guess(arne, duel.id, 'MYGGE');
    await guess(harald, duel.id, 'KVIST');
    expect((await post(harald, `/challenges${D}`, { requestId: randomUUID(), rematchOf: duel.id, language: 'en' })).status).toBe(400);

    // Both ask at the same moment: one challenge. Whoever made it hosts and sits first.
    const asks = await Promise.all([harald, arne].map((p) => post(p, `/challenges${D}`, { requestId: randomUUID(), rematchOf: duel.id })));
    expect(asks.map((a) => a.status).sort()).toEqual([200, 201]);
    expect(new Set(asks.map((a) => a.body.challenge.id)).size).toBe(1);
    const challenge = asks[0].body.challenge;
    expect(challenge).toMatchObject({ type: 'wordduel', language: 'no', rematchOf: duel.id, state: 'pending', gameId: null });
    const host = challenge.host.id === arne.id ? arne : harald;
    const guest = host === arne ? harald : arne;
    expect(challenge.seats.map((s: { seat: string; player: { id: string } }) => [s.seat, s.player.id])).toEqual([['p1', host.id], ['p2', guest.id]]);
    expect((await sql`select count(*)::int as n from challenges where rematch_of = ${duel.id}`)[0].n).toBe(1);
    // Asking is not accepting.
    expect((await get(guest, `/games${D}`)).body.games).toHaveLength(1);

    const accepted = await post(guest, `/challenges/${challenge.id}/accept${D}`);
    const fresh = accepted.body.game;
    expect(fresh).toMatchObject({ type: 'wordduel', status: 'active', revision: 0, moveCount: 0, yourSeat: 'p2', wordduel: { language: 'no', phase: 'setup', you: { word: null, guesses: [] }, opponent: { status: 'choosing' } } });
    expect(text(accepted.body)).not.toMatch(/KVIST|MYGGE/);
    expect((await stored(fresh.id)).payload).toEqual({ schemaVersion: 1, language: 'no', log: [] });
    expect((await viewOf(arne, duel.id)).rematchGameId).toBe(fresh.id);
    // Asked again, by either: the one rematch there is, as the caller may see it.
    for (const p of [arne, harald]) {
      const again = await post(p, `/challenges${D}`, { requestId: randomUUID(), rematchOf: duel.id });
      expect([again.status, again.body.error.code]).toEqual([409, 'rematch_exists']);
      expect(again.body.error.game).toMatchObject({ id: fresh.id, yourSeat: p === host ? 'p1' : 'p2' });
    }
    expect((await sql`select count(*)::int as n from games where rematch_of = ${duel.id}`)[0].n).toBe(1);

    // The finished game deleted: the rematch stays, on its own.
    const warned = ((await get(arne, `/games/${duel.id}/deletion${D}`)).body.deletion.removesFromPlayWith as { id: string }[]).map((p) => p.id).join(',');
    expect((await call('DELETE', `/games/${duel.id}${D}&warned=${warned}`, { credential: arne.credential })).body.deleted).toBe(true);
    expect(await viewOf(harald, fresh.id)).toMatchObject({ id: fresh.id, status: 'active' });
    expect((await stored(fresh.id)).payload).toEqual({ schemaVersion: 1, language: 'no', log: [] });
  });

  it('also after a game that ended with no result, and repeating the request makes one challenge', async () => {
    const duel = await newDuel('en');
    await lock(duel.host, duel.id, 'PLANT');
    await act(duel.guest, duel.id, { type: 'leave' });
    const requestId = randomUUID();
    const ask = (): Promise<ApiResponse> => post(duel.guest, `/challenges${D}`, { requestId, rematchOf: duel.id });
    const [first, second, third] = [await ask(), ...(await Promise.all([ask(), ask()]))];
    expect([first.status, second.status, third.status]).toEqual([201, 200, 200]);
    expect(new Set([first, second, third].map((a) => a.body.challenge.id)).size).toBe(1);
    expect(first.body.challenge).toMatchObject({ language: 'en', host: { id: duel.guest.id } });
    expect((await sql`select count(*)::int as n from challenges where rematch_of = ${duel.id}`)[0].n).toBe(1);
    // Declined: no game, and the finished one is as it was.
    expect((await post(duel.host, `/challenges/${first.body.challenge.id}/decline${D}`, {})).body.challenge.state).toBe('declined');
    expect((await sql`select count(*)::int as n from games where rematch_of = ${duel.id}`)[0].n).toBe(0);
  });
});

describe('playing again from a finished game this API would not show (review of #183)', () => {
  // Rows as something other than this API would have written them: a schema version it does not
  // know, seats that do not fit, a record the rules refuse. Inserted directly, finished.
  const DUEL = { schemaVersion: 1, language: 'en', log: [{ type: 'word', seat: 0, word: 'PLANT' }, { type: 'word', seat: 1, word: 'CRANE' }, { type: 'resign', seat: 1 }] };
  const CHESS = { initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: [] };
  async function finished(type: string, schema: number, payload: unknown, result: string, seats: [string, TestPlayer][], creator: TestPlayer) {
    const [{ id }] = await sql`
      insert into games (game_type, schema_version, status, result, termination, revision, payload, created_by)
      values (${type}, ${schema}, 'finished', ${result}, 'resignation', 3, ${sql.json(payload as never)}, ${creator.id})
      returning id`;
    for (const [seat, p] of seats) await sql`insert into game_participants (game_id, player_id, seat) values (${id}, ${p.id}, ${seat})`;
    return id as string;
  }
  const challengesFrom = async (gameId: string) =>
    (await sql`select (select count(*)::int from challenges where rematch_of = ${gameId} or rematch_source = ${gameId}) as challenges, (select count(*)::int from games where rematch_of = ${gameId}) as games`)[0];

  it('answers as a direct read does, for either player, and creates nothing', async () => {
    const [arne, harald, ingrid] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
    await connect(arne, harald);
    const cases: [string, string, string][] = [
      ['a duel of a schema version this backend does not know', await finished('wordduel', 99, DUEL, 'p1', [['p1', arne], ['p2', harald]], arne), 'unsupported_game'],
      ['a duel seated p1 and p3', await finished('wordduel', 1, DUEL, 'p1', [['p1', arne], ['p3', harald]], arne), 'invalid_seats'],
      ['a duel whose creator is not in p1', await finished('wordduel', 1, DUEL, 'p1', [['p1', arne], ['p2', harald]], harald), 'invalid_seats'],
      ['a duel with a third seat', await finished('wordduel', 1, DUEL, 'p1', [['p1', arne], ['p2', harald], ['p3', ingrid]], arne), 'invalid_seats'],
      ['a duel whose record has a field too many', await finished('wordduel', 1, { ...DUEL, extraWord: 'QUILT' }, 'p1', [['p1', arne], ['p2', harald]], arne), 'invalid_seats'],
      ['a duel whose record the rules cannot replay', await finished('wordduel', 1, { ...DUEL, log: [{ type: 'guess', seat: 0, word: 'CRANE' }] }, 'p1', [['p1', arne], ['p2', harald]], arne), 'invalid_seats'],
      ['a duel in a language there is none of', await finished('wordduel', 1, { ...DUEL, language: 'sv' }, 'p1', [['p1', arne], ['p2', harald]], arne), 'invalid_seats'],
      ['a chess game of an unknown schema version', await finished('chess', 99, CHESS, 'white', [['white', arne], ['black', harald]], arne), 'unsupported_game'],
      ['a chess game seated white and p2', await finished('chess', 1, CHESS, 'white', [['white', arne], ['p2', harald]], arne), 'invalid_seats'],
    ]; // prettier-ignore
    for (const [what, gameId, code] of cases) {
      for (const p of [arne, harald]) {
        const read = await get(p, `/games/${gameId}${D}`);
        expect(read.body.error?.code, `${what}: read`).toBe(code);
        const rematch = await post(p, `/challenges${D}`, { requestId: randomUUID(), rematchOf: gameId });
        expect([rematch.status, rematch.body.error?.code], `${what}: rematch`).toEqual([read.status, code]);
        expect(text(rematch.body)).not.toMatch(/PLANT|CRANE|QUILT/);
      }
      expect(await challengesFrom(gameId), what).toEqual({ challenges: 0, games: 0 });
    }
    expect((await get(arne, `/challenges${D}`)).body).toMatchObject({ incoming: [], outgoing: [] });
    expect((await get(harald, `/challenges${D}`)).body).toMatchObject({ incoming: [], outgoing: [] });
  });

  it('is not joined either once the game has stopped being valid, while the request that was recorded before still finds its challenge', async () => {
    const [arne, harald] = [await newPlayer('Arne'), await newPlayer('Harald')];
    await connect(arne, harald);
    const gameId = await finished('wordduel', 1, DUEL, 'p1', [['p1', arne], ['p2', harald]], arne);
    const requestId = randomUUID();
    const asked = await post(arne, `/challenges${D}`, { requestId, rematchOf: gameId });
    expect(asked.status).toBe(201);
    // Something else changes a seat afterwards.
    await sql`update game_participants set seat = 'p3' where game_id = ${gameId} and player_id = ${harald.id}`;
    // Harald asking would have joined Arne's challenge: refused, and no request of his is recorded.
    const haraldsId = randomUUID();
    const late = await post(harald, `/challenges${D}`, { requestId: haraldsId, rematchOf: gameId });
    expect([late.status, late.body.error.code]).toEqual([409, 'invalid_seats']);
    expect((await sql`select count(*)::int as n from challenge_request_aliases where request_id = ${haraldsId}`)[0].n).toBe(0);
    // A new request of Arne's is refused too; his recorded one is answered with the challenge it made.
    expect((await post(arne, `/challenges${D}`, { requestId: randomUUID(), rematchOf: gameId })).body.error.code).toBe('invalid_seats');
    const again = await post(arne, `/challenges${D}`, { requestId, rematchOf: gameId });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, challenge: { id: asked.body.challenge.id, state: 'pending', rematchOf: gameId } });
    expect(await challengesFrom(gameId)).toEqual({ challenges: 1, games: 0 });
  });
});
