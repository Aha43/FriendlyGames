// A Yatzy table shared with friends (#86). The server is authoritative: it rolls the dice,
// calculates scores and banked throws, and this page shows the last confirmed table. Holding dice
// and choosing a row are local until the player presses Throw or Score.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cardOf,
  decidedBy,
  describeTable,
  FREE_THROWS,
  hasResigned,
  listNames,
  MODE_LABELS,
  MODE_SUMMARY,
  nameAt,
  nextThrow,
  openRows,
  ordinal,
  othersAt,
  preview,
  remainingAt,
  resignedSeats,
  ROW_LABELS,
  ROWS,
  seated,
  TOKENS_SUMMARY,
  UPPER_BONUS,
  UPPER_BONUS_THRESHOLD,
  wonByResignation,
  type Row,
} from '../games/yatzy';
import DeleteGame from '../components/DeleteGame';
import Disclosure from '../components/Disclosure';
import Voice from '../components/Voice';
import { tableView, UNSUPPORTED_GAME_TEXT } from '../games/registry';
import { ApiError, gameApi, isTable, NetworkError, type TableAction, type TableGame, type TableSeat } from '../shared/gameApi';
import { useYatzyResignation } from '../shared/contract';
import type { Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { useOutOfSight, useTurnLayout } from '../shared/yatzyLayout';

const POLL_MS = 4_000;
const POSITIONS = [0, 1, 2, 3, 4];
const UPPER: readonly Row[] = ROWS.slice(0, 6);
const LOWER: readonly Row[] = ROWS.slice(6);

const finishedDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const bankedThrows = (n: number) => plural(n, 'banked throw', 'banked throws');

interface Pending {
  requestId: string;
  expectedRevision: number;
  action: TableAction;
  /** Set when sending failed: whether it was saved is unknown, and it can be retried as-is. */
  failure: string | null;
}

interface YatzyPageProps {
  identity: Identity;
  gameId: string;
  /** The table as first loaded by the game route. */
  initial: TableGame;
  onIdentityRejected: () => void;
}

export default function YatzyPage({ identity, gameId, initial, onIdentityRejected }: YatzyPageProps) {
  const [game, setGame] = useState<TableGame>(initial);
  const [missing, setMissing] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Dice held for the next throw and the row picked to score: local choices that belong to one
  // moment of one turn (see `moment` below), so a table that has moved on never inherits them.
  const [held, setHeld] = useState<{ moment: string; positions: number[] } | null>(null);
  const [picked, setPicked] = useState<{ moment: string; row: Row } | null>(null);
  const tray = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  // Asking to resign opens a confirmation; nothing is sent until it is confirmed.
  const [confirmingResign, setConfirmingResign] = useState(false);
  // The backend says whether tables can be resigned from; a table already resigned from shows it can.
  const resignationOffered = useYatzyResignation();
  // The newest revision an unconfirmed action was repeated against, so each is tried once.
  const repeatedAt = useRef<number | null>(null);

  /** Accept a confirmed table from the server, never going back to an older revision. */
  const accept = useCallback((next: TableGame) => {
    if (!tableView(next)) return setUnsupported(true);
    setGame((current) => (current.id === next.id && current.revision > next.revision ? current : next));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { game } = await gameApi.getGame(identity.credential, gameId);
      if (isTable(game)) accept(game);
      else setUnsupported(true);
      setOffline(false);
    } catch (e) {
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) setOffline(true);
      else if (e instanceof ApiError && e.status === 401) onIdentityRejected();
      else if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (e instanceof ApiError && e.code === 'unsupported_game') setUnsupported(true);
    }
  }, [identity.credential, gameId, accept, onIdentityRejected]);

  const finished = game.status === 'finished';

  // Poll while the page is visible and the table can still change.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !finished && !sending.current) refresh();
    }, POLL_MS);
    const onReturn = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [refresh, finished]);

  const active = pending;

  const send = useCallback(async (next: Pending) => {
    if (sending.current) return;
    sending.current = true;
    setPending({ ...next, failure: null });
    setNotice(null);
    try {
      const result = await gameApi.submitTableAction(identity.credential, gameId, next.requestId, next.expectedRevision, next.action);
      accept(result.game);
      setPending(null);
      setOffline(false);
    } catch (e) {
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        // Unknown whether it arrived. Keep it for a retry with the same request ID and intent:
        // the server then answers with the dice, score or resignation it already saved.
        const kind = next.action.type;
        const what = kind === 'throw' ? 'throw' : kind === 'score' ? 'score' : 'resignation';
        const twice = kind === 'throw' ? 'it won’t roll or cost a banked throw twice' : kind === 'score' ? 'it won’t be scored twice' : 'you can’t resign twice';
        setPending({
          ...next,
          failure: `Couldn’t confirm whether your ${what} was saved: the game server didn’t answer. Retrying is safe; ${twice}.`,
        });
      } else if (e instanceof ApiError && e.status === 401) {
        onIdentityRejected();
      } else {
        setPending(null);
        if (e instanceof ApiError && e.code === 'stale_revision' && e.game && isTable(e.game)) {
          accept(e.game);
          setNotice('The table changed before that was saved. Here’s the latest.');
        } else {
          setNotice(e instanceof ApiError ? e.message : 'That didn’t work.');
          refresh();
        }
      }
    } finally {
      sending.current = false;
    }
  }, [identity.credential, gameId, accept, refresh, onIdentityRejected]);

  // An unconfirmed action and a table that has moved past the revision it was based on. Since a
  // player can resign at any time (#136), a newer table does not say whether this action was
  // saved: someone else's resignation moves the table too. So the same request is sent once
  // more by itself. The server answers it from what it saved, or says the table changed first;
  // either way nothing is done twice and nothing is silently dropped.
  useEffect(() => {
    if (!pending?.failure || game.revision <= pending.expectedRevision || repeatedAt.current === game.revision) return;
    repeatedAt.current = game.revision;
    const again = setTimeout(() => void send(pending), 0);
    return () => clearTimeout(again);
  }, [pending, game.revision, send]);

  function act(action: TableAction) {
    if (active || sending.current) return;
    repeatedAt.current = null;
    send({ requestId: newRequestId(), expectedRevision: game.revision, action, failure: null });
  }

  const view = game.yatzy;
  const me = game.yourSeat;
  const players = useMemo(() => seated(game.players), [game.players]);
  const iResigned = hasResigned(view, me);
  const myTurn = !finished && view.current === me && !iResigned;
  const turn = view.turn;
  const thrown = turn.throws > 0 && turn.dice !== null;
  // The moment local choices were made in: who is to play, how many rows they have filled, which
  // throw this is and what it showed. A refresh, an opened section or someone else's resignation
  // changes none of these, so the choices stay. A throw, a score or the next player changes one,
  // so they go. Seat and throw number alone would come round again; the filled rows and the dice
  // tell one round from the next.
  const moment = view.current ? `${view.current}|${Object.keys(cardOf(view, view.current).scores).length}|${turn.throws}|${turn.dice?.join('') ?? ''}` : '';
  const layout = useTurnLayout(view.mode);
  // The turn bar: pinned to the bottom of the screen while the card is read (Free, on a phone).
  const pinned = layout === 'pinned' && myTurn && thrown;
  const trayGone = useOutOfSight(tray, pinned);
  // A focused control is never left under the bar: the page keeps that much room when it scrolls to one.
  useEffect(() => {
    if (!pinned || !bar.current) return;
    const root = document.documentElement;
    const keep = () => (root.style.scrollPaddingBottom = `${(bar.current?.offsetHeight ?? 0) + 16}px`);
    keep();
    const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(keep) : null;
    watcher?.observe(bar.current);
    return () => {
      watcher?.disconnect();
      root.style.scrollPaddingBottom = '';
    };
  }, [pinned]);

  if (unsupported) {
    return (
      <div className="page">
        <section className="card">
          <h2>Can’t show this game</h2>
          <p>{UNSUPPORTED_GAME_TEXT}</p>
          <a className="button" href="#/">
            Your games
          </a>
        </section>
      </div>
    );
  }
  if (missing) {
    return (
      <div className="page">
        <section className="card">
          <h2>Game not found</h2>
          <p>This game doesn’t exist, was deleted, or isn’t one of yours.</p>
          <a className="button" href="#/">
            Your games
          </a>
        </section>
      </div>
    );
  }

  // Dice kept for the last throw stay held for the next one until the player changes them.
  const heldNow = myTurn && thrown ? (held?.moment === moment ? held.positions : turn.kept) : [];
  const cost = nextThrow(view, me);
  const open = myTurn && thrown ? openRows(view, me) : [];
  // Forced has one row to score, so nothing to pick; Free needs a choice.
  const row = view.mode === 'forced' ? (open[0] ?? null) : picked?.moment === moment && open.includes(picked.row) ? picked.row : null;
  const rowPreview = row ? preview(view, row) : null;
  const busy = !!active;

  function toggle(position: number) {
    const next = heldNow.includes(position) ? heldNow.filter((p) => p !== position) : [...heldNow, position].sort((a, b) => a - b);
    setHeld({ moment, positions: next });
  }

  let statusLine = describeTable(game);
  if (myTurn) statusLine = thrown ? 'Your turn: keep dice and throw again, or score' : 'Your turn: throw the dice';
  if (active && !active.failure) {
    statusLine = active.action.type === 'throw' ? 'Throwing…' : active.action.type === 'score' ? 'Saving your score…' : 'Resigning…';
  }
  // Leaving is offered to anyone still playing, on or off their turn, where the backend has it.
  const canResign = !finished && !iResigned && (resignationOffered || resignedSeats(view).length > 0);

  const rolling = 5 - heldNow.length;
  let throwLabel = 'Throw the dice';
  if (thrown) throwLabel = heldNow.length === 0 ? 'Throw all five again' : `Keep ${heldNow.length}, throw ${rolling} again`;
  const throwBlocked = !myTurn || busy || (thrown && (heldNow.length === 5 || !cost.allowed));
  let throwNote: string | null = null;
  if (myTurn && thrown) {
    if (!cost.allowed) throwNote = 'No throws left this turn and none banked: score a row.';
    else if (heldNow.length === 5) throwNote = 'Keep at most four dice to throw again.';
    else if (cost.cost === 1) throwNote = `Another throw uses 1 of your ${bankedThrows(cardOf(view, me).tokens)}.`;
  }

  const current = view.current;
  const whose = current ? nameAt(game, current) : null;
  const throwInfo = !thrown
    ? null
    : turn.throws <= FREE_THROWS
      ? `Throw ${turn.throws} of ${FREE_THROWS}`
      : `Throw ${turn.throws} (${plural(turn.throws - FREE_THROWS, 'banked throw', 'banked throws')} used)`;

  const scoreNote =
    row && rowPreview
      ? `${rowPreview.banked > 0 ? `Banks ${plural(rowPreview.banked, 'throw', 'throws')} for later.` : 'Banks no throws.'}${view.mode === 'forced' ? ' Forced order: this is your next row.' : ''}`
      : 'Pick an empty row on your card to score these dice. Each shows what it would give.';
  // One Throw and one Score at a time, wherever the layout puts them. The words on the bar are
  // shorter; the name read out is the same.
  const onThrow = () => act({ type: 'throw', keep: thrown ? heldNow : [] });
  const onScore = () => row && act({ type: 'score', row });
  const throwClass = `button${row && view.mode === 'free' ? '' : ' button-primary'}`;
  const throwInline = (
    <button type="button" className={throwClass} disabled={throwBlocked} aria-describedby={throwNote ? 'throw-note' : undefined} onClick={onThrow}>
      {throwLabel}
    </button>
  );
  const throwInBar = (
    // Shorter words for the room there is; the name read out, and spoken to press it, is the usual one.
    <button type="button" className={throwClass} disabled={throwBlocked} aria-label={throwLabel} aria-describedby={throwNote ? 'throw-note' : undefined} onClick={onThrow}>
      {heldNow.length === 0 ? 'Throw all five' : `Keep ${heldNow.length}, throw ${rolling}`}
    </button>
  );
  const scoreName = row && rowPreview ? `Score ${rowPreview.points} in ${ROW_LABELS[row]}` : null;
  const scoreInline = scoreName ? (
    <button type="button" className="button button-primary" disabled={busy} onClick={onScore}>
      {scoreName}
    </button>
  ) : (
    <button type="button" className="button" disabled>
      Pick a row to score
    </button>
  );
  const scoreInBar =
    scoreName && row && rowPreview ? (
      <button type="button" className="button button-primary" disabled={busy} aria-label={scoreName} onClick={onScore}>
        Score {rowPreview.points}
        <span className="turn-row">{ROW_LABELS[row]}</span>
      </button>
    ) : (
      <button type="button" className="button" disabled>
        Pick a row
      </button>
    );
  const recovery = active?.failure ? (
    <>
      <button type="button" className="button button-primary" onClick={() => send(active)}>
        Retry
      </button>
      <button
        type="button"
        className="button"
        onClick={() => {
          setPending(null);
          refresh();
        }}
      >
        Cancel
      </button>
    </>
  ) : null;

  return (
    <>
      <section className="table yatzy-table" aria-label={`Yatzy: you with ${othersAt(game)}`}>
        <div className="yatzy-head">
          <p className="yatzy-mode">Yatzy · {MODE_LABELS[view.mode]}</p>
          <p className={`yatzy-status${finished ? ' yatzy-status-finished' : ''}`} role="status">
            {statusLine}
          </p>
        </div>

        {!finished && (
          <>
            <div className="dice-tray" ref={tray} role="group" aria-label={myTurn ? 'Your dice' : `${whose}’s dice`}>
              {POSITIONS.map((position) => {
                const value = thrown ? turn.dice![position] : null;
                // Your own holds while it is your turn; for everyone else, what was kept for the latest throw.
                const kept = myTurn ? heldNow.includes(position) : thrown && turn.kept.includes(position);
                return (
                  <button
                    key={position}
                    type="button"
                    className={`die${kept ? ' die-kept' : ''}${value === null ? ' die-blank' : ''}`}
                    aria-pressed={kept}
                    aria-label={value === null ? `Die ${position + 1}: not thrown yet` : `Die ${position + 1}: ${value}`}
                    disabled={!myTurn || !thrown || busy}
                    onClick={() => toggle(position)}
                  >
                    <DieFace value={value} />
                    <span className="die-state">{value === null ? '' : kept ? 'Kept' : myTurn && !busy ? 'Keep' : ''}</span>
                  </button>
                );
              })}
            </div>
            <p className="throw-info">
              {throwInfo ?? (myTurn ? 'Three throws a turn. Tap a die to keep it between throws.' : `Waiting for ${whose} to throw.`)}
              {myTurn && ` · You have ${bankedThrows(cardOf(view, me).tokens)}.`}
            </p>
          </>
        )}

        {/* What needs the player now is here, under the dice, and never inside a section that closes. */}
        {offline && (
          <p className="banner banner-warning" role="alert">
            Can’t reach the game server. Showing the last saved table.
          </p>
        )}
        <p className="game-notice" aria-live="polite">
          {notice}
        </p>
        {/* An unconfirmed action: here, unless the turn bar is pinned. Then it is in the bar, where it cannot scroll away. */}
        {active?.failure && !pinned && (
          <div className="banner banner-error" role="alert">
            <p>{active.failure}</p>
            <div className="button-row">{recovery}</div>
          </div>
        )}

        {myTurn && !pinned && (
          <div className="turn-inline">
            <div className="turn-actions">
              {throwInline}
              {thrown && layout === 'inline' && scoreInline}
            </div>
            {throwNote && (
              <p id="throw-note" className="turn-note">
                {throwNote}
              </p>
            )}
            {thrown && layout === 'inline' && <p className="turn-note">{scoreNote}</p>}
          </div>
        )}

        {finished && view.standings && (
          <Results game={game} />
        )}
      </section>

      <section className="game-panel yatzy-panel" aria-label="Scorecard">
        <table className={`scorecard scorecard-${players.length}`}>
          <caption>
            {finished ? 'Final scorecard' : view.mode === 'forced' ? 'Scorecard, filled top to bottom' : 'Scorecard'}
          </caption>
          <thead>
            <tr>
              <th scope="col">Row</th>
              {players.map(({ seat, player }) => (
                <th
                  key={seat}
                  scope="col"
                  className={`${seat === me ? 'scorecard-me' : ''}${seat === current ? ' scorecard-current' : ''}`}
                  title={player.displayName}
                >
                  <span className="scorecard-name">{seat === me ? 'You' : player.displayName}</span>
                  {seat === current && <span className="visually-hidden"> (to play)</span>}
                  {/* Columns are too narrow for the word with four players: a mark here, the names below the card. */}
                  {hasResigned(view, seat) && (
                    <span className="scorecard-resigned">
                      <span aria-hidden="true">⚑</span>
                      <span className="visually-hidden"> Resigned</span>
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {UPPER.map((r) => (
              <ScoreRow key={r} row={r} game={game} open={open} chosen={row} busy={busy} next={view.mode === 'forced' && open[0] === r} onPick={(r) => setPicked({ moment, row: r })} />
            ))}
            <SumRow label="Sum" game={game} value={(seat) => cardOf(view, seat).upperSum} />
            <SumRow label={`Bonus (at ${UPPER_BONUS_THRESHOLD})`} game={game} value={(seat) => cardOf(view, seat).bonus} />
            {LOWER.map((r) => (
              <ScoreRow key={r} row={r} game={game} open={open} chosen={row} busy={busy} next={view.mode === 'forced' && open[0] === r} onPick={(r) => setPicked({ moment, row: r })} />
            ))}
          </tbody>
          <tfoot>
            <SumRow label="Total" game={game} value={(seat) => cardOf(view, seat).total} strong />
            <SumRow label="Banked throws" game={game} value={(seat) => cardOf(view, seat).tokens} />
          </tfoot>
        </table>

        {resignedSeats(view).length > 0 && (
          <p className="resigned-legend">
            <span aria-hidden="true">⚑</span> Resigned: {listNames(resignedSeats(view).map((seat) => nameAt(game, seat)))}. Scores stay as they were
            recorded.
          </p>
        )}

        {/* A screen too low for a pinned bar: Score is under the card, where the row was picked. */}
        {myTurn && thrown && layout === 'short' && (
          <div className="score-bar">
            {scoreInline}
            <p className="turn-note">{scoreNote}</p>
          </div>
        )}

        {pinned && (
          <div ref={bar} className={`turn-bar${active?.failure ? ' turn-bar-unconfirmed' : ''}`} role="group" aria-label="Your turn">
            {/* The dice, once the tray above has scrolled away: the same dice, the same holds. */}
            {trayGone && (
              <div className="mini-dice" role="group" aria-label="Dice in the turn bar">
                {POSITIONS.map((position) => {
                  const kept = heldNow.includes(position);
                  return (
                    <button
                      key={position}
                      type="button"
                      className="mini-die"
                      aria-pressed={kept}
                      aria-label={`Die ${position + 1}: ${turn.dice![position]}`}
                      disabled={busy}
                      onClick={() => toggle(position)}
                    >
                      <DieFace value={turn.dice![position]} />
                      <span>{kept ? 'Kept' : busy ? '' : 'Keep'}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {active?.failure ? (
              <>
                <p className="turn-alert" role="alert">
                  {active.failure}
                </p>
                <div className="turn-actions">{recovery}</div>
              </>
            ) : (
              <>
                <div className="turn-actions">
                  {throwInBar}
                  {scoreInBar}
                </div>
                <p className="turn-note">{row ? scoreNote : 'Tap a number on your card to choose a row.'}</p>
                {throwNote && (
                  <p id="throw-note" className="turn-note">
                    {throwNote}
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {iResigned && !finished && (
          <p className="resigned-note">
            You resigned from this table. Your scores stay on the card as they were, and you can watch the others finish.
          </p>
        )}

        {finished && <p className="finished-date">Finished {finishedDate.format(new Date(game.updatedAt))}</p>}
        {finished && game.canDelete && (
          <DeleteGame
            identity={identity}
            gameId={game.id}
            description={`Yatzy table with ${othersAt(game)}, finished ${finishedDate.format(new Date(game.updatedAt))}`}
            onIdentityRejected={onIdentityRejected}
          />
        )}

        <Voice identity={identity} game={game} />

        {canResign && (
          <Disclosure title="Table">
            <ResignTable
              game={game}
              open={confirmingResign}
              busy={busy}
              discardsDice={myTurn && thrown}
              onAsk={() => setConfirmingResign(true)}
              onKeep={() => setConfirmingResign(false)}
              // The confirmation stays where it is until the answer has come: a second press in a
              // hurry then lands on its disabled button, not on whatever would move up into its place.
              onConfirm={() => act({ type: 'resign' })}
            />
          </Disclosure>
        )}
        <Disclosure title="How this Yatzy works">
          <p>{MODE_SUMMARY[view.mode]}</p>
          <p>{TOKENS_SUMMARY}</p>
          <p>
            Pairs and three or four of a kind count only the matching dice; full house and chance count all five. Small
            straight (1–5) is 15, large straight (2–6) is 20, Yatzy is 50. {UPPER_BONUS_THRESHOLD} or more in Ones to Sixes
            adds {UPPER_BONUS}. Highest total wins.
          </p>
        </Disclosure>

        <p className="page-footnote">
          <a href="#/" className="back-link">← Your games</a>
        </p>
      </section>
    </>
  );
}

function ScoreRow({
  row,
  game,
  open,
  chosen,
  busy,
  next = false,
  onPick,
}: {
  row: Row;
  game: TableGame;
  open: Row[];
  chosen: Row | null;
  busy: boolean;
  /** Forced order: the one row these dice can go in. */
  next?: boolean;
  onPick: (row: Row) => void;
}) {
  const view = game.yatzy;
  const me = game.yourSeat;
  const forced = view.mode === 'forced';
  return (
    <tr className={`${chosen === row ? 'scorecard-chosen' : ''}${next ? ' scorecard-next' : ''}` || undefined}>
      <th scope="row">{ROW_LABELS[row]}</th>
      {seated(game.players).map(({ seat }) => {
        const score = cardOf(view, seat).scores[row];
        const className = `${seat === me ? 'scorecard-me' : ''}${seat === view.current ? ' scorecard-current' : ''}`;
        if (score !== undefined) {
          return (
            <td key={seat} className={className}>
              {score}
            </td>
          );
        }
        const points = seat === me && open.includes(row) ? preview(view, row)?.points : undefined;
        if (points === undefined) {
          return <td key={seat} className={className} />;
        }
        // An open row shows what the dice would give. In Free it is the control that picks the row;
        // in Forced there is nothing to pick, so it is only shown.
        return (
          <td key={seat} className={`${className} scorecard-open`}>
            {forced ? (
              <span className="scorecard-preview" aria-label={`${ROW_LABELS[row]} would score ${points}`}>
                {points}
              </span>
            ) : (
              <button
                type="button"
                className="scorecard-pick"
                aria-pressed={chosen === row}
                aria-label={`${ROW_LABELS[row]}: would score ${points}`}
                disabled={busy}
                onClick={() => onPick(row)}
              >
                {points}
              </button>
            )}
          </td>
        );
      })}
    </tr>
  );
}

function SumRow({ label, game, value, strong = false }: { label: string; game: TableGame; value: (seat: TableSeat) => number; strong?: boolean }) {
  return (
    <tr className={`scorecard-sum${strong ? ' scorecard-total' : ''}`}>
      <th scope="row">{label}</th>
      {seated(game.players).map(({ seat }) => (
        <td key={seat} className={`${seat === game.yourSeat ? 'scorecard-me' : ''}${seat === game.yatzy.current ? ' scorecard-current' : ''}`}>
          {value(seat)}
        </td>
      ))}
    </tr>
  );
}

/**
 * Leaving the table (#136). Nothing is sent before the confirmation, which says what leaving
 * means for this player and for the others.
 */
function ResignTable({
  game,
  open,
  busy,
  discardsDice,
  onAsk,
  onKeep,
  onConfirm,
}: {
  game: TableGame;
  open: boolean;
  busy: boolean;
  /** It is this player's turn and they have thrown: those dice will not be scored. */
  discardsDice: boolean;
  onAsk: () => void;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const others = remainingAt(game).filter((seat) => seat !== game.yourSeat);
  const names = listNames(others.map((seat) => nameAt(game, seat)));
  if (!open) {
    return (
      <p className="resign-table">
        <button type="button" className="button button-quiet" disabled={busy} onClick={onAsk}>
          Resign from this table…
        </button>
      </p>
    );
  }
  return (
    <div className="confirm resign-table" role="group" aria-label="Confirm resigning from the table">
      <p>
        Resign from this table? You take no more turns. The scores you have recorded stay on the card, marked Resigned,
        and you get no place in the result.{discardsDice ? ' The dice you have thrown this turn are not scored.' : ''}
      </p>
      <p>
        {others.length === 1
          ? `${names} is then the last player left, so the table ends and ${names} wins.`
          : `${names} play on. The table ends when they have filled their cards, or when one player is left.`}
      </p>
      <div className="button-row">
        <button type="button" className="button button-danger" disabled={busy} onClick={onConfirm}>
          Resign
        </button>
        <button type="button" className="button" disabled={busy} onClick={onKeep}>
          Keep playing
        </button>
      </div>
    </div>
  );
}

/**
 * The finished table: places, and how a tie on points was settled. A table that ended because
 * one player was left says so instead: that win compares no points or banked throws. Players
 * who resigned are listed apart, with what they had recorded and without a place.
 */
function Results({ game }: { game: TableGame }) {
  const standings = game.yatzy.standings!;
  const byResignation = wonByResignation(game.yatzy);
  const how = decidedBy(standings);
  const top = standings[0];
  const youFirst = (seats: TableSeat[]) => listNames(seats.map((seat) => nameAt(game, seat)).sort((a, b) => Number(b === 'You') - Number(a === 'You')));
  // Everyone level on points with the leader, and of those, who actually won (first place).
  const level = top ? standings.filter((s) => s.total === top.total).map((s) => s.seat) : [];
  const winners = standings.filter((s) => s.place === 1).map((s) => s.seat);
  const left = resignedSeats(game.yatzy);
  return (
    <div className="yatzy-results">
      {byResignation ? (
        <p className="won-by-resignation">
          {top
            ? `${nameAt(game, top.seat)} ${top.seat === game.yourSeat ? 'win' : 'wins'} by resignation: the last player left at the table. Points and banked throws were not compared.`
            : 'Everyone resigned, so this table has no winner.'}
        </p>
      ) : (
        <ol className="standings" aria-label="Final standings">
          {standings.map((s) => (
            <li key={s.seat} className={s.place === 1 ? 'standing standing-winner' : 'standing'}>
              <span className="standing-place">{ordinal(s.place)}</span>
              <span className="standing-name">{nameAt(game, s.seat)}</span>
              <span className="standing-score">
                {plural(s.total, 'point', 'points')} · {bankedThrows(s.tokens)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {!byResignation && how === 'tokens' && (
        <p className="tiebreak">
          {youFirst(level)} tied on {top.total} points. The most banked throws left decides: {nameAt(game, top.seat)} had{' '}
          {top.tokens}.
        </p>
      )}
      {!byResignation &&
        how === 'shared' &&
        (level.length > winners.length ? (
          // More players were level on points than share the win: banked throws separated them.
          <p className="tiebreak">
            {youFirst(level)} tied on {top.total} points. {youFirst(winners)} had the most banked throws left ({top.tokens}{' '}
            each), so they share the win.
          </p>
        ) : (
          <p className="tiebreak">
            {youFirst(winners)} tied on both points ({top.total}) and banked throws ({top.tokens}), so they share the win.
          </p>
        ))}
      {left.length > 0 && (
        <>
          <p className="resigned-heading" id="resigned-heading">
            Resigned, without a place:
          </p>
          <ul className="standings resigned-list" aria-labelledby="resigned-heading">
            {left.map((seat) => (
              <li key={seat} className="standing standing-resigned">
                <span className="standing-name">{nameAt(game, seat)}</span>
                <span className="standing-score">{plural(cardOf(game.yatzy, seat).total, 'point', 'points')} recorded</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** One die drawn with pips; blank before the first throw of a turn. */
const PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [[28, 28], [72, 72]],
  3: [[28, 28], [50, 50], [72, 72]],
  4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
  6: [[28, 26], [72, 26], [28, 50], [72, 50], [28, 74], [72, 74]],
};

export function DieFace({ value }: { value: number | null }) {
  return (
    <svg className="die-face" viewBox="0 0 100 100" aria-hidden="true">
      <rect x="4" y="4" width="92" height="92" rx="18" />
      {value !== null && PIPS[value]?.map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="9" />)}
    </svg>
  );
}
