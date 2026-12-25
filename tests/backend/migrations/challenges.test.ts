// The challenge migration (#133), against the real local backend, inside a rolled-back
// transaction. Existing records are made through the API, the new objects are removed (the schema
// as v0.6.0 left it) and the migration is applied over them: no existing row changes and the
// switch says "allowed". Then both directions of a mixed deployment are rehearsed with the real
// previous function (v0.6.0, from git): it works on the migrated schema, never sees a challenge,
// and when it deletes a game that came from a challenge the database still leaves the tombstone.
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { PREVIOUS_VERSION, previousFunction } from '../../previous-release';
import { db, uniqueSuffix } from '../client';
import { withoutGrace } from '../grace-kit';

const sql = db();
afterAll(() => sql.end());

const migration = readFileSync(new URL('../../../supabase/migrations/20261202120000_challenges.sql', import.meta.url), 'utf8');
const rollback = new Error('rollback test transaction');
const OLD = 'types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=2`;

/** The schema as it was before the migration (migrations up to 20261121120000). */
const BEFORE = `
  drop trigger reduce_challenge_of_deleted_game on public.games;
  drop function public.reduce_challenge_of_deleted_game();
  drop table public.player_notices;
  drop table public.challenge_links;
  drop table public.challenge_seats;
  drop table public.challenge_request_aliases;
  drop table public.challenges;
  drop table public.api_settings;
`;

/** What the next migration (#137, profile deletion) adds to the tables this one creates: the current function expects it. */
const LATER = `
  alter table public.challenge_links add column recipient_removed_at timestamptz;
  create trigger order_invited_email_write before insert or update of invited_email on public.challenge_links
    for each row execute function public.order_invited_email_write();
  create trigger refuse_deleted_player before insert or update of player_id on public.challenge_seats
    for each row execute function public.refuse_deleted_player_id();
  create trigger refuse_deleted_creator before insert on public.challenges
    for each row execute function public.refuse_deleted_creator();
  -- And what the chess grace migration (#190) adds to them.
  alter table public.challenges add constraint challenge_grace_off_for_chess_only
    check (options is null or not (options ? 'grace') or (options -> 'grace' = 'false'::jsonb and game_type in ('chess', 'chess960')));
  drop index public.challenges_game;
  create unique index challenges_one_per_game on public.challenges (game_id) where game_id is not null;
  create trigger keep_challenge_grace before update on public.challenges
    for each row execute function public.keep_challenge_grace();
  create trigger inherit_challenge_grace before insert on public.challenges
    for each row execute function public.inherit_challenge_grace();
  create trigger transfer_challenge_grace after update on public.challenges
    for each row when (old.game_id is null and new.game_id is not null)
    execute function public.transfer_challenge_grace();
`;

type Handler = typeof handleRequest;
let previous: Handler;
beforeAll(async () => {
  previous = await previousFunction();
});

/** An API version on this transaction: its own transactions become savepoints. */
function apiOn(tx: TransactionSql, handler: Handler) {
  const database = new Proxy(tx, {
    get: (target, prop) =>
      prop === 'begin' ? (fn: (t: TransactionSql) => unknown) => target.savepoint(fn) : Reflect.get(target, prop),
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

/** A hash of every kind of row that existed before: proof that nothing was rewritten. */
async function snapshot(tx: TransactionSql) {
  const [row] = await tx`
    select md5(coalesce((select string_agg(p::text, '|' order by id) from players p), '')) as players,
           md5(coalesce((select string_agg(c::text, '|' order by player_id) from player_contacts c), '')) as contacts,
           md5(coalesce((select string_agg(c::text, '|' order by credential_hash) from player_credentials c), '')) as credentials,
           md5(coalesce((select string_agg(g::text, '|' order by id) from games g), '')) as games,
           md5(coalesce((select string_agg(p::text, '|' order by game_id, seat) from game_participants p), '')) as seats,
           md5(coalesce((select string_agg(i::text, '|' order by game_id) from game_invitations i), '')) as invitations,
           md5(coalesce((select string_agg(a::text, '|' order by id) from game_actions a), '')) as actions,
           md5(coalesce((select string_agg(d::text, '|' order by created_by, create_request_id) from deleted_game_requests d), '')) as deleted,
           md5(coalesce((select string_agg(f::text, '|' order by id) from friend_invitations f), '')) as friend_links,
           md5(coalesce((select string_agg(c::text, '|' order by player_low, player_high) from player_connections c), '')) as connections`;
  return row;
}

describe('the challenge migration', () => {
  it(`changes no existing row, leaves the switch at "allowed", and works in both directions with the ${PREVIOUS_VERSION} function`, async () => {
    await expect(
      sql.begin(async (tx) => {
        const now = apiOn(tx, handleRequest);
        const then = apiOn(tx, previous);
        const run = uniqueSuffix();
        const enter = async (name: string) => {
          const r = await then('POST', '/players', { body: { email: `${name}-${run}@example.test`, displayName: `${name} ${run}` } });
          expect(r.status).toBe(201);
          return { id: r.body.player.id as string, credential: r.body.deviceCredential as string, email: `${name}-${run}@example.test` };
        };
        const resign = (api: typeof now, credential: string, gameId: string, revision: number) =>
          api('POST', `/games/${gameId}/actions?${OLD}`, { credential, body: { requestId: crypto.randomUUID(), expectedRevision: revision, action: { type: 'resign' } } });
        await tx.unsafe(BEFORE);

        // Existing records, made by the previous function on the previous schema: an active game,
        // a waiting game with White's opening saved, a finished game, a deleted one, a Yatzy
        // table and a friend connection.
        const [arne, harald, william] = [await enter('Arne'), await enter('Harald'), await enter('William')];
        const active = await then('POST', `/games?${OLD}`, { credential: arne.credential, body: { friendEmail: harald.email, requestId: crypto.randomUUID() } });
        expect((await then('POST', `/invitations/redeem?${OLD}`, { credential: harald.credential, body: { token: active.body.invitation.token } })).status).toBe(200);
        const waiting = await then('POST', `/games?${OLD}`, { credential: arne.credential, body: { type: 'chess960', friendEmail: `nobody-${run}@example.test`, requestId: crypto.randomUUID() } });
        expect(waiting.status).toBe(201);
        const finished = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: { friendPlayerId: arne.id, requestId: crypto.randomUUID() } });
        expect((await resign(then, arne.credential, finished.body.game.id, 0)).status).toBe(200);
        const gone = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: { friendPlayerId: arne.id, requestId: crypto.randomUUID() } });
        await resign(then, arne.credential, gone.body.game.id, 0);
        expect((await then('DELETE', `/games/${gone.body.game.id}?${OLD}&warned=`, { credential: arne.credential })).status).toBe(200);
        expect((await then('POST', `/games?${OLD}`, { credential: arne.credential, body: { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id], requestId: crypto.randomUUID() } })).status).toBe(201);
        const friendLink = await then('POST', '/friend-invitations', { credential: arne.credential, body: { requestId: crypto.randomUUID() } });
        expect((await then('POST', '/friend-invitations/accept', { credential: william.credential, body: { token: friendLink.body.invitation.token } })).status).toBe(200);
        const gamesBefore = await then('GET', `/games?${OLD}`, { credential: arne.credential });
        const historyBefore = await then('GET', `/history?${OLD}`, { credential: arne.credential });
        const opponentsBefore = await then('GET', '/opponents?friends=1', { credential: arne.credential });

        // The migration, over those records.
        const before = await snapshot(tx);
        await tx.unsafe(migration);
        await tx.unsafe(LATER);
        expect(await snapshot(tx)).toEqual(before);
        expect(await tx`select key, value from api_settings`).toEqual([{ key: 'legacy_starts', value: 'allowed' }]);
        expect((await tx`select (select count(*) from challenges)::int as c, (select count(*) from challenge_seats)::int as s,
                                (select count(*) from challenge_links)::int as l, (select count(*) from player_notices)::int as n`)[0]).toEqual({ c: 0, s: 0, l: 0, n: 0 });
        expect((await now('GET', '/contract')).body).toEqual({ contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, wordDuel: true, statements: true, moveGrace: true, legacyStarts: 'allowed' } });

        // Old site on the new backend: every answer about the existing records is what it was.
        // (Everything here happens at one instant. Games that last changed at the same instant had
        // no defined order before #176 and are ordered by ID since: the same games, each exactly
        // as answered, in any order.)
        const anyOrder = (answer: typeof gamesBefore) => ({ ...answer, body: { ...answer.body, games: [...answer.body.games].sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)) } });
        // (Today's function also names the chess grace setting, #190: compared without it.)
        expect(anyOrder(withoutGrace(await now('GET', `/games?${OLD}`, { credential: arne.credential })))).toEqual(anyOrder(gamesBefore));
        expect(await now('GET', `/history?${OLD}`, { credential: arne.credential })).toEqual(historyBefore);
        expect(await now('GET', '/opponents?friends=1', { credential: arne.credential })).toEqual(opponentsBefore);
        // A rollback: the previous function on the migrated schema answers the same too.
        expect(await then('GET', `/games?${OLD}`, { credential: arne.credential })).toEqual(gamesBefore);
        expect(await then('GET', `/history?${OLD}`, { credential: arne.credential })).toEqual(historyBefore);
        expect(await then('GET', '/opponents?friends=1', { credential: arne.credential })).toEqual(opponentsBefore);

        // A challenge on the new backend. The previous function does not see it anywhere.
        const pending = await now('POST', `/challenges?${NEW}`, { credential: arne.credential, body: { requestId: crypto.randomUUID(), friendPlayerId: william.id } });
        expect(pending.status).toBe(201);
        expect(await then('GET', `/games?${OLD}`, { credential: william.credential })).toEqual({ status: 200, body: { games: [] } });
        expect(await then('GET', `/games?${OLD}`, { credential: arne.credential })).toEqual(gamesBefore);
        expect(await then('GET', '/opponents?friends=1', { credential: arne.credential })).toEqual(opponentsBefore);
        expect((await then('GET', `/challenges?${NEW}`, { credential: william.credential })).status).toBe(404); // it has no such endpoint
        expect(await snapshot(tx)).toEqual(before);

        // Started through a challenge, the game is an ordinary game to the previous function,
        // which can play it, finish it and delete it.
        const requestId = crypto.randomUUID();
        const invited = `kari-${run}@example.test`;
        const made = await now('POST', `/challenges?${NEW}`, { credential: arne.credential, body: { requestId, friendEmail: invited } });
        const token = made.body.link.token as string;
        const accepted = await now('POST', `/challenges/link/accept?${NEW}`, { credential: harald.credential, body: { token } });
        const gameId = accepted.body.game.id as string;
        expect((await then('GET', `/games/${gameId}?${OLD}`, { credential: harald.credential })).body.game).toMatchObject({ status: 'active', yourSeat: 'black', players: { white: { id: arne.id } } });
        expect((await resign(then, harald.credential, gameId, 0)).status).toBe(200);
        expect((await then('DELETE', `/games/${gameId}?${OLD}&warned=`, { credential: harald.credential })).status).toBe(200);

        // Deleted by the function that knows nothing about challenges: the tombstone is there anyway.
        const [left] = await tx`select to_jsonb(c) - 'created_at' - 'updated_at' - 'game_deleted_at' - 'revision' as row, game_deleted_at from challenges c where id = ${made.body.challenge.id}`;
        expect(left.row).toEqual({ id: made.body.challenge.id, created_by: arne.id, create_request_id: requestId, game_type: null, options: null, rematch_of: null, rematch_source: null, state: 'started', game_id: null, closed_by: null });
        expect(left.game_deleted_at).toBeInstanceOf(Date);
        expect(await tx`select count(*)::int as n from challenge_seats where challenge_id = ${made.body.challenge.id}`).toEqual([{ n: 0 }]);
        expect(await tx`select invited_email, claimed_by, octet_length(token_hash) as bytes from challenge_links where challenge_id = ${made.body.challenge.id}`).toEqual([{ invited_email: null, claimed_by: null, bytes: 32 }]);
        // After rolling forward again, every answer about it is the generic "deleted".
        const deleted = { status: 410, body: { error: { code: 'game_deleted', message: 'That game was deleted. Start a new one if you want to play again.' } } };
        expect(await now('POST', `/challenges?${NEW}`, { credential: arne.credential, body: { requestId, friendEmail: invited } })).toEqual(deleted);
        for (const player of [arne, harald, william]) {
          expect(await now('GET', `/challenges/${made.body.challenge.id}?${NEW}`, { credential: player.credential })).toEqual(deleted);
          expect(await now('POST', `/challenges/link/accept?${NEW}`, { credential: player.credential, body: { token } })).toEqual(deleted);
        }
        expect((await now('POST', `/challenges/link/preview?${NEW}`, { body: { token } })).status).toBe(404);
        expect(await tx`select count(*)::int as n from challenges where created_by = ${arne.id}`).toEqual([{ n: 2 }]);

        // A rollback after the owner's cutover: the previous function does not know the switch,
        // so legacy starts work again while it is deployed. Rolling forward refuses them again.
        await tx`update api_settings set value = 'refused' where key = 'legacy_starts'`;
        const body = { friendPlayerId: harald.id, requestId: crypto.randomUUID() };
        expect((await now('POST', `/games?${OLD}`, { credential: arne.credential, body })).body.error).toMatchObject({ code: 'unsupported_game' });
        expect((await then('POST', `/games?${OLD}`, { credential: arne.credential, body })).status).toBe(201);
        expect((await now('POST', `/games?${OLD}`, { credential: arne.credential, body })).status).toBe(200); // made meanwhile: recovered, not refused
        // The pending challenge sat through all of it and can still be answered.
        expect((await now('POST', `/challenges/${pending.body.challenge.id}/accept?${NEW}`, { credential: william.credential })).body).toMatchObject({ challenge: { state: 'started' }, game: { status: 'active' } });

        // What the tables themselves refuse.
        const refused: [() => unknown, RegExp][] = [
          [() => tx`update api_settings set value = 'maybe'`, /api_settings_value_check/],
          [() => tx`insert into api_settings (key, value) values ('other', 'allowed')`, /api_settings_key_check/],
          [() => tx`insert into challenges (created_by, create_request_id, game_type, options, state) values (${arne.id}, gen_random_uuid(), 'chess', '{}', 'started')`, /started_has_game/],
          [() => tx`insert into challenges (created_by, create_request_id, game_type, options, game_id) values (${arne.id}, gen_random_uuid(), 'chess', '{}', ${active.body.game.id})`, /game_only_when_started/],
          [() => tx`insert into challenges (created_by, create_request_id) values (${arne.id}, gen_random_uuid())`, /described_unless_tombstone/],
          [() => tx`insert into challenges (created_by, create_request_id, game_type, options) values (${arne.id}, ${requestId}, 'chess', '{}')`, /challenges_created_by_create_request_id_key/],
          [() => tx`insert into challenge_seats (challenge_id, position, seat, accepted_at) values (${pending.body.challenge.id}, 3, 'p4', now())`, /accepted_by_someone/],
          [() => tx`insert into challenge_links (challenge_id, token_hash) values (${pending.body.challenge.id}, decode('abcd', 'hex'))`, /token_hash/],
          [() => tx`insert into player_notices (player_id, kind, challenge_id, reason_text) values (${arne.id}, 'challenge_declined', ${pending.body.challenge.id}, ${'x'.repeat(201)})`, /reason_text/],
        ];
        for (const [statement, constraint] of refused) {
          await expect(tx.savepoint(async () => await statement())).rejects.toThrow(constraint);
        }
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
