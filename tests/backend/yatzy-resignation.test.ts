// Resigning from a Yatzy table (#135), against the real local backend: leaving on and off turn,
// the others playing on, the last player winning, retries and races, deletion of the finished
// table, and what a client from before resignations sees of such a table (nothing it would
// get wrong). The rules themselves are tested in supabase/functions/_shared/yatzy/rules.test.ts.
import { afterAll, describe, expect, it } from 'vitest';
import { completeGame, ONE_THROW, play, type Scripted } from '../../supabase/functions/_shared/yatzy/fixtures';
import { newRecord, replay, type Row, type YatzyRecord } from '../../supabase/functions/_shared/yatzy/rules';
import { call, db, move, newPlayer, randomUUID, resign as resignChess, startGame, type TestPlayer } from './client';

const sql = db();
afterAll(() => sql.end());

const TYPES = '?types=chess,chess960,yatzy';
/** A site that knows resignations (contract level 3), and sites from before them. */
const NEW = `${TYPES}&contract=3`;
const LEVEL_2 = `${TYPES}&contract=2`; // the site as of #134
const LEVEL_1 = TYPES; // v0.6.0 and earlier
const OLD = [LEVEL_2, LEVEL_1] as const;
type Mode = 'forced' | 'free';

const read = (p: TestPlayer, gameId: string, query = NEW) => call('GET', `/games/${gameId}${query}`, { credential: p.credential });
const list = async (p: TestPlayer, query = NEW) => (await call('GET', `/games${query}`, { credential: p.credential })).body.games as { id: string }[];
const tables = async (p: TestPlayer, query = NEW) => (await call('GET', `/history${query}`, { credential: p.credential })).body.tables as { id: string; result: any }[] | undefined;
const act = (p: TestPlayer, gameId: string, revision: number, action: unknown, requestId = randomUUID(), query = NEW) =>
  call('POST', `/games/${gameId}/actions${query}`, { credential: p.credential, body: { requestId, expectedRevision: revision, action } });
const resign = (p: TestPlayer, gameId: string, revision: number, requestId = randomUUID(), query = NEW) =>
  act(p, gameId, revision, { type: 'resign' }, requestId, query);
const throwDice = (p: TestPlayer, gameId: string, revision: number, keep: number[] = []) => act(p, gameId, revision, { type: 'throw', keep });
const score = (p: TestPlayer, gameId: string, revision: number, row: Row) => act(p, gameId, revision, { type: 'score', row });
const stored = async (gameId: string) =>
  (await sql`select schema_version, status, result, termination, revision, payload from games where id = ${gameId}`)[0];
const actions = async (gameId: string) => await sql`select player_id, kind, move, revision from game_actions where game_id = ${gameId} order by revision`;
const turn = (row: Row): Scripted[] => [{ throw: ONE_THROW[row] }, { score: row }];

async function friends(guestCount: number) {
  const host = await newPlayer('Host');
  const guests: TestPlayer[] = [];
  for (let i = 0; i < guestCount; i++) {
    const guest = await newPlayer(`Guest${i + 1}`);
    await startGame(host, guest);
    guests.push(guest);
  }
  return [host, ...guests];
}

/** A new table through the API, as a site makes it (schema 1, nobody resigned). */
async function table(playerCount: number, mode: Mode = 'free') {
  const players = await friends(playerCount - 1);
  const created = await call('POST', `/games${NEW}`, {
    credential: players[0].credential,
    body: { type: 'yatzy', mode, friendPlayerIds: players.slice(1).map((p) => p.id) },
  });
  expect(created.status).toBe(201);
  expect(created.body.game.schemaVersion).toBe(1);
  return { players, game: created.body.game };
}

/** A table stored as the API would have left it after `record`: saved games from before, and positions dice cannot be asked for. */
async function storedTable(players: TestPlayer[], record: YatzyRecord) {
  const state = replay(record);
  if ('error' in state) throw new Error(state.error.message);
  const { mode, players: count, log } = record;
  const [game] = await sql`
    insert into games (game_type, schema_version, status, result, termination, revision, payload, created_by)
    values ('yatzy', ${record.schemaVersion}, ${state.finished ? 'finished' : 'active'}, ${state.finished ? 'scored' : null},
            ${state.finished ? (state.endedBy === 'resignation' ? 'resignation' : 'scorecards-complete') : null},
            ${log.length}, ${sql.json({ mode, players: count, log } as never)}, ${players[0].id})
    returning id`;
  for (const [i, p] of players.entries()) {
    await sql`insert into game_participants (game_id, player_id, seat) values (${game.id}, ${p.id}, ${`p${i + 1}`})`;
  }
  return { id: game.id as string, revision: log.length };
}

describe('the contract', () => {
  it('says that this backend knows Yatzy resignations', async () => {
    const answer = await call('GET', '/contract');
    expect(answer.body.contract).toMatchObject({ level: 3, yatzyResignation: true, challenges: true });
  });
});

describe('resigning off turn', () => {
  it('leaves the turn in progress untouched, keeps the recorded scores, and skips that seat from then on (Free and Forced)', async () => {
    for (const mode of ['free', 'forced'] as const) {
      const { players, game } = await table(3, mode);
      const [p1, p2, p3] = players;
      await throwDice(p1, game.id, 0);
      await score(p1, game.id, 1, 'ones');
      await throwDice(p2, game.id, 2);
      const midTurn = (await throwDice(p2, game.id, 3, [0, 4])).body.game;
      const logBefore = (await stored(game.id)).payload.log;

      const left = await resign(p3, game.id, 4);
      expect(left.status, mode).toBe(200);
      expect(left.body.duplicate).toBe(false);
      const view = left.body.game;
      expect(view).toMatchObject({ status: 'active', schemaVersion: 2, revision: 5, result: null, termination: null, turn: 'p2', yourSeat: 'p3', moveCount: 5 });
      expect(view.yatzy.turn).toEqual(midTurn.yatzy.turn);
      expect(view.yatzy).toMatchObject({ current: 'p2', standings: null, winners: null, resigned: ['p3'], endedBy: null });
      expect(view.yatzy.players.map((p: { resigned: boolean }) => p.resigned)).toEqual([false, false, true]);
      expect(view.yatzy.players[0].scores).toEqual(midTurn.yatzy.players[0].scores);
      // Still three seats with their players: the resigned player is shown, not removed.
      expect(Object.keys(view.players)).toEqual(['p1', 'p2', 'p3']);
      expect(view.players.p3).toEqual({ id: p3.id, displayName: p3.name });

      // Stored: schema 2, the earlier log exactly as it was, one resignation appended.
      const row = await stored(game.id);
      expect(row).toMatchObject({ schema_version: 2, status: 'active', result: null, revision: 5 });
      expect(row.payload.log.slice(0, logBefore.length)).toEqual(logBefore);
      expect(row.payload.log.at(-1)).toEqual({ t: 'resign', seat: 2 });
      expect((await actions(game.id)).at(-1)).toMatchObject({ player_id: p3.id, kind: 'resign', move: null, revision: 5 });

      // Play goes p2 → p1 → p2: p3 is never up again.
      const scored = await score(p2, game.id, 5, 'ones');
      expect(scored.body.game).toMatchObject({ turn: 'p1', revision: 6 });
      await throwDice(p1, game.id, 6);
      const next = await score(p1, game.id, 7, 'twos');
      expect(next.body.game).toMatchObject({ turn: 'p2', status: 'active' });
      // Everyone seated, the resigned player too, reads the same table.
      for (const viewer of players) {
        const seen = (await read(viewer, game.id)).body.game;
        expect(seen.yatzy).toEqual(next.body.game.yatzy);
        expect((await list(viewer)).map((g) => g.id)).toContain(game.id);
      }
    }
  });
});

describe('resigning on turn', () => {
  it('discards only the unscored turn, keeps its throws in the record, and passes the turn to the next remaining seat', async () => {
    const { players, game } = await table(4);
    const [p1, p2, p3] = players;
    await throwDice(p1, game.id, 0);
    await score(p1, game.id, 1, 'chance');
    await throwDice(p2, game.id, 2);
    await throwDice(p2, game.id, 3, [1]);
    const before = (await read(p2, game.id)).body.game;

    const left = await resign(p2, game.id, 4);
    expect(left.status).toBe(200);
    expect(left.body.game).toMatchObject({ status: 'active', schemaVersion: 2, revision: 5, turn: 'p3' });
    expect(left.body.game.yatzy.turn).toEqual({ throws: 0, dice: null, kept: [] });
    expect(left.body.game.yatzy.players[1]).toMatchObject({ seat: 'p2', scores: {}, total: 0, tokens: 0, resigned: true });
    expect(left.body.game.yatzy.players[0]).toEqual({ ...before.yatzy.players[0], resigned: false });
    const log = (await stored(game.id)).payload.log;
    expect(log.map((e: { t: string }) => e.t)).toEqual(['throw', 'score', 'throw', 'throw', 'resign']);
    expect(log[3].dice).toEqual(before.yatzy.turn.dice);

    // The next player starts a fresh turn: nothing of the abandoned dice can be kept or scored.
    expect((await score(p3, game.id, 5, 'chance')).body.error.code).toBe('not_thrown');
    expect((await throwDice(p3, game.id, 5, [1])).body.error.code).toBe('bad_keep');
    expect((await throwDice(p3, game.id, 5)).body.game.yatzy.turn.throws).toBe(1);
  });

  it('a former participant cannot act again: no throw, no score, no second resignation', async () => {
    const { players, game } = await table(3);
    const [p1, p2] = players;
    await resign(p1, game.id, 0);
    const refusals = [await throwDice(p1, game.id, 1), await score(p1, game.id, 1, 'ones')];
    for (const refused of refusals) {
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('not_your_turn');
    }
    const again = await resign(p1, game.id, 1);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_resigned');
    expect(await stored(game.id)).toMatchObject({ revision: 1, status: 'active' });
    expect(await actions(game.id)).toHaveLength(1);
    // The others are unaffected.
    expect((await throwDice(p2, game.id, 1)).status).toBe(200);
  });
});

describe('the last player left', () => {
  it('wins by resignation, whatever the totals; the table is finished for everyone and nothing more is accepted', async () => {
    const { players, game } = await table(3);
    const [p1, p2, p3] = players;
    // p1 scores (and banks tokens), then resigns off turn; p2 resigns on turn. p3 has nothing.
    await throwDice(p1, game.id, 0);
    await score(p1, game.id, 1, 'chance');
    expect((await resign(p1, game.id, 2)).body.game.status).toBe('active');
    const end = await resign(p2, game.id, 3);
    expect(end.status).toBe(200);
    const view = end.body.game;
    expect(view).toMatchObject({ status: 'finished', result: 'scored', termination: 'resignation', turn: null, revision: 4, canDelete: true });
    expect(view.yatzy).toMatchObject({
      current: null,
      winners: ['p3'],
      standings: [{ seat: 'p3', total: 0, tokens: 0, place: 1 }],
      resigned: ['p1', 'p2'],
      endedBy: 'resignation',
    });
    // The resigned players' recorded scores are kept as they were, without a place.
    expect(view.yatzy.players[0]).toMatchObject({ resigned: true, tokens: 2 });
    expect(view.yatzy.players[0].total).toBeGreaterThan(0);
    expect(await stored(game.id)).toMatchObject({ schema_version: 2, status: 'finished', result: 'scored', termination: 'resignation' });

    for (const player of players) {
      expect((await read(player, game.id)).body.game.yatzy).toEqual(view.yatzy);
      const listed = (await tables(player))!.find((t) => t.id === game.id)!;
      expect(listed.result.yatzy).toMatchObject({ winners: ['p3'], resigned: ['p1', 'p2'], endedBy: 'resignation' });
      expect(listed.result.yatzy.standings).toHaveLength(1);
      for (const more of [await throwDice(player, game.id, 4), await resign(player, game.id, 4)]) {
        expect(more.status).toBe(409);
        expect(more.body.error.code).toBe('game_finished');
      }
    }
    // It never counts towards a per-opponent chess tally.
    const history = await call('GET', `/history${NEW}`, { credential: p3.credential });
    expect(history.body.history.every((h: { gameType: string }) => h.gameType !== 'yatzy')).toBe(true);
    void p2;
  });

  it('two players: one resignation ends the table, and the winner cannot then resign it away', async () => {
    for (const mode of ['free', 'forced'] as const) {
      const { players, game } = await table(2, mode);
      const end = await resign(players[0], game.id, 0);
      expect(end.body.game).toMatchObject({ status: 'finished', termination: 'resignation', yatzy: { winners: ['p2'], resigned: ['p1'] } });
      const late = await resign(players[1], game.id, 1);
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('game_finished');
      expect((await read(players[1], game.id)).body.game.yatzy.winners).toEqual(['p2']);
    }
  });
});

describe('finishing the cards with a resigned seat', () => {
  // A saved table, one round from the end: p2 leads on points and tokens.
  const untilLastRound = (players: number) => completeGame('free', players, (_seat, row) => (row === 'yatzy' ? [] : undefined));

  it('ranks only the players who remain, by the usual rules; the resigned player has no place', async () => {
    const players = await friends(2);
    const [p1, p2, p3] = players;
    const saved = await storedTable(players, untilLastRound(3));
    const afterP1 = await throwDice(p1, saved.id, saved.revision);
    await score(p1, saved.id, afterP1.body.game.revision, 'yatzy');
    const left = await resign(p2, saved.id, saved.revision + 2);
    expect(left.body.game).toMatchObject({ status: 'active', turn: 'p3', schemaVersion: 2 });
    await throwDice(p3, saved.id, saved.revision + 3);
    const end = (await score(p3, saved.id, saved.revision + 4, 'yatzy')).body.game;
    expect(end).toMatchObject({ status: 'finished', result: 'scored', termination: 'scorecards-complete' });
    expect(end.yatzy).toMatchObject({ resigned: ['p2'], endedBy: 'scorecards' });
    expect(end.yatzy.standings.map((s: { seat: string }) => s.seat).sort()).toEqual(['p1', 'p3']);
    expect(end.yatzy.winners).not.toContain('p2');
    expect(end.yatzy.players[1]).toMatchObject({ resigned: true, total: 280, tokens: 28 });
    const listed = (await tables(p2))!.find((t) => t.id === saved.id)!;
    expect(listed.result.yatzy.standings).toHaveLength(2);
  });

  it('ends by the cards when the last player still to score resigns and others have full cards', async () => {
    const players = await friends(2);
    const record = play(untilLastRound(3), [...turn('yatzy'), ...turn('yatzy')]);
    const saved = await storedTable(players, record);
    const end = (await resign(players[2], saved.id, saved.revision)).body.game;
    expect(end).toMatchObject({ status: 'finished', termination: 'scorecards-complete' });
    expect(end.yatzy).toMatchObject({ winners: ['p1', 'p2'], resigned: ['p3'], endedBy: 'scorecards' });
  });

  it('a profile deletion from that seat is previewed as what it is: the table ends on the cards, with those winners (#137, review of 603344f)', async () => {
    const players = await friends(2);
    const [p1, p2, p3] = players;
    const saved = await storedTable(players, play(untilLastRound(3), [...turn('yatzy'), ...turn('yatzy')]));
    const previewed = (await call('GET', `/profile/deletion${NEW}`, { credential: p3.credential })).body.deletion;
    const named = (p: TestPlayer) => ({ displayName: p.name });
    expect(previewed.impact.leavesTables).toEqual([
      { gameId: saved.id, type: 'yatzy', mode: 'free', others: [named(p1), named(p2)], effect: 'ends_by_scorecards', winner: null, winners: [named(p1), named(p2)] },
    ]);
    const deleted = await call('POST', `/profile/deletion${NEW}`, {
      credential: p3.credential,
      body: { requestId: randomUUID(), email: p3.email, impactToken: previewed.impactToken },
    });
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true } });
    const end = (await read(p1, saved.id)).body.game;
    expect(end).toMatchObject({ status: 'finished', result: 'scored', termination: 'scorecards-complete' });
    expect(end.yatzy).toMatchObject({ winners: ['p1', 'p2'], resigned: ['p3'], endedBy: 'scorecards' });
  });

  it('a score that fills the last other card changes what a deletion would do: the earlier confirmation is refused (#137)', async () => {
    const players = await friends(2);
    const [p1, p2, p3] = players;
    // p1's card is full; p2 and p3 each have their last row to score.
    const saved = await storedTable(players, play(untilLastRound(3), turn('yatzy')));
    const before = (await call('GET', `/profile/deletion${NEW}`, { credential: p3.credential })).body.deletion;
    expect(before.impact.leavesTables).toMatchObject([{ gameId: saved.id, effect: 'others_play_on', winner: null, winners: null }]);
    const thrown = await throwDice(p2, saved.id, saved.revision);
    expect((await score(p2, saved.id, thrown.body.game.revision, 'yatzy')).status).toBe(200);
    const refused = await call('POST', `/profile/deletion${NEW}`, {
      credential: p3.credential,
      body: { requestId: randomUUID(), email: p3.email, impactToken: before.impactToken },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('impact_changed');
    expect(refused.body.error.deletion.impact.leavesTables).toMatchObject([{ gameId: saved.id, effect: 'ends_by_scorecards', winner: null }]);
    expect((await read(p3, saved.id)).body.game).toMatchObject({ status: 'active', turn: 'p3' });
  });
});

describe('a table saved before resignations existed', () => {
  it('can be resigned from; its dice, scores and tokens are not rewritten', async () => {
    const players = await friends(2);
    const record = play(newRecord('forced', 3), [...turn('ones'), ...turn('ones'), { throw: [1, 1, 2, 3, 4] }]);
    expect(record.schemaVersion).toBe(1);
    const saved = await storedTable(players, record);
    const before = (await read(players[0], saved.id, LEVEL_1)).body.game;
    // Until someone resigns it is served exactly as before, to old and new clients alike.
    expect((await read(players[0], saved.id)).body.game.yatzy).toEqual(before.yatzy);
    expect(before.yatzy.players[0]).not.toHaveProperty('resigned');
    expect(before.yatzy).not.toHaveProperty('endedBy');

    const left = (await resign(players[0], saved.id, saved.revision)).body.game;
    const row = await stored(saved.id);
    expect(row.schema_version).toBe(2);
    expect(row.payload.log.slice(0, record.log.length)).toEqual(record.log);
    for (const seat of [0, 1]) {
      const { resigned, ...rest } = left.yatzy.players[seat];
      expect(rest).toEqual(before.yatzy.players[seat]);
      expect(resigned).toBe(seat === 0);
    }
    expect(left.yatzy.turn).toEqual(before.yatzy.turn);
  });

  it('a finished table from before is untouched and cannot be resigned', async () => {
    const players = await friends(1);
    const saved = await storedTable(players, completeGame('free', 2));
    const refused = await resign(players[0], saved.id, saved.revision);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('game_finished');
    expect(await stored(saved.id)).toMatchObject({ schema_version: 1, termination: 'scorecards-complete', revision: saved.revision });
  });
});

describe('retries and races', () => {
  it('a retried resignation returns the saved outcome and saves nothing twice, also after the table has moved on or ended', async () => {
    const { players, game } = await table(3);
    const [p1, p2, p3] = players;
    const requestId = randomUUID();
    const first = await resign(p3, game.id, 0, requestId);
    const retry = await resign(p3, game.id, 0, requestId);
    expect(retry.status).toBe(200);
    expect(retry.body.duplicate).toBe(true);
    expect(retry.body.game).toEqual(first.body.game);
    await throwDice(p1, game.id, 1);
    const later = await resign(p3, game.id, 0, requestId);
    expect(later.body).toMatchObject({ duplicate: true, game: { revision: 2, status: 'active' } });
    // The resignation that ends the table, retried after it ended.
    const ending = randomUUID();
    await resign(p2, game.id, 2, ending);
    const after = await resign(p2, game.id, 2, ending);
    expect(after.body).toMatchObject({ duplicate: true, game: { status: 'finished', revision: 3, yatzy: { winners: ['p1'] } } });
    expect((await actions(game.id)).filter((a) => a.kind === 'resign')).toHaveLength(2);
    expect((await stored(game.id)).payload.log.filter((e: { t: string }) => e.t === 'resign')).toHaveLength(2);
    // The same request ID for something else is a client bug, not a second action.
    const reused = await act(p3, game.id, 3, { type: 'throw', keep: [] }, requestId);
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('request_id_reused');
  });

  it('a stale revision is refused with the current table, and nothing is saved', async () => {
    const { players, game } = await table(2);
    await throwDice(players[0], game.id, 0);
    const stale = await resign(players[1], game.id, 0);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('stale_revision');
    expect(stale.body.error.game).toMatchObject({ revision: 1, status: 'active', schemaVersion: 1 });
    expect(await stored(game.id)).toMatchObject({ schema_version: 1, revision: 1 });
  });

  it('simultaneous resignations are saved one at a time: with three players the table goes on, with the loser told the current state', async () => {
    for (let round = 0; round < 3; round++) {
      const { players, game } = await table(3);
      const [a, b] = await Promise.all([resign(players[1], game.id, 0), resign(players[2], game.id, 0)]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);
      const refused = a.status === 409 ? a : b;
      expect(refused.body.error.code).toBe('stale_revision');
      expect(refused.body.error.game).toMatchObject({ revision: 1, status: 'active' });
      const row = await stored(game.id);
      expect(row).toMatchObject({ revision: 1, status: 'active' });
      expect(row.payload.log).toHaveLength(1);
      // The refused player, now knowing the table, resigns too: one player is left and wins.
      const loser = a.status === 409 ? players[1] : players[2];
      const end = await resign(loser, game.id, 1);
      expect(end.body.game).toMatchObject({ status: 'finished', yatzy: { winners: ['p1'], resigned: ['p2', 'p3'] } });
    }
  });

  it('two players resigning at once: exactly one resignation is saved and the other player wins', async () => {
    for (let round = 0; round < 3; round++) {
      const { players, game } = await table(2);
      const [a, b] = await Promise.all([resign(players[0], game.id, 0), resign(players[1], game.id, 0)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const row = await stored(game.id);
      expect(row).toMatchObject({ status: 'finished', termination: 'resignation', revision: 1 });
      const winner = a.status === 200 ? 'p2' : 'p1';
      expect((await read(players[0], game.id)).body.game.yatzy.winners).toEqual([winner]);
      // Never a table with nobody left and no winner.
      expect((await read(players[0], game.id)).body.game.yatzy.resigned).toHaveLength(1);
    }
  });

  it('a resignation racing a throw or a score: one is saved, the other is told the current table', async () => {
    for (const kind of ['throw', 'score'] as const) {
      for (let round = 0; round < 3; round++) {
        const { players, game } = await table(3);
        let revision = 0;
        if (kind === 'score') revision = (await throwDice(players[0], game.id, 0)).body.game.revision;
        const [played, left] = await Promise.all([
          kind === 'throw' ? throwDice(players[0], game.id, revision) : score(players[0], game.id, revision, 'chance'),
          resign(players[0], game.id, revision),
        ]);
        expect([played.status, left.status].sort(), kind).toEqual([200, 409]);
        const refused = played.status === 409 ? played : left;
        expect(refused.body.error.code).toBe('stale_revision');
        const row = await stored(game.id);
        expect(row.revision).toBe(revision + 1);
        expect(row.payload.log).toHaveLength(revision + 1);
        expect(refused.body.error.game.revision).toBe(revision + 1);
        expect(await actions(game.id)).toHaveLength(revision + 1);
      }
    }
  });

  it('only people at the table can resign from it', async () => {
    const { game } = await table(2);
    const stranger = await newPlayer('Stranger');
    const refused = await resign(stranger, game.id, 0);
    expect(refused.status).toBe(404);
    expect((await call('POST', `/games/${game.id}/actions${NEW}`, { body: { requestId: randomUUID(), expectedRevision: 0, action: { type: 'resign' } } })).status).toBe(401);
    expect(await stored(game.id)).toMatchObject({ revision: 0, schema_version: 1 });
  });
});

describe('clients from before resignations', () => {
  it('cannot resign from a table: they could not read what follows', async () => {
    for (const query of [...OLD, '', '?types=yatzy']) {
      const { players, game } = await table(2);
      const refused = await resign(players[0], game.id, 0, randomUUID(), query);
      expect(refused.status, query).toBe(422);
      expect(refused.body.error.code, query).toBe('unsupported_game');
      expect(await stored(game.id)).toMatchObject({ revision: 0, schema_version: 1, status: 'active' });
    }
  });

  it('read and play a table nobody resigned from exactly as before, next to a new client', async () => {
    const { players, game } = await table(2);
    for (const query of OLD) {
      const view = (await read(players[0], game.id, query)).body.game;
      expect(view.schemaVersion).toBe(1);
      expect(view.yatzy.players).toEqual(['p1', 'p2'].map((seat) => ({ seat, scores: {}, upperSum: 0, bonus: 0, total: 0, tokens: 0 })));
      expect(Object.keys(view.yatzy).sort()).toEqual(['current', 'mode', 'players', 'standings', 'turn', 'winners']);
    }
    const thrown = await act(players[0], game.id, 0, { type: 'throw', keep: [] }, randomUUID(), LEVEL_1);
    expect(thrown.status).toBe(200);
    expect((await act(players[0], game.id, 1, { type: 'score', row: 'chance' }, randomUUID(), LEVEL_2)).status).toBe(200);
  });

  it('never see a table with a resigned seat as a board, a turn or a ranking: it is left out of lists and answered as needing an update', async () => {
    const { players, game } = await table(3);
    const [p1, p2, p3] = players;
    await throwDice(p1, game.id, 0);
    await resign(p3, game.id, 1);
    for (const query of OLD) {
      for (const viewer of players) {
        expect((await list(viewer, query)).map((g) => g.id), query).not.toContain(game.id);
        const opened = await read(viewer, game.id, query);
        expect(opened.status, query).toBe(422);
        expect(opened.body.error).toMatchObject({ code: 'unsupported_game', message: 'This game needs a newer version of FriendlyGames. Reload the page to update.' });
        expect(opened.body.game).toBeUndefined();
      }
      // The player whose turn it is cannot throw or score through an old client either.
      for (const action of [{ type: 'throw', keep: [0] }, { type: 'score', row: 'chance' }, { type: 'resign' }]) {
        const refused = await act(p1, game.id, 2, action, randomUUID(), query);
        expect(refused.status, query).toBe(422);
        expect(refused.body.error.code, query).toBe('unsupported_game');
      }
    }
    expect(await stored(game.id)).toMatchObject({ revision: 2, status: 'active' });
    // Their other games are all still listed and playable.
    const chess = await startGame(p1, p2);
    for (const query of OLD) {
      expect((await list(p1, query)).map((g) => g.id)).toContain(chess.game.id);
    }
    expect((await move(p1, chess.game.id, chess.game.revision, 'e2e4')).status).toBe(200);
    // The new client carries on.
    expect((await score(p1, game.id, 2, 'chance')).status).toBe(200);
  });

  it('do not get a finished table with a resigned seat in their history, while tables without one stay listed', async () => {
    const players = await friends(1);
    const normal = await storedTable(players, completeGame('free', 2));
    const { players: seated, game } = await table(2);
    await resign(seated[0], game.id, 0);
    const mixed = await storedTable(seated, completeGame('forced', 2));
    for (const query of OLD) {
      expect((await tables(players[0], query))!.map((t) => t.id)).toEqual([normal.id]);
      const mine = (await tables(seated[0], query))!.map((t) => t.id);
      expect(mine).toContain(mixed.id);
      expect(mine).not.toContain(game.id);
      expect((await read(seated[1], game.id, query)).status).toBe(422);
      // An old client cannot delete what it cannot read.
      const removal = await call('DELETE', `/games/${game.id}${query}&warned=`, { credential: seated[1].credential });
      expect(removal.status).toBe(422);
    }
    expect((await tables(seated[0]))!.map((t) => t.id)).toEqual(expect.arrayContaining([mixed.id, game.id]));
    expect(await stored(game.id)).toMatchObject({ status: 'finished' });
  });
});

describe('deleting a table that ended by resignation', () => {
  it('works like any finished game: for everyone seated, leaving nothing of it, and never while it is active', async () => {
    const { players, game } = await table(3);
    const [p1, p2, p3] = players;
    await resign(p1, game.id, 0);
    // Active (two players remain): not deletable, by anyone.
    const early = await call('DELETE', `/games/${game.id}${NEW}&warned=`, { credential: p1.credential });
    expect(early.status).toBe(409);
    expect((await read(p2, game.id)).body.game.canDelete).toBe(false);
    await resign(p2, game.id, 1);
    expect((await read(p3, game.id)).body.game).toMatchObject({ status: 'finished', canDelete: true });
    // A resigned player may delete it too, with the usual warning: the two guests have only
    // this table in common, so deleting it takes them off each other's Play with list.
    const asked = await call('GET', `/games/${game.id}/deletion${NEW}`, { credential: p2.credential });
    expect(asked.status).toBe(200);
    const warned = (asked.body.deletion.removesFromPlayWith as { id: string }[]).map((o) => o.id);
    expect(warned).toEqual([p3.id]);
    const removed = await call('DELETE', `/games/${game.id}${NEW}&warned=${warned.join(',')}`, { credential: p2.credential });
    expect(removed.status).toBe(200);
    expect(await sql`select 1 from games where id = ${game.id}`).toHaveLength(0);
    expect(await sql`select 1 from game_actions where game_id = ${game.id}`).toHaveLength(0);
    for (const player of players) {
      expect((await read(player, game.id)).status).toBe(404);
      expect((await tables(player))!.map((t) => t.id)).not.toContain(game.id);
    }
  });
});

describe('chess next to it', () => {
  it('resigns as it always did, for old and new clients', async () => {
    for (const query of ['', LEVEL_1, NEW]) {
      const white = await newPlayer('White');
      const black = await newPlayer('Black');
      const { game } = await startGame(white, black);
      const over = query === '' ? await resignChess(black, game.id, game.revision) : await resign(black, game.id, game.revision, randomUUID(), query);
      expect(over.status).toBe(200);
      expect(over.body.game).toMatchObject({ status: 'finished', result: 'white', termination: 'resignation', schemaVersion: 1 });
      expect(over.body.game.yatzy).toBeUndefined();
    }
  });
});
