// Challenges (#133): every invited player accepts before a new game starts.
//
// A challenge is its own record, never a game. The game row is made only when the last guest
// accepts, already active. Nothing here changes an existing game, and nothing here is visible
// through /games, /history or /opponents. docs/backend.md has the contract.
import type { Sql, TransactionSql } from 'postgres';
import {
  ApiError,
  eligibleOpponents,
  GAME_DELETED,
  hashHex,
  loadView,
  newSecret,
  NOT_AN_OPPONENT,
  RECIPIENT_REMOVED,
  REQUEST_ID_REUSED,
  requireEmail,
  SECRET,
  UNSUPPORTED,
  UUID,
  type GameView,
  type Player,
} from './api.ts';
import { adapterFor, clientReads, creatableAdapter, DUEL_SEATS, duelOptions, TABLE_SEATS, yatzyOptions, type GameTypeAdapter } from './gameTypes.ts';

/** Pending challenges one player may host at a time, like waiting friend links. */
export const PENDING_CHALLENGE_LIMIT = 20;
export const REASON_PRESETS = ['unknown_game', 'no_time'] as const;
export const REASON_MAX = 200;

type State = 'pending' | 'started' | 'declined' | 'cancelled';
type Via = 'player' | 'email' | 'table' | 'rematch';

interface SeatRow {
  position: number;
  seat: string;
  playerId: string | null;
  displayName: string | null;
  /** This seat's player has deleted their profile (#137): shown as "Deleted player". */
  deleted?: boolean;
  accepted: boolean;
}

interface ChallengeRow {
  id: string;
  created_by: string;
  create_request_id: string;
  game_type: string | null;
  /** `grace: false` is a chess-family challenge without Undo before sending (#190); no key means with. */
  options: { via: Via; mode?: string; language?: string; grace?: false } | null;
  rematch_of: string | null;
  rematch_source: string | null;
  state: State;
  game_id: string | null;
  game_deleted_at: Date | null;
  closed_by: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
  seats: SeatRow[] | null;
  has_link: boolean;
  invited_email: string | null;
  claimed_by: string | null;
  /** Set when the invited address was removed because its player deleted their profile (#137). */
  recipient_removed_at: Date | null;
}

export interface ChallengeView {
  id: string;
  type: string;
  /** Yatzy: "forced" or "free"; otherwise null. */
  mode: string | null;
  /** Word duel only (#176): the language both words and all guesses are in, "en" or "no". */
  language?: string;
  /**
   * Chess and Fischer Random only (#190): whether moves in the game wait five seconds, with
   * Undo, before they are sent. Fixed when the challenge is made; always present for these types.
   */
  moveGrace?: boolean;
  state: State;
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** The finished game this is a rematch of, while that game exists. */
  rematchOf: string | null;
  host: Player;
  /** In turn order. A link seat nobody has taken has no player. */
  seats: { position: number; seat: string; player: Player | null; response: 'host' | 'accepted' | 'pending' }[];
  yourResponse: 'host' | 'accepted' | 'pending';
  /** How many invited players have not accepted yet. */
  awaiting: number;
  /** The game, once every guest has accepted. */
  gameId: string | null;
  /** Host only, while the link's seat is open: the address typed when inviting. */
  invitedEmail?: string;
  /**
   * Host only (#137): the address typed when inviting is no longer stored, because the player it
   * belonged to deleted their profile. The link itself works as before.
   */
  recipientRemoved?: true;
}

const NOT_FOUND = () => new ApiError(404, 'challenge_not_found', 'Challenge not found.');
const CLOSED = (challenge?: ChallengeView) =>
  new ApiError(409, 'challenge_closed', 'This challenge was declined or cancelled.', challenge ? { challenge } : {});
const STARTED = (challenge: ChallengeView, game: GameView) =>
  new ApiError(409, 'challenge_started', 'Everyone accepted: the game has started.', { challenge, game });

/** One challenge with its seats and link; `lock` holds the row until the transaction ends. */
export async function readChallenge(tx: Sql | TransactionSql, id: string, lock: boolean): Promise<ChallengeRow | null> {
  if (!UUID.test(id)) return null;
  // The lock is taken first, on the row alone, so every transition of one challenge is ordered.
  if (lock) await tx`select 1 from challenges where id = ${id} for update`;
  const [row] = await tx<ChallengeRow[]>`
    select c.*,
           (select json_agg(json_build_object('position', s.position, 'seat', s.seat, 'playerId', s.player_id,
                                              'displayName', case when p.deleted_at is null then p.display_name else 'Deleted player' end,
                                              'deleted', p.deleted_at is not null, 'accepted', s.accepted_at is not null)
                            order by s.position)
              from challenge_seats s left join players p on p.id = s.player_id
             where s.challenge_id = c.id) as seats,
           (l.challenge_id is not null) as has_link, l.invited_email, l.claimed_by, l.recipient_removed_at
      from challenges c left join challenge_links l on l.challenge_id = c.id
     where c.id = ${id}`;
  return row ?? null;
}

/** Whether this is a chess-family type: the only games with the grace setting (#190). */
const hasGrace = (type: string | null) => type === 'chess' || type === 'chess960';
/** The grace setting as shown for a challenge: a boolean for chess-family, nothing for other types. */
const graceShown = (type: string | null, options: { grace?: unknown } | null) => (hasGrace(type) ? { moveGrace: options?.grace !== false } : {});

const seatOf = (row: ChallengeRow, playerId: string) => (row.seats ?? []).find((s) => s.playerId === playerId) ?? null;

const shownPlayer = (s: SeatRow): Player => ({ id: s.playerId!, displayName: s.displayName!, ...(s.deleted ? { deleted: true as const } : {}) });

export function toView(row: ChallengeRow, viewerId: string): ChallengeView {
  const seats = row.seats ?? [];
  const response = (s: SeatRow) => (s.position === 0 ? ('host' as const) : s.accepted ? ('accepted' as const) : ('pending' as const));
  const host = seats.find((s) => s.position === 0)!;
  const mine = seats.find((s) => s.playerId === viewerId)!;
  const openLink = row.has_link && row.claimed_by === null;
  return {
    id: row.id,
    type: row.game_type!,
    mode: row.options?.mode ?? null,
    ...(row.options?.language ? { language: row.options.language } : {}),
    ...graceShown(row.game_type, row.options),
    state: row.state,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    rematchOf: row.rematch_of,
    host: shownPlayer(host),
    seats: seats.map((s) => ({
      position: s.position,
      seat: s.seat,
      player: s.playerId ? shownPlayer(s) : null,
      response: response(s),
    })),
    yourResponse: response(mine),
    awaiting: seats.filter((s) => s.position !== 0 && !s.accepted).length,
    gameId: row.game_id,
    ...(viewerId === row.created_by && openLink && row.invited_email ? { invitedEmail: row.invited_email } : {}),
    ...(viewerId === row.created_by && row.has_link && row.recipient_removed_at ? { recipientRemoved: true as const } : {}),
  };
}

/**
 * The row as this caller may use it. A tombstone answers "deleted" to any signed-in caller who
 * presents its ID (the roster is gone, so nobody can be told apart; the answer carries nothing).
 * Anything else is only for a player with a seat, and only for a client that reads its type.
 */
function forParticipant(row: ChallengeRow | null, player: Player, types: string[]): ChallengeRow {
  if (!row) throw NOT_FOUND();
  if (row.game_deleted_at) throw GAME_DELETED();
  if (!seatOf(row, player.id)) throw NOT_FOUND();
  if (!types.includes(row.game_type!)) throw UNSUPPORTED();
  return row;
}

// ---------- creating ----------

interface Target {
  via: Via;
  adapter: GameTypeAdapter;
  mode: string | null;
  /** Word duel: the language chosen; otherwise null. Fixed when the challenge is made. */
  language: string | null;
  /** Chess family: whether moves wait, with Undo, before they are sent (#190). True for every other type. */
  grace: boolean;
  /** Guests in turn order (player targets and tables). */
  guests: string[];
  email: string | null;
  rematchOf: string | null;
}

function requestIdOf(body: Record<string, unknown>): string {
  const id = body.requestId;
  if (typeof id !== 'string' || !UUID.test(id)) throw new ApiError(400, 'bad_request', '"requestId" must be a UUID.');
  return id.toLowerCase();
}

function playerId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new ApiError(400, 'bad_request', `"${field}" must be a player ID.`);
  return value.toLowerCase();
}

/** What is being asked for, from the request alone (a rematch's type and roster come from its game). */
type RematchAsked = { via: 'rematch'; rematchOf: string; /** Only if the request named it: a rematch inherits. */ grace?: boolean };
function targetOf(body: Record<string, unknown>, types: string[]): Target | RematchAsked {
  if (body.moveGrace !== undefined && typeof body.moveGrace !== 'boolean') throw new ApiError(400, 'bad_request', '"moveGrace" must be true or false.');
  if (body.rematchOf !== undefined) {
    if (body.friendEmail !== undefined || body.friendPlayerId !== undefined || body.friendPlayerIds !== undefined || body.mode !== undefined || body.language !== undefined) {
      throw new ApiError(400, 'bad_request', 'A rematch takes "rematchOf" alone.');
    }
    if (typeof body.rematchOf !== 'string' || !UUID.test(body.rematchOf)) throw new ApiError(404, 'game_not_found', 'Game not found.');
    return { via: 'rematch', rematchOf: body.rematchOf.toLowerCase(), ...(typeof body.moveGrace === 'boolean' ? { grace: body.moveGrace } : {}) };
  }
  const type = body.type ?? 'chess';
  const adapter = typeof type === 'string' && types.includes(type) ? creatableAdapter(type) : null;
  if (!adapter) throw new ApiError(400, 'unsupported_game_type', 'This game type is not available.');
  // The language is a duel's own option: named for one, and for nothing else.
  const duel = adapter.family === 'duel' ? duelOptions(body.language) : null;
  if (adapter.family === 'duel' && !duel) throw new ApiError(400, 'bad_request', '"language" must be "en" or "no".');
  if (adapter.family !== 'duel' && body.language !== undefined) throw new ApiError(400, 'bad_request', '"language" is for Word duel, not this game type.');
  const language = duel?.language ?? null;
  // The grace setting is chess's own: named for another type it is refused, whatever it says.
  if (adapter.family !== 'chess' && body.moveGrace !== undefined) throw new ApiError(400, 'bad_request', '"moveGrace" is for Chess and Fischer Random, not this game type.');
  // Left out, it is on.
  const grace = body.moveGrace !== false;
  if (adapter.family === 'table') {
    if (body.friendEmail !== undefined || body.friendPlayerId !== undefined) {
      throw new ApiError(400, 'bad_request', 'A table takes "friendPlayerIds", not "friendEmail" or "friendPlayerId".');
    }
    const ids = body.friendPlayerIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > TABLE_SEATS.length - 1) {
      throw new ApiError(400, 'bad_request', `"friendPlayerIds" must be 1–${TABLE_SEATS.length - 1} player IDs.`);
    }
    const guests = ids.map((id) => playerId(id, 'friendPlayerIds'));
    if (new Set(guests).size !== guests.length) throw new ApiError(400, 'bad_request', '"friendPlayerIds" must name each player once.');
    const options = yatzyOptions(body.mode, guests.length + 1);
    if (!options) throw new ApiError(400, 'bad_request', '"mode" must be "forced" or "free".');
    return { via: 'table', adapter, mode: options.mode, language, grace, guests, email: null, rematchOf: null };
  }
  if (body.friendPlayerIds !== undefined || body.mode !== undefined) {
    throw new ApiError(400, 'bad_request', '"friendPlayerIds" and "mode" are for tables, not this game type.');
  }
  if (body.friendPlayerId !== undefined && body.friendEmail !== undefined) {
    throw new ApiError(400, 'bad_request', 'Give either "friendEmail" or "friendPlayerId", not both.');
  }
  if (body.friendPlayerId !== undefined) {
    return { via: 'player', adapter, mode: null, language, grace, guests: [playerId(body.friendPlayerId, 'friendPlayerId')], email: null, rematchOf: null };
  }
  return { via: 'email', adapter, mode: null, language, grace, guests: [], email: requireEmail(body, 'friendEmail'), rematchOf: null };
}

/**
 * Whether an earlier challenge under the same request ID asked for the same thing. A rematch is
 * the game it was asked of, as recorded when asked: that stays when the game is deleted, so
 * another game under the same request ID is still a different request. For any other challenge
 * the request is the creator's own, with its type, mode or language, and people.
 *
 * The grace setting (#190) is part of what was asked. For a new start, left out and `true` are
 * the same request and `false` is another. A rematch inherits, so one that names no setting
 * matches whatever the challenge holds; one that names a setting must name the challenge's own.
 * The challenge's stored choice decides, which is still there when the finished game is not.
 */
function sameRequest(earlier: ChallengeRow, asked: Target | RematchAsked, playerId: string): boolean {
  if (earlier.options?.via !== asked.via) return false;
  const stored = earlier.options?.grace !== false;
  if (asked.via === 'rematch') {
    const rematch = asked as RematchAsked;
    return earlier.rematch_source === rematch.rematchOf && (rematch.grace === undefined || rematch.grace === stored);
  }
  if (earlier.created_by !== playerId) return false;
  const target = asked as Target;
  if (earlier.game_type !== target.adapter.type || (earlier.options?.mode ?? null) !== target.mode) return false;
  if ((earlier.options?.language ?? null) !== target.language) return false;
  if (stored !== target.grace) return false;
  // An address that was removed (#137) cannot be compared: `recover` answers that case itself.
  if (target.via === 'email') return earlier.has_link && (earlier.recipient_removed_at !== null || earlier.invited_email?.toLowerCase() === target.email);
  const roster = (earlier.seats ?? []).map((s) => s.playerId).join();
  return roster === [playerId, ...target.guests].join();
}

export async function createChallenge(sql: Sql, player: Player, body: Record<string, unknown>, types: string[]) {
  const requestId = requestIdOf(body);
  const asked = targetOf(body, types);

  const made = await sql.begin(async (tx) => {
    // The host's row first, for the whole request: identical requests sent at once are answered
    // one after the other (the second finds what the first made, before any limit is counted),
    // and the limit cannot be passed by requests counting together.
    await tx`select 1 from players where id = ${player.id} for no key update`;

    /**
     * The challenge this player's request ID already led to, if any: one they created, or the
     * other player's rematch challenge their own request joined.
     */
    const byRequest = async () => {
      const [own] = await tx`select id from challenges where created_by = ${player.id} and create_request_id = ${requestId}`;
      if (own) return own.id as string;
      const [joined] = await tx`select challenge_id from challenge_request_aliases where player_id = ${player.id} and request_id = ${requestId}`;
      return (joined?.challenge_id as string | undefined) ?? null;
    };
    /** Join another player's pending rematch challenge, remembering this request ID for its retries. */
    const join = async (id: string) => {
      await tx`
        insert into challenge_request_aliases (player_id, request_id, challenge_id)
        values (${player.id}, ${requestId}, ${id})
        on conflict do nothing`;
      return { id, token: null, duplicate: true };
    };

    /** The answer for a challenge that already exists under this player and request ID. */
    const recover = async (id: string) => {
      const earlier = (await readChallenge(tx, id, true))!;
      // A used request ID never creates anything again: not after the game it led to was
      // deleted, and not after the challenge was declined or cancelled.
      if (earlier.game_deleted_at) throw GAME_DELETED();
      // A rematch request that names the grace setting is judged by the type of the challenge it
      // already led to, as a new request is judged by its finished game's: for anything but
      // chess the field is refused. The stored type is still there when that game is not.
      if (
        asked.via === 'rematch' &&
        (asked as RematchAsked).grace !== undefined &&
        earlier.options?.via === 'rematch' &&
        earlier.rematch_source === asked.rematchOf &&
        !hasGrace(earlier.game_type)
      ) {
        throw new ApiError(400, 'bad_request', '"moveGrace" is for Chess and Fischer Random, not this game type.');
      }
      if (!sameRequest(earlier, asked, player.id)) throw REQUEST_ID_REUSED();
      if (!types.includes(earlier.game_type!)) throw UNSUPPORTED();
      if (earlier.state === 'declined' || earlier.state === 'cancelled') {
        throw new ApiError(410, 'challenge_closed', 'This challenge was declined or cancelled. Start a new one if you still want to play.', {
          challenge: toView(earlier, player.id),
        });
      }
      // The address this challenge was made for is no longer stored (#137), so this request
      // cannot be told from one for another address. It is answered as neither: the host is
      // shown the challenge they have, nothing is created, and its link is left as it is.
      if (earlier.recipient_removed_at !== null && earlier.options?.via === 'email') {
        throw RECIPIENT_REMOVED('challenge', { challenge: toView(earlier, player.id) });
      }
      // The first answer (and its link) may have been lost: a fresh link while nobody has taken it.
      let token: string | null = null;
      if (earlier.state === 'pending' && earlier.created_by === player.id && earlier.has_link && earlier.claimed_by === null) {
        token = newSecret();
        await tx`update challenge_links set token_hash = decode(${await hashHex(token)}, 'hex') where challenge_id = ${earlier.id}`;
      }
      return { id: earlier.id, token, duplicate: true };
    };

    const known = await byRequest();
    if (known) return await recover(known);

    let target: Target;
    let seats: { seat: string; playerId: string | null }[];
    if (asked.via === 'rematch') {
      // The source is held against deletion until the challenge exists, as for a legacy rematch.
      const [source] = await tx`
        select g.status, g.game_type, g.schema_version, g.payload, g.created_by, g.move_grace,
               (select json_agg(json_build_object('seat', p.seat, 'playerId', p.player_id)) from game_participants p where p.game_id = g.id) as roster
          from games g join game_participants me on me.game_id = g.id and me.player_id = ${player.id}
         where g.id = ${asked.rematchOf}
           for share of g`;
      if (!source) throw new ApiError(404, 'game_not_found', 'Game not found.');
      // The finished game is validated as it is for a direct read (found in review of #183): by
      // its stored type AND schema version, for a client that reads that version, then its saved
      // record and its whole roster. A game this API would refuse to show is never played again,
      // and nothing is created from or joined to it. (A request ID already recorded was answered
      // above, before this.) The rematch itself is made with the type's current rules.
      const stored = adapterFor(source.game_type, source.schema_version);
      if (!stored || !clientReads(stored, types)) throw UNSUPPORTED();
      const adapter = creatableAdapter(source.game_type);
      if (!adapter) throw UNSUPPORTED();
      if (stored.family === 'table') throw new ApiError(422, 'unsupported_action', 'Play again is not available for this game.');
      if (source.status !== 'finished') throw new ApiError(409, 'not_finished', 'This game is still going.');
      const roster = (source.roster ?? []) as { seat: string; playerId: string }[];
      if (!stored.seatsValid(source.payload, roster, source.created_by, 'finished') || roster.length !== 2) {
        throw new ApiError(409, 'invalid_seats', 'This game’s players are not set up correctly.');
      }
      // The rematch is played as the finished game was (#190): with or without Undo before
      // sending. A request need not say so; one that asks for the other is refused before
      // anything is made, joined or answered with an existing rematch.
      const inherited = adapter.family === 'chess' ? (source.move_grace as boolean) : true;
      const named = (asked as RematchAsked).grace;
      if (named !== undefined && adapter.family !== 'chess') {
        throw new ApiError(400, 'bad_request', '"moveGrace" is for Chess and Fischer Random, not this game type.');
      }
      if (named !== undefined && named !== inherited) {
        throw new ApiError(409, 'rematch_setting_fixed', 'A rematch is played with the same Undo setting as the game it follows.', { moveGrace: inherited });
      }
      const [existing] = await tx`select id from games where rematch_of = ${asked.rematchOf}`;
      if (existing) return { rematchGame: existing.id as string };
      // Both players asking is one challenge: the second request finds the first one's. Asking
      // is not accepting: whoever is its guest still has to answer it.
      const [pending] = await tx`select id from challenges where rematch_of = ${asked.rematchOf} and state = 'pending'`;
      if (pending) return await join(pending.id as string);
      const other = roster.find((r) => r.playerId !== player.id)!;
      // A duel again in the same language: only that is taken from the finished game, read from
      // its record's own field and never its words. The asker hosts, so sits in p1.
      const again = adapter.family === 'duel' ? duelOptions((source.payload as { language?: unknown }).language) : null;
      if (adapter.family === 'duel' && !again) throw new ApiError(409, 'invalid_seats', 'This game’s players are not set up correctly.');
      // Colours swap, as in every chess rematch; the asker hosts.
      const swapped = (seat: string) => (seat === 'white' ? 'black' : 'white');
      seats =
        adapter.family === 'duel'
          ? [
              { seat: DUEL_SEATS[0], playerId: player.id },
              { seat: DUEL_SEATS[1], playerId: other.playerId },
            ]
          : [
              { seat: swapped(roster.find((r) => r.playerId === player.id)!.seat), playerId: player.id },
              { seat: swapped(other.seat), playerId: other.playerId },
            ];
      target = { via: 'rematch', adapter, mode: null, language: again?.language ?? null, grace: inherited, guests: [other.playerId], email: null, rematchOf: asked.rematchOf };
    } else {
      target = asked as Target;
      if (target.via !== 'email') {
        // Only people the caller may already play with: one answer for yourself, an unknown ID and a stranger.
        if (target.guests.includes(player.id)) throw NOT_AN_OPPONENT();
        const known = await eligibleOpponents(tx, player.id, target.guests);
        if (known.size !== target.guests.length) throw NOT_AN_OPPONENT();
      }
      seats =
        target.adapter.family === 'table'
          ? [player.id, ...target.guests].map((id, index) => ({ seat: TABLE_SEATS[index] as string, playerId: id }))
          : [
              // The challenger first: White in chess, p1 in a duel.
              { seat: target.adapter.family === 'duel' ? DUEL_SEATS[0] : 'white', playerId: player.id },
              { seat: target.adapter.family === 'duel' ? DUEL_SEATS[1] : 'black', playerId: target.via === 'email' ? null : target.guests[0] },
            ];
    }

    const [{ pending }] = await tx<{ pending: number }[]>`
      select count(*)::int as pending from challenges where created_by = ${player.id} and state = 'pending'`;
    if (pending >= PENDING_CHALLENGE_LIMIT) {
      // Not a new challenge after all, if the other player's request for the same rematch got in meanwhile.
      const [theirs] = target.rematchOf ? await tx`select id from challenges where rematch_of = ${target.rematchOf} and state = 'pending'` : [];
      if (theirs) return await join(theirs.id as string);
      throw new ApiError(409, 'challenge_limit', `You have ${PENDING_CHALLENGE_LIMIT} challenges waiting. Cancel one, or wait for an answer.`);
    }

    // Only "off" is written; no key means on. For a rematch the database sets it from the
    // finished game whatever is written here (see `inherit_challenge_grace`).
    const options = {
      via: target.via,
      ...(target.mode ? { mode: target.mode } : {}),
      ...(target.language ? { language: target.language } : {}),
      ...(target.grace ? {} : { grace: false }),
    };
    const [challenge] = await tx`
      insert into challenges (created_by, create_request_id, game_type, options, rematch_of, rematch_source)
      values (${player.id}, ${requestId}, ${target.adapter.type}, ${tx.json(options as never)}, ${target.rematchOf}, ${target.rematchOf})
      on conflict do nothing
      returning id`;
    if (!challenge) {
      // Lost a race: against the same request, or against the other player's rematch request.
      const mine = await byRequest();
      if (mine) return await recover(mine);
      const [theirs] = await tx`select id from challenges where rematch_of = ${target.rematchOf} and state = 'pending'`;
      if (theirs) return await join(theirs.id as string);
      throw new ApiError(409, 'conflict', 'Please try again.');
    }
    for (const [position, seat] of seats.entries()) {
      await tx`
        insert into challenge_seats (challenge_id, position, seat, player_id, accepted_at)
        values (${challenge.id}, ${position}, ${seat.seat}, ${seat.playerId}, ${position === 0 ? tx`now()` : null})`;
    }
    let token: string | null = null;
    if (target.via === 'email') {
      token = newSecret();
      await tx`
        insert into challenge_links (challenge_id, token_hash, invited_email)
        values (${challenge.id}, decode(${await hashHex(token)}, 'hex'), ${target.email})`;
    }
    return { id: challenge.id as string, token, duplicate: false };
  });

  if ('rematchGame' in made) {
    throw new ApiError(409, 'rematch_exists', 'A rematch of this game has already started.', {
      game: await loadView(sql, player.id, made.rematchGame as string, types),
    });
  }
  const row = forParticipant(await readChallenge(sql, made.id as string, false), player, types);
  return {
    status: made.duplicate ? 200 : 201,
    // The link is only ever returned to the host, for sharing by hand.
    body: { challenge: toView(row, player.id), link: made.token ? { token: made.token } : null, duplicate: made.duplicate },
  };
}

// ---------- reading ----------

export async function listChallenges(sql: Sql, player: Player, types: string[]) {
  const ids = await sql<{ id: string }[]>`
    select c.id from challenges c join challenge_seats s on s.challenge_id = c.id and s.player_id = ${player.id}
     where c.state = 'pending'
     order by c.created_at, c.id`;
  const incoming: ChallengeView[] = [];
  const outgoing: ChallengeView[] = [];
  for (const { id } of ids) {
    const row = await readChallenge(sql, id, false);
    // Gone or answered since the list was read, or a type this client does not show.
    if (!row || row.state !== 'pending' || !seatOf(row, player.id) || !types.includes(row.game_type!)) continue;
    const view = toView(row, player.id);
    (view.yourResponse === 'pending' ? incoming : outgoing).push(view);
  }
  return { incoming, outgoing, limit: PENDING_CHALLENGE_LIMIT };
}

export async function getChallenge(sql: Sql, player: Player, id: string, types: string[]) {
  return { challenge: toView(forParticipant(await readChallenge(sql, id, false), player, types), player.id) };
}

// ---------- answering ----------

/** Who is told when a challenge ends without a game: the host and guests who had accepted. */
async function notify(
  tx: TransactionSql,
  row: ChallengeRow,
  kind: 'challenge_declined' | 'challenge_cancelled',
  actorId: string | null,
  reason: { preset: string | null; text: string | null },
) {
  for (const seat of row.seats ?? []) {
    if (!seat.playerId || seat.playerId === actorId || !(seat.position === 0 || seat.accepted)) continue;
    await tx`
      insert into player_notices (player_id, kind, challenge_id, actor_id, reason_preset, reason_text)
      values (${seat.playerId}, ${kind}, ${row.id}, ${actorId}, ${reason.preset}, ${reason.text})
      on conflict do nothing`;
  }
}

/**
 * Everyone has accepted: make the game, exactly as a direct start or a table is made, with the
 * seats fixed when the challenge was created. Returns the game's ID, or the game that already is
 * the rematch of the same source (made by a legacy client meanwhile): then this challenge ends.
 *
 * The challenge's grace setting (#190) is not written here. The database gives it to the game
 * when the challenge is linked to it below (`transfer_challenge_grace`), for this function and
 * for every earlier one alike, and keeps it fixed from then on.
 */
async function start(tx: TransactionSql, row: ChallengeRow): Promise<{ gameId: string } | { rematchGame: string }> {
  const adapter = creatableAdapter(row.game_type!);
  if (!adapter) throw UNSUPPORTED();
  const seats = row.seats!;
  // A duel starts in setup with nothing but its language: no word exists before each player locks one.
  const language = adapter.family === 'duel' ? duelOptions(row.options?.language) : null;
  if (adapter.family === 'duel' && !language) throw UNSUPPORTED();
  const payload =
    adapter.family === 'table' ? adapter.create(yatzyOptions(row.options?.mode, seats.length)!) : adapter.family === 'duel' ? adapter.create(language) : adapter.create();
  const [game] = row.rematch_of
    ? await tx`
        insert into games (game_type, schema_version, status, payload, created_by, rematch_of)
        values (${adapter.type}, ${adapter.schemaVersion}, 'active', ${tx.json(payload as never)}, ${row.created_by}, ${row.rematch_of})
        on conflict (rematch_of) do nothing
        returning id`
    : await tx`
        insert into games (game_type, schema_version, status, payload, created_by)
        values (${adapter.type}, ${adapter.schemaVersion}, 'active', ${tx.json(payload as never)}, ${row.created_by})
        returning id`;
  if (!game) {
    const [existing] = await tx`select id from games where rematch_of = ${row.rematch_of}`;
    await tx`update challenges set state = 'cancelled', revision = revision + 1, updated_at = now() where id = ${row.id}`;
    await notify(tx, row, 'challenge_cancelled', null, { preset: null, text: null });
    return { rematchGame: existing.id as string };
  }
  for (const seat of seats) {
    await tx`insert into game_participants (game_id, player_id, seat) values (${game.id}, ${seat.playerId}, ${seat.seat})`;
  }
  await tx`update challenges set state = 'started', game_id = ${game.id}, revision = revision + 1, updated_at = now() where id = ${row.id}`;
  return { gameId: game.id as string };
}

/** Mark this player's seat accepted and start the game if that was the last one. */
async function acceptSeat(tx: TransactionSql, row: ChallengeRow, playerId: string) {
  const seat = seatOf(row, playerId)!;
  if (!seat.accepted) {
    await tx`update challenge_seats set accepted_at = now() where challenge_id = ${row.id} and position = ${seat.position}`;
    await tx`update challenges set revision = revision + 1, updated_at = now() where id = ${row.id}`;
    seat.accepted = true;
  }
  if (row.seats!.every((s) => s.playerId !== null && (s.position === 0 || s.accepted))) return await start(tx, row);
  return null;
}

/** The answer after an accept (or its repeat): the challenge, and the game once it has started. */
async function accepted(sql: Sql, player: Player, id: string, types: string[], outcome: { rematchGame: string } | unknown) {
  if (outcome && typeof outcome === 'object' && 'rematchGame' in outcome) {
    throw new ApiError(409, 'rematch_exists', 'A rematch of this game has already started.', {
      game: await loadView(sql, player.id, outcome.rematchGame as string, types),
    });
  }
  const row = forParticipant(await readChallenge(sql, id, false), player, types);
  const challenge = toView(row, player.id);
  return { challenge, game: row.game_id ? await loadView(sql, player.id, row.game_id, types) : null };
}

export async function acceptChallenge(sql: Sql, player: Player, id: string, types: string[]) {
  const outcome = await sql.begin(async (tx) => {
    const row = forParticipant(await readChallenge(tx, id, true), player, types);
    if (row.state === 'started') return null; // a repeat, or the host asking: the answer below has the game
    if (row.state !== 'pending') throw CLOSED(toView(row, player.id));
    return await acceptSeat(tx, row, player.id);
  });
  return await accepted(sql, player, id, types, outcome);
}

/** An optional reason: one friendly preset, or a short plain text. */
export function reasonOf(body: Record<string, unknown>): { preset: string | null; text: string | null } {
  const { preset, text } = body;
  if (preset !== undefined && text !== undefined) throw new ApiError(400, 'bad_request', 'Give a "preset" or a "text", not both.');
  if (preset !== undefined) {
    if (typeof preset !== 'string' || !(REASON_PRESETS as readonly string[]).includes(preset)) {
      throw new ApiError(400, 'bad_request', `"preset" must be one of: ${REASON_PRESETS.join(', ')}.`);
    }
    return { preset, text: null };
  }
  if (text === undefined) return { preset: null, text: null };
  if (typeof text !== 'string') throw new ApiError(400, 'bad_request', '"text" must be text.');
  // Plain text on one line: control characters (line breaks included) become spaces.
  const plain = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if ([...plain].length > REASON_MAX) throw new ApiError(400, 'bad_request', `"text" can be at most ${REASON_MAX} characters.`);
  return { preset: null, text: plain === '' ? null : plain };
}

/** End a pending challenge without a game. `how` says who may and what it is called. */
export async function close(
  tx: TransactionSql,
  row: ChallengeRow,
  player: Player,
  types: string[],
  how: 'decline' | 'cancel',
  reason: { preset: string | null; text: string | null },
) {
  const mine = seatOf(row, player.id)!;
  if (how === 'cancel' && mine.position !== 0) throw new ApiError(403, 'not_host', 'Only the player who sent the challenge can cancel it.');
  if (how === 'decline' && mine.position === 0) throw new ApiError(409, 'host_cancels', 'You sent this challenge: cancel it instead.');
  const closed: State = how === 'decline' ? 'declined' : 'cancelled';
  if (row.state === 'started') {
    // Too late for that: there is a game now, and the way out of a game is to resign.
    throw STARTED(toView(row, player.id), await loadView(tx, player.id, row.game_id!, types));
  }
  if (row.state !== 'pending') {
    if (row.state === closed && row.closed_by === player.id) return; // the same player's repeat
    throw CLOSED(toView(row, player.id));
  }
  await tx`update challenges set state = ${closed}, closed_by = ${player.id}, revision = revision + 1, updated_at = now() where id = ${row.id}`;
  await notify(tx, row, how === 'decline' ? 'challenge_declined' : 'challenge_cancelled', player.id, reason);
}

export async function declineChallenge(sql: Sql, player: Player, id: string, body: Record<string, unknown>, types: string[]) {
  const reason = reasonOf(body);
  await sql.begin(async (tx) => {
    const row = forParticipant(await readChallenge(tx, id, true), player, types);
    await close(tx, row, player, types, 'decline', reason);
  });
  return await getChallenge(sql, player, id, types);
}

export async function cancelChallenge(sql: Sql, player: Player, id: string, types: string[]) {
  await sql.begin(async (tx) => {
    const row = forParticipant(await readChallenge(tx, id, true), player, types);
    await close(tx, row, player, types, 'cancel', { preset: null, text: null });
  });
  return await getChallenge(sql, player, id, types);
}

// ---------- links ----------

function linkToken(body: Record<string, unknown>): string {
  const token = body.token;
  if (typeof token !== 'string' || !SECRET.test(token)) throw NOT_FOUND();
  return token;
}

/**
 * What the holder of a link may see before deciding: who invites them and to what. It works
 * signed out. A link that is not open (unknown, answered by someone else, declined, cancelled,
 * or whose game was deleted) gives one and the same answer.
 */
export async function previewChallengeLink(sql: Sql, viewer: Player | null, body: Record<string, unknown>, types: string[]) {
  const tokenHash = await hashHex(linkToken(body));
  const [link] = await sql`select challenge_id from challenge_links where token_hash = decode(${tokenHash}, 'hex')`;
  const row = link ? await readChallenge(sql, link.challenge_id, false) : null;
  if (!row || row.game_deleted_at) throw NOT_FOUND();
  // The link as it is now, read after the challenge: a link replaced in between shows nothing.
  const [current] = await sql`select 1 from challenge_links where challenge_id = ${row.id} and token_hash = decode(${tokenHash}, 'hex')`;
  if (!current) throw NOT_FOUND();
  if (!types.includes(row.game_type!)) throw UNSUPPORTED();
  const host = row.seats!.find((s) => s.position === 0)!;
  const shown = {
    host: { displayName: host.displayName! },
    type: row.game_type!,
    ...(row.options?.language ? { language: row.options.language } : {}),
    // Seen before accepting, also signed out (#190).
    ...graceShown(row.game_type, row.options),
  };
  if (viewer && viewer.id === row.created_by && row.state === 'pending') return { ...shown, state: 'own' as const, challengeId: row.id };
  if (viewer && row.claimed_by === viewer.id) {
    // The player who answered through this link: where it stands now.
    return { ...shown, state: row.state === 'pending' ? ('accepted' as const) : row.state, challengeId: row.id, gameId: row.game_id };
  }
  if (row.state !== 'pending' || row.claimed_by !== null) throw NOT_FOUND();
  return { ...shown, state: 'open' as const };
}

/** The challenge behind a link, locked, as its holder may answer it. */
async function claimable(tx: TransactionSql, player: Player, body: Record<string, unknown>, types: string[]) {
  const tokenHash = await hashHex(linkToken(body));
  const [link] = await tx`select challenge_id from challenge_links where token_hash = decode(${tokenHash}, 'hex')`;
  const row = link ? await readChallenge(tx, link.challenge_id, true) : null;
  if (!row) throw NOT_FOUND();
  // Read again now that the challenge is locked: the host may have replaced the link while this
  // request waited, and a replaced link is no link.
  const [current] = await tx`select 1 from challenge_links where challenge_id = ${row.id} and token_hash = decode(${tokenHash}, 'hex')`;
  if (!current) throw NOT_FOUND();
  if (row.game_deleted_at) throw GAME_DELETED();
  if (!types.includes(row.game_type!)) throw UNSUPPORTED();
  if (row.created_by === player.id) throw new ApiError(409, 'own_challenge', 'This is your own challenge: send the link to a friend.');
  if (row.claimed_by !== null && row.claimed_by !== player.id) throw new ApiError(409, 'invitation_used', 'This invitation has already been used.');
  return row;
}

/** Give the link's seat to this player, in the same transaction as their answer. */
async function claim(tx: TransactionSql, row: ChallengeRow, player: Player) {
  if (row.claimed_by === player.id) return;
  const open = row.seats!.find((s) => s.playerId === null)!;
  await tx`update challenge_links set claimed_by = ${player.id}, claimed_at = now() where challenge_id = ${row.id}`;
  await tx`update challenge_seats set player_id = ${player.id} where challenge_id = ${row.id} and position = ${open.position}`;
  row.claimed_by = player.id;
  open.playerId = player.id;
  open.displayName = player.displayName;
}

export async function acceptChallengeLink(sql: Sql, player: Player, body: Record<string, unknown>, types: string[]) {
  const done = await sql.begin(async (tx) => {
    const row = await claimable(tx, player, body, types);
    if (row.state === 'started' && row.claimed_by === player.id) return { id: row.id, outcome: null };
    if (row.state !== 'pending') throw CLOSED(row.claimed_by === player.id ? toView(row, player.id) : undefined);
    await claim(tx, row, player);
    return { id: row.id, outcome: await acceptSeat(tx, row, player.id) };
  });
  return await accepted(sql, player, done.id, types, done.outcome);
}

export async function declineChallengeLink(sql: Sql, player: Player, body: Record<string, unknown>, types: string[]) {
  const reason = reasonOf(body);
  const id = await sql.begin(async (tx) => {
    const row = await claimable(tx, player, body, types);
    if (row.claimed_by !== player.id) {
      if (row.state !== 'pending') throw CLOSED();
      await claim(tx, row, player);
    }
    await close(tx, row, player, types, 'decline', reason);
    return row.id;
  });
  return await getChallenge(sql, player, id, types);
}

/**
 * A new link for the host's pending challenge (#137): the explicit way to get one again, on any
 * of the host's devices. The link it replaces stops working. Only while the link's seat is open,
 * and ordered against an acceptance by the challenge's lock: an answer that was waiting with the
 * old link finds it replaced (`claimable` reads the link again once it holds the lock), and a
 * renewal that waited behind an acceptance finds the seat taken. An address that was removed
 * stays removed: only the token changes.
 */
export async function renewChallengeLink(sql: Sql, player: Player, id: string, types: string[]) {
  const token = await sql.begin(async (tx) => {
    const row = forParticipant(await readChallenge(tx, id, true), player, types);
    if (row.created_by !== player.id) throw new ApiError(403, 'not_host', 'Only the player who sent the challenge can make a new link for it.');
    if (!row.has_link) throw new ApiError(409, 'no_link', 'This challenge was sent to players by name: it has no link.');
    if (row.state === 'started') throw STARTED(toView(row, player.id), await loadView(tx, player.id, row.game_id!, types));
    if (row.state !== 'pending') throw CLOSED(toView(row, player.id));
    // Read under the lock: whether someone has answered through the link while this waited.
    const [link] = await tx`select claimed_by from challenge_links where challenge_id = ${row.id} for update`;
    if (!link || link.claimed_by !== null) throw new ApiError(409, 'invitation_used', 'Your friend has already answered through the link.');
    const fresh = newSecret();
    await tx`update challenge_links set token_hash = decode(${await hashHex(fresh)}, 'hex') where challenge_id = ${row.id}`;
    return fresh;
  });
  const row = forParticipant(await readChallenge(sql, id, false), player, types);
  return { challenge: toView(row, player.id), link: { token } };
}

// ---------- notices ----------

/**
 * The caller's notices, for the game types this client declared (#176): a notice about a type it
 * cannot name or open is not sent to it. It is not deleted or marked read either, and is there
 * for a client that knows the type.
 */
export async function listNotices(sql: Sql, player: Player, types: string[]) {
  const rows = await sql`
    select n.id, n.kind, n.created_at, n.challenge_id, n.reason_preset, n.reason_text, c.game_type, c.options->>'mode' as mode,
           c.options->>'language' as language, c.options->'grace' as grace,
           case when a.deleted_at is null then a.display_name else 'Deleted player' end as actor_name
      from player_notices n
      join challenges c on c.id = n.challenge_id
      left join players a on a.id = n.actor_id
     where n.player_id = ${player.id} and c.game_type = any(${types}::text[])
     order by n.created_at, n.id`;
  return {
    notices: rows.map((n) => ({
      id: n.id as string,
      kind: n.kind as string,
      createdAt: (n.created_at as Date).toISOString(),
      challengeId: n.challenge_id as string,
      type: n.game_type as string,
      mode: (n.mode as string | null) ?? null,
      ...(n.language ? { language: n.language as string } : {}),
      ...graceShown(n.game_type as string, { grace: n.grace }),
      // Who declined or cancelled; null when the challenge ended without anyone doing so.
      actor: n.actor_name ? { displayName: n.actor_name as string } : null,
      reason: n.reason_preset || n.reason_text ? { preset: (n.reason_preset as string | null) ?? null, text: (n.reason_text as string | null) ?? null } : null,
    })),
  };
}

/** Read and done: the notice and its reason are deleted. Repeating it changes nothing. */
export async function acknowledgeNotice(sql: Sql, player: Player, id: string) {
  if (!UUID.test(id)) throw new ApiError(404, 'notice_not_found', 'Notice not found.');
  // In a transaction, so that it begins with the caller guard like every other write (#137).
  await sql.begin(async (tx) => {
    await tx`delete from player_notices where id = ${id} and player_id = ${player.id}`;
  });
  return { acknowledged: true };
}
