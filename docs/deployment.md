# Deployment

FriendlyGames runs as a static site on a **Cloudflare Worker** (static assets only, configured
in `wrangler.jsonc`) that calls the `game-api` **Supabase Edge Function**, which owns a hosted
**Supabase Postgres** database. Cloudflare now recommends Workers over Pages for new projects
("Start new projects with Workers", developers.cloudflare.com/pages); NamWeb still uses Pages,
and its `docs/ops/go-live-playbook.md` remains useful for the Supabase side.

```
browser ──HTTPS──▶ friendlygames.<subdomain>.workers.dev (Cloudflare Worker, static dist/)
   │
   └──HTTPS──▶ <ref>.supabase.co/functions/v1/game-api ──▶ Postgres (same project)
```

## Environments

| | Site | API | Database |
|---|---|---|---|
| Local | `npm run dev` (5173) | `supabase start` (56321) | local container, reset freely |
| Production | Cloudflare Worker, built from `main` | hosted Edge Function (Frankfurt) | hosted Postgres (Frankfurt) |
| Worker previews (other branches, if enabled) | their own preview URL | production API, but **blocked by CORS** | — |

There is no staging backend. Preview deployments show the UI and local play only: the
production API allows browser calls from the production origin alone, so a preview cannot
read or write real games.

## Configuration and secrets

Nothing secret is in the repository.

| Name | Where | Value |
|---|---|---|
| `VITE_GAME_API_URL` | Worker → Settings → Build → **Build variables and secrets** (build-time; Workers keeps these separate from runtime variables) | `https://<ref>.supabase.co/functions/v1/game-api` (public by design: it is in the bundle) |
| `NODE_VERSION` | Worker build variables | `24` |
| `ALLOWED_ORIGINS` | Supabase function secret (set by the deploy script) | the site origin, e.g. `https://friendlygames.<subdomain>.workers.dev` |
| `GAME_API_COMMIT` | Supabase function secret (set by the deploy script) | deployed commit, reported by `GET /health` |
| `GAME_DB_POOLER_URL` | Supabase function secret, **set by the owner** (contains the database password) | the pooler in transaction mode: `postgresql://postgres.<ref>:<password>@aws-1-eu-central-1.pooler.supabase.com:6543/postgres` |
| `SUPABASE_DB_URL` | provided by Supabase to functions | used only locally and in CI; production uses the pooler |
| Database password | owner's password manager | set at project creation; `supabase link` asks for it |
| Supabase access token | Supabase CLI login on the owner's machine (`supabase login`) | never in the repo or CI |
| `GAME_API_HEALTH_URL` | GitHub → repository **variable** (optional) | `https://<ref>.supabase.co/functions/v1/game-api/health`; enables the daily keep-alive |

Never add `[edge_runtime.secrets]` to `supabase/config.toml`: `supabase secrets set` uploads
them to the hosted project as well (this broke the first deploy; see docs/backend.md).

## First-time setup (owner)

These create accounts' resources and need the owner's credentials. Claude prepares and
verifies; the owner performs or authorises each step.

1. **Supabase project:** dashboard → New project in the owner's organisation. Name
   `friendlygames`, an EU region (the project was created in **Central EU, Frankfurt**), a
   strong database password (save it), *Enable automatic RLS* on. Plan: see "Plan and limits".
2. **CLI login and link**, in a terminal at the repository root:
   ```bash
   supabase login
   supabase link --project-ref <ref>
   ```
3. **Database connection secret** (owner, in a terminal at the repository root). The command
   asks for the database password without echoing it, URL-encodes it and keeps it out of the
   shell history:
   ```bash
   PW=$(python3 -c 'import getpass, urllib.parse; print(urllib.parse.quote(getpass.getpass("Database password: "), safe=""))') && supabase secrets set "GAME_DB_POOLER_URL=postgresql://postgres.<ref>:${PW}@aws-1-eu-central-1.pooler.supabase.com:6543/postgres" --project-ref <ref>; unset PW
   ```
   Check the pooler host in the dashboard (Connect → Transaction pooler) if the region differs.
4. **Backend deploy** from an up-to-date, clean `main`:
   ```bash
   make deploy-backend   # site origin defaults to the live site; SITE_ORIGIN=… make deploy-backend overrides
   ```
5. **Cloudflare Worker:** Workers & Pages → Create → *Import a repository* → GitHub →
   `Aha43/FriendlyGames` (grant the Cloudflare GitHub app access to this private repository
   under GitHub → Settings → Applications → Installed GitHub Apps → Configure; the repository
   stays private). Worker name `friendlygames` (must match `wrangler.jsonc`), build command
   `npm run build`, deploy command `npx wrangler deploy` (the default), build variables from
   the table above. Under Settings → Build → Branch control the production branch is `main`.
6. If the `workers.dev` address differs from the `SITE_ORIGIN` used in step 3, update it:
   `supabase secrets set ALLOWED_ORIGINS=<site origin> --project-ref <ref>`.
7. **Verify** (below), then record the deployment.

## Releasing a change

Merging to `main` makes Workers Builds build and publish the site automatically. Backend
changes are deliberate:

1. Keep migrations and API changes **backward compatible** with the site already live (add,
   don't rename or remove in the same step), because the site and backend deploy separately.
2. After merging a PR that touches `supabase/`, run `make deploy-backend` from `main`. It
   first runs the read-only player-name check (`make prod-name-check`, #76) and stops before any
   backup, migration, secret or function change if names collide or the check cannot complete.
3. Run the smoke check and the deployed journeys (below).

### Unique player names (#76): preflight and order

Before deploying the #76 backend, run `make prod-name-check` on the owner's Mac. It runs
`scripts/name-check.sql` on the linked project through `supabase db query --linked` (Supabase
CLI 2.x with `db query`; it uses the existing `supabase login`, no database password), inside a
read-only transaction with a 15 s limit, and prints only player IDs, stored names, game counts and
creation dates. Exit 0 means a read-only check found no collisions; 1 means collisions (listed);
2 means the check could not complete, which is never "clear". If names collide, decide what to
do with each (docs/backend.md, "Unique player names") and run it again; nothing is changed
automatically. Then `make deploy-backend` (which runs the same check again) applies the
migration. The site needs no particular order: old and new pages both work with either backend.
Rollback: the index can be dropped without data loss; no names were rewritten.

### Friend connections (#110): order and rollback

Backend first. The site that offers friend invitations (#111) must not merge before this
backend is live, because it calls endpoints the old function does not have.

1. Merge the #110 PR: the site rebuilds unchanged (no site code in it).
2. Run `make deploy-backend` from `main`: backup, migration
   `20261121120000_friend_connections.sql` (two new tables, no row changes), then the function.
   The function needs the migration, so never deploy it alone.
3. Verify: `/health` reports the new commit; your games and *Play with* look as before (the
   current site does not ask for invitation-only friends, so its list is unchanged).

Rollback: the function can return to `8d4e13c`; leave the migration in place. Friends
connected only by invitation then leave *Play with* until rolled forward. Their connections,
pending links and any games they started are kept.

### Statements screen (#189): order and rollback

Site only: no migration, no function change, no stored value. The backend it needs
(`687a0c8`) is deployed and verified.

1. Merge the #189 PR. Workers Builds publishes the site; nothing else is run.
2. Verify: the footer shows the new build; an existing shared game shows "Voice at the
   table" in its panel; the game plays as before. Writing a statement on the live site is
   the owner's to try, with a friend's agreement or a disposable player.

**Rollback.** Publish the previous site commit. That site asks for no statements and shows
none; statements already written stay in the database and reappear with a site that shows
them. Nothing typed and not sent is kept anywhere, so no site rollback loses saved text.

### Undo before sending screen (#191): order and rollback

Site only: no migration, no function change, no server-stored value. The backend it needs
(`1b03274`, with `moveGrace: true` in `/contract`) is deployed and verified.

1. Merge the #191 PR. Workers Builds publishes the site; nothing else is run.
2. Verify: the footer shows the new build; Start a game offers "Undo before sending" for
   Chess and Fischer Random, checked; an existing chess game says under Game how its moves
   are sent; a move in it waits under the board with Undo and Send now.
3. **Acceptance gate: the owner's trial on a real iPhone in Safari**, with a friend's
   agreement or a disposable player: make a move and let it send; Undo one; Send now one;
   make one, switch app or lock the phone, come back, read the notice and dismiss it; check
   that the countdown and its buttons are not covered as Safari's toolbar moves. The
   automated journeys run in Chromium only and cannot stand in for this.

**Rollback.** Publish the previous site commit. That site offers no choice, shows none and
sends every move at once, in "on" games too; the setting stays with each game and applies
again with a site that knows it. A move waiting in an open tab is on that page only: no
rollback, reload or closed tab can send or lose a saved move. The one thing kept in the
browser is a notice in the tab's session storage (the move's name, the game, the player,
a short fingerprint of the session and why it was not sent), never the credential or
anything that could send the move; it goes with the tab and with the session.

**Limits to know.**

- The hold is the site's, on the device that makes the move: the server never waits. A tab
  opened before this build, and the v0.9.0 and earlier sites, send at once.
- Leaving, hiding, freezing or reloading the page while a move waits cancels it. A timer that
  fires more than two seconds late (a sleeping laptop, a suspended phone) cancels it too
  and does not send on waking.
- After a crash, or a tab the browser discards and never restores, there is nothing to show:
  the move was not sent, and no notice survives the tab.
- If the backend is rolled back to one without the setting, games are read without it: the
  site holds nothing and claims neither setting. A challenge made then with a choice is
  shown as unconfirmed, with the offer to cancel it.

### Chess grace setting backend (#190): order and rollback

One additive migration (`20261225120000_chess_move_grace.sql`: two columns with constant
defaults, two checks, one index made unique, five triggers) and the function. **The site does
not change**: it offers no setting and holds no move until #191. Contract:
[decision 0006](decisions/0006-chess-grace-setting.md).

1. Merge the #190 PR. The site rebuilds and behaves as before.
2. Run `make deploy-backend` from `main`: back up as usual (note the files' names and sizes
   for the record), apply the migration, then deploy the function.
   - The migration's first statement checks that no game is named by two challenges. If one
     is, it **stops there and changes nothing**; nothing is cleaned up automatically. Report
     it instead of repairing by hand.
   - No existing row is rewritten. Every existing game and challenge is "on".
   - Between the two steps the live function runs on the new schema, which is rehearsed with
     `a5faad9` (whose challenge code the live `687a0c8` shares) and changes nothing for it.
3. Verify: `/health` reports the new commit; `GET /contract` shows `moveGrace: true` with
   level 3, `statements: true` and `legacyStarts` still `refused`; an existing chess game
   opens and a move in it is made as before; Voice at the table still works. The site shows
   no setting yet.
4. Only then may #191's screen be merged.

**Rollback.** The function can go back to `687a0c8` or `a5faad9` at any time with the
migration left in place. Those functions do not know the setting and need not: the database
gives a game its challenge's setting and a rematch its finished game's, and keeps both fixed,
whatever function runs. **The setting adds no rollback floor**; the floor stays `a5faad9`,
from Word duel. Rehearsed with `a5faad9`, then rolled forward. The migration is not reversed
once an "off" game exists: its setting would be lost.

**Limits to know.**

- The setting is told, not enforced: the server processes a move the moment it is sent. A
  site from before the setting, or a tab not reloaded, sends at once and shows no setting.
- A rolled-back function that is sent "off" for a new start (only a tab that learned the
  setting before the rollback would send it) makes the challenge "on" and does not say so.
  The database cannot see a field the function drops. This is why #191 must treat an answer
  without `moveGrace` as unconfirmed.
- While the function is rolled back, no site holds a move at all.

### Statements backend (#188): order and rollback

One additive migration (`20261224120000_game_statements.sql`: a new table and two triggers; no
existing row, check or trigger is changed) and the function. **The site does not change**: it
does not ask for statements until #189.

1. Back up as usual, and note the file's name and size for the record.
2. Apply the migration, then deploy the function from the merge commit.
3. Verify: `/health` reports the new commit; `/contract` shows `statements: true` with level 3
   and legacy starts still refused; an existing game opens and plays as before on the live
   site (which is unchanged).
4. Only then may #189's screen be merged.

**Rollback.** The function can go back to `a5faad9` at any time with the migration left in
place: it does not know the table and need not. The database removes statements with a deleted
game and with a deleted profile whatever function runs (rehearsed with `a5faad9` over populated
statements, then rolled forward). **Statements add no rollback floor**; the floor stays
`a5faad9`, from Word duel. The migration itself is not reversed once statements exist: they
would be lost, and no function version needs it reversed.

**Limits to know.**

- Replaced text is not kept by the application. Backups taken while it was current still hold
  it, and a reader's open page shows it until that page next asks.
- A write whose answer is lost and which is then replaced cannot be told apart from one that
  never arrived.
- Whoever can enter a player's email can publish under their name: sign-in is unverified.

### Word duel backend (#176): order and rollback

The PR holds a migration and the function. **The site is not changed and does not offer the
game**: nothing a player can do on the site makes a duel until #177 is merged. Contract:
[decision 0004](decisions/0004-word-duel.md); what the backend does:
[backend.md](backend.md#word-duel-176).

1. Merge the #176 PR. The site rebuilds and behaves as before.
2. Run `make deploy-backend` from `main`. It backs up, applies the migration
   (`20261220120000_wordduel_games.sql`), then deploys the function, in that order. The
   migration widens six checks and adds nothing; no row is rewritten. In the moments between
   the two steps the function that is live (`d28dac7`) runs on the wider checks, which is
   rehearsed (with `4317032`, whose game and profile code it shares) and changes nothing for
   it.
3. Verify: `/health` reports the new commit; `GET /contract` says `wordDuel: true`, level 3,
   and `legacyStarts` as it was (`refused`); your games look as before; make a move in a
   chess game. The site still offers chess, Fischer Random and Yatzy only.

No cutover statement is involved, and nothing in the tests writes to production.

**Rollback.**

- **While no duel exists**, the function can return to `d28dac7` freely. The migration stays:
  the older function works on the wider checks.
- **From the first duel on, the rollback floor is the function of this PR's merge commit**,
  the first duel-aware backend: **`a5faad9`**, deployed on 2026-12-20 (see *Deployed
  versions*).
- **Below the floor with duels in the database** (`d28dac7`, `4317032`): rehearsed with the
  real `4317032` function as a *limited* compatibility check, not a supported state. Data is
  safe and every duel is hidden: lists and history leave them out, a duel named by its ID is
  refused whole (`unsupported_game`), and its row is untouched. But **a player in an
  unfinished duel cannot delete their profile**: the preview and the deletion are refused,
  with a message that says to reload, which does not help while that function is live. The
  remedy is to roll forward to a duel-aware function; then every duel is exactly as it was
  left (rehearsed).
- **The migration is not reversed.** With a duel row present the earlier checks cannot be put
  back, and they need not be.

**Limits to know.**

- The secret words and guesses are in the saved game's record, so **a backup made while a
  duel exists holds them**, for as long as that backup is kept. Ending a duel with no result,
  or deleting a finished one, removes the words from the database and does not reach into a
  backup already made.
- A tab of the v0.8.0 site (or older) is sent nothing of a duel. If its player is in an
  unfinished duel, or has an open challenge to one, *Delete profile* there says it could not
  check and deletes nothing; after a reload the site that knows the game (#177) shows the
  effect. Until #177 is live no such player can exist through the site.
- Games that last changed at the same instant are now listed in one fixed order (by ID).
  Their order was undefined before; nothing else about lists changes.

### Word duel screen (#177): order and rollback

Site only: no migration, no function change, no stored value. The backend it needs
(`a5faad9`) is already deployed and verified.

1. Merge the #177 PR. Workers Builds publishes the site; nothing else is run.
2. Verify: the footer shows the new build; *Start a game* shows a third card, **Word duel**,
   with Norwegian chosen; an existing chess or Yatzy game opens as before. A whole duel is
   tried with disposable players in #178, not as part of this step.

The site offers the game only while `GET /contract` says `wordDuel: true`, which it reads on
loading. On a backend that does not say so the card is absent, a duel that already exists is
still shown if the backend sends it, and a start sent anyway is refused with a message that
nothing was started (the v0.8.0 function refuses it by name; rehearsed).

**Rollback.** Publish the previous site commit (`a5faad9`). The site that does not know the
game is sent nothing of a duel: duels disappear from its lists and reappear, exactly as they
were left, when a site that knows them is published again; the limits for such a site are
those listed for the v0.8.0 site under #176 above (among them: *Delete profile* is refused
for a player in an unfinished duel or with an open challenge to one). The backend stays at
or above its floor, `a5faad9`. Nothing a player typed and had not sent is kept anywhere, so
no site rollback loses saved play.

**Limits to know.**

- A word or guess that is typed and not yet sent exists only in the open page. Reloading,
  closing the tab, logging out or another player entering in the same browser discards it;
  the page says so where the word is chosen.
- The browser never holds the other player's word before the end: clues are the server's,
  and the page has no code path that computes one from a target.

### Log out (#174): order and rollback

The PR holds the backend route and the site. The site offers *Log out* only when
`GET /contract` says `logout: true`, so the order is safe either way; the button appears
when the backend is deployed.

1. Merge the #174 PR: the site rebuilds. Against the backend that is live it offers no
   *Log out*, and everything else works as before (the "devices" wording in Delete profile
   now says browsers).
2. Run `make deploy-backend` from `main`: backup, then the function. **No migration.**
3. Verify: `/health` reports the new commit; `GET /contract` says `logout: true`; your games
   look as before. Then, with a disposable player or a test sign-in of your own: *Log out*
   from your details, reload (still signed out), enter the email again (the same games).

Rollback: the function can return to the previous one (`4317032`). *Log out* disappears from
the site. **Credentials already ended stay ended**: their rows are gone, and the first
browser's copy on the player row was replaced. Entering the email gives a new one. No data is
lost and nothing needs restoring. This adds no wider rollback permission: the limits
recorded for earlier releases still apply.

### Profile deletion (#137): order and rollback

Backend first. The site that offers profile deletion (#138) must not merge before this backend
is live. The current site is unaffected: nothing it calls changes.

1. Merge the #137 PR: the site rebuilds unchanged (no site code in it).
2. Run `make deploy-backend` from `main`: backup, migration
   `20261210120000_profile_deletion.sql` (new columns, an advisory-lock function and triggers;
   no row changes), then the function. The function needs the migration, so never deploy it
   alone.
   - The migration stops, changing nothing, if a player's name begins with "Deleted player"
     (any case): it says how many. Rename them and run the deploy again.
3. Verify: `/health` reports the new commit; `GET /contract` says `profileDeletion: true`; your
   games and *Play with* look as before. Nothing can be tried by hand until #138 without
   deleting a profile, so do not.

The site part (#138) publishes on merge and needs this backend, which is live. Against a
backend that does not say `profileDeletion: true` it offers no *Delete profile…*, so a
function rollback hides the feature instead of breaking it. Do not try it on production
with a profile you want to keep.

Rollback: the function can return to the previous one; leave the migration in place.

- **A deleted profile is not restored by any rollback**, and stays deleted under the previous
  function: the triggers refuse every new tie to it whatever version asks.
- The previous function shows such a record under its stored name, "Deleted player" followed
  by twelve hex digits, never under the old name. It may still list the record as someone to
  play with; choosing it fails with a `500` and creates nothing.
- Its retry of an invitation whose address was removed answers `409 request_id_reused`
  instead of `invitation_recipient_removed`; nothing is created.
- It does not refuse new names beginning "Deleted player", and its email entry does not take
  the email lock. Roll forward again rather than stay there.

Backups: the dumps the deploy script wrote to `backups/` (`<timestamp>-schema.sql` and
`-data.sql`) before a deletion still hold that profile. Deleting a profile does not erase it
from them, and nothing in the app claims so. Whether to delete old dumps is the owner's
decision; restoring one brings back whatever it holds.

### Deleting finished games (#93): order and rollback

The site can go out first: it shows *Delete game* only when the backend marks a game
`canDelete`, and the backend before #93 never does. The old site ignores the new field.

1. Merge the PR: the site deploys by itself, with no button yet.
2. Run `make deploy-backend` from `main`. It takes the backup, applies
   `20261115120000_delete_finished_games.sql` (no row changes), then deploys the function.
   The function needs the migration, so never deploy it alone.
3. Verify: `/health` reports the new commit; an ongoing game still opens; a finished game now
   offers *Delete game…*. Delete only a game made for the purpose.

Rollback: the function can return to `31faa88`; leave the migration in place (forward-only,
harmless to that version). Deletion is then unavailable and the button disappears. **Deleted
games are not restored by any rollback**; only a backup taken before the deletion holds them.
While rolled back, a late creation retry for a deleted game is not refused.

### Email entry (#29): order and rollback

The migration (`20261101120000_player_credentials.sql`) only adds: a `player_credentials`
table filled with every existing credential hash, and a trigger that copies the credential of
any player the previous function version creates. `players.credential_hash` stays. So every
browser keeps working through the release, whichever versions are serving.

1. Merge the PR: the site deploys by itself. Run `make deploy-backend` from `main` right
   away. Until it finishes (a few minutes), a browser that has no player yet can't get past
   the email step (the old backend requires a name); browsers that remember a player are
   unaffected. The old site against the new backend works as before.
2. Verify: `/health` reports the new commit; an existing browser still opens its games;
   entering the same email in a private window opens the same player.

Rollback: roll back the site **and** the function together. The old function authenticates
with `players.credential_hash`, so each player's first browser keeps working; browsers added
by email entry stop working until the new version is redeployed. Leave the
migration in place (forward-only; harmless to the old version).

### Releasing a version

A release PR bumps `package.json`/`package-lock.json` and moves the changelog's
`Unreleased` entries into a dated version section, `## vX.Y.Z — <title> (YYYY-MM-DD)`
(docs/roadmap.md). After the owner merges it and any backend deploy is done, the owner runs:

```bash
git checkout main && git pull --ff-only
make release
```

`make release` (`scripts/release.ts`, #49) publishes; it does not deploy, bump versions,
edit the changelog or close milestones, and nothing else runs it (help, setup, verify, CI and
deploys never do). Running it is the owner's decision to publish; it asks nothing further.

1. **Preflight, no writes.** A full (not shallow) clone; clean `main` (untracked files count)
   equal to a fresh `origin/main`; `package.json`, `package-lock.json` and a dated changelog section agree on the
   version. The **release commit** is the commit on main's first-parent history where
   `package.json`'s version changed to this version, not the latest commit touching the file,
   so later documentation commits (such as the deployment record) are fine. More than one such
   commit is refused as ambiguous. It checks `gh auth status`, then the local tag, the tag on
   origin and the GitHub release: each must be absent or exactly match (same commit, annotated,
   message `vX.Y.Z — <title>`, same title and notes). A conflict, or a lookup that fails, stops
   it: a network or login failure is never taken to mean "absent". Finally it shows
   `make prod-status`, which fails if the site does not answer HTTP 200 or the backend is down
   or reports its database not ok; that stops the release.
2. **Publication, only the missing steps.** An annotated tag on the release commit, pushed to
   origin, then `gh release create vX.Y.Z --verify-tag` with the title and notes from that
   commit's changelog section (a notes file; no release text passes through a shell).
3. **If something fails part-way.** Tags and releases are external: nothing is rolled back, and
   a tag is never moved or deleted, a release never overwritten. After a failed push or release
   request it asks origin or GitHub again and reports what is confirmed (for example "the tag is
   on origin; GitHub has no release for it") or unknown. Fix the cause and run `make release`
   again: it reuses the existing tag and only creates what is missing, never a second release.
   If the exact tag and release already exist, it says so and does nothing.

The live site is built by Workers Builds on merge and may be a later commit than the release;
`make release` shows production status but does not prove the site equals the release. Then,
by hand: add the version to "Deployed versions" below with the site and backend commits
`make prod-status` reported, and close the milestone after owner acceptance.

## Verifying a deployment

```bash
make prod-status     # live site, and the backend's deployed commit, database and pooler status
make prod-e2e        # the browser journeys against the live site (writes test players)
```

`make prod-status` is read-only; it also prints your local commit separately, for
comparison. Both take the API address from the linked project (`supabase/.temp/project-ref`);
set `FG_API_URL` / `SITE_ORIGIN` to override.

The journeys onboard fresh test players (emails `…@example.test`) in two independent browser
contexts, create and join a game, exchange moves, refresh, recover from a lost response,
finish, rematch and read the history, on desktop and phone profiles. They create real rows
in production, owned by those throwaway players; they never touch real players' games or
history. The footer shows the site's version and build commit, for example
"v0.6.0 · Build abc1234" (#139). The version comes from `package.json`, which changes only
in a release PR, so a build made between releases shows the previous version with a newer
commit. Neither says anything about the backend: read its commit from `/health` with
`make prod-status`. A local build without git shows "Build unknown".

## Database connection

Edge Functions run as many short-lived instances. Connected directly, each instance opened its
own Postgres connections, and under load the free database ran out of slots ("remaining
connection slots are reserved for roles with the SUPERUSER attribute", during the first
deployed test run). Production therefore connects through Supabase's pooler in transaction mode
(`GAME_DB_POOLER_URL`), and each instance keeps at most 2 connections, closing them after 10 s
idle. The function accepts only the transaction pooler (host `*.pooler.supabase.com`, port
6543); a session-pooler or direct URL (port 5432) stops it at start-up with an error that does
not repeat the URL. `GET /health` reports `"pooled": true` only for a validated pooler, and the
deploy script refuses to deploy without the secret and requires that flag.

## Challenge rollout and cutover (#133)

Three steps, in this order, each recorded under "Deployed versions":

1. `make deploy-backend` from `main` with #133 merged. The migration is additive and leaves
   the switch at `allowed`: the live site notices nothing. `make prod-status` then shows
   "contract level 2, legacy starts allowed (not cut over)".
2. Merge the site that uses challenges (#134) and check it on the live site.
3. `make cutover-challenges` shows the state; `make cutover-challenges TO=refused` cuts over.
   It prints the state before and after and changes nothing else. From then on an old tab
   that tries to start a game is told to reload, except *Play again*, where v0.6.0 can only show
   its fixed "the game server didn’t answer" sentence. Record the time it prints with the site
   and backend commits. `make cutover-challenges TO=allowed` undoes it.

Deploying, migrating or merging never flips the switch. Rolling the function back to a
version from before #133 makes pending challenges invisible and allows legacy starts again
until rolling forward; it loses nothing (docs/backend.md, "Rollout and the owner's cutover").

## Rollback

- **Site:** the Worker → Deployments → choose the previous version → *Rollback* (or
  `npx wrangler rollback`).
- **Function:** check out the previous good commit on a branch and run
  `supabase functions deploy game-api --project-ref <ref> --no-verify-jwt` (and
  `supabase secrets set GAME_API_COMMIT=<sha>`), then return to `main`.
- **Database:** migrations are forward-only. Fix forward with a new migration. If data was
  damaged, restore from the dump the deploy script wrote to `backups/` (git-ignored, contains
  private emails; keep it on the owner's machine).

## Plan and limits

- **Free plan:** pauses after about 7 days without activity and has no point-in-time
  recovery. The optional `Keep backend awake` workflow pings `/health` daily once
  `GAME_API_HEALTH_URL` is set; the deploy script's dumps are the backup. Check the free
  plan's active-project limit against the owner's existing projects (NamWeb).
- **Pro plan** (paid) removes pausing and adds daily backups.
- No rate limiting, and email entry trusts whoever types an email (prototype decision #29,
  docs/backend.md): anyone with the site address and a player's email can play as them.
  Fine for a friends-only prototype; don't share the address widely.

## Deployed versions

| Date (UTC) | Site commit | Backend commit | Notes |
|---|---|---|---|
| 2026-10-18 | `025ff34` | `025ff34` | First production deployment (#11). Site: `https://friendlygames.arne-halvorsen.workers.dev` (Worker `friendlygames`, built by Workers Builds from `main`). Backend: Supabase project `friendlygames` (ref `hxiwclhyxisoqpljrytw`, Central EU / Frankfurt, Free plan, keep-alive on), reached through the transaction pooler. |
| 2026-11-01 | `7da615c` | `7da615c` | One player per email (#27, #28). Before the migration, two unused duplicate test players (`92fc3f7d`, `acd55ac5`) had their email detached after an owner-approved backup and review; no players, games or history were deleted. |
| 2026-11-01 | `2f58dcd` | `2f58dcd` | Email entry from any browser (#29, #30): `player_credentials` migration; existing browsers kept working. Prototype: email ownership isn't checked. Owner verified existing browsers and email entry from a private window. |
| 2026-11-01 | `5c8b481` | `5c8b481` | Opening while waiting (#33, #39): function only, no migration. The owner deployed the backend after the merge and reported it done (the deploy script only finishes when `/health` reports that commit with the pooler), then played a saved opening (d4) in the waiting game with Harald. The site was later rebuilt from `8a5c7ee` (#40) and `2e1eeef` (#41); those changed only tooling and docs, not the app. |
| 2026-11-03 | `4d01874` | `5c8b481` | **v0.1.1** (tag `v0.1.1` → `62b1bcd`; GitHub release by the owner). `make prod-status` on the owner's Mac (the first `make` run on macOS): backend `5c8b481`, database ok, pooler yes. The site had been rebuilt from `62b1bcd` and `4d01874` (version and docs only); the app is unchanged since `5c8b481`. |
| 2026-11-03 | `18cde1f` | `5c8b481` | Captured pieces (#44, #47): frontend only, published by Workers Builds on merge (build succeeded). The backend was not redeployed: `game-api` and migrations are unchanged since `5c8b481`; `_shared/chess` only gained an unused helper. The owner confirmed the captured pieces in the ongoing game with Harald. |
| 2026-11-03 | `26793e4` | `5c8b481` | **v0.1.2** (tag `v0.1.2` → `26793e4`, annotated; GitHub release by the owner). Release PR #48 merged by owner decision with the Cloudflare preview check red: that build never started ("failed to initialize"), and all repository checks passed. Workers Builds then published `26793e4` to the live site. Backend not redeployed: `5c8b481`, healthy and pooled, per Codex's post-release audit. |
| before 2026-11-07 | (per merge) | `bfbbe4f` | Game-type dispatcher (#53, PR #59): function only, no migration. Deployed by the owner after the merge but not recorded at the time; Codex's read-only `make prod-status` on 2026-11-07 reported backend `bfbbe4f`, healthy and pooled. From here the supported backend rollback limit is this dispatcher. |
| 2026-11-07 | `0de954c` → `cf028f4` | `f81cf02` | **Fischer Random** (#54 backend, #55 site). Backend first: the owner ran `make deploy-backend` from `main` at `f81cf02`: complete backup `backups/20261107T155804Z-{schema,data}.sql`, additive migration `20261104120000_chess960_games.sql`, function deployed, health `{"ok":true,"commit":"f81cf02…","pooled":true}`; `make prod-status`: backend `f81cf02`, database ok, pooler yes. The owner then opened the ongoing game with Harald on the live site: board and captured pieces intact. Only then was #55 merged (`0de954c`); Workers Builds published it, then `cf028f4` (#66, tooling and docs only: no `src/`, `public/` or dependency change). The live footer read "Build cf028f4" on 2026-11-07, with the source link. The backend is unchanged since `f81cf02` (no `supabase/` change through `cf028f4`). No production-writing smoke test was run (`make prod-e2e` needs owner authorization). Rollback: the site can return to a pre-#55 build (it asks for chess only and never sees Fischer Random games); the backend must stay at the #53 dispatcher or later once Fischer Random games exist. |
| 2026-11-08 | `2613fec` | `f81cf02` | **v0.2.0** (annotated tag `v0.2.0` → `2613fec`, message "v0.2.0 — Chess and Fischer Random"; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.2.0) published 2026-11-08 10:38 UTC), the first published through owner-run `make release` (#49). Release PR #68 (#56) merged by the owner; Workers Builds published `2613fec` (version and docs only: no `src/` or `public/` change since `0de954c`), and the live footer read "Build 2613fec" on 2026-11-08. Backend not redeployed: `f81cf02`, no `supabase/` change since. No production-writing smoke test. The first-game acceptance (#11) stays open. |
| 2026-11-10 | `75a0692` | `75a0692` | Unique player names (#76, PR #77). Before deploying, the owner ran `make prod-name-check`; colliding throwaway test players were renamed in a private owner-reviewed reconciliation (the four real players were protected by player ID and left unchanged; the details stay off GitHub) until the check was clean. The owner then deployed the backend from `main` per the reviewed handover (`make deploy-backend`, whose guard runs the same check before its backup, the additive migration `20261108120000_unique_player_names.sql` and the function deploy). Workers Builds published the site on merge (its name-taken message is backward compatible). Reported done by the owner before #72 merged; the backup name and health output were not recorded here. |
| 2026-11-10 | `1c0850a` → `32ba3f0` | `1c0850a` | **Play again by name** (#72 backend, #73 site). Backend first: #72 (no migration) was deployed by the owner from `main` at `1c0850a` after its merge (15:48 UTC) and before #73 merged; `GET /health` read `{"ok":true,"commit":"1c0850a…","pooled":true}` on 2026-11-10, observed by Codex and again during #74. Only then was #73 merged (`32ba3f0`, 16:41 UTC); Workers Builds published it (success 16:42 UTC). At 16:46 UTC the live footer read "Build 32ba3f0" and the served bundle contained the opponent picker. Afterwards the owner opened the ongoing game with Harald on the live site: board and move history intact (2026-11-10). No production-writing smoke test was run (`make prod-e2e` needs owner authorization); the checks above changed no production games. Rollback: the site can return to the v0.2.0 build; keep the backend at `1c0850a` or later while this site is live; the unique-name index is forward-only. |
| 2026-11-10 | `e5e169d` | `1c0850a` | **v0.3.0** (annotated tag `v0.3.0` → `e5e169d`, message "v0.3.0 — Play again with friends"; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.3.0) published 2026-11-10 17:06 UTC by owner-run `make release`). Release PR #80 (#74) merged by the owner at 17:05 UTC after the owner's live-game check (the ongoing game with Harald: board and move history intact); Workers Builds published `e5e169d` (success 17:06 UTC; version and docs only, the same tree as the reviewed head `83168b5`). At 17:16 UTC the live footer read "Build e5e169d" with the source link, the served bundle contained the opponent picker, and `GET /health` read `{"ok":true,"commit":"1c0850a…","pooled":true}`. Backend not redeployed: no `supabase/` change since `1c0850a`. The push CI run for `e5e169d` on `main` was cancelled by the concurrency group before any job started ("higher priority waiting request"); the identical tree passed check, backend and e2e as PR #80's run 42861358349. No production-writing smoke test. The first-game acceptance (#11) stays open. |
| 2026-11-12 | `31faa88` → `8e4ac0a` | `31faa88` | **Yatzy with friends** (#85 backend, #86 site). Backend first: after #85 merged (`31faa88`, 07:20 UTC) the owner deployed it from `main` with `make deploy-backend`: backup completed, the additive migration `20261111120000_yatzy_games.sql` applied, function deployed; `make prod-status` reported a healthy database with pooling (owner's report). Backup, from the owner's deploy log: `20261112T160937Z-schema.sql` and `20261112T160937Z-data.sql`. Workers Builds published the site at `31faa88`, which did not yet ask for Yatzy. `GET /health` read `{"ok":true,"commit":"31faa88…","pooled":true}` at 16:36 UTC, before #86 was opened for review. Only then was #86 merged (`8e4ac0a`, 22:18 UTC); Workers Builds published it (success 22:18 UTC). At 22:41 UTC the live footer read "Build 8e4ac0a", the top bar "Chess & Yatzy", the served bundle contained the Yatzy picker and table, and `/health` still read `31faa88` (Codex observed the same footer and health). Those checks ran in a browser that was not signed in and changed no production data; no production-writing smoke test was run. **Owner's play observation (reported 2026-11-15):** on the live site the owner started Yatzy from *Start a game* and played a two-player and a three-player table, the three-player one through to the final scorecard with the places shown; it worked very well. The other seats were test players the owner played himself, each in its own browser (Chrome, a Chrome incognito window and Safari), not other people. The owner also reports that his ongoing chess game with Harald has had no problem since the deploy. Rollback: the site can return to the v0.3.0 build; the function to `1c0850a` (rehearsed in #84), never before the #53 dispatcher; keep the migration. |
| 2026-11-15 | `883313b` | `31faa88` | **v0.4.0** (annotated tag `v0.4.0` → `883313b`, message "v0.4.0 — Yatzy with friends"; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.4.0) published 2026-11-15 13:15 UTC by owner-run `make release`). The owner accepted v0.4.0 after his live play observation (a three-player Yatzy table to the final scorecard, all seats played by the owner in three browser sessions; the ongoing chess game with Harald unaffected) and Codex's final review; Codex then merged release PR #92 (#87) at 13:08 UTC (through the owner's GitHub account), and the owner ran `make release`. Workers Builds published `883313b` (success 13:10 UTC; version and docs only, the same tree as the reviewed head `fce62c9`); CI on `main@883313b` passed check, backend and e2e (run 43717451329). `make release` read the backend at `31faa88`, database ok, pooled. At 13:17 UTC the live footer read "Build 883313b", the served bundle contained the Yatzy screen, and `GET /health` read `{"ok":true,"commit":"31faa88…","pooled":true}`. Backend not redeployed: no `supabase/` change since `31faa88`. No production-writing smoke test. The first-game acceptance (#11) stays open. |
| 2026-11-15 | `4e4d88c` | `4e4d88c` | **Deleting finished games** (#93, PR #99). Site and backend from one merge (`4e4d88c`, 15:50 UTC). Workers Builds published the site (success 15:51 UTC); it showed no delete button until the backend followed. The owner then ran `make deploy-backend` from `main` at `4e4d88c`: name check clear, complete backup `backups/20261115T155253Z-schema.sql` (15632 bytes) and `backups/20261115T155253Z-data.sql` (178320 bytes), migration `20261115120000_delete_finished_games.sql` applied, function deployed, health `{"ok":true,"commit":"4e4d88c…","pooled":true}`. The owner's `make prod-status`: backend `4e4d88c`, database ok, pooler yes. At 15:55 UTC, in a browser that was not signed in, the live footer read "Build 4e4d88c", the served bundle contained the delete confirmation and its `warned` handling, and `/health` read `4e4d88c`; those checks changed no production data. **Owner's observation (2026-11-15):** on the live site *Delete game…* was offered, and the owner deleted two finished games of his own made with test players: a finished three-player Yatzy table, and a chess game against a test player finished by that player resigning. Both worked well. **Not verified:** whether either confirmation showed the *Play with* warning, and whether the owner's ongoing game with Harald opens as before after this deploy. No production-writing smoke test was run (`make prod-e2e` needs owner authorization). Rollback: the function can return to `31faa88`; keep the migration. Deleted games are not restored by any rollback; the backup above predates both deletions. |
| 2026-11-18 | `8d4e13c` | `8d4e13c` | **Chess opening kept consistent when the guest joins at the same time** (#100, PR #102; function only, no migration, no site change). #102 merged as `37d2348` and the #93 record as `8d4e13c` on 2026-11-15 (21:45 UTC); Workers Builds published the site for `8d4e13c` (success 21:46 UTC). The backend stayed at `4e4d88c` until 2026-11-18, when the owner ran `make deploy-backend` from `main` at `8d4e13c`. The first run stopped at the schema dump because Docker was not running, before any backup, migration or deploy; nothing changed. The second run: name check clear, complete backup `backups/20261118T193940Z-schema.sql` (16591 bytes) and `backups/20261118T193940Z-data.sql` (140352 bytes), "Remote database is up to date" (no migration), function deployed, health `{"ok":true,"commit":"8d4e13c…","pooled":true}`. At 19:41 UTC, in a browser that was not signed in, the live footer read "Build 8d4e13c" and `/health` read `8d4e13c`; those checks changed no production data. The fix needs a join and an opening in the same instant, so it was not shown by hand on the live site; the evidence is the ordered tests on real Supabase in CI for `7a0a99d`. **Pending:** the owner's signed-in check that an ongoing game still opens and takes a move. No production-writing smoke test was run. Rollback: the function can return to `4e4d88c`, which only brings the rare `invalid_seats` refusal back. |
| 2026-11-20 | `ecbadbf` | `8d4e13c` | **Play on one device** (#82, PR #105; site only). The owner authorized merging #101 (plan), #104 (the row above) and #105; they merged as `cb66a50`, `b8fb5d8` and `ecbadbf`. Workers Builds published `ecbadbf` (success 17:03 UTC). Backend not redeployed: nothing under `supabase/` changed since `8d4e13c`. At 17:05 UTC the live footer read "Build ecbadbf", the local page showed "Playing on one device" with its explanation, the bundle still contained the delete confirmation, and `/health` read `8d4e13c`, pooled; those checks changed no production data. The owner had seen the wording in the branch preview on his phone and accepted it; a preview cannot reach the backend (see the table at the top), so it showed the wording and one-device play only. **Pending:** the owner's signed-in check on the live site that an ongoing game opens and takes a move. Rollback: revert #105 on `main`; the site rebuilds; local saves are untouched. |
| 2026-11-20 | `81e0b98` | `8d4e13c` | **v0.5.0** (annotated tag `v0.5.0` → `81e0b98`; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.5.0) "v0.5.0 — Finished game cleanup" published 2026-11-20 17:37 UTC by owner-run `make release`, with the v0.5.0 changelog section as its notes). Codex approved the release PR #107 at `cdb749f`. The owner then reported that on the live site an ongoing game and the *Play on one device* wording looked right, and accepted v0.5.0; he did not say whether he made a move in that game. On that acceptance Claude merged #107 as `81e0b98`. Workers Builds published `81e0b98` (success 17:34 UTC); it differs from `ecbadbf` only in the version and docs. Backend not redeployed: `make release` read it as `8d4e13c`, database ok, pooler yes, and nothing under `supabase/` changed since. At 17:38 UTC the live footer read "Build 81e0b98" and `/health` read `8d4e13c`, pooled; those checks changed no production data. CI on `main@81e0b98` passed on real Supabase. **Still not verified:** whether a live delete confirmation shows the *Play with* warning (covered by automated tests). No production-writing smoke test was run. The milestone is the owner's to close. |
| 2026-11-21 | `50a087c` | `50a087c` | **Friend connections, backend** (#110, PR #117; migration and function, no site code). On the owner's word Claude merged #117 as `50a087c` (10:59 UTC); Workers Builds published the unchanged site at `50a087c`. The owner ran `make deploy-backend` from `main` at `50a087c`: name check clear (59 player records), complete backup `backups/20261121T110312Z-schema.sql` (16591 bytes) and `backups/20261121T110312Z-data.sql` (144141 bytes), migration `20261121120000_friend_connections.sql` applied, function deployed, health `{"ok":true,"commit":"50a087c…","pooled":true}`. At 11:04 UTC, in a browser on the owner's computer, the live footer read "Build 50a087c", `/health` read `50a087c`, pooled, and `POST /friend-invitations/preview` with a made-up token answered `404 friend_invitation_unavailable`, which only the new function does; those checks changed no production data. **Not verified:** a signed-in look at the owner's games and *Play with* after this deploy, and any real friend invitation (no site offers one until #111). No production-writing smoke test was run. Rollback: the function can return to `8d4e13c`; keep the migration. |
| 2026-11-22 | `49f5067` | `50a087c` | **v0.6.0 site: friend invitations, launch on Your games, player details** (site only; #111 PR #122, #112 PR #123, #113 PR #126, with CI diagnostics #120 PRs #121 and #124). Workers Builds published each merge: `8f737b3` (success 2026-11-21 20:36 UTC), `a41e839` (21:18 UTC; from here the site offers friend invitations), `55b1ab5` (2026-11-22 09:51 UTC), `9525a76` (10:01 UTC), `49f5067` (10:46 UTC). Backend not redeployed: it stays at `50a087c`. Under `supabase/` only the #120 diagnostics changed since (function code, no migration); they are not live and no feature needs them. The owner reported on 2026-11-22, with the site at `9525a76`, that opening the app from the Home Screen on his iPhone shows the game list and no longer the old game. At 14:09 UTC, in a browser on the owner's computer signed in as his test player, the live footer read "Build 49f5067", `/health` read `50a087c`, pooled, and the page showed *Invite a friend*, the top-bar name as a details button and a *Details* button under *Play with*; nothing was opened or changed. **Pending, the owner's:** making and accepting a real friend invitation and then choosing a game; the invited email on an existing waiting game; player details; and a signed-in look at his games after the #110 deploy. No production-writing smoke test was run. CI on `main@a41e839` failed once in the backend job with a `503` from the local runtime (#116, open) and in the browser job with a checker crash fixed in #124; CI on `49f5067` passed. Rollback: the site can return to an earlier build; the backend at `50a087c` still answers the older client format (covered by the backend tests). |
| 2026-11-23 | `b145194` | `b145194` | **v0.6.0** (annotated tag `v0.6.0` → `b145194`; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.6.0) "v0.6.0 — Invite friends before choosing a game" published 2026-11-23 08:50 UTC by owner-run `make release`, with the v0.6.0 changelog section as its notes). Codex approved the release PR #127 at `d46b79e` and asked the owner to try, before accepting, a friend invitation through acceptance and game selection, the email on a pending invitation, and player details. The owner answered "Looks good, merge"; he did not say which of those he tried or what he saw. On that word Claude merged #127 as `b145194`. Workers Builds published `b145194` (success 08:46 UTC); the site differs from `49f5067` only in the version and docs. **Backend redeployed** by owner-run `make deploy-backend`, as Codex recommended, so that production has the #120 failure diagnostics: the first attempt stopped before any change because Docker was not running; the second took the backup `backups/20261123T084936Z-*` (schema 19592 bytes, data 154698 bytes), found the database up to date (no migration) and deployed the function, and reported health `b145194`, pooled. The name check before it read 59 player records with distinct names. From `50a087c` the function differs only in those diagnostics: an unexpected failure logs one safe line and its `500` answer carries an `errorId`. `make release` then read the backend as `b145194`, database ok, pooler yes. At 08:51 UTC, in a browser on the owner's computer signed in as his test player, the live footer read "Build b145194" and `/health` read `b145194`, pooled; the page listed its games, *Play with* with a *Details* button, and *Invite a friend*. That read changed no production data, and nothing was opened. CI on `main@b145194` passed on real Supabase. **Not verified by hand, as far as reported:** a live friend invitation through acceptance and game selection, the invited email on a waiting game, and opening player details (all covered by automated tests on disposable data); whether a live `500` now carries an `errorId` (none was provoked). No production-writing smoke test was run. Rollback: the previous function (`50a087c`) on the same schema. #116 stays open. The milestone is the owner's to close. |
| 2026-12-02 | `34774c1` → `ca7ebbc` | `5e585a3` (from the backup time; not read then) | **Version in the footer and challenges** (#139 PR #143; #133 PR #144 backend; #134 PR #145 site). Recorded on 2026-12-13 during #141 from GitHub and from the backup files on the owner's Mac (names and sizes only, contents not opened); the health and `make prod-status` output of the day were not recorded here. `34774c1` (#139, site only) merged 12:53 UTC, Workers Builds success 12:54 UTC. **Backend first:** #133 merged as `5e585a3` at 16:45 UTC (Workers Builds 16:48 UTC, site unchanged in behaviour). Owner-run `make deploy-backend`: backup `backups/20261202T164932Z-schema.sql` (19592 bytes, the same size as on 2026-11-23, so taken before the migration) and `backups/20261202T164932Z-data.sql` (235658 bytes), then the additive migration `20261202120000_challenges.sql` and the function. The switch stayed at `allowed`. Only then #134 merged as `ca7ebbc` (19:30 UTC; Workers Builds success 19:34 UTC): from here the site starts games through challenges. **Cutover: not done** (see the 2026-12-13 row). Rollback: a function from before #133 hides pending challenges and allows legacy starts until rolled forward; keep the migration. |
| 2026-12-06 | `9e0e39a` → `e336d21` (2026-12-10) | `9e0e39a` | **Resigning from a Yatzy table** (#135 PR #146 backend, function only, no migration; #136 PR #147 site). Recorded on 2026-12-13 as above. #135 merged as `9e0e39a` on 2026-12-06 at 16:56:08 UTC (Workers Builds 16:58 UTC, site unchanged). Two backups exist from that afternoon: `backups/20261206T165324Z-*` and `backups/20261206T165653Z-*` (each schema 30364 bytes, data 240249 bytes). The second, 45 seconds after the merge, is the deploy of #135: the owner's output of that run, as confirmed in Codex's review of #141 on 2026-12-13, shows backend `9e0e39a`, contract level 3 and backup `20261206T165653Z`. The first is from about three minutes before the merge, when `main` was `ca7ebbc`, whose backend equals `5e585a3`. **Not known:** what that earlier run was. The site part, #136, merged as `e336d21` on 2026-12-10 at 08:45 UTC (Workers Builds success 08:47 UTC). Rollback: any function since Yatzy tables (#85); tables with a resigned seat are then unavailable and untouched until rolled forward ([decision 0003](decisions/0003-yatzy-resignation.md)). A resignation is not undone by a rollback. |
| 2026-12-10 | `4317032` → `4564821` (2026-12-13) | `4317032` | **Profile deletion** (#137 PR #148 backend; #138 PR #149 site). Recorded on 2026-12-13 as above. **Backend first:** #137 merged as `4317032` at 22:56 UTC (Workers Builds 22:58 UTC, no site code). Owner-run `make deploy-backend`: backup `backups/20261210T234253Z-schema.sql` (30364 bytes, unchanged since 2026-12-06, so taken before the migration) and `backups/20261210T234253Z-data.sql` (254091 bytes), then migration `20261210120000_profile_deletion.sql` and the function. The health reading of the day was not recorded; on 2026-12-13 `/health` reads `4317032` (next row). Only then #138 merged as `4564821` (2026-12-13 00:07 UTC; Workers Builds success 00:09 UTC), on the owner's word after Codex's approval of `22ea065`. Rollback: the previous function on the migrated schema, migration kept; a deleted profile stays deleted, and a function from before #137 answers `500` when asked to start a game with a deleted player (rehearsed with the v0.6.0 function in CI). Nothing restores a deleted profile except the backup taken before it, which is the owner's to decide and has not been rehearsed. |
| 2026-12-13 | `4898c98` | `4317032` | **Four seasons, and the state v0.7.0 is prepared from** (#140 PR #150, site only; merged from the owner's GitHub account 12:51 UTC, Workers Builds success 12:53 UTC). Read at about 16:24 UTC in a browser on the owner's computer, changing nothing: the live footer reads "v0.6.0 · Build 4898c98" and the page shows the winter park; `GET /health` reads `{"ok":true,"commit":"4317032…","pooled":true}`; `GET /contract` reads `{"level":3,"challenges":true,"yatzyResignation":true,"profileDeletion":true,"legacyStarts":"allowed"}`. Nothing under `supabase/` changed from `4317032` to `4898c98`, so the live backend is the backend of `main`. **Challenge cutover: not done**; legacy starts are still allowed, and `make cutover-challenges TO=refused` stays the owner's separate action. CI on `main@4898c98` passed on real Supabase ([run 49111795097](https://github.com/Aha43/FriendlyGames/actions/runs/49111795097)). The owner reported the same day that he had been playing with Harald on the live site, that all looked good and that he saw winter. At 19:35 Oslo time he reported "Live checks ok" for the acceptance gates named to him: a challenge through acceptance into a game, a Yatzy resignation, existing games intact, profile deletion with disposable players, and winter readability; he gave no detail for each. Read again at 18:36 UTC: backend `4317032`, healthy, `legacyStarts: "allowed"`. No production-writing smoke test was run by Claude. |
| 2026-12-13 | `9431c19` | `4317032` | **v0.7.0** (annotated tag `v0.7.0` → `9431c19`; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.7.0) "v0.7.0 — Joining and leaving the table" published 2026-12-13 19:31 UTC by owner-run `make release`, not a draft or prerelease, its notes equal to the v0.7.0 changelog section). Codex reviewed the release PR #151 and named the owner's live checks as acceptance gates; the owner reported "Live checks ok" (previous row). #151 was merged from the owner's GitHub account as `9431c19` at 18:43 UTC, after CI on its head `ac1ca95` had passed ([run 49147864670](https://github.com/Aha43/FriendlyGames/actions/runs/49147864670)). Workers Builds published `9431c19` (success 18:44 UTC); the site differs from `4898c98` in the version only. CI on `main@9431c19` passed on real Supabase ([run 49148578313](https://github.com/Aha43/FriendlyGames/actions/runs/49148578313): check 647, backend 292, migration rehearsal 22, browser journeys 108 with none flaky, the v0.6.0 site 4, 0 unexpected backend errors). **No backend deploy:** nothing under `supabase/` differs between `4317032` and the tag, so no backup or migration belongs to this row. Read at 19:32 UTC in a browser on the owner's computer, changing nothing: the live footer reads "v0.7.0 · Build 9431c19"; `GET /health` reads `{"ok":true,"commit":"4317032…","pooled":true}`; `GET /contract` reads level 3 with challenges, yatzyResignation and profileDeletion true and `legacyStarts: "allowed"`. **Challenge cutover: still not done**; `make cutover-challenges TO=refused` stays the owner's separate action and gets its own row. Rollback limits are those of the earlier rows; none was exercised. No production-writing smoke test was run by Claude. |
| 2026-12-14 | `60a4522` | `4317032` | **Challenge cutover** (#133; no deploy, no merge). Owner-run `make cutover-challenges TO=refused` at **2026-12-14 12:00:16 UTC**: backend `4317032`, contract level 3, legacy starts changed from **allowed** to **refused**; the command changes nothing else. The owner confirmed: "Works as intended." Not stated: what he tried. Read at 13:46 UTC in a browser on the owner's computer, changing nothing: `GET /contract` reads `{"level":3,"challenges":true,"yatzyResignation":true,"profileDeletion":true,"legacyStarts":"refused"}`; `GET /health` reads `{"ok":true,"commit":"4317032…","pooled":true}`; the live footer reads "v0.7.0 · Build 60a4522". `60a4522` is the release-record merge (#152, docs only; Workers Builds success 2026-12-13 19:56 UTC; CI green after one re-run of the backend job, whose first attempt could not start its database because the runner's port was in use), so the site is the tagged one under a newer build id. From here immediate starts are refused for every client: an old tab is told to reload, except *Play again*, where v0.6.0 shows its fixed "the game server didn’t answer" sentence. Existing games are unaffected. Undo: `make cutover-challenges TO=allowed`; not done. No production-writing check was made by Claude. |
| 2026-12-19 | `905ca2e` | `4317032` | **The state v0.8.0 is prepared from** (Sprint 11, site only: #156 PR #165 `9b9045e`, #157 PR #166 `d35fd58`, #163 PR #167 `0c1af48`, #158 PR #168 `e9b3f20`, #159 PR #169 `a9b7ff9`, #160 PR #170 `905ca2e`; each merge published by Workers Builds). Read on 2026-12-19 at about 01:34 UTC, changing nothing: footer "v0.7.0 · Build 905ca2e"; `/health` backend `4317032`, ok, pooled; `/contract` level 3, `legacyStarts: "refused"`. **No backend deploy, migration or cutover in this sprint**: nothing under `supabase/` changed after `4317032`. The publication time of each site build was not read; the footer shows the last one. Rollback is the previous site build; it loses nothing stored, since the site keeps only what earlier versions kept. |
| 2026-12-19 | `efe16b7` | `4317032` | **v0.8.0** (annotated tag `v0.8.0` → `efe16b7`, tagged by the owner at 12:45 UTC; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.8.0) "v0.8.0 — Less scrolling, easier play" published 2026-12-19 12:45 UTC from the owner's account with `make release`, not a draft or prerelease, its notes equal to the v0.8.0 changelog section). Codex reviewed the release PR #171; the owner reported his phone trial ("Phone trial is done, did not see bugs.") and merged #171 from his GitHub account as `efe16b7` at 12:44 UTC, its content identical to the reviewed head `89104ef`, whose CI had passed ([run 50476046988](https://github.com/Aha43/FriendlyGames/actions/runs/50476046988)). Workers Builds published `efe16b7` (success 12:46 UTC); the site differs from `905ca2e` in the version only. CI on `main@efe16b7` passed on real Supabase at the first attempt ([run 50488933559](https://github.com/Aha43/FriendlyGames/actions/runs/50488933559): 763 unit, 292 backend + 22 migration, 148 browser + 4 with the v0.6.0 site, 0 unexpected backend errors); it finished at 12:54 UTC, after the tag and the release. Read at 12:49 UTC, changing nothing: footer "v0.8.0 · Build efe16b7"; `/health` backend `4317032`, ok, pooled; `/contract` level 3, `legacyStarts: "refused"`. **No backend deploy, migration or cutover**: nothing under `supabase/` differs between `4317032` and `efe16b7`. Rollback is the previous site build (`905ca2e`), which loses nothing stored. |
| 2026-12-19/20 | `d28dac7` | `d28dac7` | **Log out** (#174, PR #180; backend deploy, **no migration**). Codex reviewed #180 at `d38a630` and found two session-isolation gaps, fixed in `7ce7bac` with further regressions in `05f5408`; the owner merged it from his GitHub account on 2026-12-19 at 23:57 UTC as `d28dac7`, identical in content to the last reviewed head `05f5408`, whose CI had passed ([run 50544813611](https://github.com/Aha43/FriendlyGames/actions/runs/50544813611)). Workers Builds published the site (success 23:58 UTC). The owner then ran the backend deploy; its backup is `20261219T235910Z-schema.sql` (36,324 bytes) and `20261219T235910Z-data.sql` (305,133 bytes), names and sizes as he reported them, contents not opened. The time the function went live was not recorded; the backup's name puts the deploy's start at 23:59:10 UTC. **Owner's verification, as reported:** existing games, logout, reload staying signed out, and re-entry restoring games all worked; backend `d28dac7` with `logout: true`, contract level 3 and legacy starts refused. Not stated: which browser or account he used. CI on `main@d28dac7` passed on real Supabase at the first attempt ([run 50556541878](https://github.com/Aha43/FriendlyGames/actions/runs/50556541878): 819 unit, 303 backend + 22 migration, 154 browser + 4 with the v0.6.0 site, 0 unexpected backend errors); it finished on 2026-12-20 at 00:06 UTC, after the deploy had started. Read on 2026-12-20 at 07:28 UTC in a browser on the owner's computer, changing nothing: footer "v0.8.0 · Build d28dac7"; `GET /health` reads `{"ok":true,"commit":"d28dac7…","pooled":true}`; `GET /contract` reads level 3, `challenges`, `yatzyResignation`, `profileDeletion` and `logout` true, `legacyStarts: "refused"`. Site and backend are the same commit. Rollback: the function may return to `4317032`; *Log out* then disappears from the site and credentials already ended stay ended (see "Log out (#174): order and rollback"). The version stays 0.8.0 until the v0.9.0 release. |
| 2026-12-20 | `a5faad9` | `a5faad9` | **Word duel backend** (#176, PR #183; migration `20261220120000_wordduel_games.sql` and function; **the site does not offer the game**). Codex reviewed #183 at `84c8d18`, found that rematches bypassed saved-game validation, and approved the fix at `23a132c`, whose CI had passed ([run 50648036693](https://github.com/Aha43/FriendlyGames/actions/runs/50648036693)). Merged on the owner's instruction on 2026-12-20 at 18:41 UTC as `a5faad9`, a squash of that head. Workers Builds published the site (success 18:42 UTC); it is unchanged for players. CI on `main@a5faad9` passed on real Supabase at the first attempt ([run 50664627239](https://github.com/Aha43/FriendlyGames/actions/runs/50664627239), finished 18:50 UTC: 1083 unit, 345 backend + 23 migration, 154 browser + 7 with the v0.6.0 and v0.8.0 sites, 0 unexpected backend errors). The owner then deployed the backend. **Owner's verification, as reported:** backend `a5faad9` is healthy, Word duel is enabled, and his existing game opens correctly. Not reported, and so not recorded here: the time of the deploy, the backup's file names and sizes, and which browser or account he used. Read on 2026-12-20 at 22:56 UTC in a browser on the owner's computer, changing nothing: footer "v0.8.0 · Build a5faad9"; `GET /health` reads `{"ok":true,"commit":"a5faad9…","pooled":true}`; `GET /contract` reads level 3, `challenges`, `yatzyResignation`, `profileDeletion`, `logout` and `wordDuel` true, `legacyStarts: "refused"`. Site and backend are the same commit. **Rollback floor: the function of `a5faad9`**, the first that knows duels, from the first duel on (see "Word duel backend (#176): order and rollback"); no duel can be made through the site until #177 is published. The version stays 0.8.0 until the v0.9.0 release. |
| 2026-12-29 | `5d6640d` | `1b03274` | **v0.10.0** (annotated tag `v0.10.0` → `5d6640d`, tagged at 13:23:38 UTC with the message "v0.10.0 — A voice at the table"; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.10.0) of the same name published 2026-12-29 13:23:41 UTC from the owner's account, not a draft or prerelease, the latest release, no assets, its notes equal to the v0.10.0 changelog section; all read by the implementer from git and GitHub). **`make release`:** the owner ran it; his terminal output, pasted to Codex, confirms that it tagged and published v0.10.0 at `5d6640d` with the backend healthy at `1b03274` (as Codex confirmed from its conversation with the owner in its review of #202; the output was not seen by the implementer and is not quoted here). **Review and acceptance:** the release PR #201 had one head, `0b741d4`, whose CI passed at the first attempt ([run 52512075994](https://github.com/Aha43/FriendlyGames/actions/runs/52512075994): 1301 unit, 413 backend + 25 migration, 194 browser + 9 with the v0.6.0, v0.8.0 and v0.9.0 sites, none flaky). Codex explicitly approved #201 at `0b741d4` and then merged it on the owner's instruction as `5d6640d` (both as Codex confirmed from its conversation with the owner in its review of #202; neither is on GitHub as a review or comment); GitHub shows the merge from the owner's account at 12:49:54 UTC. The implementer did not merge it. **The owner accepted the release with the remaining live checks unreported**: a statement replaced and cleared as seen by the other browser, a statement at a multiplayer Yatzy table, Word duel typing beside statements, the author's Clear after a game ended, Undo and Send now in Fischer Random specifically, a challenge with the setting off accepted and played, an existing game after the Undo screen was published, which of tab switch and lock was tried on the iPhone, and whether disposable players were used. None of these is recorded as done. Workers Builds published `5d6640d` (success 12:51:51 UTC); it differs from `dd5797b` outside the records in the version files only. CI on `main@5d6640d` passed on real Supabase at the first attempt ([run 52524212501](https://github.com/Aha43/FriendlyGames/actions/runs/52524212501): 1301 unit, 413 backend + 25 migration with one logged single repeat after "worker had retired", 194 browser + 9 with the v0.6.0, v0.8.0 and v0.9.0 sites, 0 unexpected backend errors, none flaky, no bus error); it finished at 13:03:31 UTC, before the tag. **Read by the implementer at 13:25:23 UTC, after the release, changing nothing:** footer "v0.10.0 · Build 5d6640d"; `/health` `1b032740…`, ok, pooled; `/contract` level 3 with `challenges`, `yatzyResignation`, `profileDeletion`, `logout`, `wordDuel`, `statements` and `moveGrace` true and `legacyStarts: "refused"`. **No backend deploy, migration, backup or cutover**: nothing under `supabase/` differs between `1b03274` and `5d6640d`. Rollback is the previous site build (`725ef9a`, or `dd5797b` for the same screens), which loses nothing stored; the backend's floor stays `a5faad9`. The v0.10.0 milestone is open; closing it is the owner's. |
| 2026-12-26 | `dd5797b` | `1b03274` | **Undo before sending** (#191, PR #199; site only, no migration, no function change). Codex reviewed #199 at `ddf805c` and found that notices outlived their session and that "still your turn" could rest on an old read; both fixed at `b9b3ac3`, which Codex approved, including the session fingerprint. After #198 was merged (`a51fa0d`, on the owner's word) the branch was rebased without conflicts to `67489b4`, with no difference in code or tests from `b9b3ac3`; CI passed at the first attempt ([run 52016698944](https://github.com/Aha43/FriendlyGames/actions/runs/52016698944)). Codex explicitly re-reviewed and approved the rebased head `67489b479bca534054cac7edc51ff6b8965137c0` in its conversation with the owner, confirming unchanged application and test code and green CI. The implementer merged `67489b4` on the owner's word on 2026-12-26 at 23:23 UTC, as `dd5797b`. CI on `main@dd5797b` passed on real Supabase at the first attempt ([run 52024375655](https://github.com/Aha43/FriendlyGames/actions/runs/52024375655): 1301 unit, 413 backend + 25 migration with one logged single repeat after "worker had retired", 194 browser + 9 with the v0.6.0, v0.8.0 and v0.9.0 sites, none flaky). **Read by the implementer at 23:27 UTC, changing nothing:** footer "v0.9.0 · Build dd5797b"; `/contract` level 3 with `moveGrace` and `statements` true and `legacyStarts: "refused"`. **Owner's acceptance trial, reported on 2026-12-28:** on an iPhone 14 Plus with iOS 27.2.1, in Safari, all of it worked: a move sent after the 5 seconds, Undo, Send now, and leaving or locking the phone while a move waited and then seeing the notice; the countdown and its two buttons stayed visible and uncovered as Safari's toolbar moved. Nothing odd was reported. Not reported: which game type, whether an existing or a new game, and the turned-off choice. **This trial was the acceptance gate for #191, and it passed.** Rollback is to publish the previous site commit; no backend change is involved. |
| 2026-12-25 | `1b03274` | `1b03274` | **Chess grace setting backend** (#190, PR #197; migration `20261225120000_chess_move_grace.sql` and function; **the site shows no setting and holds no move**). Contract proposed, revised and approved on the issue ([decision 0006](decisions/0006-chess-grace-setting.md)). Codex reviewed #197 at `20d8d93` and found that the first challenge could be unlinked and replaced before a game's first move, and that Word duel rematch retries were not validated; both fixed at `2348804` (the game records that its setting is settled; a challenge's link is protected), whose CI passed at the first attempt ([run 51784392479](https://github.com/Aha43/FriendlyGames/actions/runs/51784392479)). Codex approved `2348804`, including the added `move_grace_fixed` column, in its review conversation with the owner before the merge (reported to the implementer on 2026-12-26). Merged from the owner's GitHub account on 2026-12-25 at 13:14 UTC as `1b03274`. CI on `main@1b03274` passed on real Supabase at the first attempt ([run 51790669927](https://github.com/Aha43/FriendlyGames/actions/runs/51790669927): 1237 unit, 413 backend + 25 migration, 182 browser + 9 with the v0.6.0, v0.8.0 and v0.9.0 sites, 0 unexpected backend errors, none flaky). **Deploy, as reported to the implementer on the owner's behalf:** backups `20261225T160706Z-schema.sql` (38,615 bytes) and `20261225T160706Z-data.sql` (357,112 bytes); the first attempt stopped at the secret-check preflight, the secret was confirmed present, and the retry succeeded; the migration is applied (so no game was named by two challenges); backend `1b03274`, `moveGrace: true`, `statements: true`, legacy starts refused. This is the second deploy in a row whose first attempt stopped at that preflight with the secret present; why is unexplained. **Owner's check:** Voice at the table works. A chess move after this deploy was **not reported**. **Read by the implementer at 16:10 UTC, changing nothing:** `/health` `1b032740…`, ok, pooled; `/contract` level 3 with `challenges`, `yatzyResignation`, `profileDeletion`, `logout`, `wordDuel`, `statements` and `moveGrace` true and `legacyStarts: "refused"`; footer "v0.9.0 · Build 1b03274". **No new rollback floor**: the function can return to `687a0c8` or `a5faad9` with the migration in place, rehearsed with `a5faad9` on real Supabase in CI on both reviewed heads and on `main`; the floor stays `a5faad9`. |
| 2026-12-24 | `b5d4cbe` | `687a0c8` | **Voice at the table** (#189, PR #196; site only, no migration, no function change). Codex reviewed #196 at `685a3d1` (three findings) and at `4a769b2` (two), all fixed by `f4db398`, whose CI passed at the first attempt ([run 51656679841](https://github.com/Aha43/FriendlyGames/actions/runs/51656679841)). Reported to the implementer as merged from the approved head; merged from the owner's GitHub account on 2026-12-24 at 22:23 UTC as `b5d4cbe`. CI on `main@b5d4cbe` passed at the first attempt ([run 51677732645](https://github.com/Aha43/FriendlyGames/actions/runs/51677732645)). The publish of this build was not observed by the implementer (the footer was next read at `1b03274`). **Owner's check, 2026-12-25:** his first live try of Voice at the table worked; which actions and which device were **not reported**. |
| 2026-12-24 | `687a0c8` | `687a0c8` | **Statements backend** (#188, PR #194; migration `20261224120000_game_statements.sql` and function; **the site shows no statements**). Codex reviewed #194 at `aa1eb52`, found that statement writes skipped the game read's roster and saved-record validation, and approved the fix at `d30f7c3`, whose CI had passed at the first attempt ([run 51563317301](https://github.com/Aha43/FriendlyGames/actions/runs/51563317301)). Merged from the owner's GitHub account on 2026-12-24 at 10:58 UTC as `687a0c8`, identical in content to `d30f7c3`. Workers Builds published the site (success 11:01 UTC); nothing changes for players. CI on `main@687a0c8` passed on real Supabase at the first attempt ([run 51570646648](https://github.com/Aha43/FriendlyGames/actions/runs/51570646648), finished 11:09 UTC: 1192 unit, 387 backend + 24 migration, 168 browser + 8 with the v0.6.0, v0.8.0 and v0.9.0 sites, 0 unexpected backend errors, none flaky); it finished after the deploy had been reported. **Deploy, as reported to the implementer on the owner's behalf:** backups `20261224T110208Z-schema.sql` (36,621 bytes) and `20261224T110208Z-data.sql` (350,107 bytes); the first attempt stopped at the CLI's check for the function's secret, before any change was made; a read-only check afterwards confirmed that the secret existed, and the retry succeeded; the migration is applied; backend `687a0c8`, `statements: true`, legacy starts refused. Why the CLI's check failed the first time remains unexplained. **Owner's verification, as reported:** he played moves in two existing chess games with a friend and everything looked good. Read on 2026-12-24 at 11:07 UTC in a browser on the owner's computer, changing nothing: `GET /health` reads `{"ok":true,"commit":"687a0c8…","pooled":true}`; `GET /contract` reads level 3 with `challenges`, `yatzyResignation`, `profileDeletion`, `logout`, `wordDuel` and `statements` true and `legacyStarts: "refused"`; footer "v0.9.0 · Build 687a0c8". Site and backend are the same commit. No statement was written by any check; none can be written through the site until #189. **No new rollback floor**: the function can return to `a5faad9` with the migration left in place (see "Statements backend (#188): order and rollback"); the floor stays `a5faad9`. |
| 2026-12-23 | `eae2510` | `a5faad9` | **v0.9.0** (annotated tag `v0.9.0` → `eae2510`, tagged at 00:51:33 UTC with the message "v0.9.0 — Word duel with friends"; [GitHub release](https://github.com/Aha43/FriendlyGames/releases/tag/v0.9.0) of the same name published 2026-12-23 00:51:36 UTC from the owner's account with `make release`, which the owner ran (his terminal output, pasted to Codex and confirmed in Codex's review of #186; not seen by the implementer and not quoted here), not a draft or prerelease, the latest release, its notes equal to the v0.9.0 changelog section). Codex approved the release PR #185 at `8e6352d` and merged it on the owner's explicit acceptance (both as Codex stated in its review of #186; neither is on GitHub as a review or comment); GitHub shows the merge from the owner's account at 00:50:53 UTC as `eae2510`, identical in content to its last head `8e6352d`, whose CI had passed ([run 51167660257](https://github.com/Aha43/FriendlyGames/actions/runs/51167660257)). Workers Builds published `eae2510` (success 00:52:28 UTC); the site differs from `2e2aa74` in the version only (`git diff 2e2aa74 eae2510` touches the version files, the changelog and records). CI on `main@eae2510` passed on real Supabase at the first attempt ([run 51212389057](https://github.com/Aha43/FriendlyGames/actions/runs/51212389057): 1137 unit, 345 backend + 23 migration, 168 browser + 7 with the v0.6.0 and v0.8.0 sites, 0 unexpected backend errors, none flaky; one logged single repeat after "worker had retired"); it finished at 01:01:57 UTC, after the tag and the release. Read at 00:52:53–54 UTC in a browser on the owner's computer, changing nothing: footer "v0.9.0 · Build eae2510", header "Games with friends"; `/health` backend `a5faad9`, ok, pooled; `/contract` level 3 with `logout` and `wordDuel` true, `legacyStarts: "refused"`. **No backend deploy, migration, backup or cutover**: nothing under `supabase/` differs between `a5faad9` and `eae2510`. Rollback is the previous site build (`2e2aa74`), which loses nothing stored; the backend's floor stays `a5faad9`. |
| 2026-12-22 | `2e2aa74` | `a5faad9` | **Word duel screen** (#177, PR #184; site only, no migration, no function change). Codex reviewed #184 at `e7bf5a3`, found that Enter on the resignation question sent a guess and that recovery could wrongly say a word was never saved, and approved the fixes at `2df3f16`, whose CI had passed ([run 50998651713](https://github.com/Aha43/FriendlyGames/actions/runs/50998651713)). The owner merged it on 2026-12-22 at 19:40 UTC as `2e2aa74`, a squash of that head. Workers Builds published the site (success 19:42:09 UTC). CI on `main@2e2aa74` passed on real Supabase at the first attempt ([run 51151813264](https://github.com/Aha43/FriendlyGames/actions/runs/51151813264), finished 19:51 UTC: 1137 unit, 345 backend + 23 migration, 168 browser + 7 with the v0.6.0 and v0.8.0 sites, 0 unexpected backend errors, none flaky; one logged single repeat after "worker had retired"). **No backend deploy, backup or migration belongs to this entry.** Read on 2026-12-22 in a browser on the owner's computer, changing nothing: at 19:41:47 UTC the footer still read "Build a5faad9"; at 19:42:12 UTC it read "v0.8.0 · Build 2e2aa74", the header "Games with friends", and *Start a game* offered Chess, Yatzy and Word duel; `GET /health` read `{"ok":true,"commit":"a5faad9…","pooled":true}` and `GET /contract` level 3 with `challenges`, `yatzyResignation`, `profileDeletion`, `logout` and `wordDuel` true and `legacyStarts: "refused"`. No game was started or opened by that read. Rollback: the previous site commit, `a5faad9` (see "Word duel screen (#177): order and rollback"); the backend's floor stays `a5faad9`. The version stays 0.8.0 until the v0.9.0 release is merged and built. |

### First deployment: verification and limits (2026-10-18)

- `GET /health` → `{"ok":true,"commit":"025ff34…","pooled":true}`; the site footer shows
  `Build 025ff34`. CORS allows only the site origin.
- Production database (dashboard SQL): RLS on for all six tables, no `select`/`insert` for
  `anon` or `authenticated`, the archive trigger on `games`.
- Browser journeys against the deployed site (`PLAYWRIGHT_BASE_URL`, `FG_API_URL`): 16/16,
  twice, desktop and Pixel 7 profiles, with no 500s (177 successful calls: median 290 ms, max
  1.1 s from Norway).
- Found and fixed on the way: the local `GAME_DB_URL` uploaded by `supabase secrets set`
  (#23); Pages replaced by a Worker (#24); database connection exhaustion under load, fixed
  with the pooler (#25); the `previews` block for branch builds (#25).
- Production contains throwaway test players (`…@example.test`, including `smoke-…`) and
  their games from these runs. They do not appear in real players' lobbies or history.
- Limits: Free plan (no point-in-time recovery; the deploy script's dumps in `backups/` are
  the backup); identities were device-bound with no recovery (since 2026-11-01, email entry
  reopens a player from any browser; docs/backend.md); no rate
  limiting; `workers.dev` address only (no custom domain).
- The milestone acceptance is the owner and Harald playing a real game on the deployed site.
