# 0006 — The chess grace setting

Decided for [#190](https://github.com/Aha43/FriendlyGames/issues/190), Sprint 13. The proposal,
the review's answers and the revised contract are on the issue; the revision was approved on
2026-12-25 with two clarifications, which are part of this record (sections 5 and 7). This is
the contract as built. The five-second hold itself is the site's, in #191.

## 1. What it is

A shared Chess or Fischer Random game either offers five seconds of Undo before a move is
sent, or does not. The challenger chooses when making the challenge; the default is on. The
invited player is shown the choice before accepting. It never changes afterwards, and a
rematch is played the same way.

It is a presentation option that a supporting site acts on. **The server holds no move and
runs no timer**: a move that is sent is processed at once, whatever the setting, and a site
from before the setting sends at once. It is a friendly safeguard, not a rule of play.

Yatzy, Word duel and one-device games have no such setting.

## 2. Storage

- **Challenge:** `options.grace = false` for off; no key for on. Only `false` is ever stored,
  and only for `chess` and `chess960` (a check). A deleted game's challenge is reduced to a
  tombstone without options, so the choice goes with it.
- **Game:** `games.move_grace boolean not null default true`, false only for the two chess
  types (a check). It is not in the chess record: no save format changes. The default is
  constant, so adding the column rewrote no existing row; every game from before is on.
- **Settled or not:** `games.move_grace_fixed boolean not null default true` says that the
  game's choice is settled for good. True for every game from before; a new game is made
  unsettled and is settled by the one transfer from its challenge, or at once if it is a
  rematch. The game remembers this itself (added after the review of #197, see 3.2).
- **One challenge per game at a time:** the index on `challenges (game_id)` is unique. The migration
  checks this first and stops, changing nothing and cleaning nothing up, if two challenges
  name one game.

## 3. What the database enforces, for every function version

1. **Transfer, once.** When a challenge is first linked to the game it started (`game_id`
   from null to a game), that game, if unsettled, takes the challenge's choice and becomes
   settled. Every function version makes that same update when the last guest accepts;
   today's function writes nothing else for it. A settled game takes nothing: a challenge
   with the same choice may name it (a rematch's own challenge does); one with the other
   choice is refused the link.
2. **A game's choice is fixed.** The only change there can ever be is that transfer: an
   unsettled game, unfinished and at revision 0, takes the choice of the challenge that names
   it and is settled in the same step. A settled game's choice never changes and it never
   becomes unsettled, whatever happens to any challenge afterwards. The first version of this
   rule tied the game to "the one challenge that names it" alone; the review of #197 showed
   that plain SQL could take that challenge away from a game not yet moved in and link
   another with the other choice. So the game now remembers that it is settled, and a
   challenge's link is protected too: it is never moved to another game, and it is only
   taken away with the game itself (the tombstone of a deleted game, or the game row gone).
   `keep_finished_games_unchanged` is as it was, with its one existing exception (a finished
   game's `rematch_of` going to null when the game it follows is deleted). No exception was
   added for the setting.
3. **A challenge's choice is fixed from creation**: not added, removed or changed while the
   challenge has options. Becoming a tombstone is as before.
4. **A rematch inherits.** A challenge inserted for a rematch takes the finished game's choice
   whatever it was given; a game inserted as a rematch takes it too (this covers the earlier
   direct "Play again"). If the finished game is already gone, the challenge keeps what it has.

## 4. API

- `GET /contract` says `moveGrace: true`. The level stays 3.
- `POST /challenges` for a chess type takes an optional boolean `moveGrace`; left out, it is
  on. Anything but `true` or `false` is `400 bad_request`. For Yatzy or Word duel the field is
  `400 bad_request` whatever its value.
- **Reads:** a supporting backend names the choice as an explicit boolean `moveGrace` with
  every chess-family challenge (views, lists, the signed-out link preview, notices) and with
  every chess-family `game`, unconditionally. Other types never carry the field.

## 5. Rematches

The server derives the choice from the finished game. A request that names none inherits:
**left out means inherited, never "true"**. A request that names the inherited value is
accepted. One that names the other is `409 rematch_setting_fixed` (with `moveGrace`, the
inherited value); nothing is created, joined or answered with an existing rematch. Both
players' requests converge on one pending challenge as before. For a Word duel the field is
`400 bad_request`, on a new request (by the finished game's type) and on a retry alike (by
the type of the challenge the request led to, which is still there when the game is not).

## 6. Retries

A request ID already used is recovered before anything else is looked up, as before, in the
same order: deleted game (`410 game_deleted`), then whether it is the same request, then a
closed challenge, then a removed recipient.

- **New start:** effective values are compared. Left out and `true` are the same request;
  a different value is `409 request_id_reused`.
- **Rematch:** the comparison uses the **existing challenge's stored choice**, which is still
  there when the finished game has been deleted. Left out matches; an explicit value that
  differs from the stored one is `409 request_id_reused`. This holds for the creator's request
  ID and for the other player's, which joined.
- A retry by email after the invited address was removed still gets
  `409 invitation_recipient_removed` when it names the same choice.

## 7. Earlier functions, earlier sites, and what "missing" means

| Situation | Result |
|---|---|
| An earlier function accepts a pending off challenge | The database transfers: the game is off |
| An earlier function makes a rematch of an off game, either way | The database inherits: off |
| An earlier function answers | No `moveGrace` anywhere, and none in `/contract` |
| An earlier function is sent `moveGrace: false` for a new start | The field is ignored: **an on challenge is created**, and the answer does not say |
| An earlier site (v0.6.0, v0.8.0, v0.9.0) | Is sent the field and ignores it; shows no setting; sends at once; its rematch requests name nothing and inherit |

**A missing `moveGrace` in an answer means unconfirmed, not "on".** An earlier function's
rematch of an off game is correctly off although its answer says nothing; its new start asked
off is on although its answer says nothing either. So, for the site (#191):

- Without `moveGrace: true` in `/contract`: offer no setting, send no field, hold no move.
- Hold a move only when the game read itself says `moveGrace: true`. A game read without the
  field is played with immediate sending, and the site does not claim either setting for it.
- After asking for off, an answer that does not echo `moveGrace: false` is not "nothing was
  made": the challenge exists. Keep it visible, say that the setting could not be confirmed
  and that the game may offer Undo before sending, and offer to cancel it. Never silently
  make another. A later retry of that request against a supporting backend is
  `409 request_id_reused` if the challenge was stored as on.

**No new rollback floor.** The function can return to `a5faad9` (or `687a0c8`, whose challenge
code is the same) with the migration in place. Rehearsed with `a5faad9` in
`tests/backend/migrations/chess-move-grace.test.ts`: accepting an off challenge, both kinds of
rematch of an off game, playing, ending, deleting a game and a profile, the ignored field, and
rolling forward. While the function is rolled back no site holds a move at all, on or off.
