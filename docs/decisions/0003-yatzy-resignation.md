# 0003 — Resigning from a Yatzy table

Status: **built on the server in #135** (Sprint 10, step 4) and **offered by the site in #136**
(step 5), which merges only after the owner has deployed that backend. Extends [0002](0002-yatzy-format.md).

## Owner decision

A resigning player leaves the turn rotation. Their recorded scores stay, marked Resigned, and
the others play on. When only one player remains, the table ends.

## Rules

In `supabase/functions/_shared/yatzy/rules.ts`, for Forced and Free, two to four players:

- **Any seated player may resign, on or off their turn**, while the table is played.
- **On their turn:** the throws of that unscored turn count for nothing. They stay in the log,
  and a token one of them cost stays spent. The turn passes to the next remaining seat, who
  starts fresh: none of the abandoned dice can be kept or scored.
- **Off their turn:** the turn in progress belongs to someone else and is untouched.
- **Turn order** skips resigned seats and, in the last round, seats whose card is full, so every
  remaining player can finish their own card.
- **One player left:** the table is over and that player is the winner by resignation, whatever
  the totals and tokens. A resigned player cannot win on a partial total or on the token
  tiebreak.
- **Two or more left with full cards:** the table is over by the cards, and those players are
  ranked by the usual rules (total, then unused tokens, joint winners when equal on both).
- **Resigned players have no place.** They are not in the standings, are never winners, and
  are not ranked against each other. Their scorecards are shown as recorded, never completed.
- **Nobody left** cannot be reached by resigning: the table ends when one player remains, and
  a finished table accepts no resignation. Simultaneous resignations are saved one at a time
  (below), so two players resigning at once from a two-player table gives one resignation and
  one winner. If a hand-written record ever held it, the rules name no winner; they never
  invent one. Profile deletion (#137) is to resign on the player's behalf through this same
  rule, one table at a time, and so cannot empty a table either.

## Saved record

A resignation is one more log entry: `{ "t": "resign", "seat": 2 }` (a seat index).

A log that may hold resignations is **schema version 2** of the same game type, in the same
columns: `games.schema_version = 2`, `games.payload = { mode, players, log }`. A table is
created as schema 1 and stays schema 1 until someone resigns. That first resignation appends
its entry and saves the table as schema 2. Nothing already in the log is rewritten: no dice,
scores or token balances change, and a schema-2 log without a resignation replays exactly as
schema 1.

A finished table from before is never touched: a finished table accepts no resignation.

## Why a schema version, and no migration

- **No migration is needed.** `schema_version` is unconstrained, the action kind `resign`
  with no notation already exists for chess, and a table ended by resignation is stored as
  result `scored` with termination `resignation`, both already allowed.
- **Rollback is safe by the existing design.** The registry picks an adapter by
  `(game_type, schema_version)`. A function from before #135 has none for `(yatzy, 2)`, and
  since #53 a game without an adapter is left out of lists and results, refused on direct
  requests with `422 unsupported_game`, and left untouched. So a rolled-back function cannot
  replay a wrong turn or rank a resigned player. Tables nobody resigned from are schema 1 and
  keep working. Rehearsed with the real v0.6.0 function in
  `tests/backend/yatzy-resignation-rollback.test.ts`.
- **Old clients get the same boundary.** See below.

## Client boundary

A client that understands resignations declares **contract level 3** (`contract=3`, the
declaration introduced for challenges in #133). `GET /contract` answers
`{ level: 3, challenges: true, yatzyResignation: true, legacyStarts }`.

For any client below level 3 (v0.6.0 at level 1, the site since #134 at level 2), a table with
a resigned seat is a game it cannot read, handled exactly like a game type it never asked for:

- left out of `GET /games` and of `tables` in `GET /history`
- `422 unsupported_game` with "This game needs a newer version of FriendlyGames. Reload the
  page to update." for `GET /games/:id`, every action, and deletion
- such a client cannot resign from a table at all (`422 unsupported_game`), since it could not
  read what follows

Tables nobody resigned from are served to every client exactly as before; their view has no
new field. Checked with the real v0.6.0 site in `e2e-legacy/yatzy-resignation.spec.ts`: the
table is in no list and no result, opening it shows the reload message, and a throw from a
tab that had the table open when someone resigned is refused with that message.

Consequence for step 5: once the site offers resignation, a player on a stale tab loses sight
of a table as soon as someone resigns from it, until they reload.

## API

`POST /games/:id/actions { requestId, expectedRevision, action: { type: "resign" } }`, the same
request as a chess resignation, by any player seated at the table.

- Revision-checked and serialised by the game's row lock like every action. Racing a throw, a
  score or another resignation, one is saved and the other gets `409 stale_revision` with the
  current table.
- A retry under the same request ID returns the saved table (`duplicate: true`), also after
  the table has moved on or ended. Nothing is saved twice.
- A player who has resigned is still seated: they see the table and its result. They never get
  the turn (`409 not_your_turn`), and a new resignation is `409 already_resigned`.
- On a finished table: `409 game_finished`.

View additions, schema 2 only: `yatzy.players[].resigned`, `yatzy.resigned` (seats, in seat
order, not an order of merit), `yatzy.endedBy` (`"resignation"`, `"scorecards"` or null).
`standings` and `winners` cover the remaining players only. A table ended by resignation has
`result: "scored"`, `termination: "resignation"`.

Deleting a finished game (#93) is unchanged and covers tables ended by resignation, with the
same warnings, eligibility and tombstones; an active table is still not deletable. Chess
resignation is unchanged.

## Deployment and rollback

Function only, by the owner with `make deploy-backend`, before #136 merges. No migration.
Until a site declares level 3 nobody can resign from a table and no schema-2 table exists.

Rollback of the function is supported to any version since Yatzy tables (#85). After a
rollback, tables with a resigned seat are unavailable (not shown, not playable, not deletable)
until the function is rolled forward again; everything else works. They are not repaired or
converted, and must not be: rolling forward shows them as they were left.
