// The player remembered in this browser. Entering the player's email gives each browser its own
// credential (prototype email entry, docs/backend.md); this one is what the browser sends.

export interface Identity {
  playerId: string;
  displayName: string;
  credential: string;
}

const IDENTITY_KEY = 'friendlygames.identity';
const INVITES_KEY = 'friendlygames.invitations';
const DELETION_KEY = 'friendlygames.profileDeletion';
const DELETION_UNCONFIRMED_KEY = 'friendlygames.profileDeletionUnconfirmed';
const LOGOUT_UNCONFIRMED_KEY = 'friendlygames.logoutUnconfirmed';

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadIdentity(): Identity | null {
  const identity = read<Identity>(IDENTITY_KEY);
  return identity && typeof identity.credential === 'string' && typeof identity.playerId === 'string'
    ? identity
    : null;
}

// What is kept in memory for a session (the statement store, #189) hears here that this tab has
// put another session in its place or ended it. Another tab's doing arrives as a `storage` event.
const sessionListeners = new Set<() => void>();
/** Hear when this tab saves or forgets an identity. */
export function listenForSessionChange(listener: () => void): void {
  sessionListeners.add(listener);
}
const sessionChanged = () => sessionListeners.forEach((listener) => listener());

/** Returns false when the browser will not store it (e.g. storage disabled). */
export function saveIdentity(identity: Identity): boolean {
  const saved = write(IDENTITY_KEY, identity);
  sessionChanged();
  return saved;
}

// Storage is shared by every tab of this site, and a tab can outlive its player: another tab may
// have logged out, or another player may have entered since (#174). So everything kept for an
// account is read and written only by the session it belongs to: each call names the credential
// it acts for, and does nothing unless that is the one stored now. A late answer for a player who
// has left can then never put their links into the next player's browser, or take that player's away.

/** Whether storage still holds the session with this credential. */
export function storedIs(credential: string): boolean {
  return loadIdentity()?.credential === credential;
}

/**
 * Forget the account in this browser: the credential, its invitation links and its note of an
 * unanswered deletion. Only if it is still the one stored; another player's is left alone.
 * Returns whether anything was forgotten.
 */
export function forgetIdentity(credential: string): boolean {
  if (!storedIs(credential)) return false;
  write(IDENTITY_KEY, null);
  write(INVITES_KEY, null);
  write(DELETION_KEY, null);
  sessionChanged();
  return true;
}

// A profile deletion that was sent and not yet answered (#138). Only the request's ID is kept,
// whose it was and when it was last sent: never the typed email. With it the browser can ask,
// after a lost answer or a reload, whether that request went through; the question itself cannot
// delete anything. An answer of "not deleted" to that question is no proof either: the request
// may only be late. So the note stays until the deletion is confirmed, the browser is signed
// out, or the server itself no longer remembers requests that old.
export interface PendingProfileDeletion {
  playerId: string;
  requestId: string;
  /** When it was last sent (ms). Absent on a note that cannot say: such a note is never too old. */
  sentAt?: number;
}

/** How long the server recognises a repeated deletion request (docs/backend.md). */
export const PROFILE_DELETION_MEMORY_MS = 24 * 60 * 60 * 1000;

export function rememberProfileDeletion(credential: string, pending: PendingProfileDeletion): void {
  if (storedIs(credential)) write(DELETION_KEY, pending);
}

/** The unanswered deletion request of this player, if any, as long as this session is the one stored. */
export function pendingProfileDeletion(credential: string, playerId: string): PendingProfileDeletion | null {
  if (!storedIs(credential)) return null;
  const pending = read<PendingProfileDeletion>(DELETION_KEY);
  if (!pending || pending.playerId !== playerId || typeof pending.requestId !== 'string') return null;
  return { playerId, requestId: pending.requestId, ...(typeof pending.sentAt === 'number' ? { sentAt: pending.sentAt } : {}) };
}

// Signed out while a deletion request was unanswered: the account data is gone from this browser
// and only this fact stays, so the explanation survives a reload. It names nobody. `true`: the
// server turned this browser away, which is what a completed deletion looks like. `'logout'`: the
// player logged out themselves (#174), so the request can no longer be asked about from here.
export function rememberUnconfirmedSignOut(how: true | 'logout' = true): void {
  write(DELETION_UNCONFIRMED_KEY, how);
}

export function signedOutUnconfirmed(): boolean {
  return read<boolean>(DELETION_UNCONFIRMED_KEY) === true;
}

/** Logged out with a deletion request unanswered. */
export function loggedOutUnanswered(): boolean {
  return read<string>(DELETION_UNCONFIRMED_KEY) === 'logout';
}

export function forgetUnconfirmedSignOut(): void {
  write(DELETION_UNCONFIRMED_KEY, null);
}

export function forgetProfileDeletion(credential: string): void {
  if (storedIs(credential)) write(DELETION_KEY, null);
}

// Logging out (#174) asks the server to end this browser's credential. Until the server has
// answered, only this fact is kept: no credential, no player. If the answer never comes (offline,
// a closed tab), the browser can still say so after a reload instead of claiming it was done.
export function rememberLogoutUnconfirmed(): void {
  write(LOGOUT_UNCONFIRMED_KEY, true);
}

export function logoutUnconfirmed(): boolean {
  return read<boolean>(LOGOUT_UNCONFIRMED_KEY) === true;
}

export function forgetLogoutUnconfirmed(): void {
  write(LOGOUT_UNCONFIRMED_KEY, null);
}

// Invitation tokens are returned once, to the creator. Keep them on the creator's device
// until the friend has joined, so the link can be shared again.
export function rememberInvitation(credential: string, gameId: string, token: string): void {
  if (!storedIs(credential)) return;
  write(INVITES_KEY, { ...(read<Record<string, string>>(INVITES_KEY) ?? {}), [gameId]: token });
}

export function invitationFor(credential: string, gameId: string): string | null {
  if (!storedIs(credential)) return null;
  return read<Record<string, string>>(INVITES_KEY)?.[gameId] ?? null;
}

export function forgetInvitation(credential: string, gameId: string): void {
  if (!storedIs(credential)) return;
  const invites = read<Record<string, string>>(INVITES_KEY);
  if (!invites?.[gameId]) return;
  delete invites[gameId];
  write(INVITES_KEY, invites);
}

export function invitationLink(token: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#/join/${token}`;
}

/** The link for a friend invitation (#111): its own address, so it is never taken for a game invitation. */
export function friendInvitationLink(token: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#/friend/${token}`;
}

/** The link for a challenge by email (#134): its own address; opening it never accepts. */
export function challengeLink(token: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#/challenge/${token}`;
}

/** Where a pasted invitation leads: a friend or challenge link to its own page, a game link or a bare token to the game. */
export function routeFromInvitation(text: string): string | null {
  const friend = text.trim().match(/#\/friend\/([A-Za-z0-9_-]{43})\s*$/);
  if (friend) return `#/friend/${friend[1]}`;
  const challenge = text.trim().match(/#\/challenge\/([A-Za-z0-9_-]{43})\s*$/);
  if (challenge) return `#/challenge/${challenge[1]}`;
  const token = tokenFromInvitation(text);
  return token ? `#/join/${token}` : null;
}

/** Accepts a full invitation link or a bare token. */
export function tokenFromInvitation(text: string): string | null {
  const match = text.trim().match(/(?:#\/join\/)?([A-Za-z0-9_-]{43})\s*$/);
  return match ? match[1] : null;
}
