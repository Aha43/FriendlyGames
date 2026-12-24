// Deleting the player's own profile (#138), inside their own details. Nothing here is a default:
// the page explains what will happen right now, by name, and the red button stays off until the
// player has typed their own email. Leaving at any point before that changes nothing.
//
// The typed email lives in this component's memory only. It is sent in the request body, and is
// never put in an address, in storage or in a log. What is stored while a request is unanswered
// is the request's ID alone (src/shared/identity.ts), so the outcome can be asked for later.
import { useEffect, useRef, useState } from 'react';
import { ApiError, gameApi, NetworkError, type ProfileDeletion } from '../shared/gameApi';
import { forgetProfileDeletion, pendingProfileDeletion, rememberProfileDeletion, type Identity } from '../shared/identity';
import { useStatements } from '../shared/contract';
import { impactLines } from '../shared/profileDeletion';
import { newRequestId } from '../shared/requestId';

interface DeleteProfileProps {
  identity: Identity;
  /** The player's own email, as the server gave it to them: what the typed one is compared with. */
  email: string;
  titleId: string;
  /** Leave without deleting. */
  onKeep: () => void;
  /** The server confirmed the deletion. */
  onDeleted: () => void;
  onIdentityRejected: () => void;
  /** While a request is on its way the dialog must stay: its answer decides what this browser does next. */
  onBusy: (busy: boolean) => void;
}

type Check = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; deletion: ProfileDeletion };

/** The comparison the server makes too: surrounding spaces and letter case do not matter. */
const sameEmail = (typed: string, own: string) => typed.trim().toLowerCase() === own.trim().toLowerCase() && typed.trim() !== '';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function DeleteProfile({ identity, email, titleId, onKeep, onDeleted, onIdentityRejected, onBusy }: DeleteProfileProps) {
  const [check, setCheck] = useState<Check>({ state: 'loading' });
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // Sent, and no answer: the same request (same ID, same confirmation) is what "Try again" repeats.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  // A request of this player may be unanswered: one sent here, or one noted before this opened.
  // While that is so, no later answer settles what became of it, and its note is kept.
  const uncertain = useRef(false);
  // The same, for the page: while it is so, the dialog says so and never words anything as if
  // that request had been called off. A refusal of a later try does not end it.
  const [unanswered, setUnanswered] = useState(() => pendingProfileDeletion(identity.credential, identity.playerId) !== null);
  const open = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const handlers = useRef({ onDeleted, onIdentityRejected, onBusy });
  useEffect(() => {
    handlers.current = { onDeleted, onIdentityRejected, onBusy };
  });

  async function load() {
    setCheck({ state: 'loading' });
    try {
      const { deletion } = await gameApi.profileDeletionPreview(identity.credential);
      if (open.current) setCheck({ state: 'ready', deletion });
    } catch (e) {
      if (!open.current) return;
      if (e instanceof ApiError && e.status === 401) return handlers.current.onIdentityRejected();
      setCheck({ state: 'failed' });
    }
  }

  useEffect(() => {
    open.current = true;
    // Focus starts on the question, never on a button: Enter or Space right after opening does nothing.
    heading.current?.focus();
    const first = setTimeout(load, 0);
    return () => {
      open.current = false;
      clearTimeout(first);
    };
    // Read once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matches = sameEmail(typed, email);

  async function confirm() {
    if (sending.current || check.state !== 'ready' || !matches) return;
    sending.current = true;
    setBusy(true);
    handlers.current.onBusy(true);
    setError(null);
    // One ID per confirmation; a repeat after a lost answer reuses it, so the server recognises
    // it. So does a confirmation made while an earlier request is still unanswered: whichever
    // arrives, it is the one request this browser remembers.
    const earlier = pendingProfileDeletion(identity.credential, identity.playerId);
    if (earlier) {
      uncertain.current = true;
      setUnanswered(true);
    }
    requestId.current ??= earlier?.requestId ?? newRequestId();
    rememberProfileDeletion(identity.credential, { playerId: identity.playerId, requestId: requestId.current, sentAt: Date.now() });
    try {
      await gameApi.deleteProfile(identity.credential, requestId.current, typed.trim(), check.deletion.impactToken);
      handlers.current.onDeleted();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // Signed out. After an unanswered request that is what a completed deletion looks like;
        // the pending request stays noted so the app can say so as it forgets this account.
        if (!uncertain.current) forgetProfileDeletion(identity.credential);
        return handlers.current.onIdentityRejected();
      }
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        uncertain.current = true;
        if (open.current) {
          setUnanswered(true);
          setUnconfirmed(true);
          setError(
            'Couldn’t confirm whether your profile was deleted: the game server didn’t answer. Trying again is safe: it asks about the same request and can’t delete anything else.',
          );
        }
        return;
      }
      // A clear answer, and it is no: nothing was deleted by this. If every request sent so far
      // is thereby answered, the next confirmation is a new request. If one went unanswered, this
      // answer is to its repeat and says nothing about the first, which may only be late: its
      // note and its ID stay.
      if (!uncertain.current) {
        forgetProfileDeletion(identity.credential);
        requestId.current = null;
      }
      if (!open.current) return;
      setUnconfirmed(false);
      // With an earlier request unanswered, "nothing was deleted" would be more than anyone knows.
      const earlierOpen = uncertain.current;
      const still = ' Your earlier request is still unconfirmed and may yet go through.';
      if (e instanceof ApiError && e.code === 'impact_changed' && e.profileDeletion) {
        setCheck({ state: 'ready', deletion: e.profileDeletion });
        setTyped('');
        setError(
          earlierOpen
            ? `This try was refused: what deleting your profile would do changed while you were deciding.${still} Read what it would do now below; typing your email confirms it again.`
            : 'Nothing was deleted: what deleting your profile would do changed while you were deciding. Read it again below, then type your email to confirm.',
        );
        heading.current?.focus();
      } else if (e instanceof ApiError && (e.code === 'email_mismatch' || e.code === 'email_required')) {
        setTyped('');
        setError(
          earlierOpen
            ? `This try was refused: that is not the email of this profile.${still}`
            : 'Nothing was deleted: that is not the email of this profile.',
        );
      } else {
        setError(
          earlierOpen
            ? `This try was refused by the game server.${still} Close this and try again.`
            : 'Nothing was deleted: the game server refused the request. Close this and try again.',
        );
      }
    } finally {
      sending.current = false;
      if (open.current) setBusy(false);
      handlers.current.onBusy(false);
    }
  }

  const impact = check.state === 'ready' ? check.deletion.impact : null;
  const statementsKept = useStatements();
  const lines = impact ? impactLines(impact) : [];

  return (
    <div className="delete-profile">
      <p className="details-kicker">Delete profile</p>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        Delete your profile, {identity.displayName}?
      </h2>
      <p>
        <strong>This can’t be undone.</strong> Your email, your name and your friends list are removed, and you are
        signed out in every browser.{statementsKept && ' Statements you have written at games are removed too.'}
      </p>

      {unanswered && (
        <p className="banner banner-warning">
          An earlier request to delete this profile was never answered. It could not be confirmed, and it may still go
          through.
        </p>
      )}

      {check.state === 'loading' && <p className="muted">Checking what this would do…</p>}
      {check.state === 'failed' && (
        <p className="banner banner-warning">
          Couldn’t check what this would do, so nothing can be deleted yet.{' '}
          <button type="button" className="text-button" onClick={load}>
            Check again
          </button>
        </p>
      )}

      {impact && (
        <>
          <h3>Your ongoing games</h3>
          {lines.length === 0 ? (
            <p>You have no ongoing games and no open challenges.</p>
          ) : (
            <ul className="delete-profile-impact">
              {lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          <h3>What the others keep</h3>
          <ul>
            <li>
              {impact.keeps.finishedGames > 0
                ? `The ${count(impact.keeps.finishedGames, 'finished game', 'finished games')} you share ${impact.keeps.finishedGames === 1 ? 'stays' : 'stay'} with the other players, results and all.`
                : 'Games you share with other players stay with them, results and all.'}{' '}
              In your place they see “Deleted player”, with a seat number at a Yatzy table.
            </li>
            <li>If someone invited your email to a game, their link still works, but your address is removed from it.</li>
          </ul>
          <h3>What is removed</h3>
          <ul>
            <li>Your email and your name. Nobody can find or challenge you.</li>
            <li>
              Your friends list
              {impact.removes.connections > 0 ? ` (${count(impact.removes.connections, 'friend', 'friends')})` : ''} and your
              friend invitation links
              {impact.removes.friendInvitations > 0 ? ` (${impact.removes.friendInvitations})` : ''}.
            </li>
            <li>
              Your sign-in in {impact.removes.devices > 1 ? `all ${impact.removes.devices} browsers where your email was entered and not logged out` : 'this browser'}. Old
              links to your games no longer open them.
            </li>
          </ul>
          <p className="details-note">
            Games under “Play on one device” in this browser are not touched. Entering the same email later makes a new
            player with none of your games.
          </p>

          <label className="delete-profile-confirm">
            Type your email to confirm
            <input
              type="text"
              inputMode="email"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy || unconfirmed}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={254}
              aria-describedby={`${titleId}-hint`}
            />
          </label>
          <p className="details-note" id={`${titleId}-hint`}>
            The address shown in your details. The button below works once it matches.
          </p>
        </>
      )}

      <p className="form-error" role="alert">
        {error}
      </p>
      <div className="button-row">
        <button type="button" className="button button-primary" disabled={busy} onClick={onKeep}>
          {unanswered ? 'Close' : 'Keep my profile'}
        </button>
        <button type="button" className="button button-danger" disabled={busy || check.state !== 'ready' || !matches} onClick={confirm}>
          {busy ? 'Deleting…' : unconfirmed ? 'Try again' : 'Delete my profile'}
        </button>
      </div>
      {unanswered && <p className="details-note">If you close this, FriendlyGames asks again the next time it opens.</p>}
    </div>
  );
}
