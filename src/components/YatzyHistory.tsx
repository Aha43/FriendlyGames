// Finished Yatzy tables (#86): each with its own ranking. Kept apart from the per-opponent chess
// tallies: a table has one result for everyone at it.
import { decidedBy, hasResigned, wonByResignation, listNames, ordinal, resultLine, seated } from '../games/yatzy';
import type { TableResult } from '../shared/gameApi';
import { useShown } from '../shared/lobbyParts';
import { ShowMore } from './LobbyTabs';

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Tables shown before Show more. */
const FIRST_TABLES = 5;

export default function YatzyHistory({ tables, playerId }: { tables: TableResult[]; playerId: string }) {
  const { visible, next, showMore, ref } = useShown(playerId, 'finished-tables', tables.length, FIRST_TABLES);
  if (tables.length === 0) return null;
  return (
    <>
      <h3 className="list-title">Yatzy tables ({tables.length})</h3>
      <ol className="games" aria-label="Finished Yatzy tables" ref={(el) => void (ref.current = el)}>
        {tables.slice(0, visible).map((table) => {
          const game = { players: table.players, yourSeat: table.yourSeat, yatzy: table.result.yatzy };
          const standings = table.result.yatzy.standings ?? [];
          const mine = standings.find((s) => s.seat === table.yourSeat);
          const won = mine?.place === 1;
          const others = listNames(seated(table.players).filter(({ seat }) => seat !== table.yourSeat).map(({ player }) => player.displayName));
          return (
            <li key={table.id}>
              <a className="game game-link-plain" href={`#/game/${table.id}`}>
                <time dateTime={table.finishedAt}>{dateFormat.format(new Date(table.finishedAt))}</time>
                <span className="game-players">With {others}</span>
                <span className={`game-result${won ? '' : ' game-result-loss'}`}>
                  {/* A player who resigned has no place: never one made up from their partial score. */}
                  {won ? (decidedBy(standings) === 'shared' ? 'Shared win' : 'Won') : mine ? ordinal(mine.place) : hasResigned(table.result.yatzy, table.yourSeat) ? 'Resigned' : ''}
                </span>
                <span className="game-ending">
                  {resultLine(game)}
                  {/* A win by resignation compared no points, so none are quoted for it. */}
                  {mine && !wonByResignation(table.result.yatzy) ? ` · You scored ${mine.total}` : ''} · {table.result.yatzy.mode === 'forced' ? 'Forced' : 'Free'}
                </span>
              </a>
            </li>
          );
        })}
      </ol>
      <ShowMore count={next} what="tables" onClick={showMore} />
    </>
  );
}
