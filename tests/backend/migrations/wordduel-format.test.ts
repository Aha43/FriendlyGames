// The Word duel storage proposal (#175), against the real local backend. Nothing applies
// supabase/proposals/wordduel_games.sql for real: here it is applied inside a transaction that is
// rolled back. First chess, Fischer Random and Yatzy records are made through the API on today's
// schema; the proposal is applied over them and no existing row changes; then rows shaped as #176
// will write them are held by the widened checks, and wrong shapes are still refused.
//
// Last, today's function is run over those rows. It has no Word duel adapter, and in what
// matters here it is the released function 4317032 (supabase/functions/game-api/profile.ts and
// the list and read paths are unchanged since): this is what a rollback of the function would
// meet once duels exist, and why the first duel-aware backend is the rollback floor.
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { play, type Play } from '../../../supabase/functions/_shared/wordduel/fixtures';
import { replay, viewFor, type WordDuelRecord } from '../../../supabase/functions/_shared/wordduel/rules';
import { db, uniqueSuffix } from '../client';

const sql = db();
afterAll(() => sql.end());

const proposal = readFileSync(new URL('../../../supabase/proposals/wordduel_games.sql', import.meta.url), 'utf8');
const rollback = new Error('rollback test transaction');
const TYPES = 'types=chess,chess960,yatzy&contract=3';
/** What a site that knows Word duel would ask for. Today's function drops the unknown type. */
const WITH_DUEL = 'types=chess,chess960,yatzy,wordduel&contract=3';

/** The API on this transaction: its own transactions become savepoints. */
function apiOn(tx: TransactionSql) {
  const db = new Proxy(tx, {
    get: (target, prop) =>
      prop === 'begin' ? (fn: (t: TransactionSql) => unknown) => target.savepoint(fn) : Reflect.get(target, prop),
  }) as unknown as Sql;
  return async (method: string, path: string, options: { credential?: string; body?: unknown } = {}) => {
    const response = await handleRequest(
      new Request(`http://api.test/functions/v1/game-api${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(options.credential ? { 'x-device-credential': options.credential } : {}) },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      db,
      { allowedOrigins: null, commit: null },
    );
    return { status: response.status, body: await response.json() };
  };
}

/** A hash of every row a game is made of: proof that nothing was rewritten. */
async function snapshot(tx: TransactionSql) {
  const [row] = await tx`
    select md5(coalesce((select string_agg(g::text, '|' order by id) from games g), '')) as games,
           md5(coalesce((select string_agg(p::text, '|' order by game_id, seat) from game_participants p), '')) as seats,
           md5(coalesce((select string_agg(i::text, '|' order by game_id) from game_invitations i), '')) as invitations,
           md5(coalesce((select string_agg(a::text, '|' order by id) from game_actions a), '')) as actions,
           md5(coalesce((select string_agg(c::text, '|' order by id) from challenges c), '')) as challenges,
           (select count(*)::int from games) as game_count`;
  return row;
}

const SEAT = ['p1', 'p2'] as const;

describe('the Word duel storage proposal', () => {
  it('applies over chess, Fischer Random and Yatzy records without changing them, holds the new shape, and shows what a function without the type does with it', async () => {
    await expect(
      sql.begin(async (tx) => {
        const api = apiOn(tx);
        const run = uniqueSuffix();
        const enter = async (name: string) => {
          const email = `${name.toLowerCase()}-${run}@example.test`;
          const r = await api('POST', '/players', { body: { email, displayName: `${name} ${run}` } });
          expect(r.status).toBe(201);
          return { id: r.body.player.id as string, credential: r.body.deviceCredential as string, email };
        };
        const [arne, harald, ingrid, solo] = [await enter('Arne'), await enter('Harald'), await enter('Ingrid'), await enter('Solo')];
        type Player = typeof arne;
        for (const friend of [harald, ingrid, solo]) {
          const made = await api('POST', '/friend-invitations', { credential: arne.credential, body: { requestId: crypto.randomUUID() } });
          expect(made.status).toBe(201);
          expect((await api('POST', '/friend-invitations/accept', { credential: friend.credential, body: { token: made.body.invitation.token } })).status).toBe(200);
        }

        // ---- Records on today's schema, through the API ----
        const challenged = async (from: Player, body: object) => {
          const made = await api('POST', `/challenges?${TYPES}`, { credential: from.credential, body: { requestId: crypto.randomUUID(), ...body } });
          expect(made.status).toBe(201);
          return made.body.challenge.id as string;
        };
        const accepted = async (who: Player, id: string) => {
          const r = await api('POST', `/challenges/${id}/accept?${TYPES}`, { credential: who.credential });
          expect(r.status).toBe(200);
          return r.body.game?.id as string | undefined;
        };
        const act = async (who: Player, gameId: string, action: object) => {
          const read = await api('GET', `/games/${gameId}?${TYPES}`, { credential: who.credential });
          const r = await api('POST', `/games/${gameId}/actions?${TYPES}`, {
            credential: who.credential,
            body: { requestId: crypto.randomUUID(), expectedRevision: read.body.game.revision, action },
          });
          expect(r.status).toBe(200);
        };
        // A finished chess game (a move, then a resignation), a finished Fischer Random game, a
        // chess game under way, a Yatzy table with throws made, and a challenge still unanswered.
        const chessId = (await accepted(harald, await challenged(arne, { type: 'chess', friendPlayerId: harald.id })))!;
        await act(arne, chessId, { type: 'move', from: 'e2', to: 'e4' });
        await act(harald, chessId, { type: 'resign' });
        const fischerId = (await accepted(ingrid, await challenged(arne, { type: 'chess960', friendPlayerId: ingrid.id })))!;
        await act(ingrid, fischerId, { type: 'resign' });
        const runningId = (await accepted(harald, await challenged(arne, { type: 'chess', friendPlayerId: harald.id })))!;
        await act(arne, runningId, { type: 'move', from: 'd2', to: 'd4' });
        const tableChallenge = await challenged(arne, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
        await accepted(harald, tableChallenge);
        const tableId = (await accepted(ingrid, tableChallenge))!;
        await act(arne, tableId, { type: 'throw', keep: [] });
        await challenged(ingrid, { type: 'chess', friendPlayerId: arne.id });

        // Today's schema has no Word duel, in any of the widened places.
        const refused = async (statement: () => Promise<unknown>, pattern = /violates check constraint/) =>
          expect(tx.savepoint(statement as never)).rejects.toThrow(pattern);
        const duelRow = (status: string, result: string | null, termination: string | null, record: WordDuelRecord, revision: number) => tx`
          insert into games (game_type, schema_version, status, result, termination, revision, payload, created_by)
          values ('wordduel', 1, ${status}, ${result}, ${termination}, ${revision}, ${tx.json(record as never)}, ${arne.id})
          returning id`;
        await refused(() => duelRow('active', null, null, play('en', []), 0));
        await refused(() => tx`update games set result = 'none', termination = 'left-setup', status = 'finished' where id = ${runningId}`);
        await refused(() => tx`
          insert into game_actions (game_id, player_id, request_id, kind, move, revision)
          values (${runningId}, ${arne.id}, gen_random_uuid(), 'guess', 'attempt:1', 1000)`);

        const reads = async () => ({
          games: (await api('GET', `/games?${TYPES}`, { credential: arne.credential })).body,
          history: (await api('GET', `/history?${TYPES}`, { credential: arne.credential })).body,
          chess: (await api('GET', `/games/${chessId}?${TYPES}`, { credential: harald.credential })).body,
          table: (await api('GET', `/games/${tableId}?${TYPES}`, { credential: ingrid.credential })).body,
          challenges: (await api('GET', `/challenges?${TYPES}`, { credential: arne.credential })).body,
          opponents: (await api('GET', '/opponents?friends=1', { credential: arne.credential })).body,
        });
        const readsBefore = await reads();
        expect(readsBefore.games.games).toHaveLength(4);
        expect(readsBefore.chess.game).toMatchObject({ status: 'finished', result: 'white', termination: 'resignation' });

        // ---- The proposal rewrites none of them, and every client reads what it read ----
        const before = await snapshot(tx);
        await tx.unsafe(proposal);
        expect(await snapshot(tx)).toEqual(before);
        expect(await reads()).toEqual(readsBefore);
        // And the old types still play on the widened checks.
        await act(harald, runningId, { type: 'move', from: 'd7', to: 'd5' });
        await act(arne, tableId, { type: 'throw', keep: [] });

        // ---- Rows as #176 will write them ----
        const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];
        const duel = async (script: Play[], seats: [Player, Player], status: string, result: string | null, termination: string | null, language: 'en' | 'no' = 'en') => {
          const record = play(language, script);
          const [{ id }] = await duelRow(status, result, termination, record, script.length);
          for (const [i, player] of seats.entries()) await tx`insert into game_participants (game_id, player_id, seat) values (${id}, ${player.id}, ${SEAT[i]})`;
          // One action row per accepted step, holding no word: a guess is its attempt number.
          const attempts = [0, 0];
          for (const [i, [type, seat]] of script.entries()) {
            const move = type === 'guess' ? `attempt:${++attempts[seat]}` : null;
            await tx`
              insert into game_actions (game_id, player_id, request_id, kind, move, revision)
              values (${id}, ${seats[seat].id}, gen_random_uuid(), ${type}, ${move}, ${i + 1})`;
          }
          return { id: id as string, record };
        };
        const open: Play[] = [['word', 0, 'gra\u030ate'], ['word', 1, 'ørret']];
        const running = await duel([...open, ['guess', 0, 'blåbæ'], ['guess', 1, 'SLOTH'], ['guess', 0, 'ærlig']], [arne, harald], 'active', null, null, 'no');
        const setup = await duel([['word', 1, 'crane']], [ingrid, harald], 'active', null, null);
        const complete = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'crane'], ...WRONG.map((word): Play => ['guess', 1, word])], [arne, ingrid], 'finished', 'p1', 'duel-complete');
        const drawn = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'crane'], ['guess', 1, 'plant']], [solo, arne], 'finished', 'draw', 'duel-complete');
        const forfeit = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 1, 'sloth'], ['resign', 1]], [solo, arne], 'finished', 'p1', 'resignation');
        const noResult = await duel([['word', 0, 'plant'], ['leave', 1]], [solo, arne], 'finished', 'none', 'left-setup');

        // What was stored is the record, letter for letter: the Norwegian word typed decomposed
        // is there composed, once, and replays.
        const [saved] = await tx`select payload, payload::text as text from games where id = ${running.id}`;
        expect(saved.payload).toEqual(running.record);
        const state = replay(saved.payload);
        expect('error' in state).toBe(false);
        expect('error' in state ? null : state.seats[0].secret).toBe('GR\u00c5TE');
        expect((saved.text as string).match(/ØRRET/g)).toHaveLength(1);
        // The game that ended with no result holds no word at all, in any of its rows.
        const [gone] = await tx`
          select g.payload::text || coalesce((select string_agg(a::text, '|') from game_actions a where a.game_id = g.id), '') as everything
            from games g where g.id = ${noResult.id}`;
        expect(gone.everything).not.toContain('PLANT');
        expect(replay(noResult.record)).toMatchObject({ outcome: { kind: 'none', by: 1 } });
        // No action row of any duel holds a word, and no row a secret the other player lacks.
        const actions = await tx`select kind, move from game_actions where game_id in ${tx([running.id, setup.id, complete.id, drawn.id, forfeit.id, noResult.id])}`;
        for (const { kind, move } of actions) {
          if (kind === 'guess') expect(move).toMatch(/^attempt:[1-6]$/);
          else expect(move).toBeNull();
        }
        expect(actions.map(({ kind }) => kind).sort().filter((kind, i, all) => all.indexOf(kind) === i)).toEqual(['guess', 'leave', 'resign', 'word']);

        // Shapes the widened checks still refuse.
        const action = (kind: string, move: string | null) => () => tx`
          insert into game_actions (game_id, player_id, request_id, kind, move, revision)
          values (${running.id}, ${arne.id}, gen_random_uuid(), ${kind}, ${move}, 1000)`;
        for (const [kind, move] of [
          ['guess', null], ['guess', 'attempt:0'], ['guess', 'attempt:7'], ['guess', 'attempt:1 '], ['guess', 'CRANE'], ['guess', 'ØRRET'], ['guess', 'attempt:1:CRANE'],
          ['word', 'CRANE'], ['word', 'attempt:1'], ['leave', 'p1'], ['resign', 'attempt:1'], ['move', 'attempt:1'], ['peek', null],
        ] as [string, string | null][]) {
          await refused(action(kind, move));
        }
        await refused(() => tx`update games set result = 'p3', termination = 'duel-complete', status = 'finished' where id = ${running.id}`);
        await refused(() => tx`update games set result = 'none', termination = 'abandoned', status = 'finished' where id = ${running.id}`);
        // No result is still a result to `finished_has_result`: a finished game needs both
        // columns, and a game with both is finished.
        await refused(() => tx`update games set status = 'finished', result = 'none' where id = ${running.id}`);
        await refused(() => tx`update games set status = 'finished', termination = 'left-setup' where id = ${running.id}`);
        await refused(() => tx`update games set result = 'none', termination = 'left-setup' where id = ${running.id}`);
        await refused(() => tx`insert into game_participants (game_id, player_id, seat) values (${running.id}, ${ingrid.id}, 'p5')`);
        // One player per seat and one seat per player, as for every game.
        await refused(() => tx`insert into game_participants (game_id, player_id, seat) values (${running.id}, ${ingrid.id}, 'p1')`, /duplicate key/);
        await refused(() => tx`insert into game_participants (game_id, player_id, seat) values (${running.id}, ${arne.id}, 'p3')`, /duplicate key/);

        // A finished duel is frozen like any finished game, with or without a result...
        for (const { id } of [complete, drawn, forfeit, noResult]) {
          await refused(() => tx`update games set payload = '{}' where id = ${id}`, /is finished/);
          await refused(() => tx`update games set result = 'p2' where id = ${id}`, /is finished/);
        }
        // ...and can be deleted, which takes its seats and actions with it: no copy stays.
        await tx`delete from games where id = ${drawn.id}`;
        const [left] = await tx`
          select (select count(*)::int from game_participants where game_id = ${drawn.id}) as seats,
                 (select count(*)::int from game_actions where game_id = ${drawn.id}) as actions`;
        expect(left).toEqual({ seats: 0, actions: 0 });

        // What the rules module would send each player of the running duel: checked here on the
        // stored row, so that the proof covers what was read back from the database.
        const stored = replay(saved.payload);
        if ('error' in stored) throw new Error('not replayable');
        expect(JSON.stringify(viewFor(stored, 0))).not.toMatch(/ØRRET|SLOTH/);
        expect(JSON.stringify(viewFor(stored, 1))).not.toMatch(/GRÅTE|BLÅBÆ|ÆRLIG/);

        // ---- A function without the type, over these rows (a rollback to 4317032 meets this) ----
        // Lists and history leave the duels out and are otherwise what they were.
        const lists = await api('GET', `/games?${WITH_DUEL}`, { credential: arne.credential });
        expect(lists.status).toBe(200);
        expect(lists.body.games.map((g: { id: string }) => g.id).sort()).toEqual([chessId, fischerId, runningId, tableId].sort());
        expect(JSON.stringify(lists.body)).not.toMatch(/wordduel|GRÅTE|ØRRET|PLANT/);
        const history = await api('GET', `/history?${WITH_DUEL}`, { credential: arne.credential });
        expect(history.body).toEqual(readsBefore.history);
        // A duel asked for by its ID is refused whole: no payload, no word.
        for (const id of [running.id, complete.id, noResult.id]) {
          const read = await api('GET', `/games/${id}?${WITH_DUEL}`, { credential: arne.credential });
          expect(read.status).toBe(422);
          expect(read.body.error.code).toBe('unsupported_game');
          expect(JSON.stringify(read.body)).not.toMatch(/GRÅTE|ØRRET|PLANT|CRANE|payload/);
        }
        const guess = await api('POST', `/games/${running.id}/actions?${WITH_DUEL}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), expectedRevision: 5, action: { type: 'guess', word: 'ØRRET' } },
        });
        expect(guess.status).toBe(422);
        expect(guess.body.error.code).toBe('unsupported_game');
        const resign = await api('POST', `/games/${running.id}/actions?${WITH_DUEL}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), expectedRevision: 5, action: { type: 'resign' } },
        });
        expect(resign.status).toBe(422);
        // Nothing of the duels was changed by any of that.
        const [untouched] = await tx`select payload, revision, status from games where id = ${running.id}`;
        expect(untouched).toMatchObject({ payload: running.record, revision: 5, status: 'active' });

        // THE LIMIT: a player in an unfinished duel cannot delete their profile on such a function.
        // It refuses, safely and whole: nothing is resigned, deleted or signed out.
        for (const stuck of [harald, ingrid]) {
          const preview = await api('GET', '/profile/deletion', { credential: stuck.credential });
          expect(preview.status).toBe(422);
          expect(preview.body.error.code).toBe('unsupported_game');
          const attempt = await api('POST', '/profile/deletion', {
            credential: stuck.credential,
            body: { requestId: crypto.randomUUID(), email: stuck.email, impactToken: 'x'.repeat(43) },
          });
          expect(attempt.status).toBeGreaterThanOrEqual(400);
          expect((await api('GET', '/me', { credential: stuck.credential })).status).toBe(200);
        }
        expect((await tx`select status from games where id in ${tx([running.id, setup.id, runningId, tableId])}`).map(({ status }) => status)).toEqual(['active', 'active', 'active', 'active']);
        // A player whose duels are all finished is not held back: the finished ones are kept, as
        // every finished game is, with the player's seat made anonymous.
        const free = await api('GET', '/profile/deletion', { credential: solo.credential });
        expect(free.status).toBe(200);
        const deleted = await api('POST', '/profile/deletion', {
          credential: solo.credential,
          body: { requestId: crypto.randomUUID(), email: solo.email, impactToken: free.body.deletion.impactToken },
        });
        expect(deleted.status).toBe(200);
        const [kept] = await tx`select status, result, payload from games where id = ${forfeit.id}`;
        expect(kept).toMatchObject({ status: 'finished', result: 'p1', payload: forfeit.record });

        throw rollback;
      }),
    ).rejects.toBe(rollback);

    // Nothing of the rehearsal is left: the checks are today's, and no duel row exists.
    const checks = await sql`
      select conname, pg_get_constraintdef(oid) as definition from pg_constraint
       where conname in ('games_game_type_check', 'games_result_check', 'games_termination_check', 'game_actions_kind_check', 'game_actions_move_check', 'move_has_notation')`;
    expect(checks).toHaveLength(6);
    for (const { definition } of checks) expect(definition).not.toMatch(/wordduel|left-setup|duel-complete|'none'|'guess'|attempt/);
    const [{ duels }] = await sql`select count(*)::int as duels from games where game_type = 'wordduel'`;
    expect(duels).toBe(0);
  });
});
