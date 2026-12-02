# Sprint 10 — Joining and leaving the table

Proposed v0.7.0, planned 2026-12-02. The owner selected the first section of
[Road to 1.0.0](https://docs.google.com/document/d/1EY5PiGce92GbPpZTKTVEjOOvbr0DDptL3BRUWvtxJcM/edit)
and confirmed the lifecycle decisions below. This document and the milestone's
issues are the execution plan; the Google Doc remains the owner's evolving input.
Claude reviews this planning PR before implementation; the owner approves merge.

## Ordered work

| Order | Issue | Result and gate |
| --- | --- | --- |
| Plan | [#132](https://github.com/Aha43/FriendlyGames/issues/132) | Review this plan, then owner-authorised merge. |
| 1 | [#133](https://github.com/Aha43/FriendlyGames/issues/133) | Challenge state/save/API contract, then backend. Review the concrete contract before implementation; owner-deploy before step 2. |
| 2 | [#134](https://github.com/Aha43/FriendlyGames/issues/134) | Challenge list, explicit acceptance, decline and host notices. |
| 3 | [#135](https://github.com/Aha43/FriendlyGames/issues/135) | Multiplayer resignation rules/save/backend. Owner-deploy before step 4. |
| 4 | [#136](https://github.com/Aha43/FriendlyGames/issues/136) | Resign from Yatzy, continue with remaining players, delete finished tables. |
| 5 | [#137](https://github.com/Aha43/FriendlyGames/issues/137) | Profile-deletion contract/backend, reusing resignation. Owner-deploy before step 6. |
| 6 | [#138](https://github.com/Aha43/FriendlyGames/issues/138) | Impact preview, explicit profile-deletion confirmation and all-device logout handling. |
| 7 | [#139](https://github.com/Aha43/FriendlyGames/issues/139) | Package version alongside frontend build hash. |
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
for a declined challenge.

Existing waiting, active and finished games keep their current behavior. Do not
retrofit acceptance or reset an existing board/table. In particular, preserve the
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
explicit confirmation. Proceeding resigns ongoing participation and removes the
account's email, device access on every browser, connections and pending
invitations. Shared games/history retain anonymous participation, not the old
name/email. This does not delete other players' games. A minimal non-login
identity may remain to preserve foreign keys. A later signup with the same email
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

Old cached clients must not bypass acceptance, play an unaccepted game or crash
on new states. Specify a compatible transition/capability gate or actionable
reload refusal before rollout. Do not silently pretend that an old site's
immediate-start request was explicit guest consent. #135 similarly protects old
Yatzy clients from reinterpreting saves with resigned seats. #137 specifies the
minimal retained identity and handling of frozen finished rows, plus cancellation
of legacy waiting games without deleting another player's history. Stop for
review of those choices rather than repairing production data to fit a design.

Use atomic revision-based changes, safe retries and deterministic two-connection
race tests. Cover final accept vs decline; activation vs action; repeat create
after cancellation/deletion; resignation vs throw/score; profile deletion vs
new game, acceptance, credentials and connections. Profile confirmation must be
refreshed if its effects materially changed. A lost response never licenses a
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
and provenance for owner review. Proposed simple calendar for review: winter
December–February, spring March–May, summer June–August, autumn September–November,
using Europe/Oslo calendar dates for everyone. No location collection. December
should show winter. Keep background selection independent of saved games; check
all boards/cards on desktop and 320px phones for readability and asset size.

## Deployment and acceptance

Each backend contract is reviewed, merged and owner-deployed before its UI is
merged; merging auto-publishes the site. Rehearse migrations with old saved data,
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
waiting-invitation withdrawal or automatic upstream publication is authorised by
this sprint. Those remain separately selected work.
