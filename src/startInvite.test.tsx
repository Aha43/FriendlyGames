// Start a game and Invite a friend as views in place of the lists (#157), and what becomes of a
// request when its view is closed, the player goes elsewhere, or another player enters. The
// coordinator's own rules are tested in shared/requests.test.ts; the backend is mocked.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, gameApi, NetworkError, type Challenge, type PendingFriendInvitation } from './shared/gameApi';

const CREDENTIAL = 'C'.repeat(43);
const TOKEN = 'F'.repeat(43);
const NEW_TOKEN = 'N'.repeat(43);
const ME = { playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL };
const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald', sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T10:00:00Z' };
const INGRID = { id: '00000000-0000-4000-8000-00000000000b', displayName: 'Ingrid', sharedGames: 0, lastSharedGameUpdatedAt: null };
const GAME_ID = '11111111-2222-4333-8444-555555555555';
const friendLink = (token: string) => `${window.location.origin}${window.location.pathname}#/friend/${token}`;
const waiting = (n: number): PendingFriendInvitation => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  createdAt: '2026-12-15T10:00:00Z',
  expiresAt: '2027-01-14T10:00:00Z',
});
const sent = (over: Partial<Challenge> = {}, token: string | null = null) => ({
  challenge: { id: 'ch-1', state: 'pending', gameId: null, ...over } as Challenge,
  link: token ? { token } : null,
  duplicate: false,
});
type Sent = ReturnType<typeof sent>;

/** A call whose answer comes when the test says so. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve: (value: T) => act(async () => resolve(value)), reject: (reason: unknown) => act(async () => reject(reason)) };
}

const consoleCalls: unknown[][] = [];
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  consoleCalls.length = 0;
  localStorage.setItem('friendlygames.identity', JSON.stringify(ME));
  vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, yatzyResignation: true, legacyStarts: 'refused' } });
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [HARALD, INGRID] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue({ incoming: [], outgoing: [], limit: 20 });
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void consoleCalls.push(args));
  }
});
afterEach(() => {
  // Nothing of a request is written anywhere: no link, no email, in logs, the address or storage.
  for (const secret of [CREDENTIAL, TOKEN, NEW_TOKEN, 'new@example.test']) expect(JSON.stringify(consoleCalls)).not.toContain(secret);
  for (const secret of [TOKEN, NEW_TOKEN, 'new@example.test']) {
    expect(JSON.stringify({ ...localStorage })).not.toContain(secret);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(secret);
  }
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
const challengeHarald = async (user: User) => {
  await openStart(user);
  await user.click(screen.getByRole('radio', { name: 'Harald' }));
  await user.click(screen.getByRole('button', { name: 'Send challenge' }));
};
/** Leave Your games for another page, and come back: the lists are loaded anew, the page is not. */
const goTo = (hash: string) =>
  act(async () => {
    window.location.hash = hash;
  });
const leave = () => goTo('#/local');
const comeBack = async () => {
  await goTo('#/');
  await screen.findByRole('tab', { name: /^Needs you/ });
};
const closeButton = () => screen.getByRole('button', { name: 'Your games' });

describe('Start a game', () => {
  it('offers the game first and then its one choice, each saying what it is, before anything is chosen or sent (#163)', async () => {
    const user = await lobby();
    await openStart(user);
    const names = (group: string) => within(screen.getByRole('group', { name: group })).getAllByRole('radio').map((radio) => radio.getAttribute('aria-label'));
    // Two families and nothing else: no game that cannot be played yet.
    expect(names('Game')).toEqual(['Chess', 'Yatzy']);
    expect(screen.getByRole('radio', { name: 'Chess' })).toHaveAccessibleDescription('2 players Standard or Fischer Random.');
    expect(screen.getByRole('radio', { name: 'Yatzy' })).toHaveAccessibleDescription('2 to 4 players Five dice. The server throws them.');
    expect(screen.queryByText(/Maxi/)).not.toBeInTheDocument();

    // Chess, as before, is where the view starts; its variants are the two chess types.
    expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
    expect(names('Variant')).toEqual(['Standard', 'Fischer Random (Chess960)']);
    expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Standard' })).toHaveAccessibleDescription('The usual start Classic chess.');
    expect(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' })).toHaveAccessibleDescription(
      'Shuffled back row Also called Chess960. Same rules, a new start each game.',
    );
    expect(screen.queryByRole('group', { name: 'Order' })).not.toBeInTheDocument();
    // Nobody is chosen for the player, and nothing can be sent yet.
    for (const radio of within(screen.getByRole('group', { name: 'Play with' })).getAllByRole('radio')) expect(radio).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Send challenge' })).toBeDisabled();

    // Yatzy has an order instead of a variant, and seats instead of one opponent.
    await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    expect(names('Order')).toEqual(['Forced', 'Free']);
    expect(screen.getByRole('radio', { name: 'Forced' })).toBeChecked();
    expect(screen.queryByRole('group', { name: 'Variant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Play with' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send Yatzy challenge' })).toBeDisabled();
    // Playing at one screen is named as its own thing.
    expect(screen.getByText(/Sitting together\?/)).toHaveTextContent('Play on one device is separate');
    expect(within(screen.getByText(/Sitting together\?/)).getByRole('link', { name: 'Play on one device' })).toHaveAttribute('href', '#/local');
  });

  it('sends the stored type and mode for every choice there is: chess, chess960, and yatzy forced and free', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sent());
    const user = await lobby();
    await openStart(user);
    const another = () => user.click(screen.getByRole('button', { name: 'Start another' }));

    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await another();
    await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await another();
    for (const order of ['Forced', 'Free']) {
      await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
      await user.click(screen.getByRole('radio', { name: order }));
      await user.click(screen.getByRole('checkbox', { name: 'Ingrid' }));
      await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Send Yatzy challenge' }));
      await another();
    }

    expect(create.mock.calls.map((call) => call[2])).toEqual([
      { type: 'chess', friendPlayerId: HARALD.id },
      { type: 'chess960', friendPlayerId: HARALD.id },
      { type: 'yatzy', mode: 'forced', friendPlayerIds: [INGRID.id, HARALD.id] },
      { type: 'yatzy', mode: 'free', friendPlayerIds: [INGRID.id, HARALD.id] },
    ]);
    expect(new Set(create.mock.calls.map((call) => call[1])).size).toBe(4);
  });

  it('keeps each family as it was left while the other is looked at: the variant, the order, and the guests in their order', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sent());
    const user = await lobby();
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
    await user.click(screen.getByRole('radio', { name: 'Ingrid' }));
    await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    await user.click(screen.getByRole('radio', { name: 'Free' }));
    await user.click(screen.getByRole('checkbox', { name: 'Ingrid' }));
    await user.click(screen.getByRole('checkbox', { name: 'Harald' }));

    await user.click(screen.getByRole('radio', { name: 'Chess' }));
    expect(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Ingrid' })).toBeChecked();
    expect(create).not.toHaveBeenCalled(); // looking is not sending
    await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    expect(screen.getByRole('radio', { name: 'Free' })).toBeChecked();
    expect(within(screen.getByRole('list', { name: 'Turn order' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['You (host)', 'Ingrid', 'Harald']);
    await user.click(screen.getByRole('button', { name: 'Send Yatzy challenge' }));
    expect(create).toHaveBeenCalledWith(CREDENTIAL, expect.any(String), { type: 'yatzy', mode: 'free', friendPlayerIds: [INGRID.id, HARALD.id] });
  });

  it('chooses family and variant from the keyboard, and Enter sends once somebody is picked', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sent());
    const user = await lobby();
    await openStart(user);
    // Arrow keys move within one choice; they never spill from the game into its variant.
    screen.getByRole('radio', { name: 'Chess' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Yatzy' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Forced' })).toBeChecked();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
    screen.getByRole('radio', { name: 'Standard' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
    expect(screen.getByText(/one of 960 arrangements/)).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(create).not.toHaveBeenCalled(); // nobody picked: nothing to send
    screen.getByRole('radio', { name: 'Ingrid' }).focus();
    await user.keyboard(' {Enter}');
    expect(create).toHaveBeenCalledWith(CREDENTIAL, expect.any(String), { type: 'chess960', friendPlayerId: INGRID.id });
  });

  it('says where a sent challenge is, and goes back to the lists or on to another', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sent());
    const user = await lobby();
    const looked = vi.mocked(gameApi.listChallenges).mock.calls.length;
    await challengeHarald(user);
    const said = await screen.findByText(/Challenge sent to Harald\./);
    expect(said).toHaveAttribute('role', 'status');
    expect(said).toHaveTextContent('Challenge sent to Harald. The Chess game starts when Harald accepts; until then you’ll find it under Waiting. You play White.');
    expect(window.location.hash).toBe('');
    // The lists behind the view were read again, so Waiting has it when the player gets there.
    await waitFor(() => expect(vi.mocked(gameApi.listChallenges).mock.calls.length).toBeGreaterThan(looked));

    await user.click(screen.getByRole('button', { name: 'Start another' }));
    for (const radio of within(screen.getByRole('group', { name: 'Play with' })).getAllByRole('radio')) expect(radio).not.toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await screen.findByText(/Challenge sent to Harald\./);
    expect(create.mock.calls[1][1]).not.toBe(create.mock.calls[0][1]); // another challenge is another request

    await user.click(screen.getByRole('button', { name: 'Back to Your games' }));
    expect(screen.getByRole('button', { name: 'Start a game' })).toHaveFocus();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.queryByText(/Challenge sent/)).not.toBeInTheDocument(); // seen: it is not repeated on the lists
    await openStart(user);
    expect(screen.getByRole('button', { name: 'Send challenge' })).toBeDisabled(); // and the view opens fresh
  });

  it('keeps a challenge link in the view, and says it is under Waiting too', async () => {
    vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sent({}, TOKEN));
    const user = await lobby();
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Invite someone new' }));
    await user.type(screen.getByLabelText('Friend’s email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Create challenge link' }));
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(`${window.location.origin}${window.location.pathname}#/challenge/${TOKEN}`);
    expect(screen.getByText(/Your Chess challenge is ready\./)).toHaveTextContent('Until then you’ll find it, and this link, under Waiting.');
    // This test's link is the one kind this browser has always saved, to show it under Waiting.
    localStorage.clear();
  });
});

describe('an answer that comes when Start a game is not open', () => {
  it('is waited for where the player left it: no second start, and no way to lose it by leaving', async () => {
    const answer = held<Sent>();
    const create = vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);
    const user = await lobby();
    await challengeHarald(user);
    expect(closeButton()).toBeDisabled();

    // The browser's Back is not held. Coming back, the request is still the one on its way.
    await leave();
    await comeBack();
    expect(screen.getByText('Sending: Chess with Harald…').closest('[role="status"]')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameChessVariantStandardWithHarald');
    expect(screen.queryByRole('button', { name: 'Send challenge' })).not.toBeInTheDocument();
    expect(closeButton()).toBeDisabled();

    await answer.resolve(sent());
    expect(await screen.findByText(/Challenge sent to Harald\./)).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a challenge sent while the player was elsewhere is said on the lists, once, and moves them nowhere', async () => {
    const answer = held<Sent>();
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);
    const user = await lobby();
    await challengeHarald(user);
    await leave();
    await answer.resolve(sent());
    expect(window.location.hash).toBe('#/local');

    await comeBack();
    const strip = screen.getByText('Chess with Harald: your challenge is sent. It is under Waiting.').closest('div')!;
    expect(strip).toHaveAttribute('role', 'status');
    await user.click(within(strip).getByRole('button', { name: 'Open it' }));
    expect(screen.getByText(/Challenge sent to Harald\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to Your games' }));
    expect(screen.queryByText(/your challenge is sent/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a game' })).toHaveFocus(); // what opened it is gone
  });

  it('a game that started meanwhile is offered, never opened for them', async () => {
    const answer = held<Sent>();
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);
    const user = await lobby();
    await challengeHarald(user);
    await leave();
    await answer.resolve(sent({ state: 'started', gameId: GAME_ID }));
    expect(window.location.hash).toBe('#/local');
    await comeBack();
    expect(window.location.hash).toBe('#/');
    await user.click(within(screen.getByText('Chess with Harald has started.').closest('div')!).getByRole('button', { name: 'Open it' }));
    expect(screen.getByRole('link', { name: 'Go to the table' })).toHaveAttribute('href', `#/game/${GAME_ID}`);
  });

  it('an answer that never came is said on the lists, and trying again from there is the same request', async () => {
    const answer = held<Sent>();
    const create = vi.spyOn(gameApi, 'createChallenge').mockReturnValueOnce(answer.promise).mockResolvedValue(sent());
    const user = await lobby();
    await challengeHarald(user);
    await leave();
    await answer.reject(new NetworkError('lost'));
    await comeBack();

    const strip = screen.getByText('Your request to start Chess with Harald couldn’t be confirmed. It may or may not have been sent.').closest('div')!;
    expect(strip).toHaveAttribute('role', 'alert');
    await user.click(within(strip).getByRole('button', { name: 'Open it' }));
    expect(screen.getByRole('heading', { name: 'Start a game' })).toHaveFocus();
    expect(screen.getByLabelText('What you asked for')).toHaveTextContent('GameChessVariantStandardWithHarald');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Challenge sent to Harald\./)).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });

  it('a refusal that came meanwhile is said too, with the form as it was asked', async () => {
    const answer = held<Sent>();
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);
    const user = await lobby();
    await challengeHarald(user);
    await leave();
    await answer.reject(new ApiError(409, 'challenge_limit', 'You have 20 challenges waiting, which is the most you can have.'));
    await comeBack();
    const strip = screen.getByText('Chess with Harald wasn’t started. You have 20 challenges waiting, which is the most you can have.').closest('div')!;
    await user.click(within(strip).getByRole('button', { name: 'Open it' }));
    expect(await screen.findByRole('radio', { name: 'Harald' })).toBeChecked();
    expect(screen.getByText('You have 20 challenges waiting, which is the most you can have.')).toHaveAttribute('role', 'alert');
    // Read once, it is not repeated on the lists; nothing was started, so there is nothing to keep.
    await user.click(closeButton());
    expect(screen.queryByText(/wasn’t started/)).not.toBeInTheDocument();
    await openStart(user);
    expect(screen.queryByRole('alert')).toBeEmptyDOMElement();
  });

  it('an unconfirmed start stays what it was through every family and variant: nothing else is sent until it is retried or discarded (#163)', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValue(new NetworkError('lost'));
    const user = await lobby();
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' }));
    await user.click(screen.getByRole('radio', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await screen.findByText(/Couldn’t confirm whether the game was created/);
    const lost = create.mock.calls[0][1];

    // There is no catalogue to wander in while it is open: the view is that request, here and after coming back.
    const readBack = () => screen.getByLabelText('What you asked for');
    expect(readBack()).toHaveTextContent('GameChessVariantFischer RandomWithHarald');
    expect(screen.queryByRole('group', { name: 'Game' })).not.toBeInTheDocument();
    await user.click(closeButton());
    await leave();
    await comeBack();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    expect(readBack()).toHaveTextContent('GameChessVariantFischer RandomWithHarald');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);

    // Discarded, the form is back on that family and variant. Another variant is another request…
    await user.click(await screen.findByRole('button', { name: 'Discard…' }));
    await user.click(screen.getByRole('button', { name: 'Discard it' }));
    expect(screen.getByRole('radio', { name: 'Chess' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Fischer Random (Chess960)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Harald' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Standard' }));
    await user.click(screen.getByRole('button', { name: 'Send challenge' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls[2][2]).toEqual({ type: 'chess', friendPlayerId: HARALD.id });
    expect(create.mock.calls[2][1]).not.toBe(lost);

    // …and so is the other family, and the other order within it.
    const ids = [lost, create.mock.calls[2][1]];
    for (const order of ['Forced', 'Free']) {
      await user.click(await screen.findByRole('button', { name: 'Discard…' }));
      await user.click(screen.getByRole('button', { name: 'Discard it' }));
      await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
      await user.click(screen.getByRole('radio', { name: order }));
      if (order === 'Forced') await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
      await user.click(screen.getByRole('button', { name: 'Send Yatzy challenge' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(ids.length + 2));
      expect(create.mock.calls.at(-1)![2]).toEqual({ type: 'yatzy', mode: order.toLowerCase(), friendPlayerIds: [HARALD.id] });
      ids.push(create.mock.calls.at(-1)![1]);
      expect(screen.getByLabelText('What you asked for')).toHaveTextContent(`GameYatzyOrder${order}Players, in turn orderYou and Harald`);
    }
    expect(new Set(ids).size).toBe(4);
    // The last one, tried again, is still itself.
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(6));
    expect(create.mock.calls[5]).toEqual(create.mock.calls[4]);
  });

  it('a refused start leaves the form free: changing family or variant then is a new request, never the refused one again', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValueOnce(new ApiError(409, 'challenge_closed', 'x')).mockResolvedValue(sent());
    const user = await lobby();
    await challengeHarald(user);
    expect(await screen.findByText('That challenge was declined or cancelled in the meantime. Send a new one if you still want to play.')).toHaveAttribute('role', 'alert');
    await user.click(screen.getByRole('radio', { name: 'Yatzy' }));
    await user.click(screen.getByRole('checkbox', { name: 'Harald' }));
    await user.click(screen.getByRole('button', { name: 'Send Yatzy challenge' }));
    await screen.findByText(/Challenge sent to Harald\./);
    expect(create.mock.calls[1][2]).toEqual({ type: 'yatzy', mode: 'forced', friendPlayerIds: [HARALD.id] });
    expect(create.mock.calls[1][1]).not.toBe(create.mock.calls[0][1]);
  });

  it('discarding says what it does not do, and Keep it keeps the request', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValue(new NetworkError('lost'));
    const user = await lobby();
    await challengeHarald(user);
    await user.click(await screen.findByRole('button', { name: 'Discard…' }));
    const question = screen.getByText(/Discard this\?/);
    expect(question).toHaveFocus();
    expect(question).toHaveTextContent(
      'Discard this? It may still have been sent: if it was, you find it under Waiting or among your games, where you can cancel it. Discarding only stops this view from trying again.',
    );
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);

    await user.click(await screen.findByRole('button', { name: 'Discard…' }));
    await user.click(screen.getByRole('button', { name: 'Discard it' }));
    expect(screen.getByRole('radio', { name: 'Harald' })).toBeChecked();
    await user.click(closeButton());
    expect(screen.queryByText(/couldn’t be confirmed/)).not.toBeInTheDocument();
  });
});

describe('another player in the same browser', () => {
  const BERIT = { player: { id: 'p-berit', displayName: 'Berit', email: 'berit@example.test' }, deviceCredential: 'B'.repeat(43), created: false };

  it('sees nothing of the requests of the player before, and their late answers reach nobody', async () => {
    const start = held<Sent>();
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(start.promise);
    const link = held<Awaited<ReturnType<typeof gameApi.createFriendInvitation>>>();
    vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(link.promise);
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    await leave();
    await comeBack();
    await challengeHarald(user);

    // The server stops knowing this browser; someone else enters with their own email.
    vi.mocked(gameApi.listGames).mockRejectedValueOnce(new ApiError(401, 'unauthenticated', 'no'));
    await leave();
    await goTo('#/');
    await user.click(await screen.findByRole('button', { name: 'Enter my email' }));
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue(BERIT);
    await user.type(screen.getByLabelText('Your email'), 'berit@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('tab', { name: /^Needs you/ });
    expect(screen.getByRole('button', { name: 'Your details, Berit' })).toBeInTheDocument();

    // Arne's answers arrive now. They are for nobody.
    await start.resolve(sent());
    await link.resolve({ invitation: { ...waiting(1), token: TOKEN }, duplicate: false });
    expect(screen.queryByText(/Chess with Harald/)).not.toBeInTheDocument();
    expect(screen.queryByText(/invitation link is ready/)).not.toBeInTheDocument();
    await openStart(user);
    expect(screen.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
    await user.click(closeButton());
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    expect(await screen.findByRole('button', { name: 'Create an invitation link' })).toBeEnabled();
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });
});

describe('the same player, signed in again', () => {
  const AGAIN = { player: { id: ME.playerId, displayName: 'Arne', email: 'arne@example.test' }, deviceCredential: 'D'.repeat(43), created: false };

  it('is not turned away, shown or handed anything by answers to what they asked before (review of 3f42a25)', async () => {
    const start = held<Sent>();
    const create = vi.spyOn(gameApi, 'createChallenge').mockReturnValue(start.promise);
    const link = held<Awaited<ReturnType<typeof gameApi.createFriendInvitation>>>();
    vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(link.promise);
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    await leave();
    await comeBack();
    await openStart(user);
    await user.click(screen.getByRole('radio', { name: 'Invite someone new' }));
    await user.type(screen.getByLabelText('Friend’s email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Create challenge link' }));

    // The server stops knowing this browser, and Arne enters again with his email.
    vi.mocked(gameApi.listGames).mockRejectedValueOnce(new ApiError(401, 'unauthenticated', 'no'));
    await leave();
    await goTo('#/');
    await user.click(await screen.findByRole('button', { name: 'Enter my email' }));
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue(AGAIN);
    await user.type(screen.getByLabelText('Your email'), 'arne@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('tab', { name: /^Needs you/ });

    // The old browser's answers arrive: a challenge link, and a refusal of the old credential.
    await start.resolve(sent({ id: 'ch-old' }, TOKEN));
    await link.reject(new ApiError(401, 'unauthenticated', 'no'));
    expect(screen.queryByRole('heading', { name: 'We don’t recognise this browser any more' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Needs you/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open it' })).not.toBeInTheDocument();
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    await openStart(user);
    expect(screen.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('Invite a friend', () => {
  it('keeps a new link across closing the view, switching to Start a game and leaving the page, until Done', async () => {
    vi.spyOn(gameApi, 'createFriendInvitation').mockResolvedValue({ invitation: { ...waiting(1), token: TOKEN }, duplicate: false });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(friendLink(TOKEN));
    expect(screen.getByRole('group', { name: 'The link to send' })).toHaveTextContent('It stays here until you choose Done or reload the page, also if you close this view');

    await user.click(closeButton());
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(screen.queryByText(/invitation link is ready/)).not.toBeInTheDocument(); // seen already: no reminder
    await openStart(user);
    await user.click(closeButton());
    await leave();
    await comeBack();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    expect(screen.getByLabelText('Invitation link')).toHaveValue(friendLink(TOKEN));

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(closeButton());
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument();
  });

  it('holds the view while a link is being made, and a link that arrives after the player left is not lost', async () => {
    const answer = held<Awaited<ReturnType<typeof gameApi.createFriendInvitation>>>();
    const create = vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(answer.promise);
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    expect(closeButton()).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('heading', { name: 'Invite a friend' })).toBeInTheDocument();

    await leave();
    await answer.resolve({ invitation: { ...waiting(1), token: TOKEN }, duplicate: false });
    await comeBack();
    const strip = screen.getByText('Your new friend invitation link is ready.').closest('div')!;
    expect(strip).toHaveAttribute('role', 'status');
    await user.click(within(strip).getByRole('button', { name: 'Open it' }));
    expect(screen.getByLabelText('Invitation link')).toHaveValue(friendLink(TOKEN));
    expect(create).toHaveBeenCalledTimes(1);
    await user.click(closeButton());
    expect(screen.queryByText(/invitation link is ready/)).not.toBeInTheDocument();
  });

  it('an unanswered creation is said on the lists, tried again as the same request, or given up', async () => {
    const create = vi
      .spyOn(gameApi, 'createFriendInvitation')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockResolvedValue({ invitation: { ...waiting(1), token: TOKEN }, duplicate: false });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    await screen.findByText(/Couldn’t confirm whether the invitation was created/);
    await user.click(closeButton());
    const strip = screen.getByText('Your friend invitation couldn’t be confirmed. It may or may not have been created.').closest('div')!;
    expect(strip).toHaveAttribute('role', 'alert');
    await user.click(within(strip).getByRole('button', { name: 'Open it' }));
    expect(screen.getByText(/Couldn’t confirm whether the invitation was created/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);

    // Giving up says where it is if it was made after all; the next one is a new request.
    expect(await screen.findByText('If the invitation was created after all, it is in the list below, where its link can be replaced.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop trying' }));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create an invitation link' }));
    expect(await screen.findByLabelText('Invitation link')).toHaveValue(friendLink(TOKEN));
    expect(create.mock.calls[2][1]).not.toBe(create.mock.calls[0][1]);
  });

  it('a replacement that got no answer is asked about again when the view is opened, and the new link is kept like any other', async () => {
    vi.mocked(gameApi.listFriendInvitations).mockResolvedValue({ invitations: [waiting(1), waiting(2)], limit: 20, validDays: 30 });
    const replace = vi
      .spyOn(gameApi, 'replaceFriendInvitation')
      .mockRejectedValueOnce(new NetworkError('lost'))
      .mockResolvedValue({ invitation: { ...waiting(2), token: NEW_TOKEN } });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    await user.click(await screen.findByRole('button', { name: /^Replace the link of Invitation 2/ }));
    await user.click(screen.getByRole('button', { name: 'Replace link' }));
    await screen.findByText(/Couldn’t confirm whether the link was replaced/);

    await user.click(closeButton());
    await user.click(within(screen.getByText(/Replacing a friend invitation link couldn’t be confirmed/).closest('div')!).getByRole('button', { name: 'Open it' }));
    const question = await screen.findByRole('group', { name: /^Confirm replacing the link of Invitation 2/ });
    expect(within(question).getByRole('alert')).toHaveTextContent('The old link may already have stopped working.');
    await user.click(within(question).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('group', { name: 'The new link to send' })).toBeInTheDocument();
    expect(screen.getByLabelText('Invitation link')).toHaveValue(friendLink(NEW_TOKEN));
    expect(replace).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group', { name: /^Confirm replacing/ })).not.toBeInTheDocument();

    await user.click(closeButton());
    await user.click(screen.getByRole('button', { name: 'Invite a friend' }));
    expect(screen.getByLabelText('Invitation link')).toHaveValue(friendLink(NEW_TOKEN));
    await user.click(screen.getByRole('button', { name: 'Done' }));
  });
});
