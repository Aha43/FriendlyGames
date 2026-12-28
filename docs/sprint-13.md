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
