// Undo before sending at a shared chess table (#191): the page with a clock the test controls.
// What the server is asked, and when, is the point of every test here.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ApiError, gameApi, NetworkError, type SharedGame } from '../shared/gameApi';
import { forgetIdentity, saveIdentity, type Identity } from '../shared/identity';
import { HOLD_MS } from '../shared/moveHold';
import { forgetUnsent, holdStarted } from '../shared/unsentMove';
import SharedGamePage from './SharedGamePage';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const GAME_ID = '11111111-2222-3333-4444-555555555555';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function game(overrides: Partial<SharedGame> = {}, moves: string[] = [], initialFen = START): SharedGame {
  const whiteFirst = initialFen.split(' ')[1] === 'w';
  const turn = (moves.length % 2 === 0) === whiteFirst ? 'white' : 'black';
  return {
    id: GAME_ID,
    type: 'chess',
    schemaVersion: 1,
    status: 'active',
    result: null,
    termination: null,
    revision: 1 + moves.length,
    createdAt: '2026-10-11T10:00:00Z',
    updatedAt: '2026-10-11T10:00:00Z',
    players: { white: { id: 'p-arne', displayName: 'Arne' }, black: { id: 'p-harald', displayName: 'Harald' } },
    yourSeat: 'white',
    turn,
    moveCount: moves.length,
    chess: { initialFen, moves, turn },
    rematchGameId: null,
    moveGrace: true,
    ...overrides,
  };
}
const fischer = (overrides: Partial<SharedGame> = {}, moves: string[] = []): SharedGame =>
  // Kf1 between Rb1 and Rg1 with nothing in the way: both castles legal for White.
  game({ type: 'chess960', chess: undefined, chess960: { initialFen: '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1', moves, turn: moves.length % 2 === 0 ? 'white' : 'black' }, ...overrides }, moves);

const square = (name: string) => within(screen.getByRole('grid', { name: 'Chess board' })).getByRole('gridcell', { name: new RegExp(`^${name},`) });
const click = (element: HTMLElement) => fireEvent.click(element);
const play = (from: string, to: string) => {
  click(square(from));
  click(square(to));
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const bar = () => screen.queryByRole('group', { name: /is not sent yet$/ });
/** The notice about a move that was not sent (other parts of the page have alerts of their own). */
const notice = () => document.querySelector<HTMLElement>('.unsent-move[role="alert"]');
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

let getGame: MockInstance<typeof gameApi.getGame>;
let submit: MockInstance<typeof gameApi.submitAction>;

// The start position of the game now open, for the answers the pretended server gives.
let fen = START;
async function open(initial: SharedGame, who: Identity = identity) {
  fen = initial.chess?.initialFen ?? START;
  getGame = vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: initial });
  const onIdentityRejected = vi.fn();
  const view = render(<SharedGamePage identity={who} gameId={GAME_ID} onIdentityRejected={onIdentityRejected} />);
  await tick(0);
  expect(screen.getByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
  return { ...view, onIdentityRejected };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  forgetUnsent();
  saveIdentity(identity);
  submit = vi.spyOn(gameApi, 'submitAction').mockImplementation(async (_c, _g, _r, revision, action) => {
    const moves = action.type === 'move' ? [`${action.from}${action.to}${action.promotion ?? ''}`] : [];
    return { game: game({ revision: revision + 1 }, moves, fen), duplicate: false };
  });
});
afterEach(() => {
  visibility('visible');
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a move in a game with Undo before sending', () => {
  it('is shown on the board at once, not sent for five seconds, and then sent exactly once with a new request', async () => {
    await open(game());
    play('e2', 'e4');
    // On the board, named as not sent; the status says so once; nothing has gone to the server.
    expect(square('e4')).toHaveAccessibleName('e4, white pawn, not sent yet');
    expect(square('e2')).toHaveAccessibleName('e2, empty');
    expect(screen.getByRole('status')).toHaveTextContent('e4 is not sent yet. Undo or Send now.');
    expect(bar()).toHaveTextContent('e4 · Sending in 5 seconds');
    expect(button('Undo')).toBeEnabled();
    expect(button('Send now')).toBeEnabled();
    await tick(HOLD_MS - 1);
    expect(submit).not.toHaveBeenCalled();
    await tick(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.stringMatching(/^[0-9a-f-]{36}$/), 1, { type: 'move', from: 'e2', to: 'e4' });
    // Once sent there is no Undo.
    expect(bar()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await tick(60_000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
  });

  it('counts down in words for the eye only: the status is said once and the seconds are hidden from a screen reader', async () => {
    await open(game());
    play('e2', 'e4');
    const status = screen.getByRole('status');
    const said = status.textContent;
    for (const [after, shown] of [[0, '5 seconds'], [1_100, '4 seconds'], [2_000, '2 seconds'], [1_000, '1 second']] as const) {
      await tick(after);
      expect(bar()).toHaveTextContent(`Sending in ${shown}`);
      expect(status.textContent).toBe(said);
    }
    // The counting text is not in any live region and is hidden from assistive technology.
    const counting = within(bar()!).getByText(/Sending in/);
    expect(counting).toHaveAttribute('aria-hidden', 'true');
    expect(counting.closest('[role="status"], [aria-live], [role="alert"]')).toBeNull();
    expect(bar()!.querySelector('.move-hold-time')).toHaveAttribute('aria-hidden', 'true');
  });

  it('Undo puts the confirmed position back with the keyboard on the square the piece came from, sends nothing, and another move can be made', async () => {
    await open(game());
    play('e2', 'e4');
    await tick(3_000);
    click(button('Undo'));
    await tick(0);
    expect(bar()).toBeNull();
    expect(square('e2')).toHaveAccessibleName('e2, white pawn');
    expect(square('e4')).toHaveAccessibleName('e4, empty');
    expect(square('e2')).toHaveFocus();
    expect(square('e2')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('Your move');
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    // No notice: the player did it.
    expect(screen.queryByText(/was not sent/)).toBeNull();
    // Another choice, with its own five seconds.
    play('d2', 'd4');
    await tick(HOLD_MS - 1);
    expect(submit).not.toHaveBeenCalled();
    await tick(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][4]).toEqual({ type: 'move', from: 'd2', to: 'd4' });
  });

  it('Send now sends at once and once; the deadline that follows sends nothing more', async () => {
    await open(game());
    play('e2', 'e4');
    await tick(1_000);
    button('Send now').focus();
    click(button('Send now'));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await tick(0);
    // The button is gone: the keyboard is on the board, at the move.
    expect(square('e4')).toHaveFocus();
    await tick(60_000);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('holds one move only: the board takes no other until Undo or sending, and says why', async () => {
    await open(game());
    play('e2', 'e4');
    click(square('d2'));
    expect(screen.getByText('Your move e4 is not sent yet. Undo it to make another.')).toBeInTheDocument();
    click(square('d4'));
    expect(square('d2')).toHaveAccessibleName('d2, white pawn');
    await tick(HOLD_MS);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][4]).toEqual({ type: 'move', from: 'e2', to: 'e4' });
  });

  it('a capture, en passant, a promotion and a castle of each kind are all held, and sent as what they are', async () => {
    const cases: { name: string; fen: string; make: () => void; held: string; sent: object }[] = [
      { name: 'capture', fen: '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', make: () => play('e4', 'd5'), held: 'exd5', sent: { type: 'move', from: 'e4', to: 'd5' } },
      { name: 'en passant', fen: '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', make: () => play('e5', 'd6'), held: 'exd6', sent: { type: 'move', from: 'e5', to: 'd6' } },
      { name: 'castling short', fen: '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', make: () => play('e1', 'g1'), held: 'O-O', sent: { type: 'move', from: 'e1', to: 'g1' } },
      { name: 'castling long', fen: '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', make: () => play('e1', 'c1'), held: 'O-O-O', sent: { type: 'move', from: 'e1', to: 'c1' } },
    ];
    for (const c of cases) {
      submit.mockClear();
      const view = await open(game({}, [], c.fen));
      c.make();
      expect(bar(), c.name).toHaveTextContent(`${c.held} · Sending in 5 seconds`);
      await tick(HOLD_MS - 1);
      expect(submit, c.name).not.toHaveBeenCalled();
      await tick(1);
      expect(submit.mock.calls.map((call) => call[4]), c.name).toEqual([c.sent]);
      view.unmount();
    }
  });

  it('a promotion starts its five seconds when the piece is chosen, not when the pawn is moved', async () => {
    await open(game({}, [], '4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
    play('a7', 'a8');
    const dialog = screen.getByRole('dialog', { name: 'Promote pawn to' });
    await tick(60_000);
    // Choosing took a minute: nothing was held, nothing sent.
    expect(bar()).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    click(within(dialog).getByRole('button', { name: /knight/i }));
    expect(bar()).toHaveTextContent('a8=N · Sending in 5 seconds');
    expect(square('a8')).toHaveAccessibleName('a8, white knight, not sent yet');
    await tick(HOLD_MS - 1);
    expect(submit).not.toHaveBeenCalled();
    // Undone, the pawn is back and can promote to something else.
    click(button('Undo'));
    await tick(0);
    expect(square('a7')).toHaveAccessibleName('a7, white pawn');
    play('a7', 'a8');
    click(within(screen.getByRole('dialog', { name: 'Promote pawn to' })).getByRole('button', { name: /queen/i }));
    await tick(HOLD_MS);
    expect(submit.mock.calls.map((call) => call[4])).toEqual([{ type: 'move', from: 'a7', to: 'a8', promotion: 'q' }]);
  });

  it('Fischer Random castles, by their own buttons, are held and sent as castles', async () => {
    for (const [label, side, king, rook] of [
      [/Castle kingside: king to g1, rook to f1/, 'kingside', 'g1', 'f1'],
      [/Castle queenside: king to c1, rook to d1/, 'queenside', 'c1', 'd1'],
    ] as const) {
      submit.mockClear();
      submit.mockImplementation(async (_c, _g, _r, revision) => ({ game: fischer({ revision: revision + 1 }, [side === 'kingside' ? 'f1g1' : 'f1b1']), duplicate: false }));
      const view = await open(fischer());
      click(square('f1'));
      click(button(label));
      expect(bar()).toHaveTextContent(side === 'kingside' ? 'O-O ·' : 'O-O-O ·');
      expect(square(king)).toHaveAccessibleName(`${king}, white king, not sent yet`);
      expect(square(rook)).toHaveAccessibleName(`${rook}, white rook`);
      // No castle control is offered again while this one waits.
      expect(screen.queryByRole('group', { name: 'Castle' })).toBeNull();
      await tick(HOLD_MS - 1);
      expect(submit).not.toHaveBeenCalled();
      await tick(1);
      expect(submit.mock.calls.map((call) => call[4])).toEqual([{ type: 'castle', side }]);
      view.unmount();
    }
    // And undone, the king is back on its square, with the keyboard there.
    await open(fischer());
    click(square('f1'));
    click(button(/Castle kingside/));
    click(button('Undo'));
    await tick(0);
    expect(square('f1')).toHaveAccessibleName('f1, white king');
    expect(square('f1')).toHaveFocus();
  });

  it('a mating move is not a finished game until the server says so: no result, no rematch, no deletion, and the move list is the confirmed one', async () => {
    // Fool's mate from Black's side: after f3 e5 g4, Qh4 is mate.
    const before = ['f2f3', 'e7e5', 'g2g4'];
    submit.mockImplementation(async () => ({
      game: game({ yourSeat: 'black', status: 'finished', result: 'black', termination: 'checkmate', canDelete: true }, [...before, 'd8h4']),
      duplicate: false,
    }));
    await open(game({ yourSeat: 'black' }, before));
    play('d8', 'h4');
    expect(bar()).toHaveTextContent('Qh4# · Sending in 5 seconds');
    expect(screen.getByRole('status')).toHaveTextContent('Qh4# is not sent yet. Undo or Send now.');
    expect(screen.getByRole('status')).not.toHaveTextContent(/checkmate|wins/i);
    expect(screen.queryByRole('button', { name: /Play again/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Review the game' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.getByText('Moves (3)')).toBeInTheDocument();
    expect(document.querySelector('.plate-badge, .badge-won')).toBeNull();
    // It can still be taken back.
    click(button('Undo'));
    await tick(0);
    expect(square('d8')).toHaveAccessibleName('d8, black queen');
    expect(screen.getByRole('status')).toHaveTextContent('Your move');
    play('d8', 'h4');
    await tick(HOLD_MS);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Checkmate. You win');
    expect(screen.getByRole('button', { name: /Play again/ })).toBeInTheDocument();
  });
});

describe('a game without the hold', () => {
  it('set up with moves sent at once: the move is sent immediately, and the table says how it was set up', async () => {
    await open(game({ moveGrace: false }));
    play('e2', 'e4');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
    expect(screen.getByText(/In this game moves are sent at once, without Undo\./)).toBeInTheDocument();
  });

  it('read from a backend that does not say: sent immediately, and neither setting is claimed', async () => {
    await open(game({ moveGrace: undefined }));
    play('e2', 'e4');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
    expect(screen.queryByText(/In this game/)).toBeNull();
  });

  it('with the hold, the table says so, and that leaving cancels a waiting move', async () => {
    await open(game());
    expect(screen.getByText(/In this game each move waits 5 seconds before it is sent, with Undo and Send now\. If you leave or hide the page in that time, the move is not sent/)).toBeInTheDocument();
  });
});

describe('leaving while a move waits', () => {
  it('hiding the page gives the move up; back again nothing is sent, and a notice names the move until it is dismissed', async () => {
    await open(game());
    play('e2', 'e4');
    await tick(2_000);
    act(() => visibility('hidden'));
    expect(bar()).toBeNull();
    expect(square('e2')).toHaveAccessibleName('e2, white pawn');
    act(() => visibility('visible'));
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    // The game was read again on return and it is still this player's move: only then is that said.
    expect(notice()).toHaveTextContent('Your move e4 was not sent because you left the page before it was sent. It is still your turn.');
    // Polls come and go; it stays.
    await tick(20_000);
    expect(notice()).toHaveTextContent('Your move e4 was not sent');
    click(within(notice()!).getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/was not sent/)).toBeNull();
    // And the move can be made again, by the player.
    play('e2', 'e4');
    await tick(HOLD_MS);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('does not say "still your turn" until a reading made afterwards shows it, and never if it is not', async () => {
    await open(game());
    play('e2', 'e4');
    // The server cannot be reached on return: nothing is known, so nothing is claimed.
    getGame.mockRejectedValue(new NetworkError('offline'));
    act(() => visibility('hidden'));
    act(() => visibility('visible'));
    await tick(0);
    expect(notice()).toHaveTextContent('Your move e4 was not sent because you left the page before it was sent.');
    expect(screen.queryByText(/still your turn/)).toBeNull();
    // Reached again, and the other player has resigned meanwhile.
    getGame.mockResolvedValue({ game: game({ status: 'finished', result: 'white', termination: 'resignation', revision: 2 }) });
    await tick(4_000);
    expect(screen.getByText(/Your move e4 was not sent/)).toBeInTheDocument();
    expect(screen.queryByText(/still your turn/)).toBeNull();
  });

  it('a poll already on its way when the move is given up does not make it "still your turn": only a reading begun afterwards does (review of #199)', async () => {
    await open(game());
    play('e2', 'e4');
    // The page's poll at 4 s is asked for, and its answer is slow.
    let answerOld!: (value: { game: SharedGame }) => void;
    getGame.mockImplementationOnce(() => new Promise((resolve) => (answerOld = resolve)));
    await tick(4_000);
    expect(answerOld).toBeDefined();
    // The move is given up while that poll is out. The reading made on return is slow too.
    let answerFresh!: (value: { game: SharedGame }) => void;
    getGame.mockImplementationOnce(() => new Promise((resolve) => (answerFresh = resolve)));
    await tick(1);
    act(() => visibility('hidden'));
    await tick(1);
    act(() => visibility('visible'));
    expect(answerFresh).toBeDefined();
    // The old poll answers now, after the move was given up, saying it is this player's move:
    // true when it was asked, and no evidence of how things stand now.
    await act(async () => answerOld({ game: game() }));
    expect(notice()).toHaveTextContent(/^Your move e4 was not sent because you left the page before it was sent\.OK$/);
    await tick(2_000);
    expect(notice()).not.toHaveTextContent('still your turn');
    // The reading begun after it answers: now it can be said.
    await act(async () => answerFresh({ game: game() }));
    expect(notice()).toHaveTextContent('Your move e4 was not sent because you left the page before it was sent. It is still your turn.');
    expect(submit).not.toHaveBeenCalled();
  });

  it('the notice ends with the session: the same player signed in again, here or in another tab, is not shown it (review of #199)', async () => {
    const again: Identity = { ...identity, credential: 'D'.repeat(43) };
    // Signed in again in this tab, then back at the game.
    const first = await open(game());
    play('e2', 'e4');
    first.unmount();
    expect(sessionStorage.getItem('friendlygames.unsentMove')).not.toBeNull();
    forgetIdentity(identity.credential);
    saveIdentity(again);
    expect(sessionStorage.getItem('friendlygames.unsentMove')).toBeNull();
    const second = await open(game(), again);
    expect(notice()).toBeNull();
    // A logout in another tab while this page shows the notice: it goes, at once.
    play('e2', 'e4');
    act(() => visibility('hidden'));
    act(() => visibility('visible'));
    expect(notice()).toHaveTextContent('Your move e4 was not sent');
    localStorage.removeItem('friendlygames.identity');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' })));
    expect(notice()).toBeNull();
    expect(sessionStorage.getItem('friendlygames.unsentMove')).toBeNull();
    second.unmount();
  });

  it('going to another page and coming back: not sent, and the notice is there at the same game for the same player only', async () => {
    const first = await open(game());
    play('e2', 'e4');
    first.unmount();
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    // What the tab keeps is the notice and nothing that could send the move.
    const kept = sessionStorage.getItem('friendlygames.unsentMove')!;
    expect(JSON.parse(kept)).toEqual({ session: expect.stringMatching(/^[0-9a-f]{8}$/), playerId: 'p-arne', games: { [GAME_ID]: { state: 'unsent', name: 'e4', reason: 'left', at: expect.any(Number) } } });
    expect(kept).not.toMatch(/e2|requestId|CCCCC|revision/);

    const back = await open(game());
    expect(notice()).toHaveTextContent('Your move e4 was not sent because you left the page before it was sent. It is still your turn.');
    expect(square('e2')).toHaveAccessibleName('e2, white pawn');
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    back.unmount();

    // Another player in this browser sees nothing of it.
    forgetIdentity(identity.credential);
    const harald: Identity = { playerId: 'p-harald', displayName: 'Harald', credential: 'H'.repeat(43) };
    saveIdentity(harald);
    await open(game({ yourSeat: 'black' }), harald);
    expect(screen.queryByText(/was not sent/)).toBeNull();
    expect(sessionStorage.getItem('friendlygames.unsentMove')).toBeNull();
  });

  it('a reload, or a page that died without a word: the next page for the game says the move was never sent', async () => {
    const first = await open(game());
    play('g1', 'f3');
    // As a reload does it: pagehide, then the page is gone.
    act(() => void window.dispatchEvent(new Event('pagehide')));
    first.unmount();
    const reloaded = await open(game());
    expect(notice()).toHaveTextContent('Your move Nf3 was not sent because you left the page before it was sent.');
    click(within(notice()!).getByRole('button', { name: 'OK' }));
    reloaded.unmount();

    // No event at all (a crash, a discarded tab that is restored): the note written while it waited speaks.
    holdStarted(identity, GAME_ID, 'Qd4');
    await open(game());
    expect(notice()).toHaveTextContent('Your move Qd4 was not sent because the page was closed or reloaded before it was sent. It is still your turn.');
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
  });

  it('logging out, here or in another tab, sends nothing and leaves no notice for whoever comes next', async () => {
    await open(game());
    play('e2', 'e4');
    forgetIdentity(identity.credential);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' })));
    expect(bar()).toBeNull();
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('friendlygames.unsentMove')).toBeNull();
    expect(screen.queryByText(/was not sent/)).toBeNull();
  });
});

describe('the game changing while a move waits', () => {
  it('a newer game from the server gives the move up at once, shows the server’s position and says why', async () => {
    await open(game());
    play('e2', 'e4');
    await tick(1_000);
    // Played from another device meanwhile: d4, and Harald has answered.
    getGame.mockResolvedValue({ game: game({}, ['d2d4', 'd7d5']) });
    await tick(3_000);
    expect(bar()).toBeNull();
    expect(square('e2')).toHaveAccessibleName('e2, white pawn');
    expect(square('d4')).toHaveAccessibleName('d4, white pawn');
    // The reading that showed the change was asked for before the move was given up: it is not
    // the one to say whose turn it is. The next one is.
    expect(notice()).toHaveTextContent(/^Your move e4 was not sent because the game changed before it was sent\. Here’s the latest position\.OK$/);
    await tick(4_000);
    expect(notice()).toHaveTextContent('Your move e4 was not sent because the game changed before it was sent. Here’s the latest position. It is still your turn.');
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
  });

  it('the other player resigning, and the game being deleted, give it up too', async () => {
    const resigned = await open(game());
    play('e2', 'e4');
    getGame.mockResolvedValue({ game: game({ status: 'finished', result: 'white', termination: 'resignation', revision: 2 }) });
    await tick(4_000);
    expect(bar()).toBeNull();
    expect(notice()).toHaveTextContent('Your move e4 was not sent because the game changed before it was sent. Here’s the latest position.');
    expect(notice()).not.toHaveTextContent('still your turn');
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
    resigned.unmount();
    forgetUnsent();

    await open(game());
    play('e2', 'e4');
    getGame.mockRejectedValue(new ApiError(404, 'game_not_found', 'No such game.'));
    await tick(4_000);
    expect(screen.getByRole('heading', { name: 'Game not found' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your move e4 was not sent.');  // the page for a missing game
    await tick(60_000);
    expect(submit).not.toHaveBeenCalled();
  });

  it('polls that find the same revision, and statements arriving, do not reset or cancel the countdown', async () => {
    await open(game());
    play('e2', 'e4');
    // A poll at 4 s returns the same game (a new object, as from the network).
    getGame.mockImplementation(async () => ({ game: game() }));
    await tick(4_100);
    expect(getGame.mock.calls.length).toBeGreaterThan(1);
    expect(bar()).toHaveTextContent('Sending in 1 second');
    expect(submit).not.toHaveBeenCalled();
    await tick(900);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('once a move has been sent', () => {
  it('there is no Undo while it is saved, and a lost answer is retried with the same request, never as a new move', async () => {
    submit.mockRejectedValueOnce(new NetworkError('offline'));
    await open(game());
    play('e2', 'e4');
    await tick(HOLD_MS);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByText(/Couldn’t confirm whether your move was saved/)).toBeInTheDocument();
    click(button('Retry'));
    await tick(0);
    // The same request again, at once: a retry is not a new move and is not held.
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(bar()).toBeNull();
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
  });

  it('leaving cannot take it back: it is not turned into an unsent notice', async () => {
    let answer!: (value: { game: SharedGame; duplicate: boolean }) => void;
    submit.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = await open(game());
    play('e2', 'e4');
    click(button('Send now'));
    act(() => visibility('hidden'));
    view.unmount();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('friendlygames.unsentMove')).toBeNull();
    await act(async () => answer({ game: game({}, ['e2e4']), duplicate: false }));
  });

  it('resigning is not held: after its own confirmation it is sent at once, and a move still waiting is dropped first', async () => {
    submit.mockImplementation(async (_c, _g, _r, revision) => ({
      game: game({ status: 'finished', result: 'black', termination: 'resignation', revision: revision + 1 }),
      duplicate: false,
    }));
    await open(game());
    play('e2', 'e4');
    click(screen.getByText('Game'));
    click(button('Resign…'));
    // Asked first, as always; the move goes on waiting meanwhile.
    expect(submit).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();
    click(button('Resign'));
    expect(bar()).toBeNull();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0].slice(3)).toEqual([1, { type: 'resign' }]);
    await tick(60_000);
    // The move was never sent, before or after.
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
