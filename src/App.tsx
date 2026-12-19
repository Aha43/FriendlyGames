import { useCallback, useEffect, useRef, useState } from 'react';
import SeasonalPark from './components/SeasonalPark';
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
import {
  forgetIdentity,
  forgetProfileDeletion,
  forgetUnconfirmedSignOut,
  loadIdentity,
  pendingProfileDeletion,
  PROFILE_DELETION_MEMORY_MS,
  rememberUnconfirmedSignOut,
  signedOutUnconfirmed,
  type Identity,
} from './shared/identity';
import { forgetRequests } from './shared/requests';
import { navigate, useRoute, type Route } from './shared/route';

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

/** What each page is called in the browser's tab and history. Never a name, a link or anything of a game. */
const PAGE_TITLES: Record<Route['page'], string> = {
  home: 'Your games',
  game: 'Game table',
  local: 'Play on one device',
  join: 'Invitation',
  friend: 'Friend invitation',
  challenge: 'Challenge',
};

export default function App() {
  const route = useRoute();
  const main = useRef<HTMLElement>(null);
  // Which page this is, for noticing that it changed: whatever the content below is keyed by. A
  // table is its game, an invitation or a challenge is its link, and each one-device board is its
  // own page, because going from one to another replaces the content and what had focus in it.
  // It is compared and never shown: a link's token stays out of the title and everything else.
  const place =
    route.page === 'game'
      ? `game:${route.gameId}`
      : route.page === 'local'
        ? `local:${route.type}`
        : route.page === 'home'
          ? 'home'
          : `${route.page}:${route.token}`;
  const arrived = useRef(place);
  useEffect(() => {
    document.title = `${PAGE_TITLES[route.page]} · FriendlyGames`;
  }, [route.page]);
  // Going to another page (a link, Back, Forward) takes away whatever had focus. Unless the new
  // page has put focus somewhere of its own, it goes to the page's content, so a keyboard or a
  // screen reader continues from there and not from the top of the document (#160).
  useEffect(() => {
    if (arrived.current === place) return;
    arrived.current = place;
    const active = document.activeElement;
    if (!main.current || (active && active !== document.body && main.current.contains(active))) return;
    main.current.focus({ preventScroll: true });
  }, [place]);
  const [identity, setIdentity] = useState<Identity | null>(loadIdentity);
  const [rejected, setRejected] = useState(false);
  // The player's own details, opened from their name in the top bar (#113).
  const [showMe, setShowMe] = useState(false);
  // About a profile deletion (#138). `deleted`: the server confirmed it. `unconfirmed`: signed
  // out while a request was unanswered, which is what a completed deletion looks like and proves
  // nothing. `unanswered`: a request is still unanswered and the profile is there so far.
  const [farewell, setFarewell] = useState<'deleted' | 'unconfirmed' | 'unanswered' | null>(() =>
    signedOutUnconfirmed() ? 'unconfirmed' : null,
  );
  const toldUnanswered = useRef(false);

  // Requests in memory (a start, a friend invitation) belong to the player who made them: signing
  // out, a deleted profile or another player entering forgets them, and their late answers with them.
  const playerId = identity?.playerId;
  useEffect(() => forgetRequests, [playerId]);

  // The profile is gone: forget this browser's account data (credential, invitation links, the
  // pending request) and go back to the start. Games saved under "Play on one device" belong to
  // the browser, not the account, and stay.
  const onProfileDeleted = useCallback(() => {
    forgetIdentity();
    forgetUnconfirmedSignOut();
    setIdentity(null);
    setShowMe(false);
    setRejected(false);
    setFarewell('deleted');
    navigate('#/');
  }, []);

  // The server no longer knows this browser. With a deletion request unanswered, that is most
  // likely the deletion: forget the account data at once (credential, invitation links), as after
  // a confirmed one, and keep saying that it could not be confirmed. Otherwise the ordinary page.
  // The server still answers for a finished request it remembers, signed out or not, so it is
  // asked one last time, by the request's ID alone; a yes turns "unconfirmed" into "deleted".
  const signedOut = useCallback(
    (askOnceMore: boolean) => {
      const saved = loadIdentity();
      const pending = saved && pendingProfileDeletion(saved.playerId);
      if (!saved || !pending) return setRejected(true);
      forgetIdentity();
      rememberUnconfirmedSignOut();
      setIdentity(null);
      setShowMe(false);
      setRejected(false);
      setFarewell('unconfirmed');
      navigate('#/');
      if (!askOnceMore) return;
      gameApi.profileDeletionOutcome(saved.credential, pending.requestId).then(
        () => signedOutUnconfirmed() && onProfileDeleted(),
        () => undefined, // still unconfirmed
      );
    },
    [onProfileDeleted],
  );
  const onIdentityRejected = useCallback(() => signedOut(true), [signedOut]);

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
        // Confirmed. Also when this browser was signed out as unconfirmed while the question was
        // on its way, as long as nobody has entered since: now it is known.
        if (open || signedOutUnconfirmed()) onProfileDeleted();
      } catch (e) {
        if (!open || !(e instanceof ApiError)) return; // no answer: ask again later
        if (e.status === 401) signedOut(false); // this was the question
        else if (e.status < 500) {
          // The profile is there and the request is not known as done. That is no proof that it
          // never will be: it may only be late. Keep its note and keep asking, until the server
          // itself would no longer remember a request that old.
          if (pending.sentAt !== undefined && Date.now() - pending.sentAt > PROFILE_DELETION_MEMORY_MS) {
            forgetProfileDeletion();
            setFarewell((shown) => (shown === 'unanswered' ? null : shown));
          } else if (!toldUnanswered.current) {
            toldUnanswered.current = true;
            setFarewell('unanswered');
          }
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
  }, [identity, showMe, onProfileDeleted, signedOut]);

  const dismissFarewell = () => {
    forgetUnconfirmedSignOut();
    setFarewell(null);
  };

  const enter = (entered: Identity) => {
    dismissFarewell();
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
          <h2 id="lost-title">We don’t recognise this browser any more</h2>
          <p>
            The game server no longer knows the player saved in this browser: you were signed out, or the profile was
            deleted. Enter your email again to open your games.
          </p>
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
      <SeasonalPark />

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
            : farewell === 'unconfirmed'
              ? 'We couldn’t confirm that your profile was deleted. You asked to delete it and the answer never arrived. This browser is now signed out and has forgotten the account, which is what a completed deletion looks like, but FriendlyGames can’t tell you for certain. Enter your email to find out: if it is new here, your profile is gone. You are not signed up again unless you choose a name.'
              : 'We couldn’t confirm whether your profile was deleted. You asked to delete it and the answer never arrived. So far it has not been deleted, but the request may only be late. FriendlyGames keeps checking; you can also open Delete profile again from your name.'}{' '}
          <button type="button" className="text-button" onClick={dismissFarewell}>
            OK
          </button>
        </p>
      )}

      <main ref={main} tabIndex={-1} className={route.page === 'local' || route.page === 'game' ? 'layout' : 'layout layout-single'}>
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
