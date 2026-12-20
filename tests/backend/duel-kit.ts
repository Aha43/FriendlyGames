// Shared set-up for the Word duel tests (#176). Disposable players only.
import { call, db, newPlayer, randomUUID, setupFailure, type ApiResponse, type TestPlayer } from './client';
import { connect, get, post } from './challenge-kit';

export { call, connect, get, newPlayer, post, randomUUID, type ApiResponse, type TestPlayer };
/** A site that knows Word duel: every game type, contract level 3. */
export const D = '?types=chess,chess960,yatzy,wordduel&contract=3';
/** The v0.8.0 site: every type it knows, contract level 3, no Word duel. */
export const V08 = '?types=chess,chess960,yatzy&contract=3';
/** The v0.6.0 site: its types and no contract declaration. */
export const V06 = '?types=chess,chess960,yatzy';
export const sql = db();

export type Language = 'en' | 'no';
export interface Duel {
  /** The challenger: seat p1. */
  host: TestPlayer;
  /** The accepter: seat p2. */
  guest: TestPlayer;
  id: string;
  challengeId: string;
}

/** A duel challenge by player ID between two friends, accepted: the game, in setup. */
export async function startDuel(host: TestPlayer, guest: TestPlayer, language: Language = 'en'): Promise<Duel> {
  const made = await post(host, `/challenges${D}`, { requestId: randomUUID(), type: 'wordduel', language, friendPlayerId: guest.id });
  if (made.status !== 201) throw setupFailure('createDuelChallenge', made);
  const accepted = await post(guest, `/challenges/${made.body.challenge.id}/accept${D}`);
  if (accepted.status !== 200 || !accepted.body.game) throw setupFailure('acceptDuelChallenge', accepted);
  return { host, guest, id: accepted.body.game.id as string, challengeId: made.body.challenge.id as string };
}

/** Two new players who are friends, and a duel between them. */
export async function newDuel(language: Language = 'en', names: [string, string] = ['Arne', 'Harald']): Promise<Duel> {
  const [host, guest] = [await newPlayer(names[0]), await newPlayer(names[1])];
  await connect(host, guest);
  return startDuel(host, guest, language);
}

/** An action as a duel-aware site sends it: a request ID and the action, no revision. */
export const act = (p: TestPlayer, gameId: string, action: Record<string, unknown>, requestId: string = randomUUID(), query = D) =>
  post(p, `/games/${gameId}/actions${query}`, { requestId, action });

export const viewOf = async (p: TestPlayer, gameId: string) => {
  const read = await get(p, `/games/${gameId}${D}`);
  if (read.status !== 200) throw setupFailure('readDuel', read);
  return read.body.game;
};

const done = (what: string, answer: ApiResponse) => {
  if (answer.status !== 200) throw setupFailure(what, answer);
  return answer.body.game;
};
export const lock = async (p: TestPlayer, gameId: string, word: string) => done('lockWord', await act(p, gameId, { type: 'word', word }));
/** The player's next guess: the attempt number is read from their own view, as a site would. */
export async function guess(p: TestPlayer, gameId: string, word: string) {
  const attempt = (await viewOf(p, gameId)).wordduel.nextGuess;
  return done('guess', await act(p, gameId, { type: 'guess', word, attempt }));
}
/** Both words locked: the host's word is for the guest to find, and the other way round. */
export async function locked(duel: Duel, hostWord = 'PLANT', guestWord = 'CRANE') {
  await lock(duel.host, duel.id, hostWord);
  await lock(duel.guest, duel.id, guestWord);
  return duel;
}

/** The saved game, as stored: for looking at what the server kept, never at what it sent. */
export async function stored(gameId: string) {
  const [row] = await sql`
    select status, result, termination, revision, updated_at, payload, payload::text as text,
           (select coalesce(json_agg(json_build_object('kind', a.kind, 'move', a.move, 'revision', a.revision, 'player', a.player_id) order by a.revision), '[]'::json)
              from game_actions a where a.game_id = g.id) as actions
      from games g where g.id = ${gameId}`;
  return row as {
    status: string; result: string | null; termination: string | null; revision: number; updated_at: Date; payload: { log: Record<string, unknown>[] }; text: string;
    actions: { kind: string; move: string | null; revision: number; player: string }[];
  }; // prettier-ignore
}

/** Words that are in neither secret used by the tests, for guesses that find nothing. */
export const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];

/** Every row of every table as text, to look for something that must not be there. */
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
