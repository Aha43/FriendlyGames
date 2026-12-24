// Deleting your own profile in the site (#138): where it is offered, what it explains, the typed
// email that unlocks it, a changed impact, a lost answer, and what this browser keeps and
// forgets. The backend is mocked; its own behaviour is tested in tests/backend/profile-deletion*.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { forgetStarts } from './shared/contract';
import { ApiError, gameApi, NetworkError, type ProfileDeletion } from './shared/gameApi';
import { impactLines } from './shared/profileDeletion';

const CREDENTIAL = 'C'.repeat(43);
const ME = { playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL };
const MY_EMAIL = 'arne@example.test';
const HARALD = { id: '00000000-0000-4000-8000-00000000000a', displayName: 'Harald', sharedGames: 3, lastSharedGameUpdatedAt: '2026-11-09T18:00:00Z', connectedAt: null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PENDING_KEY = 'friendlygames.profileDeletion';
const UNCONFIRMED_KEY = 'friendlygames.profileDeletionUnconfirmed';
const UNCONFIRMED = /We couldn’t confirm that your profile was deleted\..*This browser is now signed out and has forgotten the account, which is what a completed deletion looks like.*You are not signed up again unless you choose a name\./;
const UNANSWERED = /We couldn’t confirm whether your profile was deleted\..*So far it has not been deleted, but the request may only be late\./;
const LOCAL_SAVE = '{"a local game":"kept"}';

const NOTHING: ProfileDeletion['impact'] = {
  resigns: [],
  leavesTables: [],
  cancelsWaitingGames: [],
  cancelsChallenges: [],
  keeps: { finishedGames: 0 },
  removes: { connections: 0, friendInvitations: 0, devices: 1 },
};
const BUSY: ProfileDeletion['impact'] = {
  resigns: [{ gameId: 'g1', type: 'chess', opponent: { displayName: 'Harald' } }, { gameId: 'g2', type: 'chess960', opponent: { displayName: 'Ingrid' } }],
  leavesTables: [
    { gameId: 't1', type: 'yatzy', mode: 'free', others: [{ displayName: 'Harald' }, { displayName: 'Ingrid' }], effect: 'others_play_on', winner: null, winners: null },
    { gameId: 't2', type: 'yatzy', mode: 'forced', others: [{ displayName: 'William' }], effect: 'last_player_wins', winner: { displayName: 'William' }, winners: [{ displayName: 'William' }] },
  ],
  cancelsWaitingGames: [{ gameId: 'w1', type: 'chess' }],
  cancelsChallenges: [
    { challengeId: 'c1', type: 'yatzy', role: 'host', told: [{ displayName: 'Harald' }] },
    { challengeId: 'c2', type: 'chess', role: 'guest', told: [{ displayName: 'Sigrid' }] },
  ],
  keeps: { finishedGames: 7 },
  removes: { connections: 2, friendInvitations: 1, devices: 3 },
};
const preview = (impact: ProfileDeletion['impact'], impactToken = 'token-1'): ProfileDeletion => ({ impact, impactToken, irreversible: true });
const refusal = (status: number, code: string, deletion?: ProfileDeletion) => new ApiError(status, code, code, undefined, undefined, undefined, deletion);

const consoleCalls: unknown[][] = [];
beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  consoleCalls.length = 0;
  forgetStarts();
  localStorage.setItem('friendlygames.identity', JSON.stringify(ME));
  localStorage.setItem('friendlygames.invitations', JSON.stringify({ 'some-game': 'L'.repeat(43) }));
  localStorage.setItem('friendlygames.localChess', LOCAL_SAVE);
  vi.spyOn(gameApi, 'contract').mockResolvedValue({ contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, legacyStarts: 'allowed' } });
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [HARALD] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue({ incoming: [], outgoing: [], limit: 20 });
  vi.spyOn(gameApi, 'listNotices').mockResolvedValue({ notices: [] });
  vi.spyOn(gameApi, 'me').mockResolvedValue({ player: { id: 'p-arne', displayName: 'Arne', email: MY_EMAIL } });
  vi.spyOn(gameApi, 'profileDeletionPreview').mockResolvedValue({ deletion: preview(BUSY) });
  vi.spyOn(gameApi, 'deleteProfile').mockResolvedValue({ deleted: true });
  vi.spyOn(gameApi, 'profileDeletionOutcome').mockRejectedValue(refusal(422, 'email_required'));
  vi.spyOn(gameApi, 'enterPlayer');
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void consoleCalls.push(args));
  }
});
afterEach(() => {
  // The typed email and the credential never reach logs; the email never reaches the address or storage.
  for (const secret of [CREDENTIAL, MY_EMAIL, MY_EMAIL.toUpperCase()]) expect(JSON.stringify(consoleCalls)).not.toContain(secret);
  for (const text of [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), window.location.href]) {
    expect(text.toLowerCase()).not.toContain(MY_EMAIL);
  }
  // Nobody was signed up or signed in behind the player's back.
  expect(gameApi.enterPlayer).not.toHaveBeenCalled();
  // Games saved under "Play on one device" belong to the browser, not the account.
  expect(localStorage.getItem('friendlygames.localChess')).toBe(LOCAL_SAVE);
  vi.restoreAllMocks();
});

async function lobby() {
  render(<App />);
  await screen.findByRole('heading', { name: 'Your games' });
  await screen.findByRole('tab', { name: /^Needs you/ });
  return userEvent.setup();
}
/** The player's own details, then "Delete profile…": the explanation, loaded. */
async function asking(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
  await user.click(await screen.findByRole('button', { name: 'Delete profile…' }));
  const dialog = screen.getByRole('dialog', { name: 'Delete your profile, Arne?' });
  await within(dialog).findByLabelText('Type your email to confirm');
  return dialog;
}
const field = (dialog: HTMLElement) => within(dialog).getByLabelText('Type your email to confirm');
const destroy = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: /Delete my profile|Try again/ });
const signedOut = () => {
  expect(localStorage.getItem('friendlygames.identity')).toBeNull();
  expect(localStorage.getItem('friendlygames.invitations')).toBeNull();
  expect(localStorage.getItem(PENDING_KEY)).toBeNull();
};

describe('where it is offered', () => {
  it('in your own details only, and only when the backend can do it', async () => {
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    await user.click(await screen.findByRole('button', { name: 'Details about Harald' }));
    expect(screen.getByRole('dialog', { name: 'Harald' })).not.toHaveTextContent(/Delete profile/);
    // Escape closes the details and nothing more: Start a game stays open behind them (#157).
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Start a game' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    expect(await screen.findByRole('button', { name: 'Delete profile…' })).toBeInTheDocument();
    // Opening the details read nothing about deletion and deleted nothing.
    expect(gameApi.profileDeletionPreview).not.toHaveBeenCalled();
    expect(gameApi.deleteProfile).not.toHaveBeenCalled();
  });

  it('not at all from a backend that does not say it can', async () => {
    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, yatzyResignation: true, legacyStarts: 'allowed' } });
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    const dialog = screen.getByRole('dialog', { name: 'Arne' });
    await within(dialog).findByText(MY_EMAIL);
    expect(dialog).not.toHaveTextContent(/Delete profile/);
  });

  it('not while your email could not be read: there would be nothing to confirm with', async () => {
    vi.mocked(gameApi.me).mockRejectedValue(new NetworkError('down'));
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    await screen.findByText('Couldn’t load your email just now.');
    expect(screen.queryByRole('button', { name: 'Delete profile…' })).not.toBeInTheDocument();
  });
});

describe('the explanation', () => {
  it('says that statements go too, in general words, once the backend keeps statements, and not before', async () => {
    let user = await lobby();
    let dialog = await asking(user);
    expect(dialog).not.toHaveTextContent(/statement/i);
    cleanup();

    forgetStarts();
    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, statements: true, legacyStarts: 'refused' } });
    user = await lobby();
    dialog = await asking(user);
    expect(dialog).toHaveTextContent('you are signed out in every browser. Statements you have written at games are removed too.');
    // General words only: the preview and what it is confirmed with are what they were.
    expect(gameApi.profileDeletionPreview).toHaveBeenCalledWith(CREDENTIAL);
  });

  it('names every ongoing game and challenge, who wins, who is told, what the others keep and what goes', async () => {
    const user = await lobby();
    const dialog = await asking(user);
    expect(gameApi.profileDeletionPreview).toHaveBeenCalledWith(CREDENTIAL);
    for (const line of [
      'This can’t be undone.',
      'you are signed out in every browser',
      'You resign your Chess game with Harald: Harald wins by resignation.',
      'You resign your Fischer Random game with Ingrid: Ingrid wins by resignation.',
      'You resign from the Yatzy table with Harald and Ingrid: they play on without you, and you get no place in the result.',
      'You resign from the Yatzy table with William: William wins by resignation.',
      'Your Chess invitation that nobody has joined is cancelled, and its link stops working.',
      'Your Yatzy challenge is cancelled. Harald is told.',
      'The Chess challenge you were invited to is declined, which ends it for everyone. Sigrid is told.',
      'The 7 finished games you share stay with the other players, results and all.',
      'In your place they see “Deleted player”, with a seat number at a Yatzy table.',
      'If someone invited your email to a game, their link still works, but your address is removed from it.',
      'Your friends list (2 friends) and your friend invitation links (1).',
      'Your sign-in in all 3 browsers where your email was entered and not logged out.',
      'Games under “Play on one device” in this browser are not touched.',
      'Entering the same email later makes a new player with none of your games.',
    ]) {
      expect(dialog).toHaveTextContent(line);
    }
    // The email is asked for, never filled in.
    expect(field(dialog)).toHaveValue('');
    expect(field(dialog)).toHaveAttribute('autocomplete', 'off');
  });

  it('says so when there is nothing ongoing', async () => {
    vi.mocked(gameApi.profileDeletionPreview).mockResolvedValue({ deletion: preview(NOTHING) });
    const user = await lobby();
    const dialog = await asking(user);
    expect(dialog).toHaveTextContent('You have no ongoing games and no open challenges.');
    expect(dialog).toHaveTextContent('Games you share with other players stay with them, results and all.');
    expect(dialog).toHaveTextContent('Your sign-in in this browser.');
  });

  it('a table that would end on the scorecards is described as that, with who wins', () => {
    const table = { gameId: 't', type: 'yatzy', mode: 'free', others: [{ displayName: 'Harald' }, { displayName: 'Ingrid' }], winner: null };
    expect(impactLines({ ...NOTHING, leavesTables: [{ ...table, effect: 'ends_by_scorecards', winners: [{ displayName: 'Ingrid' }] }] })).toEqual([
      'You resign from the Yatzy table with Harald and Ingrid: every other card is full, so the table ends on the scorecards and Ingrid wins.',
    ]);
    expect(impactLines({ ...NOTHING, leavesTables: [{ ...table, effect: 'ends_by_scorecards', winners: table.others }] })).toEqual([
      'You resign from the Yatzy table with Harald and Ingrid: every other card is full, so the table ends on the scorecards and Harald and Ingrid share the win.',
    ]);
    expect(impactLines({ ...NOTHING, cancelsChallenges: [{ challengeId: 'c', type: 'chess', role: 'host', told: [] }] })).toEqual(['Your Chess challenge is cancelled.']);
  });

  it('cannot delete while the check has not come through, and can check again', async () => {
    vi.mocked(gameApi.profileDeletionPreview).mockRejectedValueOnce(new NetworkError('down'));
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    await user.click(await screen.findByRole('button', { name: 'Delete profile…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete your profile, Arne?' });
    expect(await within(dialog).findByText(/Couldn’t check what this would do, so nothing can be deleted yet/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Type your email to confirm')).not.toBeInTheDocument();
    expect(destroy(dialog)).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByLabelText('Type your email to confirm')).toBeInTheDocument();
  });
});

describe('confirming', () => {
  it('focus starts on the question; the red button is off for an empty or wrong email and Enter deletes nothing', async () => {
    const user = await lobby();
    const dialog = await asking(user);
    expect(within(dialog).getByRole('heading', { name: 'Delete your profile, Arne?' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(destroy(dialog)).toBeDisabled();
    await user.type(field(dialog), 'harald@example.test{Enter}');
    expect(destroy(dialog)).toBeDisabled();
    await user.clear(field(dialog));
    await user.type(field(dialog), '   {Enter}');
    expect(destroy(dialog)).toBeDisabled();
    await user.clear(field(dialog));
    await user.type(field(dialog), 'Arne{Enter}'); // the name is not the confirmation
    expect(destroy(dialog)).toBeDisabled();
    await user.clear(field(dialog));
    await user.type(field(dialog), `${MY_EMAIL}{Enter}`); // right, and Enter still is not the button
    expect(destroy(dialog)).toBeEnabled();
    expect(gameApi.deleteProfile).not.toHaveBeenCalled();
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it('Tab goes round the dialog, the safe button first, and never to the page behind', async () => {
    const user = await lobby();
    const dialog = await asking(user);
    await user.tab();
    expect(field(dialog)).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Keep my profile' })).toHaveFocus();
    await user.tab(); // the red button is off: nothing to stop at
    expect(field(dialog)).toHaveFocus();
    await user.type(field(dialog), MY_EMAIL);
    await user.tab();
    await user.tab();
    expect(destroy(dialog)).toHaveFocus();
    await user.tab();
    expect(field(dialog)).toHaveFocus();
    expect(document.querySelector('main')).toHaveAttribute('inert');
  });

  it.each([
    ['Keep my profile', (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => user.click(within(dialog).getByRole('button', { name: 'Keep my profile' }))],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('%s leaves without deleting, even with the email typed', async (_how, leave) => {
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await leave(user, dialog);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(gameApi.deleteProfile).not.toHaveBeenCalled();
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull();
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Your games' })).toBeInTheDocument();
    // Asking again starts from an empty field.
    expect(field(await asking(user))).toHaveValue('');
  });

  it('with your email in any case and spacing: deletes, forgets this browser’s account data and returns to the start', async () => {
    window.location.hash = '#/';
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), `  ${MY_EMAIL.toUpperCase()} `);
    await user.click(destroy(dialog));
    expect(gameApi.deleteProfile).toHaveBeenCalledTimes(1);
    expect(gameApi.deleteProfile).toHaveBeenCalledWith(CREDENTIAL, expect.stringMatching(UUID), MY_EMAIL.toUpperCase(), 'token-1');
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted and this browser is signed out.');
    expect(screen.queryByRole('button', { name: /Your details/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your email')).toHaveValue('');
    signedOut();
  });

  it('a changed impact deletes nothing, shows what would happen now and asks for the email again', async () => {
    const now = preview({ ...NOTHING, cancelsChallenges: [{ challengeId: 'c9', type: 'yatzy', role: 'guest', told: [{ displayName: 'Harald' }, { displayName: 'Ingrid' }] }] }, 'token-2');
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(refusal(409, 'impact_changed', now));
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was deleted: what deleting your profile would do changed while you were deciding.');
    expect(dialog).toHaveTextContent('The Yatzy challenge you were invited to is declined, which ends it for everyone. Harald and Ingrid are told.');
    expect(dialog).not.toHaveTextContent('You resign your Chess game with Harald');
    expect(field(dialog)).toHaveValue('');
    expect(destroy(dialog)).toBeDisabled();
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull();
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();

    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await screen.findByRole('heading', { name: 'Welcome to the park' });
    const [first, second] = vi.mocked(gameApi.deleteProfile).mock.calls;
    expect(second[3]).toBe('token-2');
    expect(second[1]).not.toBe(first[1]); // a new confirmation is a new request
  });

  it('a refusal of the confirmation itself deletes nothing and says so', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(refusal(422, 'email_mismatch'));
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was deleted: that is not the email of this profile.');
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull();
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it('signed out before anything was sent: the ordinary page, no word of a deletion', async () => {
    vi.mocked(gameApi.profileDeletionPreview).mockRejectedValue(refusal(401, 'unauthenticated'));
    const user = await lobby();
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    await user.click(await screen.findByRole('button', { name: 'Delete profile…' }));
    expect(await screen.findByRole('heading', { name: 'We don’t recognise this browser any more' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('a lost answer', () => {
  it('says it could not be confirmed, keeps only the request’s ID, and Try again repeats the same request', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone'));
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t confirm whether your profile was deleted: the game server didn’t answer. Trying again is safe');
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY)!);
    expect(pending).toEqual({ playerId: 'p-arne', requestId: expect.stringMatching(UUID), sentAt: expect.any(Number) });
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull(); // still signed in here: nothing is known
    expect(field(dialog)).toBeDisabled(); // the same confirmation is what gets repeated

    vi.mocked(gameApi.deleteProfile).mockResolvedValueOnce({ deleted: true, duplicate: true });
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { name: 'Welcome to the park' });
    const [first, second] = vi.mocked(gameApi.deleteProfile).mock.calls;
    expect(second).toEqual(first);
    expect(first[1]).toBe(pending.requestId);
    expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted');
    signedOut();
  });

  it('a server error is no answer either', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(refusal(503, 'try_again'));
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t confirm whether your profile was deleted');
    expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
  });

  it('then signed out: the credential and invitation links are forgotten at once, it still says it could not be confirmed, and nobody is signed up', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone')).mockRejectedValueOnce(refusal(401, 'unauthenticated'));
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValue(refusal(401, 'unauthenticated')); // signed out is signed out, whoever asks
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await user.click(await within(dialog).findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    signedOut(); // without anybody pressing anything
    expect(screen.getByRole('status')).toHaveTextContent(UNCONFIRMED);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your email')).toHaveValue('');
  });

  it('then a clear no to the repeat: that answers the repeat, not the first request, which stays noted under the same ID', async () => {
    vi.mocked(gameApi.deleteProfile)
      .mockRejectedValueOnce(new NetworkError('gone'))
      .mockRejectedValueOnce(refusal(409, 'impact_changed', preview(NOTHING, 'token-2')))
      .mockResolvedValueOnce({ deleted: true, duplicate: true });
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await user.click(await within(dialog).findByRole('button', { name: 'Try again' }));
    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('This try was refused: what deleting your profile would do changed while you were deciding. Your earlier request is still unconfirmed and may yet go through.'));
    // Nothing here may read as if the first request had been called off.
    expect(dialog).not.toHaveTextContent('Nothing was deleted');
    expect(dialog).toHaveTextContent('An earlier request to delete this profile was never answered. It could not be confirmed, and it may still go through.');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Keep my profile' })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent('You have no ongoing games and no open challenges.');
    expect(field(dialog)).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Delete my profile' })).toBeDisabled();
    const { requestId } = JSON.parse(localStorage.getItem(PENDING_KEY)!);
    expect(requestId).toBe(vi.mocked(gameApi.deleteProfile).mock.calls[0][1]);
    // Confirming again is still that request: if the first one arrived meanwhile, the server says so.
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await screen.findByRole('heading', { name: 'Welcome to the park' });
    expect(vi.mocked(gameApi.deleteProfile).mock.calls[2][1]).toBe(requestId);
    expect(vi.mocked(gameApi.deleteProfile).mock.calls[2][3]).toBe('token-2');
    expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted');
    signedOut();
  });

  it.each([
    ['the email', refusal(422, 'email_mismatch'), 'This try was refused: that is not the email of this profile. Your earlier request is still unconfirmed and may yet go through.'],
    ['anything else', refusal(400, 'bad_request'), 'This try was refused by the game server. Your earlier request is still unconfirmed and may yet go through.'],
  ])('then the repeat refused over %s: refused, the first request still unconfirmed, and Close', async (_what, answer, message) => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone')).mockRejectedValueOnce(answer);
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await user.click(await within(dialog).findByRole('button', { name: 'Try again' }));
    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent(message));
    expect(dialog).not.toHaveTextContent('Nothing was deleted');
    expect(dialog).toHaveTextContent('An earlier request to delete this profile was never answered.');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Keep my profile' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!).requestId).toBe(vi.mocked(gameApi.deleteProfile).mock.calls[0][1]);
  });

  it('closed, and any other request finds this browser signed out: forgotten at once, could not be confirmed', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone'));
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValue(new NetworkError('down'));
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await user.click(await within(dialog).findByRole('button', { name: 'Close' }));
    vi.mocked(gameApi.me).mockRejectedValue(refusal(401, 'unauthenticated'));
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    signedOut();
    expect(screen.getByRole('status')).toHaveTextContent(UNCONFIRMED);
    expect(screen.queryByRole('heading', { name: /recognise/ })).not.toBeInTheDocument();
  });

  it('closed, another request finds this browser signed out, and the server, asked once more by the request’s ID, confirms: deleted', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone'));
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValueOnce(new NetworkError('down')).mockResolvedValue({ deleted: true, duplicate: true });
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    const { requestId } = JSON.parse(localStorage.getItem(PENDING_KEY)!);
    await user.click(await within(dialog).findByRole('button', { name: 'Close' }));
    vi.mocked(gameApi.me).mockRejectedValue(refusal(401, 'unauthenticated'));
    await user.click(screen.getByRole('button', { name: 'Your details, Arne' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted'));
    expect(gameApi.profileDeletionOutcome).toHaveBeenLastCalledWith(CREDENTIAL, requestId);
    expect(localStorage.getItem(UNCONFIRMED_KEY)).toBeNull();
    signedOut();
  });

  it('closed without an answer: asked again at once, by the request’s ID alone', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(new NetworkError('gone'));
    vi.mocked(gameApi.profileDeletionOutcome).mockResolvedValue({ deleted: true, duplicate: true });
    const user = await lobby();
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await within(dialog).findByRole('button', { name: 'Try again' });
    expect(gameApi.profileDeletionOutcome).not.toHaveBeenCalled(); // not while the dialog can still repeat it
    const { requestId } = JSON.parse(localStorage.getItem(PENDING_KEY)!);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await screen.findByRole('heading', { name: 'Welcome to the park' });
    expect(gameApi.profileDeletionOutcome).toHaveBeenCalledWith(CREDENTIAL, requestId);
    signedOut();
  });
});

describe('opening the site with a deletion request still unanswered', () => {
  const REQUEST = '11111111-2222-4333-8444-555555555555';
  beforeEach(() => localStorage.setItem(PENDING_KEY, JSON.stringify({ playerId: 'p-arne', requestId: REQUEST })));

  it('it went through: this browser is signed out and told so', async () => {
    vi.mocked(gameApi.profileDeletionOutcome).mockResolvedValue({ deleted: true, duplicate: true });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(gameApi.profileDeletionOutcome).toHaveBeenCalledWith(CREDENTIAL, REQUEST);
    expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted and this browser is signed out.');
    signedOut();
  });

  it('the lobby’s own requests are refused first: forgotten at once as unconfirmed; the outcome, when it comes, still decides', async () => {
    let done!: (answer: { deleted: true; duplicate: boolean }) => void;
    vi.mocked(gameApi.profileDeletionOutcome).mockReturnValue(new Promise((resolve) => (done = resolve)));
    vi.mocked(gameApi.listGames).mockRejectedValue(refusal(401, 'unauthenticated'));
    render(<App />);
    // Signed out, and nothing known yet about the request.
    expect(await screen.findByRole('status')).toHaveTextContent(UNCONFIRMED);
    signedOut();
    await act(async () => done({ deleted: true, duplicate: true }));
    expect(await screen.findByRole('status')).toHaveTextContent('Your profile is deleted');
    expect(screen.getByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(localStorage.getItem(UNCONFIRMED_KEY)).toBeNull();
    signedOut();
  });

  it('“not deleted” is no proof: the request may only be late. It stays noted, nothing is sent again, and the late deletion is then found', async () => {
    const user = await lobby();
    expect(await screen.findByRole('status')).toHaveTextContent(UNANSWERED);
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!).requestId).toBe(REQUEST);
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull();
    expect(screen.queryByText(/was not deleted/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // Still not: asked again, said once.
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(gameApi.profileDeletionOutcome).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
    // The delayed request reaches the server and deletes the profile.
    vi.mocked(gameApi.profileDeletionOutcome).mockResolvedValue({ deleted: true, duplicate: true });
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your profile is deleted');
    expect(gameApi.profileDeletionOutcome).toHaveBeenLastCalledWith(CREDENTIAL, REQUEST);
    expect(gameApi.deleteProfile).not.toHaveBeenCalled();
    signedOut();
  });

  it('“not deleted”, then the late deletion after a day, when the server has forgotten the request: signed out, forgotten at once, could not be confirmed', async () => {
    await lobby();
    expect(await screen.findByRole('status')).toHaveTextContent(UNANSWERED);
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValue(refusal(401, 'unauthenticated'));
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(UNCONFIRMED);
    signedOut();
  });

  it('confirming again while it is unanswered repeats that request, by its ID', async () => {
    const user = await lobby();
    await screen.findByRole('status');
    const dialog = await asking(user);
    // Opened with that request still unanswered: said here too, and leaving is Close.
    expect(dialog).toHaveTextContent('An earlier request to delete this profile was never answered.');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Keep my profile' })).not.toBeInTheDocument();
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    await screen.findByRole('heading', { name: 'Welcome to the park' });
    expect(vi.mocked(gameApi.deleteProfile).mock.calls[0][1]).toBe(REQUEST);
  });

  it('confirming again is refused while it is unanswered: refused, still unconfirmed, nothing worded as cancelled', async () => {
    vi.mocked(gameApi.deleteProfile).mockRejectedValueOnce(refusal(409, 'impact_changed', preview(NOTHING, 'token-2')));
    const user = await lobby();
    await screen.findByRole('status');
    const dialog = await asking(user);
    await user.type(field(dialog), MY_EMAIL);
    await user.click(destroy(dialog));
    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('This try was refused: what deleting your profile would do changed'));
    expect(dialog).not.toHaveTextContent('Nothing was deleted');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!).requestId).toBe(REQUEST);
  });

  it('a note older than the server’s own memory of requests, with the profile still there, is dropped without a word', async () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ playerId: 'p-arne', requestId: REQUEST, sentAt: Date.now() - 25 * 60 * 60 * 1000 }));
    await lobby();
    await waitFor(() => expect(localStorage.getItem(PENDING_KEY)).toBeNull());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem('friendlygames.identity')).not.toBeNull();
  });

  it('a note a day minus an hour old is kept', async () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ playerId: 'p-arne', requestId: REQUEST, sentAt: Date.now() - 23 * 60 * 60 * 1000 }));
    await lobby();
    expect(await screen.findByRole('status')).toHaveTextContent(UNANSWERED);
    expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
  });

  it('signed out: forgotten at once and could not be confirmed, also after a reload, until the player enters or says OK', async () => {
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValue(refusal(401, 'unauthenticated'));
    const first = render(<App />);
    expect(await screen.findByRole('status')).toHaveTextContent(UNCONFIRMED);
    signedOut();
    first.unmount();
    render(<App />);
    expect(screen.getByRole('status')).toHaveTextContent(UNCONFIRMED);
    expect(localStorage.getItem(UNCONFIRMED_KEY)).toBe('true'); // names nobody
    await userEvent.setup().click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem(UNCONFIRMED_KEY)).toBeNull();
  });

  it('no answer again: nothing is concluded; asked again when the site comes back to the foreground', async () => {
    vi.mocked(gameApi.profileDeletionOutcome).mockRejectedValue(new NetworkError('down'));
    await lobby();
    await waitFor(() => expect(gameApi.profileDeletionOutcome).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    vi.mocked(gameApi.profileDeletionOutcome).mockResolvedValue({ deleted: true, duplicate: true });
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByRole('heading', { name: 'Welcome to the park' })).toBeInTheDocument();
  });

  it('another player’s unanswered request in this browser is not this player’s to ask about', async () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ playerId: 'p-someone-else', requestId: REQUEST }));
    await lobby();
    expect(gameApi.profileDeletionOutcome).not.toHaveBeenCalled();
  });
});
