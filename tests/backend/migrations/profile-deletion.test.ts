// The profile-deletion migration (#137), rehearsed with the real previous function (v0.6.0, from
// git) inside a rolled-back transaction: it rewrites no existing row, both function versions
// answer as before on the migrated schema, and after a profile has been deleted a rolled-back
// function can show the anonymous record but cannot tie anything to it or bring it back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { PREVIOUS_VERSION, previousFunction } from '../../previous-release';
import { db, uniqueSuffix } from '../client';
import { withoutGrace } from '../grace-kit';

const sql = db();
afterAll(() => sql.end());

const migration = readFileSync(join(__dirname, '../../../supabase/migrations/20261210120000_profile_deletion.sql'), 'utf8');
const rollback = new Error('rollback test transaction');
const OLD = 'types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=3`;

/**
 * The schema as it was before the migration (migrations up to 20261202120000). Profiles deleted by
 * other tests are renamed first: without the column that marks them, the migration would take
 * their stored names for live players named like deleted ones.
 */
const BEFORE = `
  -- Statements (#188) came later and are built on what this migration added: they go first.
  drop trigger clear_statements_of_deleted_player on public.players;
  drop table public.game_statements;
  drop function public.clear_statements_of_deleted_player();
  update public.players set display_name = 'Gone ' || substr(md5(id::text), 1, 16) where deleted_at is not null;
  drop trigger refuse_deleted_creator on public.challenges;
  drop trigger refuse_deleted_creator on public.games;
  drop trigger refuse_deleted_accepter on public.friend_invitations;
  drop trigger refuse_deleted_creator on public.friend_invitations;
  drop trigger refuse_deleted_player on public.player_connections;
  drop trigger refuse_deleted_player on public.challenge_seats;
  drop trigger refuse_deleted_player on public.game_participants;
  drop trigger refuse_deleted_player on public.player_credentials;
  drop trigger order_invited_email_write on public.challenge_links;
  drop trigger order_invited_email_write on public.game_invitations;
  drop function public.refuse_deleted_connection();
  drop function public.refuse_deleted_accepter();
  drop function public.refuse_deleted_creator();
  drop function public.refuse_deleted_player_id();
  drop function public.refuse_deleted_player(uuid);
  drop function public.order_invited_email_write();
  drop function public.email_lock_key(text);
  alter table public.challenge_links drop column recipient_removed_at;
  alter table public.game_invitations drop column recipient_removed_at;
  drop index public.players_deletion_proof;
  alter table public.players drop column deletion_proof_at, drop column deletion_proof, drop column deleted_at;
`;

type Handler = typeof handleRequest;
let previous: Handler;
beforeAll(async () => {
  previous = await previousFunction();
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

/** Every row that existed before, by the columns it had before: proof that nothing was rewritten. */
async function snapshot(tx: TransactionSql, without: string[] = []) {
  const [row] = await tx`
    select md5(coalesce((select string_agg((to_jsonb(p) - 'deleted_at' - 'deletion_proof' - 'deletion_proof_at')::text, '|' order by id)
                           from players p where p.id <> all(${without}::uuid[])), '')) as players,
           md5(coalesce((select string_agg(c::text, '|' order by player_id) from player_contacts c where c.player_id <> all(${without}::uuid[])), '')) as contacts,
           md5(coalesce((select string_agg(c::text, '|' order by credential_hash) from player_credentials c where c.player_id <> all(${without}::uuid[])), '')) as credentials,
           md5(coalesce((select string_agg(g::text, '|' order by id) from games g
                          where not exists (select 1 from game_participants x where x.game_id = g.id and x.player_id = any(${without}::uuid[]))), '')) as games,
           md5(coalesce((select string_agg(p::text, '|' order by game_id, seat) from game_participants p), '')) as seats,
           md5(coalesce((select string_agg((to_jsonb(i) - 'recipient_removed_at')::text, '|' order by game_id) from game_invitations i
                          where not exists (select 1 from game_participants x where x.game_id = i.game_id and x.player_id = any(${without}::uuid[]))), '')) as invitations,
           md5(coalesce((select string_agg(a::text, '|' order by id) from game_actions a
                          where not exists (select 1 from game_participants x where x.game_id = a.game_id and x.player_id = any(${without}::uuid[]))), '')) as actions,
           md5(coalesce((select string_agg(c::text, '|' order by id) from challenges c), '')) as challenges,
           md5(coalesce((select string_agg((to_jsonb(l) - 'recipient_removed_at')::text, '|' order by challenge_id) from challenge_links l), '')) as links,
           md5(coalesce((select string_agg(c::text, '|' order by player_low, player_high) from player_connections c
                          where c.player_low <> all(${without}::uuid[]) and c.player_high <> all(${without}::uuid[])), '')) as connections`;
  return row;
}

describe('the profile-deletion migration', () => {
  it(`changes no existing row and works in both directions with the ${PREVIOUS_VERSION} function; a deleted profile stays deleted under it`, async () => {
    await expect(
      sql.begin(async (tx) => {
        const now = apiOn(tx, handleRequest);
        const then = apiOn(tx, previous);
        const run = uniqueSuffix();
        const enter = async (name: string) => {
          const email = `${name}-${run}@example.test`;
          const r = await then('POST', '/players', { body: { email, displayName: `${name} ${run}` } });
          expect(r.status).toBe(201);
          return { id: r.body.player.id as string, credential: r.body.deviceCredential as string, email, name: `${name} ${run}` };
        };
        const resign = (api: typeof now, credential: string, gameId: string, revision: number) =>
          api('POST', `/games/${gameId}/actions?${OLD}`, { credential, body: { requestId: crypto.randomUUID(), expectedRevision: revision, action: { type: 'resign' } } });
        await tx.unsafe(BEFORE);

        // Records made by the previous function on the previous schema.
        const [arne, harald, william, ingrid] = [await enter('Arne'), await enter('Harald'), await enter('William'), await enter('Ingrid')];
        const active = await then('POST', `/games?${OLD}`, { credential: arne.credential, body: { friendEmail: harald.email, requestId: crypto.randomUUID() } });
        expect((await then('POST', `/invitations/redeem?${OLD}`, { credential: harald.credential, body: { token: active.body.invitation.token } })).status).toBe(200);
        const finished = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: { friendPlayerId: arne.id, requestId: crypto.randomUUID() } });
        expect((await resign(then, arne.credential, finished.body.game.id, 0)).status).toBe(200);
        const toArne = { friendEmail: arne.email.toUpperCase(), requestId: crypto.randomUUID() };
        const waiting = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: toArne });
        expect(waiting.status).toBe(201);
        // Two players who have nothing to do with any of it.
        const theirs = await then('POST', `/games?${OLD}`, { credential: william.credential, body: { friendEmail: ingrid.email, requestId: crypto.randomUUID() } });
        expect((await then('POST', `/invitations/redeem?${OLD}`, { credential: ingrid.credential, body: { token: theirs.body.invitation.token } })).status).toBe(200);
        const friendLink = await then('POST', '/friend-invitations', { credential: william.credential, body: { requestId: crypto.randomUUID() } });
        expect((await then('POST', '/friend-invitations/accept', { credential: ingrid.credential, body: { token: friendLink.body.invitation.token } })).status).toBe(200);
        // Everything in this transaction happens at one instant. Games that last changed at the same
        // instant had no defined order before #176 and are ordered by ID since, so the lists of the
        // two versions are compared as the same games, each exactly as answered, in any order.
        const games = async (api: typeof now, credential: string) => {
          const answer = await api('GET', `/games?${OLD}`, { credential });
          return { ...answer, body: { ...answer.body, games: [...answer.body.games].sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)) } };
        };
        const seen = async (api: typeof now) => ({
          games: await games(api, harald.credential),
          history: await api('GET', `/history?${OLD}`, { credential: harald.credential }),
          opponents: await api('GET', '/opponents?friends=1', { credential: harald.credential }),
          theirs: await games(api, william.credential),
        });
        const before = { rows: await snapshot(tx), answers: await seen(then) };

        // The migration, over those records: no row changed, and both versions answer as before.
        await tx.unsafe(migration);
        expect(await snapshot(tx)).toEqual(before.rows);
        expect((await tx`select count(*)::int as n from players where deleted_at is not null or deletion_proof is not null`)[0].n).toBe(0);
        // (Today's function also names the chess grace setting, #190: compared without it.)
        expect(withoutGrace(await seen(now))).toEqual(before.answers);
        expect(await seen(then)).toEqual(before.answers);
        // The previous function still creates players, games and invitations on the migrated schema.
        const later = await enter('Sigrid');
        expect((await then('POST', `/games?${OLD}`, { credential: later.credential, body: { friendEmail: `x-${run}@example.test`, requestId: crypto.randomUUID() } })).status).toBe(201);

        // A profile is deleted by the current function.
        const bystanders = await snapshot(tx, [arne.id]);
        const preview = await now('GET', `/profile/deletion?${NEW}`, { credential: arne.credential });
        const deleted = await now('POST', `/profile/deletion?${NEW}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), email: arne.email, impactToken: preview.body.deletion.impactToken },
        });
        expect(deleted).toEqual({ status: 200, body: { deleted: true } });
        // Nobody else's rows changed, apart from the address in Harald's invitation.
        const after = await snapshot(tx, [arne.id]);
        expect({ ...after, invitations: null }).toEqual({ ...bystanders, invitations: null });
        expect((await tx`select invited_email, recipient_removed_at is not null as removed from game_invitations where game_id = ${waiting.body.game.id}`)[0]).toEqual({ invited_email: '', removed: true });

        // Rolled back to the previous function: it shows the anonymous record, under no old name,
        // and nothing can be tied to it.
        expect((await then('GET', '/me', { credential: arne.credential })).status).toBe(401);
        const kept = await then('GET', `/games/${active.body.game.id}?${OLD}`, { credential: harald.credential });
        expect(kept.body.game).toMatchObject({ status: 'finished', result: 'black', termination: 'resignation' });
        expect(kept.body.game.players.white.displayName).toMatch(/^Deleted player [0-9a-f]{12}$/);
        for (const answer of [kept, await then('GET', `/history?${OLD}`, { credential: harald.credential }), await then('GET', '/opponents?friends=1', { credential: harald.credential })]) {
          const text = JSON.stringify(answer.body);
          expect(text).not.toContain(arne.name);
          expect(text).not.toContain(arne.email);
        }
        // It may still offer the record as someone to play with; the database refuses every such tie.
        const rows = async () =>
          (await tx`select (select count(*)::int from games) as games, (select count(*)::int from game_participants) as seats,
                           (select count(*)::int from player_credentials where player_id = ${arne.id}) as credentials,
                           (select count(*)::int from player_connections where player_low = ${arne.id} or player_high = ${arne.id}) as connections`)[0];
        const counted = await rows();
        const direct = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: { friendPlayerId: arne.id, requestId: crypto.randomUUID() } });
        expect(direct.status).toBe(500);
        const table = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id], requestId: crypto.randomUUID() } });
        expect(table.status).toBe(500);
        const rematch = await then('POST', `/games/${finished.body.game.id}/rematch?${OLD}`, { credential: harald.credential });
        expect(rematch.status).toBe(500);
        expect(await rows()).toEqual(counted);
        // The old email signs nobody in: it is an unknown address, to this version too.
        expect((await then('POST', '/players', { body: { email: arne.email } })).status).toBe(404);
        // Its retry of the scrubbed invitation is refused (nothing created): the recorded limitation.
        const retried = await then('POST', `/games?${OLD}`, { credential: harald.credential, body: toArne });
        expect(retried).toMatchObject({ status: 409, body: { error: { code: 'request_id_reused' } } });
        expect(await rows()).toEqual(counted);
        // Rolled forward again, the same retry gets the answer made for it.
        const forward = await now('POST', `/games?${OLD}`, { credential: harald.credential, body: toArne });
        expect(forward).toMatchObject({ status: 409, body: { error: { code: 'invitation_recipient_removed', game: { id: waiting.body.game.id } } } });
        expect((await now('GET', `/games/${active.body.game.id}?${OLD}`, { credential: harald.credential })).body.game.players.white).toEqual({
          id: arne.id,
          displayName: 'Deleted player',
          deleted: true,
        });
        // The bystanders never noticed.
        expect((await seen(then)).theirs).toEqual(before.answers.theirs);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it('refuses to apply while a live player is named like a deleted one, and says how many', async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe(BEFORE);
        await tx`insert into players (display_name, credential_hash) values (${`  deleted PLAYER ${uniqueSuffix()}`}, sha256(${uniqueSuffix()}::bytea))`;
        await tx.unsafe(migration);
      }),
    ).rejects.toThrow(/1 player name\(s\) begin with "Deleted player"; rename them first/);
    expect((await sql`select count(*)::int as n from information_schema.columns where table_name = 'players' and column_name = 'deleted_at'`)[0].n).toBe(1);
  });

  it('the triggers refuse every tie to a deleted player, and nothing for anyone else', async () => {
    await expect(
      sql.begin(async (tx) => {
        const hash = () => tx`select sha256(${uniqueSuffix()}::bytea) as h`.then(([r]) => r.h as Uint8Array);
        // Made as a live player and then marked: a new player's first credential is itself such a tie.
        const player = async (deleted: boolean) => {
          const [row] = await tx`insert into players (display_name, credential_hash) values (${`P ${uniqueSuffix()}`}, ${await hash()}) returning id`;
          if (deleted) await tx`update players set deleted_at = now() where id = ${row.id}`;
          return row.id as string;
        };
        const [gone, here, other] = [await player(true), await player(false), await player(false)];
        const [game] = await tx`insert into games (game_type, schema_version, status, payload, created_by) values ('chess', 1, 'waiting', '{}'::jsonb, ${here}) returning id`;
        const [challenge] = await tx`insert into challenges (created_by, create_request_id, game_type, options) values (${here}, gen_random_uuid(), 'chess', '{"via":"player"}'::jsonb) returning id`;
        await tx`insert into challenge_seats (challenge_id, position, seat, player_id) values (${challenge.id}, 0, 'white', ${here}), (${challenge.id}, 1, 'black', null)`;
        const [friend] = await tx`insert into friend_invitations (created_by, create_request_id, token_hash, expires_at) values (${here}, gen_random_uuid(), ${await hash()}, now() + interval '1 day') returning id`;
        const [low, high] = [gone, here].sort();
        // Each attempt runs on its own savepoint handle: a failed query on the outer handle fails the whole transaction.
        const refused: [string, (s: TransactionSql) => Promise<unknown>][] = [
          ['a credential', async (s) => s`insert into player_credentials (credential_hash, player_id) values (${await hash()}, ${gone})`],
          ['a seat in a game', (s) => s`insert into game_participants (game_id, player_id, seat) values (${game.id}, ${gone}, 'black')`],
          ['a seat in a challenge', (s) => s`update challenge_seats set player_id = ${gone} where challenge_id = ${challenge.id} and position = 1`],
          ['a connection', (s) => s`insert into player_connections (player_low, player_high) values (${low}, ${high})`],
          ['a friend link of their own', async (s) => s`insert into friend_invitations (created_by, create_request_id, token_hash, expires_at) values (${gone}, gen_random_uuid(), ${await hash()}, now() + interval '1 day')`],
          ['accepting a friend link', (s) => s`update friend_invitations set accepted_by = ${gone}, accepted_at = now() where id = ${friend.id}`],
          ['a game of their own', (s) => s`insert into games (game_type, schema_version, status, payload, created_by) values ('chess', 1, 'waiting', '{}'::jsonb, ${gone})`],
          ['a challenge of their own', (s) => s`insert into challenges (created_by, create_request_id, game_type, options) values (${gone}, gen_random_uuid(), 'chess', '{"via":"player"}'::jsonb)`],
        ];
        for (const [what, attempt] of refused) {
          await expect(tx.savepoint(attempt), what).rejects.toMatchObject({ code: 'P0D01' });
        }
        // The same ties for a player who is there: all fine.
        await tx`insert into player_credentials (credential_hash, player_id) values (${await hash()}, ${other})`;
        await tx`insert into game_participants (game_id, player_id, seat) values (${game.id}, ${other}, 'black')`;
        await tx`update challenge_seats set player_id = ${other} where challenge_id = ${challenge.id} and position = 1`;
        const [a, b] = [other, here].sort();
        await tx`insert into player_connections (player_low, player_high) values (${a}, ${b})`;
        await tx`update friend_invitations set accepted_by = ${other}, accepted_at = now() where id = ${friend.id}`;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
