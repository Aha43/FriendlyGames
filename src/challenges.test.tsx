// Challenges in the site (#134): the lobby's lists and notices, sending one, the link page,
// rematches, and cancelling a waiting game from before challenges. The backend is mocked; its
// own behaviour is tested in tests/backend/challenges.test.ts.
import { fireEvent, act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, gameApi, NetworkError, type Challenge, type ChallengeSeat, type Notice, type SharedGame } from './shared/gameApi';

const CREDENTIAL = 'C'.repeat(43);
const TOKEN = 'L'.repeat(43);
const ME = { playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL };
const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald' };
const INGRID = { id: '00000000-0000-4000-8000-00000000000b', displayName: 'Ingrid' };
const SIGRID = { id: '00000000-0000-4000-8000-00000000000c', displayName: 'Sigrid' };
const MYSELF = { id: ME.playerId, displayName: ME.displayName };
const CHALLENGE_ID = '00000000-0000-4000-8000-0000000000c1';
const GAME_ID = '11111111-2222-4333-8444-555555555555';
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const seat = (position: number, name: ChallengeSeat['seat'], player: ChallengeSeat['player'], response: ChallengeSeat['response']): ChallengeSeat => ({
  position,
  seat: name,
  player,
  response,
});

function challenge(overrides: Partial<Challenge> = {}): Challenge {
  return {
    id: CHALLENGE_ID,
    type: 'chess',
    mode: null,
    state: 'pending',
    revision: 0,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    rematchOf: null,
    host: HARALD,
    seats: [seat(0, 'white', HARALD, 'host'), seat(1, 'black', MYSELF, 'pending')],
    yourResponse: 'pending',
    awaiting: 1,
    gameId: null,
    ...overrides,
  } as Challenge;
}

/** Harald's Yatzy table for four: Ingrid has accepted, Arne and Sigrid have not. */
const table = (overrides: Partial<Challenge> = {}) =>
  challenge({
    type: 'yatzy',
    mode: 'forced',
    seats: [seat(0, 'p1', HARALD, 'host'), seat(1, 'p2', INGRID, 'accepted'), seat(2, 'p3', MYSELF, 'pending'), seat(3, 'p4', SIGRID, 'pending')],
    awaiting: 2,
    ...overrides,
  });

/** Arne's own challenge to Harald. */
const mine = (overrides: Partial<Challenge> = {}) =>
  challenge({ host: MYSELF, seats: [seat(0, 'white', MYSELF, 'host'), seat(1, 'black', HARALD, 'pending')], yourResponse: 'host', ...overrides });

function game(overrides: Partial<SharedGame> = {}): SharedGame {
  return {
    id: GAME_ID,
    type: 'chess',
    schemaVersion: 1,
    status: 'active',
    result: null,
    termination: null,
    revision: 0,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    players: { white: HARALD, black: MYSELF },
    yourSeat: 'black',
    turn: 'white',
    moveCount: 0,
    chess: { initialFen: START, moves: [], turn: 'white' },
    rematchGameId: null,
    ...overrides,
  } as SharedGame;
}

const notice = (overrides: Partial<Notice> = {}): Notice => ({
  id: '00000000-0000-4000-8000-0000000000d1',
  kind: 'challenge_declined',
  createdAt: '2026-12-02T11:00:00Z',
  challengeId: CHALLENGE_ID,
  type: 'chess',
  mode: null,
  actor: { displayName: 'Harald' },
  reason: null,
  ...overrides,
});

const lists = (incoming: Challenge[] = [], outgoing: Challenge[] = []) => ({ incoming, outgoing, limit: 20 });
const withChallenges = () => vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 2, challenges: true, legacyStarts: 'allowed' } });

const consoleCalls: unknown[][] = [];
beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  consoleCalls.length = 0;
  withChallenges();
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue(lists());
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void consoleCalls.push(args));
  }
});
afterEach(() => {
  // Credentials and challenge links never reach logs.
  for (const secret of [CREDENTIAL, TOKEN]) expect(JSON.stringify(consoleCalls)).not.toContain(secret);
  vi.restoreAllMocks();
});

const signIn = () => localStorage.setItem('friendlygames.identity', JSON.stringify(ME));
async function lobby() {
  signIn();
  render(<App />);
  await screen.findByRole('heading', { name: 'Your games' });
  await waitFor(() => expect(gameApi.listChallenges).toHaveBeenCalled());
  return userEvent.setup();
}
const incoming = () => screen.getByRole('list', { name: 'Challenges to answer' });
/** Challenges waiting for others are in the Waiting view (#156): open it, then find the list. */
const openWaiting = () => fireEvent.click(screen.getByRole('tab', { name: /^Waiting/ }));
const outgoing = () => {
  openWaiting();
  return screen.getByRole('list', { name: 'Challenges waiting for others' });
};

describe('Your games, with challenges', () => {
  it('keeps invitations to answer, challenges waiting for others and playable games apart', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()], [mine({ id: '00000000-0000-4000-8000-0000000000c2' })]));
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game({ players: { white: MYSELF, black: INGRID }, yourSeat: 'white' })] });
    await lobby();

    const forMe = await screen.findByRole('list', { name: 'Challenges to answer' });
    expect(within(forMe).getByText('Harald challenges you to Chess')).toBeInTheDocument();
    expect(within(forMe).getByText('You play Black. Harald plays White.')).toBeInTheDocument();
    expect(within(forMe).getByText('Waiting for: you. The game starts when everyone has accepted.')).toBeInTheDocument();
    expect(within(forMe).getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(within(forMe).getByRole('button', { name: 'Decline…' })).toBeEnabled();

    // A challenge is not a game: only the real game is a link to a table.
    const playable = screen.getByRole('list', { name: 'Games where it is your turn' });
    expect(within(playable).getAllByRole('link')).toHaveLength(1);
    expect(within(forMe).queryByRole('link')).not.toBeInTheDocument();
    // Needs you counts the game and the challenge to answer; the one sent is counted under Waiting only.
    expect(screen.getByRole('tab', { name: /^Needs you/ })).toHaveAccessibleName(/, 2 games and challenges$/);
    expect(screen.getByRole('tab', { name: /^Waiting/ })).toHaveAccessibleName(/, 1 game or challenge$/);
    expect(within(forMe).queryByText('Your Chess challenge to Harald')).not.toBeInTheDocument();

    expect(within(outgoing()).getByText('Your Chess challenge to Harald')).toBeInTheDocument();
    expect(within(outgoing()).getByText('Waiting for: Harald. The game starts when everyone has accepted.')).toBeInTheDocument();
    expect(within(outgoing()).queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(within(outgoing()).queryByText('Harald challenges you to Chess')).not.toBeInTheDocument();
  });

  it('shows a Yatzy table’s mode, turn order and who has accepted, and says declining cancels it for everyone', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([table()]));
    const user = await lobby();
    const forMe = await screen.findByRole('list', { name: 'Challenges to answer' });
    expect(within(forMe).getByText('Harald challenges you to Yatzy (Forced)')).toBeInTheDocument();
    expect(within(forMe).getByText('4 players. Turn order: Harald, Ingrid, you, Sigrid.')).toBeInTheDocument();
    expect(within(forMe).getByText('Accepted: Ingrid. Waiting for: you and Sigrid. The game starts when everyone has accepted.')).toBeInTheDocument();

    await user.click(within(forMe).getByRole('button', { name: 'Decline…' }));
    expect(within(forMe).getByText(/Declining cancels this challenge for everyone invited\./)).toBeInTheDocument();
    expect(within(forMe).getByRole('radio', { name: 'No reason' })).toBeChecked();
  });

  it('accepts only on Accept, once, and opens the game when that was the last answer', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()]));
    const accept = vi.spyOn(gameApi, 'acceptChallenge').mockResolvedValue({ challenge: challenge({ state: 'started', gameId: GAME_ID }), game: game() });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const user = await lobby();
    await screen.findByRole('list', { name: 'Challenges to answer' });
    expect(accept).not.toHaveBeenCalled(); // seeing it accepts nothing

    await user.dblClick(within(incoming()).getByRole('button', { name: 'Accept' }));
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledWith(CREDENTIAL, CHALLENGE_ID);
    await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
  });

  it('stays in the lobby when others still have to accept, now listed as waiting for them', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValueOnce(lists([table()]));
    const accepted = table({
      yourResponse: 'accepted',
      awaiting: 1,
      seats: [seat(0, 'p1', HARALD, 'host'), seat(1, 'p2', INGRID, 'accepted'), seat(2, 'p3', MYSELF, 'accepted'), seat(3, 'p4', SIGRID, 'pending')],
    });
    vi.spyOn(gameApi, 'acceptChallenge').mockResolvedValue({ challenge: accepted, game: null });
    const user = await lobby();
    await screen.findByRole('list', { name: 'Challenges to answer' });
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([], [accepted]));
    await user.click(within(incoming()).getByRole('button', { name: 'Accept' }));

    // It moved to Waiting. The player is not moved with it: Needs you stays selected, now empty.
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Waiting/ })).toHaveAccessibleName(/, 1 game or challenge$/));
    expect(screen.getByRole('tab', { name: /^Needs you/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Nothing needs you right now.')).toBeInTheDocument();
    openWaiting();
    const waiting = await screen.findByRole('list', { name: 'Challenges waiting for others' });
    expect(within(waiting).getByText('Harald’s Yatzy (Forced) challenge')).toBeInTheDocument();
    expect(within(waiting).getByText('You accepted. Accepted: Ingrid and you. Waiting for: Sigrid. The game starts when everyone has accepted.')).toBeInTheDocument();
    // Having accepted, this player may still decline until the table starts.
    expect(within(waiting).getByRole('button', { name: 'Decline after all…' })).toBeEnabled();
    expect(within(waiting).queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('declines with no reason, a preset, or a short written reason, never two at once', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()]));
    const decline = vi.spyOn(gameApi, 'declineChallenge').mockResolvedValue({ challenge: challenge({ state: 'declined' }) });
    const user = await lobby();
    await screen.findByRole('list', { name: 'Challenges to answer' });

    const open = () => user.click(within(incoming()).getByRole('button', { name: 'Decline…' }));
    await open();
    expect(within(incoming()).getByText(/Harald is told that you declined, with your reason if you give one\. No game is started and nothing is recorded as a loss\./)).toBeInTheDocument();
    expect(within(incoming()).queryByText(/for everyone invited/)).not.toBeInTheDocument(); // two players: nobody else
    expect(decline).not.toHaveBeenCalled();
    await user.click(within(incoming()).getByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenLastCalledWith(CREDENTIAL, CHALLENGE_ID, {});

    await user.click(within(incoming()).getByRole('radio', { name: 'I don’t know this game' }));
    await user.click(within(incoming()).getByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenLastCalledWith(CREDENTIAL, CHALLENGE_ID, { preset: 'unknown_game' });

    await user.click(within(incoming()).getByRole('radio', { name: 'No time right now, let’s play later' }));
    await user.click(within(incoming()).getByRole('radio', { name: 'Write a short reason' }));
    const field = within(incoming()).getByLabelText(/Your reason, as plain text/);
    expect(field).toHaveAttribute('maxlength', '200');
    await user.type(field, '  Busy this week  ');
    expect(within(incoming()).getByText('18 of 200 characters')).toBeInTheDocument();
    await user.click(within(incoming()).getByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenLastCalledWith(CREDENTIAL, CHALLENGE_ID, { text: 'Busy this week' });
    expect(decline).toHaveBeenCalledTimes(3);
  });

  it('is honest when an answer gets no reply, and Try again sends the same answer again', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()]));
    const accept = vi
      .spyOn(gameApi, 'acceptChallenge')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockResolvedValue({ challenge: challenge({ state: 'started', gameId: GAME_ID }), game: game() });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const user = await lobby();
    await screen.findByRole('list', { name: 'Challenges to answer' });
    await user.click(within(incoming()).getByRole('button', { name: 'Accept' }));
    expect(await within(incoming()).findByRole('alert')).toHaveTextContent(
      'Couldn’t confirm that you accepted: the game server didn’t answer. Trying again is safe; nothing is done twice.',
    );
    await user.click(within(incoming()).getByRole('button', { name: 'Try again' }));
    expect(accept).toHaveBeenCalledTimes(2);
    expect(accept.mock.calls[1]).toEqual(accept.mock.calls[0]);
    await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
  });

  it('says so when the challenge was cancelled meanwhile, and never shows a game for it', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValueOnce(lists([challenge()]));
    vi.spyOn(gameApi, 'acceptChallenge').mockRejectedValue(
      new ApiError(410, 'challenge_closed', 'Closed.', undefined, undefined, challenge({ state: 'cancelled' })),
    );
    const user = await lobby();
    await screen.findByRole('list', { name: 'Challenges to answer' });
    await user.click(within(incoming()).getByRole('button', { name: 'Accept' }));
    // The list is loaded again and no longer has it.
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Challenges to answer' })).not.toBeInTheDocument());
    expect(window.location.hash).toBe('');
  });

  it('lets the host cancel after confirming, and tells them the accepted guests hear of it', async () => {
    const sent = table({
      host: MYSELF,
      yourResponse: 'host',
      seats: [seat(0, 'p1', MYSELF, 'host'), seat(1, 'p2', INGRID, 'accepted'), seat(2, 'p3', SIGRID, 'pending')],
    });
    vi.mocked(gameApi.listChallenges).mockResolvedValueOnce(lists([], [sent]));
    const cancel = vi.spyOn(gameApi, 'cancelChallenge').mockResolvedValue({ challenge: { ...sent, state: 'cancelled' } });
    const user = await lobby();
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Waiting/ })).toHaveAccessibleName(/, 1 game or challenge$/));
    openWaiting();
    const waiting = await screen.findByRole('list', { name: 'Challenges waiting for others' });
    expect(within(waiting).getByText('Your Yatzy (Forced) challenge to Ingrid and Sigrid')).toBeInTheDocument();
    await user.click(within(waiting).getByRole('button', { name: 'Cancel challenge…' }));
    expect(cancel).not.toHaveBeenCalled();
    const confirm = within(waiting).getByRole('group', { name: 'Confirm cancelling the challenge' });
    expect(confirm).toHaveTextContent('Cancel this challenge? Nobody can accept it afterwards, and those who accepted are told. No game is started.');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel challenge' }));
    expect(cancel).toHaveBeenCalledWith(CREDENTIAL, CHALLENGE_ID);
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Challenges waiting for others' })).not.toBeInTheDocument());
  });

  it('shows who declined and why until dismissed; a dismissal that got no reply keeps the notice', async () => {
    const news = [
      notice({ reason: { preset: 'no_time', text: null } }),
      notice({ id: '00000000-0000-4000-8000-0000000000d2', type: 'yatzy', mode: 'free', actor: { displayName: 'Ingrid' }, reason: { preset: null, text: 'Back on Sunday' } }),
      notice({ id: '00000000-0000-4000-8000-0000000000d3', kind: 'challenge_cancelled', type: 'chess960' }),
    ];
    vi.mocked(gameApi.listNotices).mockResolvedValue({ notices: news });
    const acknowledge = vi.spyOn(gameApi, 'acknowledgeNotice').mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValue({ acknowledged: true });
    const user = await lobby();
    const list = await screen.findByRole('list', { name: 'News about your challenges' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Harald declined the Chess challenge: “No time right now, let’s play later” It is cancelled for everyone; no game was started.');
    expect(items[1]).toHaveTextContent('Ingrid declined the Yatzy (Free) challenge: “Back on Sunday” It is cancelled for everyone; no game was started.');
    expect(items[2]).toHaveTextContent('Harald cancelled the Fischer Random challenge. No game was started.');

    await user.click(within(items[0]).getByRole('button', { name: 'Dismiss' }));
    expect(await within(items[0]).findByRole('alert')).toHaveTextContent('Couldn’t dismiss it');
    expect(items[0]).toHaveTextContent('Harald declined the Chess challenge');
    vi.mocked(gameApi.listNotices).mockResolvedValue({ notices: news.slice(1) });
    await user.click(within(items[0]).getByRole('button', { name: 'Dismiss' }));
    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(acknowledge).toHaveBeenLastCalledWith(CREDENTIAL, news[0].id);
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'News about your challenges' })).getAllByRole('listitem')).toHaveLength(2));
  });

  it('renders a written reason as text, whatever it contains', async () => {
    vi.mocked(gameApi.listNotices).mockResolvedValue({ notices: [notice({ reason: { preset: null, text: '<img src=x onerror=alert(1)> <b>no</b>' } })] });
    await lobby();
    const list = await screen.findByRole('list', { name: 'News about your challenges' });
    expect(list).toHaveTextContent('<img src=x onerror=alert(1)> <b>no</b>');
    expect(list.querySelector('img, b')).toBeNull();
  });
});

describe('answers that arrive after the player has left Your games', () => {
  const leave = () =>
    act(async () => {
      window.location.hash = '#/local';
    });

  it('an acceptance confirmed late opens no game and leaves the player where they went', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()]));
    let answer!: (value: Awaited<ReturnType<typeof gameApi.acceptChallenge>>) => void;
    const accept = vi.spyOn(gameApi, 'acceptChallenge').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const getGame = vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const user = await lobby();
    await user.click(within(await screen.findByRole('list', { name: 'Challenges to answer' })).getByRole('button', { name: 'Accept' }));
    expect(accept).toHaveBeenCalledTimes(1);
    await leave();
    await screen.findByRole('grid', { name: 'Chess board' });
    await act(async () => answer({ challenge: challenge({ state: 'started', gameId: GAME_ID }), game: game() }));
    expect(window.location.hash).toBe('#/local');
    expect(getGame).not.toHaveBeenCalled();
  });

  it('a refusal that arrives late changes nothing on the page they are on', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([challenge()]));
    let refuse!: (error: unknown) => void;
    vi.spyOn(gameApi, 'acceptChallenge').mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    const user = await lobby();
    await user.click(within(await screen.findByRole('list', { name: 'Challenges to answer' })).getByRole('button', { name: 'Accept' }));
    await leave();
    await screen.findByRole('grid', { name: 'Chess board' });
    const calls = vi.mocked(gameApi.listChallenges).mock.calls.length;
    await act(async () => refuse(new ApiError(409, 'challenge_started', 'Started.', game(), undefined, challenge({ state: 'started', gameId: GAME_ID }))));
    expect(window.location.hash).toBe('#/local');
    expect(vi.mocked(gameApi.listChallenges).mock.calls.length).toBe(calls);
  });

  it('a challenge found already started on a retry is not opened once the player has left', async () => {
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [{ ...HARALD, sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T10:00:00Z' }] });
    let answer!: (value: Awaited<ReturnType<typeof gameApi.createChallenge>>) => void;
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await leave();
    await act(async () => answer({ challenge: mine({ state: 'started', gameId: GAME_ID }), link: null, duplicate: true }));
    expect(window.location.hash).toBe('#/local');
  });
});

describe('sending a challenge', () => {
  const OPPONENT = { ...HARALD, sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T10:00:00Z' };

  it('says the friend has to accept, sends one challenge, and starts no game', async () => {
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [OPPONENT] });
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine(), link: null, duplicate: false });
    const legacy = vi.spyOn(gameApi, 'createGameWith');
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    expect(screen.getByText('You play White and Harald plays Black. The game starts when Harald accepts your challenge.')).toBeInTheDocument();
    await user.dblClick(screen.getByRole('button', { name: 'Send challenge' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'chess', friendPlayerId: HARALD.id });
    expect(legacy).not.toHaveBeenCalled();
    expect(await screen.findByText(/Challenge sent to Harald\. The Chess game starts when Harald accepts/)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('repeats an unconfirmed challenge under the same request ID', async () => {
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [OPPONENT] });
    const create = vi
      .spyOn(gameApi, 'createChallenge')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockResolvedValue({ challenge: mine(), link: null, duplicate: true });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
    expect(await screen.findByText(/Challenge sent to Harald/)).toBeInTheDocument();
  });

  it('makes a challenge link for a new friend’s email, to send by hand', async () => {
    const byLink = mine({ seats: [seat(0, 'white', MYSELF, 'host'), seat(1, 'black', null, 'pending')], invitedEmail: 'harald@example.test' });
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: byLink, link: { token: TOKEN }, duplicate: false });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.type(await screen.findByLabelText('Friend’s email'), 'harald@example.test');
    expect(screen.getByText(/No email is sent\. The game starts when they accept\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create challenge link' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'chess', friendEmail: 'harald@example.test' });
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(`${window.location.origin}${window.location.pathname}#/challenge/${TOKEN}`);
  });

  it('starts games at once on a backend from before challenges, and asks it for no challenges', async () => {
    vi.mocked(gameApi.contract).mockRejectedValue(new ApiError(404, 'not_found', 'No such route.'));
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [OPPONENT] });
    const createWith = vi.spyOn(gameApi, 'createGameWith').mockResolvedValue({ game: game(), invitation: null, duplicate: false });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const create = vi.spyOn(gameApi, 'createChallenge');
    signIn();
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Start game' }));
    expect(createWith).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(gameApi.listChallenges).not.toHaveBeenCalled();
    expect(gameApi.listNotices).not.toHaveBeenCalled();
  });

  it('assumes nothing while the backend has not said which it is', async () => {
    vi.mocked(gameApi.contract).mockRejectedValue(new NetworkError('lost'));
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [OPPONENT] });
    const createWith = vi.spyOn(gameApi, 'createGameWith');
    const create = vi.spyOn(gameApi, 'createChallenge');
    signIn();
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: /Start game|Send challenge/ }));
    expect(await screen.findByText('Couldn’t reach the game server. Try again.')).toBeInTheDocument();
    expect(createWith).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('Undo before sending, around a challenge (#191)', () => {
  const OPPONENT = { ...HARALD, sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T10:00:00Z' };
  const withGrace = () => vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, moveGrace: true, legacyStarts: 'refused' } });
  const toStart = async () => {
    vi.mocked(gameApi.listOpponents).mockResolvedValue({ opponents: [OPPONENT] });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('radio', { name: 'Harald' }));
    return user;
  };

  it('is offered for Chess and Fischer Random, on by default, and sent as chosen', async () => {
    withGrace();
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine({ moveGrace: true }), link: null, duplicate: false });
    const user = await toStart();
    const choice = screen.getByRole('checkbox', { name: 'Undo before sending' });
    expect(choice).toBeChecked();
    expect(choice).toHaveAccessibleDescription(/Each move waits 5 seconds before it is sent.*Leaving or hiding the page in that time cancels the move.*can’t be changed later.*always sent at once/);
    expect(screen.getByText(/You play White and Harald plays Black\. Moves wait 5 seconds before they are sent, with Undo\. The game starts when Harald accepts/)).toBeInTheDocument();
    // The same choice for the other variant, and none for the other games.
    await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
    expect(screen.getByRole('checkbox', { name: 'Undo before sending' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    expect(screen.queryByRole('checkbox', { name: 'Undo before sending' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Chess' }));
    await user.click(screen.getByRole('radio', { name: 'Standard' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'chess', friendPlayerId: HARALD.id, moveGrace: true });
    expect(await screen.findByText(/Challenge sent to Harald/)).toBeInTheDocument();
    expect(screen.queryByText(/didn’t confirm the Undo setting/)).not.toBeInTheDocument();
  });

  it('turned off, says moves are sent at once and sends that', async () => {
    withGrace();
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine({ moveGrace: false }), link: null, duplicate: false });
    const user = await toStart();
    await user.click(screen.getByRole('checkbox', { name: 'Undo before sending' }));
    expect(screen.getByRole('checkbox', { name: 'Undo before sending' })).toHaveAccessibleDescription(/Moves are sent the moment they are made\. There is no Undo\./);
    expect(screen.getByText(/Moves are sent at once, without Undo\. The game starts when Harald accepts/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'chess', friendPlayerId: HARALD.id, moveGrace: false });
    expect(await screen.findByText(/Challenge sent to Harald/)).toBeInTheDocument();
    expect(screen.queryByText(/didn’t confirm the Undo setting/)).not.toBeInTheDocument();
  });

  it('is not offered, and nothing is sent about it, where the backend does not say it knows the setting', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine(), link: null, duplicate: false });
    const user = await toStart();
    expect(screen.queryByRole('checkbox', { name: 'Undo before sending' })).not.toBeInTheDocument();
    expect(screen.getByText('You play White and Harald plays Black. The game starts when Harald accepts your challenge.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'chess', friendPlayerId: HARALD.id });
  });

  it('an answer that does not confirm the choice: the challenge is kept and shown, the doubt is said, cancelling is offered, and nothing is made again', async () => {
    withGrace();
    // A backend that was rolled back after the form was opened: it makes the challenge and says nothing of the setting.
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine(), link: null, duplicate: false });
    const cancel = vi.spyOn(gameApi, 'cancelChallenge').mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValue({ challenge: mine({ state: 'cancelled' }) });
    const user = await toStart();
    await user.click(screen.getByRole('checkbox', { name: 'Undo before sending' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(await screen.findByText(/Challenge sent to Harald/)).toBeInTheDocument();
    const doubt = screen.getByText(/The game server didn’t confirm the Undo setting for this challenge\./).closest('[role="alert"]') as HTMLElement;
    expect(doubt).toHaveTextContent('You asked for moves sent at once; the game may be played with Undo before sending instead. The challenge was sent and is under Waiting. You can keep it, or cancel it and send a new one later.');
    expect(create).toHaveBeenCalledTimes(1);
    // Cancelling is the player's to choose; a lost answer is said, and trying again is the same cancel.
    await user.click(within(doubt).getByRole('button', { name: 'Cancel this challenge' }));
    expect(await within(doubt).findByText(/Couldn’t confirm that it was cancelled/)).toBeInTheDocument();
    await user.click(within(doubt).getByRole('button', { name: 'Cancel this challenge' }));
    expect(await screen.findByText('Challenge cancelled. No game was started.')).toBeInTheDocument();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenLastCalledWith(CREDENTIAL, CHALLENGE_ID);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('the same doubt the other way round: asked with Undo, not confirmed', async () => {
    withGrace();
    vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: mine({ moveGrace: false }), link: null, duplicate: false });
    const user = await toStart();
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(await screen.findByText(/You asked for Undo before sending; the game may be played with moves sent at once instead\./)).toBeInTheDocument();
  });

  it('is shown on a challenge before it is answered, to guest and host alike, and not where the server does not say', async () => {
    signIn();
    vi.mocked(gameApi.listChallenges).mockResolvedValue(
      lists(
        [challenge({ moveGrace: false }), challenge({ id: 'c-2', type: 'chess960', moveGrace: true }), challenge({ id: 'c-3' }), table({ id: 'c-4' })],
        [mine({ id: 'c-5', moveGrace: false })],
      ),
    );
    render(<App />);
    const toAnswer = [...(await screen.findByRole('list', { name: 'Challenges to answer' })).querySelectorAll<HTMLElement>(':scope > li')];
    expect(toAnswer[0]).toHaveTextContent('You play Black. Harald plays White. Moves are sent at once, without Undo.');
    expect(toAnswer[1]).toHaveTextContent('You play Black. Harald plays White. Each move waits 5 seconds before it is sent, with Undo.');
    // The chess challenge without the field, and the Yatzy table, say nothing of it.
    expect(toAnswer.length).toBeGreaterThanOrEqual(3);
    expect(toAnswer.filter((li) => /Undo|sent at once/.test(li.textContent ?? ''))).toHaveLength(2);
    expect(outgoing()).toHaveTextContent(/You play White\. Harald plays Black\. Moves are sent at once, without Undo\./);
  });

  it('is shown on a challenge link before any sign-in', async () => {
    const preview = (extra: object) => ({ challenge: { host: { displayName: 'Harald' }, type: 'chess', state: 'open', ...extra } }) as Awaited<ReturnType<typeof gameApi.previewChallengeLink>>;
    for (const [extra, text] of [
      [{ moveGrace: true }, /Harald plays White and you play Black\. Each move waits 5 seconds before it is sent, with Undo\. The game starts only if you accept\./],
      [{ moveGrace: false }, /Harald plays White and you play Black\. Moves are sent at once, without Undo\. The game starts only if you accept\./],
    ] as const) {
      vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview(extra));
      window.location.hash = `#/challenge/${TOKEN}`;
      const view = render(<App />);
      expect(await screen.findByText(text)).toBeInTheDocument();
      view.unmount();
    }
    // A backend that does not say: nothing is claimed.
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview({}));
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Harald challenges you to Chess' })).toBeInTheDocument();
    expect(screen.queryByText(/Undo|sent at once/)).not.toBeInTheDocument();
  });
});

describe('a challenge link', () => {
  const open = () => {
    window.location.hash = `#/challenge/${TOKEN}`;
    render(<App />);
    return userEvent.setup();
  };
  const preview = (state: string, extra: object = {}) => ({ challenge: { host: { displayName: 'Harald' }, type: 'chess', state, ...extra } }) as Awaited<ReturnType<typeof gameApi.previewChallengeLink>>;

  it('shows who invites to what before any sign-in, and accepts nothing by being opened', async () => {
    const look = vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    const accept = vi.spyOn(gameApi, 'acceptChallengeLink');
    open();
    expect(await screen.findByRole('heading', { name: 'Harald challenges you to Chess' })).toBeInTheDocument();
    expect(screen.getByText(/The game starts only if you accept\./)).toBeInTheDocument();
    expect(screen.getByText('Enter your email. Then you can accept or decline the challenge.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(look).toHaveBeenCalledWith(TOKEN, undefined);
    expect(accept).not.toHaveBeenCalled();
  });

  it('accepts on Accept and opens the game without the link in the address', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    const accept = vi.spyOn(gameApi, 'acceptChallengeLink').mockResolvedValue({ challenge: challenge({ state: 'started', gameId: GAME_ID }), game: game() });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const user = open();
    expect(await screen.findByText('You’re answering as Arne.')).toBeInTheDocument();
    expect(accept).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(accept).toHaveBeenCalledWith(CREDENTIAL, TOKEN);
    await waitFor(() => expect(window.location.hash).toBe(`#/game/${GAME_ID}`));
  });

  it('declines with a reason and says the host was told', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    const decline = vi.spyOn(gameApi, 'declineChallengeLink').mockResolvedValue({ challenge: challenge({ state: 'declined' }) });
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'Decline…' }));
    await user.click(screen.getByRole('radio', { name: 'No time right now, let’s play later' }));
    await user.click(screen.getByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenCalledWith(CREDENTIAL, TOKEN, { preset: 'no_time' });
    expect(await screen.findByRole('heading', { name: 'You declined Harald’s challenge' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Harald has been told. No game was started.');
  });

  it('tells the host it is their own link, and offers no answer', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('own', { challengeId: CHALLENGE_ID }));
    open();
    expect(await screen.findByRole('heading', { name: 'This is your own challenge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
  });

  it('leads to the table once the game has started, and says plainly when a link is no longer good', async () => {
    signIn();
    const look = vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('started', { gameId: GAME_ID }));
    open();
    expect(await screen.findByRole('heading', { name: 'Your Chess game with Harald has started' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to the table' })).toBeEnabled();
    look.mockRejectedValue(new ApiError(404, 'invitation_not_found', 'No such invitation.'));
    await act(async () => {
      window.location.hash = `#/challenge/${'M'.repeat(43)}`;
    });
    expect(await screen.findByRole('heading', { name: 'This invitation isn’t available' })).toBeInTheDocument();
  });

  it('shows the started game, not a dead link, when this player had already accepted elsewhere', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    const started = challenge({ state: 'started', gameId: GAME_ID });
    vi.spyOn(gameApi, 'declineChallengeLink').mockRejectedValue(new ApiError(409, 'challenge_started', 'Started.', game(), undefined, started));
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game() });
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'Decline…' }));
    await user.click(screen.getByRole('button', { name: 'Decline' }));
    expect(await screen.findByRole('heading', { name: 'Your Chess game with Harald has started' })).toBeInTheDocument();
    expect(screen.queryByText(/Ask your friend for a new one/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'This invitation isn’t available' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to the table' }));
    expect(window.location.hash).toBe(`#/game/${GAME_ID}`);
  });

  it('does the same when accepting finds the game already started, with only the challenge to go by', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    const started = challenge({ state: 'started', gameId: GAME_ID });
    vi.spyOn(gameApi, 'acceptChallengeLink').mockRejectedValue(new ApiError(409, 'challenge_started', 'Started.', undefined, undefined, started));
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('heading', { name: 'Your Chess game with Harald has started' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to the table' })).toBeEnabled();
  });

  it('does not pull the player back when the acceptance is confirmed after they left the page', async () => {
    signIn();
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue(preview('open'));
    let answer!: (value: Awaited<ReturnType<typeof gameApi.acceptChallengeLink>>) => void;
    vi.spyOn(gameApi, 'acceptChallengeLink').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await act(async () => {
      window.location.hash = '#/local';
    });
    await screen.findByRole('grid', { name: 'Chess board' });
    await act(async () => answer({ challenge: challenge({ state: 'started', gameId: GAME_ID }), game: game() }));
    expect(window.location.hash).toBe('#/local');
    expect(screen.getByRole('grid', { name: 'Chess board' })).toBeInTheDocument();
  });

  it('says the same and nothing more of a link whose game was deleted', async () => {
    vi.spyOn(gameApi, 'previewChallengeLink').mockRejectedValue(new ApiError(410, 'game_deleted', 'This game has been deleted.'));
    open();
    await screen.findByRole('heading', { level: 2 });
    expect(document.body).not.toHaveTextContent('Harald');
  });
});
