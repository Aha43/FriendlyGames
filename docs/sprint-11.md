# Sprint 11 — Less scrolling, easier play

[v0.8.0](https://github.com/Aha43/FriendlyGames/milestone/12), **released on 2026-12-19**
(tag `v0.8.0` at `efe16b7`; see the integrated result and the release record at the end).
Planned
2026-12-14 under #154. The owner accepted this scope: reduce long pages and repeated
scrolling, keep current actions prominent, and allow more game families without a tab
for every game. Claude reviews this planning PR; the owner approves its merge.
No app implementation starts before that. Layout acceptance under #155 is a second gate.

## Ordered work

| Order | Issue | Result / gate |
| --- | --- | --- |
| Plan | [#154](https://github.com/Aha43/FriendlyGames/issues/154) | This plan, Claude review, owner merge. |
| 1 | [#155](https://github.com/Aha43/FriendlyGames/issues/155) | Reviewable desktop/320px layouts; Codex feasibility review and owner design acceptance before app changes. |
| 2 | [#156](https://github.com/Aha43/FriendlyGames/issues/156) | Your games: Needs you / Waiting / Finished, counts, bounded lists, notices. |
| 3 | [#157](https://github.com/Aha43/FriendlyGames/issues/157) | Focused start/invite panels and app-level memory recovery; retain today’s game choice. |
| 4 | [#163](https://github.com/Aha43/FriendlyGames/issues/163) | Family then variant/options in the focused start view, building on #157. |
| 5 | [#158](https://github.com/Aha43/FriendlyGames/issues/158) | Chess/Chess960 board and current action central; secondary history/help/management. |
| 6 | [#159](https://github.com/Aha43/FriendlyGames/issues/159) | Yatzy dice, throws and scoring together; full scorecard still easy to reach. |
| 7 | [#160](https://github.com/Aha43/FriendlyGames/issues/160) | Cross-view navigation/accessibility consistency and integrated inspection. |
| 8 | [#161](https://github.com/Aha43/FriendlyGames/issues/161) | Integrated qualification, owner phone trial, release preparation. |

One focused issue/branch/PR at a time, exact-head Codex review and owner shipping approval.
Issue acceptance criteria are the detailed contract; this document records order and boundaries.

## Design and acceptance gate (#155)

The layouts, the prototype and the specification are in
[design/sprint-11](design/sprint-11/README.md). Codex approved them and the owner accepted
them on 2026-12-14 (PR #164). #159 keeps one gate of its own: the pinned Yatzy bar tried in
Safari on a real phone before it is accepted.

Present before/after layouts for Your games, start/invite, chess and Yatzy at desktop and
320px. Use mock/disposable busy accounts, long names/messages, empty/loading/error states
and a four-player table. Show the route and scrolling for returning to a turn, starting a
challenge and rolling/scoring. Specify defaults, keyboard/focus, Back behavior and unanswered
requests. The owner accepts layouts before implementation; revise this plan if the design
review changes scope. Isolated prototypes are allowed; no shipped application changes in #155.

Retain the seasonal park, readable boards/cards and generous usable controls. Do not try to
fit every feature above the fold by shrinking the board or text. Avoid competing nested
scroll panels. Tabs switch meaningful views; disclosures open occasional information.

## Your games and focused starts

Needs you contains playable own turns and challenges needing the caller's acceptance.
Waiting contains opponents' turns, outgoing challenges, accepted challenges still waiting
and legacy waiting games. Finished keeps chess pairwise tallies separate from Yatzy table
results. The design resolves overlapping challenge roles explicitly: no disappearance and
no duplicate within one view. Define count units and incomplete/error states honestly.

Default to Needs you on a fresh lobby visit; polling/focus refresh never changes a selected
tab. Returning from a table restores useful lobby context without breaking fresh Home Screen
launch on Your games. Notices are discoverable across tabs. Bounded initial lists reveal
more on request; do not claim server pagination or all-time history beyond existing API limits.

Start a game and Invite a friend remain prominent outside tabs. Their forms open on request.
Friend invitations remain game-independent; preserve the pending-link list, replacement/cap,
expiry and copy fallback. Game-specific legacy invite/link paths and private pending emails
remain available where appropriate.

Use a small explicit frontend catalogue, extending the existing registry only as needed:
family Chess -> Standard / Fischer Random; family Yatzy -> current Forced / Free options.
Forced/Free are order modes, not new stored types. Preserve API/save identifiers chess,
chess960 and yatzy; never reinterpret saves. Show descriptions/player counts and make room
for a future family without a new primary tab. No new engine or general plugin framework.
Maxi is not selectable until implemented in separately selected work. Play on one device
stays distinct, with its routes and separate local saves unchanged.

## At the table

Chess and Chess960 keep board, plates/captures, turn, selection, promotion and castle controls
together. History/replay, existing help and management open through labelled secondary views
or disclosures. Local and shared play remain supported. Preserve review position and selected
pieces; distinguish reviewing from live play. Resign/rematch/delete and legacy cancellation
stay findable with current permissions, confirmations and stale-warning handling.

Yatzy keeps current player, mode, throw count, tokens, keep controls, throw/spend action and
scoring close together. Keep enough full-card access for meaningful Free choices. Full
scorecard/standings/rules remain easy to reach for 2–4 players. Preserve kept dice, selected
row and in-progress turn through secondary views and refresh. Watchers, resignation,
Resigned markers, continued play and all completion/tie explanations stay supported.

Different games can use different table layouts. Share conventions, not an identical set
of tabs forced onto every game. No rule, bonus, token, auto-score or automatic-turn change.

## Recovery, navigation and accessibility throughout

Every implementation issue supplies accessible controls, visible focus, touch targets,
keyboard behavior and loading/empty/error states; #160 closes cross-view gaps rather than
postponing basic accessibility. Follow tab semantics, dialog focus/return and readable long
content. Preserve deep links, Back/Forward and existing launch exceptions.

Closing/reopening a start view, switching family or navigating away and back must not lose
an unanswered request, submit twice, silently change intent or issue a new ID for the same
intent. Preserve in-flight holds, retry identity and explicit outcome wording from prior
reviews. Panels never confirm an action or dismiss notices implicitly. No duplicate move,
throw, score or token charge; no fresh signup from an expired/revoked credential.

## Scope and rollout

Frontend-only expected: use deployed APIs; no migration, backend capability or cutover change.
If an acceptance result needs a server change, stop for a concrete Codex-reviewed scope/order
proposal. Owner merging publishes each frontend step, so each PR must work independently
without exposing half-built actions. Backend remains separately deployed and is never
inferred from local HEAD or green CI. No production-writing test without owner authorization.

Outside: new games, Maxi rules, artwork additions, voice, authentication, chess colour choice,
pin explanations, deployment orchestration, broad history/search API work and #116 repairs.
The provisional chess colour/rematch release moves later, unassigned; this UI release occupies
0.8.0. Other Road to 1.0 ideas retain provisional numbers pending separate planning.
Do not close old milestones, #11, #116 or other backlog as part of this sprint.

## Verification and release (#161)

Focused unit/component tests plus current-head real-Supabase backend/browser CI; preserve
existing gates and mixed-version checks. Stand-ins are supplementary and disclosed. Use
disposable fixtures for busy lists, challenge transitions, long names, 2–4 players and lost
answers across navigation. Inspect desktop and 320px and obtain the owner's real phone trial.
Compare final journeys with approved layouts for repeated scrolling, discoverability and
board/dice usability, not only screenshot dimensions. Existing games, history, privacy,
local saves, challenges, resignations, profile/finished-game deletion, launch and seasons
must remain intact. Do not claim full accessibility certification from these checks.

Package version stays 0.7.0 during feature work; #161 prepares 0.8.0 with its lockfile,
changelog, integrated evidence and actual site/backend commits. Verify release parsing
without publishing. Owner accepts/merges and runs make release; record publication in a
reviewed follow-up before owner milestone closure. No tags, deployment or release here.

## Claude planning review alignment (2026-12-14)

Claude reviewed c7258dc against main 7952f53. Scope and order accepted with these
clarifications, also recorded in #155–#161 and the split catalogue issue #163.

### UI state and unresolved actions

Tabs and panels are in-memory page-local state, not hash/query/storage navigation.
Switching them must not invalidate useStillHere guards or strand disabled controls.
Back/Forward follows actual page routes and Home Screen launch keeps its existing rule.

#155 specifies, and #157 implements, a small identity-scoped app-level in-memory request
coordinator outside forms and lobby. It owns start/invite intent, request IDs, pending
outcomes and newly returned friend links. It receives settlement after Back or close,
survives navigation to a table and back, and reopens unresolved full intent prefilled
(including ordered Yatzy guests/mode). A pending start cannot create a second request.
Close may be held during sending, but Back must still be safe. Clear on sign-out,
identity change and deletion; late callbacks cannot repopulate another identity.

No new persistent storage of email/token-bearing drafts. Reload loses this memory;
preserve existing persisted challenge recovery and friend-link replacement without
claiming new reload durability. Fresh friend links survive close/reopen and a late reply
in memory. #163 then adds family/variant choices with the same recovery contract.

Inactive tabs preserve drafts, errors and unresolved outcomes (mounted panels or lifted
state). Selected chess pieces stay on a mounted board when details open. Retry/offline
banners remain in the primary table area. Got an invitation / paste link needs a visible
home, as do pending friend invitations; #155 must show both.

### Membership, counts and existing capabilities

- A legacy waiting game goes in Needs you if the caller can legally make its opening;
  otherwise Waiting. A resigned player’s ongoing Yatzy table is Waiting, marked for watching.
- A rematch challenge is Needs you while its source game is Finished; those are distinct
  records. Incoming acceptance-needed and host/accepted challenge roles already exist.
- Count games/challenges, not grouped history rows. Finished counts individual returned
  finished chess games plus Yatzy tables, once each. Failed/unloaded sources have unknown
  or explicitly partial counts; never zero by default, including contract loading.
- GET /games returns at most 200 updated games across all statuses and has no truncation
  flag. At 200 say games and counts may be incomplete, including old ongoing games. This
  frontend-only sprint does not fix server filtering/pagination. Other endpoint caps stay
  documented; do not claim exhaustive history. #155 must show honest wording.
- Replay/rematch/delete stay reachable through game pages where supported; no new list
  buttons, no Yatzy rematch. Review positions in #158 mean finished shared games and
  existing local review, not new live chess review.

### Yatzy validity and the phone design gate

Keep unsent choices across secondary views and benign revisions only while the active
player/turn, dice/throw and legal row choices remain the same. An off-turn resignation
that merely bumps revision should preserve valid choices. Detect genuine turn/throw/row
changes and reset invalid choices. Seat and throw number alone are not a turn identity:
they repeat in later rounds. Tests cover that recurrence and a benign revision change.
Reload restores saved throws/dice/last kept set; unsent choices are lost, with no new
persistent draft storage.

#155 prototypes Free mode’s 15-row picker at 320px before #159: compare a usable pinned
primary action area with a compact action area and card directly below. Do not promise
all rows beside dice, shrink them into unreadable chips or silently reduce the goal.
If neither works, return a concrete revised design/scope to Codex and the owner before
implementation. Forced mode can put its single scoring action beside dice.

#157 was split for review size: panels/recovery first with today’s three-way choice,
then #163 catalogue. Accessibility is required in each step, not deferred to #160.
Headings and browser fixtures will change; preserve meaningful production-path assertions.
The owner’s phone qualification records scrolling tasks and these known limitations.

## Integrated result (#161, prepared 2026-12-19)

Delivered in order: #155 (PR #164), #156 (PR #165), #157 (PR #166), #163 (PR #167), #158
(PR #168), #159 (PR #169), #160 (PR #170). The plan came in PR #162. As-built notes for
each are in the [specification](design/sprint-11/README.md).

**What runs live (read 2026-12-19 at about 01:34 UTC, changing nothing):** the site footer
reads "v0.7.0 · Build 905ca2e"; `/health` reports backend `4317032`, ok, pooled;
`/contract` reports level 3 with challenges, Yatzy resignation and profile deletion, and
`legacyStarts: "refused"`. `905ca2e` is `main` and the commit this release is prepared
from. The footer shows v0.8.0 once the release PR is merged and built (it did: see Released
below).

**Site only.** `git diff 4317032..905ca2e -- supabase` is empty: the function, the shared
rules it is built from and the migrations are the ones deployed for v0.7.0. Nothing in the sprint
needed a capability the live contract lacks. No migration, deploy or cutover belongs to this
release, and no production data was written by any check.

### The three tasks, on the finished site

Measured on `main@905ca2e` against the local stand-in backend (real Supabase cannot run in
the implementation workspace) with a disposable busy account: 40-character names, 5 games
on the player's turn (one a four-player Free Yatzy table), 4 on someone else's, 2 challenges
to answer, 5 waiting for others, a decline notice, 20 finished chess games. Distances from
the top of the page in CSS pixels; the phone is 320 × 640. "Before" is section 1 of the
specification, measured the same way at `5fb9704`. This account has no finished Yatzy
tables, which the before-account had two of.

| | Before, phone | Now, phone | Before, desktop | Now, desktop |
| --- | --- | --- | --- | --- |
| Your games: page height, opening view | 8170 | 2059 | 6334 | 1487 |
| First game on my turn | 2422 | 556 | 1707 | 372 |
| Start a game | 6069 | 169 | 4888 | 87 |
| Invite a friend | 7157 | 169 | 5599 | 87 |
| Chess: status line | 598, under the board | 139, above it; board 277–537 | 106, beside it | 101, beside it |
| Yatzy: dice / card start / page height | 197 / 436 / 1606 | 218 / 406 / 1574 | side by side | side by side |

- **Return to my own turn:** on the first screen under the opening tab, on phone and
  desktop. The layouts proposed 452 px on the phone; it is 556 px here because the decline
  notice from a 40-character name wraps to four lines above the tabs. The tabs read 7, 9 and
  20, counted in games and challenges.
- **Pick friends and a game, send a challenge:** *Start a game* is on the first screen and
  opens a view with only that form (1215 px on the phone with six friends): game, variant,
  who, what will be sent.
- **Roll and score, Free on a phone:** with the lower rows of the card on screen (scrolled
  735 px) the pinned bar carries the five dice with Keep, Throw and Score; nothing is
  scrolled back to. Nine card rows are readable above the bar at 640 px with four players
  and the small dice showing. The accepted prototype specified eleven readable rows with
  the small dice showing: nine against eleven is a measured difference from the layout.
- **Chess on a phone:** status, both plates and the whole board are on the first screen.

### What the checks cover

Real-Supabase CI on `main@905ca2e`,
[run 50419516117](https://github.com/Aha43/FriendlyGames/actions/runs/50419516117): check 763
unit tests with lint, types and build; backend 292 and migration rehearsal 22; browser
journeys 148 on desktop and phone (Chromium), none flaky; the real v0.6.0 site against this
backend 4; no unexpected backend error in either runtime log. **This was the run's second
attempt**: the first backend job died with "Bus error (core dumped)" in the local runtime
and every later request got 502 or 503; the same commit passed unchanged when repeated.

All on disposable data:

- **Your games (#156):** busy, mixed and empty accounts; membership of each view including a
  rematch, a legacy waiting game and a resigned Yatzy seat; counts in games and challenges;
  sources that fail shown as unknown and never as none; lists opened a few at a time and as
  they were after a table; notices read and dismissed; 40-character names at 320 px.
- **Starting and inviting (#157, #163):** all three game types through the family and variant
  choice, by keyboard at 320 px; ordered Yatzy guests; a lost answer kept across closing the
  view, another family, another page and Back, retried as the same request and never made
  twice; friend links created, replaced and pasted; a late answer after signing out, or after
  signing in as someone else, changing nothing for the new player.
- **Chess and Fischer Random (#158):** status first at 320 × 640; sections opened by keyboard
  without touching a selected piece, a move being saved or a position under review; retry
  and castling controls; replay of finished games; resign, rematch, delete and legacy
  cancellation from *Game*; one-device play and its local saves.
- **Yatzy (#159):** Forced and Free, two to four players; the pinned bar with the dice out of
  sight; an unconfirmed throw or score with Retry and Cancel in the bar and nothing else
  enabled; choices kept across a refresh, an opened section and another player's
  resignation, and dropped when the dice or the turn change, including the same seat and
  throw number a round later; resignation and watching.
- **Across the views (#160):** tabs by arrow keys; focus after a link, Back and Forward, also
  between two links of the same kind; page names without names or tokens; a question left
  open never answered by going somewhere; no sideways or inner scrolling at 320 px and
  1366 px; reduced motion.
- **Unchanged and still covered:** challenge acceptance, decline and notices; profile and
  finished-game deletion; privacy of emails; old saves and history; launch on *Your games*
  and deep links; the four seasons; and the real v0.6.0 site, refused where it should be.
  No old-client check was weakened.

**CI on `main` through the sprint:** the plan and #155–#158 passed at the first attempt.
After #159 (`a9b7ff9`) and after #160 (`905ca2e`) the backend job failed with the same
runtime crash and passed unchanged on the second attempt. On pull request #170 one browser
journey (`yatzy-resignation.spec.ts:50`) timed out once and passed on repeat; its cause was
not established, and the helper it used was since made to wait for the section it opens.
The bus errors are tracked under #116 and their cause is not established; they have not
been shown to share the retired-worker cause recorded there. #116 stays open.

### Owner's trials

- **2026-12-19, iPhone, Safari:** the Yatzy table of #159 before its merge. Result as
  reported: "looks good". No list of cases was worked through.
- **2026-12-19, the finished result on a phone:** reported by the owner as "Phone trial is
  done, did not see bugs." That is all that was reported: which phone and browser, which
  build (the live site was then build `905ca2e`, the code of this release under the v0.7.0
  number, unless he used another) and which journeys were not stated, and no list of cases
  was worked through.

### Limits

The known limitations of the release are in the [changelog](../CHANGELOG.md). In short: the
200-game cap; request recovery and unsent Yatzy choices only until a reload; Back leaves a
view and does not close it; no screen reader or other assistive technology was tried, and
nothing here is an accessibility certification; browser tests are Chromium only.

**Not done by the preparation (#171):** no tag, no GitHub release, no deploy, no cutover, no
milestone closed. Those were the owner's; what he did is recorded next.

## Released (2026-12-19)

- **Review and acceptance.** Codex reviewed PR #171 at `4d2e6ed` and asked for two
  corrections to the record, which are in `89104ef`. The owner reported his phone trial
  (above) and merged #171 from his GitHub account at 12:44 UTC as `efe16b7`, identical in
  content to `89104ef`.
- **Tag and release.** Annotated tag `v0.8.0` → `efe16b7`, tagged by the owner at 12:45 UTC
  with the message "v0.8.0 — Less scrolling, easier play". The
  [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.8.0) of the same
  name was published from his account at 12:45 UTC with `make release`: not a draft, not a
  prerelease, the latest release, its notes equal to the v0.8.0 section of the changelog.
- **Site.** Workers Builds published `efe16b7` (success 12:46 UTC). Read at 12:49 UTC,
  changing nothing: footer "v0.8.0 · Build efe16b7".
- **Backend.** Unchanged and not deployed: `/health` reports `4317032`, ok, pooled;
  `/contract` level 3 with `legacyStarts: "refused"`. Nothing under `supabase/` differs
  between `4317032` and `efe16b7`.
- **CI on the released commit.** `main@efe16b7` passed on real Supabase at the first attempt,
  [run 50488933559](https://github.com/Aha43/FriendlyGames/actions/runs/50488933559): 763
  unit tests; backend 292 and migration rehearsal 22; browser journeys 148 (Chromium, desktop
  and phone), none flaky; the v0.6.0 site 4; no unexpected backend error. The run finished
  at 12:54 UTC, after the tag and the release; before them stood the passing run on the
  reviewed head `89104ef` ([50476046988](https://github.com/Aha43/FriendlyGames/actions/runs/50476046988)),
  which has the same content.
- **Left as they are:** the v0.8.0 milestone and the older ones are open and the owner's to
  close; #11 and #116 stay open. No next sprint is selected.
