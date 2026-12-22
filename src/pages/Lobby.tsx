import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import CancelWaitingGame from '../components/CancelWaitingGame';
import ChallengeList, { Notices } from '../components/Challenges';
import ChessHistory from '../components/ChessHistory';
import DuelHistory from '../components/DuelHistory';
import InvitedEmail from '../components/InvitedEmail';
import InviteFriend from '../components/InviteFriend';
import { ShowMore, TabRow, type TabInfo } from '../components/LobbyTabs';
import StartGame from '../components/StartGame';
import YatzyHistory from '../components/YatzyHistory';
import { duelView, tableView, typeLabel } from '../games/registry';
import { describeDuel, LANGUAGE_LABELS, opponentOf, progressText } from '../games/wordduel';
import { describeTable, MODE_LABELS, othersAt, seated } from '../games/yatzy';
import { useStarts } from '../shared/contract';
import { describeGame, opponentName } from '../shared/describe';
import { setFlash, takeFlash } from '../shared/flash';
import { ApiError, gameApi, isDuel, isTable, type AnyGame, type Challenge, type DuelHistoryEntry, type HistoryEntry, type Notice, type TableResult } from '../shared/gameApi';
import { forgetInvitation, type Identity } from '../shared/identity';
import { finishedCount, GAMES_LIMIT, needsYou, splitOngoing, tabCount, watching, type Source } from '../shared/lobbyLists';
import { panelId, tabId, useFocusFallback, useShown } from '../shared/lobbyParts';
import { rememberedTab, rememberTab, type LobbyTab } from '../shared/lobbyView';
import {
  describeIntent,
  discardStart,
  markLinkSeen,
  markStartSeen,
  startIsOver,
  useInviteRequest,
  useStartRequest,
  type InviteRecord,
  type StartRecord,
} from '../shared/requests';
import { navigate } from '../shared/route';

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
  // Finished Word duels (#177): their own record, from a backend that knows them.
  const [duels, setDuels] = useState<DuelHistoryEntry[]>([]);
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
  // Starting a game and inviting a friend each open in place of the lists (#157). Which one is
  // open is not remembered and never in the address: Back leaves Your games, as before.
  const [panel, setPanel] = useState<null | 'start' | 'invite' | 'paste'>(null);
  const opener = useRef<HTMLElement | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const start = useStartRequest(identity.playerId);
  const invite = useInviteRequest(identity.playerId);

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
      // A table or a duel in a schema this client cannot read is left out, like any unknown game.
      setGames(games.value.games.filter((game) => (!isTable(game) || tableView(game)) && (!isDuel(game) || duelView(game))));
      for (const game of games.value.games) if (game.status !== 'waiting') forgetInvitation(identity.credential, game.id);
    }
    if (history.status === 'fulfilled') {
      setHistory(history.value.history);
      setTables((history.value.tables ?? []).filter((table) => table.gameType === 'yatzy' && table.result?.yatzy?.standings));
      setDuels((history.value.duels ?? []).filter((entry) => entry.gameType === 'wordduel' && Array.isArray(entry.games)));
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

  // A start that settled changes the lists: it is under Waiting, or among the games.
  const startSettled = start && start.state !== 'sending' ? `${start.requestId}:${start.state}` : null;
  useEffect(() => {
    if (!startSettled) return;
    const soon = setTimeout(refresh, 0);
    return () => clearTimeout(soon);
  }, [startSettled, refresh]);

  // An outcome or a refusal is seen once its view shows it. One that was seen is not kept after
  // the player has left the view: by closing it (below) or by going elsewhere and coming back (here).
  const [arrivedWith] = useState(start);
  useEffect(() => {
    if (startIsOver(arrivedWith)) discardStart(identity.playerId);
  }, [arrivedWith, identity.playerId]);
  useEffect(() => {
    if (panel === 'start') markStartSeen(identity.playerId);
    if (panel === 'invite' || panel === 'paste') markLinkSeen(identity.playerId);
  }, [panel, start, invite, identity.playerId]);

  function openPanel(next: 'start' | 'invite' | 'paste', from: HTMLElement) {
    opener.current = from;
    setPanel(next);
  }
  const closePanel = useCallback(() => {
    if (panel === 'start' && (start?.state === 'done' || start?.state === 'refused')) discardStart(identity.playerId);
    setPanel(null);
  }, [panel, start, identity.playerId]);
  // Focus goes back to what opened the view, or to Start a game when that is no longer there.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (panel !== null) return void (wasOpen.current = true);
    if (!wasOpen.current) return;
    wasOpen.current = false;
    (opener.current?.isConnected ? opener.current : startButton.current)?.focus();
  }, [panel]);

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
      count: tabCount([{ count: history === null ? null : finishedCount(history, tables, duels), failed: failed.history, name: 'finished games' }]),
    },
  ];
  const nothingYet = loaded !== null && challenges !== null && loaded.length === 0 && history !== null && history.length === 0 && tables.length === 0 && duels.length === 0 && incoming.length + outgoing.length === 0;
  // Whether there are challenges is known: they loaded, or this backend has none.
  const challengesKnown = challenges !== null || !withChallenges;
  const lists = { identity, onIdentityRejected, onChanged: refresh, onMessage: setShownFlash };

  return (
    <div className="page">
      {/* The lists stay in the page while a view is open in their place: they keep loading, and what is open in them stays open. */}
      <section className="card your-games" aria-labelledby="games-title" hidden={panel !== null}>
        <div className="your-games-head">
          <h2 id="games-title">Your games</h2>
          <div className="your-games-actions">
            <button type="button" className="button button-primary" ref={startButton} onClick={(e) => openPanel('start', e.currentTarget)}>
              Start a game
            </button>
            <button type="button" className="button" onClick={(e) => openPanel('invite', e.currentTarget)}>
              Invite a friend
            </button>
          </div>
          <button type="button" className="text-button your-games-paste" onClick={(e) => openPanel('paste', e.currentTarget)}>
            Got an invitation link?
          </button>
        </div>
        <StartStrip start={start} onOpen={(from) => openPanel('start', from)} />
        <InviteStrip invite={invite} onOpen={(from) => openPanel('invite', from)} />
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
          {history !== null && history.length === 0 && tables.length === 0 && duels.length === 0 && <p className="muted empty">Finished games will be kept here.</p>}
          {history && <ChessHistory history={history} playerId={identity.playerId} />}
          <YatzyHistory tables={tables} playerId={identity.playerId} />
          <DuelHistory duels={duels} playerId={identity.playerId} />
        </TabPanel>
      </section>

      {panel === 'start' && (
        <StartGame
          identity={identity}
          starts={starts}
          askStarts={askStarts}
          onClose={closePanel}
          onInvite={() => setPanel('invite')}
          onIdentityRejected={onIdentityRejected}
        />
      )}
      {(panel === 'invite' || panel === 'paste') && (
        <InviteFriend identity={identity} paste={panel === 'paste'} onClose={closePanel} onIdentityRejected={onIdentityRejected} />
      )}

      {panel === null && (
        <p className="page-footnote">
          Sitting together? <a href="#/local">Play on one device</a>: you take turns on this device, and the game is saved only in
          this browser.
        </p>
      )}
    </div>
  );
}

type Open = (from: HTMLElement) => void;

/**
 * A start whose view is closed, and that the player has not seen the end of: still on its way,
 * unanswered, refused, or done while they were elsewhere. Never silent, and one step from its view.
 */
function StartStrip({ start, onOpen }: { start: StartRecord | null; onOpen: Open }) {
  if (!start || startIsOver(start)) return null;
  const what = describeIntent(start.intent);
  const problem = start.state === 'unconfirmed' || start.state === 'refused';
  return (
    <div className={`banner pending-strip${problem ? ' banner-error' : ' flash'}`} role={problem ? 'alert' : 'status'}>
      <p>
        {start.state === 'sending' && `Sending: ${what}…`}
        {start.state === 'unconfirmed' && `Your request to start ${what} couldn’t be confirmed. It may or may not have been sent.`}
        {start.state === 'refused' && `${what} wasn’t started. ${start.message}`}
        {start.state === 'done' &&
          (start.outcome.kind === 'started'
            ? `${what} has started.`
            : start.outcome.kind === 'sent' && !start.outcome.token
              ? `${what}: your challenge is sent. It is under Waiting.`
              : `${what}: your link is ready. It is also under Waiting.`)}
      </p>
      <button type="button" className="button" onClick={(e) => onOpen(e.currentTarget)}>
        Open it
      </button>
    </div>
  );
}

/** The same for a friend invitation: an unanswered creation, or a new link not yet looked at. */
function InviteStrip({ invite, onOpen }: { invite: InviteRecord; onOpen: Open }) {
  const unconfirmed = invite.creating?.state === 'unconfirmed' || (invite.replaceError !== null && !invite.replaceError.gone);
  const unseen = invite.fresh !== null && !invite.fresh.seen;
  if (!unconfirmed && !unseen) return null;
  return (
    <div className={`banner pending-strip${unseen ? ' flash' : ' banner-error'}`} role={unseen ? 'status' : 'alert'}>
      <p>
        {unseen
          ? 'Your new friend invitation link is ready.'
          : invite.creating?.state === 'unconfirmed'
            ? 'Your friend invitation couldn’t be confirmed. It may or may not have been created.'
            : 'Replacing a friend invitation link couldn’t be confirmed. The old link may already have stopped working.'}
      </p>
      <button type="button" className="button" onClick={(e) => onOpen(e.currentTarget)}>
        Open it
      </button>
    </div>
  );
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
        if (isDuel(game)) {
          // No turns: the duel is the player's while they have a word to lock or a guess to make.
          // Nothing of the other player's progress is known here, so nothing of it is shown.
          const yours = needsYou(game);
          return (
            <li key={game.id}>
              <a href={`#/game/${game.id}`} className={`game-link${yours ? ' game-link-your-turn' : ''}`}>
                <span className="game-link-title">vs {opponentOf(game)}</span>
                <span className="game-link-status">{describeDuel(game)}</span>
                <span className="game-link-meta">
                  <span className="game-link-type game-link-type-wordduel">Word duel</span> · {LANGUAGE_LABELS[game.wordduel.language]} ·{' '}
                  {progressText(game.wordduel)}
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
                  forgetInvitation(identity.credential, game.id);
                  onMessage('Invitation cancelled. The game is removed and its link no longer works.');
                  onChanged();
                }}
                onJoined={(joined) => {
                  // The join came first: the game is on and stays. Show it as it now is.
                  const who = !isTable(joined) && !isDuel(joined) ? joined.players.black?.displayName : null;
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
