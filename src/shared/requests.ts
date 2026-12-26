// Requests that start something for a player (#157): a game or challenge, and a friend invitation.
//
// The forms that make them open and close; the requests must not depend on a form still being
// there. So this module sends them and keeps what is known about each: what was asked for, its
// request ID, and how it went. An answer arrives here whether or not anything is showing it,
// after Close, after Back, after opening a table. Trying again uses the same request ID, so the
// server answers with what it already did instead of doing it twice.
//
// All of it is in memory, for the life of the page. A reload forgets it, as it always did; what
// survives a reload is what already did (challenge links saved in the browser, pending friend
// invitations that can be replaced). Nothing here is stored, and one player's requests are never
// shown to, or settled for, another.
import { useSyncExternalStore } from 'react';
import { typeLabel, type GameType } from '../games/registry';
import { LANGUAGE_LABELS } from '../games/wordduel';
import { listNames, MODE_LABELS } from '../games/yatzy';
import type { Starts } from './contract';
import { ApiError, gameApi, NetworkError, type DuelLanguage } from './gameApi';
import { rememberInvitation, type Identity } from './identity';
import { newRequestId } from './requestId';

// ---------- what was asked for ----------

type With = { kind: 'player'; id: string; name: string } | { kind: 'email'; email: string };

export type StartIntent =
  /**
   * Chess and Fischer Random. `moveGrace` is the Undo-before-sending choice (#191), present only
   * where the backend said it knows the setting when the form was filled in: without it nothing
   * is asked and nothing is sent. Another choice is another request.
   */
  | { game: GameType; with: With; moveGrace?: boolean }
  | { game: 'yatzy'; mode: 'forced' | 'free'; guests: { id: string; name: string }[] }
  /** Word duel (#177): one opponent and a language. Another language is another request. */
  | { game: 'wordduel'; language: DuelLanguage; with: With };

/** The same start again: same game, same people in the same order, same language. Anything else is a new request. */
export function sameIntent(a: StartIntent, b: StartIntent): boolean {
  if (a.game === 'yatzy' || b.game === 'yatzy') {
    return a.game === 'yatzy' && b.game === 'yatzy' && a.mode === b.mode && a.guests.map((g) => g.id).join() === b.guests.map((g) => g.id).join();
  }
  if (a.game !== b.game || a.with.kind !== b.with.kind) return false;
  if (a.game === 'wordduel' && b.game === 'wordduel' && a.language !== b.language) return false;
  if (a.game !== 'wordduel' && b.game !== 'wordduel' && a.moveGrace !== b.moveGrace) return false;
  return a.with.kind === 'player' ? b.with.kind === 'player' && a.with.id === b.with.id : b.with.kind === 'email' && a.with.email === b.with.email;
}

/** In words: "Chess with Harald", "Yatzy (Free) with Harald and Ingrid", "Word duel (Norwegian) with a friend you invite by link". */
export function describeIntent(intent: StartIntent): string {
  if (intent.game === 'yatzy') return `Yatzy (${MODE_LABELS[intent.mode]}) with ${listNames(intent.guests.map((g) => g.name))}`;
  const game = intent.game === 'wordduel' ? `${typeLabel(intent.game)} (${LANGUAGE_LABELS[intent.language]})` : typeLabel(intent.game);
  return `${game} with ${intent.with.kind === 'player' ? intent.with.name : 'a friend you invite by link'}`;
}

// ---------- how it went ----------

export type StartOutcome =
  /**
   * A challenge is waiting for the others; `token` is its link when it was sent by link.
   * `unconfirmed` is set when an Undo choice was asked for and the answer did not say the same
   * (#190: a missing setting means unconfirmed, not "on"): the challenge exists all the same,
   * and is shown, explained and offered for cancelling. It is never quietly made again.
   */
  | { kind: 'sent'; token: string | null; challengeId: string; unconfirmed?: { asked: boolean } }
  /** The game is on: a backend from before challenges, or a retry that arrived after everyone accepted. */
  | { kind: 'started'; gameId: string }
  /** A game from a backend before challenges that waits for the friend to join by link. */
  | { kind: 'created'; gameId: string; token: string | null };

export type StartRecord = { intent: StartIntent; requestId: string } & (
  | { state: 'sending' }
  /** No answer, or the server failed: it may or may not have happened. */
  | { state: 'unconfirmed' }
  /** The server said no. Nothing was started. `seen` as for done. */
  | { state: 'refused'; message: string; seen: boolean }
  /** Done. `seen` once a view has shown it; until then Your games says so. */
  | { state: 'done'; outcome: StartOutcome; seen: boolean }
);

/** A friend invitation link that was just made or replaced. Only its hash is kept by the server. */
export interface FreshLink {
  invitationId: string;
  token: string;
  replaced: boolean;
  /** Shown by a view at least once. */
  seen: boolean;
}

export interface InviteRecord {
  /** The creation under way or unconfirmed, with its request ID. */
  creating: { requestId: string; state: 'sending' | 'unconfirmed' } | null;
  /** The invitation whose link is being replaced. */
  replacing: string | null;
  fresh: FreshLink | null;
  /** What went wrong with the last creation, in words. */
  error: string | null;
  /** What went wrong with the last replacement, and for which invitation. */
  replaceError: { invitationId: string; message: string; gone: boolean } | null;
}

const NO_INVITE: InviteRecord = { creating: null, replacing: null, fresh: null, error: null, replaceError: null };

// ---------- the store ----------

interface Store {
  playerId: string;
  start: StartRecord | null;
  invite: InviteRecord;
}

let store: Store | null = null;
const listeners = new Set<() => void>();

/**
 * Counts the sessions this page has held: it moves on whenever the store is emptied or taken
 * over by another player. A request remembers the session it was made in, and everything it
 * does after waiting (sending, saving a link, reporting a rejected browser, settling) is
 * done only if that session is still the one. Signing out and in again as the same player is
 * a new session too.
 */
let session = 0;

function of(playerId: string): Store {
  if (store?.playerId !== playerId) {
    session += 1;
    store = { playerId, start: null, invite: NO_INVITE };
  }
  return store;
}
function change(playerId: string, next: Partial<Omit<Store, 'playerId'>>) {
  store = { ...of(playerId), ...next };
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Signing out, another identity, a deleted profile, and tests: nothing is carried over, and nothing late can come back. */
export function forgetRequests(): void {
  session += 1;
  store = null;
  for (const listener of listeners) listener();
}

/** Called whenever something about a request changes, for whoever shows lists that depend on it. */
export const onRequestsChanged = subscribe;

export const startRequest = (playerId: string): StartRecord | null => (store?.playerId === playerId ? store.start : null);
export const inviteRequest = (playerId: string): InviteRecord => (store?.playerId === playerId ? store.invite : NO_INVITE);
export const useStartRequest = (playerId: string) => useSyncExternalStore(subscribe, () => startRequest(playerId));
export const useInviteRequest = (playerId: string) => useSyncExternalStore(subscribe, () => inviteRequest(playerId));

const isMomentary = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);

interface Sender {
  identity: Identity;
  /** The server no longer knows this browser. Called even when no view is open. */
  onIdentityRejected: () => void;
}

// ---------- starting a game ----------

/**
 * Sends a start, or sends an unconfirmed one again with its request ID. Answers `false` and does
 * nothing when a start is already on its way, or when an unconfirmed one is for something else:
 * that one is tried again or discarded first.
 */
export function sendStart({ identity, onIdentityRejected }: Sender, intent: StartIntent, starts: Starts, askStarts: () => Promise<Starts>): boolean {
  const { playerId, credential } = identity;
  const current = startRequest(playerId);
  if (current?.state === 'sending') return false;
  if (current?.state === 'unconfirmed' && !sameIntent(current.intent, intent)) return false;
  const requestId = current?.state === 'unconfirmed' ? current.requestId : newRequestId();
  change(playerId, { start: { intent, requestId, state: 'sending' } });

  // Whatever comes back is for this request of this player in this session, or it is for nobody.
  const mine = session;
  const live = () => {
    const now = startRequest(playerId);
    return session === mine && now?.requestId === requestId && now.state === 'sending';
  };
  const settle = (next: StartRecord) => {
    if (live()) change(playerId, { start: next });
  };
  const done = (outcome: StartOutcome) => settle({ intent, requestId, state: 'done', outcome, seen: false });

  void (async () => {
    try {
      const how = starts === 'unknown' ? await askStarts() : starts;
      // The player left while the question was open: nothing is sent in their name any more.
      if (!live()) return;
      if (how === 'unknown') return settle({ intent, requestId, state: 'refused', message: 'Couldn’t reach the game server. Try again.', seen: false });
      if (how === 'challenges') {
        const target =
          intent.game === 'yatzy'
            ? { type: 'yatzy' as const, mode: intent.mode, friendPlayerIds: intent.guests.map((g) => g.id) }
            : intent.game === 'wordduel'
              ? intent.with.kind === 'player'
                ? { type: 'wordduel' as const, language: intent.language, friendPlayerId: intent.with.id }
                : { type: 'wordduel' as const, language: intent.language, friendEmail: intent.with.email }
              : {
                  type: intent.game,
                  ...(intent.with.kind === 'player' ? { friendPlayerId: intent.with.id } : { friendEmail: intent.with.email }),
                  // Only where the form offered the choice; otherwise the field is not sent at all.
                  ...(intent.moveGrace === undefined ? {} : { moveGrace: intent.moveGrace }),
                };
        const { challenge, link } = await gameApi.createChallenge(credential, requestId, target);
        if (!live()) return;
        // A retry that arrives after everyone has accepted: the game is already there.
        if (challenge.state === 'started' && challenge.gameId) return done({ kind: 'started', gameId: challenge.gameId });
        // Saved in this browser at once, so the link is there under Waiting whatever happens to the view.
        if (link) rememberInvitation(identity.credential, challenge.id, link.token);
        const asked = intent.game !== 'yatzy' && intent.game !== 'wordduel' ? intent.moveGrace : undefined;
        const unconfirmed = asked !== undefined && challenge.moveGrace !== asked ? { unconfirmed: { asked } } : {};
        return done({ kind: 'sent', token: link?.token ?? null, challengeId: challenge.id, ...unconfirmed });
      }
      // A duel starts by a challenge and in no other way: a backend from before challenges cannot play it.
      if (intent.game === 'wordduel') return settle({ intent, requestId, state: 'refused', message: DUEL_UNAVAILABLE, seen: false });
      if (intent.game === 'yatzy') {
        const { game } = await gameApi.createTable(credential, intent.mode, intent.guests.map((g) => g.id), requestId);
        return done({ kind: 'started', gameId: game.id });
      }
      if (intent.with.kind === 'player') {
        const { game } = await gameApi.createGameWith(credential, intent.with.id, requestId, intent.game);
        return done({ kind: 'started', gameId: game.id });
      }
      const { game, invitation } = await gameApi.createGame(credential, intent.with.email, requestId, intent.game);
      if (!live()) return;
      if (invitation) rememberInvitation(identity.credential, game.id, invitation.token);
      done({ kind: 'created', gameId: game.id, token: invitation?.token ?? null });
    } catch (e) {
      if (!live()) return;
      if (e instanceof ApiError && e.status === 401) {
        settle({ intent, requestId, state: 'unconfirmed' });
        return onIdentityRejected();
      }
      if (isMomentary(e)) return settle({ intent, requestId, state: 'unconfirmed' });
      settle({ intent, requestId, state: 'refused', message: startRefusal(e, intent), seen: false });
    }
  })();
  return true;
}

/** A view is showing how the start went. */
export function markStartSeen(playerId: string): void {
  const current = startRequest(playerId);
  if ((current?.state === 'done' || current?.state === 'refused') && !current.seen) change(playerId, { start: { ...current, seen: true } });
}

/** A start that has ended, one way or the other, and that the player has been shown. */
export const startIsOver = (record: StartRecord | null): boolean => (record?.state === 'done' || record?.state === 'refused') && record.seen;

/**
 * Forget a start that is no longer on its way: done, refused, or unconfirmed and given up.
 * Giving up an unconfirmed one does not undo it: if it was sent, it is under Waiting.
 */
export function discardStart(playerId: string): void {
  if (startRequest(playerId) && startRequest(playerId)?.state !== 'sending') change(playerId, { start: null });
}

/** A retry reached the server after the game it made was deleted (#93). The next start is a new game. */
const GAME_DELETED = 'That game was started and has since been deleted. Start again if you want a new one.';
const TABLE_DELETED = 'That table was started and has since been deleted. Start again if you want a new one.';

/** The backend that answered does not know Word duel: nothing was started, and reloading the site will not change that. */
const DUEL_UNAVAILABLE = 'Word duel isn’t available on the game server yet, so nothing was started. Try again later.';

function startRefusal(e: unknown, intent: StartIntent): string {
  const table = intent.game === 'yatzy';
  if (e instanceof ApiError) {
    if (e.code === 'unsupported_game_type' && intent.game === 'wordduel') return DUEL_UNAVAILABLE;
    if (e.code === 'unsupported_game_type') return table ? 'Yatzy isn’t available here yet. Reload the page to update.' : 'This game type isn’t available here. Reload the page to update.';
    if (e.code === 'unsupported_game') return e.message;
    if (e.code === 'opponent_not_found') return table ? 'You can only seat people you’ve already played a game with.' : 'You have no earlier game with that player. Invite them by email instead.';
    if (e.code === 'request_id_reused') return 'Couldn’t start that game. Please try again.';
    if (e.code === 'game_deleted') return table ? TABLE_DELETED : GAME_DELETED;
    if (e.code === 'challenge_limit') return e.message;
    if (e.code === 'challenge_closed') return 'That challenge was declined or cancelled in the meantime. Send a new one if you still want to play.';
  }
  if (table) return 'Couldn’t start that table. Please try again.';
  return intent.with.kind === 'email' ? 'Please enter your friend’s email address.' : 'Couldn’t start that game. Please try again.';
}

// ---------- inviting a friend ----------

const UNCONFIRMED = 'the game server didn’t answer. Trying again is safe';

/**
 * Creates a friend invitation, or tries an unconfirmed creation again with its request ID. The
 * link that comes back is kept here, so it can be shown when the view is opened again: the
 * server keeps only its hash and can never show it a second time.
 */
export function createFriendInvitation({ identity, onIdentityRejected }: Sender, limit: number): boolean {
  const { playerId, credential } = identity;
  const invite = inviteRequest(playerId);
  if (invite.creating?.state === 'sending' || invite.replacing) return false;
  const requestId = invite.creating?.requestId ?? newRequestId();
  change(playerId, { invite: { ...invite, creating: { requestId, state: 'sending' }, error: null } });
  const mine = session;
  const live = () => {
    const now = inviteRequest(playerId);
    return session === mine && now.creating?.requestId === requestId && now.creating.state === 'sending';
  };
  const settle = (next: Partial<InviteRecord>) => {
    if (live()) change(playerId, { invite: { ...inviteRequest(playerId), ...next } });
  };

  void (async () => {
    try {
      const { invitation } = await gameApi.createFriendInvitation(credential, requestId);
      settle({ creating: null, fresh: { invitationId: invitation.id, token: invitation.token, replaced: false, seen: false } });
    } catch (e) {
      if (!live()) return;
      if (e instanceof ApiError && e.status === 401) {
        settle({ creating: { requestId, state: 'unconfirmed' } });
        return onIdentityRejected();
      }
      if (isMomentary(e)) {
        return settle({
          creating: { requestId, state: 'unconfirmed' },
          error: `Couldn’t confirm whether the invitation was created: ${UNCONFIRMED}; it won’t create a second invitation.`,
        });
      }
      const code = e instanceof ApiError ? e.code : '';
      settle({
        creating: null,
        error:
          code === 'friend_invitation_limit'
            ? `You have ${limit} invitations waiting, which is the most you can have. Replace one of them below to get a new link.`
            : code === 'friend_invitation_accepted'
              ? 'That invitation was created and has already been accepted. Your friend is under Play with.'
              : code === 'friend_invitation_expired'
                ? 'That invitation has expired. Create a new one.'
                : 'Couldn’t create an invitation. Please try again.',
      });
    }
  })();
  return true;
}

/** Replaces an invitation's link. Safe to repeat: replacing again gives another new link for the same invitation. */
export function replaceFriendInvitation({ identity, onIdentityRejected }: Sender, invitationId: string): boolean {
  const { playerId, credential } = identity;
  const invite = inviteRequest(playerId);
  if (invite.creating?.state === 'sending' || invite.replacing) return false;
  change(playerId, { invite: { ...invite, replacing: invitationId, replaceError: null } });
  const mine = session;
  const live = () => session === mine && inviteRequest(playerId).replacing === invitationId;
  const settle = (next: Partial<InviteRecord>) => {
    if (live()) change(playerId, { invite: { ...inviteRequest(playerId), replacing: null, ...next } });
  };

  void (async () => {
    try {
      const { invitation } = await gameApi.replaceFriendInvitation(credential, invitationId);
      settle({ fresh: { invitationId: invitation.id, token: invitation.token, replaced: true, seen: false } });
    } catch (e) {
      if (!live()) return;
      if (e instanceof ApiError && e.status === 401) {
        settle({});
        return onIdentityRejected();
      }
      if (isMomentary(e)) {
        return settle({
          replaceError: { invitationId, gone: false, message: `Couldn’t confirm whether the link was replaced: ${UNCONFIRMED}. The old link may already have stopped working.` },
        });
      }
      // Accepted or expired while the question was open: nothing to replace any more.
      settle({
        replaceError: {
          invitationId,
          gone: true,
          message:
            e instanceof ApiError && e.code === 'friend_invitation_accepted'
              ? 'That invitation has just been accepted, so there is nothing to replace. Your friend is under Play with.'
              : 'That invitation is no longer waiting (it may have expired). Create a new one if you need a link.',
        },
      });
    }
  })();
  return true;
}

function changeInvite(playerId: string, next: Partial<InviteRecord>) {
  change(playerId, { invite: { ...inviteRequest(playerId), ...next } });
}

/** A view is showing the new link. */
export function markLinkSeen(playerId: string): void {
  const { fresh } = inviteRequest(playerId);
  if (fresh && !fresh.seen) changeInvite(playerId, { fresh: { ...fresh, seen: true } });
}
/** The player is done with the new link. It cannot be shown again; the invitation can be replaced. */
export const dismissLink = (playerId: string) => changeInvite(playerId, { fresh: null });
export const clearInviteError = (playerId: string) => changeInvite(playerId, { error: null });
export const clearReplaceError = (playerId: string) => changeInvite(playerId, { replaceError: null });
/**
 * Give up an unconfirmed creation. It may still have been made: if so it is in the list of
 * waiting invitations, where its link can be replaced.
 */
export function discardInvitation(playerId: string): void {
  if (inviteRequest(playerId).creating?.state === 'unconfirmed') changeInvite(playerId, { creating: null, error: null });
}
