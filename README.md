# FriendlyGames

A welcoming place to play games with friends and keep the story of those games.

**First milestone: play chess with Harald.**

The first prototype uses email entry without verified login: entering an email opens that
player from any browser (email ownership isn't checked yet; see docs/backend.md). Players
return to ongoing games or start a new chess game with a friend. The playing page
evokes friends meeting at a table in a park, with a seasonal backdrop and a clear,
comfortable board. Finished games become shared history.

Two friends can play chess or Fischer Random (Chess960) from their own devices at a table in
a park that follows the seasons: name-and-email onboarding, manually shared invitation links, server-checked moves, and a
shared history of finished games with a win/draw tally, replay and "play again".
*Play on one device* (top bar and lobby) is separate: you take turns on one device, and the game
is saved only in that browser, with its own saved game for each type.

**Playing again** needs no new invitation: under *Start a game*, *Play with* lists everyone you
have sat at a game with, by name, with how many games you share and when the last one was active.
Nobody is chosen until you pick someone; choose the game, pick a name and press *Start game*. You
play White, they play Black, and the game appears in both lobbies straight away. *Invite someone
new* keeps the email-and-link invitation for anyone you haven't played yet.

**Everyone accepts first.** Starting a game sends a challenge: nothing starts until everyone
invited has accepted, whether you picked a friend by name, sent a link, seated a Yatzy table or
asked for a rematch. *Your games* has three views. *Needs you* holds the games on your turn and
the challenges to answer (Accept or Decline, with an optional reason); *Waiting* holds the games
on someone else's turn and the challenges you sent or accepted; *Finished* holds the rest. Each
shows how many games and challenges it holds. Declining a Yatzy
table cancels it for everyone invited; the host can cancel a challenge until it starts. Whoever
hosted or had accepted is told in *Your games* who declined or cancelled, and why if a reason was
given, until they dismiss it. Games already under way are untouched, and a game from before that
is still waiting for a friend to join can be cancelled by whoever created it.

**Yatzy** is for two to four friends at one table. Under *Start a game*, choose *Yatzy*, the
order (*Forced*: fill the card top to bottom; *Free*: any empty row) and one to three people you
have already played, in the order they will take their turns after you. Everyone is seated at
once and finds the table in their lobby. The server throws the dice: tap dice to keep them
between throws, then press the throw button; pick a row to see what it would score and press
*Score*. Scoring on your first or second throw banks two or one extra throws for a later turn,
and unused ones break a tie. You can leave with *Resign from this table…* at any time: your
recorded scores stay on the card, the others play on, and the last player left wins by
resignation. Finished tables are kept under *Yatzy results*, apart from the
chess tallies. Having shared a table, any two of its players can start a chess game with each
other.

**Inviting a friend.** On *Your games*, *Invite a friend* gives you a link to send, without
choosing a game or typing an email. One link is for one friend and works for 30 days. Your
friend sees who invites them, enters their email if they are new, and accepts; no game is
started. You then find each other under *Play with* for Chess, Fischer Random and Yatzy. Waiting
invitations are listed with their dates, and a lost link is replaced (the old one stops
working). Inviting someone to a particular chess game by email works as before.

**Player details.** Your name in the top bar shows your own details with your email, which
only you see. *Details* beside a name under *Play with* shows who that is to you: connected by
invitation since when, and how many games you share, never their email. A game still waiting
for someone you invited by email shows you, and only you, the address you invited.

**Deleting a finished game.** On a finished Chess, Fischer Random or Yatzy game, anyone who
played it can choose *Delete game…*. The confirmation names the game and says it disappears for
everyone, including from history and results, and can't be undone. If it is the last game you
share with someone, it names them: they leave *Play with* until you share another game. A
rematch of a deleted game stays. Games still waiting or being played can't be deleted.

In **Fischer Random** the pieces behind the pawns start in one of 960 arrangements, drawn by the
server when the game is created and the same for both sides; every piece moves as usual. To
castle, select your king and use a castle button: king and rook end on g/f (kingside) or c/d
(queenside), as in ordinary chess. A king move never castles by accident.

- [Product brief](docs/product-brief.md)
- [First sprint](docs/sprint-01.md)
- [Sprint 2 — Across the table from Harald](docs/sprint-02.md)
- [Future park ideas](docs/future-ideas.md)
- [Development workflow](docs/development.md)
- [Version roadmap](docs/roadmap.md)
- [Sprint 3 — Correct starts and repeatable development](docs/sprint-03.md)
- [Sprint 4 — Captured pieces at a glance](docs/sprint-04.md)
- [Sprint 5 — Chess and Fischer Random](docs/sprint-05.md) (v0.2.0, released)
- [Sprint 6 — Play again with friends](docs/sprint-06.md) (v0.3.0)
- [Sprint 7 — Yatzy with friends](docs/sprint-07.md) (v0.4.0)
- [Sprint 8 — Finished game cleanup](docs/sprint-08.md) (v0.5.0)
- [Sprint 9 — Invite friends before choosing a game](docs/sprint-09.md) (v0.6.0)
- [Sprint 10 — Joining and leaving the table](docs/sprint-10.md) (v0.7.0)
- [Sprint 11 — Less scrolling, easier play](docs/sprint-11.md) (v0.8.0, released)
- [Sprint 12 — Word duel with friends](docs/sprint-12.md) (v0.9.0, released 2026-12-23; includes Log out)
- [Sprint 13 — A voice at the table](docs/sprint-13.md) (v0.10.0, released; includes Undo before sending)
- [Sprint 14 — Across the table](docs/sprint-14.md) (v0.11.0, proposed; one-device chess on a flat iPad)
- [Game-type architecture plan](docs/game-types.md)
- [How the app is opened, and where it starts](docs/launch-paths.md)
- [Source publication](docs/source-publication.md)
- [Changelog](CHANGELOG.md)
- [Agent guidance](AGENTS.md)

## Getting started

Requires Node.js 24 (see `.nvmrc`) and npm; the local backend needs Docker and the
[Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started).
`make` lists every command; each one runs the npm/Supabase commands named beside it.

| Command | What it does | Runs |
| --- | --- | --- |
| `make setup` | Install exact dependencies | `npm ci` |
| `make doctor` | Check Node 24, npm, Supabase CLI, Docker and the project link | |
| `make up` / `make down` | Start / stop this project's local backend; `down` keeps local data | `supabase start` / `stop` |
| `make dev` | App at http://localhost:5173 | `npm run dev` |
| `make phone` | Same, reachable from a phone on your Wi-Fi | `npm run dev -- --host` |
| `make check` | Lint, types, unit/component tests, build | `npm run check` |
| `make test-backend` | Backend integration tests (needs `make up`) | `npm run test:backend` |
| `make e2e` | Browser journeys, desktop and phone (needs `make up`) | `npm run e2e` |
| `make e2e-legacy` | The released v0.6.0 and v0.8.0 sites, each built from its own commit, against this backend: v0.6.0 before and after the challenge cutover, v0.8.0 beside Word duels (needs `make up`; flips the local switch) | `npm run e2e:legacy` |
| `make verify` | `check`, `test-backend`, `e2e` in order, stopping at the first failure | |
| `make build` / `make preview` | Production build / serve it locally | `npm run build` / `preview` |
| `make version` | The checked-out version and commit (local, **not** what is deployed) | |

Production commands, run deliberately by the owner (docs/deployment.md):

| Command | What it does |
| --- | --- |
| `make prod-status` | Read-only: the live site, and the backend's deployed commit, database and pooler status; fails if the site or backend is unhealthy |
| `make prod-name-check` | Read-only: player names that collide on the linked project (trim, NFC, ignore case), by ID, name, games and date, no emails; exits non-zero on collisions or an incomplete check |
| `make backup` | Back up the production database into `backups/` (private, git-ignored); only complete dumps are kept |
| `make deploy-backend` | Back up, apply migrations and deploy the function, from a clean, up-to-date `main` (`scripts/deploy-backend.sh`) |
| `make prod-e2e` | Browser journeys against the live site; they create throwaway `@example.test` players |
| `make cutover-challenges` | Shows whether games can still be started without acceptance (#133). `TO=refused` cuts over, `TO=allowed` undoes it; changes nothing else |
| `make release` | Tag and publish the merged release commit of `package.json`'s version as a GitHub release; does not deploy (docs/deployment.md, "Releasing a version") |

The npm scripts keep working directly. The app talks to the game API at
`VITE_GAME_API_URL` (see `.env.example`). Unset, it uses the local stack on the same host
as the page, which is how `make phone` works. Local play (`#/local`) needs no backend.

## Checks

CI (`.github/workflows/ci.yml`) runs the same make commands on every pull request and push
to main, in three jobs: `make check` (ESLint, TypeScript, Vitest including the Makefile's own
tests, build), and `make up` followed by `make test-backend` or `make e2e` on a fresh local
backend. `npm run test:watch` runs Vitest in watch mode.

Browser journeys (Playwright, desktop and phone) build the app and run against
`vite preview`; they need Chromium once per machine: `npx playwright install chromium`.

## Technical direction

Proposed starting point: React, TypeScript and Vite, with Supabase for the shared
backend, following the useful parts of NamWeb. Confirm dependencies and hosting
when scaffolding; keep the initial application small.

## Shared-game backend

A Supabase database and Edge Function for playing across devices. Setup, API and
identity limits: [docs/backend.md](docs/backend.md). With Docker running:

```bash
supabase start
npm run test:backend
```

## Deployment

A Cloudflare Worker serving the static site (`wrangler.jsonc`) and a hosted Supabase project
(API and database). Setup, secrets,
releasing, verification and rollback: [docs/deployment.md](docs/deployment.md).

## Third-party assets

External code and artwork, their sources and licenses are recorded in
[docs/third-party-assets.md](docs/third-party-assets.md).

## Licence

FriendlyGames is free software: you can redistribute it and/or modify it under the terms of the
GNU General Public License as published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version. It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Copyright © 2026 Arne Halvorsen. The licence was chosen so the web build can include
[chessops](https://github.com/niklasf/chessops) (GPL-3.0-or-later) for Fischer Random
([decision 0001](docs/decisions/0001-chess960-engine.md)). Third-party code and artwork keep their
own licences ([docs/third-party-assets.md](docs/third-party-assets.md)); the published site links
to each licence and to this source. How the source is published and kept in step with the site:
[docs/source-publication.md](docs/source-publication.md).
