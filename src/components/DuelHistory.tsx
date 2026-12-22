// Finished Word duels (#177): one line per duel, kept apart from the chess tallies and the Yatzy
// tables. A duel that ended before both words were locked is listed as "No result" and is in no
// tally: not a draw. Nothing here shows a word; the duel's own page does, when it may.
import { HISTORY_RESULT, historyEnding, tallyText } from '../games/wordduel';
import type { DuelHistoryEntry } from '../shared/gameApi';
import { useShown } from '../shared/lobbyParts';
import { ShowMore } from './LobbyTabs';

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Duels shown before Show more. */
const FIRST_DUELS = 5;

export default function DuelHistory({ duels, playerId }: { duels: DuelHistoryEntry[]; playerId: string }) {
  // Newest first across every opponent, as the other finished lists are.
  const games = duels
    .flatMap((entry) => entry.games.map((game) => ({ ...game, opponent: entry.opponent.displayName })))
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id));
  const { visible, next, showMore, ref } = useShown(playerId, 'finished-duels', games.length, FIRST_DUELS);
  if (games.length === 0) return null;
  return (
    <>
      <h3 className="list-title">Word duels ({games.length})</h3>
      <ul className="duel-tallies" aria-label="Word duel results by opponent">
        {duels.map((entry) => (
          <li key={entry.opponent.id}>
            <span className="duel-tally-name">{entry.opponent.displayName}</span>: {tallyText(entry)}
          </li>
        ))}
      </ul>
      <ol className="games" aria-label="Finished Word duels" ref={(el) => void (ref.current = el)}>
        {games.slice(0, visible).map((game) => (
          <li key={game.id}>
            <a className="game game-link-plain" href={`#/game/${game.id}`}>
              <time dateTime={game.finishedAt}>{dateFormat.format(new Date(game.finishedAt))}</time>
              <span className="game-players">vs {game.opponent}</span>
              <span className={`game-result${game.outcome === 'loss' ? ' game-result-loss' : ''}${game.outcome === 'draw' || game.outcome === 'none' ? ' game-result-draw' : ''}`}>{HISTORY_RESULT[game.outcome]}</span>
              <span className="game-ending">{historyEnding(game, game.opponent)}</span>
            </a>
          </li>
        ))}
      </ol>
      <ShowMore count={next} what="duels" onClick={showMore} />
    </>
  );
}
