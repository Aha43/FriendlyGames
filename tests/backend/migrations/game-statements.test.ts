// The statements migration (#188), rehearsed against the real local backend inside a transaction
// that is rolled back.
//
// The table and its triggers are first taken away, and chess, Fischer Random, Yatzy and Word duel
// records are made through the function that was live with v0.9.0 (`a5faad9`, from git). The
// migration is applied over them: no existing row changes, and both that function and today's
// answer what they answered before.
//
// Statements are then written through today's function, and the v0.9.0 function is run over
// them, with the new schema still installed: this is a rollback of the function. It reads and
// plays as it always did, it ends a game, it deletes a finished game and it deletes a profile.
// The database, not the function, removes the statements that go with those. Rolled forward
// again, today's function finds everything consistent. Statements add no rollback floor.
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { RELEASES, releaseFunction } from '../../previous-release';
import { db, uniqueSuffix } from '../client';
import { withoutGrace } from '../grace-kit';

const sql = db();
afterAll(() => sql.end());

const migration = readFileSync(new URL('../../../supabase/migrations/20261224120000_game_statements.sql', import.meta.url), 'utf8');
const rollback = new Error('rollback test transaction');
/** What the v0.9.0 site declares, and what a site that asks for statements adds. */
const TYPES = 'types=chess,chess960,yatzy,wordduel&contract=3';
const ASKING = `${TYPES}&statements=1`;
const OLD_BACKEND = RELEASES['v0.9.0'].backend.slice(0, 7);

/** The schema as it was before the migration. Statements other tests left go with the table, inside the transaction. */
const BEFORE = `
  drop trigger clear_statements_of_deleted_player on public.players;
  drop table public.game_statements;
  drop function public.clear_statements_of_deleted_player();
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

/** A hash of every row that existed before statements: proof that nothing was rewritten. */
async function snapshot(tx: TransactionSql) {
  const [row] = await tx`
    select md5(coalesce((select string_agg(g::text, '|' order by id) from games g), '')) as games,
           md5(coalesce((select string_agg(p::text, '|' order by game_id, seat) from game_participants p), '')) as seats,
           md5(coalesce((select string_agg(a::text, '|' order by id) from game_actions a), '')) as actions,
           md5(coalesce((select string_agg(c::text, '|' order by id) from challenges c), '')) as challenges,
           md5(coalesce((select string_agg(p::text, '|' order by id) from players p), '')) as players,
           md5(coalesce((select string_agg(n::text, '|' order by id) from player_notices n), '')) as notices,
           (select count(*)::int from games) as game_count`;
  return row;
}

describe('the statements migration', () => {
  it(`applies over existing games without changing them, and the v0.9.0 function ${OLD_BACKEND} reads, plays, ends, deletes a game and deletes a profile over populated statements`, async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe(BEFORE);
        // `old` is the function that was live with v0.9.0; `now` is today's.
        const old = apiOn(tx, released);
        const now = apiOn(tx, handleRequest);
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

        // ---- Records on the schema as it was, through the v0.9.0 function ----
        const started = async (from: Player, guests: Player[], body: object) => {
          const made = await old('POST', `/challenges?${TYPES}`, { credential: from.credential, body: { requestId: crypto.randomUUID(), ...body } });
          expect(made.status).toBe(201);
          let game: string | undefined;
          for (const guest of guests) {
            const r = await old('POST', `/challenges/${made.body.challenge.id}/accept?${TYPES}`, { credential: guest.credential });
            expect(r.status).toBe(200);
            game = r.body.game?.id ?? game;
          }
          return game!;
        };
        const act = async (api: typeof old, who: Player, gameId: string, action: object) => {
          const read = await api('GET', `/games/${gameId}?${TYPES}`, { credential: who.credential });
          const r = await api('POST', `/games/${gameId}/actions?${TYPES}`, {
            credential: who.credential,
            body: { requestId: crypto.randomUUID(), expectedRevision: read.body.game.revision, action },
          });
          expect(r.status).toBe(200);
          return r.body.game;
        };
        const chess = await started(arne, [harald], { type: 'chess', friendPlayerId: harald.id });
        await act(old, arne, chess, { type: 'move', from: 'e2', to: 'e4' });
        const toEnd = await started(arne, [ingrid], { type: 'chess', friendPlayerId: ingrid.id });
        const fischer = await started(harald, [ingrid], { type: 'chess960', friendPlayerId: ingrid.id });
        const table = await started(harald, [arne, ingrid], { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.id, ingrid.id] });
        const duel = await started(ingrid, [arne], { type: 'wordduel', language: 'no', friendPlayerId: arne.id });
        await act(old, ingrid, duel, { type: 'word', word: 'KVIST' });
        const over = await started(harald, [ingrid], { type: 'chess', friendPlayerId: ingrid.id });
        await act(old, harald, over, { type: 'resign' });
        const all = [chess, toEnd, fischer, table, duel, over];
        const seatedIn = (p: Player) => all.filter((id) => !(p === arne && (id === fischer || id === over)) && !(p === harald && (id === toEnd || id === duel)) && !(p === ingrid && id === chess));

        /** Everything one function answers these players, as text. */
        const reads = async (api: typeof old) => {
          const out: Record<string, string> = {};
          for (const p of [arne, harald, ingrid]) {
            for (const path of ['/games', '/history', '/opponents', '/challenges', '/notices', '/profile/deletion']) {
              out[`${p.name} ${path}`] = JSON.stringify((await api('GET', `${path}?${TYPES}`, { credential: p.credential })).body);
            }
            for (const id of seatedIn(p)) out[`${p.name} ${id}`] = JSON.stringify((await api('GET', `/games/${id}?${TYPES}`, { credential: p.credential })).body);
          }
          return out;
        };
        const before = await snapshot(tx);
        const readBefore = await reads(old);
        expect(Object.values(readBefore).filter((body) => body.includes('"error"'))).toEqual([]);

        // ---- The migration ----
        await tx.unsafe(migration);
        expect(await snapshot(tx)).toEqual(before);
        expect(await tx`select 1 from game_statements`).toHaveLength(0);
        // The earlier function answers what it answered; today's, not asked for statements, answers the same.
        expect(await reads(old)).toEqual(readBefore);
        // (But for the chess grace setting, which today's function names since #190.)
        expect(withoutGrace(await reads(now))).toEqual(readBefore);

        // ---- Statements, through today's function, at every game and seat ----
        const said = new Map<string, string>();
        const say = async (who: Player, gameId: string) => {
          const text = `${who.name} ved ${gameId.slice(0, 8)} ${run}`;
          const r = await now('POST', `/games/${gameId}/statement?${ASKING}`, { credential: who.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 0, op: 'publish', text } });
          expect([r.status, r.body.statements?.you]).toEqual([200, { text, version: 1 }]);
          said.set(`${who.id} ${gameId}`, text);
        };
        for (const p of [arne, harald, ingrid]) for (const id of seatedIn(p)) if (id !== over) await say(p, id);
        // The finished game refuses a publish; rows are put there as if written before it ended.
        expect((await now('POST', `/games/${over}/statement?${ASKING}`, { credential: harald.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 0, op: 'publish', text: 'For sent' } })).body.error.code).toBe('game_finished');
        for (const p of [harald, ingrid]) {
          await tx`insert into game_statements (game_id, player_id, text, version, request_id) values (${over}, ${p.id}, ${`${p.name} etter ${run}`}, 1, ${crypto.randomUUID()})`;
        }
        const count = async (where: { game?: string; player?: string } = {}) =>
          (await tx`select count(*)::int as n from game_statements where (${where.game ?? null}::uuid is null or game_id = ${where.game ?? null}) and (${where.player ?? null}::uuid is null or player_id = ${where.player ?? null})`)[0].n as number;
        expect(await count()).toBe(13);
        // Writing them changed no row that was there before.
        expect(await snapshot(tx)).toEqual(before);

        // ---- The function rolled back to v0.9.0, the schema left as it is ----
        // 1. It reads everything exactly as before statements existed, and is sent none of them.
        const readOld = await reads(old);
        expect(readOld).toEqual(readBefore);
        for (const body of Object.values(readOld)) for (const text of said.values()) expect(body).not.toContain(text);
        // Asked for statements, it does not know the parameter and answers the game alone; the route is not there.
        const asked = await old('GET', `/games/${chess}?${ASKING}`, { credential: arne.credential });
        expect(Object.keys(asked.body)).toEqual(['game']);
        expect((await old('POST', `/games/${chess}/statement?${ASKING}`, { credential: arne.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 1, op: 'clear' } })).status).toBe(404);
        expect((await old('GET', '/contract')).body.contract).not.toHaveProperty('statements');

        // 2. It plays on, and ends a game: the statements at those games are untouched.
        expect((await act(old, harald, chess, { type: 'move', from: 'e7', to: 'e5' })).moveCount).toBe(2);
        expect((await act(old, ingrid, toEnd, { type: 'resign' })).status).toBe('finished');
        expect([await count({ game: chess }), await count({ game: toEnd })]).toEqual([2, 2]);

        // 3. It deletes a finished game: every statement at it goes with it.
        const warning = await old('GET', `/games/${toEnd}/deletion?${TYPES}`, { credential: ingrid.credential });
        const warned = (warning.body.deletion.removesFromPlayWith as { id: string }[]).map((o) => o.id).join(',');
        expect((await old('DELETE', `/games/${toEnd}?${TYPES}&warned=${warned}`, { credential: ingrid.credential })).status).toBe(200);
        expect(await count({ game: toEnd })).toBe(0);
        expect(await count()).toBe(11);

        // 4. It deletes a profile: Arne's statements go everywhere, by the database, and nobody else's.
        expect(await count({ player: arne.id })).toBe(3); // chess, the Yatzy table, the duel
        const preview = await old('GET', `/profile/deletion?${TYPES}`, { credential: arne.credential });
        expect(preview.status).toBe(200);
        const deleted = await old('POST', `/profile/deletion?${TYPES}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), email: arne.email, impactToken: preview.body.deletion.impactToken },
        });
        expect([deleted.status, deleted.body.deleted]).toEqual([200, true]);
        expect(await count({ player: arne.id })).toBe(0);
        expect(await count()).toBe(8);
        for (const [key, text] of said) {
          if (!key.startsWith(arne.id)) continue;
          const [{ n }] = await tx`select count(*)::int as n from game_statements where position(${text} in text) > 0`;
          expect(n).toBe(0);
        }
        // Their seats are still there, as an anonymous record; no statement is without a seat.
        expect((await tx`select 1 from game_participants where player_id = ${arne.id}`).length).toBe(3);
        expect(await tx`select 1 from game_statements s where not exists (select 1 from game_participants p where p.game_id = s.game_id and p.player_id = s.player_id)`).toHaveLength(0);

        // ---- Rolled forward again: today's function over what the earlier one left ----
        const shown = async (who: Player, gameId: string) => (await now('GET', `/games/${gameId}?${ASKING}`, { credential: who.credential })).body;
        // The game Arne's deletion ended: Harald's own statement stands, nothing of Arne's is shown, and Harald may clear his.
        const ended = await shown(harald, chess);
        expect(ended.game.status).toBe('finished');
        expect(ended.statements).toEqual({ you: { text: said.get(`${harald.id} ${chess}`), version: 1 }, others: [], canPublish: false, canClear: true, limits: { characters: 280, lineBreaks: 2 } });
        expect((await now('POST', `/games/${chess}/statement?${ASKING}`, { credential: harald.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 1, op: 'clear' } })).status).toBe(200);
        // The table plays on without Arne: the others' statements are there, and they can write.
        const atTable = await shown(ingrid, table);
        expect(atTable.game.status).toBe('active');
        expect(atTable.statements.others).toEqual([{ seat: 'p1', text: said.get(`${harald.id} ${table}`) }]);
        const more = await now('POST', `/games/${table}/statement?${ASKING}`, { credential: ingrid.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 1, op: 'publish', text: `Videre ${run}` } });
        expect([more.status, more.body.statements.you.version]).toEqual([200, 2]);
        // The duel Arne left: Ingrid's statement stands, read-only for publishing.
        expect((await shown(ingrid, duel)).statements).toMatchObject({ you: { text: said.get(`${ingrid.id} ${duel}`), version: 1 }, others: [], canPublish: false });
        // The finished game nobody touched keeps both statements.
        expect((await shown(harald, over)).statements.others).toEqual([{ seat: expect.any(String), text: `Ingrid etter ${run}` }]);
        // Arne is nobody now, to either function.
        for (const api of [old, now]) expect((await api('GET', `/games/${chess}?${ASKING}`, { credential: arne.credential })).status).toBe(401);
        // The deleted game is gone for today's function too, and nothing can be written at it.
        expect((await now('POST', `/games/${toEnd}/statement?${ASKING}`, { credential: ingrid.credential, body: { requestId: crypto.randomUUID(), expectedVersion: 1, op: 'clear' } })).status).toBe(404);
        expect(await count({ game: toEnd })).toBe(0);

        throw rollback;
      }),
    ).rejects.toBe(rollback);
    // Rolled back: the table is as it was before the rehearsal.
    expect((await sql`select to_regclass('public.game_statements') as t`)[0].t).toBe('game_statements');
  }, 120_000);
});
