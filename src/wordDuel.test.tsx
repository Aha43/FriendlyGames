// Word duel in the flows every game shares (#177): Start a game, challenges, Your games, the
// finished list, and what deleting a profile says. The duel's own page is tested in
// pages/WordDuelPage.test.tsx. Game views come from the server's own adapter (test/duelGame.ts).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, gameApi, NetworkError, type Challenge, type DuelHistoryEntry, type Notice, type ProfileDeletion } from './shared/gameApi';
import { finishedCount, needsYou, splitOngoing } from './shared/lobbyLists';
import { impactLines } from './shared/profileDeletion';
import { describeIntent, sameIntent, type StartIntent } from './shared/requests';
import { challengeGame, noticeHeadline, setup } from './shared/challenges';
import { duel, DUEL_ID, LOCKED, WRONG, type Play } from './test/duelGame';

const CREDENTIAL = 'C'.repeat(43);
const TOKEN = 'T'.repeat(43);
const ME = { playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL };
const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald', sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T10:00:00Z' };
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
const guesses = (seat: 0 | 1, words: string[]): Play[] => words.map((word) => ['guess', seat, word]);

const contract = (wordDuel: boolean | undefined) => ({
  contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, ...(wordDuel === undefined ? {} : { wordDuel }), legacyStarts: 'refused' as const },
});
function duelChallenge(overrides: Partial<Challenge> = {}): Challenge {
  return {
    id: 'ch-duel',
    type: 'wordduel',
    mode: null,
    language: 'no',
    state: 'pending',
    revision: 0,
    createdAt: '2026-12-20T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z',
    rematchOf: null,
    host: { id: HARALD.id, displayName: 'Harald' },
    seats: [
      { position: 0, seat: 'p1', player: { id: HARALD.id, displayName: 'Harald' }, response: 'host' },
      { position: 1, seat: 'p2', player: { id: ME.playerId, displayName: 'Arne' }, response: 'pending' },
    ],
    yourResponse: 'pending',
    awaiting: 1,
    gameId: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  localStorage.setItem('friendlygames.identity', JSON.stringify(ME));
  vi.mocked(gameApi.contract).mockResolvedValue(contract(true));
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [], tables: [], duels: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [HARALD] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue({ incoming: [], outgoing: [], limit: 20 });
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function lobby() {
  render(<App />);
  await screen.findByRole('tab', { name: /^Needs you/ });
  await waitFor(() => expect(gameApi.listChallenges).toHaveBeenCalled());
  return userEvent.setup();
}
type User = ReturnType<typeof userEvent.setup>;
const openStart = async (user: User) => {
  await user.click(screen.getByRole('button', { name: 'Start a game' }));
  await screen.findByRole('group', { name: 'Play with' });
};
const families = () => within(screen.getByRole('group', { name: 'Game' })).getAllByRole('radio').map((radio) => radio.getAttribute('aria-label'));
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });

describe('Start a game: Word duel', () => {
  it('is one more card, with its language as the one choice, Norwegian first, and nobody chosen', async () => {
    const user = await lobby();
    await openStart(user);
    expect(families()).toEqual(['Chess', 'Yatzy', 'Word duel']);
    expect(screen.getByRole('radio', { name: 'Word duel' })).toHaveAccessibleDescription('2 players Set a secret word for each other.');
    // Chess is still where the view opens.
    expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Word duel' }));

    const language = within(screen.getByRole('group', { name: 'Language' }));
    expect(language.getAllByRole('radio').map((radio) => radio.getAttribute('aria-label'))).toEqual(['Norwegian', 'English']);
    expect(language.getByRole('radio', { name: 'Norwegian' })).toBeChecked();
    expect(language.getByRole('radio', { name: 'Norwegian' })).toHaveAccessibleDescription('A–Z and Æ, Ø, Å Words and guesses in Norwegian.');
    // What it is, that no dictionary checks the words, and that nothing starts until the friend accepts.
    expect(screen.getByText(/You each choose a secret five-letter word for the other to find/)).toBeInTheDocument();
    expect(screen.getByText(/No list of words is checked.*Both words and every guess are in Norwegian\. Nothing starts until your friend accepts/)).toBeInTheDocument();
    // Nobody is chosen for the player, and nothing can be sent yet.
    for (const radio of within(screen.getByRole('group', { name: 'Play with' })).getAllByRole('radio')) expect(radio).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
    // No one-device version of this game is offered.
    expect(screen.queryByText(/Sitting together\?/)).not.toBeInTheDocument();
    expect(screen.getByText(/Word duel is played each on your own device/)).toBeInTheDocument();
  });

  it('sends the type, the language and the friend, by name or by a link, and nothing starts', async () => {
    const user = await lobby();
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue({ challenge: duelChallenge({ id: 'ch-1' }), link: null, duplicate: false });
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Word duel' }));
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    expect(screen.getByText('A Word duel in Norwegian with Harald. It starts when Harald accepts your challenge; then you each choose a word for the other.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, UUID, { type: 'wordduel', language: 'no', friendPlayerId: HARALD.id });
    expect(await screen.findByText(/Challenge sent to Harald\. The Word duel starts when Harald accepts.*Then you each choose your word\./)).toBeInTheDocument();
    expect(screen.queryByText(/You play White/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to the table' })).not.toBeInTheDocument();

    // Another one, in English, to someone new: a link to send by hand.
    create.mockResolvedValue({ challenge: duelChallenge({ id: 'ch-2', language: 'en' }), link: { token: TOKEN }, duplicate: false });
    await user.click(screen.getByRole('button', { name: 'Start another' }));
    await user.click(screen.getByRole('radio', { name: 'Word duel' }));
    await user.click(screen.getByRole('radio', { name: 'English' }));
    await user.click(screen.getByRole('radio', { name: 'Invite someone new' }));
    await user.type(screen.getByLabelText('Friend’s email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Create challenge link' }));
    expect(create).toHaveBeenLastCalledWith(CREDENTIAL, UUID, { type: 'wordduel', language: 'en', friendEmail: 'new@example.test' });
    expect(await screen.findByText(/Your Word duel challenge is ready\. The game starts when your friend accepts\. Until/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /link/i })).toHaveValue(`${window.location.origin}${window.location.pathname}#/challenge/${TOKEN}`);
  });

  it('keeps an unanswered start as it was asked, language and all: trying again is that request, and another language is not', async () => {
    const user = await lobby();
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValueOnce(new NetworkError('Could not reach the game server.'));
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Word duel' }));
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    const asked = within(await screen.findByLabelText('What you asked for'));
    expect(asked.getByText('Word duel')).toBeInTheDocument();
    expect(asked.getByText('Language').nextElementSibling).toHaveTextContent('Norwegian');
    // The form is not there to change the language with: only this request, again or given up.
    expect(screen.queryByRole('group', { name: 'Language' })).not.toBeInTheDocument();
    create.mockResolvedValue({ challenge: duelChallenge(), link: null, duplicate: true });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(create.mock.calls[0][2]).toEqual({ type: 'wordduel', language: 'no', friendPlayerId: HARALD.id });
  });

  it('counts another language as another request, and says a start in words', () => {
    const no: StartIntent = { game: 'wordduel', language: 'no', with: { kind: 'player', id: HARALD.id, name: 'Harald' } };
    expect(sameIntent(no, { ...no })).toBe(true);
    expect(sameIntent(no, { ...no, language: 'en' })).toBe(false);
    expect(sameIntent(no, { game: 'chess', with: no.with })).toBe(false);
    expect(sameIntent(no, { ...no, with: { kind: 'email', email: 'new@example.test' } })).toBe(false);
    expect(describeIntent(no)).toBe('Word duel (Norwegian) with Harald');
    expect(describeIntent({ game: 'wordduel', language: 'en', with: { kind: 'email', email: 'new@example.test' } })).toBe('Word duel (English) with a friend you invite by link');
  });
});

describe('a backend that does not know Word duel', () => {
  it.each([
    ['says nothing about it (before #176)', contract(undefined)],
    ['says it does not', contract(false)],
  ])('%s: the game is not listed, and the others are as before', async (_, answer) => {
    vi.mocked(gameApi.contract).mockResolvedValue(answer);
    const user = await lobby();
    await openStart(user);
    expect(families()).toEqual(['Chess', 'Yatzy']);
    expect(screen.queryByText(/Word duel/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sitting together\?/)).toBeInTheDocument();
  });

  it('from before challenges does not list it either', async () => {
    vi.mocked(gameApi.contract).mockRejectedValue(new ApiError(404, 'not_found', 'No such route.'));
    render(<App />);
    const user = userEvent.setup();
    await screen.findByRole('tab', { name: /^Needs you/ });
    await openStart(user);
    expect(families()).toEqual(['Chess', 'Yatzy']);
  });

  it('that stops knowing it between the card and the request: nothing is started, and the refusal says why', async () => {
    const user = await lobby();
    vi.spyOn(gameApi, 'createChallenge').mockRejectedValue(new ApiError(400, 'unsupported_game_type', 'Unknown game type.'));
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Word duel' }));
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    expect(await screen.findByText('Word duel isn’t available on the game server yet, so nothing was started. Try again later.')).toBeInTheDocument();
  });

  it('still sends the type’s name with every request, so duels that exist are shown', async () => {
    vi.mocked(gameApi.contract).mockResolvedValue(contract(false));
    vi.mocked(gameApi.listGames).mockResolvedValue({ games: [duel(LOCKED)] });
    await lobby();
    expect(await screen.findByRole('link', { name: /vs Harald.*Your guess · 6 left/ })).toBeInTheDocument();
  });
});

describe('a challenge to a Word duel', () => {
  it('names the game and its language wherever it is shown, and what the game will be', () => {
    const incoming = duelChallenge();
    expect(challengeGame(incoming)).toBe('Word duel (Norwegian)');
    expect(challengeGame(duelChallenge({ language: 'en' }))).toBe('Word duel (English)');
    expect(setup(incoming, ME.playerId)).toBe('Two players. You each choose a secret five-letter word for the other to find, then guess in your own time.');
    const notice: Notice = { id: 'n1', kind: 'challenge_declined', createdAt: '2026-12-20T10:00:00Z', challengeId: 'ch', type: 'wordduel', mode: null, language: 'no', actor: { displayName: 'Harald' }, reason: null };
    expect(noticeHeadline(notice)).toBe('Harald declined the Word duel (Norwegian) challenge');
  });

  it('waits under Needs you to be answered, and accepting it opens the new game for choosing a word', async () => {
    vi.mocked(gameApi.listChallenges).mockResolvedValue({ incoming: [duelChallenge()], outgoing: [], limit: 20 });
    const fresh = duel([], 'p2', 'no');
    const accept = vi.spyOn(gameApi, 'acceptChallenge').mockResolvedValue({ challenge: duelChallenge({ state: 'started', gameId: DUEL_ID }), game: fresh });
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: fresh });
    const user = await lobby();
    const card = within(await screen.findByRole('list', { name: 'Challenges to answer' }));
    expect(card.getByText('Harald challenges you to Word duel (Norwegian)')).toBeInTheDocument();
    expect(card.getByText(/Two players\. You each choose a secret five-letter word/)).toBeInTheDocument();
    expect(card.queryByText(/White|Black|Turn order/)).not.toBeInTheDocument();
    await user.click(card.getByRole('button', { name: 'Accept' }));
    expect(accept).toHaveBeenCalledWith(CREDENTIAL, 'ch-duel');
    // The duel's own page, in setup: nothing was chosen for the player.
    expect(await screen.findByRole('region', { name: 'Word duel with Arne' })).toBeInTheDocument();
    expect(screen.getByLabelText('Your word for Arne')).toHaveValue('');
  });

  it('by a link says who asks, the game and the language before anything is accepted', async () => {
    vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue({ challenge: { host: { displayName: 'Harald' }, type: 'wordduel', language: 'en', state: 'open' } });
    window.location.hash = `#/challenge/${TOKEN}`;
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Harald challenges you to Word duel (English)' })).toBeInTheDocument();
    expect(screen.getByText(/You each choose a secret five-letter word for the other to find, then guess in your own time\. The game starts only if you accept/)).toBeInTheDocument();
    expect(screen.queryByText(/plays White/)).not.toBeInTheDocument();
  });
});

describe('Your games with Word duels', () => {
  it('needs the player while they have a word to lock or a guess to make, and both players at once', () => {
    const cases: [string, Play[], boolean, boolean][] = [
      ['nothing locked', [], true, true],
      ['one word locked', [['word', 0, 'PLANT']], false, true],
      ['both locked', LOCKED, true, true],
      ['one has finished', [...LOCKED, ...guesses(0, ['CRANE'])], false, true],
      ['over', [...LOCKED, ['resign', 0]], false, false],
    ];
    for (const [what, script, first, second] of cases) {
      expect([needsYou(duel(script, 'p1')), needsYou(duel(script, 'p2'))], what).toEqual([first, second]);
    }
    const games = [duel([], 'p1'), duel([['word', 0, 'PLANT']], 'p1', 'en', { id: 'locked' }), duel([...LOCKED, ['resign', 0]], 'p1', 'en', { id: 'over' })];
    const { yours, theirs } = splitOngoing(games);
    expect([yours.map((g) => g.id), theirs.map((g) => g.id)]).toEqual([[DUEL_ID], ['locked']]);
    // A duel in a version this site cannot read is in neither list.
    expect(splitOngoing([duel([], 'p1', 'en', { schemaVersion: 2 })])).toEqual({ yours: [], theirs: [] });
  });

  it('lists a duel where it belongs, with what it waits for and never anything of the other board', async () => {
    const ids = ['a', 'b', 'c', 'd'].map((x) => `${x.repeat(8)}-2222-3333-4444-555555555555`);
    vi.mocked(gameApi.listGames).mockResolvedValue({
      games: [
        duel([], 'p1', 'no', { id: ids[0] }),
        duel([...LOCKED, ...guesses(0, ['SLOTH']), ...guesses(1, ['BRICK', 'JUMPY', 'VIXEN'])], 'p1', 'en', { id: ids[1] }),
        duel([['word', 0, 'PLANT']], 'p1', 'en', { id: ids[2] }),
        duel([...LOCKED, ...guesses(0, WRONG), ...guesses(1, ['BRICK'])], 'p1', 'en', { id: ids[3] }),
      ],
    });
    const user = await lobby();
    const yours = within(await screen.findByRole('list', { name: 'Games where it is your turn' })).getAllByRole('link');
    expect(yours.map((link) => link.textContent)).toEqual([
      'vs HaraldChoose your wordWord duel · Norwegian · No word yet',
      'vs HaraldYour guess · 5 leftWord duel · English · 1 of 6 guesses used',
    ]);
    expect(tab('Needs you')).toHaveAccessibleName(/2 games/);
    await user.click(tab('Waiting'));
    const theirs = within(screen.getByRole('list', { name: 'Games waiting for someone else' })).getAllByRole('link');
    expect(theirs.map((link) => link.textContent)).toEqual([
      'vs HaraldWord locked—waiting for your opponentWord duel · English · Your word is locked',
      'vs HaraldYou have finished—waiting for your opponentWord duel · English · 6 of 6 guesses used',
    ]);
    expect(yours[0]).toHaveAttribute('href', `#/game/${ids[0]}`);
    // Harald's guesses, their number and his word are nowhere.
    expect(document.body.textContent).not.toMatch(/BRICK|JUMPY|VIXEN|CRANE/);
  });

  it('keeps finished duels as their own list: one line a duel, no result told apart from a draw and out of every tally', async () => {
    const entry: DuelHistoryEntry = {
      gameType: 'wordduel',
      opponent: { id: HARALD.id, displayName: 'Harald' },
      wins: 1,
      draws: 1,
      losses: 1,
      noResult: 1,
      games: [
        { id: 'd1', finishedAt: '2026-12-20T12:00:00Z', outcome: 'win', termination: 'duel-complete', yourSeat: 'p1', moveCount: 3 },
        { id: 'd2', finishedAt: '2026-12-19T12:00:00Z', outcome: 'none', termination: 'left-setup', yourSeat: 'p2', moveCount: 0 },
        { id: 'd3', finishedAt: '2026-12-18T12:00:00Z', outcome: 'draw', termination: 'duel-complete', yourSeat: 'p1', moveCount: 6 },
        { id: 'd4', finishedAt: '2026-12-17T12:00:00Z', outcome: 'loss', termination: 'resignation', yourSeat: 'p1', moveCount: 1 },
      ],
    };
    expect(finishedCount([], [], [entry])).toBe(4);
    vi.mocked(gameApi.history).mockResolvedValue({
      history: [{ gameType: 'chess', opponent: { id: HARALD.id, displayName: 'Harald' }, wins: 1, draws: 0, losses: 0, games: [{ id: 'c1', finishedAt: '2026-12-01T12:00:00Z', outcome: 'win', termination: 'checkmate', yourSeat: 'white', moveCount: 30 }] }],
      tables: [],
      duels: [entry],
    });
    const user = await lobby();
    await user.click(tab('Finished'));
    expect(tab('Finished')).toHaveAccessibleName(/5 games/);
    expect(await screen.findByRole('heading', { name: 'Word duels (4)' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Word duel results by opponent' })).getByRole('listitem')).toHaveTextContent('Harald: 1 win, 1 draw, 1 loss · 1 game with no result, not counted');
    const lines = within(screen.getByRole('list', { name: 'Finished Word duels' })).getAllByRole('link');
    expect(lines.map((link) => [link.getAttribute('href'), link.textContent])).toEqual([
      ['#/game/d1', '20 Dec 2026vs HaraldWonYou made 3 guesses'],
      ['#/game/d2', '19 Dec 2026vs HaraldNo resultEnded before both words were locked · not counted'],
      ['#/game/d3', '18 Dec 2026vs HaraldDrawYou made 6 guesses'],
      ['#/game/d4', '17 Dec 2026vs HaraldLostYou resigned'],
    ]);
    // The chess tally is its own, and holds no duel.
    const chess = screen.getAllByRole('list').find((list) => list.getAttribute('aria-label') !== 'Finished Word duels' && list.textContent?.includes('checkmate'));
    expect(chess?.textContent ?? '').not.toMatch(/Word duel|No result/);
  });

  it('opens a duel on its own page from its address', async () => {
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: duel(LOCKED) });
    window.location.hash = `#/game/${DUEL_ID}`;
    render(<App />);
    expect(await screen.findByRole('region', { name: 'Word duel with Harald' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Letters' })).toBeInTheDocument();
    await act(async () => {});
  });
});

describe('deleting a profile during a Word duel', () => {
  const impact = (endsDuels: ProfileDeletion['impact']['endsDuels']): ProfileDeletion['impact'] => ({
    resigns: [],
    leavesTables: [],
    cancelsWaitingGames: [],
    cancelsChallenges: [{ challengeId: 'c', type: 'wordduel', role: 'host', told: [{ displayName: 'Harald' }] }],
    endsDuels,
    keeps: { finishedGames: 0 },
    removes: { connections: 0, friendInvitations: 0, devices: 1 },
  });

  it('says what happens to each by its phase: no result before both words are locked, a forfeit after', () => {
    expect(
      impactLines(
        impact([
          { gameId: 'a', type: 'wordduel', language: 'no', opponent: { displayName: 'Harald' }, effect: 'no_result' },
          { gameId: 'b', type: 'wordduel', language: 'en', opponent: { displayName: 'Ingrid' }, effect: 'forfeit' },
          { gameId: 'c', type: 'wordduel', language: 'en', opponent: null, effect: 'forfeit' },
        ]),
      ),
    ).toEqual([
      'Your Word duel with Harald ends with no result: the words are not both locked yet, so nobody wins and no word is shown.',
      'You resign your Word duel with Ingrid: Ingrid wins, and both words and boards are shown to Ingrid.',
      'You resign your Word duel with your opponent: your opponent wins, and both words and boards are shown to your opponent.',
      'Your Word duel challenge is cancelled. Harald is told.',
    ]);
  });

  it('says nothing of duels to a backend that sends none', () => {
    expect(impactLines(impact(undefined))).toEqual(['Your Word duel challenge is cancelled. Harald is told.']);
  });
});
