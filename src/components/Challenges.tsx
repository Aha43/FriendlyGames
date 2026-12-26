// Challenges in Your games (#134): invitations waiting for this player's answer, challenges they
// sent or accepted that wait for others, and notices that one ended without a game. A challenge
// is not a game: nothing here can be played, and only an explicit Accept ever accepts.
import { useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { typeLabel } from '../games/registry';
import { listNames } from '../games/yatzy';
import { challengeGame, graceLine, noticeHeadline, noticeText, PRESET_LABELS, readiness, REASON_MAX, setup } from '../shared/challenges';
import { ApiError, gameApi, NetworkError, type Challenge, type DeclinePreset, type DeclineReason, type Notice } from '../shared/gameApi';
import { challengeLink, forgetInvitation, invitationFor, type Identity } from '../shared/identity';
import { navigate } from '../shared/route';
import { useStillHere } from '../shared/stillHere';
import { LinkShare } from './InvitationShare';

const isMomentary = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);
const UNCONFIRMED = 'the game server didn’t answer. Trying again is safe; nothing is done twice.';

/** What a failed answer means, in words; `null` when the caller should just show the refreshed list. */
function refusal(e: unknown, action: string): string {
  if (isMomentary(e)) return `Couldn’t confirm ${action}: ${UNCONFIRMED}`;
  if (e instanceof ApiError) {
    if (e.code === 'challenge_closed') return 'This challenge was declined or cancelled in the meantime. No game was started.';
    if (e.code === 'challenge_started') return 'Everyone had already accepted: the game has started. You’ll find it in Your games.';
    if (e.code === 'rematch_exists') return 'That rematch has already started. You’ll find it in Your games.';
    if (e.code === 'game_deleted') return 'The game this challenge led to has been deleted.';
    if (e.code === 'challenge_not_found') return 'This challenge is no longer there.';
    if (e.code === 'unsupported_game') return e.message;
  }
  return 'That didn’t work. Please try again.';
}

interface CardProps {
  identity: Identity;
  challenge: Challenge;
  /** Something changed on the server: load the lists again. */
  onChanged: () => void;
  onIdentityRejected: () => void;
}

/**
 * Accept and Decline for a challenge awaiting this player, or (for one they already accepted)
 * a way to decline after all. Used in the lobby, on a finished game for its rematch, and on the
 * challenge link page through `accept`/`decline` of its own.
 */
export function Answer({
  name,
  multiplayer,
  accepted,
  onAccept,
  onDecline,
}: {
  /** The host's name. */
  name: string;
  /** More than one guest: declining ends it for the others too, and they are told. */
  multiplayer: boolean;
  /** This player has already accepted: only declining after all is offered. */
  accepted: boolean;
  /**
   * Resolves when done; throws what the server answered. Both are safe to repeat. `here` says
   * whether the player is still on the page they answered from: a late reply acts only if so.
   */
  onAccept: (here: () => boolean) => Promise<void>;
  onDecline: (reason: DeclineReason, here: () => boolean) => Promise<void>;
}) {
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<'none' | DeclinePreset | 'text'>('none');
  const [text, setText] = useState('');
  const sending = useRef(false);
  const id = useId();
  const mark = useStillHere();

  async function run(kind: 'accept' | 'decline', action: (here: () => boolean) => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(kind);
    setError(null);
    const here = mark();
    try {
      await action(here);
    } catch (e) {
      if (here()) setError(refusal(e, kind === 'accept' ? 'that you accepted' : 'that you declined'));
    } finally {
      sending.current = false;
      if (here()) setBusy(null);
    }
  }

  function decline(event: FormEvent) {
    event.preventDefault();
    const written = text.trim();
    const reason: DeclineReason = choice === 'text' ? (written ? { text: written } : {}) : choice === 'none' ? {} : { preset: choice };
    void run('decline', (here) => onDecline(reason, here));
  }

  if (declining) {
    return (
      <form className="decline-form" onSubmit={decline}>
        <fieldset disabled={busy !== null}>
          <legend>Decline {name}’s challenge?</legend>
          <p className="fine-print-inline">
            {multiplayer ? 'Declining cancels this challenge for everyone invited. ' : ''}
            {name}
            {multiplayer ? ' and anyone who has accepted are' : ' is'} told that you declined, with your reason if you give one. No game is
            started and nothing is recorded as a loss.
          </p>
          {(['none', 'unknown_game', 'no_time', 'text'] as const).map((option) => (
            <label key={option} className="type-option">
              <input type="radio" name={`${id}-reason`} value={option} checked={choice === option} onChange={() => setChoice(option)} />
              {option === 'none' ? 'No reason' : option === 'text' ? 'Write a short reason' : PRESET_LABELS[option]}
            </label>
          ))}
          {choice === 'text' && (
            <label className="decline-text">
              Your reason, as plain text
              <input value={text} onChange={(e) => setText(e.target.value)} maxLength={REASON_MAX} aria-describedby={`${id}-count`} autoComplete="off" />
              <span id={`${id}-count`} className="fine-print-inline">
                {[...text].length} of {REASON_MAX} characters
              </span>
            </label>
          )}
        </fieldset>
        <p className="form-error" role="alert">
          {error}
        </p>
        <div className="button-row">
          <button type="submit" className="button button-primary" disabled={busy !== null}>
            {busy === 'decline' ? 'Declining…' : error ? 'Try again' : 'Decline'}
          </button>
          <button type="button" className="button" disabled={busy !== null} onClick={() => (setDeclining(false), setError(null))}>
            Keep it
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      <p className="form-error" role="alert">
        {error}
      </p>
      <div className="button-row">
        {!accepted && (
          <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => run('accept', onAccept)}>
            {busy === 'accept' ? 'Accepting…' : error ? 'Try again' : 'Accept'}
          </button>
        )}
        <button type="button" className={accepted ? 'button button-quiet' : 'button'} disabled={busy !== null} onClick={() => (setDeclining(true), setError(null))}>
          {accepted ? 'Decline after all…' : 'Decline…'}
        </button>
      </div>
    </>
  );
}

/** A challenge waiting for this player's answer, or one they accepted that waits for others. */
export function GuestChallenge({ identity, challenge, onChanged, onIdentityRejected }: CardProps) {
  const host = challenge.host.displayName;
  const accepted = challenge.yourResponse === 'accepted';
  const guard = async <T,>(here: () => boolean, call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (e) {
      if (!here()) throw e;
      if (e instanceof ApiError && e.status === 401) onIdentityRejected();
      // The lists are stale whenever the server refuses: show where things stand now.
      else if (e instanceof ApiError) onChanged();
      throw e;
    }
  };
  return (
    <li className="challenge">
      <p className="challenge-title">{accepted ? `${host}’s ${challengeGame(challenge)} challenge` : `${host} challenges you to ${challengeGame(challenge)}`}</p>
      <p className="challenge-meta">
        {setup(challenge, identity.playerId)} {graceLine(challenge)}
      </p>
      <p className="challenge-meta">
        {accepted ? 'You accepted. ' : ''}
        {readiness(challenge, identity.playerId)} The game starts when everyone has accepted.
      </p>
      <Answer
        name={host}
        multiplayer={challenge.seats.length > 2}
        accepted={accepted}
        onAccept={(here) =>
          guard(here, async () => {
            const { game } = await gameApi.acceptChallenge(identity.credential, challenge.id);
            // Gone elsewhere meanwhile: the game is in their lobby, and they are not pulled back.
            if (!here()) return;
            onChanged();
            // The last acceptance: the game exists now, and this player goes to it.
            if (game) navigate(`#/game/${game.id}`);
          })
        }
        onDecline={(reason, here) =>
          guard(here, async () => {
            await gameApi.declineChallenge(identity.credential, challenge.id, reason);
            if (here()) onChanged();
          })
        }
      />
    </li>
  );
}

/** A challenge this player sent: who it waits for, its link if it has one, and Cancel. */
export function HostChallenge({ identity, challenge, onChanged, onIdentityRejected }: CardProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const guests = challenge.seats.filter((s) => s.position !== 0);
  const byLink = guests.some((s) => s.player === null);
  const token = byLink ? invitationFor(identity.credential, challenge.id) : null;
  const names = guests.map((s) => s.player?.displayName ?? 'a friend, by link');
  const someoneAccepted = guests.some((s) => s.response === 'accepted');
  const mark = useStillHere();

  async function cancel() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const here = mark();
    try {
      await gameApi.cancelChallenge(identity.credential, challenge.id);
      forgetInvitation(identity.credential, challenge.id);
      if (here()) onChanged();
    } catch (e) {
      if (!here()) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      setError(refusal(e, 'that it was cancelled'));
      if (e instanceof ApiError) onChanged();
    } finally {
      sending.current = false;
      if (here()) setBusy(false);
    }
  }

  return (
    <li className="challenge">
      <p className="challenge-title">
        Your {challengeGame(challenge)} challenge to {listNames(names)}
      </p>
      <p className="challenge-meta">
        {setup(challenge, identity.playerId)} {graceLine(challenge)}
      </p>
      <p className="challenge-meta">{readiness(challenge, identity.playerId)} The game starts when everyone has accepted.</p>
      {challenge.invitedEmail && (
        <p className="invited-email">
          You invited <strong className="invited-address">{challenge.invitedEmail}</strong>. <span className="muted">Only you see this.</span>
        </p>
      )}
      {byLink &&
        (token ? (
          <LinkShare link={challengeLink(token)} shareTitle={`${typeLabel(challenge.type)} in the park`}>
            Send this link to your friend yourself, by message or email. They see who invites them and choose to accept or decline. It
            works for the first person who answers, so share it only with them.
          </LinkShare>
        ) : (
          <p className="fine-print-inline">
            The link was shown where you created this challenge, and this device doesn’t have it. To get a new link, cancel this
            challenge and send a new one.
          </p>
        ))}
      <p className="form-error" role="alert">
        {error}
      </p>
      {confirming ? (
        <div className="confirm" role="group" aria-label="Confirm cancelling the challenge">
          <span>
            Cancel this challenge? Nobody can accept it afterwards{someoneAccepted ? ', and those who accepted are told' : ''}. No game is
            started.
          </span>
          <button type="button" className="button button-primary" disabled={busy} onClick={cancel}>
            {busy ? 'Cancelling…' : error ? 'Try again' : 'Cancel challenge'}
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => (setConfirming(false), setError(null))}>
            Keep it
          </button>
        </div>
      ) : (
        <div className="button-row">
          <button type="button" className="button button-quiet" onClick={() => setConfirming(true)}>
            Cancel challenge…
          </button>
        </div>
      )}
    </li>
  );
}

/** Notices stay, also across reloads, until this player dismisses them. */
export function Notices({ identity, notices, onChanged, onIdentityRejected }: { identity: Identity; notices: Notice[]; onChanged: () => void; onIdentityRejected: () => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const mark = useStillHere();
  if (notices.length === 0) return null;

  async function dismiss(id: string) {
    setBusy(id);
    setFailed(null);
    const here = mark();
    try {
      // Safe to repeat: dismissing a notice that is already gone changes nothing.
      await gameApi.acknowledgeNotice(identity.credential, id);
      if (here()) onChanged();
    } catch (e) {
      if (!here()) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      setFailed(id);
    } finally {
      if (here()) setBusy(null);
    }
  }

  return (
    <ul className="notices" aria-label="News about your challenges">
      {notices.map((notice) => (
        <li key={notice.id} className="banner notice">
          {/* One line each, so news never pushes the games off the screen; the rest opens on request (#156). */}
          <details className="notice-more">
            <summary>{noticeHeadline(notice)}</summary>
            <p>{noticeText(notice)}</p>
          </details>
          {failed === notice.id && (
            <p className="form-error" role="alert">
              Couldn’t dismiss it: the game server didn’t answer. It stays here; try again.
            </p>
          )}
          <button type="button" className="button button-quiet" disabled={busy === notice.id} onClick={() => dismiss(notice.id)}>
            {busy === notice.id ? 'Dismissing…' : 'Dismiss'}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * One list of challenges in Your games: those awaiting this player's answer (Needs you), or those
 * they sent or accepted that wait for others (Waiting). `shown` opens it a few at a time (#156).
 */
export default function ChallengeList({
  identity,
  challenges,
  shown,
  label,
  listRef,
  onChanged,
  onIdentityRejected,
}: {
  identity: Identity;
  challenges: Challenge[];
  shown: number;
  label: string;
  listRef?: Ref<HTMLUListElement>;
  onChanged: () => void;
  onIdentityRejected: () => void;
}) {
  return (
    <ul className="challenges" aria-label={label} ref={listRef}>
      {challenges.slice(0, shown).map((challenge) =>
        challenge.yourResponse === 'host' ? (
          <HostChallenge key={challenge.id} identity={identity} challenge={challenge} onChanged={onChanged} onIdentityRejected={onIdentityRejected} />
        ) : (
          <GuestChallenge key={challenge.id} identity={identity} challenge={challenge} onChanged={onChanged} onIdentityRejected={onIdentityRejected} />
        ),
      )}
    </ul>
  );
}
