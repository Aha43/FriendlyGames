// The chess grace migration (#190), rehearsed against the real local backend inside a transaction
// that is rolled back.
//
// What the migration adds is first taken away, and chess, Fischer Random, Yatzy and Word duel
// records, with pending challenges, are made through the function that was live with v0.9.0
// (`a5faad9`, from git; its challenge code is also that of the function deployed since, `687a0c8`,
// which added statements only). The migration is applied over them: no existing row changes, and
// every game and challenge reads as "on".
//
// Then the function is rolled back to v0.9.0 with the new schema left installed. It knows
// nothing of the setting, and need not: it accepts a challenge made "off", it asks for a rematch
// of an "off" game both ways it can, it plays, ends and deletes, and the database gives every
// game the right setting all the same. What it cannot do is keep an "off" it is sent itself: it
// makes that challenge "on" and says nothing, which is the one loss, and is why the site may only
// offer the setting where the backend's contract names it. Rolled forward, today's function
// finds everything consistent. The setting adds no rollback floor.
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { RELEASES, releaseFunction } from '../../previous-release';
import { db, uniqueSuffix } from '../client';
import { withoutGrace } from '../grace-kit';

const sql = db();
afterAll(() => sql.end());

const migration = readFileSync(new URL('../../../supabase/migrations/20261225120000_chess_move_grace.sql', import.meta.url), 'utf8');
const rollback = new Error('rollback test transaction');
/** What the v0.9.0 site declares; today's declares the same. */
const TYPES = 'types=chess,chess960,yatzy,wordduel&contract=3';
const OLD_BACKEND = RELEASES['v0.9.0'].backend.slice(0, 7);

/**
 * The schema as it was before the migration. Settings other tests left go with the column and
 * the key, inside the transaction.
 */
const BEFORE = `
  drop trigger keep_game_grace on public.games;
  drop trigger inherit_game_grace on public.games;
  drop trigger transfer_challenge_grace on public.challenges;
  drop trigger inherit_challenge_grace on public.challenges;
  drop trigger keep_challenge_grace on public.challenges;
  drop function public.keep_game_grace(), public.inherit_game_grace(), public.transfer_challenge_grace(),
    public.inherit_challenge_grace(), public.keep_challenge_grace();
  drop index public.challenges_one_per_game;
  create index challenges_game on public.challenges (game_id) where game_id is not null;
  alter table public.games drop constraint game_grace_off_for_chess_only;
  alter table public.games drop column move_grace;
  alter table public.games drop column move_grace_fixed;
  alter table public.challenges drop constraint challenge_grace_off_for_chess_only;
  update public.challenges set options = options - 'grace' where options ? 'grace';
`;

type Handler = typeof handleRequest;
let released: Handler;
beforeAll(async () => {
  released = await releaseFunction('v0.9.0');
});

/** An API version on this transaction: its own transactions become savepoints. */
function apiOn(tx: TransactionSql, handler: Handler) {
  const database = new Proxy(tx, {
    get: (target, prop) => (prop === 'begin' ? (fn: (t: TransactionSql) => unknown) => target.savepoint(fn) : Reflect.get(target, prop)),
  }) as unknown as Sql;
  return async (method: string, path: string, options: { credential?: string; body?: unknown } = {}) => {
    const response = await handler(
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

/**
 * A hash of every row that existed before the setting, with the two new columns left out of the
 * comparison, and of where each game's row physically is (`ctid`): a rewritten row would move.
 */
async function snapshot(tx: TransactionSql) {
  const [row] = await tx`
    select md5(coalesce((select string_agg((to_jsonb(g) - 'move_grace' - 'move_grace_fixed')::text, '|' order by id) from games g), '')) as games,
           md5(coalesce((select string_agg(g.id::text || g.ctid::text, '|' order by id) from games g), '')) as game_places,
           md5(coalesce((select string_agg(p::text, '|' order by game_id, seat) from game_participants p), '')) as seats,
           md5(coalesce((select string_agg(a::text, '|' order by id) from game_actions a), '')) as actions,
           md5(coalesce((select string_agg(c::text || c.ctid::text, '|' order by id) from challenges c), '')) as challenges,
           md5(coalesce((select string_agg(s::text, '|' order by challenge_id, position) from challenge_seats s), '')) as challenge_seats,
           md5(coalesce((select string_agg(p::text, '|' order by id) from players p), '')) as players,
           md5(coalesce((select string_agg(n::text, '|' order by id) from player_notices n), '')) as notices,
           (select count(*)::int from games) as game_count`;
  return row;
}

describe('the chess grace migration', () => {
  it(`applies over existing games and challenges without changing them, stops on a doubly linked game, and the v0.9.0 function ${OLD_BACKEND} accepts, rematches, plays and deletes over "off" games without losing the setting`, async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe(BEFORE);
        // `old` is the function that was live with v0.9.0; `now` is today's.
        const old = apiOn(tx, released);
        const now = apiOn(tx, handleRequest);
        type Api = typeof old;
        const run = uniqueSuffix();
        const enter = async (name: string) => {
          const email = `${name.toLowerCase()}-${run}@example.test`;
          const r = await old('POST', '/players', { body: { email, displayName: `${name} ${run}` } });
          expect(r.status).toBe(201);
          return { id: r.body.player.id as string, credential: r.body.deviceCredential as string, email, name };
        };
        const [arne, harald, ingrid] = [await enter('Arne'), await enter('Harald'), await enter('Ingrid')];
        type Player = typeof arne;
        for (const [a, b] of [[arne, harald], [arne, ingrid], [harald, ingrid]] as const) {
          const made = await old('POST', '/friend-invitations', { credential: a.credential, body: { requestId: crypto.randomUUID() } });
          expect((await old('POST', '/friend-invitations/accept', { credential: b.credential, body: { token: made.body.invitation.token } })).status).toBe(200);
        }
        const challenge = async (api: Api, from: Player, body: object, requestId = crypto.randomUUID()) =>
          api('POST', `/challenges?${TYPES}`, { credential: from.credential, body: { requestId, ...body } });
        const accept = async (api: Api, guest: Player, id: string) => {
          const r = await api('POST', `/challenges/${id}/accept?${TYPES}`, { credential: guest.credential });
          expect(r.status).toBe(200);
          return r.body;
        };
        const started = async (api: Api, accepting: Api, from: Player, guests: Player[], body: object) => {
          const made = await challenge(api, from, body);
          expect(made.status).toBe(201);
          let game: string | undefined;
          for (const guest of guests) game = (await accept(accepting, guest, made.body.challenge.id)).game?.id ?? game;
          return { game: game!, challenge: made.body.challenge.id as string };
        };
        const read = async (api: Api, who: Player, gameId: string) => (await api('GET', `/games/${gameId}?${TYPES}`, { credential: who.credential })).body.game;
        const act = async (api: Api, who: Player, gameId: string, action: object) => {
          const r = await api('POST', `/games/${gameId}/actions?${TYPES}`, {
            credential: who.credential,
            body: { requestId: crypto.randomUUID(), expectedRevision: (await read(api, who, gameId)).revision, action },
          });
          expect(r.status).toBe(200);
          return r.body.game;
        };
        const column = async (gameId: string) => (await tx`select move_grace from games where id = ${gameId}`)[0]?.move_grace as boolean | undefined;
        const options = async (challengeId: string) => (await tx`select options from challenges where id = ${challengeId}`)[0]?.options as Record<string, unknown> | null;
        const deleteGame = async (api: Api, by: Player, gameId: string) => {
          const warning = await api('GET', `/games/${gameId}/deletion?${TYPES}`, { credential: by.credential });
          const warned = (warning.body.deletion.removesFromPlayWith as { id: string }[]).map((o) => o.id).join(',');
          expect((await api('DELETE', `/games/${gameId}?${TYPES}&warned=${warned}`, { credential: by.credential })).status).toBe(200);
        };

        // ---- Records on the schema as it was, through the v0.9.0 function ----
        const chess = (await started(old, old, arne, [harald], { type: 'chess', friendPlayerId: harald.id })).game;
        await act(old, arne, chess, { type: 'move', from: 'e2', to: 'e4' });
        const fischer = (await started(old, old, harald, [ingrid], { type: 'chess960', friendPlayerId: ingrid.id })).game;
        const table = (await started(old, old, harald, [arne, ingrid], { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id, ingrid.id] })).game;
        const duel = (await started(old, old, ingrid, [arne], { type: 'wordduel', language: 'no', friendPlayerId: arne.id })).game;
        await act(old, ingrid, duel, { type: 'word', word: 'KVIST' });
        const over = (await started(old, old, harald, [ingrid], { type: 'chess', friendPlayerId: ingrid.id })).game;
        await act(old, harald, over, { type: 'resign' });
        const over960 = (await started(old, old, arne, [ingrid], { type: 'chess960', friendPlayerId: ingrid.id })).game;
        await act(old, ingrid, over960, { type: 'resign' });
        // Challenges still waiting: to a player, by link, and a rematch asked for.
        const waiting = (await challenge(old, arne, { type: 'chess', friendPlayerId: harald.id })).body.challenge.id as string;
        const byLink = await challenge(old, ingrid, { type: 'chess960', friendEmail: `venn-${run}@example.test` });
        const again = (await challenge(old, ingrid, { rematchOf: over })).body.challenge.id as string;
        // And one declined, for its notice.
        const declined = (await challenge(old, harald, { type: 'chess', friendPlayerId: arne.id })).body.challenge.id as string;
        expect((await old('POST', `/challenges/${declined}/decline?${TYPES}`, { credential: arne.credential, body: {} })).status).toBe(200);
        const all = [chess, fischer, table, duel, over, over960];
        const seats = new Map<string, Player[]>([[chess, [arne, harald]], [fischer, [harald, ingrid]], [table, [harald, arne, ingrid]], [duel, [ingrid, arne]], [over, [harald, ingrid]], [over960, [arne, ingrid]]]);

        /** Everything one function answers these players, as text. */
        const reads = async (api: Api) => {
          const out: Record<string, string> = {};
          for (const p of [arne, harald, ingrid]) {
            for (const path of ['/games', '/history', '/opponents', '/challenges', '/notices', '/profile/deletion']) {
              out[`${p.name} ${path}`] = JSON.stringify((await api('GET', `${path}?${TYPES}`, { credential: p.credential })).body);
            }
            for (const id of all) if (seats.get(id)!.includes(p)) out[`${p.name} ${id}`] = JSON.stringify((await api('GET', `/games/${id}?${TYPES}`, { credential: p.credential })).body);
          }
          out.link = JSON.stringify((await api('POST', `/challenges/link/preview?${TYPES}`, { body: { token: byLink.body.link.token } })).body);
          return out;
        };
        const before = await snapshot(tx);
        const readBefore = await reads(old);
        expect(Object.values(readBefore).filter((body) => body.includes('"error"'))).toEqual([]);
        expect(Object.values(readBefore).filter((body) => body.includes('moveGrace'))).toEqual([]);

        // ---- Two challenges linked to one game stop the migration before it changes anything ----
        await expect(
          tx.savepoint(async (inner) => {
            await inner`insert into challenges (created_by, create_request_id, game_type, options, state, game_id)
                        values (${arne.id}, ${crypto.randomUUID()}, 'chess', '{"via": "player"}', 'started', ${chess})`;
            await inner.unsafe(migration);
          }),
        ).rejects.toThrow(/two challenges are linked to one game/);
        expect(await tx`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'games' and column_name = 'move_grace'`).toHaveLength(0);
        expect(await tx`select 1 from pg_trigger where tgname in ('keep_game_grace', 'transfer_challenge_grace')`).toHaveLength(0);
        expect(await snapshot(tx)).toEqual(before);

        // ---- The migration ----
        await tx.unsafe(migration);
        // No existing row changed (the two new columns aside) or moved.
        expect(await snapshot(tx)).toEqual(before);
        // Every game from before is "on", of every type; no challenge holds a setting.
        expect(await tx`select 1 from games where not move_grace or not move_grace_fixed`).toHaveLength(0);
        expect(await tx`select 1 from challenges where options ? 'grace'`).toHaveLength(0);
        // The earlier function answers what it answered. Today's answers the same, and names the
        // setting, as on, with every chess-family game and challenge and with nothing else.
        expect(await reads(old)).toEqual(readBefore);
        const readNow = await reads(now);
        expect(withoutGrace(readNow)).toEqual(readBefore);
        expect(Object.values(readNow).filter((body) => body.includes('"moveGrace":false'))).toEqual([]);
        for (const [id, players] of seats) {
          const game = await read(now, players[0], id);
          if (id === table || id === duel) expect(game).not.toHaveProperty('moveGrace');
          else expect(game.moveGrace, id).toBe(true);
        }
        const waitingNow = (await now('GET', `/challenges/${waiting}?${TYPES}`, { credential: harald.credential })).body.challenge;
        expect([waitingNow.state, waitingNow.moveGrace]).toEqual(['pending', true]);
        expect(JSON.parse(readNow.link).challenge).toMatchObject({ type: 'chess960', moveGrace: true, state: 'open' });
        expect(JSON.parse(readNow['Harald /notices']).notices).toMatchObject([{ challengeId: declined, moveGrace: true }]);
        // Challenges that waited through the migration start "on", accepted by either function.
        expect((await accept(now, harald, waiting)).game.moveGrace).toBe(true);
        const fromLink = await old('POST', `/challenges/link/accept?${TYPES}`, { credential: harald.credential, body: { token: byLink.body.link.token } });
        expect([fromLink.status, await column(fromLink.body.game.id)]).toEqual([200, true]);
        expect((await accept(now, harald, again)).game.moveGrace).toBe(true);

        // ---- "Off" challenges, made by today's function ----
        const off = async (from: Player, guest: Player, type: string) => {
          const made = await challenge(now, from, { type, friendPlayerId: guest.id, moveGrace: false });
          expect([made.status, made.body.challenge.moveGrace]).toEqual([201, false]);
          return made.body.challenge.id as string;
        };

        // ---- The function rolled back to v0.9.0, the schema left as it is ----
        expect((await old('GET', '/contract')).body.contract).not.toHaveProperty('moveGrace');
        // 1. It shows and accepts a challenge made "off", saying nothing of the setting. The
        //    database gives the game the setting.
        const offChallenge = await off(arne, ingrid, 'chess960');
        const shown = (await old('GET', `/challenges/${offChallenge}?${TYPES}`, { credential: ingrid.credential })).body.challenge;
        expect([shown.state, 'moveGrace' in shown]).toEqual(['pending', false]);
        const offGame = (await accept(old, ingrid, offChallenge)).game.id as string;
        expect(await column(offGame)).toBe(false);
        expect(await read(old, ingrid, offGame)).not.toHaveProperty('moveGrace');
        expect((await read(now, ingrid, offGame)).moveGrace).toBe(false);

        // 2. It plays in it and ends it; later updates of the challenge leave the game alone.
        expect((await act(old, arne, offGame, { type: 'move', from: 'g2', to: 'g3' })).moveCount).toBe(1);
        expect((await act(old, ingrid, offGame, { type: 'resign' })).status).toBe('finished');
        const ended = (await tx`select g::text as row from games g where id = ${offGame}`)[0].row;
        await tx`update challenges set revision = revision + 1, updated_at = now() where id = ${offChallenge}`;
        expect((await tx`select g::text as row from games g where id = ${offGame}`)[0].row).toBe(ended);
        expect(await column(offGame)).toBe(false);

        // 3. It makes a rematch of that game through a challenge, as the v0.9.0 site asks: the
        //    request names no setting, the answer names none, and the challenge is "off" all the same.
        const rematch = await challenge(old, ingrid, { rematchOf: offGame });
        expect([rematch.status, 'moveGrace' in rematch.body.challenge]).toEqual([201, false]);
        expect(await options(rematch.body.challenge.id)).toEqual({ via: 'rematch', grace: false });
        //    Today's function shows the same challenge as "off"; the other player's request joins it.
        expect((await now('GET', `/challenges/${rematch.body.challenge.id}?${TYPES}`, { credential: arne.credential })).body.challenge.moveGrace).toBe(false);
        const joined = await challenge(old, arne, { rematchOf: offGame });
        expect([joined.status, joined.body.challenge.id]).toEqual([200, rematch.body.challenge.id]);
        const rematchGame = (await accept(old, arne, rematch.body.challenge.id)).game.id as string;
        expect(await column(rematchGame)).toBe(false);

        // 4. A field it does not know is ignored on a rematch too: asked for "on", the rematch of
        //    an "off" game is "off", because the database decides.
        const second = (await started(now, old, harald, [arne], { type: 'chess', friendPlayerId: arne.id, moveGrace: false })).game;
        await act(old, harald, second, { type: 'resign' });
        const asked = await challenge(old, arne, { rematchOf: second, moveGrace: true });
        expect(asked.status).toBe(201);
        expect(await options(asked.body.challenge.id)).toEqual({ via: 'rematch', grace: false });
        //    The earlier direct "Play again", where it is still allowed, inherits as well.
        if ((await tx`select value from api_settings where key = 'legacy_starts'`)[0].value === 'allowed') {
          const third = (await started(now, old, ingrid, [harald], { type: 'chess960', friendPlayerId: harald.id, moveGrace: false })).game;
          await act(old, ingrid, third, { type: 'resign' });
          const direct = await old('POST', `/games/${third}/rematch?${TYPES}`, { credential: harald.credential });
          expect([direct.status, await column(direct.body.game.id)]).toEqual([201, false]);
        }

        // 5. What it cannot keep: an "off" it is sent itself, for a new start. It makes the
        //    challenge, "on", and its answer does not say. Today's function then knows that
        //    request as one that asked for "on": the same ID asking "off" is not the same request.
        const staleTab = crypto.randomUUID();
        const lost = await challenge(old, harald, { type: 'chess', friendPlayerId: ingrid.id, moveGrace: false }, staleTab);
        expect([lost.status, 'moveGrace' in lost.body.challenge]).toEqual([201, false]);
        expect(await options(lost.body.challenge.id)).toEqual({ via: 'player' });
        const retried = await challenge(now, harald, { type: 'chess', friendPlayerId: ingrid.id, moveGrace: false }, staleTab);
        expect([retried.status, retried.body.error.code]).toEqual([409, 'request_id_reused']);
        const shownNow = await challenge(now, harald, { type: 'chess', friendPlayerId: ingrid.id }, staleTab);
        expect([shownNow.status, shownNow.body.duplicate, shownNow.body.challenge.id, shownNow.body.challenge.moveGrace]).toEqual([200, true, lost.body.challenge.id, true]);
        expect(await tx`select count(*)::int as n from challenges where created_by = ${harald.id} and create_request_id = ${staleTab}`).toEqual([{ n: 1 }]);

        // 6. It deletes a finished "off" game: the challenge it came from keeps nothing of the setting.
        await deleteGame(old, ingrid, offGame);
        const [tombstone] = await tx`select c::text as row, options from challenges c where id = ${offChallenge}`;
        expect(tombstone.options).toBeNull();
        expect(tombstone.row).not.toContain('grace');
        //    Its rematch, still being played, keeps its own.
        expect(await column(rematchGame)).toBe(false);

        // 7. It deletes a profile: the "off" game Arne was playing is ended by that and stays "off".
        const preview = await old('GET', `/profile/deletion?${TYPES}`, { credential: arne.credential });
        const deleted = await old('POST', `/profile/deletion?${TYPES}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), email: arne.email, impactToken: preview.body.deletion.impactToken },
        });
        expect([deleted.status, deleted.body.deleted]).toEqual([200, true]);
        expect((await tx`select status, move_grace from games where id = ${rematchGame}`)[0]).toEqual({ status: 'finished', move_grace: false });

        // ---- Rolled forward again: today's function over what the earlier one left ----
        expect((await read(now, ingrid, rematchGame)).moveGrace).toBe(false);
        expect((await read(now, harald, second)).moveGrace).toBe(false);
        expect((await read(now, harald, chess)).moveGrace).toBe(true);
        // Every started challenge and its game agree, and every rematch and the game it follows.
        expect(await tx`select c.id from challenges c join games g on g.id = c.game_id where coalesce((c.options ->> 'grace')::boolean, true) <> g.move_grace`).toHaveLength(0);
        expect(await tx`select r.id from games r join games s on s.id = r.rematch_of where r.move_grace <> s.move_grace`).toHaveLength(0);
        // Every game a challenge names is settled, whichever function started it.
        expect(await tx`select g.id from games g join challenges c on c.game_id = g.id where not g.move_grace_fixed`).toHaveLength(0);
        expect(await tx`select 1 from games where rematch_of is not null and not move_grace_fixed`).toHaveLength(0);
        // No game of another type is "off".
        expect(await tx`select 1 from games where not move_grace and game_type not in ('chess', 'chess960')`).toHaveLength(0);

        throw rollback;
      }),
    ).rejects.toBe(rollback);
    // Rolled back: the schema is as the migration left it.
    expect(await sql`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'games' and column_name = 'move_grace'`).toHaveLength(1);
    expect(await sql`select 1 from pg_indexes where schemaname = 'public' and indexname = 'challenges_one_per_game'`).toHaveLength(1);
  });
});
