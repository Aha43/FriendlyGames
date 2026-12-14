# Sprint 11 — Less scrolling, easier play

Proposed [v0.8.0](https://github.com/Aha43/FriendlyGames/milestone/12), planned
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
| 3 | [#157](https://github.com/Aha43/FriendlyGames/issues/157) | Focused starts/invites; family then variant/options, safe close/reopen recovery. |
| 4 | [#158](https://github.com/Aha43/FriendlyGames/issues/158) | Chess/Chess960 board and current action central; secondary history/help/management. |
| 5 | [#159](https://github.com/Aha43/FriendlyGames/issues/159) | Yatzy dice, throws and scoring together; full scorecard still easy to reach. |
| 6 | [#160](https://github.com/Aha43/FriendlyGames/issues/160) | Cross-view navigation/accessibility consistency and integrated inspection. |
| 7 | [#161](https://github.com/Aha43/FriendlyGames/issues/161) | Integrated qualification, owner phone trial, release preparation. |

One focused issue/branch/PR at a time, exact-head Codex review and owner shipping approval.
Issue acceptance criteria are the detailed contract; this document records order and boundaries.

## Design and acceptance gate (#155)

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
