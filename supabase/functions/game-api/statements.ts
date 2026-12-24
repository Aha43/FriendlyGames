// One current written statement per seated player at a shared game (#188). Contract:
// docs/decisions/0005-game-statements.md.
//
// Statements live beside the game, never in it: no game column, action, notice or list changes
// when one is written, so a move is never made stale by one and nothing private to a game is
// carried by one. Only the current text is kept. A statement's text is never logged, never put in
// an error and never compared anywhere but against the author's own current row.
import type { Sql, TransactionSql } from 'postgres';
import { ApiError, loadView, UUID, type Db, type Player } from './api.ts';
import { canonicalStatement, MAX_CODE_POINTS, MAX_LINE_BREAKS, REFUSED_MESSAGE, TEXT_MESSAGE } from '../_shared/statements/text.ts';

export interface Statements {
  /** The caller's own: version 0 and no text before a first write; the text is null once cleared. */
  you: { text: string | null; version: number };
  /** Every other seat that has a current text. No version, no time: nothing but the text. */
  others: { seat: string; text: string }[];
  /** Publishing and replacing are for unfinished games. */
  canPublish: boolean;
  /** Clearing one's own current text is always allowed, also once the game is over. */
  canClear: boolean;
  limits: { characters: number; lineBreaks: number };
}

const NOT_FOUND = () => new ApiError(404, 'game_not_found', 'Game not found.');

/**
 * The statements at a game as one seated player is shown them. The caller has already been
 * allowed to read the game (or, in a write, holds its lock); a caller with no seat gets not found.
 */
export async function statementsFor(sql: Db, playerId: string, gameId: string): Promise<Statements> {
  const rows = await sql<{ seat: string; player_id: string; status: string; text: string | null; version: number | null }[]>`
    select p.seat, p.player_id, g.status, s.text, s.version
      from game_participants p
      join games g on g.id = p.game_id
      left join game_statements s on s.game_id = p.game_id and s.player_id = p.player_id
     where p.game_id = ${gameId}
     order by p.seat`;
  const mine = rows.find((row) => row.player_id === playerId);
  if (!mine) throw NOT_FOUND();
  return {
    you: { text: mine.text ?? null, version: mine.version ?? 0 },
    others: rows.filter((row) => row !== mine && row.text !== null).map((row) => ({ seat: row.seat, text: row.text! })),
    canPublish: mine.status !== 'finished',
    canClear: mine.text !== null,
    limits: { characters: MAX_CODE_POINTS, lineBreaks: MAX_LINE_BREAKS },
  };
}

type Write = { requestId: string; expectedVersion: number } & ({ op: 'publish'; text: string } | { op: 'clear' });

const BAD = (message: string) => new ApiError(400, 'bad_request', message);

/** The request as asked, and the text as it would be stored. Decided before any database work. */
function parse(body: Record<string, unknown>): Write {
  const { requestId, expectedVersion, op, text } = body;
  if (typeof requestId !== 'string' || !UUID.test(requestId)) throw BAD('"requestId" must be a UUID.');
  if (!Number.isInteger(expectedVersion) || (expectedVersion as number) < 0) {
    throw BAD('"expectedVersion" must be the version of your statement that you were editing: a whole number, 0 if you had none.');
  }
  const asked = { requestId: requestId.toLowerCase(), expectedVersion: expectedVersion as number };
  if (op === 'clear') {
    if (text !== undefined) throw BAD('A "clear" carries no "text".');
    return { ...asked, op };
  }
  if (op !== 'publish') throw BAD('"op" must be "publish" or "clear".');
  if (typeof text !== 'string') throw BAD('"text" must be a string.');
  const judged = canonicalStatement(text);
  if (judged.ok) return { ...asked, op, text: judged.text };
  // The reason and, for a character, its kind and place: never the text.
  if (judged.code === 'statement_characters') {
    throw new ApiError(422, judged.code, REFUSED_MESSAGE[judged.kind], { kind: judged.kind, at: judged.at });
  }
  throw new ApiError(422, judged.code, TEXT_MESSAGE[judged.code]);
}

/**
 * Publish, replace or clear the caller's own statement.
 *
 * Locks, in the one order every transaction uses: the caller's player row (the caller guard that
 * begins `sql.begin`: FOR KEY SHARE), the game row FOR SHARE, the caller's own seat row. The game
 * lock orders this against a move, an ending, a resignation and the game's deletion, which take
 * it FOR UPDATE; the player lock orders it against the author's profile deletion; the seat lock
 * orders one author's two devices. Nothing here is ever upgraded, so it waits and is never part
 * of a cycle.
 *
 * What is remembered of earlier writes is the row itself: its version and the ID of the last
 * accepted request. An exact repeat of that request is told from what the row holds now: the
 * same ID, the version it was written against (one below the row's), and the same result (the
 * same canonical text, or no text for a clear, which leaves the row with none). Any other use of
 * that ID is a reused ID. A request under any other ID is judged by its version alone: an older
 * request repeated with its original version is stale, whatever it once did.
 */
export async function writeStatement(sql: Sql, player: Player, gameId: string, body: Record<string, unknown>, types: string[]) {
  if (!UUID.test(gameId)) throw NOT_FOUND();
  const asked = parse(body);

  return await sql.begin(async (tx: TransactionSql) => {
    const [held] = await tx`
      select 1 from games g
        join game_participants me on me.game_id = g.id and me.player_id = ${player.id}
       where g.id = ${gameId}
         for share of g`;
    if (!held) throw NOT_FOUND();
    await tx`select 1 from game_participants where game_id = ${gameId} and player_id = ${player.id} for no key update`;
    // Read after the locks, in statements of their own: each sees what the last holder committed (#100).
    // The game is read exactly as a direct read reads it, before anything else is decided: its
    // type and format for this client, its roster, its saved record. A game that a read refuses
    // is refused here in the same words, whatever the request is (a repeat included), and
    // nothing of its statements is told or changed.
    const game = await loadView(tx, player.id, gameId, types);
    const [row] = await tx<{ text: string | null; version: number; request_id: string }[]>`
      select text, version, request_id from game_statements where game_id = ${gameId} and player_id = ${player.id}`;
    const version = row?.version ?? 0;
    const now = () => statementsFor(tx, player.id, gameId);

    if (row && row.request_id === asked.requestId) {
      const same = asked.expectedVersion === version - 1 && (asked.op === 'clear' ? row.text === null : row.text === asked.text);
      if (same) return { statements: await now(), duplicate: true };
      throw new ApiError(409, 'request_id_reused', 'This request ID was already used for a different statement request.');
    }
    if (asked.expectedVersion !== version) {
      throw new ApiError(409, 'stale_statement', 'Your statement has changed since you started writing. Here is how it stands now.', {
        statements: await now(),
      });
    }
    if (asked.op === 'publish' && game.status === 'finished') {
      throw new ApiError(409, 'game_finished', 'This game is over: a statement can be cleared, not written.', { statements: await now() });
    }
    if (asked.op === 'clear' && (!row || row.text === null)) {
      throw new ApiError(409, 'nothing_to_clear', 'You have no statement at this game to clear.', { statements: await now() });
    }
    const text = asked.op === 'publish' ? asked.text : null;
    await tx`
      insert into game_statements (game_id, player_id, text, version, request_id)
      values (${gameId}, ${player.id}, ${text}, 1, ${asked.requestId})
      on conflict (game_id, player_id) do update set text = excluded.text, version = game_statements.version + 1, request_id = excluded.request_id`;
    return { statements: await now(), duplicate: false };
  });
}
