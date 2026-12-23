# Sprint 12 — Word duel with friends

[v0.9.0](https://github.com/Aha43/FriendlyGames/milestone/13), proposed 2026-12-19
under [#173](https://github.com/Aha43/FriendlyGames/issues/173). The owner selected
head-to-head word guessing and Log out after the released v0.8.0. Claude reviews
this plan against the code; owner approval of its merge precedes implementation.
No version bump, application change, backend deploy or release belongs to this plan.

## Ordered work

| Order | Issue | Result / gate |
| --- | --- | --- |
| Plan | [#173](https://github.com/Aha43/FriendlyGames/issues/173) | This plan, Claude review, owner merge. |
| 1 | [#174](https://github.com/Aha43/FriendlyGames/issues/174) | Revoke this browser's credential, clear private state and enter another player; owner backend deploy before enabling. |
| 2 | [#175](https://github.com/Aha43/FriendlyGames/issues/175) | Deterministic rules, private saved-record/API contract and migration proof. Codex contract review before #176. |
| 3 | [#176](https://github.com/Aha43/FriendlyGames/issues/176) | Backend, caller-specific views, independent actions and lifecycle integration. Owner deploy/verify before #177 merges. |
| 4 | [#177](https://github.com/Aha43/FriendlyGames/issues/177) | Family choice, challenge, word setup, guessing, results and management on desktop/phone. |
| 5 | [#178](https://github.com/Aha43/FriendlyGames/issues/178) | Integrated qualification, owner observations, release preparation and reviewed publication record. |

One issue/branch/PR at a time. Claude implements/tests and stops; Codex reviews the
current commit; the owner decides merges, deployments and release acceptance.
Issue acceptance criteria are the detailed contract. Implementation discoveries
that change these rules come back for review rather than being silently adopted.

## Selected game

Working product name **Word duel**. It uses familiar letter clues with a word
chosen by a human opponent, not a daily puzzle. This sprint implements one variant:
both players set a word and both try to solve the other's. Setter-and-guesser can
reuse the rules and presentation later; do not implement or list that variant now.

- Two players. Use today's challenge acceptance, by known/connected friend or
  email/link. Both accept before a game exists; the new game starts in word setup.
- Language is selected before sending the challenge and immutable within it/game:
  **Norwegian** or **English**. Proposed initial UI default: Norwegian. Language is
  an option of one stored game type, not two engines or a new top-level tab.
- Each privately enters a five-letter word for the other, reviews its canonical
  spelling, then explicitly locks it. No change after locking. No guessing until
  both words are locked. A typo has no automatic repair: leave setup or resign
  according to the phase rule below, then make a new game.
- No dictionary check of secrets or guesses. Explain the trust rule: agree on
  ordinary words. Servers enforce format, not whether the string is a real word.
- Trim surrounding whitespace, Unicode NFC, case-insensitive comparison. English:
  A–Z. Norwegian: A–Z plus Æ, Ø, Å. Exactly five letters; no punctuation, digits,
  inner spaces or other letters. Validate normalized input by code point against
  explicit upper/lower alphabets and use a fixed case mapping for those 29 letters;
  do not let generic case conversion admit expansions such as ß or İ. Do not
  transliterate. Reject invalid input without spending an attempt. Accents other
  than Norwegian Å are not admitted.
- Six guesses each, independently and asynchronously, with no timer, expiry or
  speed advantage. Each accepted submission consumes one attempt, even if a player
  repeats a previous guess with a new request ID; retrying the same request does not.
- Clues: exact letter/place first, then present elsewhere only as many times as the
  remaining target contains it, otherwise absent. Repeated letters are essential.
- One solver beats a non-solver. If both solve, fewer guesses wins. Equal successful
  guess counts or both exhausting six is a draw. A solved/exhausted player waits;
  do not finish a duel before both are done just because a winner seems inevitable.
- Before completion each sees their own guesses/clues and the word they set, but
  never the word they are solving, the other board or the other's attempt count.
  The other player's broad choosing/playing/finished status is visible; solved and
  exhausted are indistinguishable in that status. After both
  finish, show both words, both full boards and the result.
- **Owner decision after review:** before both words lock, either participant can
  leave without a win/loss. This is a terminal no-result duel, separately labelled
  in Finished and eligible for the usual participant deletion; it is not a draw
  or a rated loss. No guesses exist, and no secret words are revealed to the other
  player when setup ends. They may rematch through a fresh challenge.
- After both words lock, resignation is a forfeit, even after finishing one's own
  board: opponent wins, game ends and the final reveal is allowed. Profile deletion
  follows the same phase rule (no result in setup, forfeit after both lock), with
  anonymous shared history. Locking the second word versus leaving/deleting is
  serialized under the game lock; re-check the phase and any changed deletion
  impact before committing. Finished games are immutable.

These are the planning defaults for Claude to review; the owner has chosen the
head-to-head scope and both languages without dictionaries. Any requested rule
change is a product decision, not a reason to extend scope unnoticed.

## Log out first

Place Log out in **your own player-details dialog**, distinct from Delete profile.
Return to the main email-entry screen, leaving no private game/link in the address.
The next player enters their email and reaches their own Your games. No quick-switch
account list is needed.

Forget this browser's identity/credential and stored account links, private cached
views, typed emails, request coordinator, fresh links and drafts; reset lobby state.
Keep one-device Chess/Chess960 saves and public settings. Invalidate the session
before clearing it. Late successes, 401s, contract reads, polling, link writes and
navigation must not affect a signed-out or later session, including the same player
signing back in. Cover other same-origin tabs and storage failure honestly.

**Owner decision after review:** Log out revokes only the credential used by this
browser's request on the server; other browser credentials are untouched. #174 owns
the small endpoint and capability gate as well as the UI. A stale tab using that
credential can no longer start an authenticated request after revocation commits.
Requests already authorized/in flight may still finish: no retroactive cancellation
claim. Repeated revocation is safe and cannot revoke another credential or delete a
profile. Prove same-credential and different-credential tabs/devices separately.

Invalidate the session and stop new local work while logout settles. Clear local
identity even if revocation cannot be confirmed (offline/timeout), and show an honest
revocation-not-confirmed message rather than trapping the user signed in or claiming
all old tabs stopped. Do not keep a credential in storage for recovery; define the
bounded request and safe response/session handling in #174. A late answer must not
sign out or overwrite the next player. Until the endpoint is deployed, the new site
must not offer a button promising server revocation.

Every account-scoped storage write checks the stored identity/session before writing.
Tabs re-check it on `storage`, `visibilitychange` and `pageshow`, including frozen and
back-forward-cached pages; clear stale UI and polling rather than adopting another
player's private data. A tab receiving no signal may show stale UI until refresh,
but the revoked credential cannot authorize a new server request. Offline failure
and already-authorized requests are explicit exceptions. Device counts count browser
sign-ins, not physical devices: correct that wording in Delete profile while preserving
its actual credential count (old unused credentials are not bulk removed).

Log out does not cancel an already sent action or deletion, resign, delete anything,
or add verified authentication. If a deletion was unanswered, show a **generic,
identity-free warning on the signed-out entry screen** that it may still complete
and can no longer be confirmed by this browser. Keep only the existing generic flag,
not the credential/email/player ID. It survives reload until explicitly dismissed or
entry into a new session; remove it before showing the next player's private screens.
Explain this loss of recovery before completing logout when such a request exists;
no 'Keep my profile' or 'nothing was deleted' claim. #174 tests these exact boundaries.
Email entry still opens a player without ownership verification; revocation does not
turn it into verified account access. Global logout/account management stays deferred.

### As built in #174

`POST /logout` and `logout: true` in the contract; the site as described in
[backend.md](backend.md#log-out-174), with order and rollback in
[deployment.md](deployment.md#log-out-174-order-and-rollback). Decisions made while building:

- **Local first, then the server.** The browser forgets the account before the request is
  sent, so a reload or a closed tab can never leave it signed in. The credential is kept only
  by the one call that sends it. A note that names nobody is written before sending and
  removed on a confirmed answer, so an unanswered log-out is still reported after a reload.
- **Nobody enters while it is unanswered** (at most 10 s). The answer therefore cannot land in
  a later session of this tab; if someone entered in another tab meanwhile, the tab shows
  them and says nothing about the log-out.
- **Storage is scoped by credential, not by player**, so the same player entered again is a
  different session and a late answer of the earlier one is dropped too.
- **A tab follows storage** rather than only clearing itself: when the stored player differs,
  it shows that player's pages from the start, as a reload would. It never shows one
  player's loaded pages under another's name.
- **A request-level check** was added beyond the three events the plan names: a request with
  a credential the browser no longer holds is not sent. This covers a tab that got no event.
- The two existing recovery paths (`signedOut` after a 401, and the *Enter my email* button)
  now act on the tab's own session only, per the re-review.
- **From the review of #180:** an email entry answered late no longer replaces whoever got in
  meanwhile, and ends the credential it was issued; friend, challenge and game-invitation
  pages start over when the session changes and do not show or act on the earlier player's
  answer. Beyond those pages, the request layer now drops any answer whose session the
  browser no longer holds, so the same mistake cannot be made by a page added later.

### Deployed (#174)

Merged as `d28dac7` on 2026-12-19 at 23:57 UTC and deployed by the owner straight after:
site and backend are both `d28dac7`, no migration. He reported that existing games, logout,
a reload staying signed out and re-entry restoring games all worked. Read on 2026-12-20 at
07:28 UTC, changing nothing: footer "v0.8.0 · Build d28dac7", `/health` `d28dac7`,
`/contract` with `logout: true`, level 3, legacy starts refused. The full record, with the
backup's names and sizes, is in [deployment.md](deployment.md). *Log out* is live under the
v0.8.0 number; the changelog entry stays under Unreleased until v0.9.0.

## Rules and privacy gate (#175)

The current boundary is not enough unchanged. `GameTypeAdapter.turn` returns one
seat, `apply` is gated by that seat, and `view(payload)` has no caller. A duel can
have two eligible players and must project different private views. Propose the
smallest explicit extension for this game, without forcing it into chess turns or
Yatzy rankings and without a general plugin framework.

Before #176, deliver a reviewed decision document and executable rules/record proof:

- Stored type/schema, language, two seats, setup/playing/finished states, full ordered
  secret/guess/leave/resign record, replay and no-result/win/draw/forfeit outcomes. Deterministic rules
  separate from auth, storage and presentation. Preserve prior games byte-for-byte.
- Caller-specific projections for detail, list, history, action success/error/stale
  revision/duplicate, challenge started replies, rematch and profile impact. Explicitly
  cover `revision`, `updatedAt`, `moveCount`, list ordering and pagination/cap inputs:
  no exposed shared-row counter/time/order change on an opponent's guess. Expose
  caller-specific progress and only the agreed broad phase signals. Persisted
  payload must never be sent as a client view. The browser never gets the hidden target
  to compute clues; the server evaluates each guess.
- Atomic revision-based writes with independent eligibility, canonical retry intent
  and request IDs. Keep the internal shared row revision/lock for serialization,
  but use caller progress plus relevant phase for action preconditions. The other
  player's ordinary guess must neither reject mine as stale nor reveal a shared
  revision in its answer. Terminal/phase changes still refuse invalid actions;
  never automatically resend a refused guess as a new intent. Define simultaneous
  secret locks/guesses and conflicts: no lost writes, double attempts, unintended
  resubmission or cross-player data leak.
- Inventory every persisted word/guess, including `game_actions.kind/move` and retry
  intent. Prefer one canonical stored copy with references for deduplication; any
  readable duplicate needs explicit contract review, access/deletion coverage and
  rationale. Do not widen action notation checks casually or let Norwegian letters
  pass one path but fail another.
- Inventory all family branches, not just `turn/apply/view`: player shape, creation,
  invitations, history, rematch, cancel, resignation, profile impact and execution,
  challenge seating/options/acceptance and retry comparisons (today mode-only).
  List each branch's duel behavior and every widened database constraint: game type,
  seats, result/termination, action kind/notation. Additive means replacing constraints
  with compatible wider checks, not rewriting old records.
- New-type opt-in, options/retry comparison, existing challenge/cutover compatibility,
  result representation separate from chess tallies and Yatzy standings. Resign,
  profile deletion, anonymous names, finished deletion, rematch, source-game deletion,
  tombstones and previous-opponent eligibility must all be specified.
- Additive migration proposal/rehearsal and a concrete rollback floor. Old function
  on new schema with new records must be exercised. Keep today's legacy v0.6.0 checks;
  add v0.8.0 compatibility coverage for this release rather than relabelling the old tests.
  **#176 owns the tooling extension:** explicit separate release/commit inputs and
  cache/build isolation for v0.6.0 and v0.8.0, respecting each lockfile/dependencies
  rather than weakening the existing lockfile check. Avoid dependency changes unless
  needed. Exercise both real released builds.
- The supported rollback floor once duels exist is the first reviewed duel-aware
  backend, identified by commit in #176. Rehearse `4317032` as a limited old function:
  it omits duels and refuses profile deletion for a player in an unfinished unknown
  type. It is **not a fully supported rollback**. Keep the compatible schema in place;
  do not promise that reloading an old rolled-back server fixes that limitation.
- For v0.8.0 clients on the new backend, #176 filters unsupported-type notices (keeps
  them for a supporting client, not deletes them). A profile deletion that would
  act on an unfinished duel must safely refuse with the compatible update-required
  answer before confirmation/execution; never hide an effect and perform it anyway.
  Prove the actual old UI response, no raw type IDs or secret data, and no partial
  deletion. Opponent listings still include people met in duels, using only metadata
  the old client understands. Any incompatible shape needs a reviewed capability gate.
- Focused 320px/desktop layouts for secret confirmation, guesses, Norwegian keyboard
  and final boards. Clues have text/symbol/accessible equivalents beyond colour.

No new persistence of words/drafts in browser storage, no words in URLs or logs,
and no hidden data in stale-error bodies or artifacts. Use disposable example words
in tests. Existing prototype identity limitations apply: this is privacy between
player identities, not verified ownership of their email. Words must not be used to
store personal secrets. Profile deletion must not add a new retained name/email in
records; game words/guesses are game history, like chess moves.

### Delivered for review (#175)

The rules module (`supabase/functions/_shared/wordduel/`), its tests and fixtures, a
runtime proof for CI (`supabase/functions/wordduel-proof`, never deployed), the proposed
schema change (`supabase/proposals/wordduel_games.sql`, applied by nothing; moved to `supabase/migrations` in #176), its rehearsal
(`tests/backend/migrations/wordduel-format.test.ts`) and a layout sketch
(`docs/design/sprint-12/`). The contract proposal, with every path, every stored copy of a
word, every adapter and family change and the questions for review, is
[decision 0004](decisions/0004-word-duel.md). Nothing can be selected or played, and no
endpoint or migration exists. #176 starts only after Codex's contract review.

Review of `63baf3e` (2026-12-20): Codex accepted the six technical choices and the owner
confirmed the five product ones; both are recorded in the decision. One finding was fixed:
a saved record with any field beyond its three is refused, and no step carries such a field
forward. The contract now fixes list order (`updated_at desc, id desc`, also at the cap) and
the old-client policy (notices filtered by declared types; a profile deletion that would act
on an unfinished duel refused for a client that did not declare the type), and the sketch
shows the confirmed wording, who left a no-result game, stacked finished boards on phones
and a four-row keyboard.

### As built in #176

The Word duel backend: the migration (the reviewed proposal, moved unchanged), the adapter
and the service, as described in [backend.md](backend.md#word-duel-176), with order,
rollback floor and limits in
[deployment.md](deployment.md#word-duel-backend-176-order-and-rollback). **The site is not
changed and does not offer the game.** What was added to the contract, or done differently,
is listed in [decision 0004](decisions/0004-word-duel.md#as-built-in-176); the one addition
that needs review is that a pending challenge to a duel, like an unfinished duel, holds back
a profile deletion asked for by a site that does not know the type.

The tooling for earlier releases now names v0.6.0 and v0.8.0 each by its own site and
backend commits, with separate directories, builds, ports and tests, and the lockfile
comparison made for each. While adding v0.8.0 the extraction failed on the size of its
archive (Node's default megabyte of output), which is fixed.

### Deployed (#176)

Merged on the owner's instruction as `a5faad9` on 2026-12-20 at 18:41 UTC; CI on that commit
passed on real Supabase at the first attempt. The owner deployed the backend and reported
that `a5faad9` is healthy, Word duel is enabled and his existing game opens correctly. Read
on 2026-12-20 at 22:56 UTC, changing nothing: footer "v0.8.0 · Build a5faad9", `/health`
`a5faad9` and pooled, `/contract` with `wordDuel: true`, level 3, legacy starts refused. The
backup's names and sizes and the time of the deploy were not reported and are not recorded.
The full record is in [deployment.md](deployment.md#deployed-versions). From the first duel
on, `a5faad9` is the backend's rollback floor.

## Frontend and shared lifecycle

Word duel is one card in the existing family catalogue; language is its choice.
No new primary navigation tab, local word game or daily-puzzle route. Preserve the
Sprint 11 focused start/recovery coordinator, long-name wrapping, keyboard focus,
phone touch targets and seasonal park. Do not add a second UI redesign.

Needs you uses the caller's ability to lock a word or make a guess. Both players can
have the same game there at once. Waiting covers a locked word awaiting the other
or a completed board while the other continues. Finished contains one duel result,
not entries folded into chess or Yatzy totals. Refresh/return restores server state;
unsent word/guess text is memory only, and that limitation is stated.

Use current challenge flows and retry/session protections. Rematch is a fresh
same-language challenge and setup, without copied secret words. A backend capability
must gate offering the family. New site/old backend, old site/new backend and existing
games remain safe and are tested. Owner deployment precedes enabling the new site.

### As built in #177

The screen, on the contract of [decision 0004](decisions/0004-word-duel.md) and the backend
as built in #176. Site only; order and rollback are in
[deployment.md](deployment.md#word-duel-screen-177-order-and-rollback).

- **Start.** A third card in *Start a game*, with Norwegian chosen and English beside it;
  nobody is chosen for the player. It uses the existing challenge by name and by email or
  link, the request coordinator and the pending-intent guard; a different language is a
  different intent. The card is shown only while the backend's contract says `wordDuel`.
  There is no "Play on one device" for it, and the page says so.
- **Setup.** The page says that each sets a five-letter word for the other, that no list of
  words is checked, and that a reload loses what is typed. *Check spelling* shows the word as
  it will be locked (capitals, Æ/Ø/Å); only *Lock WORD* sends it. Afterwards the player sees
  their own word and "Word locked—waiting for your opponent." Until both words are locked,
  *Leave game…* ends it with no result; after that the same place offers *Resign…*.
- **Guessing.** The player's own five-by-six board. Every clue is the server's and is given
  three ways: colour, a mark (✓ right place, ◦ elsewhere, none), and words for assistive
  technology ("T: right place"); a legend states them. Letters come from the keyboard or
  from four rows of buttons (Æ, Ø, Å in the fourth row for Norwegian). Guesses left and an
  unconfirmed send are always stated. A player who has solved it or used six guesses gets
  one and the same waiting status and nothing of the other board.
- **Lost answers.** An unconfirmed lock or guess keeps its request ID. The page looks at the
  game; if the step is there it is done, otherwise *Try again* sends the same request. Other
  input is held meanwhile. A second press, a held Enter, or an answer arriving after the
  player has navigated away, logged out or been replaced by another player sends and applies
  nothing more.
- **Lobby.** A duel is under *Needs you* exactly when the server says it waits for the
  caller (both players at once during setup and guessing) and under *Waiting* otherwise;
  the counts include duels. *Finished* has its own "Word duels" section: results by opponent,
  with games with no result counted apart from wins, draws and losses, and one line per duel.
- **Final page.** Result and why (fewer guesses, draw, resignation, or who left), both words
  and both boards (stacked on a phone). A game with no result shows no word and no board.
  *Play again in <language>* asks for a rematch by challenge; *Delete game…* is the reviewed
  confirmation, including its last-shared-game warning. A deleted opponent is "Deleted
  player" and is not offered a rematch.
- **Profile deletion** lists each duel by phase: no result before both words are locked, a
  resignation after.

Decisions made while building, for review:

- The lobby line for a duel does not repeat the opponent's name, which is already its
  title: "Choose your word", "Word locked—waiting for your opponent", "Your guess · 4 left".
- Letters typed with Option (macOS) or AltGr (Windows) are accepted, since that is how Å, Æ
  and Ø are typed on many keyboards; Ctrl and ⌘ shortcuts are left to the browser.
- Enter sends the guess also while a letter button has focus (Space presses the button), so
  a keyboard player who has tabbed into the letters does not type a letter by pressing Enter.
- The page header and the web manifest say "Games with friends", and the invitation texts
  say "start a game together", instead of listing the games, so they stay true as games are
  added (the owner's wording, from the review of #184).
- While *Leave game…* or *Resign…* is being asked, the board takes no keys: Enter on the
  question never sends a guess (review of #184).
- When a lock's answer was lost and setup then ended, the page says that locked words are
  removed when setup ends and that it cannot be told whether the word arrived; it does not
  claim it was not saved (review of #184).

Known limits, recorded rather than hidden:

- At 320 px the letter buttons are 44 px high but about 26 px wide (ten to a row). They pass
  the 24 px minimum target size; they do not reach 44 px in width.
- Tested in Chromium at desktop and phone sizes only. Safari and Firefox, a real phone's
  on-screen keyboard and a screen reader have not been tried; the labels are tested as
  names and roles, which is not an accessibility certification.
- The browser journeys send Æ, Ø and Å from "the keyboard" as the key event a Norwegian
  keyboard gives; the test browser has no such keys of its own. The on-screen letters are
  really pressed.

## Delivery and qualification

1. #174 includes the narrow revocation endpoint, capability and UI. Merge publishes
   a site that withholds the new Log out action until supported. Owner backs up and
   deploys/verifies the backend before enabling it through the capability; record
   actual commits. Preserve compatibility for an old site and other credentials.
2. #175 proves the contract; no playable type enabled yet.
3. #176 merges backend/migration code with the family still unavailable in the site.
   Owner runs `make deploy-backend` (backup, migration, function), then `make prod-status`
   and an existing-game check. Record actual commit/backup/migration and capability.
4. Only then may #177 merge and publish the new family. No challenge-cutover change.
5. #178 reviews the integrated result on current-head real-Supabase CI. Owner tries
   Log out and a full duel in each language with disposable players/two browsers and
   opens an existing game; record only what was actually reported. Prepare 0.9.0 in
   package/lockfile and dated release notes only there. Owner accepts/merges and runs
   `make release`. A reviewed follow-up records the tag/release and actual live commits.

Rules need boundary/duplicate-letter/Unicode/no-result/draw/forfeit tests. Real API tests cover
serialized privacy on every path and deterministic concurrency orderings. Browser
journeys cover independent play, lock/guess retry, reload, session switch and final
boards at desktop and phone sizes. Keep existing game tests and truthful failure
reporting. Stand-in evidence is supplementary; current-head real-stack CI is authoritative.
Any rollback must use the boundary proved in #175/#176; a backup does not get
restored as an incidental test or code fix. No production-writing tests without
owner authorization. Do not close milestones automatically.

## Integrated result (#178, prepared 2026-12-22)

Delivered in order: the plan (PR #179), Log out #174 (PR #180, deployment record #181), the
rules and private-record contract #175 (PR #182), the Word duel backend #176 (PR #183) and
the Word duel screen #177 (PR #184). As-built notes for each are above and in
[decision 0004](decisions/0004-word-duel.md).

**What runs live (read 2026-12-22 at 19:42 UTC, changing nothing):** the site footer reads
"v0.8.0 · Build 2e2aa74" and *Start a game* offers Chess, Yatzy and Word duel; `/health`
reports backend `a5faad9`, ok, pooled; `/contract` reports level 3 with challenges, Yatzy
resignation, profile deletion, `logout` and `wordDuel`, and `legacyStarts: "refused"`.
`2e2aa74` is `main` and the commit this release is prepared from. The footer shows v0.9.0
once the release PR is merged and built.

**The release deploys nothing.** Everything in v0.9.0 is already live under the v0.8.0
number. `git diff a5faad9..2e2aa74 -- supabase` is empty: the function, the shared rules and
the migrations are the ones deployed on 2026-12-20. The preparation changes the version in
`package.json` and the lockfile, the changelog and these records; no production data was
written by any check, and no real player or game was used for testing.

| Step | Site | Backend | Migration | Backup |
| --- | --- | --- | --- | --- |
| Log out (#174), 2026-12-19/20 | `d28dac7` | `d28dac7` | none | taken by the owner; names and sizes in [deployment.md](deployment.md) |
| Word duel backend (#176), 2026-12-20 | `a5faad9`, game not offered | `a5faad9` | `20261220120000_wordduel_games.sql` | not reported, so not recorded |
| Word duel screen (#177), 2026-12-22 | `2e2aa74` | unchanged | none | none belongs to it |

**Floors and forward-only limits.** From the first duel on, the backend cannot go back
behind `a5faad9`, the first function that knows duels. Rehearsed against the real earlier
function `4317032`: it leaves duels out of every list, answers a duel opened directly with
"unsupported", and cannot delete the profile of a player who is in a duel. The migration
stays whatever the function is. The site can go back to `a5faad9` or to v0.8.0
(`efe16b7`): such a site is sent nothing of a duel, and duels reappear untouched with a site
that knows them. The older limits are unchanged: challenge-only starts since the cutover of
2026-12-14, and contract level 3 with profile deletion since `4317032`.

### What the checks cover

Real-Supabase CI on `main@2e2aa74`,
[run 51151813264](https://github.com/Aha43/FriendlyGames/actions/runs/51151813264), first
attempt: check 1137 unit tests with lint, types and build; backend 345 and migration
rehearsal 23; browser journeys 168 on desktop and phone (Chromium), none flaky; the real
v0.6.0 and v0.8.0 sites against this backend 7; no unexpected backend error in either
runtime log. The backend tests logged one single repeat of a request the local runtime
refused because "its worker had retired" (#130's behaviour).

All on disposable data:

- **Log out (#174).** In the browser: the server ends this browser's credential and a tab
  left open as that player stops working; other tabs of the browser follow; another browser
  of the same player stays signed in; the next player who enters gets their own games and
  none of the previous player's saved links; the same player entering again gets a new
  sign-in. With the server unreachable the browser forgets the player and says the sign-in
  could not be confirmed as ended. Late answers after the browser changed hands (an email
  entry, a friend-link acceptance, a Word duel guess) replace nobody and are not shown to
  the next player. Against the API: only the presented credential is revoked, repeats are
  refused like any request from a logged-out browser and revoke nothing more, other
  credentials and other players are untouched. In component tests: logging out with a
  profile deletion still unanswered leaves a warning that names nobody, for the same and for
  another player entering next, until it is dismissed.
- **Word duel, Norwegian and English, two browsers.** Challenge by name and by link; both
  words locked, by keyboard and by the letter buttons with Æ, Ø, Å; both players in *Needs
  you* at once; clues from the server including a repeated letter (one T right, the other
  absent in the same guess); independent guessing with neither seeing the other's board;
  reload midgame losing only unsent letters; a lost answer for a lock and for a guess,
  settled by looking or by *Try again* with one attempt used; win, draw, six guesses used;
  resignation, with Enter on its question sending nothing; rematch by challenge; leaving in
  setup as no result with no word shown; the finished duel deleted with its
  last-shared-game warning; 320 px with 40-character names and no sideways scrolling.
- **Privacy of words,** against the API on every path: no other player's word or guess
  before the end in what a player is sent; a word searched for across the database's
  tables is found in the saved game only, and nowhere once a game has ended with no
  result. Races between two locks, two guesses, a lock and a leave, a guess and a
  resignation, and a profile deletion and a word come out one way or the other, never
  both.
- **Still intact:** chess, Fischer Random and Yatzy play, resignation and rematch; pending
  friend invitations and challenges; profile deletion with each kind of game and its
  preview; finished-game deletion; one-device chess and its saves in the browser; launch,
  deep links, navigation and the seasons. No earlier journey was removed; one
  (`game-families`) now expects three games in *Start a game*.
- **Earlier sites against this backend.** The real v0.6.0 site (3 + 1 + 1 journeys): refused
  starts tell it to reload, its games go on, it sees no challenge, table with a resigned
  seat or duel. The real v0.8.0 site (2 journeys): its own games play on, it is sent no
  duel, challenge, notice or result of one, a duel opened by its address says to reload,
  and *Delete profile* says it could not check and deletes nothing while a duel is under
  way, then deletes as released once the duel is over. The notice filter and that refusal
  are also tested against the API for a client declaring the v0.8.0 types.
- **Today's site against an earlier backend.** In the migration rehearsal, today's site's
  requests against the real `4317032` function: no `wordDuel` in its contract, a duel
  challenge refused by name with nothing made, existing games read as before. In the
  browser the same contract answer is stubbed and the card is absent. There is no browser
  run of today's site against a whole earlier backend.

**Stand-in runs** (this workspace cannot run real Supabase; supplementary only) on
the code of `main@2e2aa74`: backend 343 passed with 2 skipped (the two that need the Edge
runtime), migration rehearsals 23, browser journeys 168 with none failed or flaky, earlier
sites 7.

**CI through the sprint.** All 18 CI runs since v0.8.0, on `main` and on the pull requests,
ended green at their first attempt, except the run on `main@9ad1a1d`, which GitHub
cancelled when `d43d10c` was pushed seconds later; `d43d10c` contains it and passed. No
"Bus error", no failed job and no flaky or repeated browser journey appears in any of their
logs. In 8 of the 16 runs whose backend logs were read, the backend tests logged a single
repeat after "worker had retired" (twice in one run), each of which then passed: the
behaviour introduced for #130, counted here and not explained further. The earlier bus
errors (Sprint 11) did not recur in these runs; their cause is still not established and
#116 stays open and untouched.

**Review findings in the sprint,** each fixed before merge and kept as a regression test:
#180, two findings on Log out (recorded under #174); #182, unknown top-level fields
surviving validation; #183, rematches bypassing saved-game validation; #184, Enter on the
resignation question sending a guess, and recovery claiming a word was never saved.

### Owner's trials

- **2026-12-19/20, Log out (#174) after its deployment:** recorded under "Deployed" above,
  as he reported it.
- **2026-12-20, after the #176 backend deploy:** reported as "backend `a5faad9` is healthy,
  Word duel is enabled, and your existing game opens correctly". The game could not yet be
  started from the site then.
- **2026-12-22, the finished result on the live site.** Asked for: with disposable players
  and two browsers, switching from the test player to himself with *Log out*, a Word duel
  in Norwegian and one in English to their final pages, and opening an existing game under
  way; for each the device, browser, footer build and what he saw. Reported by the owner:
  "Norwegian and English Word duels both worked well, including the Norwegian final result
  screen." Relayed with it, as observations with **no confirmed cause**: friction at an
  initial refresh, and friction with focus. What happened in either case, on which screen
  and in which browser, was not stated to the implementer and is not described here;
  neither has been reproduced, and no change was made for them in this release.
  **Not reported,** and so not recorded as done: the device and browser, the build shown in
  the footer (the live site was build `2e2aa74` from 19:42 UTC that day), the switch with
  *Log out*, and the opening of an existing game. The earlier reports of Log out
  (2026-12-19/20) and of an existing game opening (2026-12-20) are the ones above.

### Limits

The known limitations of the release are in the [changelog](../CHANGELOG.md). In short: no
dictionary, and a mistyped word stays locked; one Word duel variant, none on one device;
unsent text and request recovery only until a reload; sign-in is still an unverified email
and *Log out* ends only the current browser's sign-in, unconfirmed when offline; a tab from
before this version sees no duel and cannot delete a profile that is in one; no screen
reader or other assistive technology was tried; browser tests are Chromium only.

**Not done by this preparation:** no tag, no GitHub release, no deploy, no cutover, no
milestone closed. Those are the owner's. #11 and #116 are untouched.

## Released (2026-12-23)

- **Review and acceptance.** The release PR #185 was prepared at `9136909` and updated at
  `8e6352d` with the owner's trial as reported and the narrowed wording of the logout
  warning. Codex approved `8e6352d` and, on the owner's explicit acceptance, merged #185;
  GitHub shows the merge from the owner's account on 2026-12-23 at 00:50:53 UTC as
  `eae2510`, identical in content to `8e6352d`. The approval and the acceptance were given
  in Codex's conversation with the owner and are recorded as Codex stated them in its
  review of #186; they left no review or comment on GitHub.
- **Tag and release.** Annotated tag `v0.9.0` → `eae2510`, tagged at 00:51:33 UTC with the
  message "v0.9.0 — Word duel with friends". The
  [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.9.0) of the same
  name was published from the owner's account at 00:51:36 UTC: not a draft, not a
  prerelease, the latest release, its notes equal to the v0.9.0 section of the changelog.
  The owner ran `make release`; the evidence is its terminal output, which he pasted to
  Codex and which Codex confirmed in its review of #186. That output was not given to the
  implementer and is not quoted here; the tag, the release and their times above are as
  read from GitHub.
- **Site.** Workers Builds published `eae2510` (success 00:52:28 UTC). Read at 00:52:54 UTC,
  changing nothing: footer "v0.9.0 · Build eae2510", header "Games with friends". It differs
  from `2e2aa74` in the version only.
- **Backend.** Unchanged and not deployed: at 00:52:53 UTC `/health` reported `a5faad9`, ok,
  pooled; `/contract` level 3 with `logout` and `wordDuel` true and
  `legacyStarts: "refused"`. Nothing under `supabase/` differs between `a5faad9` and
  `eae2510`. No migration, backup or cutover belongs to the release.
- **CI on the released commit.** `main@eae2510` passed on real Supabase at the first attempt,
  [run 51212389057](https://github.com/Aha43/FriendlyGames/actions/runs/51212389057): 1137
  unit tests; backend 345 and migration rehearsal 23; browser journeys 168 (Chromium,
  desktop and phone), none flaky; the v0.6.0 and v0.8.0 sites 7; no unexpected backend
  error; one logged single repeat after "worker had retired". The run finished at 01:01:57
  UTC, after the tag and the release; before them stood the passing run on `8e6352d`
  ([51167660257](https://github.com/Aha43/FriendlyGames/actions/runs/51167660257)), which
  has the same content.
- **Still unreported, and left marked so:** the device, browser and footer build of the
  owner's Word duel trials; what the friction at an initial refresh and with focus was (no
  cause is confirmed and nothing was changed for them); a switch with *Log out* and the
  opening of an existing game on the finished site; and the backup for the `a5faad9`
  backend deploy of 2026-12-20.
- **Left as they are:** the v0.9.0 milestone and the older ones are open and the owner's to
  close; #11 and #116 stay open. No next sprint is selected.

## Plan review incorporated

Claude reviewed PR #179 at `4384f7a` against `main@540171c` in
[this comment](https://github.com/Aha43/FriendlyGames/pull/179#issuecomment-7870353605).
The owner chose current-browser credential revocation and no result when leaving
before both words lock. This revision assigns the metadata/precondition, storage,
family-branch, rollback, old-client and multi-release tooling work explicitly to
#175/#176, and cross-tab/deletion-warning work to #174. Claude re-reviews the revised
plan before the owner decides its merge; no implementation is started by this update.

## Outside this sprint

Dictionary checks, setter-and-guesser, local word play, hints, hard mode, daily words,
clocks, public matchmaking, ratings, tournaments, verified authentication, account
lists, global logout, Maxi Yatzy and player voice. The earlier provisional
0.9.0 Maxi Yatzy idea is superseded by this owner-selected release; other future ideas
have no promised version here. #11, #116 and the other backlog remain untouched.
