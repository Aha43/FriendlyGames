# Roadmap

GitHub milestones name the **version we are working towards**. Sprints are small,
ordered steps towards that version. Every coding issue has a version milestone
and a place in the ordered sprint plan before implementation starts. Sprint and
area labels are optional navigation aids. A version may take several sprints.
One issue still means one branch and one focused PR.

## Version direction

| Version | Result | Route and evidence |
| --- | --- | --- |
| [v0.1.0 — First game with Harald](https://github.com/Aha43/FriendlyGames/milestone/3) | The deployed friends-only chess baseline. | Historical Sprints 1–2, unique email and email entry. The real game with Harald remains underway; [#11](https://github.com/Aha43/FriendlyGames/issues/11) stays open until finished-game, resume and shared-history acceptance is confirmed. |
| [v0.1.1 — Correct starts and repeatable development](https://github.com/Aha43/FriendlyGames/milestone/4) | Correct starts and repeatable development. | Released; historical [Sprint 3](sprint-03.md), tag/release and actual deployments recorded separately. |
| [v0.1.2 — Captured pieces at a glance](https://github.com/Aha43/FriendlyGames/milestone/6) | Captured pieces visible in existing/new games and replay. | Released; historical [Sprint 4](sprint-04.md), with the owner's real-game observation recorded. |
| [v0.2.0 — Chess and Fischer Random](https://github.com/Aha43/FriendlyGames/milestone/5) | Two persisted game types, shared services and correct type-specific rules; first release via `make release`. | Released through owner-run `make release`; [Sprint 5](sprint-05.md), tag `v0.2.0` at `2613fec`, and actual deployments recorded separately. [Architecture](game-types.md). |
| [v0.3.0 — Play again with friends](https://github.com/Aha43/FriendlyGames/milestone/7) | Game creation with previous opponents by name, without another email invitation. | Released through owner-run `make release`; [Sprint 6](sprint-06.md), tag `v0.3.0` at `e5e169d`, and actual deployments recorded separately. |
| [v0.4.0 — Yatzy with friends](https://github.com/Aha43/FriendlyGames/milestone/8) | Five-dice Yatzy with banked throws and tables for two to four players. | Released through owner-run `make release`; [Sprint 7](sprint-07.md), tag `v0.4.0` at `883313b`, and actual deployments recorded separately. |
| [v0.5.0 — Finished game cleanup](https://github.com/Aha43/FriendlyGames/milestone/9) | Finished shared-game deletion, the chess join/opening fix and clearer one-device play wording. | Released through owner-run `make release`; [Sprint 8](sprint-08.md), tag `v0.5.0` at `81e0b98`, and actual deployments recorded separately. |
| [v0.6.0 — Invite friends before choosing a game](https://github.com/Aha43/FriendlyGames/milestone/10) | Connect friends, open on Your games, show player details and pending recipient emails. | Released through owner-run `make release`; [Sprint 9](sprint-09.md), tag `v0.6.0` at `b145194`, and actual deployments recorded separately. #116 stays open. |
| [v0.7.0 — Joining and leaving the table](https://github.com/Aha43/FriendlyGames/milestone/11) | Explicit challenges, multiplayer resignation, profile deletion with anonymous history, visible version and four seasons. | Released through owner-run `make release`; [Sprint 10](sprint-10.md), tag `v0.7.0` at `9431c19`, and actual deployments recorded separately. The owner cut over to challenges only on 2026-12-14 at 12:00:16 UTC. #116 stays open. |
| [v0.8.0 — Less scrolling, easier play](https://github.com/Aha43/FriendlyGames/milestone/12) | Shorter Your games, focused starts and board/dice-first layouts accommodating future game families. | Released 2026-12-19 through owner-run `make release`; [Sprint 11](sprint-11.md), tag `v0.8.0` at `efe16b7`, site only on backend `4317032`; actual deployments recorded [separately](deployment.md). |
| [v0.9.0 — Word duel with friends](https://github.com/Aha43/FriendlyGames/milestone/13) | Head-to-head five-letter guessing in Norwegian and English, without dictionaries, plus Log out of this browser. | Released 2026-12-23; [Sprint 12](sprint-12.md), tag `v0.9.0` at `eae2510`, site on backend `a5faad9` (deployed 2026-12-20, with one migration); actual deployments recorded separately in [deployment.md](deployment.md). |
| [v0.10.0 — A voice at the table](https://github.com/Aha43/FriendlyGames/milestone/14) | One current statement per participant and five-second Undo before sending in shared Chess/Fischer Random. | [Sprint 13](sprint-13.md) (#187–#192): all of it is live (statements on backend `687a0c8` and site `b5d4cbe` since 2026-12-24; the chess grace setting on backend `1b03274` since 2026-12-25 and Undo before sending on site `dd5797b` since 2026-12-26, two migrations). **Released 2026-12-29**: tag `v0.10.0` on `5d6640d`, site `5d6640d`, backend `1b03274`, no deploy with the release (#192); the owner accepted it with several live checks unreported, listed in the sprint record. The milestone is open; closing it is the owner's. Actual deployments are recorded in [deployment.md](deployment.md). |
| [v0.11.0 — Across the table](https://github.com/Aha43/FriendlyGames/milestone/15) | Face each player and a board-only view for one-device Chess and Fischer Random, suited to an iPad laid flat between two people. | [Sprint 14](sprint-14.md): #204 merged as `51ffb5d`; owner-selected #209 extends board coordinates and move labels before #205 Board only, then #206 qualification. Claude reviews the plan amendment before owner merge and #209 implementation; real-iPad Safari trial before acceptance. Site only. |

`package.json` is the source version; read it rather than maintaining a second
current-version value here. It is not proof of a tag/release or first-game acceptance. Actual
site/backend commits are in [deployment.md](deployment.md). Patch work can ship
while first-game acceptance remains pending; do not close that issue just because
a patch or CI run passed.

Older GitHub milestones named Sprint 1 and Sprint 2 are historical planning
records. Do not assign new work to them. Version milestones and sprint plans are
the convention from Sprint 3 onwards; historical sprint documents stay intact.

## Road to 1.0.0

The owner’s [roadmap input](https://docs.google.com/document/d/1EY5PiGce92GbPpZTKTVEjOOvbr0DDptL3BRUWvtxJcM/edit)
names 1.0.0 as the friends-and-family readiness destination. After Sprint 10,
the owner selected the shorter-page UI as 0.8.0 (Sprint 11). The owner then selected
Word duel and Log out as 0.9.0 (Sprint 12), and then statements at the table plus
Undo before sending as 0.10.0 (Sprint 13, released), followed by one-device
Across the table as 0.11.0 (proposed Sprint 14), superseding the provisional
order of later releases. Chess colour/rematch choices and Maxi Yatzy remain
deferred without promised versions. Setter-and-guesser and dictionary checking
are later word-game variants/improvements. Plan and accept each release separately;
0.10.0 does not imply that the 1.0 readiness target has been met.

## Planning rules

- Codex plans the next coherent result, writes acceptance criteria and orders the
  sprint. Claude codes/tests one selected issue at a time. Codex reviews the exact
  PR head. The owner decides scope, acceptance, merge and release.
- Create a feature/maintenance issue (`enhancement`) or fault issue (`bug`) before
  coding. Docs-only planning can use `documentation`. Assign a version milestone
  and list selected work in its sprint plan. `area:*` and `sprint:NN` labels can
  help navigation but do not decide whether work is allowed or make CI fail.
- Backlog ideas may remain unassigned. They cannot be implemented until selected.
  Bugs are triaged as bugs even when found during a feature; do not hide them in
  unrelated PRs. An urgent regression can have an expedited patch issue/PR with
  its own reproducer, verification and owner shipping approval.
- Read-only investigation of an active game can start before tooling or a planning
  merge. It must not issue sign-ins, create players/games, submit moves or repair
  data. A confirmed live bug need not wait for Makefile/CI improvements.
- Do not add games, ratings, clocks, park navigation or authentication to a sprint
  by inference. Email-only prototype access remains the explicit owner decision.

## Versions and releases

Use `0.MINOR.PATCH`: patches for fixes/maintenance, minors for a coherent new
product capability. Bump versions in an agreed release issue/PR, not every feature
commit. Update `package.json` and `package-lock.json` together; do not add a
competing `VERSION` file. User-visible work accumulates under `Unreleased` in
[CHANGELOG.md](../CHANGELOG.md).

At a release boundary review the integrated result, record checks and limitations,
prepare version/changelog and deployment order, then obtain the owner's decision.
A tag such as `v0.1.1` points at the accepted release commit. Tags/releases are
explicit owner-authorised actions; this roadmap creates neither.

Merging already auto-publishes the frontend through Workers Builds. Backend
deployment remains separate and guarded. Plan compatible schema/API changes and
deployment order; record separate frontend/backend commits when they differ.
A local version or green PR is not proof of deployed state.

[Release command #49](https://github.com/Aha43/FriendlyGames/issues/49) shipped
with Sprint 5: v0.2.0 was the first release published by the explicit owner-run
`make release`. It does not deploy. [Deployment orchestration #37](https://github.com/Aha43/FriendlyGames/issues/37),
[pin explanations #20](https://github.com/Aha43/FriendlyGames/issues/20) and
[colour choice #38](https://github.com/Aha43/FriendlyGames/issues/38) remain
unscheduled backlog. Keep the existing deployment procedure and disclose its gap;
no Cloudflare setting changes by inference.

## Sources

NamWeb's `docs/ops/workflow.md` supplies the short local-to-production path,
separate treatment of frontend and migrations, backups and smoke verification.
JUranometria's `docs/development.md` and Makefile supply focused issue work,
meaningful evidence, human commands and deliberate releases. FriendlyGames keeps
per-issue branches and its existing full PR checks; it does not copy sprint-sized
branches, desktop packaging, CI classification or automatic-review machinery.
