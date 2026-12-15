// Your games as three views (#156): what opens first, what the counts may claim, what survives
// looking elsewhere, and where focus goes. The backend is mocked; membership and count rules are
// tested on their own in shared/lobbyLists.test.ts, and with a real backend in e2e/your-games.spec.ts.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { gameApi, NetworkError, type Challenge, type ChallengeSeat, type Notice, type SharedGame } from './shared/gameApi';
import { GAMES_LIMIT } from './shared/lobbyLists';
import { forgetLobbyView } from './shared/lobbyView';

const ME = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const MYSELF = { id: ME.playerId, displayName: ME.displayName };
const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald' };
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A chess game with Harald; `mine` says whether it is Arne's move. */
const game = (n: number, mine: boolean, overrides: Partial<SharedGame> = {}): SharedGame =>
  ({
    id: id(n),
    type: 'chess',
    schemaVersion: 1,
    status: 'active',
    result: null,
    termination: null,
    revision: 0,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    players: { white: MYSELF, black: { ...HARALD, displayName: `Friend ${n}` } },
    yourSeat: 'white',
    turn: mine ? 'white' : 'black',
    moveCount: mine ? 0 : 1,
    chess: { initialFen: START, moves: mine ? [] : ['e2e4'], turn: mine ? 'white' : 'black' },
    rematchGameId: null,
    ...overrides,
  }) as SharedGame;
const seat = (position: number, name: ChallengeSeat['seat'], player: ChallengeSeat['player'], response: ChallengeSeat['response']): ChallengeSeat => ({ position, seat: name, player, response });
const incoming = (n: number): Challenge =>
  ({
    id: id(1000 + n),
    type: 'chess',
    mode: null,
    state: 'pending',
    revision: 0,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    rematchOf: null,
    host: { ...HARALD, displayName: `Host ${n}` },
    seats: [seat(0, 'white', { ...HARALD, displayName: `Host ${n}` }, 'host'), seat(1, 'black', MYSELF, 'pending')],
    yourResponse: 'pending',
    awaiting: 1,
    gameId: null,
  }) as Challenge;
const outgoing = (n: number): Challenge => ({ ...incoming(n), id: id(2000 + n), host: MYSELF, seats: [seat(0, 'white', MYSELF, 'host'), seat(1, 'black', HARALD, 'pending')], yourResponse: 'host' }) as Challenge;
const lists = (inc: Challenge[] = [], out: Challenge[] = []) => ({ incoming: inc, outgoing: out, limit: 20 });
const declined: Notice = { id: id(3000), kind: 'challenge_declined', createdAt: '2026-12-02T11:00:00Z', challengeId: id(2001), type: 'chess', mode: null, actor: { displayName: 'Harald' }, reason: { preset: null, text: 'Back on Sunday' } };

const tab = (name: 'Needs you' | 'Waiting' | 'Finished') => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')!;
/** What the lobby does every 15 seconds and when the window is looked at again. */
const refresh = () => act(async () => void window.dispatchEvent(new Event('focus')));

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  localStorage.setItem('friendlygames.identity', JSON.stringify(ME));
  vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, legacyStarts: 'refused' } });
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue(lists());
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
});
afterEach(() => vi.restoreAllMocks());

async function lobby() {
  render(<App />);
  await screen.findByRole('heading', { name: 'Your games' });
  await waitFor(() => expect(gameApi.listChallenges).toHaveBeenCalled());
  return userEvent.setup();
}

describe('the three views', () => {
  it('opens on Needs you, with what the player can act on and nothing that waits for others', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true), game(2, false)] });
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([incoming(1)], [outgoing(1)]));
    await lobby();
    await waitFor(() => expect(tab('Needs you')).toHaveAccessibleName(/, 2 games and challenges$/));
    expect(selected()).toBe(tab('Needs you'));
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(/^Needs you/);
    expect(within(screen.getByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Challenges to answer' })).toHaveTextContent('Host 1 challenges you to Chess');
    // The others are in the page, hidden: nothing of theirs can be reached from here.
    expect(screen.queryByRole('list', { name: 'Games waiting for someone else' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Challenges waiting for others' })).not.toBeInTheDocument();
    expect(tab('Waiting')).toHaveAccessibleName(/, 2 games and challenges$/);
    expect(tab('Finished')).toHaveAccessibleName(/, 0 games$/);
  });

  it('keeps the chosen view through refreshes, updating counts and content without moving the player', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true)] });
    const user = await lobby();
    await user.click(tab('Waiting'));
    expect(screen.getByText('Nothing is waiting for anyone else.')).toBeInTheDocument();

    // Arne's move was answered elsewhere, and a new game is now on his turn.
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, false), game(2, true), game(3, true)] });
    await refresh();
    await waitFor(() => expect(tab('Needs you')).toHaveAccessibleName(/, 2 games and challenges$/));
    expect(selected()).toBe(tab('Waiting'));
    expect(tab('Waiting')).toHaveAccessibleName(/, 1 game or challenge$/);
    expect(within(screen.getByRole('list', { name: 'Games waiting for someone else' })).getAllByRole('link')).toHaveLength(1);
    expect(tab('Waiting')).toHaveFocus(); // where the click left it
  });

  it('is one tab stop: Left and Right move and select, Home and End go to the ends', async () => {
    const user = await lobby();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tab('Needs you').focus();
    await user.keyboard('{ArrowRight}');
    expect(selected()).toBe(tab('Waiting'));
    expect(tab('Waiting')).toHaveFocus();
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    await user.keyboard('{End}');
    expect(selected()).toBe(tab('Finished'));
    await user.keyboard('{ArrowRight}'); // wraps
    expect(selected()).toBe(tab('Needs you'));
    await user.keyboard('{ArrowLeft}');
    expect(selected()).toBe(tab('Finished'));
    await user.keyboard('{Home}');
    expect(tab('Needs you')).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(/^Needs you/);
  });

  it('comes back to the same view after a table, and starts again at Needs you only on a fresh page', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, false)] });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: game(1, false) });
    const user = await lobby();
    await user.click(tab('Waiting'));
    await user.click(within(screen.getByRole('list', { name: 'Games waiting for someone else' })).getByRole('link'));
    await waitFor(() => expect(screen.queryByRole('tablist')).not.toBeInTheDocument());
    expect(window.location.hash).toBe(`#/game/${id(1)}`); // the view is not in the address

    act(() => void (window.location.hash = ''));
    await screen.findByRole('tablist');
    expect(selected()).toBe(tab('Waiting'));

    // A reload has no memory of it.
    forgetLobbyView();
    act(() => void (window.location.hash = '#/local'));
    await waitFor(() => expect(screen.queryByRole('tablist')).not.toBeInTheDocument());
    act(() => void (window.location.hash = ''));
    await screen.findByRole('tablist');
    expect(selected()).toBe(tab('Needs you'));
  });
});

describe('counts that do not claim more than was loaded', () => {
  it('shows no number while loading, and never a zero or an empty view for what has not arrived', async () => {
    vi.mocked(gameApi.listGames).mockReturnValue(new Promise(() => {}));
    vi.mocked(gameApi.history).mockReturnValue(new Promise(() => {}));
    vi.mocked(gameApi.listChallenges).mockReturnValue(new Promise(() => {}));
    await lobby();
    for (const name of ['Needs you', 'Waiting', 'Finished'] as const) {
      expect(tab(name)).toHaveTextContent(`${name}…`);
      expect(tab(name)).toHaveAccessibleName(/count not known yet$/);
    }
    expect(within(screen.getByRole('tabpanel')).getByText('Looking for your games…')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you/)).not.toBeInTheDocument();
  });

  it('says "at least" when challenges could not be loaded, names what is missing, and recovers on the next refresh', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true), game(2, false)] });
    vi.mocked(gameApi.listChallenges).mockRejectedValue(new NetworkError('lost'));
    const user = await lobby();
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you1+'));
    expect(tab('Needs you')).toHaveAccessibleName(/, at least 1 game or challenge; challenges could not be loaded$/);
    expect(tab('Waiting')).toHaveTextContent('Waiting1+');
    expect(screen.getByText(/Couldn’t load your challenges\. The rest is shown; counts may be short/)).toBeInTheDocument();
    expect(screen.getByText('Challenges to answer could not be loaded, so there may be more here than you see.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you/)).not.toBeInTheDocument();
    await user.click(tab('Waiting'));
    expect(screen.getByText('Challenges waiting for others could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing is waiting for anyone else.')).not.toBeInTheDocument();

    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([incoming(1)]));
    await refresh();
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you2'));
    expect(screen.queryByText(/Couldn’t load/)).not.toBeInTheDocument();
  });

  it('shows "?" when nothing could be loaded, and keeps the last lists when a later refresh fails', async () => {
    vi.mocked(gameApi.listGames).mockRejectedValue(new NetworkError('lost'));
    vi.mocked(gameApi.listChallenges).mockRejectedValue(new NetworkError('lost'));
    vi.mocked(gameApi.history).mockRejectedValue(new NetworkError('lost'));
    await lobby();
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you?'));
    expect(tab('Needs you')).toHaveAccessibleName(/count could not be loaded$/);
    expect(screen.getByText('Couldn’t load your games, your challenges and your finished games. We’ll keep trying.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you/)).not.toBeInTheDocument();

    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true)] });
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists());
    vi.mocked(gameApi.history).mockResolvedValue({ history: [] });
    await refresh();
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you1'));

    vi.mocked(gameApi.listGames).mockRejectedValue(new NetworkError('lost'));
    await refresh();
    expect(await screen.findByText('Couldn’t load everything. Showing what we had; we’ll keep trying.')).toBeInTheDocument();
    expect(tab('Needs you')).toHaveTextContent('Needs you1');
    expect(screen.getByRole('list', { name: 'Games where it is your turn' })).toBeInTheDocument();
  });

  it('asks again what the backend offers when that got no answer, so the counts do not stay unknown', async () => {
    vi.mocked(gameApi.contract).mockRejectedValue(new NetworkError('lost'));
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true)] });
    render(<App />);
    await screen.findByRole('list', { name: 'Games where it is your turn' });
    // The games are shown, and whether there are challenges too is not known: no number yet.
    expect(tab('Needs you')).toHaveTextContent('Needs you…');
    expect(gameApi.listChallenges).not.toHaveBeenCalled();

    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, legacyStarts: 'refused' } });
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([incoming(1)]));
    await refresh();
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you2'));
  });

  it('counts from games alone on a backend without challenges: that is an answer, not something missing', async () => {
    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 1, challenges: false, legacyStarts: 'allowed' } });
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true)] });
    render(<App />);
    await waitFor(() => expect(tab('Needs you')).toHaveTextContent('Needs you1'));
    expect(gameApi.listChallenges).not.toHaveBeenCalled();
  });

  it('says the lists may be incomplete when the backend sent as many games as it ever sends', async () => {
    const many = Array.from({ length: GAMES_LIMIT }, (_, i) => game(i + 1, i % 2 === 0));
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: many });
    await lobby();
    expect(await screen.findByText(/These are your 200 most recently active games\. Older games, also ones still going, may be missing/)).toBeInTheDocument();
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: many.slice(1) });
    await refresh();
    await waitFor(() => expect(screen.queryByText(/most recently active games/)).not.toBeInTheDocument());
  });
});

describe('long lists', () => {
  it('opens a few games first and the rest on request, with focus on the first one revealed', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: Array.from({ length: 18 }, (_, i) => game(i + 1, true)) });
    const user = await lobby();
    const links = () => within(screen.getByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
    await waitFor(() => expect(links()).toHaveLength(5));
    expect(screen.getByRole('heading', { name: 'Your turn (18)' })).toBeInTheDocument(); // the heading counts them all
    expect(tab('Needs you')).toHaveTextContent('Needs you18');

    await user.click(screen.getByRole('button', { name: 'Show 10 more games' }));
    expect(links()).toHaveLength(15);
    expect(links()[5]).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Show 3 more games' }));
    expect(links()).toHaveLength(18);
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).not.toBeInTheDocument();

    // Still open after a refresh, and after looking at another view.
    await refresh();
    await user.click(tab('Finished'));
    await user.click(tab('Needs you'));
    expect(links()).toHaveLength(18);
  });

  it('opens challenges three at a time at first, every one reachable', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists(Array.from({ length: 5 }, (_, i) => incoming(i + 1))));
    const user = await lobby();
    const cards = () => within(screen.getByRole('list', { name: 'Challenges to answer' })).getAllByRole('listitem');
    await waitFor(() => expect(cards()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Show 2 more challenges' }));
    expect(cards().map((c) => c.querySelector('.challenge-title')?.textContent)).toEqual([1, 2, 3, 4, 5].map((n) => `Host ${n} challenges you to Chess`));
  });
});

describe('what survives looking at another view', () => {
  it('keeps a half-written decline reason, and an answer that could not be confirmed', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue(lists([incoming(1), incoming(2)]));
    vi.spyOn(gameApi, 'acceptChallenge').mockRejectedValue(new NetworkError('lost'));
    const user = await lobby();
    const cards = () => within(screen.getByRole('list', { name: 'Challenges to answer' })).getAllByRole('listitem');
    await waitFor(() => expect(cards()).toHaveLength(2));
    await user.click(within(cards()[0]).getByRole('button', { name: 'Decline…' }));
    await user.click(within(cards()[0]).getByRole('radio', { name: 'Write a short reason' }));
    await user.type(within(cards()[0]).getByLabelText(/^Your reason, as plain text/), 'Not this week');
    await user.click(within(cards()[1]).getByRole('button', { name: 'Accept' }));
    expect(await within(cards()[1]).findByRole('alert')).toHaveTextContent('Couldn’t confirm that you accepted');

    await user.click(tab('Waiting'));
    await refresh();
    await user.click(tab('Needs you'));
    expect(within(cards()[0]).getByLabelText(/^Your reason, as plain text/)).toHaveValue('Not this week');
    expect(within(cards()[1]).getByRole('alert')).toHaveTextContent('Couldn’t confirm that you accepted');
  });

  it('shows a notice above every view, one line with its reason on request, until it is dismissed', async () => {
    vi.mocked(gameApi.listNotices).mockResolvedValue({ notices: [declined] });
    const acknowledge = vi.spyOn(gameApi, 'acknowledgeNotice').mockResolvedValue({ acknowledged: true });
    const user = await lobby();
    const news = await screen.findByRole('list', { name: 'News about your challenges' });
    expect(within(news).getByText('Harald declined the Chess challenge')).toBeInTheDocument();
    for (const name of ['Waiting', 'Finished', 'Needs you'] as const) {
      await user.click(tab(name));
      expect(screen.getByRole('list', { name: 'News about your challenges' })).toHaveTextContent('Harald declined the Chess challenge');
    }
    // The whole notice, reason included, is there to open; looking at it dismisses nothing.
    expect(news).toHaveTextContent('Harald declined the Chess challenge: “Back on Sunday” It is cancelled for everyone; no game was started.');
    fireEvent.click(within(news).getByText('Harald declined the Chess challenge'));
    expect(acknowledge).not.toHaveBeenCalled();
    await user.click(within(news).getByRole('button', { name: 'Dismiss' }));
    expect(acknowledge).toHaveBeenCalledWith(ME.credential, declined.id);
  });
});

describe('focus', () => {
  it('goes to the view when a refresh removes the game that had it, and is left alone otherwise', async () => {
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true), game(2, true)] });
    await lobby();
    const links = () => within(screen.getByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
    await waitFor(() => expect(links()).toHaveLength(2));
    links()[1].focus();

    // Nothing about that game changed: focus stays where it was.
    await refresh();
    expect(links()[1]).toHaveFocus();

    // That game is no longer the player's to move in.
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [game(1, true), game(2, false)] });
    await refresh();
    await waitFor(() => expect(links()).toHaveLength(1));
    expect(screen.getByRole('tabpanel')).toHaveFocus();
    expect(selected()).toBe(tab('Needs you'));
  });

  it('opens Start a game and Invite a friend in place of the lists, and comes back to where the player was (#157)', async () => {
    vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
    vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
    const user = await lobby();
    await user.click(tab('Waiting'));
    const start = screen.getByRole('button', { name: 'Start a game' });
    await user.click(start);
    expect(screen.getByRole('heading', { name: 'Start a game' })).toHaveFocus();
    // The lists are out of sight, not gone: nothing about them is in the address, and they come back as they were.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('');
    await user.click(screen.getByRole('button', { name: 'Your games' }));
    expect(start).toHaveFocus();
    expect(selected()).toBe(tab('Waiting'));

    const invite = screen.getByRole('button', { name: 'Invite a friend' });
    await user.click(invite);
    expect(screen.getByRole('heading', { name: 'Invite a friend' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(invite).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Got an invitation link?' }));
    expect(screen.getByLabelText('Paste an invitation link')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Got an invitation link?' })).toHaveFocus();
  });
});

describe('a player with nothing yet', () => {
  it('is told what to do first, with both ways to begin in sight', async () => {
    await lobby();
    expect(await screen.findByText(/Nothing needs you\. You have no games yet:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Start a game/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Invite a friend/ })).toBeInTheDocument();
    expect(tab('Needs you')).toHaveTextContent('Needs you0');
    expect(tab('Needs you')).not.toHaveClass('tab-attention');
  });
});
