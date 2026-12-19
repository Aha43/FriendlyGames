import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, gameApi, NetworkError, type Challenge, type SharedGame } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import SharedGamePage from './SharedGamePage';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const GAME_ID = '11111111-2222-3333-4444-555555555555';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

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
    players: { white: { id: 'p-arne', displayName: 'Arne' }, black: { id: 'p-harald', displayName: 'Harald' } },
    yourSeat: 'white',
    turn: moves.length % 2 === 0 ? 'white' : 'black',
    moveCount: moves.length,
    chess: { initialFen: START, moves, turn: moves.length % 2 === 0 ? 'white' : 'black' },
    rematchGameId: null,
    ...overrides,
  };
}

const square = (name: string) =>
  within(screen.getByRole('grid', { name: 'Chess board' })).getByRole('gridcell', { name: new RegExp(`^${name},`) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function renderPage(initial: SharedGame) {
  vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: initial });
  const onIdentityRejected = vi.fn();
  render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={onIdentityRejected} />);
  await screen.findByRole('grid', { name: 'Chess board' });
  return { onIdentityRejected };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('shared game', () => {
  it('sends a move with a request ID and the revision it was based on, showing it as unsaved until confirmed', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    expect(screen.getByRole('status')).toHaveTextContent('Your move');

    const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);
    await user.click(square('e2'));
    await user.click(square('e4'));

    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.stringMatching(/^[0-9a-f-]{36}$/), 1, {
      type: 'move',
      from: 'e2',
      to: 'e4',
    });
    expect(screen.getByRole('status')).toHaveTextContent('Saving your move…');
    expect(square('e4')).toHaveAccessibleName('e4, white pawn, not saved yet');

    await act(async () => reply.resolve({ game: game({}, ['e2e4']), duplicate: false }));
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
  });

  it('keeps the last confirmed position after a network failure and retries the same request', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    const submit = vi
      .spyOn(gameApi, 'submitAction')
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockResolvedValueOnce({ game: game({}, ['e2e4']), duplicate: false });

    await user.click(square('e2'));
    await user.click(square('e4'));

    expect(await screen.findByText(/Couldn’t confirm whether your move was saved/)).toBeInTheDocument();
    expect(square('e2')).toHaveAccessibleName('e2, white pawn');
    expect(square('e4')).toHaveAccessibleName('e4, empty');
    expect(screen.getByRole('status')).not.toHaveTextContent('Saving');

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]); // same request ID and revision
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
  });

  it('drops an unsaved move on Cancel and reloads the game', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    vi.spyOn(gameApi, 'submitAction').mockRejectedValueOnce(new NetworkError('offline'));
    await user.click(square('e2'));
    await user.click(square('e4'));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(gameApi.getGame).toHaveBeenCalledTimes(2);
  });

  it('settles an unconfirmed move as saved when polling shows it on the server', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const user = userEvent.setup();
    await renderPage(game());
    vi.spyOn(gameApi, 'submitAction').mockRejectedValue(new NetworkError('lost'));
    await user.click(square('e2'));
    await user.click(square('e4'));
    expect(await screen.findByText(/Couldn’t confirm whether your move was saved/)).toBeInTheDocument();

    vi.mocked(gameApi.getGame).mockResolvedValue({ game: game({}, ['e2e4']) }); // it did arrive
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(screen.queryByText(/The game changed/)).not.toBeInTheDocument();
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
  });

  it('settles an unconfirmed move as not saved when the server shows something else first', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const user = userEvent.setup();
    await renderPage(game());
    vi.spyOn(gameApi, 'submitAction').mockRejectedValue(new NetworkError('lost'));
    await user.click(square('e2'));
    await user.click(square('e4'));
    await screen.findByText(/Couldn’t confirm/);

    vi.mocked(gameApi.getGame).mockResolvedValue({ game: game({}, ['d2d4']) }); // another tab moved first
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(screen.getByText('The game changed before your move was saved. Here’s the latest position.')).toBeInTheDocument();
    expect(square('e4')).toHaveAccessibleName('e4, empty');
  });

  it('shows the newer game when the move was based on a stale revision', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    const newer = game({}, ['d2d4']); // e.g. played from another tab
    vi.spyOn(gameApi, 'submitAction').mockRejectedValue(
      new ApiError(409, 'stale_revision', 'The game has changed.', newer),
    );
    await user.click(square('e2'));
    await user.click(square('e4'));

    expect(await screen.findByText('The game changed before your move was saved. Here’s the latest position.')).toBeInTheDocument();
    expect(square('d4')).toHaveAccessibleName('d4, white pawn');
    expect(square('e4')).toHaveAccessibleName('e4, empty');
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
  });

  it('polls for the opponent’s move while visible', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    await renderPage(game({}, ['e2e4']));
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');

    vi.mocked(gameApi.getGame).mockResolvedValue({ game: game({}, ['e2e4', 'e7e5']) });
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(await screen.findByText('Your move')).toBeInTheDocument();
    expect(square('e5')).toHaveAccessibleName('e5, black pawn');
  });

  it('says when the server cannot be reached and keeps the last saved position', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    await renderPage(game({}, ['e2e4']));
    vi.mocked(gameApi.getGame).mockRejectedValue(new NetworkError('offline'));
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(await screen.findByText('Can’t reach the game server. Showing the last saved position.')).toBeInTheDocument();
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
  });

  it('explains why a piece cannot be moved when it is not your turn', async () => {
    const user = userEvent.setup();
    await renderPage(game({}, ['e2e4']));
    await user.click(square('d2'));
    expect(screen.getByText('It’s Harald’s move.')).toBeInTheDocument();
    await user.click(square('e7'));
    expect(screen.getByText('You play White.')).toBeInTheDocument();
  });

  it('shows the board from Black’s side to the Black player', async () => {
    await renderPage(game({ yourSeat: 'black' }, ['e2e4']));
    const cells = within(screen.getByRole('grid', { name: 'Chess board' })).getAllByRole('gridcell');
    expect(cells[0]).toHaveAccessibleName('h1, white rook');
    expect(cells[63]).toHaveAccessibleName('a8, black rook');
    expect(screen.getByRole('status')).toHaveTextContent('Your move');
  });

  it('asks before resigning and sends the resignation', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    const submit = vi.spyOn(gameApi, 'submitAction').mockResolvedValue({
      game: game({ status: 'finished', result: 'black', termination: 'resignation', revision: 2 }),
      duplicate: false,
    });

    await user.click(screen.getByRole('button', { name: 'Resign…' }));
    expect(screen.getByText('Resign this game? Harald wins.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep playing' }));
    expect(submit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Resign…' }));
    await user.click(screen.getByRole('button', { name: 'Resign' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.any(String), 1, { type: 'resign' });
    expect(await screen.findByText('You resigned. Harald wins')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resign…' })).not.toBeInTheDocument();
  });

  it('shows the invitation link to the creator while waiting', async () => {
    localStorage.setItem('friendlygames.identity', JSON.stringify(identity));
    localStorage.setItem('friendlygames.invitations', JSON.stringify({ [GAME_ID]: 'T'.repeat(43) }));
    await renderPage(game({ status: 'waiting', revision: 0, players: { white: { id: 'p-arne', displayName: 'Arne' }, black: null } }));
    expect(screen.getByRole('status')).toHaveTextContent('Your move. Your friend can join at any time');
    expect(screen.getByLabelText('Invitation link')).toHaveValue(`http://localhost:3000/#/join/${'T'.repeat(43)}`);
  });

  describe('opening while waiting for the friend (#33)', () => {
    const waitingSeats = { white: { id: 'p-arne', displayName: 'Arne' }, black: null };
    const waiting = (moves: string[] = []) =>
      game({ status: 'waiting', revision: moves.length, players: waitingSeats }, moves);
    const plate = (name: string) => screen.getByText(name).parentElement!;

    it('lets the creator make the opening, then says it is saved and keeps the invitation', async () => {
      const user = userEvent.setup();
      localStorage.setItem('friendlygames.identity', JSON.stringify(identity));
    localStorage.setItem('friendlygames.invitations', JSON.stringify({ [GAME_ID]: 'T'.repeat(43) }));
      await renderPage(waiting());
      expect(plate('Arne (you)')).toHaveTextContent('To move');
      expect(plate('Waiting for friend')).not.toHaveTextContent('To move');
      expect(screen.queryByRole('button', { name: 'Resign…' })).not.toBeInTheDocument();

      const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
      const submit = vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);
      await user.click(square('e2'));
      await user.click(square('e4'));
      expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.any(String), 0, { type: 'move', from: 'e2', to: 'e4' });
      // Unconfirmed: never called saved.
      expect(screen.getByRole('status')).toHaveTextContent('Saving your move…');
      expect(square('e4')).toHaveAccessibleName('e4, white pawn, not saved yet');

      await act(async () => reply.resolve({ game: waiting(['e2e4']), duplicate: false }));
      expect(screen.getByRole('status')).toHaveTextContent('Your move is saved. Waiting for your friend to join');
      expect(square('e4')).toHaveAccessibleName('e4, white pawn');
      expect(plate('Arne (you)')).not.toHaveTextContent('To move');
      expect(plate('Waiting for friend')).not.toHaveTextContent('To move');
      expect(screen.getByLabelText('Invitation link')).toBeInTheDocument();

      // No second move: the board explains why.
      await user.click(square('d2'));
      expect(screen.getByText('Your move is saved. Waiting for your friend to join.')).toBeInTheDocument();
      expect(submit).toHaveBeenCalledTimes(1);
    });

    it('explains an old game server’s refusal and shows the confirmed board again', async () => {
      const user = userEvent.setup();
      await renderPage(waiting());
      vi.spyOn(gameApi, 'submitAction').mockRejectedValue(new ApiError(409, 'not_started', 'Waiting for your friend to join.'));
      await user.click(square('e2'));
      await user.click(square('e4'));
      expect(await screen.findByText(/Your move wasn’t saved: the game server can’t take an opening move/)).toBeInTheDocument();
      expect(square('e2')).toHaveAccessibleName('e2, white pawn');
      expect(square('e4')).toHaveAccessibleName('e4, empty');
      expect(screen.getByRole('status')).toHaveTextContent('Your move. Your friend can join at any time');
    });
  });

  it('lets the creator make a new link when this device has none', async () => {
    const user = userEvent.setup();
    const waiting = game({ status: 'waiting', revision: 0, players: { white: { id: 'p-arne', displayName: 'Arne' }, black: null } });
    await renderPage(waiting);
    const renew = vi.spyOn(gameApi, 'renewInvitation').mockResolvedValue({ game: waiting, invitation: { token: 'N'.repeat(43) } });

    expect(screen.getByText(/This device doesn’t have the invitation link/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Make a new invitation link' }));
    expect(renew).toHaveBeenCalledWith(identity.credential, GAME_ID);
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(`http://localhost:3000/#/join/${'N'.repeat(43)}`);
  });

  describe('a finished game', () => {
    const FOOLS_MATE = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
    const finished = (overrides: Partial<SharedGame> = {}) =>
      game({ status: 'finished', result: 'black', termination: 'checkmate', updatedAt: '2026-10-08T18:30:00Z', ...overrides }, FOOLS_MATE);

    it('opens read-only with the result and date', async () => {
      const user = userEvent.setup();
      await renderPage(finished());
      expect(screen.getByRole('status')).toHaveTextContent('Checkmate. Harald wins');
      expect(screen.getByText('Finished 8 October 2026')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Resign…' })).not.toBeInTheDocument();
      await user.click(square('a2'));
      expect(square('a2')).toHaveAccessibleName('a2, white pawn');
      expect(screen.getByRole('grid', { name: 'Chess board' })).toHaveClass('board-disabled');
    });

    it('steps through every position with the review buttons and the move list', async () => {
      const user = userEvent.setup();
      await renderPage(finished());
      expect(screen.getByText('Final position, after move 2')).toBeInTheDocument();
      expect(square('h4')).toHaveAccessibleName('h4, black queen');

      await user.click(screen.getByRole('button', { name: 'Previous move' }));
      expect(square('h4')).toHaveAccessibleName('h4, empty');
      // The plates keep showing the result, not whose move it was in the reviewed position.
      expect(screen.getByText('Winner')).toBeInTheDocument();
      expect(screen.queryByText('To move')).not.toBeInTheDocument();
      expect(square('d8')).toHaveAccessibleName('d8, black queen');
      expect(screen.getByText('After move 2 (White)')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Start position' }));
      expect(screen.getByText('Start position', { selector: '.review-where' })).toBeInTheDocument();
      expect(square('f2')).toHaveAccessibleName('f2, white pawn');
      expect(screen.getByRole('button', { name: 'Previous move' })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: 'Move 1, Black: e5' }));
      expect(square('e5')).toHaveAccessibleName('e5, black pawn');
      expect(square('g4')).toHaveAccessibleName('g4, empty');
      expect(screen.getByRole('button', { name: 'Move 1, Black: e5' })).toHaveAttribute('aria-current', 'step');

      await user.click(screen.getByRole('button', { name: 'Final position' }));
      expect(square('h4')).toHaveAccessibleName('h4, black queen');
      expect(screen.getByRole('button', { name: 'Next move' })).toBeDisabled();
    });

    it('starts a rematch with the same friend and opens it', async () => {
      const user = userEvent.setup();
      await renderPage(finished());
      const rematch = vi.spyOn(gameApi, 'rematch').mockResolvedValue({
        game: game({ id: '99999999-2222-3333-4444-555555555555', yourSeat: 'black', revision: 0 }),
        duplicate: false,
      });
      await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
      expect(rematch).toHaveBeenCalledWith(identity.credential, GAME_ID);
      expect(window.location.hash).toBe('#/game/99999999-2222-3333-4444-555555555555');
    });

    it('links to the rematch once one exists', async () => {
      await renderPage(finished({ rematchGameId: '99999999-2222-3333-4444-555555555555' }));
      expect(screen.getByRole('link', { name: 'Go to the rematch' })).toHaveAttribute(
        'href',
        '#/game/99999999-2222-3333-4444-555555555555',
      );
      expect(screen.queryByRole('button', { name: /Play again/ })).not.toBeInTheDocument();
    });
  });

  it('reports a rejected identity', async () => {
    vi.spyOn(gameApi, 'getGame').mockRejectedValue(new ApiError(401, 'unauthenticated', 'no'));
    const onIdentityRejected = vi.fn();
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={onIdentityRejected} />);
    await vi.waitFor(() => expect(onIdentityRejected).toHaveBeenCalled());
  });

  describe('captured pieces (#44)', () => {
    /** The captures line in the plate of the player with this visible name. */
    const captures = (name: string) => screen.getByText(name).closest('.player-plate')!.querySelector('.player-captures')!;
    const EXCHANGE = ['e2e4', 'd7d5', 'e4d5', 'd8d5'];

    it('shows what each side captured in its own plate, with accessible counts', async () => {
      await renderPage(game({}, EXCHANGE));
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: 1 black pawn');
      expect(captures('Harald')).toHaveTextContent('Captured by Black: 1 white pawn');
      expect(captures('Arne (you)').querySelectorAll('img')).toHaveLength(1);
      expect(captures('Arne (you)').querySelector('img')).toHaveAttribute('alt', '');
    });

    it('keeps each row with its capturing player when the board faces Black', async () => {
      await renderPage(
        game(
          {
            yourSeat: 'black',
            players: { white: { id: 'p-harald', displayName: 'Harald' }, black: { id: 'p-arne', displayName: 'Arne' } },
          },
          [...EXCHANGE, 'g1f3', 'd5a2'],
        ),
      );
      expect(captures('Arne (you)')).toHaveTextContent('Captured by Black: 2 white pawns');
      expect(captures('Harald')).toHaveTextContent('Captured by White: 1 black pawn');
    });

    it('starts with None yet', async () => {
      await renderPage(game());
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: None yet');
      expect(captures('Harald')).toHaveTextContent('Captured by Black: None yet');
    });

    it('adds a capture only when the server confirms it, and exactly once', async () => {
      const user = userEvent.setup();
      await renderPage(game({}, ['e2e4', 'd7d5']));
      const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
      vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);
      await user.click(square('e4'));
      await user.click(square('d5'));
      // The board shows the capture as unsaved; the row waits for the server.
      expect(square('d5')).toHaveAccessibleName('d5, white pawn, not saved yet');
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: None yet');

      await act(async () => reply.resolve({ game: game({}, ['e2e4', 'd7d5', 'e4d5']), duplicate: false }));
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: 1 black pawn');
    });

    it('leaves the rows unchanged when a capture is refused', async () => {
      const user = userEvent.setup();
      const before = game({}, ['e2e4', 'd7d5']);
      await renderPage(before);
      vi.spyOn(gameApi, 'submitAction').mockRejectedValue(
        new ApiError(409, 'stale_revision', 'changed', game({}, ['e2e4', 'd7d5', 'b1c3', 'b8c6'])),
      );
      await user.click(square('e4'));
      await user.click(square('d5'));
      expect(await screen.findByText(/The game changed before your move was saved/)).toBeInTheDocument();
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: None yet');
    });

    it('counts a capture once after a lost reply is retried', async () => {
      const user = userEvent.setup();
      await renderPage(game({}, ['e2e4', 'd7d5']));
      const submit = vi
        .spyOn(gameApi, 'submitAction')
        .mockRejectedValueOnce(new NetworkError('lost'))
        .mockResolvedValueOnce({ game: game({}, ['e2e4', 'd7d5', 'e4d5']), duplicate: true });
      await user.click(square('e4'));
      await user.click(square('d5'));
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(submit.mock.calls[1][2]).toBe(submit.mock.calls[0][2]); // same request ID
      expect(await screen.findByText('Captured by White:')).toBeInTheDocument();
      expect(captures('Arne (you)')).toHaveTextContent('Captured by White: 1 black pawn');
    });

    it('shows only the captures up to the reviewed move', async () => {
      const user = userEvent.setup();
      await renderPage(game({ status: 'finished', result: 'black', termination: 'resignation' }, EXCHANGE));
      expect(captures('Arne (you)')).toHaveTextContent('1 black pawn');
      expect(captures('Harald')).toHaveTextContent('1 white pawn');

      await user.click(screen.getByRole('button', { name: 'Previous move' }));
      expect(captures('Arne (you)')).toHaveTextContent('1 black pawn');
      expect(captures('Harald')).toHaveTextContent('None yet');

      await user.click(screen.getByRole('button', { name: 'Start position' }));
      expect(captures('Arne (you)')).toHaveTextContent('None yet');

      await user.click(screen.getByRole('button', { name: 'Final position' }));
      expect(captures('Harald')).toHaveTextContent('1 white pawn');
    });
  });
});

describe('a game this version cannot show (#53)', () => {
  it('explains the refusal and offers a way back, without a board', async () => {
    vi.spyOn(gameApi, 'getGame').mockRejectedValue(
      new ApiError(422, 'unsupported_game', 'This game needs a newer version of FriendlyGames.'),
    );
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Can’t show this game' })).toBeInTheDocument();
    expect(screen.getByText(/needs a newer version of FriendlyGames\. Reload the page/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Your games' })).toHaveAttribute('href', '#/');
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('does not replay a chess record in a schema version it does not know', async () => {
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: { ...game(), schemaVersion: 2 } });
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Can’t show this game' })).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('does not draw a type it does not know as chess', async () => {
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: { ...game(), type: 'checkers', chess: undefined } });
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Can’t show this game' })).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });
});

describe('a refresh during a save (#55 review)', () => {
  it('drops the pending highlight once a refreshed game already holds the move', async () => {
    const user = userEvent.setup();
    await renderPage(game());
    const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
    vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);
    await user.click(square('e2'));
    await user.click(square('e4'));
    expect(square('e4')).toHaveAccessibleName('e4, white pawn, not saved yet');

    const committed = game({ revision: 2, turn: 'black', moveCount: 1 }, ['e2e4']);
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: committed });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
    expect(screen.queryAllByRole('gridcell', { name: /not saved yet/ })).toHaveLength(0);

    await act(async () => reply.resolve({ game: committed, duplicate: true }));
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
  });
});

describe('a Fischer Random game (#55)', () => {
  // Kf1 between Rb1 and Rg1 with nothing in the way: both castles legal for White.
  const READY = '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1';
  const fischer = (overrides: Partial<SharedGame> = {}, moves: string[] = [], initialFen = READY): SharedGame =>
    game(
      {
        type: 'chess960',
        chess: undefined,
        chess960: { initialFen, moves, turn: moves.length % 2 === 0 ? 'white' : 'black' },
        ...overrides,
      },
      moves,
    );
  const castleButton = (name: RegExp) => screen.getByRole('button', { name });

  it('is labelled, explained and drawn from its saved start', async () => {
    await renderPage(fischer());
    expect(screen.getByRole('region', { name: 'Fischer Random: you vs Harald' })).toBeInTheDocument();
    expect(screen.getByText('Fischer Random (Chess960)', { selector: '.game-type' })).toBeInTheDocument();
    expect(screen.getByText('About Fischer Random (Chess960)')).toBeInTheDocument();
    expect(square('f1')).toHaveAccessibleName('f1, white king');
    expect(square('b8')).toHaveAccessibleName('b8, black rook');
  });

  it('sends castling as the explicit action and shows it unsaved until confirmed', async () => {
    const user = userEvent.setup();
    await renderPage(fischer());
    const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);

    await user.click(square('f1'));
    await user.click(castleButton(/Castle kingside: king to g1, rook to f1/));
    expect(submit).toHaveBeenCalledWith(identity.credential, GAME_ID, expect.stringMatching(/^[0-9a-f-]{36}$/), 1, {
      type: 'castle',
      side: 'kingside',
    });
    expect(screen.getByRole('status')).toHaveTextContent('Saving your move…');
    expect(square('g1')).toHaveAccessibleName('g1, white king, not saved yet');
    expect(square('f1')).toHaveAccessibleName('f1, white rook');

    await act(async () => reply.resolve({ game: fischer({}, ['f1g1']), duplicate: false }));
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
    expect(square('g1')).toHaveAccessibleName('g1, white king');
    expect(screen.getByRole('list', { name: 'Moves' })).toHaveTextContent('O-O');
  });

  it('retries a castle whose answer was lost with the same request', async () => {
    const user = userEvent.setup();
    await renderPage(fischer());
    const submit = vi
      .spyOn(gameApi, 'submitAction')
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockResolvedValueOnce({ game: fischer({}, ['f1b1']), duplicate: true });

    await user.click(square('f1'));
    await user.click(castleButton(/Castle queenside/));
    expect(await screen.findByText(/Couldn’t confirm whether your move was saved/)).toBeInTheDocument();
    // Still the confirmed position: the king has not moved.
    expect(square('f1')).toHaveAccessibleName('f1, white king');

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    const [first, second] = submit.mock.calls;
    expect(second).toEqual(first);
    expect(second[4]).toEqual({ type: 'castle', side: 'queenside' });
    expect(square('c1')).toHaveAccessibleName('c1, white king');
    expect(square('d1')).toHaveAccessibleName('d1, white rook');
  });

  it('settles a lost castle as saved when polling shows the king onto its rook', async () => {
    const user = userEvent.setup();
    await renderPage(fischer());
    vi.spyOn(gameApi, 'submitAction').mockRejectedValue(new NetworkError('offline'));
    await user.click(square('f1'));
    await user.click(castleButton(/Castle queenside/));
    await screen.findByText(/Couldn’t confirm/);

    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: fischer({}, ['f1b1']) });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText('Harald’s move')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(screen.queryByText(/The game changed before your move was saved/)).not.toBeInTheDocument();
  });

  it('shows a refreshed game that already holds the castle as is, before the castle’s reply arrives', async () => {
    // After White's O-O here, Black may castle kingside too: re-applying the unsaved castle to the
    // refreshed game would castle for Black, and re-deriving its squares would mark Black's king.
    const user = userEvent.setup();
    await renderPage(fischer());
    const reply = deferred<{ game: SharedGame; duplicate: boolean }>();
    vi.spyOn(gameApi, 'submitAction').mockReturnValue(reply.promise);
    await user.click(square('f1'));
    await user.click(castleButton(/Castle kingside/));
    expect(square('g1')).toHaveAccessibleName('g1, white king, not saved yet');

    const committed = fischer({ revision: 2, turn: 'black', moveCount: 1 }, ['f1g1']);
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: committed });
    await act(async () => window.dispatchEvent(new Event('focus')));

    expect(square('g1')).toHaveAccessibleName('g1, white king');
    expect(square('f1')).toHaveAccessibleName('f1, white rook');
    expect(square('f8')).toHaveAccessibleName('f8, black king');
    expect(square('g8')).toHaveAccessibleName('g8, black rook');
    expect(screen.queryAllByRole('gridcell', { name: /not saved yet/ })).toHaveLength(0);

    await act(async () => reply.resolve({ game: committed, duplicate: true }));
    expect(screen.getByRole('status')).toHaveTextContent('Harald’s move');
    expect(screen.getByRole('list', { name: 'Moves' })).toHaveTextContent(/^1\.\s*O-O$/);
    expect(square('f8')).toHaveAccessibleName('f8, black king');
  });

  it('reviews from its own start and offers a same-type rematch', async () => {
    const user = userEvent.setup();
    await renderPage(
      fischer({ status: 'finished', result: 'white', termination: 'resignation', updatedAt: '2026-11-07T12:00:00Z' }, ['f1g1', 'a7a6']),
    );
    await user.click(screen.getByRole('button', { name: 'Start position' }));
    expect(square('f1')).toHaveAccessibleName('f1, white king');
    expect(square('g1')).toHaveAccessibleName('g1, white rook');
    await user.click(screen.getByRole('button', { name: 'Move 1, White: O-O' }));
    expect(square('g1')).toHaveAccessibleName('g1, white king');
    expect(square('f1')).toHaveAccessibleName('f1, white rook');
    expect(screen.getByRole('button', { name: 'Play again, new start (you take Black)' })).toBeInTheDocument();
  });

  it('does not offer castle controls to the player whose turn it is not', async () => {
    const user = userEvent.setup();
    await renderPage(fischer({ yourSeat: 'black' }));
    await user.click(square('f8'));
    expect(screen.queryByRole('group', { name: 'Castle' })).not.toBeInTheDocument();
  });

  it('is refused, not drawn as chess, without its record', async () => {
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: { ...fischer(), chess960: undefined } });
    render(<SharedGamePage identity={identity} gameId={GAME_ID} onIdentityRejected={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Can’t show this game' })).toBeInTheDocument();
  });
});

describe('with challenges (#134)', () => {
  const over = () => game({ status: 'finished', result: 'white', termination: 'resignation', updatedAt: '2026-11-07T12:00:00Z' }, ['e2e4', 'e7e5']);
  const HARALD = { id: 'p-harald', displayName: 'Harald' };
  const ARNE = { id: 'p-arne', displayName: 'Arne' };
  const rematchChallenge = (mine: boolean): Challenge =>
    ({
      id: '00000000-0000-4000-8000-0000000000c1',
      type: 'chess',
      mode: null,
      state: 'pending',
      revision: 0,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
      rematchOf: GAME_ID,
      host: mine ? ARNE : HARALD,
      seats: [
        { position: mine ? 1 : 0, seat: 'white', player: HARALD, response: mine ? 'pending' : 'host' },
        { position: mine ? 0 : 1, seat: 'black', player: ARNE, response: mine ? 'host' : 'pending' },
      ],
      yourResponse: mine ? 'host' : 'pending',
      awaiting: 1,
      gameId: null,
    }) as Challenge;
  const lists = (incoming: Challenge[] = [], outgoing: Challenge[] = []) => ({ incoming, outgoing, limit: 20 });

  beforeEach(() => {
    window.location.hash = '';
    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 2, challenges: true, legacyStarts: 'allowed' } });
    vi.spyOn(gameApi, 'listChallenges').mockResolvedValue(lists());
  });

  it('asks for a rematch as a challenge the other player has to accept, and starts nothing', async () => {
    const user = userEvent.setup();
    await renderPage(over());
    expect(await screen.findByText('Harald has to accept before the rematch starts.')).toBeInTheDocument();
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: rematchChallenge(true), link: null, duplicate: false });
    const legacy = vi.spyOn(gameApi, 'rematch');
    await user.dblClick(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(identity.credential, expect.stringMatching(/^[0-9a-f-]{36}$/), { rematchOf: GAME_ID });
    expect(legacy).not.toHaveBeenCalled();
    const asked = await screen.findByRole('list', { name: 'Rematch' });
    expect(within(asked).getByText('Your Chess challenge to Harald')).toBeInTheDocument();
    expect(within(asked).getByText('You play Black. Harald plays White.')).toBeInTheDocument();
    expect(within(asked).getByRole('button', { name: 'Cancel challenge…' })).toBeEnabled();
    expect(window.location.hash).toBe('');
  });

  it('shows the other player’s rematch request to accept or decline; both asking is one challenge', async () => {
    const user = userEvent.setup();
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([rematchChallenge(false)]));
    await renderPage(over());
    const asked = await screen.findByRole('list', { name: 'Rematch' });
    expect(within(asked).getByText('Harald challenges you to Chess')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Play again/ })).not.toBeInTheDocument();
    const accept = vi.spyOn(gameApi, 'acceptChallenge').mockResolvedValue({
      challenge: { ...rematchChallenge(false), state: 'started', gameId: '99999999-2222-3333-4444-555555555555' },
      game: game({ id: '99999999-2222-3333-4444-555555555555' }),
    });
    await user.click(within(asked).getByRole('button', { name: 'Accept' }));
    expect(accept).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/game/99999999-2222-3333-4444-555555555555');
  });

  it('goes to the rematch when it already exists, and repeats an unconfirmed request unchanged', async () => {
    const user = userEvent.setup();
    await renderPage(over());
    await screen.findByText('Harald has to accept before the rematch starts.');
    const create = vi
      .spyOn(gameApi, 'createChallenge')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockRejectedValue(new ApiError(409, 'rematch_exists', 'Already.', game({ id: '99999999-2222-3333-4444-555555555555' })));
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    expect(await screen.findByText(/Couldn’t confirm that the rematch challenge was sent/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(window.location.hash).toBe('#/game/99999999-2222-3333-4444-555555555555');
  });

  it('keeps an unanswered request’s ID through refreshes that show nothing pending, so a retry cannot recreate a cancelled challenge', async () => {
    const user = userEvent.setup();
    await renderPage(over());
    await screen.findByText('Harald has to accept before the rematch starts.');
    const closed = { ...rematchChallenge(true), state: 'cancelled' } as Challenge;
    const create = vi
      .spyOn(gameApi, 'createChallenge')
      .mockRejectedValueOnce(new NetworkError('lost')) // made on the server; the answer never came
      .mockRejectedValueOnce(new ApiError(410, 'challenge_closed', 'Closed.', undefined, undefined, closed))
      .mockResolvedValue({ challenge: rematchChallenge(true), link: null, duplicate: false });
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    await screen.findByText(/Couldn’t confirm that the rematch challenge was sent/);

    // Meanwhile it was cancelled (from another device, say): refreshes find nothing pending.
    const looks = vi.mocked(gameApi.listChallenges).mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(vi.mocked(gameApi.listChallenges).mock.calls.length).toBeGreaterThan(looks);

    // The retry is the same request, so the server answers from that challenge: closed, nothing new.
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
    expect(await screen.findByText('That rematch challenge was declined or cancelled. Ask again if you still want to play.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Rematch' })).not.toBeInTheDocument();

    // Now that request is answered. Asking again is a new request.
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    expect(create).toHaveBeenCalledTimes(3);
    expect(create.mock.calls[2][1]).not.toBe(create.mock.calls[0][1]);
    expect(await screen.findByRole('list', { name: 'Rematch' })).toBeInTheDocument();
  });

  it('keeps the unanswered request’s ID when the challenge it made is cancelled or declined on this page', async () => {
    const user = userEvent.setup();
    await renderPage(over());
    await screen.findByText('Harald has to accept before the rematch starts.');
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValueOnce(new NetworkError('lost'));
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    await screen.findByText(/Couldn’t confirm that the rematch challenge was sent/);
    // The refresh shows the challenge that request made; the player cancels it there.
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([], [rematchChallenge(true)]));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const asked = await screen.findByRole('list', { name: 'Rematch' });
    vi.spyOn(gameApi, 'cancelChallenge').mockResolvedValue({ challenge: { ...rematchChallenge(true), state: 'cancelled' } as Challenge });
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists());
    await user.click(within(asked).getByRole('button', { name: 'Cancel challenge…' }));
    await user.click(within(asked).getByRole('button', { name: 'Cancel challenge' }));
    create.mockRejectedValueOnce(new ApiError(410, 'challenge_closed', 'Closed.'));
    await user.click(await screen.findByRole('button', { name: 'Play again (you take Black)' }));
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
  });

  it('does not open a rematch whose answer arrives after the player has left the game', async () => {
    const user = userEvent.setup();
    await renderPage(over());
    await screen.findByText('Harald has to accept before the rematch starts.');
    let refuse!: (error: unknown) => void;
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    await user.click(screen.getByRole('button', { name: 'Play again (you take Black)' }));
    window.location.hash = '#/';
    await act(async () => refuse(new ApiError(409, 'rematch_exists', 'Already.', game({ id: '99999999-2222-3333-4444-555555555555' }))));
    expect(window.location.hash).toBe('#/');
  });

  describe('a waiting game from before challenges', () => {
    const waiting = (overrides: Partial<SharedGame> = {}) =>
      game({ status: 'waiting', players: { white: ARNE, black: null }, canCancel: true, ...overrides });

    it('lets its creator cancel it after an explanation, and returns to Your games', async () => {
      const user = userEvent.setup();
      await renderPage(waiting({ moveCount: 1, chess: { initialFen: START, moves: ['e2e4'], turn: 'black' }, turn: 'black' }));
      const cancel = vi.spyOn(gameApi, 'cancelWaitingGame').mockResolvedValue({ cancelled: true, gameId: GAME_ID });
      await user.click(screen.getByRole('button', { name: 'Cancel invitation…' }));
      expect(cancel).not.toHaveBeenCalled();
      const confirm = screen.getByRole('group', { name: 'Confirm cancelling the invitation' });
      expect(confirm).toHaveTextContent(
        'Cancel this invitation? The game is removed, together with the opening move you saved, and the link stops working. Nothing is recorded as a win or a loss.',
      );
      await user.click(within(confirm).getByRole('button', { name: 'Cancel invitation' }));
      expect(cancel).toHaveBeenCalledWith(identity.credential, GAME_ID);
      expect(window.location.hash).toBe('#/');
    });

    it('keeps the game when the friend joined first, and shows it as it now is', async () => {
      const user = userEvent.setup();
      await renderPage(waiting());
      const joined = game({ status: 'active', revision: 2 });
      vi.spyOn(gameApi, 'cancelWaitingGame').mockRejectedValue(new ApiError(409, 'already_joined', 'Joined.', joined));
      await user.click(screen.getByRole('button', { name: 'Cancel invitation…' }));
      await user.click(screen.getByRole('button', { name: 'Cancel invitation' }));
      expect(await screen.findByText('Harald joined just before you cancelled, so the game is on.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Cancel invitation/ })).not.toBeInTheDocument();
      expect(window.location.hash).not.toBe('#/');
    });

    it('offers no cancelling to a game that has been joined, or to the guest', async () => {
      await renderPage(game());
      expect(screen.queryByRole('button', { name: /Cancel invitation/ })).not.toBeInTheDocument();
    });
  });
});
