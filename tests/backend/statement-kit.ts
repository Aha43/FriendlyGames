// Shared set-up for the statement tests (#188). Disposable players and made-up phrases only: a
// failing assertion prints what it compares, so nothing here may be worth keeping private.
import { call, db, newPlayer, randomUUID, resign, setupFailure, startGame, type ApiResponse, type TestPlayer } from './client';
import { connect, get, post } from './challenge-kit';

export { call, connect, get, newPlayer, post, randomUUID, type ApiResponse, type TestPlayer };
/** Today's site without the statement request: every game type, contract level 3. */
export const D = '?types=chess,chess960,yatzy,wordduel&contract=3';
/** A site that asks for statements beside the game. */
export const S = `${D}&statements=1`;
export const sql = db();

export const publish = (p: TestPlayer | undefined, gameId: string, text: unknown, expectedVersion: unknown, requestId: string = randomUUID(), query = S) =>
  post(p, `/games/${gameId}/statement${query}`, { requestId, expectedVersion, op: 'publish', text });
export const clear = (p: TestPlayer | undefined, gameId: string, expectedVersion: unknown, requestId: string = randomUUID(), query = S) =>
  post(p, `/games/${gameId}/statement${query}`, { requestId, expectedVersion, op: 'clear' });

/** The statements as this player is shown them. */
export async function shown(p: TestPlayer, gameId: string) {
  const read = await get(p, `/games/${gameId}${S}`);
  if (read.status !== 200) throw setupFailure('readStatements', read);
  return read.body.statements as {
    you: { text: string | null; version: number };
    others: { seat: string; text: string }[];
    canPublish: boolean;
    canClear: boolean;
    limits: { characters: number; lineBreaks: number };
  };
}

/** A publish that must succeed: the statements it answers with. */
export async function say(p: TestPlayer, gameId: string, text: string) {
  const answer = await publish(p, gameId, text, (await shown(p, gameId)).you.version);
  if (answer.status !== 200) throw setupFailure('publishStatement', answer);
  return answer.body.statements as Awaited<ReturnType<typeof shown>>;
}

/** Two new players and a chess game between them, White to move. */
export async function chess(names: [string, string] = ['Arne', 'Harald']) {
  const [white, black] = [await newPlayer(names[0]), await newPlayer(names[1])];
  const { game } = await startGame(white, black);
  return { white, black, id: game.id as string, revision: game.revision as number };
}

/** The same game over: White resigned. */
export async function finishedChess(names: [string, string] = ['Arne', 'Harald']) {
  const game = await chess(names);
  const over = await resign(game.white, game.id, game.revision);
  if (over.status !== 200) throw setupFailure('resign', over);
  return game;
}

/** What is stored for a game's statements: for looking at what the server kept. */
export const rows = (gameId: string) =>
  sql<{ player_id: string; text: string | null; version: number; request_id: string }[]>`
    select player_id, text, version, request_id from game_statements where game_id = ${gameId} order by player_id`;

/** The game as stored, statements apart: unchanged means a statement touched nothing of it. */
export async function gameRow(gameId: string) {
  const [row] = await sql`
    select g::text as game,
           (select coalesce(string_agg(a::text, '|' order by a.revision), '') from game_actions a where a.game_id = g.id) as actions,
           (select coalesce(string_agg(p::text, '|' order by p.seat), '') from game_participants p where p.game_id = g.id) as seats
      from games g where g.id = ${gameId}`;
  return row;
}

/** Every table in which this text is found. */
export async function everywhere(needle: string): Promise<string[]> {
  const tables = await sql<{ table_name: string }[]>`
    select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  const found: string[] = [];
  for (const { table_name } of tables) {
    const [{ n }] = await sql`select count(*)::int as n from ${sql(table_name)} t where position(${needle} in t::text) > 0`;
    if (n > 0) found.push(table_name);
  }
  return found;
}

/** A phrase no other test uses, so it can be searched for. */
export const phrase = (words: string) => `${words} ${randomUUID().slice(0, 8)}`;
