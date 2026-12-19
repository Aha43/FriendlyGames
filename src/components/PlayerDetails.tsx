import { useEffect, useRef, useState } from 'react';
import { ApiError, gameApi, type PreviousOpponent } from '../shared/gameApi';
import { useLogout, useProfileDeletion } from '../shared/contract';
import { pendingProfileDeletion, type Identity } from '../shared/identity';
import DeleteProfile from './DeleteProfile';

/** Whose details: the signed-in player's own, or someone they can play with (from their own Play with list). */
export type DetailsSubject = { kind: 'self' } | { kind: 'other'; player: PreviousOpponent };

interface PlayerDetailsProps {
  identity: Identity;
  subject: DetailsSubject;
  onClose: () => void;
  onIdentityRejected: () => void;
  /** The player's own profile was deleted (#138). Only their own details can lead there. */
  onProfileDeleted?: () => void;
  /** Log this browser out (#174). Only the player's own details offer it, and only when the backend can end the sign-in. */
  onLogOut?: () => void;
}

/** What Tab moves between inside the dialog, in order. */
function focusable(root: HTMLElement | null): HTMLElement[] {
  return root ? [...root.querySelectorAll<HTMLElement>('button, input, a[href]')].filter((el) => !el.hasAttribute('disabled')) : [];
}

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
let serial = 0;

/**
 * A small view of one player (#113). For someone else it shows their name and what the two
 * share: connected by invitation since when, how many games, the last one. That is exactly what
 * the player's own Play with list already holds, so nobody outside that list can be looked up,
 * and another player's email is never fetched or shown. For the player themselves it shows the
 * email they entered with, read from the server for them alone.
 *
 * The player's own details also lead to deleting their profile (#138), when the backend can;
 * another player's details never do. The same goes for logging this browser out (#174).
 *
 * A modal dialog: everything behind it is inert, focus starts on Close and returns to whatever
 * opened it, Tab stays inside, Escape closes (which, while deleting, is "keep my profile").
 */
export default function PlayerDetails({ identity, subject, onClose, onIdentityRejected, onProfileDeleted, onLogOut }: PlayerDetailsProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [titleId] = useState(() => `player-details-${++serial}`);
  // The player's own email: null while loading, false when it could not be read.
  const [email, setEmail] = useState<string | null | false>(null);
  const self = subject.kind === 'self';
  const canDelete = useProfileDeletion();
  const [deleting, setDeleting] = useState(false);
  const canLogOut = useLogout();
  // Logging out with a deletion request unanswered: say first what can then no longer be found out.
  const [leaving, setLeaving] = useState(false);
  const logOut = () => {
    if (!leaving && pendingProfileDeletion(identity.credential, identity.playerId)) return setLeaving(true);
    onLogOut?.();
  };
  // A deletion request is on its way: the dialog stays until it is answered.
  const busy = useRef(false);
  const leave = () => {
    if (!busy.current) onClose();
  };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const madeInert: Element[] = [];
    for (let node: HTMLElement | null = dialog.current; node && node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement?.children ?? []) {
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '');
          madeInert.push(sibling);
        }
      }
    }
    function keepFocusInside(event: FocusEvent) {
      if (!dialog.current?.contains(event.target as Node)) (close.current ?? focusable(dialog.current)[0])?.focus();
    }
    document.addEventListener('focusin', keepFocusInside);
    return () => {
      document.removeEventListener('focusin', keepFocusInside);
      for (const element of madeInert) element.removeAttribute('inert');
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // The callers pass fresh functions on every render; the email is read once per opening.
  const handlers = useRef({ onClose, onIdentityRejected });
  useEffect(() => {
    handlers.current = { onClose, onIdentityRejected };
  });

  useEffect(() => {
    if (!self) return;
    let open = true;
    gameApi
      .me(identity.credential)
      .then(({ player }) => open && setEmail(player.email || false))
      .catch((e) => {
        if (!open) return;
        if (e instanceof ApiError && e.status === 401) {
          handlers.current.onClose();
          handlers.current.onIdentityRejected();
        } else setEmail(false);
      });
    return () => {
      open = false;
    };
  }, [self, identity.credential]);

  const name = self ? identity.displayName : subject.player.displayName;

  return (
    <div
      ref={dialog}
      className="details-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => event.target === event.currentTarget && leave()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          leave();
        } else if (event.key === 'Tab') {
          // Tab goes round the dialog's own controls and never out of it.
          const stops = focusable(dialog.current);
          const at = stops.indexOf(document.activeElement as HTMLElement);
          const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
          event.preventDefault();
          stops[next]?.focus();
        }
      }}
    >
      {self && deleting && typeof email === 'string' ? (
        <div className="details-card details-card-wide">
          <DeleteProfile
            identity={identity}
            email={email}
            titleId={titleId}
            onKeep={leave}
            onDeleted={() => {
              busy.current = false;
              onClose();
              onProfileDeleted?.();
            }}
            onIdentityRejected={() => {
              busy.current = false;
              onClose();
              onIdentityRejected();
            }}
            onBusy={(now) => {
              busy.current = now;
            }}
          />
        </div>
      ) : (
      <div className="details-card">
        <p className="details-kicker">{self ? 'You' : 'Player'}</p>
        <h2 id={titleId}>{name}</h2>
        {self ? (
          <dl className="details-list">
            <div>
              <dt>Your email</dt>
              <dd>{email === null ? <span className="muted">Loading…</span> : email === false ? <span role="alert">Couldn’t load your email just now.</span> : email}</dd>
            </div>
          </dl>
        ) : (
          <dl className="details-list">
            {subject.player.connectedAt && (
              <div>
                <dt>Connected</dt>
                <dd>By invitation, since {day.format(new Date(subject.player.connectedAt))}</dd>
              </div>
            )}
            <div>
              <dt>Games together</dt>
              <dd>
                {subject.player.sharedGames === 0 || !subject.player.lastSharedGameUpdatedAt
                  ? 'None yet'
                  : `${subject.player.sharedGames}, the latest active ${day.format(new Date(subject.player.lastSharedGameUpdatedAt))}`}
              </dd>
            </div>
          </dl>
        )}
        <p className="details-note">
          {self
            ? 'Only you see your email. Other players see your name. You use this email to open your games on another device.'
            : `You can start a game with ${name} under Play with.${subject.player.connectedAt ? '' : ' You’re in each other’s list because you share a game.'}`}
        </p>
        <div className="button-row">
          <button ref={close} type="button" className="button button-primary" onClick={onClose}>
            Close
          </button>
          {self && canLogOut && onLogOut && !leaving && (
            <button type="button" className="button" onClick={logOut}>
              Log out
            </button>
          )}
        </div>
        {self && canLogOut && onLogOut && !leaving && (
          <p className="details-note">
            Log out makes this browser forget you and ends its sign-in. Your other browsers stay signed in, and nothing is
            resigned or deleted. It is not a lock: anyone who enters your email here can open your games.
          </p>
        )}
        {self && leaving && (
          <div className="details-leaving" role="alertdialog" aria-labelledby={`${titleId}-leaving`}>
            <p id={`${titleId}-leaving`}>
              You asked to delete your profile and the answer has not arrived. That request may still go through. If you log
              out now, this browser forgets the account and can no longer find out whether it did.
            </p>
            <div className="button-row">
              <button type="button" className="button button-danger" onClick={logOut}>
                Log out anyway
              </button>
              <button type="button" className="button" onClick={() => setLeaving(false)}>
                Stay signed in
              </button>
            </div>
          </div>
        )}
        {self && canDelete && onProfileDeleted && typeof email === 'string' && (
          <p className="details-delete">
            <button type="button" className="text-button" onClick={() => setDeleting(true)}>
              Delete profile…
            </button>
          </p>
        )}
      </div>
      )}
    </div>
  );
}
