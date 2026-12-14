# Sprint 10 — Joining and leaving the table

[v0.7.0](https://github.com/Aha43/FriendlyGames/milestone/11), planned 2026-12-02.
Released on 2026-12-13 as tag `v0.7.0` at `9431c19`; see
[Integrated result](#integrated-result-141-prepared-2026-12-13) at the end. The text
between is the plan as agreed. The owner selected the first section of
[Road to 1.0.0](https://docs.google.com/document/d/1EY5PiGce92GbPpZTKTVEjOOvbr0DDptL3BRUWvtxJcM/edit)
and confirmed the lifecycle decisions below. This document and the milestone's
issues are the execution plan; the Google Doc remains the owner's evolving input.
Claude reviews this planning PR before implementation; the owner approves merge.

## Ordered work

| Order | Issue | Result and gate |
| --- | --- | --- |
| Plan | [#132](https://github.com/Aha43/FriendlyGames/issues/132) | Review this plan, then owner-authorised merge. |
| 1 | [#139](https://github.com/Aha43/FriendlyGames/issues/139) | Package version alongside frontend build hash; first implementation issue. |
| 2 | [#133](https://github.com/Aha43/FriendlyGames/issues/133) | Challenge contract/backend and legacy waiting-game cancellation; review contract before implementation. |
| 3 | [#134](https://github.com/Aha43/FriendlyGames/issues/134) | Acceptance, decline, cancellation and notices; then owner-controlled legacy cutover. |
| 4 | [#135](https://github.com/Aha43/FriendlyGames/issues/135) | Multiplayer resignation rules/save/backend. Owner-deploy before step 5. |
| 5 | [#136](https://github.com/Aha43/FriendlyGames/issues/136) | Resign from Yatzy, continue with remaining players, delete finished tables. |
| 6 | [#137](https://github.com/Aha43/FriendlyGames/issues/137) | Profile-deletion contract/backend, reusing resignation. Owner-deploy before step 7. |
| 7 | [#138](https://github.com/Aha43/FriendlyGames/issues/138) | Impact preview, typed-email deletion confirmation and all-device logout handling. |
| 8 | [#140](https://github.com/Aha43/FriendlyGames/issues/140) | Four seasonal backgrounds and deterministic switching. |
| 9 | [#141](https://github.com/Aha43/FriendlyGames/issues/141) | Integrated qualification, owner observations and release preparation. |

One issue, focused branch and review at a time. The version milestone is
[v0.7.0 — Joining and leaving the table](https://github.com/Aha43/FriendlyGames/milestone/11).
Do not bump package versions before the release issue or merge/deploy by inference.

## Agreed product decisions

Every invited player explicitly accepts before a **new** game starts, including
previous opponents, connected friends and rematches. Creating expresses the
host's readiness. In a multiplayer challenge every guest must accept; one decline
cancels the whole challenge and notifies the host. The reason is optional, with
friendly presets or a short plain-text explanation. Notices are in the app,
not email or push. They survive refresh until acknowledged. No loss is recorded
for a declined challenge. The host may cancel a pending challenge; an accepted
guest may still decline until activation. Notify the host and guests who already
accepted when a challenge is cancelled, rather than silently removing it.

The creator may also cancel a legacy waiting chess/Chess960 game that nobody
has joined, including one with a saved White opening. This is an explicit
cancellation, not resignation or a loss. Invalidate its link and prevent late
creation retries from recreating it. Race cancellation against joining: either
cancellation wins or joining wins and cancellation is refused. #133 supplies the
backend; #134 supplies confirmation and UI. Other existing waiting, active and
finished games keep their current behavior. Do not retrofit acceptance or reset an existing board/table. In particular, preserve the
reviewed White-opening-before-join behavior on legacy waiting chess games.
Games never expire through inactivity: the nephew can return after weeks at sea.
Challenges do not silently time out either. The 30-day rule for unused,
game-independent friend links remains separate and unchanged.

Any active Yatzy participant may resign, on or off their turn. Their recorded
scores remain marked **Resigned**, they leave the turn rotation, and the others
continue. Preserve throw history; an unfinished turn is not fabricated into a
score. When only one non-resigned player remains, the table ends with a win by
resignation, not by partial points. Resigned players cannot win a normal
points/token ranking. Specify no-survivor and completed-scorecard cases in the
rules contract, without inventing a ranking among resigned players. Ordinary
chess and Chess960 resignation keep their existing semantics.

Profile deletion first explains the games and invitations affected and requires
explicit confirmation by typing the current account email. The server checks
this against the authenticated caller using the existing email comparison rule;
this prevents accidents, not impersonation under the prototype trust model.
Never put the confirmation email in a URL, log or persistent browser storage.
Proceeding resigns ongoing participation and removes the account's email, device access on every browser, connections and pending
invitations. Also scrub matching recipient email values from other players’
unredeemed invitations and define their unavailable/cancelled behavior without
leaking the address. Shared games/history retain anonymous participation, not
the old name/email. Several deleted participants remain distinguishable by anonymous
seat labels within a game (for example Deleted player 1 and 2), without reusing
a globally unique display name. This does not delete other players' games.
A minimal non-login identity may remain to preserve foreign keys. A later signup with the same email
is a new player and cannot recover that history or relationships. The owner
accepts the current trust-based email-entry access boundary; verified login is
not added here. Document backup retention honestly rather than claiming all
historical copies disappear.

## Contract and compatibility gates

#133 begins by proposing exact storage, APIs, transition/error names and client
capabilities for review. Today direct starts and Yatzy seat everyone immediately;
acceptance is a real lifecycle change. Cover all creation paths, rematches,
link preview/onboarding, guest authorization, eligibility and host notifications.
Pending/declined challenges must not count as shared play or create previous
opponents. Friend connections remain independent of challenges and games.

The owner selected a three-step challenge rollout, replacing the original
immediate old-client refusal:

1. Deploy #133 with opt-in challenge support; existing creation paths still work
   unchanged. Games made through those paths during this interval are legacy games.
2. Merge #134 so the site uses challenges for new starts, including rematches.
3. The owner explicitly cuts over the backend, recorded in deployment.md. Only
   then refuse legacy immediate-start requests with an actionable reload message.

The cutover must be deliberate, durable, inspectable and tested, not an automatic
side effect of migration, deployment or a client declaration. Propose the exact
mechanism in #133. Verify the actual v0.6.0 build against the new backend before
and after cutover, rather than relying only on hand-written old-client fixtures.
After cutover old tabs cannot bypass acceptance. Existing games, including those
created in the compatibility interval, remain playable under their old contract.
An old guest tab cannot see new challenges until updated; the host sees which
players are still awaited.

Prefer separate challenge records so pending/declined states stay out of old
clients' games/history. Reuse one client contract declaration and reload response
where practical. Define converging rematch requests: one challenge, with neither
request silently serving as guest acceptance. Add new challenge-link routes to
the phone launch exceptions and provide a readable fallback for old clients.
#135 protects old Yatzy clients from reinterpreting saves with resigned seats:
serve a safe unsupported/update view instead of an incorrect board/turn/ranking.
#137 specifies the minimal retained identity and handling of frozen finished
rows. Stop for review of those choices rather than repairing production data.

Use atomic revision-based changes, safe retries and deterministic two-connection
race tests. Cover final accept vs decline; activation vs action; repeat create
after cancellation/deletion; resignation vs throw/score; profile deletion vs
new game, acceptance, credentials and connections. Profile confirmation must be
refreshed if its effects materially changed, including wins by resignation
awarded to opponents. Completion recovery after credential revocation must not
retain usable account access. A lost response never licenses a
second game, second resignation or fresh signup.

Existing finished-game deletion is retained, including deletion for everyone,
last-shared-game warnings, durable connections, rematch independence and request
tombstones. A Yatzy table ended by resignation is finished and therefore deletable.
No generic delete for active games, personal archive or automatic cleanup is added.

## Version and seasons

Show the version from package.json alongside the frontend commit hash. During
feature work this remains 0.6.0; #141 prepares 0.7.0. Neither the footer version
nor a green PR proves which backend runs.

Add winter, spring and summer artwork alongside autumn. Claude presents assets
and provenance for owner review. Owner-confirmed calendar: winter
December–February, spring March–May, summer June–August, autumn September–November,
using Europe/Oslo calendar dates for everyone. No location collection. December
shows winter. Check the date on load and foreground return without resetting
play or changing game controls during an action. Prefer original code-drawn
artwork matching the current park and respect reduced-motion settings. Keep
background selection independent of saved games; check
all boards/cards on desktop and 320px phones for readability and asset size.

## Deployment and acceptance

Each backend contract is reviewed, merged and owner-deployed before its UI is
merged; merging auto-publishes the site. Challenge enforcement additionally waits
for the explicit owner cutover described above. Rehearse migrations with old saved data,
test both mixed-version directions and document the earliest safe rollback for
each new state. Rollback must not restore deleted private data or undo a real
resignation. Never declare an arbitrary older function safe by reasoning alone.
Record actual site/backend commits and pre-migration backups in deployment.md.

Use make check and affected real-stack backend/browser jobs on current PR heads;
stand-in runs are supplementary and must be disclosed. Preserve all three games,
history/replay, rematches, local saves, onboarding, friend links, pending-email
privacy, phone launch and deletion. Test migrations and races through the real
API. Inspect desktop, phone, keyboard and long names/messages. Use disposable
fixtures; no production-writing tests or real-game repairs by default.

#141 records integrated CI and requests owner observations with deliberately
chosen test accounts: accept/decline, a three-player resignation with continued
play, profile deletion while the other player retains history, winter legibility,
and existing real games still intact. Owner authorises any live writes, accepts
the release and merge, then runs make release. Record publication before asking
to close the milestone. #11 and #116 remain separate.

## Road to 1.0.0

The owner's document proposes 0.8.0 chess colour/rematch choices, 0.9.0 Maxi Yatzy
and house-rule work, 0.10.0 player voice, and 0.11.0 a two-player word game.
These are provisional destinations, not assigned implementation work or a promise
that each takes one sprint. Resolve Yatzy-rule contradictions in that later plan;
do not change current bonuses/banked throws or reinterpret ongoing games here.

1.0.0 is the intended friends-and-family readiness release: friends can join,
understand the offered games, play reliably, decline/resign and manage their
account without awkward workarounds, with history preserved and trust-based
access limits explained. The owner decides its final scope and acceptance.
No new game, chat/voice, ratings, verified authentication, deployment orchestration,
broader invitation management or automatic upstream publication is authorised by
this sprint. Those remain separately selected work.

## Planning review alignment (2026-12-02)

Claude reviewed be6043a in PR #142. Owner decisions recorded in comments
7345266866 and 7345308234 are incorporated above and in the issues: version
first, seasons step 8, December–February winter, typed email, phased cutover,
pending-challenge host cancellation, unjoined legacy-game cancellation, and
recipient-email scrubbing. This updated head still requires review and owner
merge approval. After merge start #139, not #133; #133 follows with its contract
proposal gate. No implementation or production change is made by this plan.

## Integrated result (#141, prepared 2026-12-13)

Delivered in order: #139 (PR #143), #133 (PR #144), #134 (PR #145), #135 (PR #146), #136
(PR #147), #137 (PR #148), #138 (PR #149), #140 (PR #150). The plan came in PR #142.

**What runs live (read 2026-12-13 at about 16:24 UTC, changing nothing):** the site footer
reads "v0.6.0 · Build 4898c98" and shows the winter park; `/health` reports backend
`4317032`, database ok, pooled; `/contract` reports level 3 with challenges, Yatzy
resignation and profile deletion, and `legacyStarts: "allowed"`. `4898c98` is `main` and
the commit this release is prepared from. Nothing under `supabase/` changed after
`4317032`, so the live backend is the backend of the release. The footer shows v0.7.0 once
the release PR is merged and built.

**The challenge cutover had not been made when the release was prepared** (it was made on
2026-12-14; see the end of this section). New starts from the current site go through
challenges, but the backend still accepts the old immediate starts, so a tab from before
#134 that was never reloaded can still start a game without acceptance. Cutting over is the
owner's separate, explicit action (`make cutover-challenges TO=refused`) and is not part of
merging or publishing this release; record the time it prints in
[deployment.md](deployment.md).

What the integrated checks cover, all on disposable data (real-Supabase CI on
`main@4898c98`, [run 49111795097](https://github.com/Aha43/FriendlyGames/actions/runs/49111795097):
check 643, backend 292, migration rehearsal 22, browser journeys 108 on desktop and phone,
the v0.6.0 site against this backend 4, and no unexpected backend error in either runtime
log):

- **Challenges (#133, #134):** Chess, Fischer Random, Yatzy tables and rematches start only
  when every guest has accepted; decline with a preset, an own reason or none; host
  cancellation; a guest who accepted declining before the start; notices that last until
  dismissed; converging rematch requests; lost replies and repeats without a second game;
  and the races between the last acceptance, a decline and a cancellation.
- **Legacy games and the cutover:** cancelling an unjoined waiting game, with and without a
  saved opening, against a simultaneous join; the real v0.6.0 function on the migrated
  schema; and the real v0.6.0 site before and after a local cutover, where legacy starts
  are refused with the reload message and existing games stay playable.
- **Yatzy resignation (#135, #136):** on and off turn, play continuing for the others, the
  last player winning by resignation with no points compared, resignation racing a throw
  and a score, a finished table deleted, and an older client or function leaving such
  tables out instead of misreading them.
- **Profile deletion (#137, #138):** the impact preview, the typed email, refusal when the
  impact changed, lost-answer recovery without a second request or a new signup, sign-out
  on every device, shared games kept under "Deleted player" with distinguishable seats,
  recipient addresses removed from other players' invitations, a new player for the same
  email afterwards, and deletion racing new games, acceptances, credentials and connections.
- **Version and seasons (#139, #140):** version and build in the footer; the Oslo calendar at
  its boundaries including the year's turn; a change of season during a game without
  losing a move; reduced motion; the preview address.
- **Unchanged:** Chess, Fischer Random and Yatzy play, old saves, game invitations by
  email, friend links, player details, history and tallies, finished-game deletion with its
  warning and tombstones, phone launch on *Your games*, and one-device play.

All eight merges of the sprint, and the plan's, passed CI on `main` at the first attempt.

**Rollout as it happened:** each backend before its site, as planned. #133 was deployed on
2026-12-02 between its merge and #134's; #135 on 2026-12-06, four days before #136; #137
on 2026-12-10, two days before #138. In each interval the older site ran on the newer
backend on production. The opposite combination never ran live. The site followed each
merge through Workers Builds. Rows, backups and what was not recorded at the time are in
[deployment.md](deployment.md).

**Migrations and backups:** two migrations, both additive: `20261202120000_challenges.sql`
and `20261210120000_profile_deletion.sql`. A backup precedes each on the owner's computer
(`20261202T164932Z` and `20261210T234253Z`); the schema file of each has the size of the
schema before that migration. #135 has no migration.

**Rollback limits:** the function can return to an earlier one with both migrations kept.
Before #133 it hides pending challenges and allows immediate starts again; before #135 it
leaves tables with a resigned seat out, untouched; before #137 it answers `500` to a start
with a deleted player. No rollback undoes a resignation or restores a deleted profile, and
restoring a backup to bring one back is the owner's decision and has not been rehearsed. No
rollback was exercised on production.

**Owner's observations (acceptance gates):**

- **Playing with Harald on the live site, and winter: reported.** On 2026-12-13 the owner
  wrote that he had been playing with Harald, that all looked good and that it was nice to
  see winter. Not stated: which game, or whether a challenge was accepted in it.
- **The live checks: reported ok.** On 2026-12-13 at 19:35 Oslo time the owner wrote "Live
  checks ok". The checks named to him as acceptance gates were: a challenge through
  acceptance into a game, a Yatzy resignation, existing games intact, profile deletion with
  disposable players, and winter readability. He gave no detail for each, so not stated:
  which games, whether a decline was tried, how many players sat at the Yatzy table, and on
  which devices.
- After his report, at 18:36 UTC, the backend still read `4317032`, healthy, and
  `legacyStarts: "allowed"`: the cutover had not been made.

I made no production-writing check. My own read of the live site was the footer, the season
and the two public backend answers above, in a browser on the owner's computer.

**Limits of this evidence:**

- The deployment rows for this sprint were written on 2026-12-13 from GitHub and from backup
  file names and sizes on the owner's computer. The health reading after the #133 deploy
  was not recorded. For #135 the owner's output of 2026-12-06 confirms backend `9e0e39a`,
  contract level 3 and backup `20261206T165653Z`; an earlier backup from three minutes
  before that merge exists, and what that run was is not known.
- Local runs in the implementation workspace used a stand-in database; CI on real Supabase
  is the authoritative result.
- #116 stays open: its two earlier failures are unexplained. No run on `main` in this sprint
  showed one. The release PR's own run did, in the browser job at `61ec830`
  ([run 49135542145](https://github.com/Aha43/FriendlyGames/actions/runs/49135542145)): on
  the phone, cancelling an unjoined waiting game got no confirmation within 15 seconds and
  passed when the journey was repeated. The runtime log has "user worker failed to respond:
  request cannot be handled because the worker has already retired" at 16:44:39.401 UTC and
  a worker's early termination at 16:44:39.447, the second the cancellation was sent. The
  function logged no error. The backend tests repeat such a refused request once (#130);
  the site in a browser does not. Whether the hosted runtime ever refuses a request this
  way is still not known.
- Not checked on a device: Android, and the seasons on a real phone other than what the
  owner saw.

**Found while preparing:** the first CI run of the release PR failed in the browser job. The
check that builds the real v0.6.0 site compared whole lockfiles, and the version bump itself
made them differ, so it refused to build; the 108 journeys before it had passed. The
comparison now leaves this project's own version number out and still stops on any other
difference, with tests. The mixed-version checks keep v0.6.0 as their baseline (Codex's review of #141).

**Released (2026-12-13):** Codex reviewed the release PR #151 and named the live checks as
acceptance gates. The owner reported "Live checks ok", as recorded above, and the PR was
merged from his GitHub account as `9431c19` at 18:43 UTC, 21 seconds after CI on its head
`ac1ca95` had passed. Workers Builds published `9431c19` (success 18:44 UTC) and CI on
`main@9431c19` passed ([run 49148578313](https://github.com/Aha43/FriendlyGames/actions/runs/49148578313):
check 647, backend 292, migration rehearsal 22, browser journeys 108 with none flaky, the
v0.6.0 site 4, no unexpected backend error). The owner then ran `make release`: annotated
tag `v0.7.0` at `9431c19`, published 19:31 UTC with the changelog section as its notes.
Read afterwards, changing nothing: the live footer shows "v0.7.0 · Build 9431c19" and the
backend is `4317032`, healthy. No backend deploy was made or needed: nothing under
`supabase/` differs between `4317032` and the tag. The details are in
[deployment.md](deployment.md).

At the release the challenge cutover had still not been made: `legacyStarts` read
`"allowed"`.

**Cutover (2026-12-14):** the owner ran `make cutover-challenges TO=refused` at 12:00:16 UTC,
with backend `4317032` and contract level 3. Legacy starts changed from allowed to refused;
nothing else changed. He confirmed: "Works as intended." Read afterwards at 13:46 UTC,
changing nothing: `/contract` reports `legacyStarts: "refused"`, `/health` reports
`4317032`, healthy, and the live footer shows "v0.7.0 · Build 60a4522" (`60a4522` is the
release-record commit, with the site of the tag). From here every new game, table and
rematch starts only when its guests have accepted, also from a tab that was never
reloaded; such a tab is told to reload, except on *Play again*, where a v0.6.0 tab can only
say that the game server didn't answer. Existing games are not affected. Not stated: what
the owner tried to confirm it. `make cutover-challenges TO=allowed` would undo it; that
has not been done.

Closing the milestone is the owner's. #116 stays open, with this release's retired-worker
evidence added to it. #11 stays open.
