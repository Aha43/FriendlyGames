import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, gameApi, type PendingFriendInvitation } from '../shared/gameApi';
import { friendInvitationLink, routeFromInvitation, type Identity } from '../shared/identity';
import {
  clearInviteError,
  clearReplaceError,
  createFriendInvitation,
  discardInvitation,
  dismissLink,
  replaceFriendInvitation,
  useInviteRequest,
} from '../shared/requests';
import { navigate } from '../shared/route';
import FocusView from './FocusView';
import { LinkShare } from './InvitationShare';

interface InviteFriendProps {
  identity: Identity;
  /** Opened to paste a link someone sent: focus starts in that field. */
  paste: boolean;
  onClose: () => void;
  onIdentityRejected: () => void;
}

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Invite a friend before choosing a game (#111). One link connects one friend and works for 30
 * days. The player's pending invitations are listed with their dates; any of them can be
 * replaced, which gives a new link in the same place and stops the old one.
 */
export default function InviteFriend({ identity, paste, onClose, onIdentityRejected }: InviteFriendProps) {
  const [pending, setPending] = useState<PendingFriendInvitation[] | null>(null);
  const [limit, setLimit] = useState(20);
  const [validDays, setValidDays] = useState(30);
  const [listFailed, setListFailed] = useState(false);
  // The requests and the link they return are kept by the coordinator: this view may be closed
  // when the answer arrives, and the link can never be asked for again.
  const { creating, replacing, fresh, error, replaceError } = useInviteRequest(identity.playerId);
  // The invitation whose replacement is being confirmed. A replacement that got no answer opens
  // with its question again.
  const [asking, setAsking] = useState<{ id: string; link: string | null } | null>(() => {
    const id = replaceError && !replaceError.gone ? replaceError.invitationId : replacing;
    return id ? { id, link: fresh?.token ?? null } : null;
  });
  const open = useRef(false);
  const question = useRef<HTMLParagraphElement>(null);
  const sender = { identity, onIdentityRejected };

  const load = useCallback(async () => {
    try {
      const listed = await gameApi.listFriendInvitations(identity.credential);
      if (!open.current) return;
      setPending(listed.invitations);
      setLimit(listed.limit);
      setValidDays(listed.validDays);
      setListFailed(false);
    } catch (e) {
      if (!open.current) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      setListFailed(true); // keep any list already shown
    }
  }, [identity.credential, onIdentityRejected]);

  // The list is read when the view opens, and again whenever a request of the player's settles.
  const settled = [creating?.state, replacing, fresh?.token, error, replaceError?.message].join('|');
  useEffect(() => {
    open.current = true;
    const first = setTimeout(load, 0);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open.current = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, settled]);

  const atLimit = pending !== null && pending.length >= limit;
  const busy = creating?.state === 'sending' || replacing !== null;
  const uncertain = creating?.state === 'unconfirmed';
  // A replacement that turned out to have nothing to replace: said once, where errors are said.
  const gone = replaceError?.gone ? replaceError.message : null;
  // The question closes by itself when its answer is here: a new link for that invitation, or
  // word that there was nothing to replace.
  const answered = asking !== null && ((fresh?.invitationId === asking.id && fresh.token !== asking.link) || (replaceError?.gone && replaceError.invitationId === asking.id));
  const questionFor = asking !== null && !answered ? asking.id : null;
  useEffect(() => {
    if (questionFor) question.current?.focus();
  }, [questionFor]);

  return (
    <FocusView title="Invite a friend" className="invite-friend" held={busy} focusTitle={!paste} onClose={onClose}>
      <p>
        Get a link to send to a friend, without choosing a game first. When they accept, you find each other under{' '}
        <strong>Play with</strong> and can start Chess, Fischer Random or Yatzy. One link is for one friend and works for{' '}
        {validDays} days.
      </p>

      {fresh && (
        <div className="fresh-link" role="group" aria-label={fresh.replaced ? 'The new link to send' : 'The link to send'}>
          <LinkShare link={friendInvitationLink(fresh.token)} shareTitle="Play with me on FriendlyGames">
            {fresh.replaced ? 'Here is the new link; the old one no longer works. ' : 'Your invitation is ready. '}
            Send it to one friend yourself, by message or email. It connects you with whoever accepts it first, so share it only
            with them. <strong>It stays here until you choose Done or reload the page</strong>, also if you close this view; after that
            it can’t be shown again, and you replace the invitation below to get a new link.
          </LinkShare>
          <button type="button" className="button" onClick={() => dismissLink(identity.playerId)}>
            Done
          </button>
        </div>
      )}

      <p className="form-error" role="alert">
        {error ?? gone}
      </p>
      {atLimit && !error && !gone && (
        <p className="notice-box">
          You have {limit} invitations waiting, which is the most you can have. Replace one of them below to get a new link.
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button button-primary"
          disabled={busy || (atLimit && !uncertain)}
          onClick={() => {
            clearReplaceError(identity.playerId);
            createFriendInvitation(sender, limit);
          }}
        >
          {busy && !replacing ? 'Creating…' : uncertain ? 'Try again' : fresh ? 'Create another invitation' : 'Create an invitation link'}
        </button>
        {uncertain && (
          <button type="button" className="button" onClick={() => discardInvitation(identity.playerId)}>
            Stop trying
          </button>
        )}
      </div>
      {uncertain && (
        <p className="fine-print-inline">
          If the invitation was created after all, it is in the list below, where its link can be replaced.
        </p>
      )}

      {listFailed && (
        <p className="banner banner-warning">
          Couldn’t load your waiting invitations.{' '}
          <button type="button" className="text-button" onClick={load}>
            Load them again
          </button>
        </p>
      )}
      {pending !== null && pending.length > 0 && (
        <>
          <h3 id="pending-friends-title">
            Waiting to be accepted ({pending.length} of {limit})
          </h3>
          <p className="fine-print-inline">
            A link can’t be shown again once you’ve chosen Done or reloaded the page. If you’ve lost one, replace it: you get a new link, valid for{' '}
            {validDays} days, and the old link stops working.
          </p>
          <ul className="pending-invitations" aria-labelledby="pending-friends-title">
            {pending.map((invitation, index) => {
              const label = `Invitation ${index + 1}, created ${day.format(new Date(invitation.createdAt))}`;
              return (
                <li key={invitation.id}>
                  <span className="pending-dates">
                    <span className="pending-created">
                      {index + 1}. Created {day.format(new Date(invitation.createdAt))}
                    </span>
                    <span className="pending-expires">Expires {day.format(new Date(invitation.expiresAt))}</span>
                    {fresh?.invitationId === invitation.id && <span className="pending-shown">Its link is shown above</span>}
                  </span>
                  {questionFor === invitation.id ? (
                    <div className="replace-link" role="group" aria-label={`Confirm replacing the link of ${label}`}>
                      <p ref={question} tabIndex={-1} className="replace-question">
                        Replace this link? The old link stops working at once, also if you’ve already sent it. The new link is
                        valid for {validDays} days.
                      </p>
                      {replaceError?.invitationId === invitation.id && (
                        <p className="form-error" role="alert">
                          {replaceError.message}
                        </p>
                      )}
                      <div className="button-row">
                        <button type="button" className="button button-primary" onClick={() => replaceFriendInvitation(sender, invitation.id)} disabled={busy}>
                          {busy ? 'Replacing…' : replaceError?.invitationId === invitation.id ? 'Try again' : 'Replace link'}
                        </button>
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={() => {
                            setAsking(null);
                            clearReplaceError(identity.playerId);
                          }}
                        >
                          Keep it
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="button button-quiet"
                      aria-label={`Replace the link of ${label}`}
                      disabled={busy}
                      onClick={() => {
                        setAsking({ id: invitation.id, link: fresh?.token ?? null });
                        clearReplaceError(identity.playerId);
                        clearInviteError(identity.playerId);
                      }}
                    >
                      Replace link…
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <JoinByLink focus={paste} />
    </FocusView>
  );
}

/** For the one who received a link: a game invitation leads to the table, a friend invitation (#111) to its own page. */
function JoinByLink({ focus }: { focus: boolean }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const route = routeFromInvitation(text);
    if (!route) return setError('That doesn’t look like an invitation link.');
    setText('');
    navigate(route);
  }

  return (
    <>
      <h3 id="join-title" className="step-title">
        Got an invitation link?
      </h3>
      <form onSubmit={submit} className="form form-inline" aria-labelledby="join-title">
        <label>
          Paste an invitation link
          <input id="join-link" ref={field} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit" className="button">
          Join
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
