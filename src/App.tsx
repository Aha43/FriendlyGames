import { useCallback, useEffect, useState } from 'react';
import ParkBackdrop from './components/ParkBackdrop';
import { PIECE_SET_CREDIT, PIECE_SET_LICENSE_URL } from './components/pieceSet';
import PlayerDetails from './components/PlayerDetails';
import ChallengePage from './pages/ChallengePage';
import FriendInvitePage from './pages/FriendInvitePage';
import JoinPage from './pages/JoinPage';
import LocalPage from './pages/LocalPage';
import Lobby from './pages/Lobby';
import Onboarding from './pages/Onboarding';
import SharedGamePage from './pages/SharedGamePage';
import YatzyPage from './pages/YatzyPage';
import { ApiError, gameApi, type TableGame } from './shared/gameApi';
import { forgetIdentity, forgetProfileDeletion, loadIdentity, pendingProfileDeletion, type Identity } from './shared/identity';
import { navigate, useRoute } from './shared/route';

/**
 * One shared game. Its type is only known once loaded: the chess page loads it, and hands a
 * table (Yatzy) over to the table page (#86).
 */
function GamePage(props: { identity: Identity; gameId: string; onIdentityRejected: () => void }) {
  const [table, setTable] = useState<TableGame | null>(null);
  return table ? <YatzyPage {...props} initial={table} /> : <SharedGamePage {...props} onTable={setTable} />;
}

/** The corresponding source of every published build (GPL-3.0-or-later, see LICENSE). */
const SOURCE_URL = 'https://github.com/Aha43/FriendlyGames';

export default function App() {
  const route = useRoute();
  const [identity, setIdentity] = useState<Identity | null>(loadIdentity);
  const [rejected, setRejected] = useState(false);
  const onIdentityRejected = useCallback(() => setRejected(true), []);
  // The player's own details, opened from their name in the top bar (#113).
  const [showMe, setShowMe] = useState(false);
  // After a profile deletion (#138): `deleted` once the server confirmed it, `kept` when an
  // unanswered request turned out not to have gone through.
  const [farewell, setFarewell] = useState<'deleted' | 'kept' | null>(null);

  // The profile is gone: forget this browser's account data (credential, invitation links, the
  // pending request) and go back to the start. Games saved under "Play on one device" belong to
  // the browser, not the account, and stay.
  const onProfileDeleted = useCallback(() => {
    forgetIdentity();
    setIdentity(null);
    setShowMe(false);
    setRejected(false);
    setFarewell('deleted');
    navigate('#/');
  }, []);

  // A deletion request whose answer never arrived (a dropped connection, a closed tab). Ask what
  // became of it, when the app opens and when it comes back to the foreground. The question
  // carries the request's ID and nothing else, so it can only be answered, never acted on.
  useEffect(() => {
    if (!identity) return;
    let open = true;
    const ask = async () => {
      const pending = pendingProfileDeletion(identity.playerId);
      if (!pending || showMe) return;
      try {
        await gameApi.profileDeletionOutcome(identity.credential, pending.requestId);
        if (open) onProfileDeleted();
      } catch (e) {
        if (!open || !(e instanceof ApiError)) return; // no answer: ask again later
        if (e.status === 401) setRejected(true); // signed out; the page below explains
        else if (e.status < 500) {
          // The profile is there and the request is not known as done: nothing was deleted.
          forgetProfileDeletion();
          setFarewell('kept');
        }
      }
    };
    ask();
    const onVisible = () => document.visibilityState === 'visible' && ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [identity, showMe, onProfileDeleted]);

  // Signed out while a deletion request was unanswered: it could not be confirmed, and being
  // signed out is what a completed deletion looks like.
  const unconfirmedDeletion = rejected && identity ? pendingProfileDeletion(identity.playerId) !== null : false;

  const enter = (entered: Identity) => {
    setFarewell(null);
    setRejected(false);
    setIdentity(entered);
  };

  let content;
  if (route.page === 'local') {
    content = <LocalPage key={route.type} type={route.type} />;
  } else if (rejected && identity) {
    // Only a signed-in browser can be turned away: answers that arrive after the profile was
    // deleted here, for requests sent before, say nothing new.
    content = (
      <div className="page">
        <section className="card" aria-labelledby="lost-title">
          <h2 id="lost-title">{unconfirmedDeletion ? 'We couldn’t confirm that your profile was deleted' : 'We don’t recognise this browser any more'}</h2>
          {unconfirmedDeletion ? (
            <p>
              You asked to delete your profile and the answer never arrived. This browser is now signed out, which is
              what a completed deletion looks like, but FriendlyGames can’t tell you for certain. Enter your email to
              find out: if it is new here, your profile is gone. You are not signed up again unless you choose a name.
            </p>
          ) : (
            <p>
              The game server no longer knows the player saved in this browser: you were signed out, or the profile
              was deleted. Enter your email again to open your games.
            </p>
          )}
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              forgetIdentity();
              setIdentity(null);
              setRejected(false);
            }}
          >
            Enter my email
          </button>
        </section>
      </div>
    );
  } else if (route.page === 'friend') {
    // Shown before any player exists too: the holder of the link first sees who invites them.
    content = <FriendInvitePage key={route.token} identity={identity} token={route.token} onIdentity={setIdentity} onIdentityRejected={onIdentityRejected} />;
  } else if (route.page === 'challenge') {
    // Also before any player exists: its holder first sees who challenges them, and to what.
    content = <ChallengePage key={route.token} identity={identity} token={route.token} onIdentity={setIdentity} onIdentityRejected={onIdentityRejected} />;
  } else if (!identity) {
    content = <Onboarding invited={route.page === 'join'} onDone={enter} />;
  } else if (route.page === 'join') {
    content = <JoinPage key={route.token} identity={identity} token={route.token} onIdentityRejected={onIdentityRejected} />;
  } else if (route.page === 'game') {
    content = <GamePage key={route.gameId} identity={identity} gameId={route.gameId} onIdentityRejected={onIdentityRejected} />;
  } else {
    content = <Lobby identity={identity} onIdentityRejected={onIdentityRejected} />;
  }

  return (
    <div className="park">
      <ParkBackdrop />

      <header className="topbar">
        <h1>
          <a href="#/">FriendlyGames</a>
        </h1>
        <span className="topbar-game">Chess &amp; Yatzy</span>
        <nav className="topbar-nav" aria-label="Main">
          {route.page === 'local' ? <a href="#/">Your games</a> : <a href="#/local">Play on one device</a>}
          {identity && route.page !== 'local' && (
            <button type="button" className="topbar-player" aria-label={`Your details, ${identity.displayName}`} onClick={() => setShowMe(true)}>
              {identity.displayName}
            </button>
          )}
        </nav>
      </header>

      {identity && showMe && (
        <PlayerDetails
          identity={identity}
          subject={{ kind: 'self' }}
          onClose={() => setShowMe(false)}
          onIdentityRejected={onIdentityRejected}
          onProfileDeleted={onProfileDeleted}
        />
      )}

      {farewell && route.page !== 'local' && (
        <p className="banner flash farewell" role="status">
          {farewell === 'deleted'
            ? 'Your profile is deleted and this browser is signed out. Games you shared stay with the other players, under “Deleted player”.'
            : 'Your profile was not deleted: the request never went through, and nothing changed.'}{' '}
          <button type="button" className="text-button" onClick={() => setFarewell(null)}>
            OK
          </button>
        </p>
      )}

      <main className={route.page === 'local' || route.page === 'game' ? 'layout' : 'layout layout-single'}>
        {content}
      </main>

      <footer className="credits">
        <a href={PIECE_SET_LICENSE_URL}>{PIECE_SET_CREDIT}</a> ·{' '}
        <a href={`${import.meta.env.BASE_URL}licenses/chess.js.txt`}>Rules by chess.js, BSD license</a> ·{' '}
        <a href={`${import.meta.env.BASE_URL}licenses/chessops.txt`}>Fischer Random rules by chessops, GPL</a> (with{' '}
        <a href={`${import.meta.env.BASE_URL}licenses/badrap-result.txt`}>@badrap/result, MIT</a>) · Park artwork original
        to FriendlyGames · <a href={SOURCE_URL}>Source code, GPL-3.0-or-later</a>
        {' '}
        ·{' '}
        {/* The site's version and build. The backend is deployed separately and may be another commit. */}
        <span className="build">
          v{__APP_VERSION__} · Build {__BUILD_COMMIT__ ? __BUILD_COMMIT__.slice(0, 7) : 'unknown'}
        </span>
      </footer>
    </div>
  );
}
