// The Word duel migration (#176; reviewed as a proposal in #175), rehearsed against the real
// local backend inside a transaction that is rolled back.
//
// The checks are first put back as they were, and chess, Fischer Random and Yatzy records are
// made through the function that was live with v0.8.0 (`4317032`, from git). The migration is
// applied over them: no existing row changes, and both that function and today's read what they
// read before. Duels are then made and played through today's API, and the stored rows are
// looked at.
//
// Last, the v0.8.0 function is run over those rows. It has no Word duel adapter: this is what a
// rollback of the function would meet once duels exist. It is a LIMITED compatibility check, not
// a supported rollback: data is safe and every duel is hidden, but a player in an unfinished
// duel cannot delete their profile under it. The first duel-aware function is the rollback floor.
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../../supabase/functions/game-api/api';
import { replay, viewFor } from '../../../supabase/functions/_shared/wordduel/rules';
import { RELEASES, releaseFunction } from '../../previous-release';
import { db, uniqueSuffix } from '../client';
import { withoutGrace } from '../grace-kit';

const sql = db();
afterAll(() => sql.end());

const migration = readFileSync(new URL('../../../supabase/migrations/20261220120000_wordduel_games.sql', import.meta.url), 'utf8');
const rollback = new Error('rollback test transaction');
/** What the v0.8.0 site declares. */
const TYPES = 'types=chess,chess960,yatzy&contract=3';
/** What a site that knows Word duel declares. The v0.8.0 function drops the unknown type. */
const WITH_DUEL = 'types=chess,chess960,yatzy,wordduel&contract=3';
const OLD_BACKEND = RELEASES['v0.8.0'].backend.slice(0, 7);

/**
 * The six checks as they were before the migration (20261111120000_yatzy_games.sql). Duels
 * other tests left on this database cannot exist under them and are removed first, inside the
 * transaction.
 */
const BEFORE = `
  delete from public.games where game_type = 'wordduel';
  alter table public.games drop constraint games_game_type_check;
  alter table public.games add constraint games_game_type_check check (game_type in ('chess', 'chess960', 'yatzy'));
  alter table public.games drop constraint games_result_check;
  alter table public.games add constraint games_result_check check (result in ('white', 'black', 'draw', 'scored'));
  alter table public.games drop constraint games_termination_check;
  alter table public.games add constraint games_termination_check
    check (termination in ('checkmate', 'resignation', 'stalemate', 'insufficient-material', 'threefold-repetition', 'fifty-move-rule', 'scorecards-complete'));
  alter table public.game_actions drop constraint game_actions_kind_check;
  alter table public.game_actions add constraint game_actions_kind_check check (kind in ('move', 'resign', 'castle', 'throw', 'score'));
  alter table public.game_actions drop constraint game_actions_move_check;
  alter table public.game_actions add constraint game_actions_move_check
    check (
      (kind in ('move', 'castle') and move ~ '^[a-h][1-8][a-h][1-8][qrbn]?$')
      or (kind = 'throw' and move ~ '^keep:(0?1?2?3?4?)$' and char_length(move) <= 9)
      or (kind = 'score' and move ~ '^row:[a-zA-Z]{3,13}$')
      or (kind = 'resign' and move is null)
    );
  alter table public.game_actions drop constraint move_has_notation;
  alter table public.game_actions add constraint move_has_notation check ((kind in ('move', 'castle', 'throw', 'score')) = (move is not null));
`;

type Handler = typeof handleRequest;
let released: Handler;
beforeAll(async () => {
  released = await releaseFunction('v0.8.0');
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


describe('the Word duel migration', () => {
  it(`applies over chess, Fischer Random and Yatzy records without changing them, holds what the API writes for a duel, and is safe under the v0.8.0 function ${OLD_BACKEND}`, async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe(BEFORE);
        // `api` is the function that was live with v0.8.0; `now` is today's.
        const api = apiOn(tx, released);
        const now = apiOn(tx, handleRequest);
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

        // ---- Records on the schema as it was, through the v0.8.0 function ----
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

        // That schema has no Word duel, in any of the places the migration widens.
        const refused = async (statement: () => Promise<unknown>, pattern = /violates check constraint/) =>
          expect(tx.savepoint(statement as never)).rejects.toThrow(pattern);
        await refused(() => tx`
          insert into games (game_type, schema_version, status, payload, created_by)
          values ('wordduel', 1, 'active', '{"schemaVersion":1,"language":"en","log":[]}'::jsonb, ${arne.id})`);
        await refused(() => tx`update games set result = 'none', termination = 'left-setup', status = 'finished' where id = ${runningId}`);
        await refused(() => tx`
          insert into game_actions (game_id, player_id, request_id, kind, move, revision)
          values (${runningId}, ${arne.id}, gen_random_uuid(), 'guess', 'attempt:1', 1000)`);

        // Everything here happens at one instant. Games that last changed at the same instant had
        // no defined order under the v0.8.0 function and are ordered by ID under today's (#176): the
        // two lists are compared as the same games, each exactly as answered, in any order.
        const sameInstant = (body: { games: { id: string }[] }) => ({ ...body, games: [...body.games].sort((a, b) => a.id.localeCompare(b.id)) });
        const reads = async (as: typeof api) => ({
          games: sameInstant((await as('GET', `/games?${TYPES}`, { credential: arne.credential })).body),
          history: (await as('GET', `/history?${TYPES}`, { credential: arne.credential })).body,
          chess: (await as('GET', `/games/${chessId}?${TYPES}`, { credential: harald.credential })).body,
          table: (await as('GET', `/games/${tableId}?${TYPES}`, { credential: ingrid.credential })).body,
          challenges: (await as('GET', `/challenges?${TYPES}`, { credential: arne.credential })).body,
          notices: (await as('GET', `/notices?${TYPES}`, { credential: arne.credential })).body,
          opponents: (await as('GET', '/opponents?friends=1', { credential: arne.credential })).body,
          deletion: (await as('GET', `/profile/deletion?${TYPES}`, { credential: solo.credential })).body,
        });
        const readsBefore = await reads(api);
        expect(readsBefore.games.games).toHaveLength(4);
        expect(readsBefore.chess.game).toMatchObject({ status: 'finished', result: 'white', termination: 'resignation' });
        // Today's site on that function (#177): the contract does not say Word duel, which is what
        // keeps the card out of Start a game; and a duel challenge sent anyway, declared the way
        // today's site declares itself, is refused by name with nothing made.
        const SITE_NOW = 'types=chess,chess960,yatzy,wordduel&contract=3';
        expect((await api('GET', '/contract')).body.contract).not.toHaveProperty('wordDuel');
        const beforeAsk = await snapshot(tx);
        const asked = await api('POST', `/challenges?${SITE_NOW}`, {
          credential: arne.credential,
          body: { requestId: crypto.randomUUID(), type: 'wordduel', language: 'no', friendPlayerId: harald.id },
        });
        expect([asked.status, asked.body.error?.code]).toEqual([400, 'unsupported_game_type']);
        expect(await snapshot(tx)).toEqual(beforeAsk);
        // What it does hold is read by today's site as before.
        expect((await api('GET', `/games?${SITE_NOW}`, { credential: arne.credential })).body.games).toHaveLength(4);
        // Today's function, before its own migration: for a site that asks for no duel it answers
        // what the v0.8.0 function answers, to the letter (but for the chess grace setting it has
        // named since #190, which is left out of the comparison).
        expect(withoutGrace(await reads(now))).toEqual(readsBefore);

        // ---- The migration rewrites none of them, and every client reads what it read ----
        const before = await snapshot(tx);
        await tx.unsafe(migration);
        expect(await snapshot(tx)).toEqual(before);
        expect(await reads(api)).toEqual(readsBefore);
        expect(withoutGrace(await reads(now))).toEqual(readsBefore);
        // And the old types still play on the widened checks.
        await act(harald, runningId, { type: 'move', from: 'd7', to: 'd5' });
        await act(arne, tableId, { type: 'throw', keep: [] });

        // ---- Duels, made and played through today's API ----
        const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];
        type Step = ['word' | 'guess', 0 | 1, string] | ['leave' | 'resign', 0 | 1];
        const duel = async (script: Step[], seats: [Player, Player], language: 'en' | 'no' = 'en') => {
          const made = await now('POST', `/challenges?${WITH_DUEL}`, { credential: seats[0].credential, body: { requestId: crypto.randomUUID(), type: 'wordduel', language, friendPlayerId: seats[1].id } });
          expect(made.status).toBe(201);
          const accepted = await now('POST', `/challenges/${made.body.challenge.id}/accept?${WITH_DUEL}`, { credential: seats[1].credential });
          expect(accepted.status).toBe(200);
          const id = accepted.body.game.id as string;
          const attempts = [0, 0];
          for (const [type, seat, word] of script) {
            const action = type === 'guess' ? { type, word, attempt: ++attempts[seat] } : type === 'word' ? { type, word } : { type };
            const done = await now('POST', `/games/${id}/actions?${WITH_DUEL}`, { credential: seats[seat].credential, body: { requestId: crypto.randomUUID(), action } });
            expect(done.status).toBe(200);
          }
          const [{ payload }] = await tx`select payload from games where id = ${id}`;
          return { id, record: payload as { log: unknown[] } };
        };
        const open: Step[] = [['word', 0, 'gra\u030ate'], ['word', 1, 'ørret']];
        const running = await duel([...open, ['guess', 0, 'blåbæ'], ['guess', 1, 'SLOTH'], ['guess', 0, 'ærlig']], [arne, harald], 'no');
        const setup = await duel([['word', 1, 'crane']], [ingrid, harald]);
        const complete = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'crane'], ...WRONG.map((word): Step => ['guess', 1, word])], [arne, ingrid]);
        const drawn = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 0, 'crane'], ['guess', 1, 'plant']], [solo, arne]);
        const forfeit = await duel([['word', 0, 'plant'], ['word', 1, 'crane'], ['guess', 1, 'sloth'], ['resign', 1]], [solo, arne]);
        const noResult = await duel([['word', 0, 'plant'], ['leave', 1]], [solo, arne]);
        const columns = async (id: string) => (await tx`select status, result, termination, revision, schema_version from games where id = ${id}`)[0];
        expect(await columns(running.id)).toEqual({ status: 'active', result: null, termination: null, revision: 5, schema_version: 1 });
        expect(await columns(complete.id)).toMatchObject({ status: 'finished', result: 'p1', termination: 'duel-complete' });
        expect(await columns(drawn.id)).toMatchObject({ status: 'finished', result: 'draw', termination: 'duel-complete' });
        expect(await columns(forfeit.id)).toMatchObject({ status: 'finished', result: 'p1', termination: 'resignation' });
        expect(await columns(noResult.id)).toMatchObject({ status: 'finished', result: 'none', termination: 'left-setup' });

        // What was stored is the record, letter for letter: the Norwegian word typed decomposed
        // is there composed, once, and replays.
        const [saved] = await tx`select payload, payload::text as text from games where id = ${running.id}`;
        expect(saved.payload).toEqual({
          schemaVersion: 1,
          language: 'no',
          log: [
            { type: 'word', seat: 0, word: 'GR\u00c5TE' },
            { type: 'word', seat: 1, word: 'ØRRET' },
            { type: 'guess', seat: 0, word: 'BLÅBÆ' },
            { type: 'guess', seat: 1, word: 'SLOTH' },
            { type: 'guess', seat: 0, word: 'ÆRLIG' },
          ],
        });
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
        // What each player of the running duel is shown by today's function, to compare with
        // after the older one has been at these rows.
        const shown = async () => [
          (await now('GET', `/games/${running.id}?${WITH_DUEL}`, { credential: arne.credential })).body,
          (await now('GET', `/games/${running.id}?${WITH_DUEL}`, { credential: harald.credential })).body,
          (await now('GET', `/history?${WITH_DUEL}`, { credential: arne.credential })).body,
        ];
        const shownBefore = await shown();
        expect(shownBefore[0].game).toMatchObject({ type: 'wordduel', moveCount: 2, wordduel: { you: { word: 'GR\u00c5TE' }, opponent: { status: 'playing' } } });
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

        // Rolled forward again, the duel is exactly as it was left.
        expect(await shown()).toEqual(shownBefore);

        // THE LIMIT: a player in an unfinished duel cannot delete their profile on such a function.
        // It refuses, safely and whole: nothing is resigned, deleted or signed out. Reloading does
        // not help them: only the duel-aware function does.
        for (const stuck of [harald, ingrid]) {
          const preview = await api('GET', `/profile/deletion?${WITH_DUEL}`, { credential: stuck.credential });
          expect(preview.status).toBe(422);
          expect(preview.body.error.code).toBe('unsupported_game');
          const attempt = await api('POST', `/profile/deletion?${WITH_DUEL}`, {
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

    // Nothing of the rehearsal is left: the checks are the migrated ones again, as the stack
    // was started with them, and none of the rehearsal's rows exists.
    const checks = await sql`
      select conname, pg_get_constraintdef(oid) as definition from pg_constraint
       where conname in ('games_game_type_check', 'games_result_check', 'games_termination_check', 'game_actions_kind_check', 'game_actions_move_check', 'move_has_notation')`;
    expect(checks).toHaveLength(6);
    const definition = (name: string) => checks.find((check) => check.conname === name)!.definition as string;
    expect(definition('games_game_type_check')).toContain('wordduel');
    expect(definition('games_result_check')).toMatch(/'p1'.*'p2'.*'none'/);
    expect(definition('games_termination_check')).toMatch(/duel-complete.*left-setup/);
    expect(definition('game_actions_kind_check')).toMatch(/'word'.*'guess'.*'leave'/);
    expect(definition('game_actions_move_check')).toContain('attempt:[1-6]');
    expect(definition('move_has_notation')).toContain('guess');
  });
});
