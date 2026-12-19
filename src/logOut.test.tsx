// Log out (#174): the browser forgets the player and the server ends this browser's credential.
// What is tested hardest is what must NOT happen: nothing of one session reaches the next, in
// this tab or in another, and nothing said afterwards claims more than is known.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, gameApi, NetworkError } from './shared/gameApi';
import {
  forgetIdentity,
  forgetInvitation,
  forgetProfileDeletion,
  invitationFor,
  pendingProfileDeletion,
  rememberInvitation,
  rememberProfileDeletion,
} from './shared/identity';

const ARNE = { playerId: 'p-arne', displayName: 'Arne', credential: 'A'.repeat(43) };
/** Arne again, entered a second time: the same player with another credential. */
const ARNE_AGAIN = { ...ARNE, credential: 'Z'.repeat(43) };
const BERIT = { playerId: 'p-berit', displayName: 'Berit', credential: 'B'.repeat(43) };
const ARNE_EMAIL = 'arne@example.test';
const LOCAL_SAVE = JSON.stringify({ schemaVersion: 1, initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['e2e4'] });
const LINK = 'L'.repeat(43);
const GAME_ID = '11111111-2222-3333-4444-555555555555';

const IDENTITY = 'friendlygames.identity';
const LINKS = 'friendlygames.invitations';
const DELETION = 'friendlygames.profileDeletion';
const DELETION_NOTE = 'friendlygames.profileDeletionUnconfirmed';
const LOGOUT_NOTE = 'friendlygames.logoutUnconfirmed';

const CONTRACT = { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, legacyStarts: 'refused' as const };
const stored = () => JSON.stringify({ ...localStorage });
const store = (identity: typeof ARNE | null) =>
  identity ? localStorage.setItem(IDENTITY, JSON.stringify(identity)) : localStorage.removeItem(IDENTITY);
const held = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
};
/** What another tab does to storage, as this tab hears of it. */
const fromAnotherTab = async (change: () => void, signal: 'storage' | 'visibilitychange' | 'pageshow' | 'focus' = 'storage') => {
  change();
  await act(async () => {
    if (signal === 'visibilitychange') document.dispatchEvent(new Event('visibilitychange'));
    else window.dispatchEvent(new Event(signal));
  });
};

let games: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  store(ARNE);
  localStorage.setItem('friendlygames.localChess', LOCAL_SAVE);
  vi.spyOn(gameApi, 'contract').mockResolvedValue({ contract: CONTRACT });
  games = vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue({ incoming: [], outgoing: [], limit: 20 });
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
  vi.spyOn(gameApi, 'me').mockResolvedValue({ player: { id: ARNE.playerId, displayName: ARNE.displayName, email: ARNE_EMAIL } });
  vi.spyOn(gameApi, 'logOut').mockResolvedValue({ loggedOut: true });
});

async function openDetails(name = 'Arne') {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `Your details, ${name}` }));
  return { user, dialog: await screen.findByRole('dialog') };
}
async function logOut() {
  const { user, dialog } = await openDetails();
  await user.click(await within(dialog).findByRole('button', { name: 'Log out' }));
  return user;
}
const entryPage = () => screen.findByLabelText(/email/i);

describe('where Log out is offered', () => {
  it('in your own details, saying what it does and that it is not a lock', async () => {
    render(<App />);
    const { dialog } = await openDetails();
    expect(await within(dialog).findByRole('button', { name: 'Log out' })).toBeVisible();
    expect(dialog).toHaveTextContent('Log out makes this browser forget you and ends its sign-in.');
    expect(dialog).toHaveTextContent('Your other browsers stay signed in, and nothing is resigned or deleted.');
    expect(dialog).toHaveTextContent('It is not a lock: anyone who enters your email here can open your games.');
    // Apart from Delete profile, and not the same thing.
    expect(within(dialog).getByRole('button', { name: 'Delete profile…' })).toBeVisible();
  });

  it.each([
    ['a backend that cannot end the sign-in', () => vi.spyOn(gameApi, 'contract').mockResolvedValue({ contract: { ...CONTRACT, logout: undefined } })],
    ['a backend from before the contract', () => vi.spyOn(gameApi, 'contract').mockRejectedValue(new ApiError(404, 'not_found', 'No such route.'))],
    ['a backend that has not answered', () => vi.spyOn(gameApi, 'contract').mockRejectedValue(new NetworkError('offline'))],
  ])('not on %s: no button that would promise what it cannot do', async (_name, backend) => {
    backend();
    render(<App />);
    const { dialog } = await openDetails();
    await within(dialog).findByText(ARNE_EMAIL);
    expect(within(dialog).queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Log out');
    expect(gameApi.logOut).not.toHaveBeenCalled();
  });
});

describe('logging out', () => {
  it('forgets the account here, asks the server once to end the credential, and keeps what belongs to the browser', async () => {
    localStorage.setItem(LINKS, JSON.stringify({ [GAME_ID]: LINK }));
    window.location.hash = `#/game/${GAME_ID}`;
    vi.spyOn(gameApi, 'getGame').mockReturnValue(new Promise(() => {}));
    const answer = held<{ loggedOut: true }>();
    vi.spyOn(gameApi, 'logOut').mockReturnValue(answer.promise);
    const { unmount } = render(<App />);
    await logOut();

    // At once, before the server has said anything: nothing of the account is left here.
    expect(await screen.findByRole('heading', { name: 'Logging out…' })).toBeVisible();
    expect(localStorage.getItem(IDENTITY)).toBeNull();
    expect(localStorage.getItem(LINKS)).toBeNull();
    for (const secret of [ARNE.credential, ARNE.playerId, LINK, ARNE_EMAIL, GAME_ID]) {
      expect(stored() + JSON.stringify({ ...sessionStorage }) + window.location.href).not.toContain(secret);
    }
    expect(window.location.hash).toBe('#/');
    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument(); // nobody enters until it is settled
    expect(gameApi.logOut).toHaveBeenCalledTimes(1);
    expect(gameApi.logOut).toHaveBeenCalledWith(ARNE.credential);
    expect(localStorage.getItem('friendlygames.localChess')).toBe(LOCAL_SAVE);

    await act(async () => answer.resolve({ loggedOut: true }));
    await entryPage();
    expect(screen.getByRole('status')).toHaveTextContent('You are logged out. This browser has forgotten you, and its sign-in no longer works anywhere.');
    expect(localStorage.getItem(LOGOUT_NOTE)).toBeNull();

    // A reload stays signed out, and says nothing more.
    unmount();
    render(<App />);
    await entryPage();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Your details/ })).not.toBeInTheDocument();
  });

  it('a 401 to the log-out request means the credential already does not work: done, with no warning', async () => {
    vi.spyOn(gameApi, 'logOut').mockRejectedValue(new ApiError(401, 'unauthenticated', 'A valid device credential is required.'));
    render(<App />);
    await logOut();
    await entryPage();
    expect(screen.getByRole('status')).toHaveTextContent('You are logged out.');
    expect(document.body).not.toHaveTextContent('couldn’t confirm');
    expect(screen.queryByRole('heading', { name: 'We don’t recognise this browser any more' })).not.toBeInTheDocument();
    expect(localStorage.getItem(LOGOUT_NOTE)).toBeNull();
  });

  it.each([
    ['no answer', () => new NetworkError('offline')],
    ['a timeout', () => new NetworkError('timeout', true)],
    ['a server error', () => new ApiError(503, 'unavailable', 'Try again later.')],
  ])('after %s the browser has still forgotten the player, and says that ending the sign-in could not be confirmed', async (_name, failure) => {
    vi.spyOn(gameApi, 'logOut').mockRejectedValue(failure());
    const { unmount } = render(<App />);
    await logOut();
    await entryPage();
    const told = screen.getByRole('status');
    expect(told).toHaveTextContent('You are logged out here: this browser has forgotten you.');
    expect(told).toHaveTextContent('we couldn’t confirm that this browser’s sign-in was ended');
    expect(told).toHaveTextContent('A tab that was already open as you may keep working until it is reloaded.');
    expect(localStorage.getItem(IDENTITY)).toBeNull();
    expect(gameApi.logOut).toHaveBeenCalledTimes(1); // never sent again by itself
    // Only the fact is kept, naming nobody and holding no credential to try again with.
    expect(localStorage.getItem(LOGOUT_NOTE)).toBe('true');
    expect(stored()).not.toContain(ARNE.credential);
    expect(stored()).not.toContain(ARNE.playerId);

    unmount();
    render(<App />);
    expect(await screen.findByRole('status')).toHaveTextContent('we couldn’t confirm that this browser’s sign-in was ended');
    await userEvent.setup().click(within(screen.getByRole('status')).getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem(LOGOUT_NOTE)).toBeNull();
  });

  it('a tab closed before the answer: the next visit still says it could not be confirmed', async () => {
    vi.spyOn(gameApi, 'logOut').mockReturnValue(new Promise(() => {}));
    const { unmount } = render(<App />);
    await logOut();
    await screen.findByRole('heading', { name: 'Logging out…' });
    unmount();
    render(<App />);
    expect(await screen.findByRole('status')).toHaveTextContent('we couldn’t confirm that this browser’s sign-in was ended');
    await entryPage();
  });

  it('then another player enters: their own games, nothing said about the last player, nothing kept from them', async () => {
    vi.spyOn(gameApi, 'logOut').mockRejectedValue(new NetworkError('offline'));
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue({ player: { id: BERIT.playerId, displayName: 'Berit', email: 'berit@example.test' }, deviceCredential: BERIT.credential, created: false });
    render(<App />);
    const user = await logOut();
    const email = await entryPage();
    expect(email).toHaveValue(''); // no email of the last player is offered
    await user.type(email, 'berit@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem(LOGOUT_NOTE)).toBeNull();
    expect(JSON.parse(localStorage.getItem(IDENTITY)!)).toEqual(BERIT);
    await waitFor(() => expect(games).toHaveBeenLastCalledWith(BERIT.credential));
    expect(stored()).not.toContain(ARNE.credential);
  });

  it('and the same player enters again: a new session, opened on Needs you, with nothing carried over', async () => {
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue({ player: { id: ARNE.playerId, displayName: 'Arne', email: ARNE_EMAIL }, deviceCredential: ARNE_AGAIN.credential, created: false });
    render(<App />);
    const first = userEvent.setup();
    await first.click(await screen.findByRole('tab', { name: /^Finished/ }));
    expect(screen.getByRole('tab', { name: /^Finished/ })).toHaveAttribute('aria-selected', 'true');
    const user = await logOut();
    await user.type(await entryPage(), ARNE_EMAIL);
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('tab', { name: /^Needs you/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(games).toHaveBeenLastCalledWith(ARNE_AGAIN.credential));
    expect(JSON.parse(localStorage.getItem(IDENTITY)!).credential).toBe(ARNE_AGAIN.credential);
  });
});

describe('logging out with a profile deletion unanswered', () => {
  const pending = () => localStorage.setItem(DELETION, JSON.stringify({ playerId: ARNE.playerId, requestId: '99999999-8888-4777-8666-555555555555', sentAt: Date.now() }));
  beforeEach(() => {
    pending();
    // Asked about, the server says the profile is still there: the request is only unanswered.
    vi.spyOn(gameApi, 'profileDeletionOutcome').mockRejectedValue(new ApiError(422, 'not_deleted', 'The profile is still there.'));
  });

  it('first says what can no longer be found out, and staying changes nothing', async () => {
    render(<App />);
    const { user, dialog } = await openDetails();
    await user.click(await within(dialog).findByRole('button', { name: 'Log out' }));
    const asked = within(dialog).getByRole('alertdialog');
    expect(asked).toHaveTextContent('You asked to delete your profile and the answer has not arrived. That request may still go through.');
    expect(asked).toHaveTextContent('this browser forgets the account and can no longer find out whether it did');
    expect(gameApi.logOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(IDENTITY)).not.toBeNull();

    await user.click(within(asked).getByRole('button', { name: 'Stay signed in' }));
    expect(within(dialog).queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(gameApi.logOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(DELETION)).not.toBeNull();
  });

  it('logged out anyway: a warning that names nobody stays on the entry page, through a reload, until dismissed', async () => {
    const { unmount } = render(<App />);
    const { user, dialog } = await openDetails();
    await user.click(await within(dialog).findByRole('button', { name: 'Log out' }));
    await user.click(within(dialog).getByRole('button', { name: 'Log out anyway' }));
    await entryPage();

    const warning = () => screen.getAllByRole('status').find((el) => el.textContent?.includes('delete a profile'))!;
    expect(warning()).toHaveTextContent('You logged out while a request to delete a profile was still unanswered. That request may still go through.');
    expect(warning()).toHaveTextContent('This browser has forgotten the account and can no longer find out.');
    // No reassurance that nothing was deleted, and nothing that says whose it was.
    expect(document.body).not.toHaveTextContent(/not been deleted|nothing was deleted|Keep my profile/);
    expect(localStorage.getItem(DELETION)).toBeNull();
    expect(localStorage.getItem(DELETION_NOTE)).toBe('"logout"');
    for (const secret of [ARNE.credential, ARNE.playerId, ARNE_EMAIL, '99999999']) expect(stored()).not.toContain(secret);
    // It can no longer be asked about: the credential it would take is gone.
    const asked = vi.mocked(gameApi.profileDeletionOutcome).mock.calls.length;

    unmount();
    render(<App />);
    await entryPage();
    expect(warning()).toHaveTextContent('That request may still go through.');
    expect(gameApi.profileDeletionOutcome).toHaveBeenCalledTimes(asked);
    await userEvent.setup().click(within(warning()).getByRole('button', { name: 'OK' }));
    expect(localStorage.getItem(DELETION_NOTE)).toBeNull();
    expect(document.body).not.toHaveTextContent('delete a profile');
  });

  it('is gone before the next player sees any of their own pages', async () => {
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue({ player: { id: BERIT.playerId, displayName: 'Berit', email: 'berit@example.test' }, deviceCredential: BERIT.credential, created: false });
    render(<App />);
    const { user, dialog } = await openDetails();
    await user.click(await within(dialog).findByRole('button', { name: 'Log out' }));
    await user.click(within(dialog).getByRole('button', { name: 'Log out anyway' }));
    await user.type(await entryPage(), 'berit@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Your details, Berit' });
    expect(document.body).not.toHaveTextContent('delete a profile');
    expect(localStorage.getItem(DELETION_NOTE)).toBeNull();
  });
});

describe('answers that arrive after the session has ended', () => {
  it('a 401 for the player who logged out changes nothing, signed out or with the next player here', async () => {
    const late = held<{ games: never[] }>();
    games.mockReturnValueOnce(late.promise);
    vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue({ player: { id: BERIT.playerId, displayName: 'Berit', email: 'berit@example.test' }, deviceCredential: BERIT.credential, created: false });
    render(<App />);
    const user = await logOut();
    const email = await entryPage();

    // Still signed out: no "we don't recognise this browser", which is about a signed-in one.
    await user.type(email, 'berit@example.test');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Your details, Berit' });
    localStorage.setItem(LINKS, JSON.stringify({ [GAME_ID]: LINK }));
    const before = stored();

    await act(async () => late.reject(new ApiError(401, 'unauthenticated', 'A valid device credential is required.')));
    expect(screen.getByRole('button', { name: 'Your details, Berit' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'We don’t recognise this browser any more' })).not.toBeInTheDocument();
    expect(stored()).toBe(before);
  });

  it('the answer to the log-out request itself changes nothing for a player who entered in another tab meanwhile', async () => {
    const answer = held<{ loggedOut: true }>();
    vi.spyOn(gameApi, 'logOut').mockReturnValue(answer.promise);
    render(<App />);
    await logOut();
    await screen.findByRole('heading', { name: 'Logging out…' });
    // Another tab: Berit enters while this tab still waits.
    store(BERIT);
    localStorage.removeItem(LOGOUT_NOTE);
    localStorage.setItem(LINKS, JSON.stringify({ [GAME_ID]: LINK }));
    const before = stored();

    await act(async () => answer.reject(new NetworkError('offline')));
    expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
    expect(document.body).not.toHaveTextContent('couldn’t confirm');
    expect(stored()).toBe(before);
  });
});

// The regression named in #174's re-review: with revocation, a stale tab being turned away is
// the designed outcome, and its recovery must never reach into the next player's browser.
describe('a stale tab of a player whose credential was ended', () => {
  const beritsBrowser = () => {
    store(BERIT);
    localStorage.setItem(LINKS, JSON.stringify({ [GAME_ID]: LINK }));
    localStorage.setItem(DELETION, JSON.stringify({ playerId: BERIT.playerId, requestId: '77777777-8888-4777-8666-555555555555', sentAt: 1 }));
  };

  it.each([
    ['another player, with links and an unanswered deletion of their own', beritsBrowser, 'Berit', BERIT],
    ['the same player, entered again with another credential', () => store(ARNE_AGAIN), 'Arne', ARNE_AGAIN],
  ])('turned away while the browser now holds %s: shows them, and leaves everything of theirs as it is', async (_name, nowStored, name, whose) => {
    const poll = held<{ games: never[] }>();
    games.mockReturnValueOnce(poll.promise);
    vi.spyOn(gameApi, 'profileDeletionOutcome').mockReturnValue(new Promise(() => {}));
    render(<App />);
    await screen.findByRole('button', { name: 'Your details, Arne' });
    nowStored(); // in another tab, and this one heard nothing of it
    const before = stored();

    await act(async () => poll.reject(new ApiError(401, 'unauthenticated', 'A valid device credential is required.')));
    expect(await screen.findByRole('button', { name: `Your details, ${name}` })).toBeVisible();
    await waitFor(() => expect(games).toHaveBeenLastCalledWith(whose.credential));
    expect(screen.queryByRole('heading', { name: 'We don’t recognise this browser any more' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('couldn’t confirm');
    // Not signed out, not relabelled as "deletion unconfirmed", links and deletion note intact.
    expect(stored()).toBe(before);
    expect(localStorage.getItem(DELETION_NOTE)).toBeNull();
  });

  it('already on "We don’t recognise this browser": its button forgets only its own player, never the one who entered since', async () => {
    games.mockRejectedValueOnce(new ApiError(401, 'unauthenticated', 'A valid device credential is required.'));
    render(<App />);
    const button = await screen.findByRole('button', { name: 'Enter my email' });
    expect(localStorage.getItem(IDENTITY)).not.toBeNull(); // Arne's, until the button is pressed
    beritsBrowser();
    const before = stored();

    await userEvent.setup().click(button);
    expect(stored()).toBe(before);
    expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
  });

  it('with nobody entered since, the button forgets that player and leads to the entry page, as before', async () => {
    games.mockRejectedValueOnce(new ApiError(401, 'unauthenticated', 'A valid device credential is required.'));
    render(<App />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Enter my email' }));
    await entryPage();
    expect(localStorage.getItem(IDENTITY)).toBeNull();
    expect(localStorage.getItem('friendlygames.localChess')).toBe(LOCAL_SAVE);
  });
});

describe('another tab of the same browser', () => {
  it.each(['storage', 'visibilitychange', 'pageshow', 'focus'] as const)('logged out there: on "%s" this tab leaves the player’s pages and address', async (signal) => {
    window.location.hash = `#/game/${GAME_ID}`;
    vi.spyOn(gameApi, 'getGame').mockReturnValue(new Promise(() => {}));
    render(<App />);
    await screen.findByRole('button', { name: 'Your details, Arne' });

    await fromAnotherTab(() => {
      store(null);
      localStorage.removeItem(LINKS);
    }, signal);
    await entryPage();
    const polled = games.mock.calls.length + vi.mocked(gameApi.getGame).mock.calls.length;
    expect(window.location.hash).toBe('#/');
    expect(screen.queryByRole('button', { name: /Your details/ })).not.toBeInTheDocument();
    // It sends nothing more for that player.
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(games.mock.calls.length + vi.mocked(gameApi.getGame).mock.calls.length).toBe(polled);
    expect(gameApi.logOut).not.toHaveBeenCalled();
  });

  it('another player entered there: this tab shows that player from the start, with nothing of the last one', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /^Waiting/ }));
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await screen.findByRole('heading', { name: 'Start a game' });

    await fromAnotherTab(() => store(BERIT));
    expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Start a game' })).not.toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: /^Needs you/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(games).toHaveBeenLastCalledWith(BERIT.credential));
    expect(JSON.parse(localStorage.getItem(IDENTITY)!)).toEqual(BERIT);
  });

  it('a player entered there while this tab was on the entry page: this tab opens their games too', async () => {
    store(null);
    render(<App />);
    await entryPage();
    await fromAnotherTab(() => store(BERIT));
    expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
  });

  it('changes that are not about who is signed in are left alone', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /^Waiting/ }));
    await fromAnotherTab(() => localStorage.setItem('friendlygames.localChess960', LOCAL_SAVE));
    expect(screen.getByRole('tab', { name: /^Waiting/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'Your details, Arne' })).toBeVisible();
  });
});

describe('what is kept for an account is kept for the stored session only', () => {
  it('a late write for a player who has left is dropped, whoever is stored now', () => {
    for (const now of [null, BERIT, ARNE_AGAIN]) {
      localStorage.clear();
      store(now);
      rememberInvitation(ARNE.credential, GAME_ID, LINK);
      rememberProfileDeletion(ARNE.credential, { playerId: ARNE.playerId, requestId: 'r', sentAt: 1 });
      expect(stored()).not.toContain(LINK);
      expect(localStorage.getItem(DELETION)).toBeNull();
      expect(localStorage.getItem(LINKS)).toBeNull();
    }
  });

  it('a late read, forget or sign-out for a player who has left touches nothing of the one stored now', () => {
    for (const now of [BERIT, ARNE_AGAIN]) {
      localStorage.clear();
      store(now);
      rememberInvitation(now.credential, GAME_ID, LINK);
      rememberProfileDeletion(now.credential, { playerId: now.playerId, requestId: 'r', sentAt: 1 });
      const before = stored();

      expect(invitationFor(ARNE.credential, GAME_ID)).toBeNull();
      expect(pendingProfileDeletion(ARNE.credential, now.playerId)).toBeNull();
      forgetInvitation(ARNE.credential, GAME_ID);
      forgetProfileDeletion(ARNE.credential);
      expect(forgetIdentity(ARNE.credential)).toBe(false);
      expect(stored()).toBe(before);

      // The stored session itself reads and forgets its own.
      expect(invitationFor(now.credential, GAME_ID)).toBe(LINK);
      expect(pendingProfileDeletion(now.credential, now.playerId)).toMatchObject({ requestId: 'r' });
      expect(forgetIdentity(now.credential)).toBe(true);
      expect(localStorage.getItem(IDENTITY)).toBeNull();
      expect(localStorage.getItem(LINKS)).toBeNull();
      expect(localStorage.getItem(DELETION)).toBeNull();
    }
  });
});

// Found in review of #180: three kinds of answer that were under way when the browser changed
// hands in another tab. Each is checked with the tab told of the change (it has then shown the
// new player already) and with the tab told nothing.
describe('an answer that was under way when the browser changed hands', () => {
  const TOKEN = 'T'.repeat(43);
  const told = [
    ['this tab was told', true],
    ['this tab was told nothing', false],
  ] as const;
  const beritEnters = async (tell: boolean) => {
    if (tell) await fromAnotherTab(() => store(BERIT));
    else store(BERIT);
  };
  const entered = (who: typeof ARNE, email: string) => ({ player: { id: who.playerId, displayName: who.displayName, email }, deviceCredential: who.credential, created: false });

  describe('an email entry', () => {
    it.each(told)('answered after another player got in (%s): saves nothing, replaces nobody, and ends the credential nobody will hold', async (_name, tell) => {
      store(null);
      const answer = held<ReturnType<typeof entered>>();
      vi.spyOn(gameApi, 'enterPlayer').mockReturnValue(answer.promise);
      render(<App />);
      const user = userEvent.setup();
      await user.type(await entryPage(), ARNE_EMAIL);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      await beritEnters(tell);
      localStorage.setItem(LINKS, JSON.stringify({ [GAME_ID]: LINK }));
      const before = stored();

      await act(async () => answer.resolve(entered(ARNE_AGAIN, ARNE_EMAIL)));
      expect(stored()).toBe(before);
      expect(JSON.parse(localStorage.getItem(IDENTITY)!)).toEqual(BERIT);
      expect(stored()).not.toContain(ARNE_AGAIN.credential);
      expect(gameApi.logOut).toHaveBeenCalledTimes(1);
      expect(gameApi.logOut).toHaveBeenCalledWith(ARNE_AGAIN.credential);
      // The tab is, or becomes at its next look, Berit's; never Arne's.
      await act(async () => window.dispatchEvent(new Event('focus')));
      expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Your details, Arne' })).not.toBeInTheDocument();
      expect(games).not.toHaveBeenCalledWith(ARNE_AGAIN.credential);
    });

    it('answered after the same player got in through another tab: that tab’s sign-in stays', async () => {
      store(null);
      const answer = held<ReturnType<typeof entered>>();
      vi.spyOn(gameApi, 'enterPlayer').mockReturnValue(answer.promise);
      render(<App />);
      const user = userEvent.setup();
      await user.type(await entryPage(), ARNE_EMAIL);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      store(ARNE);
      await act(async () => answer.resolve(entered(ARNE_AGAIN, ARNE_EMAIL)));
      expect(JSON.parse(localStorage.getItem(IDENTITY)!)).toEqual(ARNE);
      expect(gameApi.logOut).toHaveBeenCalledWith(ARNE_AGAIN.credential);
    });

    it('on a link page, answered after another player got in: the same', async () => {
      store(null);
      window.location.hash = `#/friend/${TOKEN}`;
      vi.spyOn(gameApi, 'previewFriendInvitation').mockResolvedValue({ invitation: { inviter: { displayName: 'Harald' }, state: 'open' } });
      const answer = held<ReturnType<typeof entered>>();
      vi.spyOn(gameApi, 'enterPlayer').mockReturnValue(answer.promise);
      render(<App />);
      const user = userEvent.setup();
      await user.type(await entryPage(), ARNE_EMAIL);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      await beritEnters(true);
      const before = stored();
      await act(async () => answer.resolve(entered(ARNE_AGAIN, ARNE_EMAIL)));
      expect(stored()).toBe(before);
      expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
    });

    it('answered in time is entered as before, and ends nothing', async () => {
      store(null);
      vi.spyOn(gameApi, 'enterPlayer').mockResolvedValue(entered(ARNE, ARNE_EMAIL));
      render(<App />);
      const user = userEvent.setup();
      await user.type(await entryPage(), ARNE_EMAIL);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      expect(await screen.findByRole('button', { name: 'Your details, Arne' })).toBeVisible();
      expect(JSON.parse(localStorage.getItem(IDENTITY)!)).toEqual(ARNE);
      expect(gameApi.logOut).not.toHaveBeenCalled();
    });
  });

  describe('a friend link', () => {
    it.each(told)('accepted by the player who has left (%s): the next player is not told they are connected', async (_name, tell) => {
      window.location.hash = `#/friend/${TOKEN}`;
      const preview = vi.spyOn(gameApi, 'previewFriendInvitation').mockResolvedValue({ invitation: { inviter: { displayName: 'Harald' }, state: 'open' } });
      const answer = held<{ friend: { id: string; displayName: string }; duplicate: boolean }>();
      const accept = vi.spyOn(gameApi, 'acceptFriendInvitation').mockReturnValue(answer.promise);
      render(<App />);
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept and connect with Harald' }));
      expect(accept).toHaveBeenCalledWith(ARNE.credential, TOKEN);
      await beritEnters(tell);

      await act(async () => answer.resolve({ friend: { id: 'p-harald', displayName: 'Harald' }, duplicate: false }));
      expect(document.body).not.toHaveTextContent('You and Harald are connected');
      expect(document.body).not.toHaveTextContent('are now friends');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      if (tell) {
        // The page started over for Berit: her own look at the link, and her own choice to make.
        expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
        expect(preview).toHaveBeenLastCalledWith(TOKEN, BERIT.credential);
        expect(await screen.findByRole('button', { name: 'Accept and connect with Harald' })).toBeEnabled();
      }
      expect(accept).toHaveBeenCalledTimes(1);
    });

    it('a refusal for the player who has left changes nothing for the next', async () => {
      window.location.hash = `#/friend/${TOKEN}`;
      vi.spyOn(gameApi, 'previewFriendInvitation').mockResolvedValue({ invitation: { inviter: { displayName: 'Harald' }, state: 'open' } });
      const answer = held<never>();
      vi.spyOn(gameApi, 'acceptFriendInvitation').mockReturnValue(answer.promise);
      render(<App />);
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept and connect with Harald' }));
      await beritEnters(false);
      const before = stored();
      await act(async () => answer.reject(new ApiError(401, 'unauthenticated', 'A valid device credential is required.')));
      expect(stored()).toBe(before);
      expect(screen.queryByRole('heading', { name: 'We don’t recognise this browser any more' })).not.toBeInTheDocument();
    });
  });

  describe('a challenge link', () => {
    const look = () =>
      vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue({ challenge: { host: { displayName: 'Harald' }, type: 'chess', state: 'open' } } as Awaited<ReturnType<typeof gameApi.previewChallengeLink>>);

    it.each(told)('accepted by the player who has left (%s): the next player is not taken to that game', async (_name, tell) => {
      window.location.hash = `#/challenge/${TOKEN}`;
      const preview = look();
      const answer = held<Awaited<ReturnType<typeof gameApi.acceptChallengeLink>>>();
      vi.spyOn(gameApi, 'acceptChallengeLink').mockReturnValue(answer.promise);
      const opened = vi.spyOn(gameApi, 'getGame').mockReturnValue(new Promise(() => {}));
      render(<App />);
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept' }));
      await beritEnters(tell);

      await act(async () => answer.resolve({ challenge: { id: 'c1', state: 'started', gameId: GAME_ID }, game: { id: GAME_ID } } as never));
      expect(window.location.hash).toBe(`#/challenge/${TOKEN}`);
      expect(opened).not.toHaveBeenCalled();
      if (tell) {
        expect(await screen.findByRole('button', { name: 'Your details, Berit' })).toBeVisible();
        expect(await screen.findByText('You’re answering as Berit.')).toBeVisible();
        expect(preview).toHaveBeenLastCalledWith(TOKEN, BERIT.credential);
      }
    });

    it.each(told)('declined by the player who has left (%s): the next player is not told they declined', async (_name, tell) => {
      window.location.hash = `#/challenge/${TOKEN}`;
      look();
      const answer = held<Awaited<ReturnType<typeof gameApi.declineChallengeLink>>>();
      vi.spyOn(gameApi, 'declineChallengeLink').mockReturnValue(answer.promise);
      render(<App />);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Decline…' }));
      await user.click(screen.getByRole('radio', { name: 'No time right now, let’s play later' }));
      await user.click(screen.getByRole('button', { name: 'Decline' }));
      await beritEnters(tell);

      await act(async () => answer.resolve({ challenge: { id: 'c1', state: 'declined' } } as never));
      expect(screen.queryByRole('heading', { name: 'You declined Harald’s challenge' })).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent('Harald has been told');
    });
  });

  describe('a game invitation link', () => {
    it.each(told)('joined by the player who has left (%s): the next player is not taken to that game', async (_name, tell) => {
      window.location.hash = `#/join/${TOKEN}`;
      const answer = held<Awaited<ReturnType<typeof gameApi.redeemInvitation>>>();
      vi.spyOn(gameApi, 'redeemInvitation').mockReturnValue(answer.promise);
      const opened = vi.spyOn(gameApi, 'getGame').mockReturnValue(new Promise(() => {}));
      render(<App />);
      await screen.findByRole('heading', { name: 'Joining the game…' });
      await beritEnters(tell);
      await act(async () => answer.resolve({ game: { id: GAME_ID } } as never));
      expect(window.location.hash).not.toContain(GAME_ID);
      expect(opened).not.toHaveBeenCalled();
      // Told, the tab has left the join address, which was the first player's to use.
      if (tell) expect(window.location.hash).toBe('#/');
    });
  });

  // The same player, logged out and entered again in another tab: a new session with a new
  // credential. What the earlier session asked for is still not this one's to be shown.
  describe('when it is the same player who came back with a new credential', () => {
    const arneReturns = async (tell: boolean) => {
      if (tell) await fromAnotherTab(() => store(ARNE_AGAIN));
      else store(ARNE_AGAIN);
    };

    it.each(told)('a friend link accepted by the earlier session (%s) is not confirmed in the new one, which looks at the link itself', async (_name, tell) => {
      window.location.hash = `#/friend/${TOKEN}`;
      const preview = vi.spyOn(gameApi, 'previewFriendInvitation').mockResolvedValue({ invitation: { inviter: { displayName: 'Harald' }, state: 'open' } });
      const answer = held<{ friend: { id: string; displayName: string }; duplicate: boolean }>();
      const accept = vi.spyOn(gameApi, 'acceptFriendInvitation').mockReturnValue(answer.promise);
      render(<App />);
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept and connect with Harald' }));
      await arneReturns(tell);
      const before = stored();

      await act(async () => answer.resolve({ friend: { id: 'p-harald', displayName: 'Harald' }, duplicate: false }));
      expect(document.body).not.toHaveTextContent('You and Harald are connected');
      expect(stored()).toBe(before);
      expect(accept).toHaveBeenCalledTimes(1);
      if (tell) {
        await waitFor(() => expect(preview).toHaveBeenLastCalledWith(TOKEN, ARNE_AGAIN.credential));
        // Started over: not "accepting", not "accepted"; the button is this session's to press.
        expect(await screen.findByRole('button', { name: 'Accept and connect with Harald' })).toBeEnabled();
      }
    });

    it.each(told)('a challenge link accepted by the earlier session (%s) does not take the new one to the game', async (_name, tell) => {
      window.location.hash = `#/challenge/${TOKEN}`;
      const preview = vi.spyOn(gameApi, 'previewChallengeLink').mockResolvedValue({ challenge: { host: { displayName: 'Harald' }, type: 'chess', state: 'open' } } as Awaited<ReturnType<typeof gameApi.previewChallengeLink>>);
      const answer = held<Awaited<ReturnType<typeof gameApi.acceptChallengeLink>>>();
      vi.spyOn(gameApi, 'acceptChallengeLink').mockReturnValue(answer.promise);
      const opened = vi.spyOn(gameApi, 'getGame').mockReturnValue(new Promise(() => {}));
      render(<App />);
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept' }));
      await arneReturns(tell);

      await act(async () => answer.resolve({ challenge: { id: 'c1', state: 'started', gameId: GAME_ID }, game: { id: GAME_ID } } as never));
      expect(window.location.hash).toBe(`#/challenge/${TOKEN}`);
      expect(opened).not.toHaveBeenCalled();
      if (tell) await waitFor(() => expect(preview).toHaveBeenLastCalledWith(TOKEN, ARNE_AGAIN.credential));
    });

    it.each(told)('an email entry answered late (%s) does not replace the session that is already here', async (_name, tell) => {
      store(null);
      const answer = held<ReturnType<typeof entered>>();
      vi.spyOn(gameApi, 'enterPlayer').mockReturnValue(answer.promise);
      render(<App />);
      const user = userEvent.setup();
      await user.type(await entryPage(), ARNE_EMAIL);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      await arneReturns(tell);
      const before = stored();
      const LATE = { ...ARNE, credential: 'Y'.repeat(43) };
      await act(async () => answer.resolve(entered(LATE, ARNE_EMAIL)));
      expect(stored()).toBe(before);
      expect(JSON.parse(localStorage.getItem(IDENTITY)!).credential).toBe(ARNE_AGAIN.credential);
      expect(gameApi.logOut).toHaveBeenCalledWith(LATE.credential);
      expect(games).not.toHaveBeenCalledWith(LATE.credential);
    });
  });
});
