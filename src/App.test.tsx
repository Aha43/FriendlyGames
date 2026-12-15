import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { completeGame } from '@shared/yatzy/fixtures.ts';
import { ApiError, gameApi, NetworkError, type SharedGame } from './shared/gameApi';
import { table, TABLE_ID } from './test/yatzyTable';

const CREDENTIAL = 'C'.repeat(43);
const TOKEN = 'T'.repeat(43);
const GAME_ID = '11111111-2222-3333-4444-555555555555';

function game(overrides: Partial<SharedGame> = {}): SharedGame {
  return {
    id: GAME_ID,
    type: 'chess',
    schemaVersion: 1,
    status: 'active',
    result: null,
    termination: null,
    revision: 1,
    createdAt: '2026-10-11T10:00:00Z',
    updatedAt: '2026-10-11T10:00:00Z',
    players: { white: { id: 'p-arne', displayName: 'Arne' }, black: { id: 'p-harald', displayName: 'Harald' } },
    yourSeat: 'white',
    turn: 'white',
    moveCount: 0,
    chess: { initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: [], turn: 'white' },
    rematchGameId: null,
    ...overrides,
  };
}

function signIn() {
  localStorage.setItem(
    'friendlygames.identity',
    JSON.stringify({ playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL }),
  );
}

const consoleCalls: unknown[][] = [];

/** Opens one of the three views of Your games (#156). The other two stay in the page, hidden. */
/** Start a game opens in place of the lists (#157). */
async function openStart(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Start a game' }));
  await screen.findByRole('heading', { name: 'Start a game' });
}
/** Give up a start whose answer never came: asked once, then the form is back. */
async function discardUnconfirmed(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Discard…' }));
  expect(screen.getByText(/It may still have been sent/)).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Discard it' }));
}
async function openTab(name: 'Needs you' | 'Waiting' | 'Finished') {
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(`^${name}`) }));
}
/** Opens a friend's row in Finished and returns it: its tally is on the row, its games inside. */
async function openFriend(title: string) {
  const row = (await screen.findByText(title)).closest('details')!;
  row.open = true;
  return row;
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  consoleCalls.length = 0;
  // Nobody played yet unless a test says otherwise (#73).
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
  // No friend invitations waiting unless a test says otherwise (#111).
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void consoleCalls.push(args));
  }
});

afterEach(() => {
  // Device credentials and invitation tokens must never reach logs.
  const logged = JSON.stringify(consoleCalls);
  expect(logged).not.toContain(CREDENTIAL);
  expect(logged).not.toContain(TOKEN);
  vi.restoreAllMocks();
});

describe('onboarding', () => {
  const ENTERED = {
    player: { id: 'p-arne', displayName: 'Arne', email: 'arne@example.test' },
    deviceCredential: CREDENTIAL,
    created: false,
  };

  it('opens an existing player from their email alone, keeping their name', async () => {
    const user = userEvent.setup();
    const enter = vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue(ENTERED);
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    render(<App />);

    expect(screen.getByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Your email'), ' arne@example.test ');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(enter).toHaveBeenCalledWith('arne@example.test', undefined);
    expect(await screen.findByRole('heading', { name: 'Your games' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('friendlygames.identity')!)).toEqual({
      playerId: 'p-arne',
      displayName: 'Arne',
      credential: CREDENTIAL,
    });
  });

  it('asks a new email for a name, then creates the player', async () => {
    const user = userEvent.setup();
    const enter = vi
      .spyOn(gameApi, 'enterPlayer')
      .mockRejectedValueOnce(new ApiError(404, 'player_not_found', 'new'))
      .mockResolvedValueOnce({ ...ENTERED, created: true });
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    render(<App />);
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText(/This email is new here, so you’ll get a new player/)).toBeVisible();
    await user.type(screen.getByLabelText('Your name'), 'Arne');
    await user.click(screen.getByRole('button', { name: 'Create my player' }));
    expect(enter).toHaveBeenLastCalledWith('arne@example.test', 'Arne');
    expect(await screen.findByRole('heading', { name: 'Your games' })).toBeInTheDocument();
  });

  it('keeps both inputs and focuses the name when it is already taken, then retries with another (#76)', async () => {
    const user = userEvent.setup();
    const enter = vi
      .spyOn(gameApi, 'enterPlayer')
      .mockRejectedValueOnce(new ApiError(404, 'player_not_found', 'new'))
      .mockRejectedValueOnce(new ApiError(409, 'name_taken', 'taken'))
      .mockResolvedValueOnce({ ...ENTERED, created: true });
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    render(<App />);
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Your name'), 'Harald');
    await user.click(screen.getByRole('button', { name: 'Create my player' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That name is already in use. Please choose another.');
    const nameField = screen.getByLabelText('Your name');
    await waitFor(() => expect(nameField).toHaveFocus());
    expect(nameField).toHaveAttribute('aria-invalid', 'true');
    expect(nameField).toHaveAccessibleDescription('That name is already in use. Please choose another.');
    expect(screen.getByLabelText('Your email')).toHaveValue('arne@example.test');

    await user.clear(nameField);
    await user.type(nameField, 'Arne');
    expect(nameField).not.toHaveAttribute('aria-invalid');
    await user.click(screen.getByRole('button', { name: 'Create my player' }));
    expect(enter).toHaveBeenLastCalledWith('arne@example.test', 'Arne');
    expect(await screen.findByRole('heading', { name: 'Your games' })).toBeInTheDocument();
  });

  it('goes back to email-only when the email is changed after asking for a name', async () => {
    const user = userEvent.setup();
    const enter = vi
      .spyOn(gameApi, 'enterPlayer')
      .mockRejectedValueOnce(new ApiError(404, 'player_not_found', 'new'))
      .mockResolvedValueOnce(ENTERED);
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    render(<App />);
    await user.type(screen.getByLabelText('Your email'), 'arne@exampel.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByLabelText('Your name');

    await user.clear(screen.getByLabelText('Your email'));
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(enter).toHaveBeenLastCalledWith('arne@example.test', undefined);
  });

  it('says plainly that this is email-only prototype access', () => {
    render(<App />);
    // Visible before submitting, not hidden behind a disclosure.
    const notice = screen.getByText(/Prototype: enter your email to open your games\. Email ownership isn’t checked yet/);
    expect(notice).toBeVisible();
    expect(notice).toHaveTextContent('anyone who knows your email can play as you');
    expect(screen.getByRole('button', { name: 'Continue' })).toHaveAccessibleDescription(/Email ownership isn’t checked yet/);
    expect(screen.queryByText(/only this browser can open them|doesn’t sign you in/)).not.toBeInTheDocument();
  });

  it('keeps the form and saves nothing when the server can’t be reached', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'enterPlayer').mockRejectedValue(new NetworkError('down'));
    render(<App />);
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t reach the game server.');
    expect(localStorage.getItem('friendlygames.identity')).toBeNull();
    expect(screen.getByLabelText('Your email')).toHaveValue('arne@example.test');
  });

  it('takes an invited player who already has a player straight to the table', async () => {
    const user = userEvent.setup();
    window.location.hash = `#/join/${TOKEN}`;
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue(ENTERED);
    const redeem = vi.spyOn(gameApi, 'redeemInvitation').mockResolvedValue({ game: game() });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    render(<App />);
    expect(screen.getByRole('heading', { name: 'You’re invited to a game' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('region', { name: /Chess:/ })).toBeInTheDocument();
    expect(redeem).toHaveBeenCalledWith(CREDENTIAL, TOKEN);
    expect(window.location.hash).toBe(`#/game/${GAME_ID}`);
  });

  it('explains an invitation to a game this version cannot show', async () => {
    signIn();
    window.location.hash = `#/join/${TOKEN}`;
    vi.spyOn(gameApi, 'redeemInvitation').mockRejectedValue(new ApiError(422, 'unsupported_game', 'newer'));
    render(<App />);
    expect(await screen.findByText(/needs a newer version of FriendlyGames\. Reload the page/)).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/join/${TOKEN}`);
  });

  it('asks an invited player to introduce themselves first', () => {
    window.location.hash = `#/join/${TOKEN}`;
    render(<App />);
    expect(screen.getByRole('heading', { name: 'You’re invited to a game' })).toBeInTheDocument();
  });
});

describe('lobby', () => {
  beforeEach(() => {
    signIn();
    vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  });

  it('shows the real chess history with an exact tally per friend', async () => {
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    vi.mocked(gameApi.history).mockResolvedValue({
      history: [
        {
          gameType: 'chess',
          opponent: { id: 'p-harald', displayName: 'Harald' },
          wins: 2,
          draws: 1,
          losses: 1,
          games: [
            { id: GAME_ID, finishedAt: '2026-10-11T12:00:00Z', outcome: 'win', termination: 'resignation', yourSeat: 'black', moveCount: 1 },
            { id: '22222222-2222-3333-4444-555555555555', finishedAt: '2026-10-10T12:00:00Z', outcome: 'loss', termination: 'checkmate', yourSeat: 'white', moveCount: 4 },
          ],
        },
      ],
    });
    render(<App />);
    await openTab('Finished');
    const row = await openFriend('With Harald');
    expect(within(row).getByText('You 2 · Draws 1 · Harald 1')).toBeInTheDocument();
    // The count is of games, each once, and says its unit.
    expect(screen.getByRole('tab', { name: /^Finished/ })).toHaveAccessibleName(/, 2 games$/);
    const games = within(within(row).getByRole('list', { name: 'Finished games with Harald' })).getAllByRole('link');
    expect(games[0]).toHaveTextContent('11 Oct 2026');
    expect(games[0]).toHaveTextContent('You won by resignation · 1 moves');
    expect(games[0]).toHaveAttribute('href', `#/game/${GAME_ID}`);
    expect(games[1]).toHaveTextContent('Harald won by checkmate · 4 moves');
    expect(screen.queryByText('Sample data')).not.toBeInTheDocument();
  });

  it('still lists games when the history cannot be loaded', async () => {
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [game()] });
    vi.mocked(gameApi.history).mockRejectedValue(new NetworkError('offline'));
    render(<App />);
    expect(await screen.findByRole('list', { name: 'Games where it is your turn' })).toHaveTextContent('vs Harald');
    expect(screen.getByText(/Couldn’t load your finished games\. The rest is shown/)).toBeInTheDocument();
    // What did not load is never counted as none.
    expect(screen.getByRole('tab', { name: /^Finished/ })).toHaveAccessibleName(/count could not be loaded$/);
    expect(screen.getByRole('tab', { name: /^Finished/ })).toHaveTextContent('Finished?');
    await openTab('Finished');
    expect(screen.getByText('Your finished games could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('Finished games will be kept here.')).not.toBeInTheDocument();
  });

  it('lists games with whose move it is', async () => {
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({
      games: [
        game(),
        game({
          id: '22222222-2222-3333-4444-555555555555',
          turn: 'black',
          moveCount: 1,
          chess: { ...game().chess!, moves: ['e2e4'], turn: 'black' },
        }),
        game({
          id: '33333333-2222-3333-4444-555555555555',
          status: 'finished',
          result: 'white',
          termination: 'checkmate',
        }),
      ],
    });
    render(<App />);
    // The game to move in is under Needs you, the view that opens first.
    const yours = within(await screen.findByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
    expect(yours).toHaveLength(1);
    expect(yours[0]).toHaveTextContent('vs Harald');
    expect(yours[0]).toHaveTextContent('Your move');
    expect(yours[0]).toHaveAttribute('href', `#/game/${GAME_ID}`);
    expect(screen.getByRole('tab', { name: /^Needs you/ })).toHaveAccessibleName(/, 1 game or challenge$/);
    // The one waiting for Harald is under Waiting, and in neither view twice.
    expect(screen.getByRole('tab', { name: /^Waiting/ })).toHaveAccessibleName(/, 1 game or challenge$/);
    await openTab('Waiting');
    const theirs = within(screen.getByRole('list', { name: 'Games waiting for someone else' })).getAllByRole('link');
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toHaveTextContent('Harald’s move');
    // The finished one is in neither: it belongs to the history.
    expect(screen.queryByRole('list', { name: 'Games where it is your turn' })).not.toBeInTheDocument();
  });

  it('creates a game and offers the invitation link to copy', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    const create = vi.spyOn(gameApi, 'createGame').mockResolvedValue({
      game: game({ status: 'waiting', revision: 0 }),
      invitation: { token: TOKEN },
      duplicate: false,
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<App />);
    await openStart(user); // the same user: a second one would put its own clipboard in place of the one watched here

    await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
    await user.click(screen.getByRole('button', { name: 'Create game' }));

    // Standard chess stays the default type (#55).
    expect(create).toHaveBeenCalledWith(CREDENTIAL, 'harald@example.test', expect.stringMatching(/^[0-9a-f-]{36}$/), 'chess');
    const link = `http://localhost:3000/#/join/${TOKEN}`;
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(link);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(link);
    expect(screen.getByRole('button', { name: 'Copied!' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the table' })).toHaveAttribute('href', `#/game/${GAME_ID}`);
  });

  it('says creation is unconfirmed when the answer is lost, and retries the same request', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    const create = vi
      .spyOn(gameApi, 'createGame')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockResolvedValueOnce({ game: game({ status: 'waiting', revision: 0 }), invitation: { token: TOKEN }, duplicate: true });
    render(<App />);
    await openStart();

    await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
    await user.click(screen.getByRole('button', { name: 'Create game' }));
    expect(await screen.findByText(/Couldn’t confirm whether the game was created/)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing was created/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]); // same request ID: the server finds the game
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(`http://localhost:3000/#/join/${TOKEN}`);
  });

  it('holds an unconfirmed attempt as it was asked; once discarded, a changed email is a new request', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    const create = vi.spyOn(gameApi, 'createGame').mockRejectedValue(new NetworkError('lost'));
    render(<App />);
    await openStart();
    await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
    await user.click(screen.getByRole('button', { name: 'Create game' }));
    await screen.findByText(/Couldn’t confirm/);
    // What was asked is read back, and cannot be changed into something else under the same request.
    expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameChessVariantStandardWithSomeone new, by a link you send (harald@example.test)');
    expect(screen.queryByLabelText('Friend’s email')).not.toBeInTheDocument();
    expect(screen.getByText('To start something different, try again or discard this one first.')).toBeInTheDocument();

    await discardUnconfirmed(user);
    expect(screen.getByLabelText('Friend’s email')).toHaveValue('harald@example.test');
    await user.clear(screen.getByLabelText('Friend’s email'));
    await user.type(screen.getByLabelText('Friend’s email'), 'other@example.test');
    await user.click(screen.getByRole('button', { name: 'Create game' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][2]).not.toBe(create.mock.calls[0][2]);
  });

  describe('choosing a game type (#55)', () => {
    const FISCHER_FEN = '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1';
    const fischerGame = (overrides: Partial<SharedGame> = {}) =>
      game({ type: 'chess960', chess: undefined, chess960: { initialFen: FISCHER_FEN, moves: [], turn: 'white' }, ...overrides });

    it('creates a Fischer Random game when chosen, explaining it first', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      const create = vi
        .spyOn(gameApi, 'createGame')
        .mockResolvedValue({ game: fischerGame({ status: 'waiting', revision: 0 }), invitation: { token: TOKEN }, duplicate: false });
      render(<App />);
      await openStart();

      expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
      expect(screen.queryByText(/one of 960 arrangements/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
      expect(screen.getByText(/one of 960 arrangements/)).toBeInTheDocument();
      expect(screen.getByText(/To castle, select your king and use a castle button/)).toBeInTheDocument();

      await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      expect(create).toHaveBeenCalledWith(CREDENTIAL, 'harald@example.test', expect.stringMatching(/^[0-9a-f-]{36}$/), 'chess960');
      expect(await screen.findByText('Your Fischer Random game is ready. You play White.')).toBeInTheDocument();
      expect(screen.getByText(/Send this Fischer Random invitation to your friend/)).toBeInTheDocument();
    });

    it('retries an unconfirmed creation with the same request ID and type', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      const create = vi
        .spyOn(gameApi, 'createGame')
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockResolvedValueOnce({ game: fischerGame({ status: 'waiting', revision: 0 }), invitation: { token: TOKEN }, duplicate: true });
      render(<App />);
      await openStart();
      await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
      await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      await screen.findByText(/Couldn’t confirm/);
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
      expect(create.mock.calls[1][3]).toBe('chess960');
    });

    it('uses a new request ID when the type is changed after an unconfirmed attempt was discarded', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      const create = vi.spyOn(gameApi, 'createGame').mockRejectedValue(new NetworkError('lost'));
      render(<App />);
      await openStart();
      await user.type(screen.getByLabelText('Friend’s email'), 'harald@example.test');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      await screen.findByText(/Couldn’t confirm/);
      expect(screen.queryByRole('radio', { name: 'Fischer Random (Chess960)' })).not.toBeInTheDocument();
      await discardUnconfirmed(user);
      await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(create.mock.calls[1][2]).not.toBe(create.mock.calls[0][2]);
      expect(create.mock.calls.map((call) => call[3])).toEqual(['chess', 'chess960']);
    });

    it('labels each game in a mixed list and keeps tallies per type', async () => {
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({
        games: [game(), fischerGame({ id: '22222222-2222-3333-4444-555555555555' })],
      });
      const finished = { finishedAt: '2026-11-01T12:00:00Z', termination: 'checkmate' as const, yourSeat: 'white' as const, moveCount: 20 };
      vi.mocked(gameApi.history).mockResolvedValue({
        history: [
          { gameType: 'chess', opponent: { id: 'p-harald', displayName: 'Harald' }, wins: 1, draws: 0, losses: 0, games: [{ id: 'g1', outcome: 'win', ...finished }] },
          { gameType: 'chess960', opponent: { id: 'p-harald', displayName: 'Harald' }, wins: 0, draws: 0, losses: 1, games: [{ id: 'g2', outcome: 'loss', ...finished }] },
        ],
      });
      render(<App />);
      const links = within(await screen.findByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
      expect(links[0]).toHaveTextContent('Chess · You play White');
      expect(links[1]).toHaveTextContent('Fischer Random · You play White');

      await openTab('Finished');
      // One row per friend and game type, each with its own tally.
      expect(within(await openFriend('With Harald')).getByText('You 1 · Draws 0 · Harald 0')).toBeInTheDocument();
      const fischer = await openFriend('Fischer Random with Harald');
      expect(within(fischer).getByText('You 0 · Draws 0 · Harald 1')).toBeInTheDocument();
      expect(within(fischer).getByRole('list', { name: 'Finished Fischer Random games with Harald' })).toBeInTheDocument();
    });
  });

  describe('starting a game with someone already played (#73)', () => {
    const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald', sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T18:00:00Z' };
    const OYSTEIN = { id: '00000000-0000-4000-8000-00000000000b', displayName: 'Øystein', sharedGames: 1, lastSharedGameUpdatedAt: '2026-10-02T10:00:00Z' };
    const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
    const direct = (overrides: Partial<SharedGame> = {}) => ({ game: game({ revision: 0, ...overrides }), invitation: null, duplicate: false });

    beforeEach(() => {
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [HARALD, OYSTEIN] });
    });

    it('lists previous opponents with truthful context and nobody chosen', async () => {
      render(<App />);
      await openStart();
      const picker = await screen.findByRole('group', { name: 'Play with' });
      const harald = within(picker).getByRole('radio', { name: 'Harald' });
      expect(harald).toHaveAccessibleDescription('3 games together · Last shared game 9 Nov 2026');
      expect(within(picker).getByRole('radio', { name: 'Øystein' })).toHaveAccessibleDescription(
        '1 game together · Last shared game 2 Oct 2026',
      );
      for (const radio of within(picker).getAllByRole('radio')) expect(radio).not.toBeChecked();
      expect(within(picker).getByRole('radio', { name: 'Invite someone new' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start game' })).toBeDisabled();
      expect(screen.queryByLabelText('Friend’s email')).not.toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked(); // default type unchanged
    });

    it('starts a game with a chosen opponent by player ID and opens the table, without email or invitation', async () => {
      const user = userEvent.setup();
      const createWith = vi.spyOn(gameApi, 'createGameWith').mockResolvedValue(direct());
      const create = vi.spyOn(gameApi, 'createGame');
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      expect(screen.getByText('You play White. Harald plays Black and sees the game in their lobby.')).toBeInTheDocument();
      expect(screen.queryByLabelText('Friend’s email')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Start game' }));

      expect(createWith).toHaveBeenCalledWith(CREDENTIAL, HARALD.id, UUID, 'chess');
      expect(create).not.toHaveBeenCalled();
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
      expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument();
    });

    it('starts Fischer Random with a chosen opponent', async () => {
      const user = userEvent.setup();
      const createWith = vi.spyOn(gameApi, 'createGameWith').mockResolvedValue(direct({ type: 'chess960' }));
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Øystein' }));
      await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
      expect(screen.getByRole('radio', { name: 'Øystein' })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      expect(createWith).toHaveBeenCalledWith(CREDENTIAL, OYSTEIN.id, UUID, 'chess960');
    });

    it('keeps Invite someone new as the email-and-link flow', async () => {
      const user = userEvent.setup();
      const createWith = vi.spyOn(gameApi, 'createGameWith');
      const create = vi
        .spyOn(gameApi, 'createGame')
        .mockResolvedValue({ game: game({ status: 'waiting', revision: 0 }), invitation: { token: TOKEN }, duplicate: false });
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      await user.click(screen.getByRole('radio', { name: 'Invite someone new' }));
      expect(screen.queryByText(/plays Black/)).not.toBeInTheDocument();
      await user.type(screen.getByLabelText('Friend’s email'), 'new@example.test');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      expect(create).toHaveBeenCalledWith(CREDENTIAL, 'new@example.test', UUID, 'chess');
      expect(createWith).not.toHaveBeenCalled();
      expect(await screen.findByLabelText('Invitation link')).toHaveValue(`http://localhost:3000/#/join/${TOKEN}`);
    });

    it('shows only the invitation form when nobody has been played yet', async () => {
      vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [] });
      render(<App />);
      await openStart();
      await waitFor(() => expect(gameApi.listOpponents).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByText(/Looking for people/)).not.toBeInTheDocument());
      expect(screen.queryByRole('group', { name: 'Play with' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Friend’s email')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create game' })).toBeEnabled();
    });

    it('says the list is loading, and a failure is not “nobody played”, keeping the invitation path', async () => {
      const user = userEvent.setup();
      let fail!: (e: unknown) => void;
      vi.mocked(gameApi.listOpponents)
        .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
        .mockResolvedValueOnce({ opponents: [HARALD] });
      render(<App />);
      await openStart();
      expect(await screen.findByText('Looking for people you can play with…')).toBeInTheDocument();
      expect(screen.getByLabelText('Friend’s email')).toBeInTheDocument();

      fail(new NetworkError('offline'));
      expect(await screen.findByText(/Couldn’t load the people you can play with\. You can still invite someone by email\./)).toBeInTheDocument();
      expect(screen.queryByText(/Looking for people/)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Friend’s email')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Load the list again' }));
      expect(await screen.findByRole('radio', { name: 'Harald' })).not.toBeChecked();
      expect(screen.queryByText(/Couldn’t load the people/)).not.toBeInTheDocument();
    });

    it('keeps an email typed while the list was loading on the invitation path', async () => {
      const user = userEvent.setup();
      let resolve!: (v: { opponents: (typeof HARALD)[] }) => void;
      vi.mocked(gameApi.listOpponents).mockReturnValueOnce(new Promise((r) => (resolve = r)));
      render(<App />);
      await openStart();
      await user.type(await screen.findByLabelText('Friend’s email'), 'new@example.test');
      resolve({ opponents: [HARALD] });
      expect(await screen.findByRole('radio', { name: 'Invite someone new' })).toBeChecked();
      expect(screen.getByLabelText('Friend’s email')).toHaveValue('new@example.test');
      expect(screen.getByRole('radio', { name: 'Harald' })).not.toBeChecked();
    });

    it('retries an unconfirmed start with the same request ID; a different opponent or type is a new request', async () => {
      const user = userEvent.setup();
      const createWith = vi
        .spyOn(gameApi, 'createGameWith')
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockRejectedValueOnce(new ApiError(503, 'unavailable', 'Down'))
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockResolvedValueOnce({ ...direct(), duplicate: true });
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      expect(await screen.findByText(/Couldn’t confirm whether the game was created/)).toBeInTheDocument();
      expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameChessVariantStandardWithHarald');
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(createWith).toHaveBeenCalledTimes(2));
      expect(createWith.mock.calls[1]).toEqual(createWith.mock.calls[0]);

      // Another opponent: the unconfirmed one is discarded first, and this is a new request.
      await discardUnconfirmed(user);
      expect(screen.getByRole('radio', { name: 'Harald' })).toBeChecked(); // the form comes back as it was
      await user.click(screen.getByRole('radio', { name: 'Øystein' }));
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      await waitFor(() => expect(createWith).toHaveBeenCalledTimes(3));
      expect(createWith.mock.calls[2][2]).not.toBe(createWith.mock.calls[0][2]);

      // Another type: a new request again.
      await discardUnconfirmed(user);
      await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      await waitFor(() => expect(createWith).toHaveBeenCalledTimes(4));
      expect(createWith.mock.calls[3][2]).not.toBe(createWith.mock.calls[2][2]);
      expect(createWith.mock.calls[3].slice(1, 2).concat(createWith.mock.calls[3][3])).toEqual([OYSTEIN.id, 'chess960']);

      // The same intent again finds the game the lost reply was about.
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
      expect(createWith.mock.calls[4]).toEqual(createWith.mock.calls[3]);
    });

    it('sends one request however often Start game is pressed, and stays open until it is answered', async () => {
      const user = userEvent.setup();
      let finish!: (v: ReturnType<typeof direct>) => void;
      const createWith = vi.spyOn(gameApi, 'createGameWith').mockReturnValue(new Promise((r) => (finish = r)));
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      const start = screen.getByRole('button', { name: 'Start game' });
      await user.dblClick(start);
      expect(screen.getByText(/Creating…/)).toHaveAttribute('role', 'status');
      expect(screen.queryByRole('button', { name: 'Start game' })).not.toBeInTheDocument();
      // Focus is not dropped when the form goes; closing waits for the answer, by button and by Escape.
      expect(screen.getByRole('heading', { name: 'Start a game' })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Your games' })).toBeDisabled();
      await user.keyboard('{Enter}{Escape}');
      expect(screen.getByRole('heading', { name: 'Start a game' })).toBeInTheDocument();
      expect(createWith).toHaveBeenCalledTimes(1);
      finish(direct());
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
    });

    it('works from the keyboard', async () => {
      const user = userEvent.setup();
      const createWith = vi.spyOn(gameApi, 'createGameWith').mockResolvedValue(direct());
      render(<App />);
      await openStart();
      const harald = await screen.findByRole('radio', { name: 'Harald' });
      harald.focus();
      expect(harald).not.toBeChecked(); // focus alone chooses nobody
      await user.keyboard(' ');
      expect(harald).toBeChecked();
      await user.keyboard('{ArrowDown}');
      expect(screen.getByRole('radio', { name: 'Øystein' })).toBeChecked();
      await user.keyboard('{Enter}');
      expect(createWith).toHaveBeenCalledWith(CREDENTIAL, OYSTEIN.id, UUID, 'chess');
    });

    it('explains refusals plainly and does not reuse the request', async () => {
      const user = userEvent.setup();
      const createWith = vi
        .spyOn(gameApi, 'createGameWith')
        .mockRejectedValueOnce(new ApiError(404, 'opponent_not_found', 'x'))
        .mockRejectedValueOnce(new ApiError(400, 'unsupported_game_type', 'x'));
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      expect(await screen.findByText('You have no earlier game with that player. Invite them by email instead.')).toHaveAttribute('role', 'alert');
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      expect(await screen.findByText('This game type isn’t available here. Reload the page to update.')).toHaveAttribute('role', 'alert');
      expect(createWith.mock.calls[1][2]).not.toBe(createWith.mock.calls[0][2]);
    });

    it('keeps a long list compact until asked for everyone', async () => {
      const user = userEvent.setup();
      const many = Array.from({ length: 9 }, (_, i) => ({ ...HARALD, id: `00000000-0000-4000-8000-0000000001${i}0`, displayName: `Friend ${i + 1}` }));
      vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: many });
      render(<App />);
      await openStart();
      const picker = await screen.findByRole('group', { name: 'Play with' });
      expect(within(picker).getAllByRole('radio')).toHaveLength(7); // six names and Invite someone new
      await user.click(screen.getByRole('button', { name: 'Show all 9' }));
      expect(within(picker).getAllByRole('radio')).toHaveLength(10);
    });
  });

  describe('Yatzy with friends (#86)', () => {
    const friend = (id: string, displayName: string) => ({ id, displayName, sharedGames: 2, lastSharedGameUpdatedAt: '2026-11-09T18:00:00Z' });
    const HARALD = friend('00000000-0000-4000-8000-00000000000a', 'Harald');
    const WILLIAM = friend('00000000-0000-4000-8000-00000000000b', 'William');
    const OYSTEIN = friend('00000000-0000-4000-8000-00000000000c', 'Øystein');
    const KARI = friend('00000000-0000-4000-8000-00000000000d', 'Kari');
    const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
    const made = (mode: 'forced' | 'free', players: number) => ({ game: table(mode, players), invitation: null, duplicate: false }) as const;
    const turnOrder = () => within(screen.getByRole('list', { name: 'Turn order' })).getAllByRole('listitem').map((li) => li.textContent);
    const chooseYatzy = async (user: ReturnType<typeof userEvent.setup>) => {
      await screen.findByRole('group', { name: 'Play with' });
      await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    };

    beforeEach(() => {
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [HARALD, WILLIAM, OYSTEIN, KARI] });
    });

    it('offers Yatzy next to the chess games, explains it, and seats nobody until picked', async () => {
      const user = userEvent.setup();
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      expect(screen.getByText(/Yatzy for two to four players, with people you’ve already played/)).toBeInTheDocument();
      expect(screen.getByText(/Score on your first throw to bank two extra throws/)).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Forced' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Forced' })).toHaveAccessibleDescription('Top to bottom Fill the card one row after another.');
      await user.click(screen.getByRole('radio', { name: 'Free' }));
      expect(screen.getByRole('radio', { name: 'Free' })).toHaveAccessibleDescription('Any empty row Score any empty row you like.');
      const players = screen.getByRole('group', { name: 'Players (pick 1 to 3, in playing order)' });
      for (const box of within(players).getAllByRole('checkbox')) expect(box).not.toBeChecked();
      expect(turnOrder()).toEqual(['You (host)']);
      expect(screen.getByRole('button', { name: 'Start Yatzy' })).toBeDisabled();
      // No email, link or single-opponent choice on this path.
      expect(screen.queryByLabelText('Friend’s email')).not.toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: 'Invite someone new' })).not.toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: 'Harald' })).not.toBeInTheDocument();
    });

    it('shows the turn order, host first and guests as picked, before starting; a table holds four', async () => {
      const user = userEvent.setup();
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      expect(turnOrder()).toEqual(['You (host)', 'William', 'Harald']);
      expect(within(screen.getByRole('checkbox', { name: 'William' }).closest('label')!).getByText('Plays second')).toBeInTheDocument();
      // Unpicking and picking again moves a guest to the end.
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      expect(turnOrder()).toEqual(['You (host)', 'Harald', 'William']);
      await user.click(screen.getByRole('checkbox', { name: 'Øystein' }));
      expect(turnOrder()).toEqual(['You (host)', 'Harald', 'William', 'Øystein']);
      expect(screen.getByText('That’s a full table of four.')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Kari' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Harald' })).toBeEnabled();
    });

    it('starts the table by player IDs in that order and opens it', async () => {
      const user = userEvent.setup();
      const create = vi.spyOn(gameApi, 'createTable').mockResolvedValue(made('free', 3));
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: table('free', 3) });
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('radio', { name: 'Free' }));
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      expect(create).toHaveBeenCalledWith(CREDENTIAL, 'free', [WILLIAM.id, HARALD.id], UUID);
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${TABLE_ID}`));
      // The game route hands a table to the Yatzy page.
      expect(await screen.findByRole('region', { name: 'Yatzy: you with Harald and William' })).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Your turn: throw the dice');
      expect(screen.queryByRole('grid', { name: 'Chess board' })).not.toBeInTheDocument();
    });

    it('works from the keyboard', async () => {
      const user = userEvent.setup();
      const create = vi.spyOn(gameApi, 'createTable').mockResolvedValue(made('forced', 2));
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: table('forced', 2) });
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      screen.getByRole('checkbox', { name: 'Harald' }).focus();
      await user.keyboard(' ');
      expect(screen.getByRole('checkbox', { name: 'Harald' })).toBeChecked();
      await user.keyboard('{Enter}');
      expect(create).toHaveBeenCalledWith(CREDENTIAL, 'forced', [HARALD.id], UUID);
    });

    it('retries an unconfirmed start with the same request; another mode, roster or order is a new one', async () => {
      const user = userEvent.setup();
      const create = vi.spyOn(gameApi, 'createTable').mockRejectedValue(new NetworkError('lost'));
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      expect(await screen.findByText(/Couldn’t confirm whether the table was created/)).toBeInTheDocument();
      expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameYatzyOrderForcedPlayers, in turn orderYou, Harald and William');
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
      const ids = new Set([create.mock.calls[0][3]]);

      // A different mode: discard first, and the form is back with the same people in the same order.
      await discardUnconfirmed(user);
      expect(turnOrder()).toEqual(['You (host)', 'Harald', 'William']);
      await user.click(screen.getByRole('radio', { name: 'Free' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
      // The same two guests in the other order.
      await discardUnconfirmed(user);
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(4));
      expect(create.mock.calls[3][2]).toEqual([WILLIAM.id, HARALD.id]);
      // One guest fewer.
      await discardUnconfirmed(user);
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(5));
      for (const call of create.mock.calls.slice(2)) ids.add(call[3]);
      expect(ids.size).toBe(4);
      // The same intent again keeps its ID.
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(6));
      expect(create.mock.calls[5]).toEqual(create.mock.calls[4]);
    });

    it('keeps an unconfirmed table exactly as asked while the view is closed, and retries the same request from the lists (#157)', async () => {
      const user = userEvent.setup();
      // The table was created, but its reply was lost; the retry must find it, not make another.
      const create = vi
        .spyOn(gameApi, 'createTable')
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockResolvedValueOnce({ ...made('free', 3), duplicate: true });
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: table('free', 3) });
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('radio', { name: 'Free' }));
      await user.click(screen.getByRole('checkbox', { name: 'William' }));
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));
      expect(await screen.findByText(/Couldn’t confirm whether the table was created/)).toBeInTheDocument();

      // Back to the lists: it is not hidden there, and one step away.
      await user.click(screen.getByRole('button', { name: 'Your games' }));
      const strip = screen.getByText('Your request to start Yatzy (Free) with William and Harald couldn’t be confirmed. It may or may not have been sent.');
      expect(strip.closest('[role="alert"]')).not.toBeNull();
      // Start a game opens the same thing: nothing else can be started in its place.
      await user.click(screen.getByRole('button', { name: 'Start a game' }));
      expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameYatzyOrderFreePlayers, in turn orderYou, William and Harald');
      expect(screen.queryByRole('button', { name: 'Start Yatzy' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Your games' }));
      await user.click(screen.getByRole('button', { name: 'Open it' }));
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${TABLE_ID}`));
    });

    it('holds the whole start still while it is on its way, so it cannot be sent twice (review of 1345127)', async () => {
      const user = userEvent.setup();
      let lose!: (e: unknown) => void;
      const create = vi
        .spyOn(gameApi, 'createTable')
        .mockReturnValueOnce(new Promise((_, reject) => (lose = reject)))
        .mockResolvedValueOnce({ ...made('forced', 2), duplicate: true });
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: table('forced', 2) });
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start Yatzy' }));

      // The request is in flight: there is no game to choose and nothing to send, by pointer or keyboard.
      expect(screen.getByText(/Creating…/)).toBeInTheDocument();
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Your games' })).toBeDisabled();
      await user.keyboard('{Enter}{Escape}');
      expect(screen.getByLabelText('What you asked for')).toHaveTextContent('Players, in turn orderYou and Harald');
      expect(create).toHaveBeenCalledTimes(1);

      // Its reply is lost. The view can be left again, and the same table retries the same request.
      lose(new NetworkError('lost'));
      expect(await screen.findByText(/Couldn’t confirm whether the table was created/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Your games' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    });

    it('holds a chess start still while it is on its way too', async () => {
      const user = userEvent.setup();
      let finish!: (v: { game: SharedGame; invitation: null; duplicate: boolean }) => void;
      const createWith = vi.spyOn(gameApi, 'createGameWith').mockReturnValue(new Promise((resolve) => (finish = resolve)));
      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Start game' }));
      expect(screen.queryByRole('radio', { name: 'Yatzy' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Your games' })).toBeDisabled();
      expect(createWith).toHaveBeenCalledTimes(1);
      finish({ game: game({ revision: 0 }), invitation: null, duplicate: false });
      await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
    });

    it('sends one request however often Start Yatzy is pressed, and explains a refusal', async () => {
      const user = userEvent.setup();
      let fail!: (e: unknown) => void;
      const create = vi.spyOn(gameApi, 'createTable').mockReturnValue(new Promise((_, reject) => (fail = reject)));
      render(<App />);
      await openStart();
      await chooseYatzy(user);
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.dblClick(screen.getByRole('button', { name: 'Start Yatzy' }));
      expect(screen.getByText(/Creating…/)).toBeInTheDocument();
      expect(create).toHaveBeenCalledTimes(1);
      fail(new ApiError(404, 'opponent_not_found', 'x'));
      expect(await screen.findByText('You can only seat people you’ve already played a game with.')).toHaveAttribute('role', 'alert');
      // Nothing was started: the form is back as it was, to change or send again.
      expect(screen.getByRole('checkbox', { name: 'Harald' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Start Yatzy' })).toBeEnabled();
    });

    it('says how to get someone to seat when nobody has been played yet, and a load failure is not that', async () => {
      const user = userEvent.setup();
      vi.mocked(gameApi.listOpponents).mockResolvedValueOnce({ opponents: [] }).mockRejectedValue(new NetworkError('offline'));
      vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
      const first = render(<App />);
      await openStart();
      await waitFor(() => expect(screen.queryByText(/Looking for people/)).not.toBeInTheDocument());
      await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
      expect(screen.getByText(/Nobody to seat yet\. Yatzy is for your friends:/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start Yatzy' })).toBeDisabled();
      // The way to get someone is one step from here.
      await user.click(screen.getByRole('button', { name: 'invite a friend' }));
      expect(screen.getByRole('heading', { name: 'Invite a friend' })).toHaveFocus();
      first.unmount();

      render(<App />);
      await openStart();
      await user.click(await screen.findByRole('radio', { name: 'Yatzy' }));
      expect(await screen.findByText(/Couldn’t load the people you can play with\./)).toBeInTheDocument();
      expect(screen.queryByText(/Nobody to seat yet/)).not.toBeInTheDocument();
      expect(screen.queryByText(/invite someone by email/)).not.toBeInTheDocument();
    });

    it('lists tables in progress with whose turn it is, next to chess games', async () => {
      const waiting = table('forced', 3, [{ throw: [1, 2, 3, 4, 6] }, { score: 'ones' }], { id: '99999999-0000-4000-8000-000000000001' });
      vi.mocked(gameApi.listGames).mockResolvedValue({ games: [table('free', 4), waiting, game()] });
      render(<App />);
      const links = within(await screen.findByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
      expect(links.map((l) => l.textContent)).toEqual([
        'with Harald, William and ØysteinYour turnYatzy · Free · 4 players',
        'vs HaraldYour moveChess · You play White · 0 moves',
      ]);
      expect(links[0]).toHaveAttribute('href', `#/game/${TABLE_ID}`);
      await openTab('Waiting');
      const theirs = within(screen.getByRole('list', { name: 'Games waiting for someone else' })).getAllByRole('link');
      expect(theirs.map((l) => l.textContent)).toEqual(['with Harald and WilliamHarald’s turnYatzy · Forced · 3 players']);
    });

    it('keeps finished tables in their own list, apart from the chess tallies', async () => {
      const finished = table('free', 3, completeGame('free', 3, (seat, row) => (row === 'yatzy' && seat !== 1 ? [{ throw: [1, 2, 3, 4, 6] }, { score: 'yatzy' }] : undefined)));
      vi.spyOn(gameApi, 'history').mockResolvedValue({
        history: [{ gameType: 'chess', opponent: { id: 'p-harald', displayName: 'Harald' }, wins: 1, draws: 0, losses: 0, games: [] }],
        tables: [{ id: TABLE_ID, gameType: 'yatzy', finishedAt: '2026-11-12T11:00:00Z', yourSeat: 'p1', players: finished.players, result: { yatzy: finished.yatzy } }],
      });
      render(<App />);
      await openTab('Finished');
      const results = within(await screen.findByRole('list', { name: 'Finished Yatzy tables' })).getAllByRole('link');
      expect(results).toHaveLength(1);
      expect(results[0]).toHaveTextContent('12 Nov 2026With Harald and William2ndHarald wins · You scored 280 · Free');
      expect(results[0]).toHaveAttribute('href', `#/game/${TABLE_ID}`);
      // Chess keeps its per-opponent tally, untouched by the table.
      expect(within(await openFriend('With Harald')).getByText('You 1 · Draws 0 · Harald 0')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Chess, by friend' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Yatzy tables (1)' })).toBeInTheDocument();
      // A table counts once, and is not folded into a chess tally.
      expect(screen.getByRole('tab', { name: /^Finished/ })).toHaveAccessibleName(/, 1 game$/);
    });

    it('lists a table you resigned from as such, in progress and finished, with no place made up for you (#136)', async () => {
      const playing = table('free', 3, [{ resign: 0 }], { id: '99999999-0000-4000-8000-000000000002' });
      vi.mocked(gameApi.listGames).mockResolvedValue({ games: [playing] });
      const result = (seen: Parameters<typeof table>[2], id: string, yourSeat: 'p1' | 'p2') => {
        const t = table('free', 2, seen, { yourSeat });
        return { id, gameType: 'yatzy', finishedAt: '2026-11-12T11:00:00Z', yourSeat, players: t.players, result: { yatzy: t.yatzy } };
      };
      vi.spyOn(gameApi, 'history').mockResolvedValue({
        history: [],
        tables: [
          // You resigned with the lead; Harald was left and wins.
          result([{ throw: [1, 1, 1, 1, 1] }, { score: 'ones' }, { resign: 0 }], '99999999-0000-4000-8000-000000000003', 'p1'),
          // Seen from Harald's seat at another table, where Arne resigned: Harald (you) won.
          result([{ resign: 0 }], '99999999-0000-4000-8000-000000000004', 'p2'),
        ],
      });
      render(<App />);
      // Still going for the others: under Waiting, marked as one to watch, and never under Needs you.
      await openTab('Waiting');
      const inProgress = within(await screen.findByRole('list', { name: 'Games waiting for someone else' })).getAllByRole('link');
      expect(inProgress.map((l) => l.textContent)).toEqual(['with Harald and WilliamYou resigned. Harald’s turnYatzy · Free · 3 players · Watch the table']);
      expect(screen.getByRole('tab', { name: /^Needs you/ })).toHaveAccessibleName(/, 0 games and challenges$/);
      await openTab('Finished');
      const results = within(await screen.findByRole('list', { name: 'Finished Yatzy tables' })).getAllByRole('link');
      expect(results[0]).toHaveTextContent('With Harald');
      expect(results[0]).toHaveTextContent('Resigned');
      expect(results[0]).toHaveTextContent('Harald wins by resignation · Free');
      expect(results[0]).not.toHaveTextContent(/1st|2nd|You scored/);
      expect(results[1]).toHaveTextContent('Won');
      expect(results[1]).toHaveTextContent('You win by resignation · Free');
      expect(results[1]).not.toHaveTextContent('You scored');
    });

    it('shows no Yatzy tables list from a backend that sends none', async () => {
      vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
      render(<App />);
      await openTab('Finished');
      expect(await screen.findByText('Finished games will be kept here.')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /Yatzy tables/ })).not.toBeInTheDocument();
    });

    it('opens a finished table from the lobby with its scorecard and result', async () => {
      const finished = table('free', 2, completeGame('free', 2));
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: finished });
      window.location.hash = `#/game/${TABLE_ID}`;
      render(<App />);
      expect(await screen.findByRole('status')).toHaveTextContent('Finished. You and Harald share the win');
      expect(screen.getByRole('table', { name: 'Final scorecard' })).toBeInTheDocument();
    });

    it('explains a table in a version this client cannot read', async () => {
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: table('free', 2, [], { schemaVersion: 3 }) });
      window.location.hash = `#/game/${TABLE_ID}`;
      render(<App />);
      expect(await screen.findByRole('heading', { name: 'Can’t show this game' })).toBeInTheDocument();
    });
  });

  describe('deleting a finished game (#93)', () => {
    const DONE = { status: 'finished', result: 'black', termination: 'resignation', updatedAt: '2026-11-12T11:00:00Z' } as const;
    const chessDone = (overrides: Partial<SharedGame> = {}) => game({ ...DONE, canDelete: true, ...overrides });
    const WHICH = 'Chess game with Harald, finished 12 November 2026';

    async function openGame(shown: SharedGame | ReturnType<typeof table>) {
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: shown } as Awaited<ReturnType<typeof gameApi.getGame>>);
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      window.location.hash = `#/game/${shown.id}`;
      render(<App />);
      return screen.findByRole('button', { name: 'Delete game…' });
    }
    const dialog = () => screen.getByRole('group', { name: 'Confirm deleting this game' });

    it('is offered only on a finished game the backend says can be deleted', async () => {
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      // A backend from before #93 sends no `canDelete`: no button, nothing else changes.
      vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game({ ...DONE }) });
      window.location.hash = `#/game/${GAME_ID}`;
      const first = render(<App />);
      expect(await screen.findByText('Finished 12 November 2026')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete game…' })).not.toBeInTheDocument();
      first.unmount();

      vi.mocked(gameApi.getGame).mockResolvedValue({ game: game({ canDelete: false }) });
      const second = render(<App />);
      await screen.findByRole('grid', { name: 'Chess board' });
      expect(screen.queryByRole('button', { name: 'Delete game…' })).not.toBeInTheDocument();
      second.unmount();

      vi.mocked(gameApi.getGame).mockResolvedValue({ game: table('free', 2, completeGame('free', 2)) });
      window.location.hash = `#/game/${TABLE_ID}`;
      render(<App />);
      expect(await screen.findByRole('table', { name: 'Final scorecard' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete game…' })).not.toBeInTheDocument();
    });

    it('asks first, naming the game and that everyone loses it; Keep it deletes nothing', async () => {
      const user = userEvent.setup();
      const preview = vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      const remove = vi.spyOn(gameApi, 'deleteGame');
      await user.click(await openGame(chessDone()));

      expect(within(dialog()).getByText('Delete this game?')).toHaveFocus();
      expect(within(dialog()).getByText(WHICH)).toBeInTheDocument();
      expect(within(dialog()).getByText(/disappears for everyone who played it.*can’t be undone/)).toBeInTheDocument();
      expect(preview).toHaveBeenCalledWith(CREDENTIAL, GAME_ID);
      expect(await within(dialog()).findByRole('button', { name: 'Delete game' })).toBeEnabled();
      expect(within(dialog()).queryByText(/last game you share/)).not.toBeInTheDocument();

      await user.click(within(dialog()).getByRole('button', { name: 'Keep it' }));
      expect(screen.queryByRole('group', { name: 'Confirm deleting this game' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete game…' })).toBeInTheDocument();
      expect(remove).not.toHaveBeenCalled();
    });

    it('deletes once on confirmation, however often it is pressed, and says so in the lobby', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      let done!: (value: Awaited<ReturnType<typeof gameApi.deleteGame>>) => void;
      const remove = vi.spyOn(gameApi, 'deleteGame').mockReturnValue(new Promise((resolve) => (done = resolve)));
      await user.click(await openGame(chessDone()));
      await user.dblClick(await within(dialog()).findByRole('button', { name: 'Delete game' }));
      expect(within(dialog()).getByRole('button', { name: 'Deleting…' })).toBeDisabled();
      expect(within(dialog()).getByRole('button', { name: 'Keep it' })).toBeDisabled();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(CREDENTIAL, GAME_ID, []);

      done({ deleted: true, gameId: GAME_ID, removesFromPlayWith: [] });
      expect(await screen.findByRole('heading', { name: 'Your games' })).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(`Deleted: ${WHICH}.`);
      expect(window.location.hash).toBe('#/');
    });

    it('names everyone who would leave Play with, before confirming', async () => {
      const user = userEvent.setup();
      const finished = table('free', 3, completeGame('free', 3), { canDelete: true });
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({
        deletion: { gameId: TABLE_ID, removesFromPlayWith: [finished.players.p2!, finished.players.p3!] },
      });
      await user.click(await openGame(finished));
      expect(within(dialog()).getByText('Yatzy table with Harald and William, finished 12 November 2026')).toBeInTheDocument();
      expect(
        await within(dialog()).findByText(
          'This is the last game you share with Harald and William. You won’t find them in Play with until you share another game.',
        ),
      ).toBeInTheDocument();
    });

    it('deletes nothing when who it affects changed meanwhile: shows the new warning and asks again (review of 4994add)', async () => {
      const user = userEvent.setup();
      const HARALD = { id: 'p-harald', displayName: 'Harald' };
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      const remove = vi
        .spyOn(gameApi, 'deleteGame')
        .mockRejectedValueOnce(new ApiError(409, 'deletion_changed', 'x', undefined, { gameId: GAME_ID, removesFromPlayWith: [HARALD] }))
        .mockResolvedValueOnce({ deleted: true, gameId: GAME_ID, removesFromPlayWith: [HARALD] });
      await user.click(await openGame(chessDone()));
      await user.click(await within(dialog()).findByRole('button', { name: 'Delete game' }));

      expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Nothing was deleted: who this affects changed while you were deciding.');
      expect(within(dialog()).getByText(/This is the last game you share with Harald\./)).toBeInTheDocument();
      expect(screen.getByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenLastCalledWith(CREDENTIAL, GAME_ID, []);

      await user.click(within(dialog()).getByRole('button', { name: 'Delete game' }));
      expect(await screen.findByRole('status')).toHaveTextContent(`Deleted: ${WHICH}.`);
      expect(remove).toHaveBeenLastCalledWith(CREDENTIAL, GAME_ID, ['p-harald']);
    });

    it('leaves the player where they went when the answer arrives after they left the game (review of 4994add)', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      let done!: (value: Awaited<ReturnType<typeof gameApi.deleteGame>>) => void;
      vi.spyOn(gameApi, 'deleteGame').mockReturnValue(new Promise((resolve) => (done = resolve)));
      await user.click(await openGame(chessDone()));
      await user.click(await within(dialog()).findByRole('button', { name: 'Delete game' }));
      await user.click(screen.getByRole('link', { name: 'Play on one device' }));
      await waitFor(() => expect(window.location.hash).toBe('#/local'));

      done({ deleted: true, gameId: GAME_ID, removesFromPlayWith: [] });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(window.location.hash).toBe('#/local');
      expect(screen.queryByRole('heading', { name: 'Your games' })).not.toBeInTheDocument();

      // Back in the lobby later, no stale message is waiting.
      window.location.hash = '#/';
      expect(await screen.findByRole('heading', { name: 'Your games' })).toBeInTheDocument();
      expect(screen.queryByText(/^Deleted:/)).not.toBeInTheDocument();
    });

    it('does not let the game be deleted before the check has answered, and can check again', async () => {
      const user = userEvent.setup();
      const preview = vi
        .spyOn(gameApi, 'deletionPreview')
        .mockRejectedValueOnce(new NetworkError('offline'))
        .mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [{ id: 'p-harald', displayName: 'Harald' }] } });
      await user.click(await openGame(chessDone()));
      expect(await within(dialog()).findByText(/Couldn’t check who this affects/)).toBeInTheDocument();
      expect(within(dialog()).getByRole('button', { name: 'Delete game' })).toBeDisabled();
      await user.click(within(dialog()).getByRole('button', { name: 'Check again' }));
      expect(await within(dialog()).findByText(/last game you share with Harald\./)).toBeInTheDocument();
      expect(within(dialog()).getByRole('button', { name: 'Delete game' })).toBeEnabled();
      expect(preview).toHaveBeenCalledTimes(2);
    });

    it('treats “not found” after a lost answer as deleted, and keeps the game shown until then', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      const remove = vi
        .spyOn(gameApi, 'deleteGame')
        .mockRejectedValueOnce(new NetworkError('offline'))
        .mockRejectedValueOnce(new ApiError(404, 'game_not_found', 'x'));
      await user.click(await openGame(chessDone()));
      await user.click(await within(dialog()).findByRole('button', { name: 'Delete game' }));
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Couldn’t confirm whether the game was deleted');
      expect(screen.getByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
      await user.click(within(dialog()).getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('status')).toHaveTextContent(`Deleted: ${WHICH}.`);
      expect(remove).toHaveBeenCalledTimes(2);
    });

    it('says so when someone else deleted it first, or it may not be deleted', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      const remove = vi
        .spyOn(gameApi, 'deleteGame')
        .mockRejectedValueOnce(new ApiError(409, 'not_finished', 'Only a finished game can be deleted.'))
        .mockRejectedValueOnce(new ApiError(404, 'game_not_found', 'x'));
      await user.click(await openGame(chessDone()));
      await user.click(await within(dialog()).findByRole('button', { name: 'Delete game' }));
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Only a finished game can be deleted.');
      await user.click(within(dialog()).getByRole('button', { name: 'Delete game' }));
      expect(await screen.findByRole('status')).toHaveTextContent('That game was already deleted.');
      expect(remove).toHaveBeenCalledTimes(2);
    });

    it('says this browser is no longer recognised when the server says so', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'deletionPreview').mockResolvedValue({ deletion: { gameId: GAME_ID, removesFromPlayWith: [] } });
      vi.spyOn(gameApi, 'deleteGame').mockRejectedValue(new ApiError(401, 'unauthorized', 'x'));
      await user.click(await openGame(chessDone()));
      await user.click(await within(dialog()).findByRole('button', { name: 'Delete game' }));
      expect(await screen.findByRole('heading', { name: 'We don’t recognise this browser any more' })).toBeInTheDocument();
    });

    it('explains a start whose game was deleted before the retry arrived, and starts anew next time', async () => {
      const user = userEvent.setup();
      vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
      const create = vi
        .spyOn(gameApi, 'createGame')
        .mockRejectedValueOnce(new NetworkError('offline'))
        .mockRejectedValueOnce(new ApiError(410, 'game_deleted', 'x'))
        .mockRejectedValueOnce(new NetworkError('offline'));
      render(<App />);
      await openStart();
      await user.type(await screen.findByLabelText('Friend’s email'), 'harald@example.test');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      await screen.findByText(/Couldn’t confirm whether the game was created/);
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('That game was started and has since been deleted. Start again if you want a new one.')).toHaveAttribute('role', 'alert');
      await user.click(screen.getByRole('button', { name: 'Create game' }));
      await screen.findByText(/Couldn’t confirm whether the game was created/);
      const ids = create.mock.calls.map((call) => call[2]);
      expect(ids[1]).toBe(ids[0]);
      expect(ids[2]).not.toBe(ids[0]);
    });
  });

  it('joins from a pasted invitation link, one step from the lists', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
    const redeem = vi.spyOn(gameApi, 'redeemInvitation').mockResolvedValue({ game: game({ yourSeat: 'black' }) });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game({ yourSeat: 'black' }) });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Got an invitation link?' }));
    expect(screen.getByLabelText('Paste an invitation link')).toHaveFocus();
    await user.keyboard(`https://friends.example/#/join/${TOKEN}{Enter}`);

    expect(await screen.findByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
    expect(redeem).toHaveBeenCalledWith(CREDENTIAL, TOKEN);
    expect(window.location.hash).toBe(`#/game/${GAME_ID}`);
  });
});

describe('joining', () => {
  beforeEach(signIn);

  it('redeems the invitation once and replaces the link in history', async () => {
    window.location.hash = `#/join/${TOKEN}`;
    const redeem = vi.spyOn(gameApi, 'redeemInvitation').mockResolvedValue({ game: game({ yourSeat: 'black' }) });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game({ yourSeat: 'black' }) });
    render(<App />);
    expect(await screen.findByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe(`#/game/${GAME_ID}`);
  });

  it('explains an invitation that was already used', async () => {
    window.location.hash = `#/join/${TOKEN}`;
    vi.spyOn(gameApi, 'redeemInvitation').mockRejectedValue(new ApiError(409, 'invitation_used', 'used'));
    render(<App />);
    expect(await screen.findByText('This invitation has already been used by someone else.')).toBeInTheDocument();
  });
});

describe('identity', () => {
  it('asks for the email again when the server no longer knows this browser', async () => {
    const user = userEvent.setup();
    signIn();
    vi.spyOn(gameApi, 'history').mockRejectedValue(new ApiError(401, 'unauthenticated', 'no'));
    vi.spyOn(gameApi, 'listGames').mockRejectedValue(new ApiError(401, 'unauthenticated', 'no'));
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'We don’t recognise this browser any more' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enter my email' }));
    expect(screen.getByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(localStorage.getItem('friendlygames.identity')).toBeNull();
  });

  it('offers “Play on one device” in the top bar and the lobby, leading to the same page as before (#82)', async () => {
    signIn();
    vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
    render(<App />);
    await screen.findByRole('heading', { name: 'Your games' });
    const top = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Play on one device' });
    expect(top).toHaveAttribute('href', '#/local');
    const note = screen.getByText(/Sitting together\?/);
    expect(note).toHaveTextContent('Sitting together? Play on one device: you take turns on this device, and the game is saved only in this browser.');
    expect(within(note).getByRole('link', { name: 'Play on one device' })).toHaveAttribute('href', '#/local');
    expect(screen.queryByText(/local game/i)).not.toBeInTheDocument();

    await userEvent.setup().click(top);
    expect(await screen.findByRole('heading', { level: 2, name: 'Playing on one device' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Chess: White vs Black' })).toBeInTheDocument();
  });

  it('keeps local play available without an identity', () => {
    window.location.hash = '#/local';
    render(<App />);
    expect(screen.getByRole('region', { name: 'Chess: White vs Black' })).toBeInTheDocument();
    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });
});
