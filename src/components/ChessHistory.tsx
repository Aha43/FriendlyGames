// Real finished games, per friend, with the win/draw tally. (The sample panel lives only in local play.)
// In Your games' Finished view (#156) each friend and game type is one row with its tally; opening
// the row shows its games. Replay, rematch and delete stay on the game's own page.
import { typeLabel } from '../games/registry';
import type { HistoryEntry } from '../shared/gameApi';
import { useShown } from '../shared/lobbyParts';
import { ShowMore } from './LobbyTabs';

const ENDINGS: Record<HistoryEntry['games'][number]['termination'], string> = {
  checkmate: 'by checkmate',
  resignation: 'by resignation',
  stalemate: 'by stalemate',
  'insufficient-material': 'by insufficient material',
  'threefold-repetition': 'by threefold repetition',
  'fifty-move-rule': 'by the fifty-move rule',
};

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Friends shown before Show more. */
const FIRST_FRIENDS = 6;

function outcomeText(game: HistoryEntry['games'][number], opponent: string): string {
  if (game.outcome === 'draw') return `Draw ${ENDINGS[game.termination]}`;
  return `${game.outcome === 'win' ? 'You' : opponent} won ${ENDINGS[game.termination]}`;
}

export default function ChessHistory({ history, playerId }: { history: HistoryEntry[]; playerId: string }) {
  const { visible, next, showMore, ref } = useShown(playerId, 'finished-friends', history.length, FIRST_FRIENDS);
  if (history.length === 0) return null;
  return (
    <>
      <h3 className="list-title">Chess, by friend</h3>
      <p className="fine-print-inline">Each friend and game keeps its own tally. Open one to see its games.</p>
      <div className="finished-friends" ref={(el) => void (ref.current = el)}>
        {history.slice(0, visible).map((entry) => {
          const name = entry.opponent.displayName;
          // Tallies are kept per type (#54): standard chess keeps its original headings.
          const type = typeLabel(entry.gameType);
          const standard = entry.gameType === 'chess';
          return (
            <details key={`${entry.gameType}:${entry.opponent.id}`} className="finished-friend">
              <summary>
                <span className="finished-friend-name">{standard ? `With ${name}` : `${type} with ${name}`}</span>
                <span className="finished-friend-tally">
                  You {entry.wins} · Draws {entry.draws} · {name} {entry.losses}
                </span>
              </summary>
              <ol className="games" aria-label={standard ? `Finished games with ${name}` : `Finished ${type} games with ${name}`}>
                {entry.games.map((game) => (
                  <li key={game.id}>
                    <a className="game game-link-plain" href={`#/game/${game.id}`}>
                      <time dateTime={game.finishedAt}>{dateFormat.format(new Date(game.finishedAt))}</time>
                      <span className="game-players">You played {game.yourSeat === 'white' ? 'White' : 'Black'}</span>
                      <span className={`game-result${game.outcome === 'draw' ? ' game-result-draw' : ''}${game.outcome === 'loss' ? ' game-result-loss' : ''}`}>
                        {game.outcome === 'win' ? 'Won' : game.outcome === 'loss' ? 'Lost' : 'Draw'}
                      </span>
                      <span className="game-ending">
                        {outcomeText(game, name)} · {game.moveCount} moves
                      </span>
                    </a>
                  </li>
                ))}
              </ol>
            </details>
          );
        })}
      </div>
      <ShowMore count={next} what="friends" onClick={showMore} />
    </>
  );
}
