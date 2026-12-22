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
import WordDuelPage from './pages/WordDuelPage';
import YatzyPage from './pages/YatzyPage';
import { ApiError, gameApi, guardSessions, type DuelGame, type TableGame } from './shared/gameApi';
import { takeFlash } from './shared/flash';
import {
  forgetIdentity,
  forgetLogoutUnconfirmed,
  forgetProfileDeletion,
  forgetUnconfirmedSignOut,
  loadIdentity,
  loggedOutUnanswered,
  logoutUnconfirmed,
  storedIs,
  pendingProfileDeletion,
  PROFILE_DELETION_MEMORY_MS,
  rememberLogoutUnconfirmed,
  rememberUnconfirmedSignOut,
  signedOutUnconfirmed,
  type Identity,
} from './shared/identity';
import { forgetLobbyView } from './shared/lobbyView';
import { forgetRequests } from './shared/requests';
import { navigate, useRoute, type Route } from './shared/route';

/**
 * One shared game. Its type is only known once loaded: the chess page loads it, and hands a
 * table (Yatzy) over to the table page (#86) and a Word duel to its page (#177).
 */
function GamePage(props: { identity: Identity; gameId: string; onIdentityRejected: () => void }) {
  const [table, setTable] = useState<TableGame | null>(null);
  const [duel, setDuel] = useState<DuelGame | null>(null);
  if (table) return <YatzyPage {...props} initial={table} />;
  if (duel) return <WordDuelPage {...props} initial={duel} />;
  return <SharedGamePage {...props} onTable={setTable} onDuel={setDuel} />;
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
  const [identity, setIdentityState] = useState<Identity | null>(loadIdentity);
  // The session this tab acts for, known at once and to answers that arrive late: state only
  // changes with the next render, and a late answer must be told from the first moment that its
  // player has left (#174).
  const session = useRef<Identity | null>(identity);
  const setIdentity = useCallback((next: Identity | null) => {
    session.current = next;
    setIdentityState(next);
  }, []);
  const [rejected, setRejected] = useState(false);
  // The player's own details, opened from their name in the top bar (#113).
  const [showMe, setShowMe] = useState(false);
  // About a profile deletion (#138). `deleted`: the server confirmed it. `unconfirmed`: signed
  // out while a request was unanswered, which is what a completed deletion looks like and proves
  // nothing. `unanswered`: a request is still unanswered and the profile is there so far.
  // `loggedOutUnanswered`: the player logged out with a request unanswered (#174).
  const [farewell, setFarewell] = useState<'deleted' | 'unconfirmed' | 'unanswered' | 'loggedOutUnanswered' | null>(() =>
    signedOutUnconfirmed() ? 'unconfirmed' : loggedOutUnanswered() ? 'loggedOutUnanswered' : null,
  );
  // About logging out (#174). `leaving`: the server is being asked to end this browser's
  // credential; nobody can enter until that is settled. `done`: it is ended. `unconfirmed`: no
  // answer came, so it may still work in a tab that kept it.
  const [logout, setLogout] = useState<'leaving' | 'done' | 'unconfirmed' | null>(() => (logoutUnconfirmed() ? 'unconfirmed' : null));
  const leaving = useRef(false);
  const toldUnanswered = useRef(false);

  // Requests in memory (a start, a friend invitation) belong to the session that made them:
  // logging out, a deleted profile, another player entering or the same one entering again
  // forgets them, and their late answers with them.
  const credential = identity?.credential;
  useEffect(() => forgetRequests, [credential]);

  /** What is kept in memory about one player's use of the page: nothing of it reaches the next. */
  const forgetPrivateViews = useCallback(() => {
    forgetRequests();
    forgetLobbyView();
    takeFlash();
    toldUnanswered.current = false;
  }, []);

  /** Away from an address that belongs to an account: a game, or a link somebody was joining. */
  const leavePrivateAddress = useCallback(() => {
    const at = window.location.hash;
    if (at.startsWith('#/game/') || at.startsWith('#/join/')) navigate('#/');
  }, []);

  // The profile is gone: forget this browser's account data (credential, invitation links, the
  // pending request) and go back to the start. Games saved under "Play on one device" belong to
  // the browser, not the account, and stay. `of` is the session whose profile it was, or null
  // when this browser had already signed out of it; another session is never touched.
  const onProfileDeleted = useCallback(
    (of: Identity | null) => {
      if (of) forgetIdentity(of.credential);
      if (session.current && session.current.credential !== of?.credential) return; // someone else is here now
      forgetUnconfirmedSignOut();
      forgetPrivateViews();
      setIdentity(null);
      setShowMe(false);
      setRejected(false);
      setFarewell('deleted');
      navigate('#/');
    },
    [forgetPrivateViews, setIdentity],
  );

  /**
   * This tab's player is no longer the one stored in the browser: someone logged out in another
   * tab, or another player (or the same one again) entered there (#174). The tab shows what a
   * reload would: the stored player's own pages from the start, or the entry page. Nothing of the
   * player it showed is kept, and nothing stored is changed.
   */
  const follow = useCallback(
    (stored: Identity | null) => {
      forgetPrivateViews();
      setIdentity(stored);
      setShowMe(false);
      setRejected(false);
      setFarewell(stored ? null : signedOutUnconfirmed() ? 'unconfirmed' : loggedOutUnanswered() ? 'loggedOutUnanswered' : null);
      setLogout(stored ? null : logoutUnconfirmed() ? 'unconfirmed' : null);
      leavePrivateAddress();
    },
    [forgetPrivateViews, leavePrivateAddress, setIdentity],
  );

  /** Whether storage still holds this tab's session; if not, show what it holds now. */
  const inStep = useCallback(() => {
    if (leaving.current) return true;
    const stored = loadIdentity();
    if ((stored?.credential ?? null) === (session.current?.credential ?? null)) return true;
    follow(stored);
    return false;
  }, [follow]);

  // Other tabs change storage without telling this one unless it listens. A tab that was frozen,
  // or kept in the back-forward cache, gets no storage event at all, so it also looks when it is
  // shown again.
  useEffect(() => {
    const look = () => void inStep();
    const onVisible = () => document.visibilityState === 'visible' && look();
    window.addEventListener('storage', look);
    window.addEventListener('pageshow', look);
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', look);
      window.removeEventListener('pageshow', look);
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [inStep]);

  // And before any request: a tab that heard nothing still sends nothing for a player the browser
  // no longer holds. The request is dropped unsent, and the tab then shows who is there now.
  useEffect(() => {
    guardSessions((credential) => {
      if (storedIs(credential)) return true;
      queueMicrotask(() => void inStep());
      return false;
    });
    return () => guardSessions(null);
  }, [inStep]);

  // The server no longer knows the credential `of`. That says something about that session only:
  // an answer for a player who has left this tab says nothing about whoever is here now, and a
  // tab whose player is no longer the stored one follows storage instead of touching it.
  // With a deletion request unanswered, a refused credential is most likely the deletion: forget
  // the account data at once (credential, invitation links), as after a confirmed one, and keep
  // saying that it could not be confirmed. Otherwise the ordinary page.
  // The server still answers for a finished request it remembers, signed out or not, so it is
  // asked one last time, by the request's ID alone; a yes turns "unconfirmed" into "deleted".
  const signedOut = useCallback(
    (of: Identity, askOnceMore: boolean) => {
      if (session.current?.credential !== of.credential) return; // a late answer for a session that has left
      if (!inStep()) return;
      const pending = pendingProfileDeletion(of.credential, of.playerId);
      if (!pending) return setRejected(true);
      forgetIdentity(of.credential);
      rememberUnconfirmedSignOut();
      forgetPrivateViews();
      setIdentity(null);
      setShowMe(false);
      setRejected(false);
      setFarewell('unconfirmed');
      navigate('#/');
      if (!askOnceMore) return;
      gameApi.profileDeletionOutcome(of.credential, pending.requestId).then(
        () => signedOutUnconfirmed() && onProfileDeleted(null),
        () => undefined, // still unconfirmed
      );
    },
    [inStep, forgetPrivateViews, onProfileDeleted, setIdentity],
  );
  // Handed to the pages of this player: whenever it is called, it speaks for this player only.
  const onIdentityRejected = useCallback(() => {
    if (identity) signedOut(identity, true);
  }, [identity, signedOut]);

  /**
   * Log out (#174). The session ends here first: from this line on its late answers are ignored
   * and its pages are gone, so nothing new is sent for it. Then the browser forgets the account
   * (only if it is still the one stored), and the server is asked, once, to end the credential.
   * The credential lives on in this function alone until that request is answered or given up.
   */
  const logOut = useCallback(() => {
    const of = session.current;
    if (!of || leaving.current) return;
    const unanswered = pendingProfileDeletion(of.credential, of.playerId) !== null;
    leaving.current = true;
    forgetPrivateViews();
    setIdentity(null);
    setShowMe(false);
    setRejected(false);
    setLogout('leaving');
    if (forgetIdentity(of.credential)) {
      // Generic notes only, naming nobody: what this browser could no longer find out.
      rememberLogoutUnconfirmed();
      if (unanswered) rememberUnconfirmedSignOut('logout');
    }
    setFarewell(unanswered ? 'loggedOutUnanswered' : null);
    navigate('#/');
    const settle = (confirmed: boolean) => {
      leaving.current = false;
      // Somebody may have entered in another tab meanwhile: then this is their browser now, and
      // the answer changes nothing for them.
      if (loadIdentity()) return void inStep();
      if (confirmed) forgetLogoutUnconfirmed();
      setLogout(confirmed ? 'done' : 'unconfirmed');
    };
    gameApi.logOut(of.credential).then(
      () => settle(true),
      // Refused as unknown: the credential already does not work, which is what was asked for.
      (e) => settle(e instanceof ApiError && e.status === 401),
    );
  }, [forgetPrivateViews, inStep, setIdentity]);

  // A deletion request whose answer never arrived (a dropped connection, a closed tab). Ask what
  // became of it, when the app opens and when it comes back to the foreground. The question
  // carries the request's ID and nothing else, so it can only be answered, never acted on.
  useEffect(() => {
    if (!identity) return;
    let open = true;
    const ask = async () => {
      const pending = pendingProfileDeletion(identity.credential, identity.playerId);
      if (!pending || showMe) return;
      try {
        await gameApi.profileDeletionOutcome(identity.credential, pending.requestId);
        // Confirmed. Also when this browser was signed out as unconfirmed while the question was
        // on its way, as long as nobody has entered since: now it is known.
        if (open) onProfileDeleted(identity);
        else if (signedOutUnconfirmed()) onProfileDeleted(null);
      } catch (e) {
        if (!open || !(e instanceof ApiError)) return; // no answer: ask again later
        if (e.status === 401) signedOut(identity, false); // this was the question
        else if (e.status < 500) {
          // The profile is there and the request is not known as done. That is no proof that it
          // never will be: it may only be late. Keep its note and keep asking, until the server
          // itself would no longer remember a request that old.
          if (pending.sentAt !== undefined && Date.now() - pending.sentAt > PROFILE_DELETION_MEMORY_MS) {
            forgetProfileDeletion(identity.credential);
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
  const dismissLogout = () => {
    forgetLogoutUnconfirmed();
    setLogout(null);
  };

  // A new session starts: whatever was still being said about the last one is over before any of
  // this player's own pages are shown.
  const enter = (entered: Identity) => {
    // Only the session the browser holds is entered. An entry that is not the stored one came
    // late, after someone else got in: the tab shows them, and nothing is said or cleared.
    if (!storedIs(entered.credential)) return void inStep();
    dismissFarewell();
    dismissLogout();
    forgetPrivateViews();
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
              // Only this tab's own player is forgotten: if someone else has entered in this
              // browser since, the tab shows them instead and their sign-in is left alone.
              if (!inStep()) return;
              forgetIdentity(identity.credential);
              forgetPrivateViews();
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
    content = <FriendInvitePage key={`${route.token}:${identity?.credential ?? ''}`} identity={identity} token={route.token} onIdentity={enter} onIdentityRejected={onIdentityRejected} />;
  } else if (route.page === 'challenge') {
    // Also before any player exists: its holder first sees who challenges them, and to what.
    content = <ChallengePage key={`${route.token}:${identity?.credential ?? ''}`} identity={identity} token={route.token} onIdentity={enter} onIdentityRejected={onIdentityRejected} />;
  } else if (logout === 'leaving') {
    content = (
      <div className="page">
        <section className="card" aria-labelledby="leaving-title">
          <h2 id="leaving-title">Logging out…</h2>
          <p role="status">This browser has forgotten you. Asking the game server to end this browser’s sign-in.</p>
        </section>
      </div>
    );
  } else if (!identity) {
    content = <Onboarding invited={route.page === 'join'} onDone={enter} />;
  } else if (route.page === 'join') {
    content = <JoinPage key={`${route.token}:${identity.credential}`} identity={identity} token={route.token} onIdentityRejected={onIdentityRejected} />;
  } else if (route.page === 'game') {
    content = <GamePage key={`${route.gameId}:${identity.credential}`} identity={identity} gameId={route.gameId} onIdentityRejected={onIdentityRejected} />;
  } else {
    content = <Lobby key={identity.credential} identity={identity} onIdentityRejected={onIdentityRejected} />;
  }

  return (
    <div className="park">
      <SeasonalPark />

      <header className="topbar">
        <h1>
          <a href="#/">FriendlyGames</a>
        </h1>
        <span className="topbar-game">Games with friends</span>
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
          key={identity.credential}
          identity={identity}
          subject={{ kind: 'self' }}
          onClose={() => setShowMe(false)}
          onIdentityRejected={onIdentityRejected}
          onProfileDeleted={() => onProfileDeleted(identity)}
          onLogOut={logOut}
        />
      )}

      {farewell && route.page !== 'local' && (
        <p className="banner flash farewell" role="status">
          {farewell === 'deleted'
            ? 'Your profile is deleted and this browser is signed out. Games you shared stay with the other players, under “Deleted player”.'
            : farewell === 'loggedOutUnanswered'
              ? 'You logged out while a request to delete a profile was still unanswered. That request may still go through. This browser has forgotten the account and can no longer find out. Entering that email again will show it: if the email is new here, the profile is gone.'
            : farewell === 'unconfirmed'
              ? 'We couldn’t confirm that your profile was deleted. You asked to delete it and the answer never arrived. This browser is now signed out and has forgotten the account, which is what a completed deletion looks like, but FriendlyGames can’t tell you for certain. Enter your email to find out: if it is new here, your profile is gone. You are not signed up again unless you choose a name.'
              : 'We couldn’t confirm whether your profile was deleted. You asked to delete it and the answer never arrived. So far it has not been deleted, but the request may only be late. FriendlyGames keeps checking; you can also open Delete profile again from your name.'}{' '}
          <button type="button" className="text-button" onClick={dismissFarewell}>
            OK
          </button>
        </p>
      )}

      {(logout === 'done' || logout === 'unconfirmed') && !identity && route.page !== 'local' && (
        <p className="banner flash farewell" role="status">
          {logout === 'done'
            ? 'You are logged out. This browser has forgotten you, and its sign-in no longer works anywhere. Games you played on one device are still here.'
            : 'You are logged out here: this browser has forgotten you. But the game server did not answer, so we couldn’t confirm that this browser’s sign-in was ended. A tab that was already open as you may keep working until it is reloaded.'}{' '}
          <button type="button" className="text-button" onClick={dismissLogout}>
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
