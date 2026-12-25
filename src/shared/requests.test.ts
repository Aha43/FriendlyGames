// The request coordinator (#157): starts and friend invitations are sent and kept here, in
// memory, so their answers arrive whatever the page is showing, and a retry is the same request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, gameApi, NetworkError, type Challenge } from './gameApi';
import {
  createFriendInvitation,
  describeIntent,
  discardInvitation,
  discardStart,
  dismissLink,
  forgetRequests,
  inviteRequest,
  markLinkSeen,
  markStartSeen,
  onRequestsChanged,
  replaceFriendInvitation,
  sameIntent,
  sendStart,
  startRequest,
  type StartIntent,
} from './requests';

const ARNE = { playerId: 'p-arne', displayName: 'Arne', credential: 'A'.repeat(43) };
const BERIT = { playerId: 'p-berit', displayName: 'Berit', credential: 'B'.repeat(43) };
const TOKEN = 'T'.repeat(43);
const harald = { kind: 'player' as const, id: 'p-harald', name: 'Harald' };
const CHESS: StartIntent = { game: 'chess', with: harald };
const TABLE: StartIntent = { game: 'yatzy', mode: 'free', guests: [{ id: 'p-harald', name: 'Harald' }, { id: 'p-ingrid', name: 'Ingrid' }] };

const challenge = (over: Partial<Challenge> = {}) => ({ id: 'ch-1', state: 'pending', gameId: null, ...over }) as Challenge;
const sentAnswer = (over: Partial<Challenge> = {}, token: string | null = null) => ({ challenge: challenge(over), link: token ? { token } : null, duplicate: false });
const invitationAnswer = (id: string, token: string) => ({
  invitation: { id, token, createdAt: '2026-12-15T10:00:00Z', expiresAt: '2027-01-14T10:00:00Z' },
  duplicate: false,
});

/** A call whose answer comes when the test says so. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const settled = () => new Promise((done) => setTimeout(done, 0));

const rejected = vi.fn();
const sender = (identity = ARNE) => ({ identity, onIdentityRejected: rejected });
const noAsk = () => Promise.resolve('challenges' as const);
const start = (intent: StartIntent, identity = ARNE) => sendStart(sender(identity), intent, 'challenges', noAsk);

beforeEach(() => {
  localStorage.clear();
  // Arne is the player this browser holds: links are kept for the stored session only (#174).
  localStorage.setItem('friendlygames.identity', JSON.stringify(ARNE));
  rejected.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('what counts as the same start', () => {
  it('chess: the same type and the same opponent or email', () => {
    expect(sameIntent(CHESS, { game: 'chess', with: { ...harald, name: 'Harald H.' } })).toBe(true);
    expect(sameIntent(CHESS, { game: 'chess960', with: harald })).toBe(false);
    expect(sameIntent(CHESS, { game: 'chess', with: { kind: 'player', id: 'p-ingrid', name: 'Ingrid' } })).toBe(false);
    expect(sameIntent(CHESS, { game: 'chess', with: { kind: 'email', email: 'p-harald' } })).toBe(false);
    const byEmail: StartIntent = { game: 'chess', with: { kind: 'email', email: 'friend@example.test' } };
    expect(sameIntent(byEmail, { game: 'chess', with: { kind: 'email', email: 'friend@example.test' } })).toBe(true);
    expect(sameIntent(byEmail, { game: 'chess', with: { kind: 'email', email: 'other@example.test' } })).toBe(false);
  });

  it('chess: the Undo choice is part of the request (#191), so another choice is another request', () => {
    const on: StartIntent = { ...CHESS, moveGrace: true };
    const off: StartIntent = { ...CHESS, moveGrace: false };
    expect(sameIntent(on, { ...CHESS, moveGrace: true })).toBe(true);
    expect(sameIntent(off, { ...CHESS, moveGrace: false })).toBe(true);
    expect(sameIntent(on, off)).toBe(false);
    // Asked where no choice was offered, and asked with one: not the same request either.
    expect(sameIntent(CHESS, on)).toBe(false);
    expect(sameIntent(CHESS, off)).toBe(false);
  });

  it('Yatzy: the same mode and the same guests in the same order', () => {
    expect(sameIntent(TABLE, { ...TABLE, guests: [...TABLE.guests] })).toBe(true);
    expect(sameIntent(TABLE, { ...TABLE, mode: 'forced' })).toBe(false);
    expect(sameIntent(TABLE, { ...TABLE, guests: [...TABLE.guests].reverse() })).toBe(false);
    expect(sameIntent(TABLE, { ...TABLE, guests: TABLE.guests.slice(0, 1) })).toBe(false);
    expect(sameIntent(TABLE, CHESS)).toBe(false);
  });

  it('says it in words', () => {
    expect(describeIntent(CHESS)).toBe('Chess with Harald');
    expect(describeIntent({ game: 'chess960', with: { kind: 'email', email: 'friend@example.test' } })).toBe('Fischer Random with a friend you invite by link');
    expect(describeIntent(TABLE)).toBe('Yatzy (Free) with Harald and Ingrid');
  });
});

describe('the Undo choice in a start (#191)', () => {
  const targetOf = async (intent: StartIntent, answer = sentAnswer()) => {
    forgetRequests();
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(answer);
    create.mockClear();
    expect(start(intent)).toBe(true);
    await settled();
    return create.mock.calls.at(-1)![2];
  };

  it('is sent only where the form offered it: without it the request has no such field at all', async () => {
    expect(await targetOf(CHESS)).toEqual({ type: 'chess', friendPlayerId: 'p-harald' });
    expect(await targetOf({ ...CHESS, moveGrace: true }, sentAnswer({ moveGrace: true }))).toEqual({ type: 'chess', friendPlayerId: 'p-harald', moveGrace: true });
    expect(await targetOf({ game: 'chess960', with: { kind: 'email', email: 'friend@example.test' }, moveGrace: false }, sentAnswer({ moveGrace: false }))).toEqual({
      type: 'chess960',
      friendEmail: 'friend@example.test',
      moveGrace: false,
    });
    // Never for the other games.
    expect(await targetOf(TABLE)).not.toHaveProperty('moveGrace');
    expect(await targetOf({ game: 'wordduel', language: 'no', with: harald })).not.toHaveProperty('moveGrace');
  });

  it('an answer that says the same is a plain "sent"; one that does not is sent and unconfirmed, never made again', async () => {
    for (const asked of [true, false]) {
      await targetOf({ ...CHESS, moveGrace: asked }, sentAnswer({ moveGrace: asked }));
      expect(startRequest('p-arne')).toMatchObject({ state: 'done', outcome: { kind: 'sent', token: null, challengeId: 'ch-1' } });
      expect((startRequest('p-arne') as { outcome: object }).outcome).not.toHaveProperty('unconfirmed');
      // An answer with no setting (a backend that dropped the field) or with the other one.
      for (const echoed of [undefined, !asked]) {
        await targetOf({ ...CHESS, moveGrace: asked }, sentAnswer(echoed === undefined ? {} : { moveGrace: echoed }));
        expect(startRequest('p-arne')).toMatchObject({ state: 'done', outcome: { kind: 'sent', challengeId: 'ch-1', unconfirmed: { asked } } });
        expect(vi.mocked(gameApi.createChallenge)).toHaveBeenCalledTimes(1);
      }
    }
    // Nothing asked, nothing to confirm, whatever the answer says.
    await targetOf(CHESS, sentAnswer({ moveGrace: true }));
    expect((startRequest('p-arne') as { outcome: object }).outcome).not.toHaveProperty('unconfirmed');
  });

  it('a retry of an unconfirmed start is the same request with the same choice; another choice is refused until that one is settled', async () => {
    const off: StartIntent = { ...CHESS, moveGrace: false };
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValue(sentAnswer({ moveGrace: false }));
    expect(start(off)).toBe(true);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'unconfirmed' });
    expect(start({ ...CHESS, moveGrace: true })).toBe(false);
    expect(start(CHESS)).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
    expect(start(off)).toBe(true);
    await settled();
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1].slice(1)).toEqual(create.mock.calls[0].slice(1));
  });
});

describe('starting a game', () => {
  it('sends a challenge with the whole intent and keeps the outcome until someone has seen it', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sentAnswer());
    const changes = vi.fn();
    const stop = onRequestsChanged(changes);

    expect(start(TABLE)).toBe(true);
    expect(startRequest('p-arne')).toMatchObject({ state: 'sending', intent: TABLE });
    await settled();
    stop();

    const [credential, requestId, target] = create.mock.calls[0];
    expect(credential).toBe(ARNE.credential);
    expect(target).toEqual({ type: 'yatzy', mode: 'free', friendPlayerIds: ['p-harald', 'p-ingrid'] });
    expect(startRequest('p-arne')).toEqual({ intent: TABLE, requestId, state: 'done', outcome: { kind: 'sent', token: null, challengeId: 'ch-1' }, seen: false });
    expect(changes).toHaveBeenCalledTimes(2); // sending, then done

    markStartSeen('p-arne');
    expect(startRequest('p-arne')).toMatchObject({ state: 'done', seen: true });
    discardStart('p-arne');
    expect(startRequest('p-arne')).toBeNull();
  });

  it('refuses a second start while one is on its way, whatever it is for', async () => {
    const answer = held<ReturnType<typeof sentAnswer>>();
    const create = vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);

    expect(start(CHESS)).toBe(true);
    expect(start(CHESS)).toBe(false);
    expect(start(TABLE)).toBe(false);
    discardStart('p-arne'); // nothing on its way is ever forgotten
    expect(startRequest('p-arne')).toMatchObject({ state: 'sending', intent: CHESS });

    answer.resolve(sentAnswer());
    await settled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(startRequest('p-arne')).toMatchObject({ state: 'done' });
  });

  it('keeps an unanswered start with its request ID: trying again is the same request, and something else waits', async () => {
    const create = vi
      .spyOn(gameApi, 'createChallenge')
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockRejectedValueOnce(new ApiError(503, 'unavailable', 'Try later.'))
      .mockResolvedValue(sentAnswer());

    start(CHESS);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'unconfirmed', intent: CHESS });
    const firstId = startRequest('p-arne')?.requestId;

    // Something different is not sent in its place, and does not take its request ID.
    expect(start(TABLE)).toBe(false);
    expect(start({ game: 'chess960', with: harald })).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);

    expect(start(CHESS)).toBe(true);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'unconfirmed', requestId: firstId });
    expect(start({ game: 'chess', with: { ...harald } })).toBe(true);
    await settled();

    expect(create.mock.calls.map((call) => call[1])).toEqual([firstId, firstId, firstId]);
    expect(startRequest('p-arne')).toMatchObject({ state: 'done', requestId: firstId });
  });

  it('a discarded unanswered start is forgotten, and the next one is a new request', async () => {
    const create = vi.spyOn(gameApi, 'createChallenge').mockRejectedValueOnce(new NetworkError('offline')).mockResolvedValue(sentAnswer());
    start(CHESS);
    await settled();
    discardStart('p-arne');
    expect(startRequest('p-arne')).toBeNull();

    start(CHESS);
    await settled();
    expect(create.mock.calls[1][1]).not.toBe(create.mock.calls[0][1]);
  });

  it('a refusal is said plainly, nothing was started, and the next start is a new request', async () => {
    const create = vi
      .spyOn(gameApi, 'createChallenge')
      .mockRejectedValueOnce(new ApiError(404, 'opponent_not_found', 'No.'))
      .mockRejectedValueOnce(new ApiError(409, 'challenge_limit', 'You have 20 challenges waiting.'))
      .mockResolvedValue(sentAnswer());

    start(CHESS);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'refused', seen: false, message: 'You have no earlier game with that player. Invite them by email instead.' });
    markStartSeen('p-arne');
    expect(startRequest('p-arne')).toMatchObject({ state: 'refused', seen: true });
    start(TABLE);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'refused', intent: TABLE, message: 'You have 20 challenges waiting.' });
    start(TABLE);
    await settled();
    expect(new Set(create.mock.calls.map((call) => call[1])).size).toBe(3);
  });

  it('remembers a challenge link in this browser as before, and hands it to whoever opens the view', async () => {
    vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sentAnswer({ id: 'ch-link' }, TOKEN));
    start({ game: 'chess960', with: { kind: 'email', email: 'friend@example.test' } });
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'done', outcome: { kind: 'sent', token: TOKEN } });
    expect(gameApi.createChallenge).toHaveBeenCalledWith(ARNE.credential, expect.any(String), { type: 'chess960', friendEmail: 'friend@example.test' });
    // The existing saved-link recovery (under Waiting) is unchanged; the email is not stored anywhere.
    expect(JSON.stringify({ ...localStorage })).toContain(TOKEN);
    expect(JSON.stringify({ ...localStorage })).not.toContain('friend@example.test');
  });

  it('a retry that finds everyone has accepted reports the game', async () => {
    vi.spyOn(gameApi, 'createChallenge').mockResolvedValue(sentAnswer({ state: 'started', gameId: 'g-9' }));
    start(CHESS);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'done', outcome: { kind: 'started', gameId: 'g-9' } });
  });

  it('asks how the backend starts games when that is not known, and starts the old way on an old backend', async () => {
    const table = vi.spyOn(gameApi, 'createTable').mockResolvedValue({ game: { id: 'g-table' }, invitation: null, duplicate: false } as never);
    const withFriend = vi.spyOn(gameApi, 'createGameWith').mockResolvedValue({ game: { id: 'g-chess' }, invitation: null, duplicate: false } as never);
    const byEmail = vi.spyOn(gameApi, 'createGame').mockResolvedValue({ game: { id: 'g-new' }, invitation: { token: TOKEN }, duplicate: false } as never);
    const ask = vi.fn().mockResolvedValue('legacy');

    sendStart(sender(), TABLE, 'unknown', ask);
    await settled();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(table).toHaveBeenCalledWith(ARNE.credential, 'free', ['p-harald', 'p-ingrid'], startRequest('p-arne')?.requestId);
    expect(startRequest('p-arne')).toMatchObject({ outcome: { kind: 'started', gameId: 'g-table' } });

    discardStart('p-arne');
    sendStart(sender(), { game: 'chess960', with: harald }, 'legacy', ask);
    await settled();
    expect(withFriend).toHaveBeenCalledWith(ARNE.credential, 'p-harald', expect.any(String), 'chess960');
    expect(startRequest('p-arne')).toMatchObject({ outcome: { kind: 'started', gameId: 'g-chess' } });

    discardStart('p-arne');
    sendStart(sender(), { game: 'chess', with: { kind: 'email', email: 'friend@example.test' } }, 'legacy', ask);
    await settled();
    expect(byEmail).toHaveBeenCalledWith(ARNE.credential, 'friend@example.test', expect.any(String), 'chess');
    expect(startRequest('p-arne')).toMatchObject({ outcome: { kind: 'created', gameId: 'g-new', token: TOKEN } });

    discardStart('p-arne');
    sendStart(sender(), CHESS, 'unknown', vi.fn().mockResolvedValue('unknown'));
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'refused', message: 'Couldn’t reach the game server. Try again.' });
  });
});

describe('whose request it is', () => {
  it('one player’s requests are never shown to another', async () => {
    vi.spyOn(gameApi, 'createChallenge').mockRejectedValue(new NetworkError('offline'));
    start(CHESS);
    await settled();
    expect(startRequest('p-arne')).toMatchObject({ state: 'unconfirmed' });
    expect(startRequest('p-berit')).toBeNull();
    expect(inviteRequest('p-berit')).toMatchObject({ creating: null, fresh: null });
  });

  it('an answer that arrives after sign-out is dropped: nothing is kept, and nothing comes back', async () => {
    const answer = held<ReturnType<typeof sentAnswer>>();
    vi.spyOn(gameApi, 'createChallenge').mockReturnValue(answer.promise);
    const link = held<ReturnType<typeof invitationAnswer>>();
    vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(link.promise);
    start(CHESS);
    createFriendInvitation(sender(), 20);

    forgetRequests();
    answer.resolve(sentAnswer());
    link.resolve(invitationAnswer('inv-1', TOKEN));
    await settled();

    expect(startRequest('p-arne')).toBeNull();
    expect(inviteRequest('p-arne')).toMatchObject({ creating: null, fresh: null });
  });

  it('an answer for one player never settles, or shows in, another player’s request', async () => {
    const first = held<ReturnType<typeof sentAnswer>>();
    const create = vi.spyOn(gameApi, 'createChallenge').mockReturnValueOnce(first.promise).mockRejectedValueOnce(new NetworkError('offline'));
    const link = held<ReturnType<typeof invitationAnswer>>();
    vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(link.promise);

    start(CHESS);
    createFriendInvitation(sender(), 20);
    // Another player enters in the same browser and starts something of their own.
    expect(start(TABLE, BERIT)).toBe(true);
    await settled();
    expect(startRequest('p-berit')).toMatchObject({ state: 'unconfirmed', intent: TABLE });

    first.resolve(sentAnswer());
    link.resolve(invitationAnswer('inv-1', TOKEN));
    await settled();
    expect(startRequest('p-berit')).toMatchObject({ state: 'unconfirmed', intent: TABLE });
    expect(startRequest('p-arne')).toBeNull();
    expect(inviteRequest('p-berit').fresh).toBeNull();
    expect(inviteRequest('p-arne').fresh).toBeNull();
    expect(create.mock.calls[1][0]).toBe(BERIT.credential);
  });

  it('a browser the server no longer knows is reported, also with no view open; nothing is called done', async () => {
    vi.spyOn(gameApi, 'createChallenge').mockRejectedValue(new ApiError(401, 'unauthorized', 'Who?'));
    vi.spyOn(gameApi, 'createFriendInvitation').mockRejectedValue(new ApiError(401, 'unauthorized', 'Who?'));
    start(CHESS);
    createFriendInvitation(sender(), 20);
    await settled();
    expect(rejected).toHaveBeenCalledTimes(2);
    expect(startRequest('p-arne')).toMatchObject({ state: 'unconfirmed' });
    expect(inviteRequest('p-arne')).toMatchObject({ creating: { state: 'unconfirmed' }, fresh: null });
  });
});

describe('inviting a friend', () => {
  it('keeps the new link until the player is done with it, however late it arrives', async () => {
    const answer = held<ReturnType<typeof invitationAnswer>>();
    const create = vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValue(answer.promise);

    expect(createFriendInvitation(sender(), 20)).toBe(true);
    expect(createFriendInvitation(sender(), 20)).toBe(false); // one at a time
    expect(replaceFriendInvitation(sender(), 'inv-0')).toBe(false);
    expect(inviteRequest('p-arne').creating).toMatchObject({ state: 'sending' });

    answer.resolve(invitationAnswer('inv-1', TOKEN));
    await settled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(inviteRequest('p-arne')).toMatchObject({ creating: null, error: null, fresh: { invitationId: 'inv-1', token: TOKEN, replaced: false, seen: false } });

    markLinkSeen('p-arne');
    expect(inviteRequest('p-arne').fresh).toMatchObject({ token: TOKEN, seen: true });
    dismissLink('p-arne');
    expect(inviteRequest('p-arne').fresh).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
  });

  it('tries an unanswered creation again as the same request, so there is never a second invitation', async () => {
    const create = vi
      .spyOn(gameApi, 'createFriendInvitation')
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockResolvedValue(invitationAnswer('inv-1', TOKEN));

    createFriendInvitation(sender(), 20);
    await settled();
    expect(inviteRequest('p-arne')).toMatchObject({ creating: { state: 'unconfirmed' }, fresh: null });
    expect(inviteRequest('p-arne').error).toMatch(/Couldn’t confirm whether the invitation was created/);

    createFriendInvitation(sender(), 20);
    await settled();
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
    expect(inviteRequest('p-arne')).toMatchObject({ creating: null, error: null, fresh: { token: TOKEN } });
  });

  it('giving up an unanswered creation makes the next one a new request', async () => {
    const create = vi.spyOn(gameApi, 'createFriendInvitation').mockRejectedValue(new NetworkError('offline'));
    createFriendInvitation(sender(), 20);
    await settled();
    discardInvitation('p-arne');
    expect(inviteRequest('p-arne')).toMatchObject({ creating: null, error: null });
    createFriendInvitation(sender(), 20);
    await settled();
    expect(create.mock.calls[1][1]).not.toBe(create.mock.calls[0][1]);
  });

  it('says why a creation was refused', async () => {
    vi.spyOn(gameApi, 'createFriendInvitation').mockRejectedValue(new ApiError(409, 'friend_invitation_limit', 'Full.'));
    createFriendInvitation(sender(), 20);
    await settled();
    expect(inviteRequest('p-arne')).toMatchObject({
      creating: null,
      error: 'You have 20 invitations waiting, which is the most you can have. Replace one of them below to get a new link.',
    });
  });

  it('keeps a replaced link the same way, and says when the replacement got no answer or had nothing to replace', async () => {
    const replace = vi
      .spyOn(gameApi, 'replaceFriendInvitation')
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockResolvedValueOnce(invitationAnswer('inv-1', TOKEN))
      .mockRejectedValueOnce(new ApiError(409, 'friend_invitation_accepted', 'Taken.'));

    expect(replaceFriendInvitation(sender(), 'inv-1')).toBe(true);
    expect(inviteRequest('p-arne').replacing).toBe('inv-1');
    await settled();
    expect(inviteRequest('p-arne')).toMatchObject({ replacing: null, fresh: null, replaceError: { invitationId: 'inv-1', gone: false } });

    replaceFriendInvitation(sender(), 'inv-1');
    await settled();
    expect(replace).toHaveBeenCalledWith(ARNE.credential, 'inv-1');
    expect(inviteRequest('p-arne')).toMatchObject({ replacing: null, replaceError: null, fresh: { invitationId: 'inv-1', token: TOKEN, replaced: true, seen: false } });

    replaceFriendInvitation(sender(), 'inv-2');
    await settled();
    expect(inviteRequest('p-arne')).toMatchObject({
      fresh: { token: TOKEN }, // the link from before is still the player's to send
      replaceError: { invitationId: 'inv-2', gone: true, message: 'That invitation has just been accepted, so there is nothing to replace. Your friend is under Play with.' },
    });
  });
});

// Review of 3f42a25: settling was guarded, but what a request does besides settling was not.
// Everything after a wait belongs to the session the request was made in, or does not happen.
describe('a session that has ended', () => {
  const linkAnswer = () => sentAnswer({ id: 'ch-old' }, TOKEN);

  it('a late challenge link is not saved in the browser of whoever is there now', async () => {
    for (const next of ['nobody', 'another player', 'the same player again'] as const) {
      localStorage.clear();
      const answer = held<ReturnType<typeof sentAnswer>>();
      vi.spyOn(gameApi, 'createChallenge').mockReturnValueOnce(answer.promise).mockReturnValue(new Promise(() => {}));
      start({ game: 'chess', with: { kind: 'email', email: 'friend@example.test' } });

      forgetRequests();
      if (next === 'another player') start(TABLE, BERIT);
      if (next === 'the same player again') start(CHESS);
      answer.resolve(linkAnswer());
      await settled();

      expect(JSON.stringify({ ...localStorage }), next).not.toContain(TOKEN);
      expect(JSON.stringify({ ...sessionStorage }), next).not.toContain(TOKEN);
      if (next === 'the same player again') expect(startRequest('p-arne')).toMatchObject({ state: 'sending', intent: CHESS });
      forgetRequests();
      vi.restoreAllMocks();
    }
  });

  it('a late 401 does not turn away the player who is there now: start, creation and replacement', async () => {
    const who = new ApiError(401, 'unauthorized', 'Who?');
    for (const next of ['another player', 'the same player again'] as const) {
      const starting = held<never>();
      const creating = held<never>();
      const replacing = held<never>();
      vi.spyOn(gameApi, 'createChallenge').mockReturnValueOnce(starting.promise).mockReturnValue(new Promise(() => {}));
      vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValueOnce(creating.promise).mockReturnValue(new Promise(() => {}));
      vi.spyOn(gameApi, 'replaceFriendInvitation').mockReturnValueOnce(replacing.promise).mockReturnValue(new Promise(() => {}));
      const oldRejected = vi.fn();
      const old = { identity: ARNE, onIdentityRejected: oldRejected };
      sendStart(old, CHESS, 'challenges', noAsk);
      createFriendInvitation(old, 20);
      starting.reject(who);
      creating.reject(who);
      await settled();
      expect(oldRejected).toHaveBeenCalledTimes(2); // in its own session it is reported, as before
      oldRejected.mockClear();

      // A second round, this time answered only after the session is over.
      forgetRequests();
      const late = { start: held<never>(), create: held<never>() };
      vi.mocked(gameApi.createChallenge).mockReturnValueOnce(late.start.promise);
      vi.mocked(gameApi.createFriendInvitation).mockReturnValueOnce(late.create.promise);
      sendStart(old, CHESS, 'challenges', noAsk);
      createFriendInvitation(old, 20);
      forgetRequests();
      replaceFriendInvitation(old, 'inv-1');
      forgetRequests();

      const now = next === 'another player' ? BERIT : ARNE;
      start(CHESS, now);
      createFriendInvitation(sender(now), 20);
      forgetRequests();
      replaceFriendInvitation(sender(now), 'inv-1'); // the same invitation, in the new session
      late.start.reject(who);
      late.create.reject(who);
      replacing.reject(who);
      await settled();

      expect(oldRejected, next).not.toHaveBeenCalled();
      expect(rejected, next).not.toHaveBeenCalled();
      expect(inviteRequest(now.playerId).replacing, next).toBe('inv-1'); // still on its way, untouched
      forgetRequests();
      vi.restoreAllMocks();
    }
  });

  it('a start that was still asking how the backend starts games is never sent once its player has left', async () => {
    for (const next of ['nobody', 'another player', 'the same player again'] as const) {
      const how = held<'challenges' | 'legacy'>();
      const challenge = vi.spyOn(gameApi, 'createChallenge').mockReturnValue(new Promise(() => {}));
      const table = vi.spyOn(gameApi, 'createTable').mockReturnValue(new Promise(() => {}));
      const withFriend = vi.spyOn(gameApi, 'createGameWith').mockReturnValue(new Promise(() => {}));
      sendStart(sender(), CHESS, 'unknown', () => how.promise);

      forgetRequests();
      if (next === 'another player') start(TABLE, BERIT);
      if (next === 'the same player again') start(TABLE);
      how.resolve(next === 'nobody' ? 'legacy' : 'challenges');
      await settled();

      // Only what the player who is there now asked for has gone out; nothing with the old intent.
      expect(table, next).not.toHaveBeenCalled();
      expect(withFriend, next).not.toHaveBeenCalled();
      expect(challenge.mock.calls.map((call) => call[2]), next).toEqual(next === 'nobody' ? [] : [{ type: 'yatzy', mode: 'free', friendPlayerIds: ['p-harald', 'p-ingrid'] }]);
      forgetRequests();
      vi.restoreAllMocks();
    }
  });

  it('late answers to a friend creation and a replacement reach nobody, also when the same player is back with the same request under way', async () => {
    const created = held<ReturnType<typeof invitationAnswer>>();
    const replaced = held<ReturnType<typeof invitationAnswer>>();
    vi.spyOn(gameApi, 'createFriendInvitation').mockReturnValueOnce(created.promise).mockReturnValue(new Promise(() => {}));
    vi.spyOn(gameApi, 'replaceFriendInvitation').mockReturnValueOnce(replaced.promise).mockReturnValue(new Promise(() => {}));
    replaceFriendInvitation(sender(), 'inv-1');
    forgetRequests();
    createFriendInvitation(sender(), 20);
    forgetRequests();

    // Arne is back and replaces the same invitation again; its answer has not come.
    replaceFriendInvitation(sender(), 'inv-1');
    replaced.resolve(invitationAnswer('inv-1', TOKEN));
    created.resolve(invitationAnswer('inv-9', TOKEN));
    await settled();
    expect(inviteRequest('p-arne')).toMatchObject({ replacing: 'inv-1', fresh: null, creating: null });
  });
});
