// Yatzy resignation (#135) needs no migration, so this is not a migration rehearsal and it
// changes no schema. A resignation saves the table under schema
// version 2 of the same game type, in the same columns. This rehearses both directions of a
// mixed deployment with the real previous function (v0.6.0, from git), inside a rolled-back
// transaction: on the current schema the previous function plays tables exactly as it did, and
// after a rollback it finds a table with a resigned seat to be one it cannot read. It leaves
// such a table out, refuses every request about it, changes nothing in it, and everything else
// keeps working. Rolled forward again, the table is there as it was left.
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../supabase/functions/game-api/api';
import { PREVIOUS_VERSION, previousFunction } from '../previous-release';
import { db, uniqueSuffix } from './client';

const sql = db();
afterAll(() => sql.end());

const rollback = new Error('rollback test transaction');
const OLD = 'types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=3`;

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

const rowOf = async (tx: TransactionSql, gameId: string) =>
  (await tx`select md5(g::text) as game, (select md5(string_agg(a::text, '|' order by a.revision)) from game_actions a where a.game_id = g.id) as actions
              from games g where g.id = ${gameId}`)[0];

describe('a table with a resigned seat and a function from before resignations', () => {
  it(`is unreadable to the ${PREVIOUS_VERSION} function and untouched by it, while everything else works; rolled forward it is as it was left`, async () => {
    await expect(
      sql.begin(async (tx) => {
        const now = apiOn(tx, handleRequest);
        const then = apiOn(tx, previous);
        const run = uniqueSuffix();
        const enter = async (name: string) => {
          const r = await now('POST', '/players', { body: { email: `${name}-${run}@example.test`, displayName: `${name} ${run}` } });
          expect(r.status).toBe(201);
          return { id: r.body.player.id as string, credential: r.body.deviceCredential as string, email: `${name}-${run}@example.test` };
        };
        const act = (api: typeof now, query: string, credential: string, gameId: string, revision: number, action: unknown) =>
          api('POST', `/games/${gameId}/actions?${query}`, { credential, body: { requestId: crypto.randomUUID(), expectedRevision: revision, action } });
        const [arne, harald, william] = [await enter('Arne'), await enter('Harald'), await enter('William')];
        for (const guest of [harald, william]) {
          const chess = await now('POST', `/games?${OLD}`, { credential: arne.credential, body: { friendEmail: guest.email, requestId: crypto.randomUUID() } });
          expect((await now('POST', `/invitations/redeem?${OLD}`, { credential: guest.credential, body: { token: chess.body.invitation.token } })).status).toBe(200);
        }
        const seat = (mode: string) =>
          now('POST', `/games?${OLD}`, { credential: arne.credential, body: { type: 'yatzy', mode, friendPlayerIds: [harald.id, william.id], requestId: crypto.randomUUID() } });

        // Forward compatibility first: a table made and played by the current function, nobody
        // resigned, is played on by the previous function with the same answers.
        const plain = (await seat('free')).body.game;
        expect((await act(now, NEW, arne.credential, plain.id, 0, { type: 'throw', keep: [] })).status).toBe(200);
        const seenNow = await now('GET', `/games/${plain.id}?${OLD}`, { credential: harald.credential });
        expect(await then('GET', `/games/${plain.id}?${OLD}`, { credential: harald.credential })).toEqual(seenNow);
        expect((await act(then, OLD, arne.credential, plain.id, 1, { type: 'score', row: 'chance' })).status).toBe(200);
        expect((await now('GET', `/games/${plain.id}?${NEW}`, { credential: arne.credential })).body.game).toMatchObject({ schemaVersion: 1, revision: 2, turn: 'p2' });

        // The previous function has no table resignation at all.
        const noSuch = await act(then, OLD, arne.credential, plain.id, 2, { type: 'resign' });
        expect(noSuch.status).toBe(422);
        expect(noSuch.body.error.code).toBe('unsupported_action');

        // Two tables with a resigned seat: one still played, one ended by resignation.
        const active = (await seat('forced')).body.game;
        expect((await act(now, NEW, arne.credential, active.id, 0, { type: 'throw', keep: [] })).status).toBe(200);
        expect((await act(now, NEW, william.credential, active.id, 1, { type: 'resign' })).body.game).toMatchObject({ schemaVersion: 2, status: 'active' });
        const ended = (await seat('free')).body.game;
        await act(now, NEW, arne.credential, ended.id, 0, { type: 'resign' });
        expect((await act(now, NEW, harald.credential, ended.id, 1, { type: 'resign' })).body.game).toMatchObject({ status: 'finished', termination: 'resignation' });
        const left = { active: await rowOf(tx, active.id), ended: await rowOf(tx, ended.id) };
        const listedNow = await now('GET', `/games?${NEW}`, { credential: arne.credential });
        const tablesNow = await now('GET', `/history?${NEW}`, { credential: arne.credential });

        // Rolled back: the previous function leaves both out and refuses everything about them.
        for (const player of [arne, harald, william]) {
          const games = await then('GET', `/games?${OLD}`, { credential: player.credential });
          expect(games.status).toBe(200);
          const ids = games.body.games.map((g: { id: string }) => g.id);
          expect(ids).toContain(plain.id);
          expect(ids).not.toContain(active.id);
          expect(ids).not.toContain(ended.id);
          const history = await then('GET', `/history?${OLD}`, { credential: player.credential });
          expect(history.status).toBe(200);
          expect((history.body.tables as { id: string }[]).map((t) => t.id)).not.toContain(ended.id);
          for (const id of [active.id, ended.id]) {
            const opened = await then('GET', `/games/${id}?${OLD}`, { credential: player.credential });
            expect(opened.status).toBe(422);
            expect(opened.body.error.code).toBe('unsupported_game');
          }
        }
        for (const action of [{ type: 'throw', keep: [0] }, { type: 'score', row: 'ones' }, { type: 'resign' }]) {
          const refused = await act(then, OLD, arne.credential, active.id, 2, action);
          expect(refused.status).toBe(422);
          expect(refused.body.error.code).toBe('unsupported_game');
        }
        const removal = await then('DELETE', `/games/${ended.id}?${OLD}&warned=`, { credential: arne.credential });
        expect(removal.status).toBe(422);
        // Chess and the plain table keep working under the previous function.
        expect((await act(then, OLD, harald.credential, plain.id, 2, { type: 'throw', keep: [] })).status).toBe(200);
        const opponents = await then('GET', '/opponents', { credential: arne.credential });
        expect(opponents.body.opponents.map((o: { id: string }) => o.id).sort()).toEqual([harald.id, william.id].sort());

        // Nothing in either table changed, and rolled forward they are as they were left.
        expect({ active: await rowOf(tx, active.id), ended: await rowOf(tx, ended.id) }).toEqual(left);
        const listedAgain = await now('GET', `/games?${NEW}`, { credential: arne.credential });
        const pick = (answer: typeof listedNow, id: string) => answer.body.games.find((g: { id: string }) => g.id === id);
        expect(pick(listedAgain, active.id)).toEqual(pick(listedNow, active.id));
        expect((await now('GET', `/history?${NEW}`, { credential: arne.credential })).body.tables).toEqual(tablesNow.body.tables);
        expect((await act(now, NEW, arne.credential, active.id, 2, { type: 'score', row: 'ones' })).status).toBe(200);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
