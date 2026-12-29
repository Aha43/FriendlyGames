# Sprint 13 — A voice at the table

[v0.10.0](https://github.com/Aha43/FriendlyGames/milestone/14), proposed 2026-12-23
under [#187](https://github.com/Aha43/FriendlyGames/issues/187). The owner selected
these two features after released v0.9.0. Claude reviews this plan against current
code before the owner merges it; implementation waits for that merge. This is a
planning change only: no application code, version bump, deployment or release.
0.10.0 is the next minor, not an automatic declaration of 1.0 readiness.

## Ordered work

| Order | Issue | Result and gate |
| --- | --- | --- |
| Plan | [#187](https://github.com/Aha43/FriendlyGames/issues/187) | This plan and linked acceptance criteria; Claude review, owner merge. |
| 1 | [#188](https://github.com/Aha43/FriendlyGames/issues/188) | Statement storage/API and lifecycle. Contract proposal for Codex before coding; owner deploy and existing-game verification before #189 merges. |
| 2 | [#189](https://github.com/Aha43/FriendlyGames/issues/189) | Compact statement area at all shared game types, publish/replace/clear and safe recovery. |
| 3 | [#190](https://github.com/Aha43/FriendlyGames/issues/190) | Immutable chess grace setting in challenges/games. Contract proposal for Codex before coding; owner deploy before #191 merges. |
| 4 | [#191](https://github.com/Aha43/FriendlyGames/issues/191) | Five-second local move hold, Undo and Send now for both chess types. Owner iPhone Safari gate. |
| 5 | [#192](https://github.com/Aha43/FriendlyGames/issues/192) | Integrated qualification, owner trials, release preparation and later publication record. |

One issue/branch/PR at a time, from updated main. Claude implements/tests and stops;
Codex reviews the exact head; the owner authorizes merges, backend deployments and
release. A completed earlier feature may ship before the later feature is ready.
Detailed acceptance criteria live in the issues. Discoveries changing this contract
come back to Codex and, for product tradeoffs, the owner.

## Owner-approved scope

### A voice in a game

“Voice” means a **written statement**, not recorded audio. Each seated player has
one current statement which everyone at that game can see. Publishing another
replaces it; the author may clear it. There is no conversation history or feed.
Applies to shared Chess, Fischer Random, Yatzy and Word duel, not challenges or
Play on one device. New games and rematches begin with no statements.

### Undo before sending

For shared Chess and Fischer Random, show a legal move immediately on the mover’s
board, then wait five seconds before sending it. Show **Sending in 5 seconds ·
Undo · Send now** near the board. Undo restores the confirmed position; Send now
submits immediately. The opponent sees only submitted moves. Once submission
starts, there is no Undo or negotiated takeback. This also applies to a move that
would end the game. Server validation and complete chess history remain unchanged.

Default on. The challenger can switch it off for a new separate game; invitees
using supporting clients see the choice before accepting, and it stays fixed for
the game. Existing games get the effective on default on a supporting backend.
Leaving during the countdown cancels the unsent move. This sprint implements neither clocks nor touch-move rules.

## Planning defaults for Claude to review

These fill gaps in the agreed product outline, rather than adding new features.
Claude should flag a material disagreement before implementation.

### Statement lifetime and presentation

- Plain text, normalize line endings to LF and Unicode to NFC, trim, then count
  1–280 code points. Blank publish is rejected; Clear is explicit. Allow at most
  two LF line breaks. Refuse other Unicode control characters, format controls
  except zero-width joiner, and U+2028/U+2029; this includes bidi overrides,
  isolates and direction marks. Keep emoji joiners and variation selectors and
  Norwegian letters. No HTML, Markdown or active links. Validate before database
  writes, without echoing rejected text into logs/errors. #188 proves exact rules;
  #189 contains combining marks, long words and emoji without overflow.
- All seated players, including a resigned Yatzy player, may publish/clear while
  the game is unfinished. After the game ends, publishing/replacing is closed,
  but the author may still Clear their own current statement (owner decision).
  A waiting legacy chess game shows only its seated players. A link holder or
  unaccepted invitee is not a participant and sees no statements.
- Use a compact table area/disclosure, not another long lobby section. No badge
  counts, notifications, unread markers, read receipts or reactions. Return no
  statement timestamps, and no other author’s edit version, to a participant;
  only an author receives their own version for editing. Do not hide or obstruct game controls.
- Statements persist until replaced, cleared, the author’s profile is deleted or
  the game is deleted; idle games never expire. Profile deletion removes that
  player’s current statements across games, including finished games, without
  rewriting finished rule records. Finished-game deletion removes all statements.
- “No history” means the application keeps no replaced text. It does not promise
  erasure from a recipient’s loaded screen, screenshots or existing backups.
  Explain that plainly. Do not put statement text in URLs, account storage,
  action logs, notices, application/CI logs or analytics.

### Independent state and concurrency

The game row’s revision and updated_at already drive chess stale-action checks,
lobby order, and Word duel privacy. Statements must not touch those, the rules
payload or game_actions. Prefer separate per-game/per-author state, with its own
version and explicit request identity. The API must authorize participants and
use the existing caller/profile-deletion locking discipline. Keep direct database
access private under the current RLS/privilege convention.

A retry of an older message after replacement or Clear cannot restore it. A late
write from another device must conflict rather than overwrite a newer statement;
different authors must not conflict with each other. Propose the exact bounded
retry/version metadata in #188, without keeping old text to recognize it. The
same request answered twice must not publish twice. With only current text and
last accepted request metadata retained, a lost older write that has since been
replaced/cleared is answered stale with the current state, not duplicate. Whether
it was ever published is unknowable by design; say that instead of claiming it
never arrived. #188/#189 test this third outcome and safe explicit next actions.
Handle ambiguous replies honestly without changing game state.

Statement writes race with end-of-game, resignation, profile deletion and game
deletion. Define lock order and deterministic two-connection regressions. A
profile deletion clears its author’s statements and prevents new ones; deleting
a game never leaves an orphan or allows a retry to recreate anything. A statement
change alone must not invalidate a profile/game deletion impact confirmation.
Do not loosen finished-game immutability just to clear a statement.

Deletion keeps the anonymous player row and seats, so a foreign key to players
alone is insufficient. Require a database trigger clearing all of an author’s
statement state when players.deleted_at is set, even through an older function,
and refuse_deleted_player protection on statement writes. Cascade on game delete.
The statement feature must add no rollback floor: prove old a5faad9 deletion on
populated statements followed by roll-forward. Propose and test caller/player then
game lock order against lifecycle writes, including Clear after finish. The
profile-deletion preview explains removal generally; statement text/count/version
never participates in its impact token.

### Chess option storage and compatibility

The choice is a per-game presentation option, not a chess rule or new game type.
Choose an additive representation in #190 without changing chess save formats or
rewriting existing game payloads. Missing means on for old challenges/games
only when the backend supports the setting.

- Include the setting in challenge creation, views and signed-out link preview,
  and transfer it to the game when the last guest accepts. A guest sees it before
  acceptance. Do not depend on retaining the source challenge forever.
- A normal new start defaults on; a rematch inherits its source’s effective value.
  Inheritance is server-side, including requests from the released v0.9.0 site
  which omits the option. Refuse a rematch request explicitly asking for a
  different value. Both players still converge on one compatible challenge.
- Include it in retry-intent comparison: absent and true are equivalent; a reused
  request ID with a different choice is refused. Include the option in the
  client coordinator’s pending-intent comparison too. Preserve deleted-game and
  scrubbed-invitation recovery. Reject non-booleans and use on unrelated types.
- Old clients still send moves immediately. This is a friendly client safeguard,
  not server-enforced timing or a tournament mode. Expose the immutable choice to
  supporting clients; disclose that old clients bypass the hold and see neither
  the setting before acceptance nor statements. Do not add a server timer or send unsent actions to an API queue.
- Capability absent: the new site offers no setting, sends no option field and
  sends moves immediately, as today. Do not interpret absence as default-on:
  the deployed a5faad9 backend silently ignores an explicit off field.
- A rolled-back function also accepts a pending off challenge without transferring
  its choice to the game. #190 must choose and prove either database-level option
  transfer/enforcement covering old functions, or a documented rollback floor
  while off challenges/games exist. Application validation in a new function
  cannot protect a rolled-back one. Preserve the immutable choice; do not claim
  old functions refuse writes that they actually accept.

### Move state machine and lifecycle

Keep **queued locally**, **submitted/saving**, **unconfirmed**, and **confirmed**
distinct. No move request exists during the five-second local hold. At most one
queued action. Freeze further board moves until Undo or submission. Undo restores
the confirmed board and usable focus, and permits another choice.

- Count from a complete legal action: after choosing a promotion piece; explicit
  Chess960 castling remains explicit. Cover captures, en passant and both castles.
- Use an absolute deadline and a single guarded send transition, not a chain of
  ticks that can race with Undo or Send now. Accessible status must not announce
  every second. Reduced motion requires no animated timer.
- Do not show a provisional mate/draw as a finished game or enable rematch/delete
  before server acceptance. Local position preview is not the saved move history.
- Cancel queued moves on route departure, Back/Forward, reload, pagehide,
  visibility becoming hidden, logout or session change. Returning/frozen pages
  must never send the cancelled move. Closing is best effort in the browser;
  there was no server-side scheduled action. Never use sendBeacon/unload to send.
- Owner decision: after cancellation from hiding/leaving, on return show a notice
  naming the move, retained until explicitly dismissed: “Your move Qd4 was not
  sent because you left the page before it was sent.” Say “It is still your turn”
  only if current server state confirms it. Do not silently lose the move or
  reconstruct/resubmit it. Keep the notice scoped to its original game/account,
  survive ordinary route return, and prevent it leaking into another session.
  #191 specifies and tests minimal notice-only persistence and reload/abrupt-close
  limits; never persist a queued action or credential for recovery.
- At the send boundary recheck current page, credential/session, visibility,
  confirmed game revision and queued-action identity. New authoritative state
  cancels the queue with explanation; identical-revision polling and statement
  updates do not reset the timer. Never silently rebase an unsent move.
- Submission removes Undo immediately. After that, retain today’s same-ID retry,
  uncertain-response settlement and stale-revision handling. Leaving cannot
  promise cancellation of a request already sent. A late response is scoped to
  its original game/session. Resignation cancels a local queued move first, then
  uses its existing confirmation and immediate request, not the move countdown.

The five seconds are a foreground convenience, not guaranteed by wall-clock
scheduling while a browser is suspended. Suspension/hidden-page recovery cancels
rather than sending late. Disclose this in help and tests.

## As built in #188

The backend, on the contract of [decision 0005](decisions/0005-game-statements.md): proposal
and revision on the issue, approved by the owner on 2026-12-23 with two clarifications, both
recorded there (how an exact repeat is recognised from the row, and reused-ID detection limited
to the latest request; the visible Arabic and Syriac number signs kept, and what `error.at`
counts).

- One table, `game_statements`, and two triggers; no existing table or row changes. Reads are
  opt-in (`?statements=1` on the game read), so every released site is answered as before.
- Publish and clear always carry the version edited. Latest-write repeats are duplicates, also
  after the game has ended; anything older is stale with the current state and is never
  restored; an empty clear is refused without a new version.
- After the end: no publishing, the author may clear.
- Locks: player, game, own seat. Tested with two connections in both orders against a move, a
  resignation, a finished game's deletion, the author's and another player's profile deletion,
  the author's second device and another author; plus two game deletions over the same players
  and a mixed burst, for acquisition order.
- Statements add no rollback floor: the previous function (`a5faad9`) is rehearsed over
  populated statements, deleting a game and a profile, and then rolled forward.
- The released v0.9.0 site and backend are now part of the mixed-version tooling
  (`tests/previous-release.ts`, `e2e-legacy/v0.9.0`), beside v0.6.0 and v0.8.0.

Limits recorded with it are in the decision's section 7 and in
[deployment.md](deployment.md#statements-backend-188-order-and-rollback). Not in #188: any
screen; the profile-deletion sentence about statements (the site's, #189).

### Deployed (#188)

Merged from the owner's account on 2026-12-24 at 10:58 UTC as `687a0c8`, after Codex's approval
of `d30f7c3`; CI on that commit passed on real Supabase at the first attempt. Reported on the
owner's behalf: backups `20261224T110208Z-schema.sql` (36,621 bytes) and `-data.sql` (350,107
bytes), a first deploy attempt that stopped at the CLI's check for the function's secret
before any change, a read-only check that then confirmed the secret existed, a retry that
succeeded, the migration applied, backend `687a0c8` with `statements: true` and legacy starts refused; and
that the owner played moves in two existing chess games with a friend and everything looked
good. Read at 11:07 UTC, changing nothing: `/health` `687a0c8`, ok, pooled; `/contract` as
reported; footer "v0.9.0 · Build 687a0c8". Why the CLI's check failed the first time remains unexplained. The
full record is in [deployment.md](deployment.md#deployed-versions). No new rollback floor.

## Delivery and verification

Baseline is released v0.9.0: tag/site release `eae2510`, release-record merge
`e9c44bf`, backend `a5faad9`. This baseline records actual prior observations;
read live state again when making a deployment record. Do not infer the deployed
footer from local HEAD. No production data mutation belongs to this plan.

For each backend issue: propose contract and compatibility first, then implement
and test. Rehearse any migration on representative existing Chess, Chess960,
Yatzy and Word duel records in a rolled-back transaction. Owner backs up and
applies migration before function. Verify health, capability, legacy starts still
refused and an existing game; only then merge the dependent capability-gated UI.
State proven rollback floors/limitations, including profile-deletion behavior.
Do not change production cutover settings or hosting configuration.

Maintain real-stack check/backend/e2e CI and existing v0.6/v0.8 compatibility
coverage. Add the released v0.9.0 site/backend pair where affected by statements
and chess options; reuse the release-aware tooling rather than substitute mocks
for old-client claims. Stand-in results are supplementary. Do not expand #116’s
retry policy or hide flakes. Documentation-only plan edits do not require a full
local backend/browser run.

Evidence required in the feature issues:

- Real API access, stale edits, concurrent authors, safe retries, deletion races
  and unchanged game revision/order/private duel progress for statements.
- Browser editor focus must not trigger Word duel guesses or game keyboard
  shortcuts; polling must not reset dice selection or word drafts.
- Deterministic countdown tests at the deadline, double clicks, navigation,
  session replacement, background/return, newer server state and voice polling.
- Real API browser journeys prove no move before send/after Undo and exactly one
  after Send now/deadline, including Chess960 castles, promotion, terminal move
  and unconfirmed submission recovery. Existing one-device play is unchanged.
- Desktop and 320 px visual/keyboard checks. The owner tries a real iPhone in
  Safari: countdown controls/focus remain reachable as the toolbar moves, and
  switching away does not later send the move and returning explains cancellation
until dismissed. No Safari claim from Chromium CI.

## As built in #189

The screen, on the contract of [decision 0005](decisions/0005-game-statements.md) and the
backend deployed as `687a0c8`. Site only: no migration, no function change.

- **Where.** A section "Voice at the table" in each shared game's own panel, in the same
  kind of disclosure as Moves and Game: after the board on the chess page, after the
  scorecard on the Yatzy page (never over its pinned turn bar), with the game's other
  sections on the Word duel page. It opens by itself when there is something to read and is
  the player's to open and close after that; its heading carries the count.
- **Capability.** Shown, and asked for, only while `GET /contract` says `statements: true`.
  Statements come with the game request every page already makes (`?statements=1`); no page
  polls a second time. On a backend that does not say so there is no area and no request
  names statements.
- **Reading.** Each author's current text under their name, the player's own as "You".
  Plain text: lines kept, nothing interpreted, long words broken, stacked marks cut at the
  statement's own edge. No time, no version, no edit of another's words. An unchanged poll
  redraws and announces nothing; a changed one updates the list, which is a polite live
  region. Nothing a player has selected, held or typed elsewhere on the page is touched.
- **Writing.** *Write a statement…* / *Replace my statement…* open an editor (up to three
  lines, a counter in code points as the server counts them). Nothing is sent while typing;
  *Publish* / *Replace* and *Clear my statement* send. A text the rules refuse is refused
  before sending, in the server's own sentences, and is not altered for the author. Enter in
  the editor is a new line; keys typed there are not the board's (tested at a Word duel).
- **After the game.** No writing; the author's *Clear my statement* stays.
- **The version edited.** An editor writes against the version of the player's statement it
  was opened on, not whatever a poll has shown since. A change made on another device
  meanwhile is therefore a conflict: the player is told it was not published and shown how
  it stands, the words stay in the editor, and a second press replaces that knowingly.
- **Lost and late answers.** An unanswered write is kept with its request and shown as
  "Couldn't confirm whether your statement was published/cleared", with *Try again* (the
  same request). It is kept by the session, not by the page: after leaving the game and
  coming back the warning and the original request are still there, nothing else can be
  written in its place, and the next read of the game settles it without sending: arrived,
  or something else stands, in which case it says that whether what was sent was ever shown
  cannot be told, until the player has read that. One press sends one request. A write
  answered after the player has left the game is finished all the same.
- **Answers out of order.** Every request that can bring statements back is numbered when it
  is made, and the two halves of an answer are judged separately. The player's own statement
  goes by its version, which only grows: a lower one is dropped with the whole answer, and a
  higher one is taken even from an earlier request (a clear begun before a poll and answered
  after it stands). What the others say goes by the order the requests were made in: from an
  earlier request than the one shown it is not taken. A read that was on its way when a clear
  was answered therefore cannot put the cleared text back on screen. This uses nothing about
  another author: no version, no time.
- **Memory only, and the session's.** The statements shown, an unanswered write, and the
  notice that nobody can tell whether a write was shown (also when a second sending is
  refused after the player has left the game) live in memory: not in storage, an address or
  a log, and gone on a reload. The notice stays until the player has read it. All of it is
  dropped when the browser's identity changes: at once in the tab that logs out or lets
  another player in, and through the `storage` event in the others. What is being typed is
  the page's alone and does not survive leaving the game.
- **Told to the player** ("About statements", the changelog, the profile-deletion dialog):
  no earlier versions kept, but loaded copies and backups; unverified email entry lets
  someone write as you; old tabs show none; a game's or a profile's deletion removes its
  statements.

Decisions made while building, for review:

- A disclosure rather than an always-open strip, so an empty table costs one line.
- *Clear my statement* asks no confirmation: it removes only the author's own text.
- The author's editor starts from their current text when replacing.
- On a finished game whose page no longer polls, statements are read when the page is
  opened or returned to, not every few seconds.
- The `at` position of a refused character is not shown; the sentence names the kind.

Known limits, recorded rather than hidden:

- Tested in Chromium at desktop and phone sizes only. Safari, Firefox, a real phone
  keyboard, a screen reader and right-to-left text have not been tried.
- Emoji and scripts are drawn with whatever fonts the device has.
- A statement area appears up to one poll (four seconds) after a page opens if the game was
  asked for before the backend's contract had answered; the area asks once itself to keep
  that short.

## As built in #190

The backend of the chess grace setting, on the contract in
[decision 0006](decisions/0006-chess-grace-setting.md) (proposed, revised and approved on the
issue). One migration and the function; **the site is unchanged**.

- **Stored** as `options.grace = false` on a challenge (no key for on; gone with a tombstone)
  and `games.move_grace` on a game, with `games.move_grace_fixed` saying it is settled for
  good (constant defaults true: no existing row rewritten). Not in the chess record.
- **Carried and kept by the database**, for every function version: transferred once when the
  challenge is linked to its game, which settles the game; a settled game never changes and
  never becomes unsettled, whatever later happens to the challenge; inherited, settled, by a
  rematch challenge and a rematch game. A challenge's link is never moved, and only taken
  away with the game itself. The
  index on `challenges (game_id)` is unique; the migration stops, changing nothing, if two
  challenges name one game. The finished-game guard is untouched, existing `rematch_of`
  exception included.
- **API:** optional boolean `moveGrace` on `POST /challenges` for chess types; explicit
  `moveGrace` on every chess-family challenge view, link preview, notice and game read;
  `moveGrace: true` in `/contract`. A rematch inherits; naming the other value is
  `409 rematch_setting_fixed`. Retries compare the stored choice; another choice under a used
  ID is `409 request_id_reused`; deleted-game and removed-recipient answers keep their order.
- **No server timing.** Nothing waits, expires or queues.

### What #191 must do with it

- **A missing `moveGrace` means unconfirmed, not on.** An earlier function's rematch of an off
  game is correctly off though its answer says nothing; its new start asked off is stored on
  though its answer says nothing either.
- No `moveGrace: true` in `/contract`: no chooser, no field sent, no hold.
- Hold a move only when the game read itself says `moveGrace: true`. A chess game read without
  the field is played with immediate sending, and neither setting is claimed for it.
- Asked for off and not echoed `false`: the challenge exists. Keep it visible, say the
  setting could not be confirmed and that the game may offer Undo before sending, offer to
  cancel. Never silently create another.
- Include the choice in the pending-intent comparison; a rematch request names no setting.

### Evidence

- `tests/backend/chess-grace.test.ts` (26, real stack): validation and views; the link
  preview signed out; notices; the game's setting on every read and to a v0.6.0-style client;
  no hold on the server; retry comparison including deleted-game and removed-recipient order;
  rematch inheritance from either player, chains, the refused other value, retries answered
  from the stored choice before and after the finished game is deleted, the direct "Play
  again", both players at once; and by direct SQL: challenge and game immutability, one-time
  transfer (fresh, after a move, finished), a second challenge refused, tombstoning, the
  finished-game guard's `rematch_of` exception with nothing else changed, profile deletion.
- `tests/backend/migrations/chess-move-grace.test.ts`: records made through `a5faad9` on the
  schema as it was; a doubly linked game stops the migration with nothing changed; applied, no
  existing row changed or moved (new column left out of the comparison); then `a5faad9` on the
  new schema accepts an off challenge, rematches an off game both ways, ignores the field on a
  rematch, plays, ends, deletes a game and a profile; the one loss (off sent to it for a new
  start) is shown; rolled forward, every challenge agrees with its game and every rematch with
  the game it follows.
- `e2e-legacy/v0.9.0/chess-grace.spec.ts`: the released v0.9.0 site reads and plays an off
  game, sends its move at once, accepts an off challenge unseen, and its rematch is off. The
  v0.6.0 and v0.8.0 journeys pass unchanged with the extra field in what they are sent.
- Five existing tests that compare today's function with an earlier one to the letter now
  leave `moveGrace` out of that comparison (`tests/backend/grace-kit.ts`), and say so.
- **Review of #197 at `20d8d93`, two findings, both fixed.** (1) By plain SQL the first
  challenge could be cancelled and unlinked from a game not yet moved in and another, with
  the other choice, linked: the transfer then turned the game. The game now remembers that it
  is settled (`move_grace_fixed`) and the link is protected; regressions unlink, tombstone by
  hand and delete the first challenge, then try to link another. (2) A retry of a Word duel
  rematch request naming `moveGrace` was answered `200`; it is now `400 bad_request` by the
  stored challenge's type, with "deleted" still first and recovery after the finished game's
  deletion unchanged.
- **Rollback floor:** none new. The rehearsal with `a5faad9` passed on real Supabase in CI on
  both reviewed heads and on `main@1b03274`; the floor stays `a5faad9`.

### Deployed (#190)

Merged from the owner's account on 2026-12-25 at 13:14 UTC as `1b03274`, from `2348804`; CI on
that commit passed on real Supabase at the first attempt. Codex approved `2348804`,
including the added `move_grace_fixed` column, in its review conversation with the owner
before the merge (reported to the implementer on 2026-12-26).
Reported on the owner's behalf: backups `20261225T160706Z-schema.sql` (38,615 bytes) and
`-data.sql` (357,112 bytes); a first attempt that stopped at the secret-check preflight, the
secret confirmed present, a retry that succeeded; the migration applied; backend `1b03274`
with `moveGrace` and `statements` true and legacy starts refused; and that the owner confirms
Voice works. A chess move after this deploy was not reported. Read at 16:10 UTC, changing
nothing: `/health` `1b03274`, ok, pooled; `/contract` as reported; footer "v0.9.0 · Build
1b03274". The preflight has now stopped the first attempt of two deploys in a row with the
secret present; the cause is unexplained. The full record is in
[deployment.md](deployment.md#deployed-versions).

### Tried live (#189)

Merged from the owner's account on 2026-12-24 at 22:23 UTC as `b5d4cbe`. On 2026-12-25 the
owner reported that his first live try of Voice at the table worked. Which actions (publish,
replace, clear, reading a friend's statement) and which device were not reported.

## As built in #191

The site's half of Undo before sending, on the backend of #190 (deployed, `1b03274`). Site
only: no migration, no function change.

- **The choice.** Start a game offers "Undo before sending" for Chess and Fischer Random,
  checked, only where `/contract` says `moveGrace: true` and games start by challenge.
  Without that there is no choice and no field is sent. The choice is part of the pending
  start (`sameIntent`): another choice is another request, and an unconfirmed start is only
  ever retried as it was asked. It is shown on every chess challenge (to answer, waiting,
  rematch) and on a challenge link before any sign-in, and under Game at the table.
- **Unconfirmed.** A start that asked for a choice and got an answer that does not say the
  same is shown as sent, with the doubt said in words and "Cancel this challenge" offered.
  Nothing is made again. A game read without `moveGrace` is played with moves sent at once
  and the table claims neither setting.
- **The hold** (`src/shared/moveHold.ts`). A move made where the game read says
  `moveGrace: true` is held on the page: drawn on the board as "not sent yet", named in the
  status line once, with the seconds and Undo / Send now right under the board. One move at
  most. It leaves the hold through one function (`take`), used by Undo, Send now, the
  deadline and every cancellation, so none of them can act twice or after another. The
  deadline is an absolute time; the request ID is made only when the move is sent.
- **The send boundary** rechecks, for the move actually taken: the page is still there, the
  browser is still this player's, the page is visible, the confirmed revision is the one the
  move was made on, and the timer is not more than two seconds late (a suspended page). Any
  of these failing gives the move up instead.
- **Given up, never sent:** hidden, `pagehide`, `freeze`, leaving the game's page (also Back
  and Forward), another game, a reload, logout or another player in this or another tab, a
  newer revision from the server (a poll, a refusal, the game gone), and resigning with a
  move still held. The same revision again, an older one arriving late, and statements do not
  touch the countdown. Nothing is ever sent from `unload` or by `sendBeacon`.
- **Once sent** there is no Undo. Retry with the same request, unconfirmed settlement and
  stale-revision handling are the page's existing ones, unchanged; a retry is not held.
- **Provisional end.** A mating or drawing move held is a preview: the status, the plates,
  the move list, Review, Play again and Delete all follow the confirmed game.
- **The notice** (`src/shared/unsentMove.ts`). "Your move Qd4 was not sent because you left
  the page before it was sent." stays until OK is pressed; "It is still your turn." is added
  only when a reading of the game *begun* after the move was given up shows it (a poll that
  was already on its way answers from before, whenever it arrives). It is kept in the tab's
  session storage, for the game and the session it belongs to, and holds the move's name,
  the reason and the time: never the action, a request ID or a credential.
  - *Session, not player.* The note carries a 32-bit fingerprint of the session's credential
    and is read only against the credential the browser holds now. A logout, another player,
    or the same player signed in again ends it, in this tab (at once) and in another (on the
    `storage` event); a tab that heard nothing, because it was reloading, still shows
    nothing, since every reading checks. The credential cannot be recovered from the
    fingerprint and is never written to session storage.
  - *Reload:* `pagehide` runs, so the notice is there after the reload.
  - *No event at all* (a crash, a discarded tab): a note is written the moment a move starts
    waiting and removed when it is sent or undone, so a tab the browser restores says "the
    page was closed or reloaded before it was sent".
  - *Limit:* a tab closed for good, or a browser that does not restore session storage,
    shows nothing afterwards. Nothing was sent, and nothing is lost on the server.
- **Keyboard, touch, motion.** Undo and Send now follow the board in the tab order, at least
  44 px tall. Undo puts focus on the square the piece came from; Send now, and a deadline
  that fires while focus is on a button, put it on the move's square. The per-second number
  is hidden from assistive technology; the status line says it once. With reduced motion
  there is no moving bar. The bar is in the page's flow under the board (never fixed or
  sticky), so it covers no control and does not move with a phone's toolbar; checked at
  320 px.
- **One-device play** is unchanged.

### Evidence, and what it does not show

- Unit and component, with the clock controlled: `moveHold.test.tsx` (17: timing, every
  order of Undo / Send now / deadline in one turn of the event loop, stale buttons, each way
  of leaving, a late timer, each boundary check), `unsentMove.test.tsx` (6),
  `SharedGamePage.hold.test.tsx` (24: capture, en passant, both castles, promotion, Fischer
  Random castles, a mating move, off and unconfirmed games, leaving and returning, reload and
  a dead page, session change, a changed and a deleted game, identical polls, lost answer,
  resignation), and the form, requests, challenges and links.
- Browser journeys against the real API, desktop and phone
  (`e2e/undo-before-sending.spec.ts`): the other player's own read is the witness that
  nothing is sent before the deadline, after Undo or after leaving, and exactly one move
  after the deadline or Send now; castle, promotion, mate and a lost answer; 320 px.
- Journeys written before this turn the choice off where they start games in the form, and
  say so in the fixture; they are about other things.
- **Review of #199 at `ddf805c`, two findings, both fixed.** (1) Notices were kept for the
  player, so they outlived the session: the same player signing in again, or a logout in
  another tab, left them. They now belong to the session, as above. (2) "Still your turn"
  went by when a reading arrived, so a poll asked for before the move was given up could
  trigger it; it now goes by when the reading was asked for. Regressions for both.
- **Not shown by any of this:** real Safari on an iPhone (toolbar movement, app switching,
  a locked phone, `pagehide` on a real reload). Chromium's hidden state is simulated by an
  event in the journeys. The owner's iPhone trial is the acceptance gate for exactly that.

### Published and accepted (#191)

Merged on the owner's word on 2026-12-26 at 23:23 UTC as `dd5797b`, from `67489b4`: the
head Codex approved (`b9b3ac3`) rebased onto `main` after #198, with no difference in code
or tests. Codex explicitly re-reviewed and approved the rebased head `67489b4` in its
conversation with the owner, confirming unchanged application and test code and green CI. CI on
`main@dd5797b` passed on real Supabase at the first attempt. Read at 23:27 UTC, changing
nothing: footer "v0.9.0 · Build dd5797b", contract unchanged.

**The owner's iPhone trial, reported on 2026-12-28, passed.** iPhone 14 Plus, iOS 27.2.1,
Safari: a move sent after the 5 seconds, Undo, Send now, and leaving or locking the phone
with a move waiting and then seeing the notice all worked; the countdown and its buttons
stayed visible and uncovered as Safari's toolbar moved. Nothing odd was reported. Not
reported: the game type, whether the game was new or existing, and the turned-off choice.
With this the acceptance gate for #191 is met. The full record is in
[deployment.md](deployment.md#deployed-versions).

## Integrated result (#192, prepared 2026-12-29)

Delivered in order: the plan (PR #193), the statements backend #188 (PR #194, deployment
record #195), Voice at the table #189 (PR #196), the chess grace setting's backend #190
(PR #197, deployment record #198) and Undo before sending #191 (PR #199, publication and
acceptance record #200). As-built notes for each are above and in decisions
[0005](decisions/0005-game-statements.md) and [0006](decisions/0006-chess-grace-setting.md).

**What runs live (read 2026-12-29 at 11:07 UTC, changing nothing):** the site footer reads
"v0.9.0 · Build 725ef9a"; `/health` reports backend `1b03274`, ok, pooled; `/contract`
reports level 3 with challenges, Yatzy resignation, profile deletion, `logout`, `wordDuel`,
`statements` and `moveGrace`, and `legacyStarts: "refused"`. `725ef9a` is `main` and the
commit this release is prepared from. The footer shows v0.10.0 once the release PR is merged
and built.

**The release deploys nothing.** Everything in v0.10.0 is already live under the v0.9.0
number. `git diff 1b03274..725ef9a -- supabase` is empty: the function, the shared rules and
the migrations are the ones deployed on 2026-12-25. The preparation changes the version in
`package.json` and the lockfile, the changelog and these records. No production data was
written by any check, and no real player or game was used for testing.

| Step | Site | Backend | Migration | Backup, as reported |
| --- | --- | --- | --- | --- |
| Statements backend (#188), 2026-12-24 | `687a0c8`, nothing shown | `687a0c8` | `20261224120000_game_statements.sql` | `20261224T110208Z-schema.sql` (36,621 bytes), `-data.sql` (350,107 bytes) |
| Voice at the table (#189), 2026-12-24 | `b5d4cbe` | unchanged | none | none belongs to it |
| Chess grace setting backend (#190), 2026-12-25 | `1b03274`, no choice shown | `1b03274` | `20261225120000_chess_move_grace.sql` | `20261225T160706Z-schema.sql` (38,615 bytes), `-data.sql` (357,112 bytes) |
| Undo before sending (#191), 2026-12-26 | `dd5797b` | unchanged | none | none belongs to it |

Both backend steps were backend-first: migration and function deployed and verified before
the site that uses them was merged. Each first deploy attempt stopped at the CLI's
secret-check preflight with the secret present, and the retry succeeded; why is unexplained.
The backups are on the owner's computer; their names and sizes are as reported, and their
contents were not opened.

**Rollback, and what it cannot do.**

- **No new floor.** The backend can still go back as far as `a5faad9` (the first that knows
  Word duels), with both migrations left in place.
  - *Statements:* an earlier function shows and writes none; they stay stored, and deleting
    a game or a profile through the earlier function still removes them, because the
    database does that. Rehearsed with `a5faad9`.
  - *The grace setting:* an earlier function knows nothing of it and need not. The database
    gives a game its challenge's setting once, gives a rematch its finished game's, and
    refuses every later change. Rehearsed with `a5faad9`: accepting an "off" challenge, both
    kinds of rematch, play, end, deletion of a game and of a profile.
  - **The one thing an earlier function gets wrong:** sent "off" for a new start (only a tab
    that learned the setting before the rollback would send it), it makes the challenge "on"
    and does not say so. The database cannot see a field the function drops. The site
    therefore treats a missing setting as unconfirmed: the challenge is kept visible, the
    doubt is said and cancelling is offered. While the function is rolled back no site holds
    a move at all.
- The migrations are not reversed: statements would be lost, and "off" games would lose
  their setting.
- The site can go back to any earlier build. Such a site shows no statements, offers no
  choice and sends every move at once; statements and settings are untouched and reappear
  with a site that knows them. A move waiting in an open tab is on that page only.
- The older limits are unchanged: challenge-only starts since 2026-12-14, contract level 3
  with profile deletion since `4317032`, Word duels since `a5faad9`.

### What the checks cover

Real-Supabase CI on `main@725ef9a`,
[run 52503753457](https://github.com/Aha43/FriendlyGames/actions/runs/52503753457), first
attempt: check 1301 unit and component tests with lint, types and build; backend 413 and
migration rehearsal 25; browser journeys 194 on desktop and phone (Chromium), none flaky;
the real v0.6.0, v0.8.0 and v0.9.0 sites against this backend 9; no unexpected backend error
in either runtime log, and no retired-worker repeat in this run.

All on disposable data:

- **Statements (#188, #189).** Against the API: text rules (control, direction and
  invisible characters refused by kind and position; ZWJ, ZWNJ, flags and Arabic and Syriac
  number signs kept; line endings, NFC, trimming, 280 characters, two line breaks); the
  write decision table with an expected version on every publish and clear, exact retries
  recognised and a reused ID refused; clearing by the author after the end and nothing new
  then; roster and saved-record validation before any write; cleanup with a deleted game
  and a deleted profile by the database; races between two writes, a write and a
  resignation, and a write and a profile deletion. In the browser, two players: publish,
  replace and clear seen by the other; a three-player Yatzy table; a Word duel whose typing
  is not disturbed; a replacement made from the version the editor opened on, so a change
  elsewhere is a conflict and not an overwrite; a late older read that does not bring
  cleared text back; a write whose answer is lost, kept across leaving and returning and
  settled as arrived or "can't be told"; nothing kept across a session change.
- **The grace setting (#190).** Against the API and by direct SQL: default on, off stored
  only for the two chess types, shown on challenges, signed-out link previews, notices and
  games; one-time transfer to the game; a settled game that never changes or reopens,
  fresh, after a move and finished; a challenge's link that cannot be moved or removed while
  its game lives; rematch inheritance from either player, chains, the refused other value;
  retries answered from the stored choice, also after the finished game is deleted;
  deleted-game and removed-recipient order kept; the finished-game guard unchanged.
- **Undo before sending (#191).** With a controlled clock: nothing sent before five seconds
  and exactly one request after; every order of Undo, Send now and the deadline in one turn
  of the event loop; each way of leaving; a late timer; each check at the send boundary;
  capture, en passant, both castles, promotion, Fischer Random castles and a mating move;
  off and unconfirmed games; the notice and its session. In the browser against the real
  API, on desktop and phone, with the other player's own read as witness: zero moves during
  the hold, after Undo and after leaving by link, Back, reload and a hidden page; one move
  after the deadline and after Send now; a castle, a promotion, a mate that is not a
  finished game until saved, and a lost answer retried as the same request; 320 px with
  reduced motion.
- **Still intact:** chess, Fischer Random, Yatzy and Word duel play, resignation and
  rematch; friend invitations and challenges; profile deletion and Log out; finished-game
  deletion; one-device chess; launch, deep links, navigation and the seasons. No earlier
  journey was removed. Changed: the start-form fixture turns the Undo choice off for
  journeys that are about other things; one keyboard journey keeps the default and its
  expected summary; the statements journeys make their chess games "off". Journeys that
  make chess games by the older direct route play "on" games and are five seconds slower a
  move.
- **Earlier sites against this backend** (9 journeys). The real v0.6.0 site (5) and v0.8.0
  site (2), unchanged: they are sent one more field with chess games and ignore it. The
  real v0.9.0 site (2): at a game with statements it shows none and its moves, guesses and
  deletions work; at an "off" chess game it sends at once, accepts an "off" challenge
  without being shown the setting, and its rematch is "off" all the same.
- **Today's site against an earlier backend.** In the migration rehearsals the real
  `a5faad9` function runs on today's schema (above). In the browser only the contract answer
  is stubbed: no statements area, no Undo choice. There is no browser run of today's site
  against a whole earlier backend.

**Stand-in runs** (this workspace cannot run real Supabase; supplementary only) on the code
of `main@725ef9a`: backend 411 passed with 2 skipped (the two that need the Edge runtime),
migration rehearsals 25, earlier sites 9, browser journeys 194 with none failed or flaky.

**CI through the sprint.** 30 CI runs from the plan PR on, on `main` and on pull
requests. 24 ended green at their first attempt. The other six, all disclosed where they
happened:

| Run | Head | What happened |
| --- | --- | --- |
| [51337998576](https://github.com/Aha43/FriendlyGames/actions/runs/51337998576) | `a3d383f`, plan PR #193 | Attempt 1: the backend job's process crashed, "Bus error (core dumped)". Re-run unchanged, attempt 2 passed. Who asked for the re-run was not reported to the implementer. **Cause not established; #116 evidence.** |
| [51461402697](https://github.com/Aha43/FriendlyGames/actions/runs/51461402697) | `c13ae38`, #194 | Failed, and rightly: an older migration rehearsal could not drop a function the new statements trigger depends on. The implementer had run only the new rehearsal locally. Fixed in `aa1eb52`. |
| [51465340082](https://github.com/Aha43/FriendlyGames/actions/runs/51465340082) | `aa1eb52`, #194 | Attempt 1: the browser job could not start (Docker networking on the runner) and one backend request was answered 503, "connection aborted". The owner asked for the two failed jobs to be re-run, unchanged; attempt 2 passed. Cause not confirmed. |
| [51677708566](https://github.com/Aha43/FriendlyGames/actions/runs/51677708566) | `de91864`, `main` | Cancelled by GitHub when `b5d4cbe` was pushed seconds later; `b5d4cbe` contains it and passed. |
| [51821662642](https://github.com/Aha43/FriendlyGames/actions/runs/51821662642) | `f50244e`, #199 | Failed twice over. Browser: a new journey waited 15 s for a 15 s rematch poll (the implementer's test; fixed). Backend: the process crashed, "Bus error (core dumped)", and 377 of 413 tests then failed on 502/503. The PR changed no backend file. **Not re-run**; the next head's backend job passed. **Cause not established; #116 evidence.** |
| [51823748086](https://github.com/Aha43/FriendlyGames/actions/runs/51823748086) | `c0b6172`, #199 | Failed: an earlier-site journey used a fixture that now turned off a choice the released v0.8.0 form does not have. The implementer had not run those journeys locally after changing the fixture. Fixed in `ddf805c`. |

Separately from those:

- **Bus errors: two**, both in the backend job on pull requests, neither on `main`. They are
  the same kind as in Sprint 11. Their cause is still not established; #116 stays open and
  untouched.
- **Retired-worker repeats: nine, in seven runs.** A request the local runtime refused
  because "its worker had retired" was repeated once and then passed: the behaviour
  introduced for #130. Counted, not explained further, and not the same thing as the bus
  errors.
- **Flaky browser journeys: two runs** (`a05169a` and `574a08a`, the latter documentation
  only), the same journey both times: a Word duel journey from Sprint 12 typed before the
  board took keys, lost its first letters and passed on Playwright's retry. The journey now
  waits for the letter buttons (`4a769b2`), and a second journey with the same haste was
  fixed the same way (`f4db398`). No flaky journey in any run since. **Not established:**
  why keys pressed right after the board first appears can be lost, and whether a player
  can lose first letters the same way. The owner's v0.9.0 trial noted unexplained friction
  with focus; no link between the two is shown. It may deserve its own issue.

**Review findings in the sprint,** each fixed before merge and kept as a regression test:
#194, statement writes skipping roster and saved-record validation; #196, a replacement
sent against the latest polled version, a late read restoring cleared text, navigation
dropping an unanswered write, then a write's late answer dropped after a later-made poll
and a late retry refusal losing its notice; #197, a game's setting changeable before its
first move by unlinking and replacing the challenge, and Word duel rematch retries not
validated; #199, notices outliving their session, and "still your turn" resting on an old
read. Two contracts (statements, the grace setting) were reviewed and revised before any
code.

### Owner's trials

Recorded exactly as reported; the friend he played with is not named here.

- **2026-12-24, after the #188 backend deploy:** he took his turn in two existing chess
  games with a friend and reported that everything looked right. No statement could be
  written from the site then.
- **2026-12-25, Voice at the table (#189) on the live site:** "First time tried voice,
  works perfect." Which actions and which device were not reported.
- **2026-12-25, after the #190 backend deploy:** reported that Voice works. A chess move
  after that deploy was not reported.
- **2026-12-28, Undo before sending (#191), the acceptance gate:** iPhone 14 Plus,
  iOS 27.2.1, Safari. All worked: a move sent after the 5 seconds; Undo; Send now; leaving
  or locking the phone with a move waiting, then seeing the notice; the countdown and its
  two buttons stayed visible and uncovered as Safari's toolbar moved. Nothing odd was
  reported.

**"Voice works" is not the detailed check the sprint asked for.** These live gates from
#192 are **not reported**, and so not recorded as done:

- a statement replaced and cleared, each seen by the other player's browser;
- a statement at a multiplayer Yatzy table;
- no interference with typing in a Word duel;
- the author clearing a statement after the game has ended;
- Undo and Send now in Fischer Random specifically (the game type of the iPhone trial was
  not reported);
- a challenge with the setting off, accepted and played;
- an existing game still correct after the Undo screen was published (the trial may have
  been in one; it was not said);
- on the iPhone, which of "switched app or tab" and "locked the phone" was tried: they were
  reported together as one item;
- whether disposable players were used.

Each is covered by automated tests in Chromium against the real API. None of that is a
person's report from the live site.

### Limits

The known limitations of the release are in the [changelog](../CHANGELOG.md). In short:
statements have no history in the app, but open pages, copies and backups may still hold
replaced text; an unverified email lets someone write as another; a sent move is final; a
waiting move is cancelled, not sent, by leaving, hiding or suspending the page, and a
closed tab may leave no notice; the five seconds are the moving device's courtesy, which a
browser on an older site bypasses; a lost statement write that was replaced may be
unknowable; no screen reader or other assistive technology was tried; browser tests are
Chromium only.

**Not done by this preparation:** no tag, no GitHub release, no deploy, no cutover, no
milestone closed. Those are the owner's. #11 and #116 are untouched.

## Released as v0.10.0 (2026-12-29)

Recorded after the fact, from git, GitHub, the live site and what Codex confirmed in
review; nothing here was done by the implementer.

- **Review and merge.** The release PR #201 had one head, `0b741d4`. Codex explicitly
  approved it at that head and then merged it on the owner's instruction as `5d6640d`
  (both as Codex confirmed from its conversation with the owner in its review of #202;
  neither is on GitHub as a review or comment). GitHub shows the merge from the owner's
  account on 2026-12-29 at 12:49:54 UTC.
- **Tag and release.** Annotated tag `v0.10.0` on `5d6640d`, made at 13:23:38 UTC with the
  message "v0.10.0 — A voice at the table"; GitHub release of the same name published at
  13:23:41 UTC from the owner's account, the latest release, not a draft or prerelease,
  with notes equal to the changelog section. The owner ran `make release`: his terminal
  output, pasted to Codex, confirms that it tagged and published v0.10.0 at `5d6640d` with
  the backend healthy at `1b03274` (as Codex confirmed in its review of #202; not seen by
  the implementer and not quoted).
- **CI on `main@5d6640d`.** [Run 52524212501](https://github.com/Aha43/FriendlyGames/actions/runs/52524212501)
  passed on real Supabase at the first attempt: 1301 unit, 413 backend and 25 migration
  rehearsals, 194 browser journeys and 9 with the v0.6.0, v0.8.0 and v0.9.0 sites; none
  flaky, 0 unexpected backend errors, no bus error. The backend job logged one single
  repeat after "worker had retired", the tenth of the sprint, in the eighth run.
- **Live, read at 13:25:23 UTC, changing nothing.** Footer "v0.10.0 · Build 5d6640d";
  backend `1b03274`, ok, pooled; contract level 3 with `statements` and `moveGrace` true and
  legacy starts refused. No backend deploy, migration, backup or cutover was part of the
  release.
- **Acceptance.** The owner accepted and published the release with the live checks listed
  under "Owner's trials" above still unreported. They stay unreported: none is recorded as
  done, and the automated coverage named there is not a person's report from the live
  site.
- **Still open, and the owner's:** the v0.10.0 milestone; #11 and #116, untouched.

## Release gates and exclusions

#192 collects actual owner observations: statements across two browsers and a
multiplayer table, Word duel editor isolation; Undo/Send now in both chess types;
a challenge with grace off; an existing game still correct; iPhone Safari trial.
Disposable players/games only when the owner explicitly runs live tests. Missing
observations stay explicit. Owner acceptance is separate from automated checks.

Known limits in help/release notes: email entry still verifies no ownership, so
anyone knowing a player’s email can also publish under their name. Old clients
see no statements or setting and accept without displaying the choice; they send
moves immediately. A local queued move is cancelled on hiding/leaving, with the
return notice; after submission it is final. Replaced statement delivery may be
unknowable; clearing does not recall loaded copies/backups. No new authentication
or guarantee of private conversation is implied.

Only #192 bumps package/lock, prepares the dated v0.10.0 notes and integrated
result. Owner authorizes release merge and runs make release. A reviewed follow-up
records tag, GitHub release, deployed commits and CI timing. This plan does not
close any historical milestone, #11 or #116.

Out of scope: audio, chat transcripts, editing other players’ statements, global
messaging, takeback negotiation, undoing submitted moves, server timers, clocks,
one-device enhancements, chess colours, Maxi Yatzy, new games, authentication,
notifications and repairs of live games. The road to 1.0 remains separately
accepted; this minor release is not a promise of broader readiness.

## Handover for Claude

Review this plan and #187–#192 against main before implementation, especially
statement retry metadata without text history, lifecycle lock order, challenge
option compatibility/rollback, and the pre-send state boundary. Post findings on
the plan PR. No implementation until the plan is reviewed and owner-merged.
Then start #188 from updated main with a contract proposal; wait for Codex’s
contract review before coding. Stop after each issue’s PR. No automatic merge,
backend deploy, tag, cutover change or milestone closure.

## Plan review incorporated (2026-12-23)

Claude reviewed a3d383f on PR #193 (comment 7993901737). The owner accepted both
product recommendations: cancellation when hidden with a persistent named notice
on return, and author Clear after finish. Findings 3–7 are reflected above and in
#188–#192: database deletion protection, stale retry uncertainty, capability and
rollback policy, exact text validation and release disclosures.

CI on a3d383f, run 51337998576 attempt 1: check and browser jobs passed; backend
failed after a runtime “Bus error (core dumped)” and sustained 502/503 responses.
The cause is not established; keep it associated with #116, distinct from the
known retired-worker refusal. The owner authorized rerunning only that backend
job unchanged. Attempt 2 passed the backend tests and log checker; check/browser
jobs were not rerun. This revised head’s CI is separate and not claimed green from
that result. No job, assertion or retry policy is weakened by this documentation
change.
