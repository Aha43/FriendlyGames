import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import CancelWaitingGame from '../components/CancelWaitingGame';
import ChallengeList, { Notices } from '../components/Challenges';
import ChessHistory from '../components/ChessHistory';
import InvitationShare, { LinkShare } from '../components/InvitationShare';
import InvitedEmail from '../components/InvitedEmail';
import InviteFriend from '../components/InviteFriend';
import { ShowMore, TabRow, type TabInfo } from '../components/LobbyTabs';
import PlayerDetails from '../components/PlayerDetails';
import NewTable, { type UncertainTable } from '../components/NewTable';
import YatzyHistory from '../components/YatzyHistory';
import { CHESS960_CASTLING, CHESS960_SUMMARY, GAME_TYPES, tableView, typeLabel, type GameType } from '../games/registry';
import { describeTable, MODE_LABELS, othersAt, seated } from '../games/yatzy';
import { useStarts, type Starts } from '../shared/contract';
import { useStillHere } from '../shared/stillHere';
import { describeGame, opponentName } from '../shared/describe';
import { setFlash, takeFlash } from '../shared/flash';
import {
  ApiError,
  gameApi,
  isTable,
  NetworkError,
  type AnyGame,
  type Challenge,
  type HistoryEntry,
  type Notice,
  type PreviousOpponent,
  type TableResult,
} from '../shared/gameApi';
import { challengeLink, forgetInvitation, rememberInvitation, routeFromInvitation, type Identity } from '../shared/identity';
import { finishedCount, GAMES_LIMIT, needsYou, splitOngoing, tabCount, watching, type Source } from '../shared/lobbyLists';
import { panelId, tabId, useFocusFallback, useShown } from '../shared/lobbyParts';
import { rememberedTab, rememberTab, type LobbyTab } from '../shared/lobbyView';
import { navigate } from '../shared/route';
import { newRequestId } from '../shared/requestId';

const REFRESH_MS = 15_000;

interface LobbyProps {
  identity: Identity;
  onIdentityRejected: () => void;
}

/** A source that has never loaded: the count says so, and the tab says what is missing. */
interface Failed {
  games: boolean;
  challenges: boolean;
  history: boolean;
}

const gamesUnit = (n: number) => `${n} ${n === 1 ? 'game' : 'games'}`;
const gamesAndChallenges = (n: number) => `${n} ${n === 1 ? 'game or challenge' : 'games and challenges'}`;

export default function Lobby({ identity, onIdentityRejected }: LobbyProps) {
  const [loaded, setGames] = useState<AnyGame[] | null>(null);
  // How many games the backend sent, before any this client cannot read are left out.
  const [returned, setReturned] = useState(0);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [tables, setTables] = useState<TableResult[]>([]);
  // A one-off message from the page the player just left, e.g. after deleting a game (#93).
  const [flash, setShownFlash] = useState(takeFlash);
  const [failed, setFailed] = useState<Failed>({ games: false, challenges: false, history: false });
  const [stale, setStale] = useState(false);
  // Challenges and notices (#134), from a backend that has them.
  const { starts, ask: askStarts } = useStarts();
  const [challenges, setChallenges] = useState<{ incoming: Challenge[]; outgoing: Challenge[] } | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  // Which view is shown (#156). Remembered for the life of the page, never in the address.
  const [tab, setTab] = useState<LobbyTab>(() => rememberedTab(identity.playerId));
  // An answer that arrives after the lobby has closed is ignored (its timers are already cleared).
  const open = useRef(false);
  const looked = useRef(0);

  const refresh = useCallback(async () => {
    // What this backend offers was asked when the page opened. If that got no answer, challenges
    // are not known and their counts say so; ask again with each later look, so it clears by itself.
    if (starts === 'unknown' && looked.current++ > 0) void askStarts();
    // Games and history load independently, so one failing does not hide the other.
    const [games, history, pending, news] = await Promise.allSettled([
      gameApi.listGames(identity.credential),
      gameApi.history(identity.credential),
      starts === 'challenges' ? gameApi.listChallenges(identity.credential) : Promise.resolve(null),
      starts === 'challenges' ? gameApi.listNotices(identity.credential) : Promise.resolve(null),
    ]);
    if (!open.current) return;
    if (pending.status === 'fulfilled' && pending.value) setChallenges({ incoming: pending.value.incoming, outgoing: pending.value.outgoing });
    if (news.status === 'fulfilled' && news.value) setNotices(news.value.notices);
    if (games.status === 'fulfilled') {
      setReturned(games.value.games.length);
      // A table in a schema this client cannot read is left out, like any unknown game.
      setGames(games.value.games.filter((game) => !isTable(game) || tableView(game)));
      for (const game of games.value.games) if (game.status !== 'waiting') forgetInvitation(game.id);
    }
    if (history.status === 'fulfilled') {
      setHistory(history.value.history);
      setTables((history.value.tables ?? []).filter((table) => table.gameType === 'yatzy' && table.result?.yatzy?.standings));
    }

    const failure = [games, history, pending, news].find((r) => r.status === 'rejected')?.reason;
    if (failure instanceof ApiError && failure.status === 401) return onIdentityRejected();
    setFailed({ games: games.status === 'rejected', challenges: pending.status === 'rejected', history: history.status === 'rejected' });
    setStale(Boolean(failure));
  }, [identity.credential, onIdentityRejected, starts, askStarts]);

  useEffect(() => {
    open.current = true;
    const first = setTimeout(refresh, 0);
    const timer = setInterval(() => document.visibilityState === 'visible' && refresh(), REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => {
      open.current = false;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  function select(next: LobbyTab) {
    rememberTab(identity.playerId, next);
    setTab(next);
  }

  const { yours, theirs } = splitOngoing(loaded ?? []);
  // A backend from before challenges has none: that is an answer, not something missing.
  const withChallenges = starts !== 'legacy';
  const incoming = challenges?.incoming ?? [];
  const outgoing = challenges?.outgoing ?? [];
  // Never loaded and the last try failed: say so, and never count it as none.
  const missing = {
    games: loaded === null && failed.games,
    challenges: withChallenges && challenges === null && failed.challenges,
    history: history === null && failed.history,
  };
  const gamesSource = (count: number): Source => ({ count: loaded === null ? null : count, failed: failed.games, name: 'games' });
  const challengesSource = (count: number): Source =>
    withChallenges ? { count: challenges === null ? null : count, failed: failed.challenges, name: 'challenges' } : { count: 0, failed: false, name: 'challenges' };
  const tabs: TabInfo[] = [
    { id: 'needs', label: 'Needs you', unit: gamesAndChallenges, count: tabCount([gamesSource(yours.length), challengesSource(incoming.length)]) },
    { id: 'waiting', label: 'Waiting', unit: gamesAndChallenges, count: tabCount([gamesSource(theirs.length), challengesSource(outgoing.length)]) },
    {
      id: 'finished',
      label: 'Finished',
      unit: gamesUnit,
      count: tabCount([{ count: history === null ? null : finishedCount(history, tables), failed: failed.history, name: 'finished games' }]),
    },
  ];
  const nothingYet = loaded !== null && challenges !== null && loaded.length === 0 && history !== null && history.length === 0 && tables.length === 0 && incoming.length + outgoing.length === 0;
  // Whether there are challenges is known: they loaded, or this backend has none.
  const challengesKnown = challenges !== null || !withChallenges;
  const lists = { identity, onIdentityRejected, onChanged: refresh, onMessage: setShownFlash };

  return (
    <div className="page">
      <section className="card your-games" aria-labelledby="games-title">
        <div className="your-games-head">
          <h2 id="games-title">Your games</h2>
          {/* Until the forms get views of their own (#157) these take the player down to them. */}
          <div className="your-games-actions">
            <button type="button" className="button button-primary" onClick={() => goTo('new-game-title')}>
              Start a game <span aria-hidden="true">↓</span>
            </button>
            <button type="button" className="button" onClick={() => goTo('invite-friend-title')}>
              Invite a friend <span aria-hidden="true">↓</span>
            </button>
          </div>
          <button type="button" className="text-button your-games-paste" onClick={() => goTo('join-link')}>
            Got an invitation link?
          </button>
        </div>
        {flash && (
          <p className="banner flash" role="status">
            {flash}
          </p>
        )}
        {stale && (
          <p className="banner banner-warning" role="status">
            {loadProblem(missing)}
          </p>
        )}
        {returned >= GAMES_LIMIT && (
          <p className="banner banner-warning">
            These are your {GAMES_LIMIT} most recently active games. Older games, also ones still going, may be missing from the lists and
            counts below.
          </p>
        )}
        <Notices identity={identity} notices={notices} onChanged={refresh} onIdentityRejected={onIdentityRejected} />

        <TabRow tabs={tabs} selected={tab} onSelect={select} />
        {/* All three stay in the page: what is typed or open in one survives looking at another. */}
        <TabPanel tab="needs" selected={tab}>
          {loaded === null && !failed.games && <p className="muted">Looking for your games…</p>}
          {missing.games && <p className="muted">Your games could not be loaded, so there may be more here than you see.</p>}
          <GameList title="Your turn" label="Games where it is your turn" list="yours" games={yours} {...lists} />
          {missing.challenges && <p className="muted">Challenges to answer could not be loaded, so there may be more here than you see.</p>}
          <ChallengeSection title="Challenges to answer" label="Challenges to answer" list="incoming" challenges={incoming} {...lists} />
          {loaded !== null && challengesKnown && yours.length + incoming.length === 0 && (
            <p className="muted empty">
              {nothingYet ? (
                <>
                  Nothing needs you. You have no games yet: <strong>Invite a friend</strong> to connect, then <strong>Start a game</strong>.
                </>
              ) : (
                'Nothing needs you right now.'
              )}
            </p>
          )}
        </TabPanel>
        <TabPanel tab="waiting" selected={tab}>
          {loaded === null && !failed.games && <p className="muted">Looking for your games…</p>}
          {missing.games && <p className="muted">Your games could not be loaded, so there may be more here than you see.</p>}
          <GameList title="Their turn" label="Games waiting for someone else" list="theirs" games={theirs} {...lists} />
          {missing.challenges && <p className="muted">Challenges waiting for others could not be loaded.</p>}
          <ChallengeSection title="Challenges waiting for others" label="Challenges waiting for others" list="outgoing" challenges={outgoing} {...lists} />
          {loaded !== null && challengesKnown && theirs.length + outgoing.length === 0 && (
            <p className="muted empty">Nothing is waiting for anyone else.</p>
          )}
        </TabPanel>
        <TabPanel tab="finished" selected={tab}>
          {history === null && !failed.history && <p className="muted">Looking for your finished games…</p>}
          {missing.history && <p className="muted">Your finished games could not be loaded.</p>}
          {history !== null && history.length === 0 && tables.length === 0 && <p className="muted empty">Finished games will be kept here.</p>}
          {history && <ChessHistory history={history} playerId={identity.playerId} />}
          <YatzyHistory tables={tables} playerId={identity.playerId} />
        </TabPanel>
      </section>

      <NewGame identity={identity} starts={starts} askStarts={askStarts} onCreated={refresh} onIdentityRejected={onIdentityRejected} />
      <InviteFriend identity={identity} onIdentityRejected={onIdentityRejected} />
      <JoinByLink />

      <p className="page-footnote">
        Sitting together? <a href="#/local">Play on one device</a>: you take turns on this device, and the game is saved only in
        this browser.
      </p>
    </div>
  );
}

/** Takes the player to a part further down the page and puts focus there, so they see they arrived. */
function goTo(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView?.({ block: 'start' });
  target.focus({ preventScroll: true });
}

/** What could not be loaded, in words. Stale lists are kept; what never loaded is named. */
function loadProblem(missing: { games: boolean; challenges: boolean; history: boolean }): string {
  const names = [missing.games && 'your games', missing.challenges && 'your challenges', missing.history && 'your finished games'].filter(Boolean);
  if (names.length === 0) return 'Couldn’t load everything. Showing what we had; we’ll keep trying.';
  const list = names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : names.join(' and ');
  return `Couldn’t load ${list}. ${names.length === 3 ? 'We’ll keep trying.' : 'The rest is shown; counts may be short. We’ll keep trying.'}`;
}

/** One of the three views. Hidden, not removed, while another is shown. */
function TabPanel({ tab, selected, children }: { tab: LobbyTab; selected: LobbyTab; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  // When what had focus is removed by a refresh, focus goes to the view, not to the top of the page.
  useFocusFallback(panel, panel);
  return (
    <div className="tabpanel" role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)} tabIndex={-1} hidden={tab !== selected} ref={panel}>
      {children}
    </div>
  );
}

interface ListProps {
  identity: Identity;
  onIdentityRejected: () => void;
  /** Something changed on the server: load the lists again. */
  onChanged: () => void;
  /** Say what just happened, above the lists. */
  onMessage: (message: string) => void;
}

/** Game lists open this many first; challenge cards are taller, so fewer. */
const FIRST_GAMES = 5;
const FIRST_CHALLENGES = 3;

function GameList({ title, label, list, games, ...rest }: ListProps & { title: string; label: string; list: string; games: AnyGame[] }) {
  const { visible, next, showMore, ref } = useShown(rest.identity.playerId, list, games.length, FIRST_GAMES);
  if (games.length === 0) return null;
  return (
    <>
      <h3 className="list-title">
        {title} ({games.length})
      </h3>
      <GameLinks games={games.slice(0, visible)} label={label} listRef={(el) => void (ref.current = el)} {...rest} />
      <ShowMore count={next} what="games" onClick={showMore} />
    </>
  );
}

function ChallengeSection({
  title,
  label,
  list,
  challenges,
  identity,
  onChanged,
  onIdentityRejected,
}: ListProps & { title: string; label: string; list: string; challenges: Challenge[] }) {
  const { visible, next, showMore, ref } = useShown(identity.playerId, list, challenges.length, FIRST_CHALLENGES);
  if (challenges.length === 0) return null;
  return (
    <>
      <h3 className="list-title">
        {title} ({challenges.length})
      </h3>
      <ChallengeList
        identity={identity}
        challenges={challenges}
        shown={visible}
        label={label}
        listRef={(el) => void (ref.current = el)}
        onChanged={onChanged}
        onIdentityRejected={onIdentityRejected}
      />
      <ShowMore count={next} what="challenges" onClick={showMore} />
    </>
  );
}

function GameLinks({
  games,
  label,
  listRef,
  identity,
  onIdentityRejected,
  onChanged,
  onMessage,
}: ListProps & { games: AnyGame[]; label: string; listRef: (el: HTMLUListElement | null) => void }) {
  return (
    <ul className="game-links" aria-label={label} ref={listRef}>
      {games.map((game) => {
        if (isTable(game)) {
          const yourTurn = needsYou(game);
          return (
            <li key={game.id}>
              <a href={`#/game/${game.id}`} className={`game-link${yourTurn ? ' game-link-your-turn' : ''}`}>
                <span className="game-link-title">with {othersAt(game)}</span>
                <span className="game-link-status">{describeTable(game)}</span>
                <span className="game-link-meta">
                  <span className="game-link-type game-link-type-yatzy">Yatzy</span> · {MODE_LABELS[game.yatzy.mode]} ·{' '}
                  {seated(game.players).length} players
                  {/* Still listed so it can be watched, and plainly not the player's to act on (#156). */}
                  {watching(game) && (
                    <>
                      {' '}
                      · <span className="watch-tag">Watch the table</span>
                    </>
                  )}
                </span>
              </a>
            </li>
          );
        }
        const opponent = opponentName(game);
        const yourTurn = needsYou(game);
        return (
          <li key={game.id}>
            <a href={`#/game/${game.id}`} className={`game-link${yourTurn ? ' game-link-your-turn' : ''}`}>
              <span className="game-link-title">{opponent ? `vs ${opponent}` : 'New game'}</span>
              <span className="game-link-status">{describeGame(game)}</span>
              <span className="game-link-meta">
                <span className={`game-link-type game-link-type-${game.type}`}>{typeLabel(game.type)}</span> · You play{' '}
                {game.yourSeat === 'white' ? 'White' : 'Black'} · {game.moveCount} moves
              </span>
            </a>
            {/* Nobody has joined: remind the creator who they invited (#113). Outside the link, so it can be selected. */}
            {game.status === 'waiting' && game.players.white?.id === identity.playerId && (
              <InvitedEmail identity={identity} gameId={game.id} onIdentityRejected={onIdentityRejected} />
            )}
            {/* A game from before challenges that nobody joined: its creator may cancel it (#134). */}
            {game.canCancel && (
              <CancelWaitingGame
                identity={identity}
                gameId={game.id}
                hasOpening={game.moveCount > 0}
                onCancelled={() => {
                  forgetInvitation(game.id);
                  onMessage('Invitation cancelled. The game is removed and its link no longer works.');
                  onChanged();
                }}
                onJoined={(joined) => {
                  // The join came first: the game is on and stays. Show it as it now is.
                  const who = !isTable(joined) ? joined.players.black?.displayName : null;
                  setFlash(`${who ?? 'Your friend'} joined just before you cancelled, so the game is on.`);
                  navigate(`#/game/${joined.id}`);
                }}
                onIdentityRejected={onIdentityRejected}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Who a new game is with: someone already played (by player ID, never by name) or an email to invite. */
type Target = { kind: 'player'; playerId: string } | { kind: 'email' };

/** Previous opponents shown before "Show all": the most recent ones, keeping the list compact. */
const SHORT_LIST = 6;
const sharedDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "3 games together · Last shared game 12 Nov 2026", or for a friend connected by invitation (#111): "No games together yet". */
function sharedSummary(o: PreviousOpponent): string {
  if (o.sharedGames === 0 || !o.lastSharedGameUpdatedAt) return 'No games together yet';
  return `${o.sharedGames} ${o.sharedGames === 1 ? 'game' : 'games'} together · Last shared game ${sharedDate.format(new Date(o.lastSharedGameUpdatedAt))}`;
}

function NewGame({
  identity,
  starts,
  askStarts,
  onCreated,
  onIdentityRejected,
}: {
  identity: Identity;
  /** How this backend starts games (#134). */
  starts: Starts;
  askStarts: () => Promise<Starts>;
  onCreated: () => void;
  onIdentityRejected: () => void;
}) {
  const [email, setEmail] = useState('');
  const [type, setType] = useState<GameType | 'yatzy'>('chess');
  // Nobody is chosen until the player picks someone (#73).
  const [choice, setChoice] = useState<Target | null>(null);
  const [opponents, setOpponents] = useState<PreviousOpponent[] | null>(null);
  // Whose details are open, from the Details button beside a name (#113).
  const [details, setDetails] = useState<PreviousOpponent | null>(null);
  const [opponentsFailed, setOpponentsFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ gameId: string; token: string | null; type: GameType } | null>(null);
  // A challenge just sent (#134): to a player by name, or by a link to send by hand.
  const [sent, setSent] = useState<{ type: GameType; name: string | null; token: string | null } | null>(null);
  const mark = useStillHere();
  // An attempt whose outcome is unknown. Retrying the same target (same friend email or same
  // opponent) and type with its request ID finds the game if it was created; changing any is a new request.
  const [uncertain, setUncertain] = useState<{ requestId: string; target: string; type: string } | null>(null);
  // The same for a Yatzy table: kept here so it survives choosing another game and coming back.
  const [uncertainTable, setUncertainTable] = useState<UncertainTable | null>(null);
  const [tableBusy, setTableBusy] = useState(false);
  const open = useRef(false);

  const loadOpponents = useCallback(async () => {
    try {
      const { opponents } = await gameApi.listOpponents(identity.credential);
      if (!open.current) return;
      setOpponents(opponents);
      setOpponentsFailed(false);
    } catch (e) {
      if (!open.current) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      // Keep any list already shown; never present a failure as "nobody played yet".
      setOpponentsFailed(true);
    }
  }, [identity.credential, onIdentityRejected]);

  useEffect(() => {
    open.current = true;
    const first = setTimeout(loadOpponents, 0);
    const onVisible = () => document.visibilityState === 'visible' && loadOpponents();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open.current = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadOpponents]);

  const known = opponents !== null && opponents.length > 0;
  // Without anyone to pick (still loading, failed or nobody yet) the invitation form is the way.
  // An email typed before the list arrived keeps the invitation path chosen.
  const mode: Target['kind'] | null = !known ? 'email' : (choice?.kind ?? (email ? 'email' : null));
  const opponent =
    mode === 'player' && choice?.kind === 'player' ? opponents?.find((o) => o.id === choice.playerId) : undefined;
  const target = mode === 'player' ? (opponent ? `player:${opponent.id}` : null) : mode === 'email' ? `email:${email.trim()}` : null;
  const retrying = uncertain !== null && uncertain.target === target && uncertain.type === type;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || target === null || type === 'yatzy') return;
    const friendEmail = email.trim();
    const requestId = retrying && uncertain ? uncertain.requestId : newRequestId();
    submitting.current = true;
    setBusy(true);
    setError(null);
    const here = mark();
    try {
      const how = starts === 'unknown' ? await askStarts() : starts;
      if (how === 'unknown') return setError('Couldn’t reach the game server. Try again.');
      if (how === 'challenges') {
        const { challenge, link } = await gameApi.createChallenge(
          identity.credential,
          requestId,
          opponent ? { type, friendPlayerId: opponent.id } : { type, friendEmail },
        );
        setUncertain(null);
        onCreated();
        // A retry that arrives after the friend has accepted: the game is already there.
        // (Not if the player has gone elsewhere meanwhile: they are not pulled back.)
        if (challenge.state === 'started' && challenge.gameId) return void (here() && navigate(`#/game/${challenge.gameId}`));
        if (link) rememberInvitation(challenge.id, link.token);
        setSent({ type, name: opponent?.displayName ?? null, token: link?.token ?? null });
        setEmail('');
        setChoice(null);
        return;
      }
      if (opponent) {
        const { game } = await gameApi.createGameWith(identity.credential, opponent.id, requestId, type);
        setUncertain(null);
        onCreated();
        navigate(`#/game/${game.id}`);
        return;
      }
      const { game, invitation } = await gameApi.createGame(identity.credential, friendEmail, requestId, type);
      if (invitation) rememberInvitation(game.id, invitation.token);
      setCreated({ gameId: game.id, token: invitation?.token ?? null, type });
      setUncertain(null);
      setEmail('');
      setChoice(null);
      onCreated();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        setUncertain({ requestId, target, type });
        setError(
          'Couldn’t confirm whether the game was created: the game server didn’t answer. Trying again is safe; it won’t create a second game.',
        );
      } else {
        setUncertain(null);
        setError(creationError(e, opponent ? 'player' : 'email'));
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const viaChallenge = starts === 'challenges';
  const label = busy
    ? viaChallenge
      ? 'Sending…'
      : 'Creating…'
    : retrying
      ? 'Try again'
      : viaChallenge
        ? mode === 'email'
          ? 'Create challenge link'
          : 'Send challenge'
        : mode === 'email'
          ? 'Create game'
          : 'Start game';

  // While a start is on its way, the game choice holds still: switching would take the form
  // (and with a table, its submit guard) away before the outcome is known, and a second start
  // of the same game would get a new request ID.
  const typePicker = (
    <fieldset className="type-picker" disabled={busy || tableBusy}>
      <legend>Game</legend>
      {(['chess', 'chess960', 'yatzy'] as const).map((option) => (
        <label key={option} className="type-option">
          <input type="radio" name="game-type" value={option} checked={type === option} onChange={() => setType(option)} />
          {option === 'chess960' ? 'Fischer Random (Chess960)' : typeLabel(option)}
        </label>
      ))}
    </fieldset>
  );
  const opponentsStatus = (
    <>
      {opponents === null && !opponentsFailed && <p className="muted">Looking for people you can play with…</p>}
      {opponentsFailed && (
        <p className="banner banner-warning opponents-failed">
          Couldn’t load the people you can play with.{known || type === 'yatzy' ? '' : ' You can still invite someone by email.'}{' '}
          <button type="button" className="text-button" onClick={loadOpponents}>
            Load the list again
          </button>
        </p>
      )}
    </>
  );

  return (
    <section className="card" aria-labelledby="new-game-title">
      {details && (
        <PlayerDetails identity={identity} subject={{ kind: 'other', player: details }} onClose={() => setDetails(null)} onIdentityRejected={onIdentityRejected} />
      )}
      <h2 id="new-game-title" tabIndex={-1}>
        Start a game
      </h2>
      {type === 'yatzy' ? (
        <NewTable
          identity={identity}
          starts={starts}
          askStarts={askStarts}
          typePicker={typePicker}
          opponentsStatus={opponentsStatus}
          opponents={opponents}
          uncertain={uncertainTable}
          onUncertain={setUncertainTable}
          onBusy={setTableBusy}
          onCreated={onCreated}
          onIdentityRejected={onIdentityRejected}
          onDetails={setDetails}
        />
      ) : sent ? (
        <>
          {sent.token ? (
            <>
              <p role="status">Your {GAME_TYPES[sent.type].label} challenge is ready. The game starts when your friend accepts; you play White.</p>
              <LinkShare link={challengeLink(sent.token)} shareTitle={`${GAME_TYPES[sent.type].label} in the park`}>
                Send this link to your friend yourself, by message or email. They see who invites them and choose to accept or decline.
                It works for the first person who answers, so share it only with them.
              </LinkShare>
            </>
          ) : (
            <p role="status">
              Challenge sent to {sent.name}. The {GAME_TYPES[sent.type].label} game starts when {sent.name} accepts; until then you’ll find
              it under Waiting. You play White.
            </p>
          )}
          <div className="button-row">
            <button type="button" className="button" onClick={() => setSent(null)}>
              Start another
            </button>
          </div>
        </>
      ) : created ? (
        <>
          {created.token ? (
            <>
              <p>Your {GAME_TYPES[created.type].label} game is ready. You play White.</p>
              <InvitationShare token={created.token} gameLabel={GAME_TYPES[created.type].label} />
            </>
          ) : (
            <p>Your friend has already joined this game.</p>
          )}
          <div className="button-row">
            <a className="button button-primary" href={`#/game/${created.gameId}`}>
              Go to the table
            </a>
            <button type="button" className="button" onClick={() => setCreated(null)}>
              Start another
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="form">
          {typePicker}
          {type === 'chess960' && (
            <div className="type-explainer">
              <p>{CHESS960_SUMMARY} The server draws your starting arrangement when the game is created.</p>
              <p>{CHESS960_CASTLING}</p>
            </div>
          )}

          {opponentsStatus}
          {known && (
            <fieldset className="opponent-picker">
              <legend>Play with</legend>
              {(showAll ? opponents : opponents.slice(0, SHORT_LIST)).map((o) => (
                <div key={o.id} className="opponent-row">
                  <label className="opponent-option">
                    <input
                      type="radio"
                      name="opponent"
                      value={o.id}
                      checked={mode === 'player' && choice?.kind === 'player' && choice.playerId === o.id}
                      onChange={() => setChoice({ kind: 'player', playerId: o.id })}
                      aria-labelledby={`opponent-${o.id}-name`}
                      aria-describedby={`opponent-${o.id}-meta`}
                    />
                    <span className="opponent-text">
                      <span id={`opponent-${o.id}-name`} className="opponent-name">
                        {o.displayName}
                      </span>
                      <span id={`opponent-${o.id}-meta`} className="opponent-meta">
                        {sharedSummary(o)}
                      </span>
                    </span>
                  </label>
                  {/* Beside the name, not inside its label: a second control (#113). */}
                  <button type="button" className="button button-quiet opponent-details" aria-label={`Details about ${o.displayName}`} onClick={() => setDetails(o)}>
                    Details
                  </button>
                </div>
              ))}
              {!showAll && opponents.length > SHORT_LIST && (
                <button type="button" className="text-button show-all" onClick={() => setShowAll(true)}>
                  Show all {opponents.length}
                </button>
              )}
              <label className="opponent-option opponent-option-new">
                <input
                  type="radio"
                  name="opponent"
                  value="new"
                  checked={mode === 'email'}
                  onChange={() => setChoice({ kind: 'email' })}
                />
                <span className="opponent-name">Invite someone new</span>
              </label>
            </fieldset>
          )}

          {mode === 'player' && opponent && (
            <p className="matchup">
              {viaChallenge
                ? `You play White and ${opponent.displayName} plays Black. The game starts when ${opponent.displayName} accepts your challenge.`
                : `You play White. ${opponent.displayName} plays Black and sees the game in their lobby.`}
            </p>
          )}
          {mode === 'email' && (
            <>
              <label>
                Friend’s email
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
              </label>
              <p className="fine-print-inline">
                You’ll get a link to send them yourself. No email is sent.
                {viaChallenge && ' The game starts when they accept.'}
              </p>
            </>
          )}
          {mode === null && (
            <p id="new-game-hint" className="fine-print-inline">
              Choose someone to play with, or invite someone new.
            </p>
          )}
          <p className="form-error" role="alert">
            {error}
          </p>
          <button
            type="submit"
            className="button button-primary"
            disabled={busy || target === null}
            aria-describedby={mode === null ? 'new-game-hint' : undefined}
          >
            {label}
          </button>
        </form>
      )}
    </section>
  );
}

/** A retry reached the server after the game it made was deleted (#93). The next start is a new game. */
const GAME_DELETED_TEXT = 'That game was started and has since been deleted. Start again if you want a new one.';

function creationError(e: unknown, mode: 'player' | 'email'): string {
  if (e instanceof ApiError) {
    if (e.code === 'unsupported_game_type') return 'This game type isn’t available here. Reload the page to update.';
    if (e.code === 'unsupported_game') return e.message;
    if (e.code === 'opponent_not_found') return 'You have no earlier game with that player. Invite them by email instead.';
    if (e.code === 'request_id_reused') return 'Couldn’t start that game. Please try again.';
    if (e.code === 'game_deleted') return GAME_DELETED_TEXT;
    if (e.code === 'challenge_limit') return e.message;
    if (e.code === 'challenge_closed') return 'That challenge was declined or cancelled in the meantime. Send a new one if you still want to play.';
  }
  return mode === 'email' ? 'Please enter your friend’s email address.' : 'Couldn’t start that game. Please try again.';
}

function JoinByLink() {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    // A game invitation leads to the table, a friend invitation (#111) to its own page.
    const route = routeFromInvitation(text);
    if (!route) return setError('That doesn’t look like an invitation link.');
    setText('');
    navigate(route);
  }

  return (
    <section className="card" aria-labelledby="join-title">
      <h2 id="join-title">Got an invitation?</h2>
      <form onSubmit={submit} className="form form-inline">
        <label>
          Paste an invitation link
          <input id="join-link" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit" className="button">
          Join
        </button>
      </form>
      <p className="form-error" role="alert">
        {error}
      </p>
    </section>
  );
}
