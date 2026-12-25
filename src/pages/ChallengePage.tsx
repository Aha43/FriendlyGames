import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useOwnSession } from '../shared/session';
import { Answer } from '../components/Challenges';
import { challengeGame, DUEL_SETUP, graceLine } from '../shared/challenges';
import { ApiError, gameApi, NetworkError, type ChallengeLinkPreview } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { navigate } from '../shared/route';
import Onboarding from './Onboarding';

interface ChallengePageProps {
  /** Null until the holder of the link has entered their email. */
  identity: Identity | null;
  token: string;
  onIdentity: (identity: Identity) => void;
  onIdentityRejected: () => void;
}

type Loaded =
  | { state: 'loading' }
  | { state: 'ready'; challenge: ChallengeLinkPreview }
  | { state: 'unavailable' }
  | { state: 'outdated'; message: string }
  | { state: 'deleted' }
  | { state: 'unreachable' };

const isMomentary = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);

/**
 * A challenge link (#134): an invitation to one game, sent by hand. Its holder first sees who
 * invites them and to what, enters their email if this browser has no player yet, and then
 * chooses Accept or Decline. Opening the link, or entering an email, never accepts.
 */
export default function ChallengePage({ identity, token, onIdentity, onIdentityRejected }: ChallengePageProps) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  // Declined here, just now: the confirmation names it without another request.
  const [declined, setDeclined] = useState(false);
  const open = useRef(false);
  const credential = identity?.credential;
  // Answers are for the session that asked (#174): see useOwnSession.
  const mine = useOwnSession(credential);

  const load = useCallback(async () => {
    setLoaded({ state: 'loading' });
    try {
      const { challenge } = await gameApi.previewChallengeLink(token, credential);
      if (open.current && mine()) setLoaded({ state: 'ready', challenge });
    } catch (e) {
      if (!open.current || !mine()) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      if (e instanceof ApiError && e.code === 'unsupported_game') return setLoaded({ state: 'outdated', message: e.message });
      setLoaded({ state: isMomentary(e) ? 'unreachable' : 'unavailable' });
    }
  }, [token, credential, onIdentityRejected, mine]);

  useEffect(() => {
    open.current = true;
    const first = setTimeout(load, 0);
    return () => {
      open.current = false;
      clearTimeout(first);
    };
  }, [load]);

  /** What a refused answer means for this page; momentary failures are left to the buttons. */
  function refused(e: unknown, here: () => boolean): never {
    // The player has left this page, or the browser (#174): the answer is theirs to find, not to
    // be shown elsewhere or to whoever is here now.
    if (!here() || !mine()) throw e;
    const startedGame = e instanceof ApiError && e.code === 'challenge_started' ? (e.game?.id ?? e.challenge?.gameId ?? null) : null;
    if (e instanceof ApiError && e.status === 401) onIdentityRejected();
    else if (startedGame) {
      // Accepted meanwhile (by this player elsewhere): the game exists, so show the way to it.
      setLoaded((now) => (now.state === 'ready' ? { state: 'ready', challenge: { ...now.challenge, state: 'started', gameId: startedGame } } : now));
    }
    else if (e instanceof ApiError && e.code === 'game_deleted') setLoaded({ state: 'deleted' });
    else if (e instanceof ApiError && e.code === 'own_challenge') {
      setLoaded((now) => (now.state === 'ready' ? { state: 'ready', challenge: { ...now.challenge, state: 'own' } } : now));
    } else if (e instanceof ApiError && e.code === 'challenge_closed' && e.challenge) {
      const closed = e.challenge.state === 'declined' ? 'declined' : 'cancelled';
      setLoaded((now) => (now.state === 'ready' ? { state: 'ready', challenge: { ...now.challenge, state: closed } } : now));
    } else if (e instanceof ApiError && !isMomentary(e) && e.code !== 'unsupported_game') {
      // Answered by someone else first, cancelled, or replaced by a newer link while this page was open.
      setLoaded({ state: 'unavailable' });
    }
    throw e;
  }

  /** To the game without leaving the link in the address bar. */
  const toGame = (gameId: string) => navigate(`#/game/${gameId}`, { replace: true });

  const yourGames = (
    <a className="button" href="#/">
      {identity ? 'Your games' : 'Open FriendlyGames'}
    </a>
  );
  const page = (title: string, body: ReactNode, alert = false) => (
    <>
      <h2 id="challenge-title">{title}</h2>
      {alert ? <p role="alert">{body}</p> : body}
    </>
  );

  let card;
  if (loaded.state === 'loading') {
    card = page('Opening the invitation…', <p className="muted">Looking up who invited you.</p>);
  } else if (loaded.state === 'unreachable') {
    card = (
      <>
        {page('Couldn’t open the invitation', 'Couldn’t reach the game server. The invitation itself may be fine.', true)}
        <div className="button-row">
          <button type="button" className="button button-primary" onClick={load}>
            Try again
          </button>
          {yourGames}
        </div>
      </>
    );
  } else if (loaded.state === 'outdated') {
    card = (
      <>
        {page('This invitation needs a newer version', loaded.message, true)}
        <div className="button-row">{yourGames}</div>
      </>
    );
  } else if (loaded.state === 'deleted') {
    card = (
      <>
        {page('That game was deleted', 'The game this invitation led to has been played and deleted. Start a new one if you want to play again.', true)}
        <div className="button-row">{yourGames}</div>
      </>
    );
  } else if (loaded.state === 'unavailable') {
    card = (
      <>
        {page(
          'This invitation isn’t available',
          'It may have been cancelled, replaced by a newer link, or already answered by someone. A link works for one friend, once. Ask your friend for a new one.',
          true,
        )}
        <div className="button-row">{yourGames}</div>
      </>
    );
  } else {
    const { host, type, state, gameId } = loaded.challenge;
    const name = host.displayName;
    const game = challengeGame({ type, mode: null, language: loaded.challenge.language });
    if (declined || state === 'declined') {
      card = (
        <>
          {page(`You declined ${name}’s challenge`, <p role="status">{name} has been told. No game was started.</p>)}
          <div className="button-row">{yourGames}</div>
        </>
      );
    } else if (state === 'cancelled') {
      card = (
        <>
          {page('This challenge was cancelled', <p role="status">{name} cancelled it. No game was started.</p>)}
          <div className="button-row">{yourGames}</div>
        </>
      );
    } else if (state === 'started' && gameId) {
      card = (
        <>
          {page(`Your ${game} game with ${name} has started`, <p role="status">You accepted this invitation.</p>)}
          <div className="button-row">
            <button type="button" className="button button-primary" onClick={() => toGame(gameId)}>
              Go to the table
            </button>
          </div>
        </>
      );
    } else if (state === 'accepted') {
      card = (
        <>
          {page(`You accepted ${name}’s challenge`, <p role="status">The game starts when everyone has accepted. You’ll find it under Your games.</p>)}
          <div className="button-row">{yourGames}</div>
        </>
      );
    } else if (state === 'own') {
      card = (
        <>
          {page('This is your own challenge', <p>Send this link to a friend. The game starts when they accept, so you can’t accept it yourself.</p>)}
          <div className="button-row">{yourGames}</div>
        </>
      );
    } else {
      card = (
        <>
          {page(
            `${name} challenges you to ${game}`,
            <p>
              {type === 'wordduel' ? DUEL_SETUP : `${name} plays White and you play Black.`} {graceLine(loaded.challenge)} The game starts only if you accept. If you’d
              rather not, decline: {name} is told, and nothing is recorded as a loss.
            </p>,
          )}
          {identity ? (
            <>
              <p className="fine-print-inline">You’re answering as {identity.displayName}.</p>
              <Answer
                name={name}
                multiplayer={false}
                accepted={false}
                onAccept={async (here) => {
                  try {
                    const { game: started } = await gameApi.acceptChallengeLink(identity.credential, token);
                    // Gone elsewhere meanwhile: the game is in their lobby, and they are not pulled back.
                    if (started && here() && mine()) return toGame(started.id);
                  } catch (e) {
                    refused(e, here);
                  }
                }}
                onDecline={async (reason, here) => {
                  try {
                    await gameApi.declineChallengeLink(identity.credential, token, reason);
                    if (here() && mine()) setDeclined(true);
                  } catch (e) {
                    refused(e, here);
                  }
                }}
              />
            </>
          ) : (
            <p className="fine-print-inline">Enter your email below first; then you can accept or decline. Entering it doesn’t accept.</p>
          )}
        </>
      );
    }
  }

  const needsPlayer = !identity && loaded.state === 'ready' && loaded.challenge.state === 'open';
  return (
    <div className="page">
      <section className="card friend-invite" aria-labelledby="challenge-title">
        {card}
      </section>
      {needsPlayer && <Onboarding invited="challenge" onDone={onIdentity} />}
    </div>
  );
}
