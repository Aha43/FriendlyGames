# Development workflow

The [roadmap](roadmap.md) names version destinations. The active route is
[Sprint 13](sprint-13.md), v0.10.0 — A voice at the table: one replaceable statement
per player and Undo before sending for both shared chess types. The statement backend
(#188, [decision 0005](decisions/0005-game-statements.md)) is deployed (`687a0c8`) and its
screen (#189) is live (`b5d4cbe`). The chess grace setting's backend (#190,
[decision 0006](decisions/0006-chess-grace-setting.md)) is deployed (`1b03274`) and the Undo
screen (#191) is live (`dd5797b`), accepted after the owner's iPhone trial. Version
0.10.0 is released (tag 5d6640d, backend 1b03274); closing its milestone is the owner's.
[Sprint 12](sprint-12.md) records released v0.9.0 (tag eae2510, backend a5faad9).
[Sprint 11](sprint-11.md) records released v0.8.0 — Less scrolling, easier play.
Sprint 10 records released v0.7.0
and its completed challenge cutover of 2026-12-14. Sprint 9
records the released v0.6.0. Sprint 5 records the [deployed chess-family boundary](game-types.md),
Sprint 6 records the previous-opponent picker, and Sprint 7 records Yatzy.

## Planning and implementation

Codex plans product/architecture, writes acceptance criteria and reviews. Claude
implements and tests. The owner chooses tradeoffs and approves acceptance, merge
and release. Those are distinct decisions: a Codex approval does not merge or
ship anything by itself.

1. Record a feature, bug or maintenance result as a GitHub issue before coding.
2. Assign a version milestone and list it in the ordered sprint plan. Use a work
   type (`enhancement`, `bug` or `documentation`) for clarity. Sprint/area labels
   are optional navigation aids; the sprint plan records membership and order.
3. Start a focused issue branch from current main. Use another worktree if the
   owner's checkout is serving a phone; explain any checkout change.
4. Implement the smallest complete acceptance result. New discoveries become
   separate issues unless needed for this one. Urgent fixes can be expedited,
   but still have an issue, meaningful regression and review.
5. Verify the affected path, update relevant docs and add user-visible work to
   CHANGELOG.md under Unreleased.
6. Open a PR with exactly one primary `Closes #N`; use `Refs #N` for other links.
   Report checks, data/deployment impact and limitations. Stop for review.
7. Codex reviews the current head. Fix findings and report the new head: approval
   of an older commit does not approve the update. The owner authorises merge.

Read-only investigation of a live-game fault can start before the planning PR or
tooling work merges. It must not create sessions/players/games, submit moves or
edit data. A confirmed bug can be fixed first under its existing issue/milestone,
using existing commands; Makefile and CI improvements are not prerequisites.

Exact-head review remains the default for every update, including deployment-log
edits. Re-review can be a short diff check with no repeat of unaffected suites;
there is no automatic documentation exception unless the owner later chooses one.

GitHub issues are the live execution record. The short sprint document records
order, integrated result and acceptance, not daily status. Historical Sprint 1/2
milestones remain records rather than destinations for new work.

## Human commands and checks

The Makefile (#32) is the human entry point; the README lists every command. `make`
alone shows help. Each target delegates to an npm script or `scripts/`, and CI calls
the same targets (`make check`, `make up`, `make test-backend`, `make e2e`), so local
and CI logic cannot drift. Typical local loop:

```bash
make setup && make up        # once, then whenever Docker was restarted
make dev                     # or make phone
make verify                  # check, backend and browser tests, stopping at the first failure
make down                    # keeps local data
```

`make verify` never touches production or resets a database. Production commands
(`prod-status`, `backup`, `deploy-backend`, `prod-e2e`) are separate, named targets the
owner runs deliberately. `tests/tooling/makefile.test.ts` runs the Makefile with stub
tools to keep these properties.

Keep existing check/backend/e2e CI jobs and meaningful assertions. Backend and
browser jobs start fresh local Supabase stacks in CI, never production. Add a
regression through the actual failing path: a green test with no observed event
is not evidence. Inspect visual changes on desktop and phone. Report failures
and flaky reruns honestly. Run checks appropriate to the change; do not repeat
broad suites after sufficient evidence unless something changes.

When an implementer cannot run real Supabase (for example blocked image
registries), say exactly what ran and what did not. A Node/Postgres stand-in can
help development but is supplementary; the current-head CI backend/e2e jobs on
real Supabase are authoritative. Codex may verify on a real local stack too.
Do not weaken real-stack CI or repeatedly retry a known inaccessible registry.

**Backend failure evidence** (#120, for #116). A `500` the API did not mean to give is
traceable in CI without publishing anything private:

- The function logs one line per unexpected error: an `id`, the route pattern (`DELETE
  /games/:id`, never IDs or the query), and the error's class, code (a Postgres SQLSTATE or a
  driver code), severity, routine, table and constraint, with a reduced message. It never logs
  bodies, headers, or an error's detail, hint or query. The same `errorId` is in the `500`
  answer, so an answer without one did not come from the function's own error handling.
- The backend test client prints one line for any `5xx`: method, route pattern, status, code,
  `errorId`, and `handler=yes|no`. The test's own assertion still fails.
- `make backend-errors` reads the runtime's whole log, not its last lines. CI runs it after
  `make test-backend` whether or not the tests passed. It expects the one failure
  `tests/backend/migrations/diagnostics.test.ts` makes on purpose, which shows on every run
  that the evidence path works, and it fails the job on any other unexpected error, also when
  every test passed. After the browser journeys it only reports, as a warning: the site repeats
  a failed read, which would otherwise hide it.
- `make backend-errors` saves the runtime's log to a file first and checks that file
  (`scripts/backend-errors.sh`). If the checker itself is killed (it once aborted in CI with a
  memory error before printing anything), that is reported as a fault in the check, and it is
  run once more on the same saved log. Reading a saved log again cannot hide a backend failure.
  If the log cannot be read, or the checker dies twice, the backend job fails with "Nothing was
  checked".
- Mixed versions are tested with the real earlier releases, not imitations (#133, #176, #188).
  `tests/previous-release.ts` names each release by two full commits, its site and the
  backend that was live with it (v0.6.0: `b145194` for both; v0.8.0: site `efe16b7`, backend
  `4317032`; v0.9.0: site `eae2510`, backend `a5faad9`), and extracts each from git into its own directory, `.cache/<version>/site` and
  `.cache/<version>/backend` (fetching that one commit in a shallow clone). Nothing of one
  release is built or loaded from the other's files. `node scripts/previous-site.ts <version>`
  builds a release's site with the dependencies installed here, and stops if that release's
  lockfile names others (this project's own version aside): the check is made for each
  release on its own, and `tests/tooling/previous-site.test.ts` makes it again without a
  build. The migration rehearsals run the v0.6.0, the v0.8.0 or the v0.9.0 function on the
  migrated schema. `make e2e-legacy` runs the released sites against the local backend, each on
  its own port with its own tests (`e2e-legacy/v0.6.0`, `e2e-legacy/v0.8.0`,
  `e2e-legacy/v0.9.0`): v0.6.0 before and after the challenge cutover, v0.8.0 with Word duels
  in the database, v0.9.0 with statements in the database. It flips the local
  cutover switch and puts it back, and refuses anything but a local backend.
- Do not add retries to backend tests or widen expected statuses to get past such a failure.
  There is exactly one repeat, in the test client itself (#130): the Supabase CLI's local
  function server recycles a function worker after one second of accumulated CPU time, and
  answers `500` to a request that reaches the worker in that moment, before the function runs
  (#116 has the sources and a reproduction). The client recognises that one answer (the main
  service's generic `500`, no `error` object, a `trace` that starts with
  `WorkerAlreadyRetired: request cannot be handled because the worker has already retired`),
  sends the same request once more, byte for byte, and prints
  `[backend test] runtime refused the request because its worker had retired; repeated once: …`
  with a running count. A second refusal, any other `500`, a `503` and every error of the game
  API itself still fail the test. The runtime's own "already retired" lines stay in the
  `make backend-errors` report. The browser journeys are not changed.

**PR tracking** (`.github/workflows/pr-tracking.yml`, #36) checks every pull request:
exactly one primary closing reference (`Closes #N`, or GitHub's other closing words) to an
issue in this repository, and that issue has a version milestone (`v0.1.1 — …`, not an old
`Sprint N — …` one). Other issues use `Refs #N`. Comments and code in the description are
ignored, so the template's guidance doesn't count. Labels, sprint and area are not
checked; sprint membership stays in the plan and review. The check runs when a PR is
opened, its description is edited or its branch is updated. **It does not rerun when the
issue's milestone changes**: re-run the failed job afterwards (Actions → the run →
Re-run jobs, or `gh run rerun <run-id>`). It has only read access; the logic is in
`scripts/pr-tracking.ts`, with fixture tests in `tests/tooling/`.

Do not claim branch protection or automated Codex review is configured when it has not
been verified. Any future review loop must be bounded and tied to the current head.

## Releases and production

`package.json` is the source version. A release issue prepares a patch/minor bump,
matching lockfile, changelog, integrated checks and deployment order. The owner
authorises tags, publishing and milestone acceptance. #74 prepares v0.3.0;
#56 qualified the released v0.2.0, the first owner-run `make release` (#49).
Version acceptance does not by itself close the original real-game acceptance
#11; check its finished-game, resume and history criteria separately.

Merging to main **auto-deploys the frontend** through Workers Builds. Treat merge
approval accordingly. Backend/function/schema changes are a separate deliberate
deployment: back up first, prefer additive compatible migrations, rehearse
existing-data cases and plan the site/backend order. The prototype has one hosted
backend and local development; do not provision staging or paid services by inference.

Future #37 will prepare an explicit backup → backend → site release path and
review the corresponding publishing settings. It remains outside Sprint 6;
no current Cloudflare setting is changed by this plan. For previous-opponent
creation, owner-deploy the reviewed #76 name constraint and #72 backend before
merging the #73 UI that exposes the new path. A duplicate-name preflight must
stop for owner-reviewed reconciliation; never change existing players by inference.

Use [deployment.md](deployment.md) for actual commands, secrets, rollback and the
deployed-version log. Local version/HEAD, green CI or a preview does not prove
what production runs. Verify actual site/backend commits; they may differ for
frontend-only work. Production journeys write fresh throwaway players/games and
are explicitly owner-authorised, never part of routine local verify.

Do not reset or rewrite the live dogfooding game as a code fix. A data repair gets
a concrete reviewed proposal and owner approval, preserving players, moves and
history. Never log private emails, credentials or invitations.

## Hosting and repository decisions

The owner made the repository public and approved GPL-3.0-or-later for #55;
see LICENSE and [source-publication.md](source-publication.md). Third-party
assets retain their recorded licences. Supabase hosts the backend and Cloudflare
Workers hosts the site. Future licence/visibility/access changes and new cloud
resources remain owner decisions; a tooling limitation is not authorization.
Never put backups, credentials, private emails or player data in public history.
