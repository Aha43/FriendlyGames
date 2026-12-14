// Where each game belongs in Your games, and what a tab's count may claim (#156).
import { describe, expect, it } from 'vitest';
import { table } from '../test/yatzyTable';
import type { HistoryEntry, SharedGame, TableResult } from './gameApi';
import { countText, countWords, finishedCount, needsYou, splitOngoing, tabCount, watching } from './lobbyLists';
import { forgetLobbyView, rememberedShown, rememberedTab, rememberShown, rememberTab } from './lobbyView';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const chess = (overrides: Partial<SharedGame> = {}): SharedGame =>
  ({
    id: '11111111-2222-4333-8444-555555555555',
    type: 'chess',
    schemaVersion: 1,
    status: 'active',
    result: null,
    termination: null,
    revision: 0,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    players: { white: { id: 'me', displayName: 'Arne' }, black: { id: 'h', displayName: 'Harald' } },
    yourSeat: 'white',
    turn: 'white',
    moveCount: 0,
    chess: { initialFen: START, moves: [], turn: 'white' },
    rematchGameId: null,
    ...overrides,
  }) as SharedGame;
const games = (n: number) => `${n} games`;

describe('which view a game is in', () => {
  it('puts a game on the player’s turn under Needs you and any other ongoing game under Waiting', () => {
    const mine = chess();
    const theirs = chess({ id: 'b', turn: 'black' });
    const done = chess({ id: 'c', status: 'finished', result: 'white', termination: 'checkmate' });
    expect(splitOngoing([mine, theirs, done])).toEqual({ yours: [mine], theirs: [theirs] });
  });

  it('puts a legacy waiting game under Needs you only while the opening move is open', () => {
    const unjoined = { status: 'waiting' as const, players: { white: { id: 'me', displayName: 'Arne' }, black: null } };
    const opening = chess({ ...unjoined, turn: 'white' });
    const moved = chess({ ...unjoined, id: 'b', turn: 'black', moveCount: 1 });
    expect(needsYou(opening)).toBe(true);
    expect(needsYou(moved)).toBe(false);
    expect(splitOngoing([opening, moved])).toEqual({ yours: [opening], theirs: [moved] });
  });

  it('never calls a table the player resigned from theirs to act on: it is one to watch, under Waiting', () => {
    const resigned = table('free', 3, [{ resign: 0 }]);
    expect(needsYou(resigned)).toBe(false);
    expect(watching(resigned)).toBe(true);
    expect(splitOngoing([resigned]).theirs).toEqual([resigned]);
    // A table still being played by the player is not "watched".
    const playing = table('free', 3);
    expect(needsYou(playing)).toBe(true);
    expect(watching(playing)).toBe(false);
  });

  it('lists every ongoing game exactly once', () => {
    const all = [chess(), chess({ id: 'b', turn: 'black' }), table('free', 3), table('forced', 3, [{ resign: 0 }], { id: 't2' })];
    const { yours, theirs } = splitOngoing(all);
    expect([...yours, ...theirs].map((g) => g.id).sort()).toEqual(all.map((g) => g.id).sort());
  });

  it('counts finished games once each: chess games across friends and types, plus tables, not friend rows', () => {
    const entry = (n: number): HistoryEntry => ({ gameType: 'chess', opponent: { id: 'h', displayName: 'Harald' }, wins: n, draws: 0, losses: 0, games: Array.from({ length: n }, (_, i) => ({ id: `g${i}` })) }) as unknown as HistoryEntry;
    expect(finishedCount([entry(3), entry(2)], [{}, {}] as TableResult[])).toBe(7);
    expect(finishedCount([], [])).toBe(0);
  });
});

describe('what a count may say', () => {
  const src = (count: number | null, failed = false, name = 'challenges') => ({ count, failed, name });

  it('is a number only when everything it counts has loaded', () => {
    const count = tabCount([src(2, false, 'games'), src(1)]);
    expect(count).toEqual({ kind: 'known', count: 3 });
    expect(countText(count)).toBe('3');
    expect(countWords(count, games)).toBe('3 games');
  });

  it('is not known yet while a source is still on its way, and never zero', () => {
    for (const sources of [[src(null, false, 'games'), src(null)], [src(4, false, 'games'), src(null)]]) {
      const count = tabCount(sources);
      expect(count).toEqual({ kind: 'loading' });
      expect(countText(count)).toBe('…');
      expect(countWords(count, games)).toBe('count not known yet');
    }
  });

  it('says "at least" and what is missing when one source could not be loaded', () => {
    const count = tabCount([src(4, false, 'games'), src(null, true)]);
    expect(count).toEqual({ kind: 'atLeast', count: 4, missing: 'challenges' });
    expect(countText(count)).toBe('4+');
    expect(countWords(count, games)).toBe('at least 4 games; challenges could not be loaded');
  });

  it('is unknown when nothing could be loaded', () => {
    const count = tabCount([src(null, true, 'games'), src(null, true)]);
    expect(count).toEqual({ kind: 'unknown' });
    expect(countText(count)).toBe('?');
    expect(countWords(count, games)).toBe('count could not be loaded');
  });

  it('keeps counting from what was loaded before when a later refresh fails', () => {
    // The lists still hold the earlier answer, so the count is of what is shown.
    expect(tabCount([src(4, true, 'games'), src(1, true)])).toEqual({ kind: 'known', count: 5 });
  });
});

describe('what is remembered about the view', () => {
  it('starts at Needs you, keeps the tab and how far lists were opened, per player', () => {
    forgetLobbyView();
    expect(rememberedTab('arne')).toBe('needs');
    rememberTab('arne', 'finished');
    rememberShown('arne', 'yours', 15);
    expect(rememberedTab('arne')).toBe('finished');
    expect(rememberedShown('arne', 'yours')).toBe(15);
    // Another player on this device never gets the first one's view.
    expect(rememberedTab('harald')).toBe('needs');
    expect(rememberedShown('harald', 'yours')).toBeUndefined();
    // And it is not kept for the first one behind their back either.
    expect(rememberedTab('arne')).toBe('needs');
  });
});
