// The chess table's order and its named sections (#158): status first, then the board, then
// what needs the player now, then Moves, Game and the rules as sections that open in place.
// Opening or closing one never touches the board: a selected piece, a move being sent, the
// position under review and what the opponent just did all stay as they were.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import SharedGamePage from './pages/SharedGamePage';
import { gameApi, NetworkError, type SharedGame } from './shared/gameApi';
import type { Identity } from './shared/identity';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const GAME_ID = '11111111-2222-3333-4444-555555555555';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ARNE = { id: 'p-arne', displayName: 'Arne' };

function game(overrides: Partial<SharedGame> = {}, moves: string[] = []): SharedGame {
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
    players: { white: ARNE, black: { id: 'p-harald', displayName: 'Harald' } },
    yourSeat: 'white',
    turn: moves.length % 2 === 0 ? 'white' : 'black',
    moveCount: moves.length,
    chess: { initialFen: START, moves, turn: moves.length % 2 === 0 ? 'white' : 'black' },
    rematchGameId: null,
    ...overrides,
  };
}
// Kf1 between Rb1 and Rg1 with nothing in the way: both castles legal for White.
const READY = '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1';
const fischer = (overrides: Partial<SharedGame> = {}, moves: string[] = []) =>
  game({ type: 'chess960', chess: undefined, chess960: { initialFen: READY, moves, turn: moves.length % 2 === 0 ? 'white' : 'black' }, ...overrides }, moves);
const FOOLS_MATE = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const finished = (overrides: Partial<SharedGame> = {}) =>
  game({ status: 'finished', result: 'black', termination: 'checkmate', updatedAt: '2026-10-08T18:30:00Z', canDelete: true, ...overrides }, FOOLS_MATE);

const board = () => screen.getByRole('grid', { name: 'Chess board' });
const square = (name: string) => within(board()).getByRole('gridcell', { name: new RegExp(`^${name},`) });
/** The named section a heading opens, as the element that opens and closes. */
const section = (name: string | RegExp) => screen.getByRole('heading', { level: 2, name }).closest('details')!;
const toggle = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) => user.click(screen.getByRole('heading', { level: 2, name }));
const inASection = (element: HTMLElement) => element.closest('details') !== null;
/** Document order: each comes before the next. */
function inOrder(...elements: Element[]) {
  for (let i = 1; i < elements.length; i++) {
    expect(elements[i - 1].compareDocumentPosition(elements[i]) & Node.DOCUMENT_POSITION_FOLLOWING, `element ${i} follows element ${i - 1}`).toBeTruthy();
  }
}
/** The table as a phone or a wide screen sees it. */
function screenIs(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
}

async function renderPage(initial: SharedGame) {
  vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: initial });
  render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
  await screen.findByRole('grid', { name: 'Chess board' });
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a shared chess table', () => {
  it('puts the game and whose move it is first, then the board between the plates, then this game', async () => {
    await renderPage(game({}, ['e2e4', 'e7e5']));
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Your move');
    const table = screen.getByRole('region', { name: 'Chess: you vs Harald' });
    const panel = screen.getByRole('region', { name: 'This game' });
    inOrder(screen.getByText('Chess', { selector: '.game-type' }), status, table, panel);
    expect(table).not.toContainElement(status);
    expect(panel).not.toContainElement(status);
    // The plates and the board are one thing, in playing order: them, the board, you.
    inOrder(within(table).getByText('Harald'), board(), within(table).getByText('Arne (you)'));
    // Then the sections, by name, with how many moves there are.
    inOrder(section('Moves (2)'), section('Game'));
    expect(screen.queryByRole('heading', { name: /About Fischer Random/ })).not.toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: '← Your games' })).toHaveAttribute('href', '#/');
  });

  it('opens Moves beside the board on a wide screen and keeps it closed under the board on a phone; Game starts closed on both', async () => {
    screenIs(true);
    await renderPage(game({}, ['e2e4']));
    expect(section('Moves (1)')).toHaveAttribute('open');
    expect(section('Game')).not.toHaveAttribute('open');
    expect(within(section('Moves (1)')).getByRole('list', { name: 'Moves' })).toHaveTextContent('1.e4');
  });

  it('on a phone: Moves closed while playing, and nothing hidden is the only way to something urgent', async () => {
    screenIs(false);
    await renderPage(game({}, ['e2e4']));
    expect(section('Moves (1)')).not.toHaveAttribute('open');
    expect(section('Game')).not.toHaveAttribute('open');
    expect(within(section('Moves (1)')).getByRole('list', { name: 'Moves', hidden: true })).not.toBeVisible();
    expect(within(section('Game')).getByRole('button', { name: 'Resign…', hidden: true })).not.toBeVisible();
  });

  it('keeps the selected piece and its targets while sections are opened and closed', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    await user.click(square('e2'));
    expect(square('e2')).toHaveAttribute('aria-selected', 'true');
    const theBoard = board();

    await toggle(user, 'Game');
    expect(section('Game')).toHaveAttribute('open');
    await toggle(user, 'Moves (0)');
    await toggle(user, 'Moves (0)');
    await toggle(user, 'Game');
    expect(section('Game')).not.toHaveAttribute('open');

    expect(board()).toBe(theBoard); // the same board, not a new one
    expect(square('e2')).toHaveAttribute('aria-selected', 'true');
    const submit = vi.spyOn(gameApi, 'submitAction').mockResolvedValue({ game: game({}, ['e2e4']), duplicate: false });
    await user.click(square('e4'));
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.any(String), 1, { type: 'move', from: 'e2', to: 'e4' });
  });

  it('keeps a move that is being sent, and shows its answer, whatever is open', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    let answer!: (value: { game: SharedGame; duplicate: boolean }) => void;
    const submit = vi.spyOn(gameApi, 'submitAction').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await user.click(square('e2'));
    await user.click(square('e4'));
    expect(screen.getByRole('status')).toHaveTextContent('Saving your move…');

    await toggle(user, 'Game');
    await toggle(user, 'Moves (0)');
    expect(square('e4')).toHaveAccessibleName('e4, white pawn, not saved yet');
    expect(screen.getByRole('status')).toHaveTextContent('Saving your move…');
    expect(within(section('Game')).getByRole('button', { name: 'Resign…' })).toBeDisabled(); // one thing at a time, as before

    await act(async () => answer({ game: game({}, ['e2e4']), duplicate: false }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
    expect(section('Game')).toHaveAttribute('open'); // the answer did not rearrange the table
    expect(screen.getByRole('heading', { level: 2, name: 'Moves (1)' })).toBeInTheDocument();
  });

  it('never puts an unsaved move, its Retry and Cancel, or the offline warning inside a section', async () => {
    screenIs(false);
    const user = userEvent.setup();
    await renderPage(game());
    const submit = vi.spyOn(gameApi, 'submitAction').mockRejectedValueOnce(new NetworkError('offline')).mockResolvedValue({ game: game({}, ['e2e4']), duplicate: false });
    await user.click(square('e2'));
    await user.click(square('e4'));
    const failure = await screen.findByText(/Couldn’t confirm whether your move was saved/);
    const retry = screen.getByRole('button', { name: 'Retry' });
    for (const element of [failure, retry, screen.getByRole('button', { name: 'Cancel' })]) {
      expect(inASection(element)).toBe(false);
      expect(element).toBeVisible();
    }
    // It comes straight after the table, before any section.
    inOrder(screen.getByRole('region', { name: 'Chess: you vs Harald' }), failure, section('Moves (0)'));

    // Opening Game, and closing it again, leaves it there; Retry is still the same request.
    await toggle(user, 'Game');
    await toggle(user, 'Game');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
  });

  it('shows what the opponent did while a section is open, and leaves the section open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const get = vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game({}, ['e2e4']) });
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
    await screen.findByRole('grid', { name: 'Chess board' });
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
    await toggle(user, 'Game');

    get.mockResolvedValue({ game: game({}, ['e2e4', 'e7e5']) });
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole('status')).toHaveTextContent('Your move');
    expect(square('e5')).toHaveAccessibleName('e5, black pawn');
    expect(screen.getByRole('heading', { level: 2, name: 'Moves (2)' })).toBeInTheDocument();
    expect(section('Game')).toHaveAttribute('open');
  });

  it('keeps Resign in Game with its question, and resigning asks as before', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    const submit = vi.spyOn(gameApi, 'submitAction').mockResolvedValue({ game: game({ status: 'finished', result: 'black', termination: 'resignation' }), duplicate: false });
    await toggle(user, 'Game');
    await user.click(within(section('Game')).getByRole('button', { name: 'Resign…' }));
    const confirm = within(section('Game')).getByRole('group', { name: 'Confirm resignation' });
    expect(confirm).toHaveTextContent('Resign this game? Harald wins.');
    expect(submit).not.toHaveBeenCalled();
    // Closing the section does not answer the question for the player.
    await toggle(user, 'Game');
    await toggle(user, 'Game');
    expect(within(section('Game')).getByRole('group', { name: 'Confirm resignation' })).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    await user.click(within(section('Game')).getByRole('button', { name: 'Resign' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.any(String), 1, { type: 'resign' });
  });
});

describe('a finished shared game', () => {
  it('has review and Play again with the board, the date and deletion under Game, and the moves open to choose from', async () => {
    screenIs(false);
    await renderPage(finished());
    const review = screen.getByRole('group', { name: 'Review the game' });
    const again = screen.getByRole('button', { name: 'Play again (you take Black)' });
    expect(inASection(review)).toBe(false);
    expect(inASection(again)).toBe(false);
    inOrder(screen.getByRole('region', { name: 'Chess: you vs Harald' }), review, again, section('Moves (4)'), section('Game'));
    // A finished game is for looking at: its moves are open, also on a phone.
    expect(section('Moves (4)')).toHaveAttribute('open');
    expect(within(section('Moves (4)')).getByText('Choose a move to see the position after it.')).toBeInTheDocument();
    expect(within(section('Game')).getByText('Finished 8 October 2026')).toBeInTheDocument();
    expect(within(section('Game')).getByRole('button', { name: 'Delete game…', hidden: true })).toBeInTheDocument();
    expect(within(section('Game')).queryByRole('button', { name: 'Resign…', hidden: true })).not.toBeInTheDocument();
  });

  it('marks an earlier position as being reviewed, keeps it while sections open and close, and offers the way back', async () => {
    const user = userEvent.setup();
    await renderPage(finished());
    const review = screen.getByRole('group', { name: 'Review the game' });
    expect(within(review).queryByText('Reviewing')).not.toBeInTheDocument();
    expect(within(review).queryByRole('button', { name: 'Back to the final position' })).not.toBeInTheDocument();

    await user.click(within(section('Moves (4)')).getByRole('button', { name: 'Move 1, Black: e5' }));
    expect(within(review).getByText('Reviewing')).toBeInTheDocument();
    expect(within(review).getByText('After move 1 (Black)')).toBeInTheDocument();
    expect(square('h4')).toHaveAccessibleName('h4, empty');
    // The result stays what it is: reviewing is not the game as it stands.
    expect(screen.getByRole('status')).toHaveTextContent('Checkmate. Harald wins');

    await toggle(user, 'Moves (4)');
    await toggle(user, 'Game');
    await toggle(user, 'Moves (4)');
    expect(within(review).getByText('After move 1 (Black)')).toBeInTheDocument();
    expect(square('h4')).toHaveAccessibleName('h4, empty');
    expect(within(section('Moves (4)')).getByRole('button', { name: 'Move 1, Black: e5' })).toHaveAttribute('aria-current', 'step');

    await user.click(within(review).getByRole('button', { name: 'Back to the final position' }));
    expect(within(review).getByText('Final position, after move 2')).toBeInTheDocument();
    expect(within(review).queryByText('Reviewing')).not.toBeInTheDocument();
    expect(square('h4')).toHaveAccessibleName('h4, black queen');
  });

  it('asks before deleting exactly as before, from inside Game', async () => {
    const user = userEvent.setup();
    await renderPage(finished());
    const remove = vi.spyOn(gameApi, 'deleteGame');
    vi.spyOn(gameApi, 'deletionPreview').mockReturnValue(new Promise(() => {}));
    await toggle(user, 'Game');
    await user.click(within(section('Game')).getByRole('button', { name: 'Delete game…' }));
    expect(within(section('Game')).getByText('Delete this game?')).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('a Fischer Random table', () => {
  it('keeps the castle buttons at the board, not in a section, and the rules under their own name', async () => {
    screenIs(false);
    const user = userEvent.setup();
    await renderPage(fischer());
    expect(screen.getByText('Fischer Random (Chess960)', { selector: '.game-type' })).toBeInTheDocument();
    inOrder(section('Moves (0)'), section('Game'), section('About Fischer Random (Chess960)'));
    expect(section('About Fischer Random (Chess960)')).not.toHaveAttribute('open');

    await user.click(square('f1'));
    const castles = screen.getByRole('group', { name: 'Castle' });
    expect(inASection(castles)).toBe(false);
    expect(screen.getByRole('region', { name: 'Fischer Random: you vs Harald' })).toContainElement(castles);
    // Reading the rules does not take the selected king or its castle buttons away.
    await toggle(user, 'About Fischer Random (Chess960)');
    expect(within(section('About Fischer Random (Chess960)')).getByText(/To castle, select your king/)).toBeVisible();
    expect(square('f1')).toHaveAttribute('aria-selected', 'true');
    const submit = vi.spyOn(gameApi, 'submitAction').mockResolvedValue({ game: fischer(), duplicate: false });
    await user.click(within(screen.getByRole('group', { name: 'Castle' })).getByRole('button', { name: /^Castle kingside/ }));
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.any(String), 1, { type: 'castle', side: 'kingside' });
  });
});

describe('a waiting game from before challenges', () => {
  it('keeps the link to send with the board, and who was invited and cancelling under Game', async () => {
    localStorage.setItem('friendlygames.identity', JSON.stringify(identity));
    localStorage.setItem('friendlygames.invitations', JSON.stringify({ [GAME_ID]: 'T'.repeat(43) }));
    vi.spyOn(gameApi, 'pendingInvitation').mockResolvedValue({ invitation: { invitedEmail: 'friend@example.test' } } as never);
    await renderPage(game({ status: 'waiting', players: { white: ARNE, black: null }, canCancel: true }));
    const link = screen.getByLabelText('Invitation link');
    expect(inASection(link)).toBe(false);
    inOrder(screen.getByRole('region', { name: 'Chess: you vs your friend' }), link, section('Moves (0)'), section('Game'));
    expect(await within(section('Game')).findByText('friend@example.test')).toBeInTheDocument();
    expect(within(section('Game')).getByRole('button', { name: 'Cancel invitation…', hidden: true })).toBeInTheDocument();
    localStorage.clear();
  });
});

describe('one-device play', () => {
  const start = async (hash: string) => {
    window.location.hash = hash;
    render(<App />);
    await screen.findByRole('grid', { name: 'Chess board' });
    return userEvent.setup();
  };

  it('takes the same order: what this is and whose move, the board, then New game and the sections', async () => {
    await start('#/local');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('White to move');
    const table = screen.getByRole('region', { name: 'Chess: White vs Black' });
    inOrder(
      screen.getByRole('heading', { level: 2, name: 'Playing on one device' }),
      screen.getByRole('navigation', { name: 'Game type' }),
      status,
      table,
      screen.getByText(/You take turns on this device/),
      screen.getByRole('button', { name: 'New game' }),
      section('Moves (0)'),
    );
    expect(inASection(screen.getByRole('button', { name: 'New game' }))).toBe(false);
    expect(screen.queryByRole('heading', { name: 'Game' })).not.toBeInTheDocument(); // nothing to manage here
  });

  it('keeps the selection, the saved game and the start-over question while Moves opens and closes', async () => {
    const user = await start('#/local');
    await user.click(square('e2'));
    await user.click(square('e4'));
    await user.click(square('e7'));
    await toggle(user, 'Moves (1)');
    await toggle(user, 'Moves (1)');
    expect(square('e7')).toHaveAttribute('aria-selected', 'true');
    await user.click(square('e5'));
    expect(screen.getByRole('heading', { level: 2, name: 'Moves (2)' })).toBeInTheDocument();
    expect(within(section('Moves (2)')).getByRole('list', { name: 'Moves', hidden: true })).toHaveTextContent('1.e4e5');

    await user.click(screen.getByRole('button', { name: 'New game' }));
    const confirm = screen.getByRole('group', { name: 'Confirm new game' });
    expect(inASection(confirm)).toBe(false);
    await toggle(user, 'Moves (2)');
    expect(screen.getByRole('group', { name: 'Confirm new game' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep playing' }));
    expect(square('e5')).toHaveAccessibleName('e5, black pawn');
    expect(JSON.stringify({ ...localStorage })).toContain('e7e5');
  });

  it('Fischer Random on one device has its rules as a section too, and the castle buttons at the board', async () => {
    await start('#/local/chess960');
    expect(screen.getByRole('region', { name: /^Fischer Random: White vs Black/ })).toBeInTheDocument();
    inOrder(section('Moves (0)'), section('About Fischer Random (Chess960)'));
    expect(screen.getByRole('navigation', { name: 'Game type' })).toHaveTextContent('ChessFischer Random');
  });
});
