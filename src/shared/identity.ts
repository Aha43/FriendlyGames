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

/** Returns false when the browser will not store it (e.g. storage disabled). */
export function saveIdentity(identity: Identity): boolean {
  return write(IDENTITY_KEY, identity);
}

export function forgetIdentity(): void {
  write(IDENTITY_KEY, null);
  write(INVITES_KEY, null);
  write(DELETION_KEY, null);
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

export function rememberProfileDeletion(pending: PendingProfileDeletion): void {
  write(DELETION_KEY, pending);
}

/** The unanswered deletion request of this player, if any. */
export function pendingProfileDeletion(playerId: string): PendingProfileDeletion | null {
  const pending = read<PendingProfileDeletion>(DELETION_KEY);
  if (!pending || pending.playerId !== playerId || typeof pending.requestId !== 'string') return null;
  return { playerId, requestId: pending.requestId, ...(typeof pending.sentAt === 'number' ? { sentAt: pending.sentAt } : {}) };
}

// Signed out while a deletion request was unanswered: the account data is gone from this browser
// and only this fact stays, so the explanation survives a reload. It names nobody.
export function rememberUnconfirmedSignOut(): void {
  write(DELETION_UNCONFIRMED_KEY, true);
}

export function signedOutUnconfirmed(): boolean {
  return read<boolean>(DELETION_UNCONFIRMED_KEY) === true;
}

export function forgetUnconfirmedSignOut(): void {
  write(DELETION_UNCONFIRMED_KEY, null);
}

export function forgetProfileDeletion(): void {
  write(DELETION_KEY, null);
}

// Invitation tokens are returned once, to the creator. Keep them on the creator's device
// until the friend has joined, so the link can be shared again.
export function rememberInvitation(gameId: string, token: string): void {
  write(INVITES_KEY, { ...(read<Record<string, string>>(INVITES_KEY) ?? {}), [gameId]: token });
}

export function invitationFor(gameId: string): string | null {
  return read<Record<string, string>>(INVITES_KEY)?.[gameId] ?? null;
}

export function forgetInvitation(gameId: string): void {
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
