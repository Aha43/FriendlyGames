// Words for challenges (#134): what a challenge is to, who it waits for, what a notice says.
import { typeLabel } from '../games/registry';
import { LANGUAGE_LABELS } from '../games/wordduel';
import { listNames, MODE_LABELS } from '../games/yatzy';
import type { Challenge, DeclinePreset, Notice } from './gameApi';

export const PRESET_LABELS: Record<DeclinePreset, string> = {
  unknown_game: 'I don’t know this game',
  no_time: 'No time right now, let’s play later',
};
export const REASON_MAX = 200;

/** "Chess", "Fischer Random", "Yatzy (Forced)", "Word duel (Norwegian)". */
export function challengeGame(challenge: Pick<Challenge, 'type' | 'mode' | 'language'>): string {
  if (challenge.language && LANGUAGE_LABELS[challenge.language]) return `${typeLabel(challenge.type)} (${LANGUAGE_LABELS[challenge.language]})`;
  return challenge.mode ? `${typeLabel(challenge.type)} (${MODE_LABELS[challenge.mode]})` : typeLabel(challenge.type);
}

/**
 * How moves are sent in the game a chess challenge is for (#191), as the server says: shown
 * before anyone accepts. Nothing where the server does not say (another game type, or a backend
 * from before the setting): a missing setting is unconfirmed, never guessed to be on.
 */
export function graceLine(challenge: { moveGrace?: boolean }): string {
  if (challenge.moveGrace === true) return 'Each move waits 5 seconds before it is sent, with Undo.';
  if (challenge.moveGrace === false) return 'Moves are sent at once, without Undo.';
  return '';
}

/** What a Word duel is, where someone is asked to accept one. */
export const DUEL_SETUP = 'You each choose a secret five-letter word for the other to find, then guess in your own time.';

/** The invited players other than the viewer and the host, by name; a link seat nobody has taken is "the friend you send the link to". */
const nameOf = (challenge: Challenge, position: number, me: string): string => {
  const seat = challenge.seats.find((s) => s.position === position)!;
  if (!seat.player) return 'whoever opens your link';
  return seat.player.id === me ? 'you' : seat.player.displayName;
};

/** Who has accepted and who is still to answer, e.g. "Accepted: Ingrid. Waiting for: you and Harald." */
export function readiness(challenge: Challenge, me: string): string {
  const guests = challenge.seats.filter((s) => s.position !== 0);
  const accepted = guests.filter((s) => s.response === 'accepted').map((s) => nameOf(challenge, s.position, me));
  const waiting = guests.filter((s) => s.response === 'pending').map((s) => nameOf(challenge, s.position, me));
  return [accepted.length ? `Accepted: ${listNames(accepted)}.` : '', waiting.length ? `Waiting for: ${listNames(waiting)}.` : ''].filter(Boolean).join(' ');
}

/** What the game will be: colours for chess, the mode and turn order for a table, the words for a duel. */
export function setup(challenge: Challenge, me: string): string {
  if (challenge.type === 'wordduel') return `Two players. ${DUEL_SETUP}`;
  if (challenge.seats.some((s) => s.seat === 'white')) {
    const white = challenge.seats.find((s) => s.seat === 'white')!;
    const mine = challenge.seats.find((s) => s.player?.id === me);
    if (!mine) return '';
    const other = challenge.seats.find((s) => s !== mine)!;
    const otherName = other.player?.displayName ?? 'Your friend';
    return mine === white ? `You play White. ${otherName} plays Black.` : `You play Black. ${otherName} plays White.`;
  }
  const order = challenge.seats.map((s) => nameOf(challenge, s.position, me));
  return `${challenge.seats.length} players. Turn order: ${order.join(', ')}.`;
}

/** A notice in a few words, for its one line in Your games: who did what. */
export function noticeHeadline(notice: Notice): string {
  const game = challengeGame(notice);
  if (!notice.actor) return `A ${game} challenge ended without a game`;
  return `${notice.actor.displayName} ${notice.kind === 'challenge_declined' ? 'declined' : 'cancelled'} the ${game} challenge`;
}

/** What a notice says, in one sentence, with the reason if one was given. */
export function noticeText(notice: Notice): string {
  const game = challengeGame(notice);
  const reason = notice.reason?.preset ? PRESET_LABELS[notice.reason.preset] : notice.reason?.text;
  if (!notice.actor) return `A ${game} challenge ended without a game: that rematch had already started another way.`;
  const who = notice.actor.displayName;
  return notice.kind === 'challenge_declined'
    ? `${who} declined the ${game} challenge${reason ? `: “${reason}”` : '.'} It is cancelled for everyone; no game was started.`
    : `${who} cancelled the ${game} challenge. No game was started.`;
}

