// Profile deletion (#137): a player removes their own profile. What identifies them or lets them
// in is deleted; their seat in the games other players keep stays as an anonymous record.
// Contract: issue #137 (version 3) and docs/backend.md, "Profile deletion".
import type { Sql, TransactionSql } from 'postgres';
import { ApiError, DELETED_PLAYER, hashHex, lockEmail, SECRET, UNAUTHENTICATED, UNSUPPORTED, UUID, type Db, type Player } from './api.ts';
import { close as closeChallenge, readChallenge } from './challenges.ts';
import { adapterFor, creatableAdapter, type Seat } from './gameTypes.ts';

/** How long the request that deleted a profile can still be answered after its answer was lost. */
const PROOF_HOURS = 24;
const ATTEMPTS = 3;

/**
 * What leaving a Yatzy table does, by the resignation rules: the others play on; the one player
 * left wins by resignation; or, when every remaining card is already full, the table ends on the
 * scorecards and those with the best one win.
 */
type TableEffect = 'others_play_on' | 'last_player_wins' | 'ends_by_scorecards';
interface Named {
  displayName: string;
}

export interface DeletionImpact {
  /** Active chess and Fischer Random games: the opponent wins each by resignation. */
  resigns: { gameId: string; type: string; opponent: Named | null }[];
  /** Active Yatzy tables the player has not already resigned from. */
  leavesTables: {
    gameId: string;
    type: string;
    mode: string | null;
    others: Named[];
    effect: TableEffect;
    /** The one player left, when `effect` is `last_player_wins`. */
    winner: Named | null;
    /** Everyone who wins when the table ends either way (several on equal cards); null while it goes on. */
    winners: Named[] | null;
  }[];
  /**
   * Word duels under way (#176), only for a client that declared the type. `no_result`: both
   * words are not locked yet, so it ends with no result and no word is shown to anyone.
   * `forfeit`: both are locked, so the opponent wins. Never a word, a guess or a count.
   */
  endsDuels?: { gameId: string; type: string; language: string | null; opponent: Named | null; effect: 'no_result' | 'forfeit' }[];
  /** The player's own games from before challenges that nobody joined: removed, no result. */
  cancelsWaitingGames: { gameId: string; type: string }[];
  /** Pending challenges: cancelled as host, declined as guest; `told` get the usual notice. */
  cancelsChallenges: { challengeId: string; type: string; role: 'host' | 'guest'; told: Named[] }[];
  /** Finished games the other players keep, with this player shown as "Deleted player". */
  keeps: { finishedGames: number };
  removes: { connections: number; friendInvitations: number; devices: number };
}

interface ActiveGame {
  id: string;
  game_type: string;
  schema_version: number;
  status: 'waiting' | 'active';
  revision: number;
  payload: unknown;
  created_by: string;
  seat: Seat;
  roster: { seat: Seat; playerId: string; displayName: string }[];
}

interface Plan {
  impact: DeletionImpact;
  token: string;
  games: ActiveGame[];
  challengeIds: string[];
}

const shown = (p: { displayName: string }): Named => ({ displayName: p.displayName });

/**
 * What deleting the profile would do right now. Read-only; `tx` may hold the rows locked.
 *
 * `types` are the game types the client declared. A deletion that would end a duel, or close a
 * challenge to one, is refused whole for a client that did not declare the type (#176): it
 * could neither word the effect nor name the game, and an effect is never hidden and then
 * carried out. The answer is the one such a client shows as "needs a newer version".
 */
async function plan(tx: Db, playerId: string, types: string[]): Promise<Plan> {
  const games = await tx<ActiveGame[]>`
    select g.id, g.game_type, g.schema_version, g.status, g.revision, g.payload, g.created_by, me.seat,
           (select json_agg(json_build_object('seat', p.seat, 'playerId', p.player_id,
                                              'displayName', case when pl.deleted_at is null then pl.display_name else ${DELETED_PLAYER} end)
                            order by p.seat)
              from game_participants p join players pl on pl.id = p.player_id where p.game_id = g.id) as roster
      from games g join game_participants me on me.game_id = g.id and me.player_id = ${playerId}
     where g.status in ('waiting', 'active')
     order by g.id`;

  const impact: DeletionImpact = {
    resigns: [],
    leavesTables: [],
    cancelsWaitingGames: [],
    cancelsChallenges: [],
    keeps: { finishedGames: 0 },
    removes: { connections: 0, friendInvitations: 0, devices: 0 },
  };
  const duels: NonNullable<DeletionImpact['endsDuels']> = [];
  const acted: ActiveGame[] = [];
  // The material part, by player ID: which games and challenges are affected, how, and for whom.
  // A move that changes none of that changes nothing here; a new game, an ended one, a table that
  // would now end, another winner, or someone else to be told, does.
  const material: string[] = [];
  const ids = (players: { playerId: string | null }[]) => players.map((p) => p.playerId).sort().join(',');
  for (const game of games) {
    const adapter = adapterFor(game.game_type, game.schema_version);
    // A game no adapter reads cannot be resigned by rule, and is never guessed at.
    if (!adapter) throw UNSUPPORTED();
    const others = game.roster.filter((p) => p.playerId !== playerId);
    if (game.status === 'waiting') {
      // Only its creator is seated. (Joined, it is active.)
      impact.cancelsWaitingGames.push({ gameId: game.id, type: game.game_type });
      material.push(`waiting:${game.id}`);
    } else if (adapter.family === 'chess') {
      impact.resigns.push({ gameId: game.id, type: game.game_type, opponent: others[0] ? shown(others[0]) : null });
      material.push(`resign:${game.id}:${ids(others)}`);
    } else if (adapter.family === 'duel') {
      if (!types.includes(adapter.type)) throw UNSUPPORTED();
      // The rules are asked what going away does now: no result while a word is still to be
      // locked, a forfeit once both are. The effect is part of what the player confirms, so a
      // word locked between the preview and the confirmation is a change they are shown.
      const how = adapter.departure!(game.payload);
      if (!how) continue;
      const effect = how.type === 'leave' ? ('no_result' as const) : ('forfeit' as const);
      duels.push({
        gameId: game.id,
        type: game.game_type,
        language: ((game.payload as { language?: unknown }).language as string | undefined) ?? null,
        opponent: others[0] ? shown(others[0]) : null,
        effect,
      });
      material.push(`duel:${game.id}:${effect}:${ids(others)}`);
    } else {
      const view = adapter.view(game.payload).yatzy as { mode?: string; resigned?: Seat[] };
      const resigned = view.resigned ?? [];
      // Already out of this table: nothing more happens to it, and it is not part of the impact.
      if (resigned.includes(game.seat)) continue;
      const remaining = others.filter((p) => !resigned.includes(p.seat));
      // Not guessed from who is left: the rules are asked what this resignation does. It ends the
      // table when one player remains, and also when every remaining card is already full.
      const left = adapter.resign!(game.payload, game.seat);
      if ('error' in left) throw new ApiError(left.error.status, left.error.code, left.error.message);
      let effect: TableEffect = 'others_play_on';
      let winners: typeof remaining | null = null;
      if (left.outcome) {
        const after = adapterFor(game.game_type, left.schemaVersion ?? game.schema_version);
        if (!after) throw UNSUPPORTED();
        const seats = (after.view(left.payload).yatzy as { winners?: Seat[] | null }).winners ?? [];
        winners = remaining.filter((p) => seats.includes(p.seat));
        effect = left.outcome.termination === 'resignation' ? 'last_player_wins' : 'ends_by_scorecards';
      }
      impact.leavesTables.push({
        gameId: game.id,
        type: game.game_type,
        mode: view.mode ?? null,
        others: remaining.map(shown),
        effect,
        winner: effect === 'last_player_wins' && winners?.[0] ? shown(winners[0]) : null,
        winners: winners ? winners.map(shown) : null,
      });
      material.push(`table:${game.id}:${effect}:${ids(remaining)}:${winners ? ids(winners) : '-'}`);
    }
    acted.push(game);
  }

  const pending = await tx<{ id: string }[]>`
    select c.id from challenges c join challenge_seats s on s.challenge_id = c.id and s.player_id = ${playerId}
     where c.state = 'pending'
     order by c.id`;
  for (const { id } of pending) {
    const row = await readChallenge(tx, id, false);
    if (!row || row.state !== 'pending') continue;
    if (creatableAdapter(row.game_type!)?.family === 'duel' && !types.includes(row.game_type!)) throw UNSUPPORTED();
    const seats = row.seats ?? [];
    const host = row.created_by === playerId;
    // Who gets a notice: accepted guests when the host cancels; the host and the other accepted
    // guests when a guest declines.
    const told = seats.filter((s) => s.playerId && s.playerId !== playerId && (s.accepted || (!host && s.position === 0)));
    impact.cancelsChallenges.push({
      challengeId: id,
      type: row.game_type!,
      role: host ? 'host' : 'guest',
      told: told.map((s) => ({ displayName: s.displayName! })),
    });
    material.push(`challenge:${id}:${host ? 'host' : 'guest'}:${ids(told)}`);
  }

  const [counts] = await tx`
    select (select count(*)::int from games g join game_participants me on me.game_id = g.id and me.player_id = ${playerId}
             where g.status = 'finished') as finished,
           (select count(*)::int from player_connections where player_low = ${playerId} or player_high = ${playerId}) as connections,
           (select count(*)::int from friend_invitations where created_by = ${playerId} and accepted_by is null and expires_at > now()) as invitations,
           (select count(*)::int from player_credentials where player_id = ${playerId}) as devices`;
  impact.keeps.finishedGames = counts.finished;
  impact.removes = { connections: counts.connections, friendInvitations: counts.invitations, devices: counts.devices };
  // Only for a client that knows duels: every other client gets exactly the impact it always got.
  if (types.some((type) => creatableAdapter(type)?.family === 'duel')) impact.endsDuels = duels;

  return { impact, token: await hashHex(`profile-deletion:${playerId}:${material.sort().join('|')}`), games: acted, challengeIds: pending.map((p) => p.id) };
}

const preview = (p: Plan) => ({ impact: p.impact, impactToken: p.token, irreversible: true as const });

/** What deleting would do, for the confirmation. Nothing is changed. */
export async function previewProfileDeletion(sql: Sql, player: Player, types: string[]) {
  const planned = preview(await plan(sql, player.id, types));
  // Not for a player whose profile was deleted while this was read.
  const [row] = await sql`select deleted_at from players where id = ${player.id}`;
  if (!row || row.deleted_at !== null) throw UNAUTHENTICATED();
  return planned;
}

const canonical = (email: string) => email.trim().toLowerCase();
const proofOf = (credential: string, requestId: string) => hashHex(`${credential}\u0000${requestId}`);
const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Thrown inside the transaction to roll it back and look again (the email changed under us). */
class StartOver extends Error {}

export async function deleteProfile(sql: Sql, credential: string, body: Record<string, unknown>, types: string[]) {
  // Expired proofs are cleared by the next request of this kind; they are never honoured anyway.
  await sql`
    update players set deletion_proof = null, deletion_proof_at = null
     where deletion_proof_at <= now() - make_interval(hours => ${PROOF_HOURS})`;

  const requestId = typeof body.requestId === 'string' && UUID.test(body.requestId) ? body.requestId.toLowerCase() : null;
  if (!SECRET.test(credential)) throw UNAUTHENTICATED();
  // First of all: the request that already deleted this profile, repeated because its answer was
  // lost. Its credential lets nobody in any more; this route alone recognises it, for 24 hours.
  if (requestId && (await completed(sql, credential, requestId))) return { deleted: true, duplicate: true };

  const credentialHash = await hashHex(credential);
  const who = async (db: Db) => {
    const [row] = await db`
      select p.id, (select c.email from player_contacts c where c.player_id = p.id) as email
        from player_credentials k join players p on p.id = k.player_id
       where k.credential_hash = decode(${credentialHash}, 'hex') and p.deleted_at is null`;
    return row ? { id: row.id as string, email: (row.email as string | null) ?? null } : null;
  };
  const caller = await who(sql);
  if (!caller) throw UNAUTHENTICATED();
  if (!requestId) throw new ApiError(400, 'bad_request', '"requestId" must be a UUID.');

  // The confirmation: the player's own address, typed. Protection against deleting by accident,
  // not proof of anything. It is compared and forgotten: never stored, never logged.
  if (typeof body.email !== 'string' || !body.email.trim()) {
    throw new ApiError(422, 'email_required', 'Type your email address to confirm.');
  }
  const MISMATCH = () => new ApiError(422, 'email_mismatch', 'That is not the email address of this profile.');
  if (caller.email === null || canonical(body.email) !== canonical(caller.email)) throw MISMATCH();
  if (typeof body.impactToken !== 'string' || !body.impactToken) {
    throw new ApiError(400, 'bad_request', '"impactToken" must be the token of the preview you confirmed.');
  }
  const typed = canonical(body.email);
  const proof = await proofOf(credential, requestId);

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    // The address to lock is read without a lock, and checked again under it.
    const now = attempt === 0 ? caller : await who(sql);
    if (!now) break;
    if (now.email === null || canonical(now.email) !== typed) throw MISMATCH();
    try {
      await sql.begin(async (tx) => {
        // Lock order: the email, the player, then games, then challenges.
        await lockEmail(tx, now.email!, 'exclusive');
        const [row] = await tx`select deleted_at from players where id = ${now.id} for update`;
        // Checked again now that nothing can change under us: still this player, this credential, this address.
        const still = await who(tx);
        if (!row || row.deleted_at !== null || !still || still.id !== now.id) throw UNAUTHENTICATED();
        if (still.email === null || canonical(still.email) !== canonical(now.email!)) throw new StartOver();
        await erase(tx, now.id, now.email!, body.impactToken as string, proof, types);
      });
      return { deleted: true };
    } catch (error) {
      if (error instanceof StartOver) continue;
      // Another request deleted the profile while this one waited: if it was this same request
      // (sent twice), it has its answer; otherwise this browser is simply no longer signed in.
      if (error instanceof ApiError && error.status === 401 && (await completed(sql, credential, requestId))) {
        return { deleted: true, duplicate: true };
      }
      throw error;
    }
  }
  if (await completed(sql, credential, requestId)) return { deleted: true, duplicate: true };
  throw UNAUTHENTICATED();
}

async function completed(sql: Db, credential: string, requestId: string): Promise<boolean> {
  const [row] = await sql`
    select 1 from players
     where deletion_proof = decode(${await proofOf(credential, requestId)}, 'hex')
       and deletion_proof_at > now() - make_interval(hours => ${PROOF_HOURS})`;
  return !!row;
}

/** The deletion itself, with the email and the player row already locked. All or nothing. */
async function erase(tx: TransactionSql, playerId: string, email: string, impactToken: string, proof: string, types: string[]) {
  // Games (the invitation of a waiting game first, as joining and cancelling lock it), then challenges.
  await tx`
    select 1 from game_invitations i join games g on g.id = i.game_id
     where g.created_by = ${playerId} and g.status = 'waiting'
     order by i.game_id for update of i`;
  await tx`
    select 1 from games g join game_participants me on me.game_id = g.id and me.player_id = ${playerId}
     where g.status in ('waiting', 'active')
     order by g.id for update of g`;
  await tx`
    select 1 from challenges c
     where c.state = 'pending' and exists (select 1 from challenge_seats s where s.challenge_id = c.id and s.player_id = ${playerId})
     order by c.id for update of c`;

  // What will happen, as things are now that they are locked. Anything else than what the player
  // confirmed, larger or smaller, is refused with what they would confirm now.
  const planned = await plan(tx, playerId, types);
  if (planned.token !== impactToken) {
    throw new ApiError(409, 'impact_changed', 'Something has changed since you looked. Check what deleting would do now, and confirm again.', {
      deletion: preview(planned),
    });
  }
  const caller: Player = { id: playerId, displayName: DELETED_PLAYER };

  for (const game of planned.games) {
    if (game.status === 'waiting') {
      // Nobody joined: the game, its saved opening and its link go, and no result is recorded (#134).
      await tx`delete from games where id = ${game.id}`;
      continue;
    }
    const adapter = adapterFor(game.game_type, game.schema_version)!;
    const revision = game.revision + 1;
    let kind = 'resign';
    if (adapter.family === 'duel') {
      // As it stands now, with the row locked: no result before both words are locked (and the
      // words go from the record in this same write), a forfeit after.
      const left = adapter.apply(game.payload, game.seat, adapter.departure!(game.payload)!);
      if ('error' in left) throw new ApiError(left.error.status, left.error.code, left.error.message);
      kind = left.stored.kind;
      await tx`
        update games
           set payload = ${tx.json(left.payload as never)}, revision = ${revision}, status = 'finished',
               result = ${left.outcome!.result}, termination = ${left.outcome!.termination}, updated_at = now()
         where id = ${game.id}`;
    } else if (adapter.family === 'chess') {
      await tx`
        update games set status = 'finished', result = ${game.seat === 'white' ? 'black' : 'white'}, termination = 'resignation',
                         revision = ${revision}, updated_at = now()
         where id = ${game.id}`;
    } else {
      const left = adapter.resign!(game.payload, game.seat);
      if ('error' in left) throw new ApiError(left.error.status, left.error.code, left.error.message);
      await tx`
        update games
           set payload = ${tx.json(left.payload as never)},
               schema_version = ${left.schemaVersion ?? game.schema_version},
               revision = ${revision},
               status = ${left.outcome ? 'finished' : 'active'},
               result = ${left.outcome?.result ?? null},
               termination = ${left.outcome?.termination ?? null},
               updated_at = now()
         where id = ${game.id}`;
    }
    await tx`
      insert into game_actions (game_id, player_id, request_id, kind, move, revision)
      values (${game.id}, ${playerId}, gen_random_uuid(), ${kind}, null, ${revision})`;
  }

  for (const id of planned.challengeIds) {
    const row = await readChallenge(tx, id, false);
    if (!row || row.state !== 'pending') continue;
    // As the host: cancelled. As a guest, accepted or not: declined, with no reason.
    await closeChallenge(tx, row, caller, [], row.created_by === playerId ? 'cancel' : 'decline', { preset: null, text: null });
  }

  // The address in other players' invitations, in any state: removed. The invitation and its
  // link stay as they are. (This player's own invitations go with the rows below.)
  await tx`
    update game_invitations i set invited_email = '', recipient_removed_at = now()
      from games g
     where g.id = i.game_id and g.created_by <> ${playerId} and lower(btrim(i.invited_email)) = lower(btrim(${email}))`;
  await tx`
    update challenge_links l set invited_email = null, recipient_removed_at = now()
      from challenges c
     where c.id = l.challenge_id and c.created_by <> ${playerId} and lower(btrim(l.invited_email)) = lower(btrim(${email}))`;

  // Addresses this player typed for their own invitations are other people's, and nobody is left
  // to be shown them: removed from the rows that stay (started and closed challenges, joined games).
  await tx`update game_invitations i set invited_email = '' from games g where g.id = i.game_id and g.created_by = ${playerId}`;
  await tx`update challenge_links l set invited_email = null from challenges c where c.id = l.challenge_id and c.created_by = ${playerId}`;

  await tx`delete from player_contacts where player_id = ${playerId}`;
  await tx`delete from player_credentials where player_id = ${playerId}`;
  await tx`delete from player_connections where player_low = ${playerId} or player_high = ${playerId}`;
  await tx`delete from friend_invitations where created_by = ${playerId} or accepted_by = ${playerId}`;
  await tx`delete from player_notices where player_id = ${playerId}`;
  await tx`delete from challenge_request_aliases where player_id = ${playerId}`;
  await tx`delete from deleted_game_requests where created_by = ${playerId}`;

  // The anonymous record: a stored name nobody is shown, a credential hash no secret matches,
  // and the proof that answers a repeat of this one request.
  await tx`
    update players
       set deleted_at = now(),
           display_name = ${`${DELETED_PLAYER} ${randomHex(6)}`},
           credential_hash = decode(${randomHex(32)}, 'hex'),
           deletion_proof = decode(${proof}, 'hex'),
           deletion_proof_at = now()
     where id = ${playerId}`;
}
