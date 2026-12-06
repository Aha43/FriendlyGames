// The Yatzy adapter (#85) with chosen dice: what the service saves and shows for a throw and a
// score, what it reads from a request, and fair server dice.
import { describe, expect, it } from 'vitest';
import type { Die } from '../_shared/yatzy/rules.ts';
import { adapterFor, chess, chess960, clientReads, clientTypes, creatableAdapter, READS_RESIGNED_TABLES, rollDice, yatzyAdapter, yatzyOptions } from './gameTypes.ts';

const fixed = (dice: Die[]) => (count: number) => dice.slice(0, count);

describe('the Yatzy adapter', () => {
  it('rolls with the server’s dice, keeps positions, and stores the intent as notation', () => {
    const adapter = yatzyAdapter(fixed([6, 6, 6, 6, 6]));
    let payload = adapter.create(yatzyOptions('free', 3));
    expect(payload).toEqual({ mode: 'free', players: 3, log: [] });
    expect(adapter.turn(payload)).toBe('p1');

    const first = adapter.apply(payload, 'p1', adapter.parseAction({ type: 'throw' })!);
    if ('error' in first) throw new Error(first.error.code);
    expect(first.stored).toEqual({ kind: 'throw', move: 'keep:' });
    expect(first.outcome).toBeNull();
    payload = first.payload;

    const second = yatzyAdapter(fixed([1, 2])).apply(payload, 'p1', adapter.parseAction({ type: 'throw', keep: [4, 0, 2] })!);
    if ('error' in second) throw new Error(second.error.code);
    expect(second.stored).toEqual({ kind: 'throw', move: 'keep:024' });
    expect((second.payload as { log: unknown[] }).log.at(-1)).toEqual({ t: 'throw', keep: [0, 2, 4], dice: [6, 1, 6, 2, 6] });

    const scored = adapter.apply(second.payload, 'p1', adapter.parseAction({ type: 'score', row: 'sixes' })!);
    if ('error' in scored) throw new Error(scored.error.code);
    expect(scored.stored).toEqual({ kind: 'score', move: 'row:sixes' });
    expect(adapter.turn(scored.payload)).toBe('p2');
    expect(adapter.moveCount(scored.payload)).toBe(3);
    const view = adapter.view(scored.payload).yatzy as { players: { seat: string; scores: unknown; tokens: number; total: number }[] };
    expect(view.players[0]).toMatchObject({ seat: 'p1', scores: { sixes: 18 }, tokens: 1, total: 18 });
  });

  it('reads only a keep list or a row from a request', () => {
    const adapter = yatzyAdapter();
    expect(adapter.parseAction({ type: 'throw', keep: [3, 1] })).toEqual({ type: 'throw', keep: [1, 3] });
    expect(adapter.parseAction({ type: 'throw' })).toEqual({ type: 'throw', keep: [] });
    expect(adapter.parseAction({ type: 'score', row: 'fullHouse' })).toEqual({ type: 'score', row: 'fullHouse' });
    for (const raw of [
      { type: 'throw', keep: [], dice: [1, 1, 1, 1, 1] },
      { type: 'throw', keep: [0, 1, 2, 3, 4] },
      { type: 'throw', keep: [1, 1] },
      { type: 'score', row: 'chance', points: 30 },
      { type: 'score', row: 'toString' },
      { type: 'move', from: 'e2', to: 'e4' },
      undefined,
    ]) {
      expect(adapter.parseAction(raw as Record<string, unknown> | undefined), JSON.stringify(raw)).toBeNull();
    }
  });

  it('recognises a retry by its intent, never by the dice', () => {
    const adapter = yatzyAdapter();
    expect(adapter.isRetryOf({ kind: 'throw', move: 'keep:13' }, { type: 'throw', keep: [1, 3] })).toBe(true);
    expect(adapter.isRetryOf({ kind: 'throw', move: 'keep:13' }, { type: 'throw', keep: [1] })).toBe(false);
    expect(adapter.isRetryOf({ kind: 'throw', move: 'keep:' }, { type: 'score', row: 'ones' })).toBe(false);
    expect(adapter.isRetryOf({ kind: 'score', move: 'row:ones' }, { type: 'score', row: 'ones' })).toBe(true);
    expect(adapter.isRetryOf({ kind: 'score', move: 'row:ones' }, { type: 'score', row: 'twos' })).toBe(false);
  });

  it('accepts exactly the seats p1..pN for a readable record of N players, with the host in p1', () => {
    const adapter = yatzyAdapter();
    const three = adapter.create(yatzyOptions('forced', 3));
    const roster = (...seats: string[]) => seats.map((seat) => ({ seat, playerId: seat === 'p1' ? 'host' : `guest-${seat}` }));
    expect(adapter.seatsValid(three, roster('p2', 'p1', 'p3'), 'host', 'active')).toBe(true);
    for (const seats of [['p1', 'p2'], ['p1', 'p2', 'p4'], ['p1', 'p2', 'p3', 'p4'], ['white', 'black', 'p3'], ['p1', 'p1', 'p2'], []]) {
      expect(adapter.seatsValid(three, roster(...seats), 'host', 'active'), seats.join()).toBe(false);
    }
    // The host is not in the first seat: a guest would throw first.
    expect(adapter.seatsValid(three, roster('p1', 'p2', 'p3'), 'guest-p2', 'active')).toBe(false);
    // Records the rules cannot replay never count as seated correctly, whatever the seats.
    for (const payload of [{ mode: 'free', log: [] }, { mode: 'free', players: 1, log: [] }, { mode: 'fast', players: 2, log: [] }, { mode: 'free', players: 2, log: [null] }, null, 'yatzy']) {
      expect(adapter.seatsValid(payload, roster('p1', 'p2').slice(0, (payload as { players?: number } | null)?.players ?? 2), 'host', 'active'), JSON.stringify(payload)).toBe(false);
    }
    expect(adapter.seatsValid(three, roster('p1', 'p2', 'p3'), 'host', 'finished')).toBe(true);
    expect(adapter.seatsValid(three, roster('p1', 'p2', 'p3'), 'host', 'waiting')).toBe(false);
    expect(yatzyOptions('free', 1)).toBeNull();
    expect(yatzyOptions('free', 5)).toBeNull();
    expect(yatzyOptions('fast', 2)).toBeNull();
  });

  it('chess seats depend on the status: White alone while waiting, both once active or finished', () => {
    const seats = (...names: string[]) => names.map((seat) => ({ seat, playerId: seat }));
    for (const adapter of [chess, chess960]) {
      expect(adapter.seatsValid(null, seats('white'), 'white', 'waiting')).toBe(true);
      expect(adapter.seatsValid(null, seats('black', 'white'), 'white', 'active')).toBe(true);
      expect(adapter.seatsValid(null, seats('white', 'black'), 'black', 'finished')).toBe(true); // a rematch created by Black
      for (const [status, names] of [
        ['waiting', []], ['waiting', ['black']], ['waiting', ['white', 'black']],
        ['active', ['white']], ['active', ['black']], ['active', []],
        ['finished', ['white']], ['finished', ['black']], ['finished', ['white', 'black', 'p3']], ['finished', ['white', 'p2']],
      ] as const) {
        expect(adapter.seatsValid(null, seats(...names), 'white', status), `${status} ${names.join()}`).toBe(false);
      }
    }
  });

  it('ends a table as scored when the last card is full', () => {
    const adapter = yatzyAdapter(fixed([1, 2, 3, 4, 6]));
    let payload = adapter.create(yatzyOptions('forced', 2));
    let outcome = null;
    for (let turn = 0; turn < 30; turn++) {
      const seat = adapter.turn(payload)!;
      const thrown = adapter.apply(payload, seat, { type: 'throw', keep: [] });
      if ('error' in thrown) throw new Error(thrown.error.code);
      const state = adapter.view(thrown.payload).yatzy as { players: { scores: Record<string, number> }[] };
      const next = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes', 'onePair', 'twoPairs', 'threeOfAKind', 'fourOfAKind', 'smallStraight', 'largeStraight', 'fullHouse', 'chance', 'yatzy'].find(
        (row) => state.players[seat === 'p1' ? 0 : 1].scores[row] === undefined,
      )!;
      const scored = adapter.apply(thrown.payload, seat, { type: 'score', row: next });
      if ('error' in scored) throw new Error(scored.error.code);
      payload = scored.payload;
      outcome = scored.outcome;
    }
    expect(outcome).toEqual({ result: 'scored', termination: 'scorecards-complete' });
    expect(adapter.turn(payload)).toBeNull();
    const view = adapter.view(payload).yatzy as { winners: string[]; standings: { place: number }[] };
    expect(view.winners).toEqual(['p1', 'p2']);
    expect(view.standings.map((s) => s.place)).toEqual([1, 1]);
    expect(adapter.apply(payload, 'p1', { type: 'throw', keep: [] })).toMatchObject({ error: { status: 409, code: 'game_finished' } });
  });
});

describe('resignation (#135)', () => {
  it('saves the table under schema 2, which only a client that declares it reads; new tables are still schema 1', () => {
    const one = yatzyAdapter();
    expect(creatableAdapter('yatzy')).toMatchObject({ schemaVersion: 1 });
    expect(adapterFor('yatzy', 1)!.needs).toBeUndefined();
    const two = adapterFor('yatzy', 2)!;
    expect(two.needs).toBe(READS_RESIGNED_TABLES);
    expect(adapterFor('yatzy', 3)).toBeNull();
    // What a client reads: the type it asked for, and for schema 2 the token its contract level adds.
    expect(clientReads(one, ['chess', 'yatzy'])).toBe(true);
    expect(clientReads(two, ['chess', 'yatzy'])).toBe(false);
    expect(clientReads(two, ['yatzy', READS_RESIGNED_TABLES])).toBe(true);
    expect(clientReads(two, [READS_RESIGNED_TABLES])).toBe(false);
    // The token is not a type a client can ask for by name.
    expect(clientTypes(new URL(`http://x/?types=yatzy,${READS_RESIGNED_TABLES}`))).toEqual(['yatzy']);

    const payload = one.create(yatzyOptions('free', 3));
    const left = one.resign!(payload, 'p2');
    if ('error' in left) throw new Error(left.error.code);
    expect(left).toMatchObject({ outcome: null, stored: { kind: 'resign', move: null }, schemaVersion: 2 });
    // The schema-1 adapter can no longer read it; the schema-2 adapter can.
    expect(one.seatsValid(left.payload, ['p1', 'p2', 'p3'].map((seat) => ({ seat, playerId: seat === 'p1' ? 'host' : seat })), 'host', 'active')).toBe(false);
    expect(two.seatsValid(left.payload, ['p1', 'p2', 'p3'].map((seat) => ({ seat, playerId: seat === 'p1' ? 'host' : seat })), 'host', 'active')).toBe(true);
    const view = two.view(left.payload).yatzy as { players: { resigned: boolean }[]; resigned: string[]; endedBy: string | null };
    expect(view.players.map((p) => p.resigned)).toEqual([false, true, false]);
    expect(view).toMatchObject({ resigned: ['p2'], endedBy: null });
    // A schema-1 view has none of the new fields.
    const plain = one.view(payload).yatzy as Record<string, unknown> & { players: object[] };
    expect(Object.keys(plain).sort()).toEqual(['current', 'mode', 'players', 'standings', 'turn', 'winners']);
    expect(plain.players[0]).not.toHaveProperty('resigned');

    const again = two.resign!(left.payload, 'p2');
    expect(again).toMatchObject({ error: { status: 409, code: 'already_resigned' } });
    const end = two.resign!(left.payload, 'p3');
    expect(end).toMatchObject({ outcome: { result: 'scored', termination: 'resignation' }, schemaVersion: 2 });
    if ('error' in end) throw new Error(end.error.code);
    expect(two.turn(end.payload)).toBeNull();
    expect(two.view(end.payload).yatzy).toMatchObject({ winners: ['p1'], resigned: ['p2', 'p3'], endedBy: 'resignation' });
    expect(two.resign!(end.payload, 'p1')).toMatchObject({ error: { status: 409, code: 'game_finished' } });
    // Chess has no adapter resignation: the common service decides it.
    expect(chess.resign).toBeUndefined();
    expect(chess960.resign).toBeUndefined();
  });
});

describe('server dice', () => {
  it('are 1–6, as many as asked, with every face about equally often', () => {
    expect(rollDice(0)).toEqual([]);
    expect(rollDice(5)).toHaveLength(5);
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const die of rollDice(60_000)) counts[die]++;
    expect(counts[0]).toBe(0);
    // Each face expects 10,000; ±500 is about seven standard deviations.
    for (let face = 1; face <= 6; face++) expect(Math.abs(counts[face] - 10_000)).toBeLessThan(500);
  });
});
