# Shared-game backend

The backend lets two players on separate devices play one chess game. It is a
Supabase Postgres database plus one Edge Function, `game-api`, which is the only
way in: clients send actions, the server checks them with the same chess rules the
app uses, and stores the result atomically.

```
browser ──HTTPS──▶ game-api (Edge Function, Deno) ──SQL──▶ Postgres
                    │ device credential check            │ RLS on, no policies,
                    │ chess.js rules (shared code)        │ no grants to anon/authenticated
```

## Runtime decision

Sprint 2 proposed Supabase Edge Functions if the existing TypeScript chess model runs
there. Checked on 2026-10-11 with Supabase CLI 2.105.0 (edge runtime, Deno 2):

- `chess.js` 1.4.0 loads from npm and plays moves.
- The app's own rules module runs unchanged. It lives in
  `supabase/functions/_shared/chess/` so deployments bundle it; the frontend imports it
  through the `@shared` alias.
- The function receives `SUPABASE_DB_URL` and connects with
  [postgres.js](https://github.com/porsager/postgres), which gives real transactions
  and row locks for the atomic checks below.

No alternative runtime is needed.

## Local setup

Requires Docker (Docker Desktop running) and the
[Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started).
CI pins CLI 2.105.0.

```bash
supabase start          # database + API gateway + edge runtime; applies migrations
npm run test:backend    # integration tests against the running stack
supabase db reset       # recreate the database from migrations
supabase stop
```

`npm run test:backend` runs `tests/backend/` in parallel, then the migration rehearsals in
`tests/backend/migrations/` one file at a time. Those drop and recreate schema objects inside
rolled-back transactions, which would deadlock parallel signups; any new test that changes the
schema belongs there (a tooling test enforces this). Test players get random unique emails
(`uniqueSuffix` in `tests/backend/client.ts`), and setup failures name only the operation,
HTTP status and error code: never print response bodies, credentials or tokens (#60).

- Only the services the API needs run (`supabase/config.toml` disables Studio, Auth,
  Realtime, Storage, mail capture and analytics).
- Ports are in the 563xx range so the stack can run beside other local Supabase
  projects: API `http://127.0.0.1:56321`, database `127.0.0.1:56322`. The function
  is at `http://127.0.0.1:56321/functions/v1/game-api`.
- Tests can target another stack with `FG_API_URL` and `FG_DB_URL`.
- After editing function code, if a change does not show up, restart the runtime:
  `docker restart supabase_edge_runtime_friendlygames`.
- In production the function connects through the pooler secret `GAME_DB_POOLER_URL`
  (docs/deployment.md, "Database connection"). Otherwise it connects with Supabase's `SUPABASE_DB_URL`. Locally its host is the
  container name `supabase_db_<project>`, which Deno's resolver rejects because of the
  underscores, so `databaseUrl.ts` swaps in the container's alias `db.supabase.internal`.
  Hosted URLs are used unchanged. (An earlier `GAME_DB_URL` in `config.toml` was uploaded
  to production by `supabase secrets set` and broke it; never put local values in
  `[edge_runtime.secrets]`.)

## Identity: email entry (prototype)

Owner decision for the friends-only prototype (#29, superseding #27's "email never grants
access"): **entering an email opens that player.** Email ownership is not checked, so anyone
who knows a player's email can act as them. The onboarding screen says so. Verified
authentication is future work.

- `POST /players { email }` opens the player whose normalised email matches, in this browser.
  If no player has the email, it answers `404 player_not_found`; the client then asks for a
  name and sends `{ email, displayName }`, which creates the player (`201`). An existing
  player keeps their own name whatever name is sent.
- Every successful call returns a fresh **device credential** for this browser only: 32
  random bytes, base64url (43 characters). The server stores only its SHA-256 hash, in
  `player_credentials`, one row per browser. A player's other browsers stay signed in.
- The client keeps the credential in `localStorage` and sends it as `X-Device-Credential`
  on every other request; that credential, not the email, authorises reads and actions.
  If the browser's storage is cleared, entering the email again opens the same player.
- Simultaneous first entries for one new email resolve to one player: the unique email index
  lets one transaction win, the others roll back completely and join the winner's player.
- Repeating a call (e.g. after a lost response) reaches the same player again and only adds
  another credential, so the client repeats it after momentary failures like other safe
  requests. Unused credentials from lost responses are harmless.
- Email is private: it is stored apart from games and never returned to other players.
  Entering an email returns only that player (id, name, email). There is no player directory.
- A player whose email was detached (reconciling duplicates below) keeps its browsers but
  can't be entered by email; that email is never silently reattached to it.

## Log out (#174)

`POST /logout`, with the credential as on any request, ends **that credential** and nothing
else: `200 { loggedOut: true }`.

- The row in `player_credentials` is deleted. The first browser's hash is also on the player's
  row (`players.credential_hash`, kept for the function from before #29); when the revoked
  credential is that one, the copy is replaced in the same transaction by 32 random bytes that
  are the hash of nothing, as a deleted profile's is. Another credential's copy is never
  touched. No migration.
- The transaction locks the player's row for update before anything else, on a connection
  without the usual caller guard (which takes a shared lock first): two log-outs of the first
  credential sent together would otherwise wait on each other. It refuses a deleted profile
  itself. Several log-outs at once, beside the player's other requests, all get an answer.
- The player, their games, challenges and friends, and their other browsers' credentials are
  unchanged. Nothing is resigned or deleted.
- A request that was already authenticated may still finish. The next request with the
  credential is answered `401 unauthenticated`. That includes a repeat of `POST /logout`,
  which can revoke nothing further: to the client, a `401` to its own log-out request means the
  credential already does not work.
- Entering the email again opens the same player with a new credential. **This is not account
  security**: email ownership is still not checked, so anyone who enters the email can open
  the player. Old credentials of other browsers are not removed in bulk.
- `GET /contract` adds `logout: true`; the level stays 3. A site asks before offering the
  button, so against a backend without the route it offers no *Log out*.

**In the site.** *Log out* is in the player's own details, apart from *Delete profile…*.

1. The session ends in the tab first: its pages are gone and its late answers are ignored.
2. The browser forgets the account (`friendlygames.identity`, `.invitations`,
   `.profileDeletion`), and views kept in memory (the selected tab and opened lists, starts
   and friend links under way, a pending notice). Games under "Play on one device" stay.
3. The server is asked once to end the credential, which until the answer lives only in that
   one function call. `200` or `401`: "You are logged out". No answer, a timeout or a `5xx`:
   the browser has still forgotten the player, and says that ending the sign-in **could not
   be confirmed** and that a tab already open as that player may keep working until it is
   reloaded. Only that fact is kept across a reload (`friendlygames.logoutUnconfirmed`, `true`),
   never the credential; nothing is sent again by itself.
4. Nobody can enter while the request is unanswered (at most the 10 s time limit).

With a profile deletion unanswered, the dialog first says that logging out means this
browser can no longer find out what became of it. Afterwards the entry page says so too,
naming nobody (`friendlygames.profileDeletionUnconfirmed` holds `"logout"`), through reloads,
until it is dismissed or someone enters.

**Tabs and late answers.** Storage is shared by all tabs, so:

- Everything kept for an account is read and written only for the credential that is stored
  at that moment. A late answer for a player who has left cannot save their link in the next
  player's browser, read theirs, or sign them out.
- A tab compares its player with the stored one on `storage`, `visibilitychange`, `pageshow`
  and `focus`, and before every request that carries a credential (which is then not sent).
  If they differ it shows what a reload would: the entry page, or the stored player's pages
  from the start, at `#/` if it was on a game.
- An answer is for the session that asked. Every request with a credential is checked again
  when its answer arrives; if the browser changed hands meanwhile, the answer, good or bad, is
  dropped and the page gets "no answer". A write may still have been carried out for the
  earlier player, who finds it when they are back. Link and join pages also check before
  showing a result or going to a game, and start over when the session changes.
- An email entry that is answered after someone else got in (or after its form was taken
  away) saves nothing and replaces nobody. The credential it was just issued, which no
  browser will hold, is ended with `POST /logout`; if that fails it is simply never used, and
  counts as one more browser sign-in until the profile is deleted.
- A `401` is about the credential it was answered to. "We don't recognise this browser any
  more" and its button act on that tab's own player only.
- Limits: a tab that gets no event and makes no request shows the old player's last page
  until it does; what it shows was already loaded. If the server could not be reached at
  log-out, the credential still works in such a tab. With storage disabled the site cannot
  sign anyone in at all (as before).

## One player per email

Email identifies one player (#27): the database has a unique index on the normalised email
(`lower(btrim(email))`, matching how the API stores it; no provider-specific rules), so an
email entered again always reaches the same player instead of creating a second one.

The migration that adds the index (`20261018200000_unique_player_email.sql`) refuses to run
while any email is shared, with a count but no emails, so nothing is dropped or merged
silently. Reconcile existing duplicates first:

1. **Preflight** (SQL editor; shows no emails):
   ```sql
   select dense_rank() over (order by lower(btrim(c.email))) as email_group,
          left(p.id::text, 8) as player, p.created_at as signed_up,
          (select count(*) from game_participants gp where gp.player_id = p.id) as games,
          (select count(*) from game_actions a where a.player_id = p.id) as actions,
          (select count(*) from games g where g.created_by = p.id) as created_games
     from player_contacts c join players p on p.id = c.player_id
    where lower(btrim(c.email)) in (
            select lower(btrim(email)) from player_contacts group by 1 having count(*) > 1)
    order by 1, p.created_at;
   ```
2. **Decide with the owner**, per group, which player is the person's real one, on evidence
   such as which browser holds which player and which one has the games. Matching email
   alone proves nothing.
3. **Detach the email from the other player(s)** by deleting only their `player_contacts`
   row, with guards: the player keeps its row (its browser still opens it), and the statement
   refuses if that player has any games, actions or created games. Games, history and
   participant rows are never deleted or merged.
4. Run the preflight again (expect no rows), then deploy the migration.

## Unique player names

Since #76 no two players share a name. Player IDs stay the identity; names are only what
friends recognise and, from #72/#73, pick each other by. Names are not credentials.

- **The rule**, in one place, the database: trim surrounding spaces, Unicode NFC (a
  precomposed "Å" and "A" + combining ring are the same), then lowercase with ICU's Unicode
  case rules (`collate "und-x-icu"`; the database's own `C.UTF-8` collation would leave "Å"
  as it is). Index `players_display_name_unique` in
  `20261108120000_unique_player_names.sql`. Stored names keep the spelling chosen
  (capitalization, accents, inner spaces); inner spaces count ("Åse Ø" ≠ "Åse  Ø").
- **Sign-up**: a new email proposing a taken name gets `409 name_taken`, and no player, contact
  or credential is created. It never says who has the name. An existing email still opens its
  own player whatever name is typed. Two new emails racing for one name: one wins, the other
  gets `409`. One new email racing with itself (a retry): every request opens the same player.
- **Old cached pages** keep working; for a taken name they show their generic "Something went
  wrong" message instead of the specific one, and nothing is created.
- **Collisions before the migration**: `make prod-name-check` (read-only) lists players whose
  names collide by player ID, stored name, number of games and creation date, never emails.
  The migration refuses to apply while any collide (it rolls back and changes nothing), and
  `make deploy-backend` runs the check before it backs up or changes anything. Nothing is ever
  renamed, merged or deleted automatically: the owner decides each case (for example, renaming
  an old `@example.test` test player in the dashboard), then runs the check again.

## Games with previous opponents (#72)

A **previous opponent** is anyone who has had a seat in a game with you: ongoing or finished,
chess or Fischer Random, including games of a type or stored version your client cannot show.
It comes from actual seats, never from emails, names or unused invitations: someone you invited
who never joined is not one. There is no contact list, friend request or search.

- **Listing** (`GET /opponents`): each previous opponent once (by player ID), with their name,
  `sharedGames` (how many distinct games you have shared) and `lastSharedGameUpdatedAt` (the
  latest time any of those games was created, joined or had an action: a move, castle or
  resignation; it does not mean a move was played). Both count only your games with them. It is
  a list of people, so `types` does not filter it, and it never returns or decodes games. No
  emails, credentials or tokens, and nobody else's relationships.
- **Starting a game** (`POST /games` with `friendPlayerId`, instead of `friendEmail`): the server
  itself checks that you and that player share a seated game. Then it creates an active game
  with both seated: no invitation, link or acceptance step. Either player can start any number of
  games with the other, without approval (deliberate for this friends-only prototype). The other
  player finds it in their game list on the next refresh. Fischer Random draws its start once.
- **Retries**: a `requestId` stands for one exact intent: game type, target mode (email or
  player) and recipient. Reusing it for anything else is `409 request_id_reused`, before anything
  changes. This needs no migration: an email game always keeps its invitation row (with the
  invited email), and a direct game never has one; its Black seat is the chosen player.
- **Compatibility**: the email invitation path, rematches (colours swapped), old clients and
  `types` filtering are unchanged. Old clients simply never send `friendPlayerId`; a direct game
  of a type they read appears in their list like any other active game.
- **Deployment**: function only, no migration. Deploy the backend (owner, `make deploy-backend`)
  before merging the UI that uses it (#73). Rollback to the previous function is safe: games
  created directly are ordinary two-seat games every version reads.

## Friends before games (#110)

A player can invite a friend with a link, without choosing a game or typing an email.
Accepting connects the two players for good and creates no game. The site for this comes with
#111; the backend is deployed first.

**Schema** (migration `20261121120000_friend_connections.sql`, additive):

| Table | Holds |
| --- | --- |
| `friend_invitations` | one row per invitation: creator, creation request ID, token hash, created and expiry times, and who accepted it and when |
| `player_connections` | one row per connected pair, smaller player ID first; independent of games |

**Rules**

- A link is for one friend. It works for 30 days from creation, until someone accepts it or it
  is replaced. Only links nobody accepted expire: a connection and a started game never do.
- A player may have at most 20 unused, unexpired links. Accepted and expired ones do not count.
  Creations by one player run one at a time (their player row is locked), so the cap holds when
  several arrive at once. Creating never cancels another link.
- Accepting connects the accepter and the inviter in both directions. The same player accepting
  again gets the same connection (`duplicate: true`). A different player, an expired link, a
  replaced link and an unknown link all get `404 friend_invitation_unavailable`, which does not
  say which. Your own link is `409 own_friend_invitation`. The invitation row is locked, so of
  several players accepting at once exactly one gets it. If the two were already connected or
  already share games, acceptance succeeds and uses the link up.
- Tokens are stored as hashes, as for game invitations, so a link can never be shown again.
  - A retried creation (same request ID) finds the same invitation and hands out a new link
    for it; the lost link stops working and the expiry stays. It never takes a second slot.
    After acceptance it gets `409 friend_invitation_accepted`; after expiry
    `410 friend_invitation_expired`.
  - Replacement gives a pending invitation a new link and a fresh 30 days, in the same slot,
    also at the cap. The old link stops working at once. Repeating it after a lost answer
    replaces again. Replacement and acceptance lock the same row: whichever comes first wins,
    and one invitation never connects two people.
- There is no way to remove a connection in this version.

**Eligibility.** A player may start a game with someone they share a seat with (as before) or
are connected to. This one rule is used by the picker, by direct starts, by Yatzy tables (the
host and each guest), and by the deletion warning: a connected friend never appears in
`removesFromPlayWith`. Joining or playing a game does not create a connection, so people who
only share games still leave *Play with* when their last shared game is deleted.

**Older clients.** A site from before #110 formats a "last shared game" date for every person
in the picker. `GET /opponents` therefore returns friends who share no game only to a client
that asks with `friends=1`. That client gets `connectedAt` on every entry (null when not
connected) and, for a friend without a shared game, `sharedGames: 0` and
`lastSharedGameUpdatedAt: null`. Without the flag the list and its fields are exactly as
before. Starting a game with a connected friend is authorized for every client.

**Who may read what**

- The preview is for whoever holds the link, also before they have a player. It returns the
  inviter's display name and a state: `open`, or for a signed-in viewer `own` (their own link)
  or `accepted` (they accepted it). Nothing else about anyone.
- The pending list is the creator's own: ID, created and expiry times. No tokens and no
  recipients, since a link has none.
- `GET /games/:id/invitation` gives the creator of a waiting game the recipient email they
  typed, including for games made before this change. The invited player gets
  `403 not_creator`, anyone else `404 game_not_found`, and once someone has joined it is
  `409 invitation_used`. The email is in no game view, list or picker.

Rollout and rollback:

- `make deploy-backend` takes the backup, applies the migration, then deploys the function.
  The new function needs the migration. Deploy before the #111 site is merged.
- The migration changes no existing row
  (`tests/backend/migrations/friend-connections.test.ts`).
- The previous function (`8d4e13c`) works on the migrated schema and ignores the new tables.
  After such a rollback, friends connected only by invitation leave *Play with* and cannot be
  started with until rolled forward; their connections and any games they started are kept.

## Challenges: accepting before a game starts (#133)

Every invited player explicitly accepts before a **new** game starts: someone from *Play
with*, a friend sent a link by email, a rematch, each guest at a Yatzy table. Creating a
challenge is the host's own acceptance. Existing games keep the behavior they were made with;
nothing here is applied to them.

**A challenge is not a game.** It is its own record (`challenges`, with `challenge_seats` and,
for a link, `challenge_links`). The game row is created only when the last guest accepts,
already `active`, exactly as a direct start or a table is created. So a pending, declined or
cancelled challenge never appears in `/games`, `/history` or `/opponents`, makes nobody a
previous opponent, and cannot be played. A client or function from before challenges does not
see them at all.

### Client declaration

A client that knows challenges sends `contract=2` next to `types=` on every request. No
declaration means level 1: every client up to v0.6.0. All challenge, notice and
waiting-game-cancellation routes answer a level-1 caller `422 unsupported_game` with a reload
message. `GET /contract` (no sign-in) says what the backend offers:
`{ contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, wordDuel: true, legacyStarts: "allowed" | "refused" } }`.
A site on a backend from before challenges gets `404` there and keeps the old immediate start.
Level 3 (#135) is a client that reads Yatzy tables with a resigned seat and may resign from a
table; see [Resigning from a table](#resigning-from-a-table-135).

### Lifecycle

`pending` → `started` (the last guest accepted) | `declined` (a guest) | `cancelled` (the host).

- **Create** (`POST /challenges`): `requestId` is required, and with the creator it is the retry
  key, as for games. Targets: `friendPlayerId`, `friendEmail` (chess family; returns a link),
  `friendPlayerIds` + `mode` (a table), or `rematchOf` alone. Who may be challenged is who may be
  played with today (a shared seat or a connection), with the same single `opponent_not_found`.
  The seats in the game to be are fixed at creation: host White (a rematch swaps the source's
  colours), table order as chosen. At most 20 pending challenges per host (`challenge_limit`).
- **Accept** (`POST /challenges/:id/accept`): repeatable. The answer carries `game` once this was
  the last acceptance, and for every repeat after it.
- **Decline** (`.../decline`): any guest, also one who had accepted, until the start. Optional
  reason: `preset` (`unknown_game`, `no_time`) or `text` (plain, one line, at most 200
  characters), never both.
- **Cancel** (`.../cancel`): the host only.
- **A link** (`POST /challenges/link/preview|accept|decline` with `{ token }`): the preview works
  signed out and shows the host's display name and the game type, nothing else. Accepting or
  declining needs a player (the existing email entry) and takes the link's seat in the same
  step, so a seat is never held by someone who has not answered. Only the token's hash is
  stored. The invited email is returned to the host alone, while the seat is open.
- **Rematch**: both players asking converge on one challenge (one pending rematch per finished
  game). The second request gets the first one's challenge with `duplicate: true`. Asking is not
  accepting: the guest still answers. The second player's own request ID is recorded with that
  challenge (`challenge_request_aliases`), so their retry is answered from it whatever happened
  since (`410 challenge_closed` after a cancel, never a new challenge). The game a rematch was
  asked of is kept as asked (`rematch_source`, no foreign key): after that game is deleted, the
  same request ID for another game is still `request_id_reused`.
- **Notices** (`GET /notices`, `POST /notices/:id/acknowledge`): a decline tells the host and the
  guests who had accepted, with the reason; a cancellation tells the guests who had accepted.
  Guests who never answered are not told. Acknowledging deletes the notice and its reason; there
  is no archive.

Every transition takes the challenge's row lock, so two requests are decided in order. A
link is read again once that lock is held: a link the host replaced while its holder's answer
waited is no link (`404`). Creating takes the host's player row first, so identical requests
sent at once are answered one after the other, and the second finds the first's challenge
before the limit is counted.

| Situation | Answer |
|---|---|
| Acting on a declined or cancelled challenge | `409 challenge_closed` with the challenge |
| Declining or cancelling after the start | `409 challenge_started` with the challenge and the game |
| The host declining, or a guest cancelling | `409 host_cancels`, `403 not_host` |
| Create retry: pending or started | `200`, `duplicate: true` (a fresh link while the link seat is open; `gameId` once started) |
| Create retry: declined or cancelled | `410 challenge_closed` with the challenge; nothing is created |
| The same request ID for another type, target, mode or roster | `409 request_id_reused`; nothing changes |
| A link already answered by someone else | `409 invitation_used`; a preview of it is `404`, as for an unknown link |
| A rematch requested or accepted when that game's rematch already exists | `409 rematch_exists` with the game; a pending challenge for it ends as cancelled |
| A rematch requested with the other Undo setting than the finished game's (#190) | `409 rematch_setting_fixed` with `moveGrace`, the inherited value; nothing made or joined, and checked before an existing rematch is answered |
| Not a participant, or an unknown ID | `404 challenge_not_found` |

### After the game is deleted

A game that came from a challenge can be finished and deleted (#93), and a deleted game
leaves nothing about its players, type or content. The database enforces the same for the
challenge: a `before delete` trigger on `games` reduces it to a tombstone, whichever version
of the function deletes the game. The tombstone keeps the challenge ID, each request that
led to it (player and request ID: the creator's and, for a rematch both players asked for, the
other's) and the link's token hash; the seats, type, options, rematch source, invited email
and any notice are removed.

| Request about a tombstone | Answer |
|---|---|
| The creator's `POST /challenges` retry | `410 game_deleted`; the request ID never creates anything again |
| `GET /challenges/:id`, accept, decline, cancel | `410 game_deleted` for any signed-in caller who presents that ID |
| Link accept or decline | `410 game_deleted` |
| Link preview | `404 challenge_not_found`, exactly as an unknown link |

The `410` is the fixed code and message only. It is never in a list.

### Rollout and the owner's cutover

1. **Deploy the backend.** Challenges work for level-2 clients; every existing creation path is
   unchanged. The migration writes the switch as `allowed`.
2. **Merge the site that uses challenges** (#134).
3. **Cut over:** `make cutover-challenges TO=refused`, run by the owner. From then on a legacy
   immediate start that would create a new game (`POST /games` of any kind,
   `POST /games/:id/rematch`) is answered `422 unsupported_game` with "Starting a game has
   changed. Reload the page to update." `make cutover-challenges` alone shows the state,
   `TO=allowed` undoes it, and `make prod-status` and `GET /contract` report it.

The switch is one row in `api_settings`. Nothing but those two statements writes it: not a
migration, a deploy or a client.

**Atomic with creation.** A legacy start that would create a game reads the switch
`for share` inside its transaction and holds that lock until it commits. The cutover updates
the row, so it waits for every such start, and none after it can read `allowed`.

**Retries across the cutover.** Only new starts are refused. `POST /games` decides in this
order: a deletion tombstone for the request ID → `410 game_deleted`; a game already made by
this creator with this request ID → that game (`200`, `duplicate: true`, with a fresh link for
an unjoined email game), or `409 request_id_reused` if the request differs, with nothing
changed; otherwise it is a new start, allowed before the cutover and refused after it. A rematch
that already exists is still returned; a new one is refused.

**Never affected:** playing, joining through an old game link, renewing an old link, history,
deletion.

**What an old tab shows after the cutover** (checked with the real v0.6.0 build, `make
e2e-legacy`): starting chess, Fischer Random or Yatzy shows the reload message as written,
because `unsupported_game` is the one creation error whose server message v0.6.0 displays.
*Play again* is refused too, but v0.6.0 has one fixed sentence for any rematch failure
("Couldn’t start a new game: the game server didn’t answer. Try again."), so there it cannot be
told to reload. Nothing is created either way.

**Rollback.** The previous function ignores the new tables and the switch: pending challenges
are invisible until rolling forward, legacy starts work again, started games are ordinary
games, and a challenge-created game it deletes still leaves the tombstone. This is rehearsed
with the v0.6.0 function from git in `tests/backend/migrations/challenges.test.ts`. Keep the
migration.

### Cancelling a waiting game (#133)

`POST /games/:id/cancel` (level 2): the creator of a chess-family game still waiting for
someone to join may cancel it. The game, its link and any opening White saved are deleted; no
result is recorded; the creation request is tombstoned, so a late retry gets `410
game_deleted`. It takes the invitation's lock first, as joining does: either the join came
first and the answer is `409 already_joined` with the game, or the link no longer exists.
Level-2 views carry `canCancel`.

## Games and invitations

- Creating a game seats the creator as White and returns an **invitation token** once.
  The token is stored hashed, beside the friend's email (private metadata).
- Creation takes an optional client `requestId`. If the response is lost after the
  server committed, retrying with the same ID returns the same game instead of a second
  one. Because only the token's hash is stored, the retry cannot return the lost token:
  it issues a new one and the old link stops working (`invitation` is `null` once the
  friend has joined). The same `requestId` with another friend or game type is a different
  game: `409 request_id_reused`, and nothing is changed. `POST /games/:id/invitation` does the same for the creator at any
  time while nobody has joined, e.g. from a device that never received the link. Issuing
  and redeeming lock the same invitation row, so they cannot interleave.
- The creator shares the token as a link by hand. Possession of it lets one player
  claim the Black seat, once. The seat claim is serialised with a row lock, so two
  racing players cannot both get it. The same player redeeming again gets the game back;
  anyone else gets `invitation_used`.
- **Opening while waiting (#33).** Before the friend joins, the creator may make a legal
  move if it is their colour's turn: the creator plays White, so that is the opening move.
  The game stays `waiting` (revision + 1), the invitation stays usable and the empty seat is
  then to move, so nothing else can happen until someone joins. Joining keeps the moves and
  activates the game as usual, so the friend can reply at once. Resigning while waiting is
  refused (`not_started`).
- Every game read and action requires being a participant. For anyone else, a game is
  indistinguishable from a missing one (`404 game_not_found`).

## History and rematches

- `GET /history` lists the player's finished games per game type and opponent, newest
  first, with a tally computed over all of them (not a page of recent games). Only the
  player's own games of the types the client reads appear (see Game types).
- `POST /games/:id/rematch` ("Play again") starts a new, active game for the same two
  players with colours swapped. No invitation is needed. `games.rematch_of` is unique,
  so whichever player asks first creates it and the other is given the same game; each
  game view carries `rematchGameId`.
- Finished games are archived records: a database trigger
  (`keep_finished_games_unchanged`) rejects any update to a game whose status is
  `finished`, so neither a bug nor a direct SQL update can rewrite history. The one exception
  is detaching a rematch from a deleted source (see below).

## Deleting a finished game (#93)

Any participant may delete a **finished** game of any type. It is then gone for everyone.

- `GET /games/:id/deletion` is the read-only check behind the confirmation. It returns
  `removesFromPlayWith`: the co-players for whom this is the last game they share with the
  requester. It uses the rule of the previous-opponent picker, leaving this game out. It is
  empty when everyone stays eligible.
- `DELETE /games/:id?warned=<id>,<id>` deletes in one transaction. `warned` lists the players
  the confirmation said would leave *Play with* (empty for nobody). The server works the list
  out again on the locked rows. If it is not exactly the `warned` set, nothing is deleted:
  `409 deletion_changed` carries the current `deletion`, which the site shows before asking
  again. Deletions that involve a common player run one at a time (their player rows are
  locked in ID order), so two of them cannot each rely on the other's game. It
  also locks the game, checks that the requester has a seat and that the game is finished, and
  deletes the row. The database cascades to
  seats, invitations and actions. Players and other games are untouched. History, tallies,
  Yatzy results and `GET /opponents` are computed from what remains, so they follow at once.
- Refusals change nothing:
  - a waiting or active game: `409 not_finished`
  - a missing game, a game the requester has no seat in, or a malformed ID:
    `404 game_not_found`, the same answer for all three
  - a game of a type the client did not ask for: `422 unsupported_game`
- A repeated or concurrent delete finds nothing and gets `404 game_not_found`. The client
  treats that as "deleted" only when its own earlier attempt went unanswered.
- **Rematches survive.** `games.rematch_of` is `on delete set null`, so a rematch of a deleted
  game becomes a game without a source, active or finished, with nothing else changed. The
  finished-game trigger allows exactly that one change on a finished row: `rematch_of` going to
  null with every other column equal. Deleting a finished rematch frees its source for *Play
  again*. A rematch request locks its source (`for share`), so against a concurrent delete it
  either creates the rematch first, which then survives, or gets `404`.
- **Late creation retries.** Deleting a game records `(created_by, create_request_id)` in
  `deleted_game_requests`, with a timestamp and nothing else. A `POST /games` from that creator
  with that request ID gets `410 game_deleted` and creates nothing. This covers email
  invitations, direct starts and Yatzy tables. The client explains it and uses a new ID for the
  next start. `409 request_id_reused` is unchanged for existing games. The check runs
  before anything else, again before answering `opponent_not_found`, and again after the
  insert. So a retry racing the deletion either finds the game (`200`, duplicate) or gets
  `410`, also when the deleted game was the last one the players shared. It never makes the
  game again.
- Every game view carries `canDelete` (true for a finished game). The site shows *Delete game*
  only when it is true, so a site built before the backend is deployed shows no button.

Rollout and rollback:

- `make deploy-backend` takes the backup, applies `20261115120000_delete_finished_games.sql`,
  then deploys the function. The new function needs the migration: it reads
  `deleted_game_requests`. Never deploy the function alone.
- The migration is forward-only and changes no row.
  `tests/backend/migrations/delete-finished-games.test.ts` shows existing games, seats,
  invitations and actions unchanged by it.
- The previous function works on the migrated schema, so the function can be rolled back to
  `31faa88` (v0.4.0). Deletion is then unavailable and the site hides the button. Tombstones
  are ignored by that function, so a late retry for a deleted game could create it again.
- **A rollback does not restore deleted games.** Only the backup taken before a deletion holds
  them.

## Deleting a profile (#137)

A player can delete their own profile. Everything that identifies them or lets them in is
removed. The games other players keep are not: the player row stays as an **anonymous record**
under the same ID, shown as `{ id, displayName: "Deleted player", deleted: true }` (at a Yatzy
table "Deleted player (seat N)", so that two of them can be told apart). The contract, with its
review history, is in [#137](https://github.com/Aha43/FriendlyGames/issues/137) (version 3).
The site offers it from the player's own details (#138, below).

**Preview and confirmation**

- `GET /profile/deletion` changes nothing and returns
  `{ deletion: { impact, impactToken, irreversible: true } }`. `impact` lists, by kind:
  `resigns` (active chess and Fischer Random games; the opponent wins by resignation),
  `leavesTables` (active Yatzy tables, each with the `effect` the resignation rules give:
  `"others_play_on"`, `"last_player_wins"` with that `winner`, or `"ends_by_scorecards"` when
  every remaining card is already full; `winners` names everyone who wins when the table ends), `cancelsWaitingGames` (own games from before challenges that
  nobody joined: removed, no result), `cancelsChallenges` (pending challenges: cancelled as
  host, declined as guest, with who is `told`), `keeps.finishedGames` and
  `removes: { connections, friendInvitations, devices }`. A table the player has already
  resigned from is not listed and not touched.
- `POST /profile/deletion { requestId, email, impactToken }` deletes. Checks, in order: a
  repeat of a completed request (below); `401`; `422 email_required` or `email_mismatch` (the
  player's own address, typed; compared trimmed and case-insensitively; a profile with no
  address cannot be confirmed); then, under the locks, what would happen now is worked out
  again, and if it is not what `impactToken` stands for nothing is written:
  `409 impact_changed` carries the current `deletion` to show before asking again.
  The token stands for which games, tables and challenges are affected, how each table ends
  and for whom, and, by player ID, who the opponents, remaining players, winners and notice
  recipients are. A move that changes none of that does not invalidate it.
  Success is `200 { deleted: true }`.
- The typed email is compared and dropped. It is not logged, never part of a request address
  and never stored.

**What one transaction does**

- Active chess and Fischer Random games are resigned (an ordinary resignation action in the
  log); Yatzy tables are left by the resignation rule of #135.
- The player's own waiting games are removed with their links. Pending challenges are closed
  the usual way, with the usual notices, under no name.
- In **other players' invitations to this address**, in every state, the address is removed
  and the row is flagged (`recipient_removed_at`); nothing else changes and their links keep
  working. The host's view of such a challenge has `recipientRemoved: true`. Addresses the
  deleted player typed into their own retained invitation rows are blanked too.
- Email, every device credential, friend connections, friend links made or accepted, notices,
  request aliases and deleted-game tombstones are deleted. The row gets `deleted_at`, the
  stored name `Deleted player <12 hex>` (never shown) and a random credential hash.
- Afterwards the email and the name are free: entering that email is an unknown address
  (`404 player_not_found`, nobody is signed up automatically), and a new profile made with it
  is a new player with no tie to the old record. No live player may take a name beginning
  "Deleted player" (`409 name_taken`).
- A deleted player is offered nowhere (*Play with*, rematch, challenge, friend) and their old
  ID authorizes nothing: a surviving seat lets nobody in.

**Invitations whose address was removed**

- A creation retry (`POST /games` or `POST /challenges` with the same `requestId`) that meets
  such a row answers `409 invitation_recipient_removed` with the creator's existing `game` or
  `challenge`. It creates nothing, makes no new link and compares no address, whatever address
  the retry carries; it also answers so once someone else has joined through the link. A retry
  of a different type or kind is still `request_id_reused`, and one for a closed challenge or
  deleted game still answers `410` as before.
- `GET /games/:id/invitation` for such a waiting game answers the same code, with `gameId`,
  instead of an address: the creator makes a new link with the existing
  `POST /games/:id/invitation`.
- **`POST /challenges/:id/link`** (new) makes a new link for a pending challenge sent by link:
  host only (`403 not_host`), `409 no_link` for a challenge by name, `challenge_started`,
  `challenge_closed`, and `409 invitation_used` once someone has taken the seat. It replaces
  the token only: it stores no address and keeps the flag. Renewal and acceptance are
  serialized on the link row; whichever waits rereads it, so an old token that lost the race
  is `404` and a renewal that lost is `invitation_used`.

**Recovery after a lost answer.** A completed deletion stores
`SHA-256(credential ‖ 0x00 ‖ requestId)` on the anonymous record for 24 hours. Only
`POST /profile/deletion` reads it, before authentication: the same credential and `requestId`
get `200 { deleted: true, duplicate: true }`. It lets nobody in anywhere else, and after 24
hours the answer is the ordinary `401`. Expired proofs are cleared at the start of every
`POST /profile/deletion`.

**Order and concurrency**

- Locks are taken in one order everywhere: **email → player → games → challenges** (games and
  challenges in ID order). The email lock is an advisory lock on the normalized address
  (`email_lock_key`): the deletion takes it exclusively; email entry and every write of an
  invited address take it shared (invitation writes through a trigger, so any function version
  does). After waiting, the deletion rereads credential, player and address and starts over if
  the address changed.
- **Caller guard.** Every writing transaction of an authenticated request first reads the
  caller's row `FOR KEY SHARE` and answers `401` if the profile is deleted. A request queued
  behind a deletion is therefore refused when it wakes, and one that got in first is seen by
  the deletion (which then answers `impact_changed` if the preview no longer holds). It is
  `KEY SHARE`, not `SHARE`, because challenge and friend-link creation later take
  `FOR NO KEY UPDATE` on the same row for their caps: two requests holding `SHARE` would
  deadlock on that upgrade. The deletion's `FOR UPDATE` conflicts with both.
- Deleting a finished game and its preview recheck the caller after any wait: a seat that
  survives the deletion does not authorize the queued request.
- Triggers refuse any new tie to a deleted player (credential, seat, challenge seat,
  connection, friend link, game or challenge of their own), whatever function version asks.
  The current function answers these `404 opponent_not_found`.
- A deadlock is retried up to three times, then `503 try_again`. None is expected:
  `tests/backend/profile-deletion-races.test.ts` runs each pair of requests in both orders on
  two connections, and checks that concurrent creation at the caps deadlocks nowhere.

**The site (#138)**

- *Delete profile…* is in the player's own details only, and only while `GET /contract` says
  `profileDeletion: true`: against a backend from before #137 the site offers nothing.
- The page shows the preview in words, by name. The red button is off until the typed email
  equals the player's own (trimmed, case-insensitive); the server checks it again. Focus
  starts on the question, Enter in the field is not the button, and *Keep my profile*,
  Escape or a click outside leave with nothing sent.
- The typed email exists in the page's memory and in the request body only: never in an
  address, a log or the browser's storage.
- On `impact_changed` the page shows the new preview, empties the field and asks again; the
  next confirmation is a new `requestId`, unless an earlier request is still unanswered
  (below).
- **Lost answer.** Before sending, the browser stores `{ playerId, requestId, sentAt }` under
  `friendlygames.profileDeletion`, and nothing else. No answer (network failure or `5xx`):
  the page says the deletion could not be confirmed, and *Try again* repeats the same
  request. If the page was closed or reloaded, the site asks when it opens or returns to
  the foreground: `POST /profile/deletion { requestId }` with no email, which cannot delete.
  - `200`: it was done. Signed out and told so.
  - `422` (or any other refusal below `500`): the profile is there *so far*. This does not
    prove that the request never will arrive; it may only be late. The marker stays, the
    site says it could not confirm and that the profile has not been deleted so far, and it
    keeps asking. While the marker is there, every confirmation in the dialog uses the
    marker's `requestId`, also after a refusal such as `impact_changed`: whichever copy
    arrives, it is the one request the browser can ask about. While it is there the dialog
    says that an earlier request was never answered and may still go through, its safe
    button is *Close* and not *Keep my profile*, and a refused try reads "This try was
    refused … Your earlier request is still unconfirmed" instead of "Nothing was deleted":
    a refusal answers that try only. The marker is dropped only
    after 24 hours with the profile still there, which is as long as the server itself
    remembers a request.
  - `401`, from this question or from any other request while the marker is there: the
    browser forgets the credential, its invitation links and the marker at once, without
    waiting for the player, returns to the start page and says "We couldn't confirm that
    your profile was deleted": signed out is what a completed deletion looks like, and
    proves nothing. Only that fact is kept (`friendlygames.profileDeletionUnconfirmed`,
    naming nobody), so the message survives a reload until the player enters an email or
    dismisses it. When the `401` came from another request, the server is asked once more
    about the request by its ID, with the credential the browser has just forgotten; a
    `200` turns the message into the confirmed one.
  The site never enters the email for the player and never signs anyone up: a new player is
  made only by the ordinary start page, where a new email asks for a name.
- After a confirmed deletion the browser forgets the credential, its remembered invitation
  links and the marker. Games saved under *Play on one device* are the browser's, not the
  account's, and stay.
- Another signed-in device gets `401` on its next request and shows the usual "We don't
  recognise this browser any more".

**Deployment and rollback.** Order and limits are in
[docs/deployment.md](deployment.md#profile-deletion-137-order-and-rollback). `GET /contract`
adds `profileDeletion: true`; the level stays 3.

## Actions, revisions and retries

Each game has a `revision` that increases by one with every change (join, move,
resignation). An action names the revision it was based on and a client-generated
`requestId`. In one transaction the server:

1. locks the game row (actions on a game are serialised), then reads the game and its seats in
   a new statement, so it sees what the lock's last holder committed (#100),
2. if this player already used `requestId` on this game: returns the current game with
   `duplicate: true` when it was the same action, or `409 request_id_reused` otherwise,
3. rejects a stale `expectedRevision` with `409 stale_revision` and the current game,
4. rejects games that are over (`game_finished`); while waiting, rejects anything but a move by
   the creator (`not_started`; see "Opening while waiting"),
5. for anything but a resignation: checks the action has the game type's shape, that it
   is the player's turn and that the type's adapter accepts it (for standard chess,
   by replaying the stored moves with chess.js; a promotion must name its piece, and only a
   promotion may),
6. stores the new move list, revision and any outcome, and records the action.

So two actions at the same revision yield exactly one accepted update, and a retried
request after a timeout never plays a move twice.

A join that overlaps White's opening (#100) is settled by the same lock. If the join commits
first, the opening gets `stale_revision` with the active game and both seats, and can be made
again at that revision. If the opening commits first, the guest joins a game that holds it.

Outcomes are derived from the moves: checkmate, stalemate, insufficient material,
threefold repetition and the fifty-move rule end the game automatically. Resignation
ends it as a win for the other player. Draw offers, undo and clocks are deferred.

A Word duel is the exception to steps 3 and 5: its two players act independently, so an
action there names the caller's own progress instead of the game's revision. See
[Word duel](#word-duel-176).

## Game types (#53)

The common service (`game-api/api.ts`) owns players, credentials, membership, invitations,
transactions and row locks, revisions, request IDs, results, archives, rematches and
history. A small adapter per stored `(game_type, schema_version)` owns that type's start,
saved payload, actions, turn, move count, view and outcome (`game-api/gameTypes.ts`). A
static registry picks the adapter from the stored row; nothing falls back to chess.

- **Types**: `chess` (schema 1, chess.js, unchanged), `chess960`, Fischer Random
  (schema 1, chessops; #54, see below) and `yatzy` (schema 1; #85, see below). The web client
  offers the two chess types since #55.
- **Which types a client reads**: every game request may carry `?types=chess,chess960`.
  Omitted means `chess` only, which is what every client before #53 expects (it reads
  `.chess.moves`). Unknown names are ignored. This is compatibility metadata, never
  authorization: membership rules are unchanged.
- **Lists and history** leave out games the client does not read, and games no adapter
  on this server reads (an unknown type or schema version). A mixed lobby still loads.
- **Direct requests** (`GET /games/:id`, actions, rematch, invitation renewal and redeem,
  and a creation retry whose request ID finds such a game) get `422 unsupported_game` before anything is written or returned; the
  record is kept as it is. For a non-participant it stays `404 game_not_found`.
- **Creation** takes an optional `type` (omitted means `chess`); a type that is not
  enabled, or that the client does not read, gets `400 unsupported_game_type`.
- **A request ID** found again is compared with what the request asks for, before the turn,
  revision or rules are looked at (see Actions): a retry may arrive after the game moved on.
- Each adapter belongs to a **family**. `chess`: White/Black seats, white/black/draw results,
  email or single-opponent creation, resignation, rematch and per-opponent history. `table`
  (Yatzy): ordered seats `p1`–`p4`, a roster of previous opponents, one ranking per table and
  none of those chess flows. `duel` (Word duel, #176): two seats `p1`/`p2`, started only by an
  accepted challenge, no turns, and a view made for each player's own seat. See
  [game-types.md](game-types.md).

## Yatzy tables (#85)

Yatzy is the first game that is not chess-family: a **table** of two to four players in turn
order, with one ranking for everyone at it. Rules, record and the reasons are in
[decision 0002](decisions/0002-yatzy-format.md); the rules module is
`supabase/functions/_shared/yatzy/rules.ts`. Only clients that ask for `types=…,yatzy` see or
create tables. The web client does since #86.

- **Creating** (`POST /games` with `type: "yatzy"`, `mode`, `friendPlayerIds`): the host and one
  to three **previous opponents**, each checked on the server exactly as for a direct chess
  start. All are seated at once as `p1` (the host), `p2`… in the order given, the table is
  `active` immediately and there is no invitation. Names, emails and repeated or unknown IDs are
  refused; yourself, an unknown ID and a stranger all get the same `404 opponent_not_found`.
  A `requestId` stands for the type, mode and ordered roster; anything else under the same ID is
  `409 request_id_reused`.
- **Throwing** (`{ type: "throw", keep: [positions] }`): the server rolls. The first throw of a
  turn rolls five dice; a later one keeps the named positions (0–4, at most four) and rolls the
  rest. The fourth and later throws of a turn each spend one banked token, and are refused
  without one. The dice, kept positions and throw number are saved with the action. A request
  that carries dice, points or tokens is refused (`400`), never trusted or ignored.
- **Scoring** (`{ type: "score", row }`): needs at least one throw. The server calculates the
  points from the saved dice, banks 2, 1 or 0 tokens for scoring on the first, second or third
  throw (nothing after a paid throw), and passes the turn or finishes the table, all in one
  commit. Forced mode takes only the next row on the card; Free any empty row.
- **Retries**: as for every action, a request ID seen before is compared with what the request
  asks for (the kept positions, or the row) before the revision, turn or rules. The same
  intent gets the current table with `duplicate: true`: the committed dice, no new roll, no
  second token or score. A different intent under that ID is `409 request_id_reused`.
- **Turns and membership**: only the seated player whose turn it is may act (`409
  not_your_turn`); a stale `expectedRevision` gets `409 stale_revision` with the current table;
  anyone not seated gets `404 game_not_found`.
- **What everyone seated sees** on their usual refresh (`GET /games`, `GET /games/:id`): the
  mode, the seats with names, whose turn it is, the latest committed throw (dice, kept
  positions, throw number), every player's scores, bonus, total and tokens, and, once finished,
  the standings (by total, then unused tokens; equal on both share a place) and the winners.
- **Finished**: `result: "scored"`, `termination: "scorecards-complete"`, frozen like every
  finished game. `GET /history` lists finished tables under `tables`, each with its own
  ranking. They never enter the per-opponent chess tallies under `history`, which stay pairwise
  and chess-family only.
- **Not for tables**: resigning, "Play again", and renewing or redeeming an invitation get
  `422 unsupported_action`, before anything is written. A table someone stops playing stays in progress (accepted for v0.4.0).
- **Previous opponents**: everyone seated at a table becomes a previous opponent of everyone
  else there (owner's decision), so two guests may afterwards start chess, Fischer Random or a
  table with each other.
- **Seats are validated** wherever a game is read, played, counted or continued: lists, single
  reads, actions, history tallies, finished tables, rematches and invitation renewal and
  redeem. A chess-family game holds only White while its invitation is open (`waiting`) and
  exactly White and Black once active or finished. A table needs a record the rules can
  replay, exactly `p1`…`pN` for its `N` players, and its creator (the host) in `p1`. A game that
  does not fit (only possible by writing rows outside this API) is left out of lists and
  tallies and gets `409 invalid_seats` on direct requests, untouched. One such row never breaks
  a player's list.
- **Finished tables** in `GET /history` are selected as finished by the query (newest 200), so
  unfinished tables never crowd a result out.
- **Deployment**: migration `20261111120000_yatzy_games.sql` (widens checks only; no existing
  row changes) and the function, by the owner with `make deploy-backend`, before the UI that
  offers Yatzy (#86) merges. Until then no client asks for Yatzy and nothing changes for
  players. **Rollback** of the function is supported to `1c0850a` (#72), where chess keeps
  working and tables are simply unavailable (rehearsed in #84); never before the #53
  dispatcher. Keep the migration: it is forward-only and harmless to `1c0850a`.

### Resigning from a table (#135)

Rules, record, client boundary and rollback are in
[decision 0003](decisions/0003-yatzy-resignation.md). In short:

- `POST /games/:id/actions { …, action: { type: "resign" } }` by any seated player, on or off
  their turn. The others play on; with one player left the table is finished with
  `result: "scored"`, `termination: "resignation"` and that player as the winner.
- The first resignation saves the table as **schema version 2** of `yatzy`; nothing already in
  its log changes. No migration.
- Only a client at **contract level 3** reads a schema-2 table or may resign. For any other
  client it is left out of lists and results and answered `422 unsupported_game` (reload), like
  a game type the client never asked for. Tables nobody resigned from are unchanged for all.
- Schema-2 views add `yatzy.players[].resigned`, `yatzy.resigned` and `yatzy.endedBy`;
  `standings` and `winners` cover the remaining players only.
- Retries return the saved table; races save one action and answer the other
  `409 stale_revision` with the current table; a resigned player gets `409 not_your_turn` or
  `409 already_resigned`.
- **Deployment**: function only, before #136. **Rollback** to any function since #85 is safe:
  it has no adapter for schema 2, so those tables are unavailable and untouched until rolled
  forward again.

## Fischer Random (Chess960, #54)

Rules and format: [decision 0001](decisions/0001-chess960-engine.md) and
[game-types.md](game-types.md).

- **Start**: drawn by the server once per new game, uniformly from the 960 starts, and saved
  with the game before the reply. Retried creations, joins, refreshes and concurrent rematches
  read the saved start; nothing rerolls it. "Play again" is Chess960 again, with a new start
  (which may by chance be the same one), colours swapped.
- **Saved** like chess: `payload = { initialFen, moves }`, the version in `schema_version`.
  `initialFen` is Shredder-FEN (castling rights name the rooks' files, e.g. `HAha`); moves are
  UCI, a castle as the king onto its own rook (`b1h1`).
- **Actions**: `move` as for chess, plus `{ "type": "castle", "side": "kingside" | "queenside" }`.
  Kingside is the rook to the king's right (higher file), wherever it started. A `move` that
  would castle (two squares, or onto its own rook) is refused with `use_castle_action`, so a
  king step is never a castle by accident; Kb1→c1 is a step even though O-O-O also ends there.
- **Stored actions**: a castle is `kind = 'castle'`, `move` = its king-onto-rook UCI. A retried
  castle is recognised by its side, read from that saved move (the rook to the right of the
  king's start means kingside), not by resolving the castle again on the current board.
- **Outcomes** as for chess: checkmate, stalemate, insufficient material, threefold
  repetition (castling rights count) and the fifty-move rule end the game; resignation too.
- A view carries `chess960: { initialFen, moves, turn }` instead of `chess`.

## Word duel (#176)

A fourth game type, `wordduel`, for two players. The contract, with every decision and its
reason, is [decision 0004](decisions/0004-word-duel.md); the rules are
`supabase/functions/_shared/wordduel/rules.ts`. The site offers it from #177 on, and only
while `GET /contract` says `wordDuel: true`; a client gets a duel only by naming `wordduel`
in `types`.

**Starting.** Only by a challenge: `POST /challenges { requestId, type: "wordduel",
language: "en" | "no", friendPlayerId | friendEmail }`. The language is fixed then, is part of
what a repeated request is compared by, and is named in the challenge, its link preview and
its notices (`language`, present for this type only). When the guest accepts, the game is
made active with the challenger in `p1`, the guest in `p2`, and an empty record: no word
exists before a player locks one. There is no other way in: `POST /games` and
`POST /games/:id/rematch` answer `422 unsupported_action` for this type, before and after the
cutover, and it has no invitation, waiting game or cancel. Playing again is
`POST /challenges { requestId, rematchOf }` from a finished duel (a no-result one included):
a new challenge in the same language with the asker in `p1`, which the other player answers.
Nothing but the language is taken from the finished game.

A rematch challenge (of any type) is made from, or joined to, a finished game only if this
API would show that game: its stored type and schema version are known and read by the
client, and its saved record and whole roster are valid, exactly as for a direct read
(`unsupported_game`, `invalid_seats`). Before the review of #183 the game's type name and a
count of two players were enough. A request ID that was already recorded is still answered
with the challenge it made.

**Actions**: `POST /games/:id/actions { requestId, action }`.

| Action | When | Otherwise |
| --- | --- | --- |
| `{ type: "word", word }` | setup, caller has not locked | `409 word_locked`, `409 game_finished`; `422 word_length`, `422 word_letters` |
| `{ type: "guess", word, attempt }` | both words locked, caller not finished, `attempt` (1–6) is the caller's next | `409 stale_progress` with `game` if it is not; `409 not_started`, `no_guesses_left`, `game_finished`; the word errors |
| `{ type: "leave" }` | setup: ends with **no result** | `409 phase_changed` with `game`; `409 game_finished` |
| `{ type: "resign" }` | both words locked: the other player wins | `409 phase_changed` with `game`; `409 game_finished` |

- **No shared revision.** `expectedRevision` is not read for this type and may be left out
  (present, it must still be a number). What must hold is the caller's own progress and the
  phase. The other player's guess never refuses the caller's: both take the row lock in turn
  and the second is applied to what the first saved. A guess sent again under a new request
  ID names an attempt already made and is refused (`stale_progress`); the server never
  resends a guess for the player. The attempt number is checked before the word.
- **Shapes are strict** (`400 bad_request`): the action's own fields and nothing else. A
  word that is not five letters of the language is `422`, writes nothing and uses no attempt;
  its message never repeats what was typed.
- **A repeat** (same request ID, same action) is answered `200` with `duplicate: true` and
  the game as the caller may see it now. No answer is stored. Another action under the same
  ID is `409 request_id_reused`. After a no-result ending the locked word is gone and a late
  repeat of that lock cannot be compared: it is answered as a repeat, whatever it carries,
  and writes nothing.
- **Leaving and resigning are two actions** and neither is turned into the other. `leave`
  that meets the second word gets `phase_changed` and the game as it now is; the player
  decides again.

**What a player is sent.** The saved record holds both secret words and every guess, and is
never sent. Every answer that carries a duel (a read, the list, an action's success, a repeat,
`stale_progress`, `phase_changed`, a challenge that started, a rematch that exists) carries
the caller's view of it, made at that moment:

- `game.wordduel`: `{ language, phase, seat, you: { status, word, guesses, guessesLeft },
  opponent: { status }, moves, nextGuess, outcome, version }`. `opponent` gains `word` and
  `guesses` only once the game has ended with a result. Until then the other player is one
  of `choosing`, `playing`, `finished`, and a seat that solved looks like one that ran out.
- `revision` is the caller's own version of the game (it changes exactly when their view
  does); `moveCount` their own guesses; `turn` is `null`; **`canAct`** says whether the game
  waits for something only they can do. The row's revision, which counts both players'
  steps, is never sent.
- `updatedAt` moves only when something both players are told happens: a word locked, a
  player finishing their guesses, the end. An ordinary guess moves neither it nor the order
  of anyone's list.
- `result` is `p1`, `p2`, `draw` or `none`; `termination` `duel-complete`, `resignation` or
  `left-setup`. A game with no result holds no word afterwards: the words are removed from
  the record in the write that ends it, and the view says who left.

**History.** `GET /history` adds `duels` for a client that asks for the type, beside
`history` and `tables` and never part of either: per opponent `{ gameType, opponent, wins,
draws, losses, noResult, games: [{ id, finishedAt, outcome, termination, yourSeat,
moveCount }] }`, where `outcome` may be `none` and `moveCount` is the caller's own guesses.
No word is read for it.

**Order of lists (every type).** `GET /games` orders by the time of last change and then by
ID, newest first, so games that share a time come in the same order on every read and the
cap of 200 falls in the same place. Before #176 the order among such games was undefined.

**Deleting a profile.** For a client that asks for the type, the impact has `endsDuels: [{
gameId, type, language, opponent, effect }]`: `no_result` while a word is still to be
locked, `forfeit` once both are. The effect is part of what is confirmed, so a word locked in
between is `409 impact_changed`. Execution applies whichever holds with the row locked, as
action `leave` or `resign`; the seat becomes anonymous as in every game. Finished duels are
kept, and either player may delete one, as for any finished game.

**Where a word is.** In the saved game's record and nowhere else: not in the action log (a
guess is stored as `attempt:1`…`attempt:6`, a lock with no notation; the database refuses
anything else), not in a challenge, link, notice, URL or log line. Backups the owner makes
hold the records as they were then.

**A client that does not ask for the type** (v0.6.0, v0.8.0, and the site until #177):

- gets no duel in lists, history or challenges, and `422 unsupported_game` for one named by
  ID, with nothing written. People met in a duel are still in `GET /opponents`.
- **Notices are filtered by the types the client declared.** A notice about a duel challenge
  is not sent to it. It is not deleted or marked read: a client that knows the type gets it.
- **Deleting the profile is refused while the player is in an unfinished duel, or has a
  pending challenge to one**: `422 unsupported_game` at the preview and again at execution,
  before anything changes. Such a client could not word the effect, and an effect is never
  hidden and then carried out. (The pending challenge is an addition to the reviewed
  contract: the v0.8.0 page would otherwise name the type by its ID.) The v0.8.0 page shows
  "Couldn’t check what this would do, so nothing can be deleted yet." With no unfinished duel
  and no such challenge, it deletes as before and is sent exactly the impact it knows.

Tested on the real stack in `tests/backend/wordduel*.test.ts` (both orders of every pair of
requests that can meet, with the first held open until the second is waiting), in the
migration rehearsal, and with the released v0.6.0 and v0.8.0 sites in `make e2e-legacy`.

## Statements at a game (#188)

One current written statement per seated player, beside the game and never in it. The contract,
with the write decision table, the lock order, the text rules and their examples, is
[decision 0005](decisions/0005-game-statements.md). In short:

- `game_statements` holds the current text (null once cleared), a version and the ID of the
  last accepted write for each seat that has written. No replaced text, no time.
- `GET /games/:id?statements=1` adds `statements` beside `game`; without the parameter every
  answer is unchanged. `POST /games/:id/statement` publishes or clears, always against the
  version the author was editing. `GET /contract` says `statements: true`.
- The database removes statements with their game (cascade through the seat) and with their
  author's profile (a trigger on `players.deleted_at`), for any function version: statements add
  no rollback floor.
- A statement's text is never logged, echoed in an error, or stored anywhere but its row.

The site shows them as "Voice at the table" from #189 on, only while the contract says so.

## Chess grace setting (#190)

Whether a shared Chess or Fischer Random game offers five seconds of Undo before a move is
sent. Chosen with the challenge (default on), shown before it is accepted, fixed from then on,
inherited by a rematch. The contract, with what an earlier function and an earlier site do, is
[decision 0006](decisions/0006-chess-grace-setting.md). In short:

- `POST /challenges` for a chess type takes an optional boolean `moveGrace`. A supporting
  backend answers an explicit `moveGrace` with every chess-family challenge, link preview,
  notice and `game`; other types never carry it. `GET /contract` says `moveGrace: true`.
- The challenge keeps it as `options.grace = false` (no key for on), the game as
  `games.move_grace`, settled for good once `games.move_grace_fixed` is true. The database
  carries it from the challenge to its game, once, and from a finished game to its rematch,
  and refuses every later change, also when the challenge is later taken away or replaced: for any function version, so
  the setting adds no rollback floor.
- A rematch request that names the other setting is `409 rematch_setting_fixed`; a reused
  request ID with another setting is `409 request_id_reused`.
- **The server never waits.** A move sent is a move made. The hold is the site's (#191), and
  only where the game read says `moveGrace: true`; a missing field means unconfirmed.

## API

Base URL: `<project>/functions/v1/game-api`. Requests and responses are JSON. All
endpoints except `GET /health` and `POST /players` need `X-Device-Credential`. All game
endpoints accept the `types` query parameter described under Game types.

| Method and path | Body | Success |
|---|---|---|
| `GET /health` | | `200 { ok: true, commit, pooled }` (no credential; checks the database; `pooled` says whether the connection pooler is used) |
| `POST /players` | `{ email, displayName? }` | `200 { player: { id, displayName, email }, deviceCredential, created: false }` for an existing player; `201 { …, created: true }` for a new email with `displayName`; `404 player_not_found` for a new email without it; `409 name_taken` when another player has that name (#76; nothing is created) |
| `GET /me` | | `200 { player: { id, displayName, email } }` |
| `POST /games` | `{ friendEmail, requestId?, type? }` | `201 { game, invitation: { token }, duplicate: false }`; a retry with the same `requestId` gets `200 { game, invitation, duplicate: true }` |
| `POST /games` (previous opponent, #72) | `{ friendPlayerId, requestId?, type? }` | `201 { game, invitation: null, duplicate: false }`: an **active** game, creator White, opponent Black, White to move; a retry with the same `requestId` gets `200 { …, duplicate: true }`; `404 opponent_not_found` for yourself, an unknown ID or anyone you have no seated game with (one answer for all); `400` if both or neither target is given |
| `GET /opponents` (#72) | | `200 { opponents: [{ id, displayName, sharedGames, lastSharedGameUpdatedAt }] }`, newest shared activity first |
| `GET /opponents?friends=1` (#110) | | as above, plus `connectedAt` on each entry and friends connected by invitation who share no game (`sharedGames: 0`, `lastSharedGameUpdatedAt: null`) |
| `POST /friend-invitations` (#110) | `{ requestId }` | `201 { invitation: { id, createdAt, expiresAt, token }, duplicate: false }`; a retry `200` with a new `token`, `duplicate: true`; `409 friend_invitation_limit` |
| `GET /friend-invitations` (#110) | | `200 { invitations: [{ id, createdAt, expiresAt }], limit, validDays }`, the caller's pending ones, oldest first |
| `POST /friend-invitations/:id/replacement` (#110) | | `200 { invitation: { id, createdAt, expiresAt, token } }`; `404 friend_invitation_not_found`; `409 friend_invitation_accepted` |
| `POST /friend-invitations/preview` (#110, no credential needed) | `{ token }` | `200 { invitation: { inviter: { displayName }, state } }`; `404 friend_invitation_unavailable` |
| `POST /friend-invitations/accept` (#110) | `{ token }` | `200 { friend: { id, displayName }, duplicate }`; `404 friend_invitation_unavailable`; `409 own_friend_invitation` |
| `GET /games/:id/invitation` (#110) | | `200 { invitation: { gameId, invitedEmail, createdAt } }` for the creator of a waiting game; `403 not_creator`; `409 invitation_used` |
| `POST /games/:id/invitation` | | `200 { game, invitation: { token } }` (creator only, game still waiting) |
| `POST /invitations/redeem` | `{ token }` | `200 { game }` |
| `GET /games` | | `200 { games: [game…] }` (newest activity first, at most 200) |
| `GET /games/:id` | | `200 { game }` |
| `GET /history` | | `200 { history: [{ gameType, opponent, wins, draws, losses, games: [{ id, finishedAt, outcome, termination, yourSeat, moveCount }] }] }` (chess family only); with `yatzy` in `types` also `tables: [{ id, gameType, finishedAt, yourSeat, players, result: { yatzy } }]`; with `wordduel` in `types` also `duels` (#176) |
| `POST /games` (Yatzy table, #85) | `{ type: "yatzy", mode: "forced"\|"free", friendPlayerIds: [1–3 IDs], requestId? }` | `201 { game, invitation: null, duplicate: false }`: an **active** table, host `p1`, guests `p2`… in the order given; retry `200 { …, duplicate: true }`; `404 opponent_not_found`; `400` for a malformed roster or mode |
| `POST /games/:id/rematch` | | `201 { game, duplicate: false }`, or `200 { game, duplicate: true }` if it already exists |
| `POST /games/:id/actions` | `{ requestId, expectedRevision, action }` | `200 { game, duplicate }` |
| `POST /games/:id/actions` (Word duel, #176) | `{ requestId, action }` with `word`, `guess` + `attempt`, `leave` or `resign` | `200 { game, duplicate }`, `game` being the caller's view; see [Word duel](#word-duel-176) |
| `GET /games/:id/deletion` (#93) | | `200 { deletion: { gameId, removesFromPlayWith: [{ id, displayName }] } }` (participant, finished game) |
| `DELETE /games/:id?warned=…` (#93) | | `200 { deleted: true, gameId, removesFromPlayWith }` (participant, finished game, `warned` matching who is affected); `409 deletion_changed` with `deletion` otherwise; `409 not_finished`; `404 game_not_found` once deleted |

`action` is `{ "type": "move", "from": "e2", "to": "e4", "promotion"?: "q"|"r"|"b"|"n" }`,
`{ "type": "castle", "side": "kingside"|"queenside" }` (Chess960 only) or `{ "type": "resign" }`
(chess family). For a Yatzy table it is `{ "type": "throw", "keep": [0–4…] }` or
`{ "type": "score", "row": "ones"|…|"yatzy" }`, with no other fields.
`requestId` is a UUID.

A **game** looks like:

```json
{
  "id": "…uuid…",
  "type": "chess",
  "schemaVersion": 1,
  "status": "waiting | active | finished",
  "result": "white | black | draw | null",
  "termination": "checkmate | resignation | stalemate | insufficient-material | threefold-repetition | fifty-move-rule | null",
  "revision": 3,
  "createdAt": "…", "updatedAt": "…",
  "players": { "white": { "id": "…", "displayName": "Arne" }, "black": null },
  "yourSeat": "white",
  "turn": "white",
  "moveCount": 2,
  "chess": { "initialFen": "…", "moves": ["e2e4", "c7c5"], "turn": "white" },
  "rematchGameId": null,
  "canDelete": false
}
```

`turn` and `moveCount` are present for every type. `chess` is present for standard
chess only; another type will carry its own field.

Challenge routes (#133; all need `contract=2`, see "Challenges"):

| Method and path | Body | Success |
|---|---|---|
| `GET /contract` | | `200 { contract: { level, challenges, yatzyResignation, profileDeletion, logout, wordDuel, statements, moveGrace, legacyStarts } }` (no credential) |
| `POST /logout` | | `200 { loggedOut: true }`: ends the credential the request was sent with (#174); a repeat is `401` |
| `POST /challenges` | `{ requestId, type?, friendPlayerId \| friendEmail \| friendPlayerIds + mode \| rematchOf }`; with `type: "wordduel"` also `language`; for a chess type optionally `moveGrace` (#190; with `rematchOf` only the inherited value, else `409 rematch_setting_fixed`) | `201 { challenge, link: { token } \| null, duplicate: false }`; a retry `200 { …, duplicate: true }` |
| `GET /challenges` | | `200 { incoming, outgoing, limit }`: pending challenges awaiting the caller, and ones they host or have accepted |
| `GET /challenges/:id` | | `200 { challenge }` (participants only) |
| `POST /challenges/:id/accept` | | `200 { challenge, game \| null }` |
| `POST /challenges/:id/decline` | `{ preset? \| text? }` | `200 { challenge }` |
| `POST /challenges/:id/cancel` | | `200 { challenge }` (host) |
| `POST /challenges/link/preview` | `{ token }` | `200 { challenge: { host: { displayName }, type, state } }` (credential optional); `moveGrace` for a chess type (#190) |
| `POST /challenges/link/accept`, `.../decline` | `{ token, preset? \| text? }` | as accept and decline |
| `GET /notices` | | `200 { notices: [{ id, kind, createdAt, challengeId, type, mode, actor, reason }] }`, for the game types the client declared (#176); `language` on a notice about a Word duel; `moveGrace` on one about a chess type (#190) |
| `POST /notices/:id/acknowledge` | | `200 { acknowledged: true }` |
| `POST /games/:id/cancel` | | `200 { cancelled: true, gameId }` (creator of a waiting chess-family game) |
| `POST /challenges/:id/link` (#137) | | `200 { challenge, link: { token } }` (host of a pending challenge by link that nobody has taken) |
| `GET /profile/deletion` (#137) | | `200 { deletion: { impact, impactToken, irreversible: true } }` |
| `POST /profile/deletion` (#137) | `{ requestId, email, impactToken }` | `200 { deleted: true }`; a repeat within 24 hours `200 { deleted: true, duplicate: true }` |


Errors are `{ "error": { "code", "message", … } }`:

| Status | Codes |
|---|---|
| 400 | `bad_request` (invalid body or fields, or an action of another game type), `unsupported_game_type` |
| 401 | `unauthenticated` (missing or unknown credential) |
| 403 | `not_creator`, `not_host` |
| 404 | `not_found`, `player_not_found`, `game_not_found`, `invitation_not_found`, `friend_invitation_unavailable`, `friend_invitation_not_found`, `challenge_not_found`, `notice_not_found` |
| 409 | `stale_revision` (includes `game`), `not_your_turn`, `not_started`, `not_finished`, `deletion_changed` (includes `deletion`), `game_finished`, `invitation_used`, `already_participant`, `request_id_reused`, `friend_invitation_limit` (includes `limit`), `friend_invitation_accepted`, `own_friend_invitation`, `challenge_closed`, `challenge_started`, `challenge_limit`, `host_cancels`, `own_challenge`, `rematch_exists`, `already_joined` (all #133), `rematch_setting_fixed` (includes `moveGrace`, #190), `impact_changed` (includes `deletion`), `invitation_recipient_removed` (includes the creator's `game` or `challenge`, or `gameId`), `no_link` (all #137) |
| 410 | `game_deleted` (a creation retry for a game that has been deleted, #93), `friend_invitation_expired` (a creation retry for a friend link that has expired, #110), `challenge_closed` (a creation retry for a challenge that was declined or cancelled, #133) |
| 413 | `too_large` |
| 500 | `internal` (a failure the API did not expect; includes `errorId`, eight hex digits that match the function's log line for it, #120; nothing else about the error) |
| 503 | `try_again` (a deadlock that three retries did not clear, #137) |
| 422 | `email_required`, `email_mismatch` (confirming a profile deletion, #137), `illegal_move`, `illegal_castle`, `use_castle_action` (Chess960), `unsupported_game` (a game this server or client cannot read; also what a client that must be reloaded is told: a level-1 client on a challenge route, or a legacy start after the cutover, #133) |

## Web client

- Routes are hash-based (`#/`, `#/game/<id>`, `#/join/<token>`, `#/friend/<token>`, `#/challenge/<token>`, `#/local`). The part
  after `#` is never sent to a server, so invitation tokens stay out of hosting and
  server logs; after joining, the join URL is replaced in browser history.
- The device credential and the creator's unredeemed invitation tokens live in
  `localStorage`; the app never logs them, and Playwright runs without traces,
  screenshots or HTML reports so they do not end up in test artifacts.
- The app keeps no "last page": the address decides what opens, and the root opens *Your
  games*. The one launch it redirects is an iPhone Home Screen icon cold-starting at a game
  or invitation address ([launch-paths.md](launch-paths.md), #112).
- A friend link (`#/friend/<token>`, #111) has its own route, so it is never taken for a game
  invitation; a site from before #111 opens the lobby for it. The page shows who invites
  before anything else (the preview needs no player), then the usual email entry for a new
  visitor, then waits for an explicit *Accept*. The token is sent in request bodies only. A
  friend link is shown once, when made or replaced, and is not kept in `localStorage`:
  only its hash exists on the server, so a lost link is replaced, not shown again. Creation
  keeps its request ID until it is confirmed; replacement and acceptance are simply repeated.
  The picker asks for friends without a shared game (`friends=1`) and shows "No games
  together yet" for them.
- **Challenges (#134).** The site asks `GET /contract` when a page opens and when it returns
  to the foreground. `challenges: true` → every start is a challenge; `404` (a backend from
  before #133) → games start at once as before, and no challenge route is called; no answer →
  nothing is assumed and a start waits until the question is answered. The site never reads
  `legacyStarts`: it uses challenges whether or not the owner has cut over.
  - *Your games* shows, apart from each other: notices (a challenge was declined or cancelled,
    by whom and with what reason, until *Dismiss* acknowledges it), *Invitations for you*
    (Accept, Decline), *Waiting for others* (challenges sent, and those accepted that wait for
    other guests, which can still be declined) and the playable games. They refresh with the
    lobby's existing polling and on focus; no push, email or chat.
  - Sending a challenge keeps its request ID until answered, like game creation; a retry finds
    the same challenge. Accept, decline, cancel and dismiss are safe to repeat by design, so a
    lost answer says so and *Try again* sends the same request. `challenge_closed`,
    `challenge_started` and `rematch_exists` are shown as what happened, never as a game.
  - A request ID is given up only when the server has answered that request. A rematch request
    whose answer was lost keeps its ID through refreshes, also when the lists show nothing
    pending or the challenge it made has since been cancelled, so its retry is answered from
    that challenge and cannot make another.
  - An answer that arrives after the player has left the page (another route, or the page
    closed) neither navigates nor shows anything: a game that started is found in *Your games*.
  - `challenge_started` on a link page shows the started game with *Go to the table*.
  - A link challenge has its own route, `#/challenge/<token>`; `#/join/<token>` stays the old
    game link, which joins at once. The page previews who invites to what (no player needed),
    then email entry for a new visitor, then an explicit *Accept* or *Decline*. Opening,
    previewing or onboarding never accepts. The creator's link is kept in `localStorage` like
    an old game link's, so *Waiting for others* can show it again on that device.
  - A decline reason is one of two presets or up to 200 characters of text, sent as JSON and
    always rendered as text.
  - *Play again* asks for a rematch as a challenge; the other player's request is shown on the
    finished game with Accept and Decline, and both asking is one challenge.
  - A waiting chess-family game from before challenges carries `canCancel` for its creator:
    *Cancel invitation…* explains that the game and any saved opening go, the link stops
    working and nothing is recorded, then calls `POST /games/:id/cancel`. `already_joined`
    shows the joined game instead.
  - A site from before #134 has no challenge route: it opens *Your games* for a challenge link
    (checked with the v0.6.0 build in `make e2e-legacy`), where a signed-in guest finds nothing
    for a link challenge until they reload into the new site.
- **Resigning from a Yatzy table (#136).** The site declares contract level 3 and reads schema
  1 and 2 tables. *Resign from this table…* is offered to a player still playing, on or off
  their turn, once `GET /contract` has said `yatzyResignation: true` (or on a table someone
  already resigned from). It opens a confirmation that says what leaving means; only *Resign*
  there sends `{ type: "resign" }`.
  - A resigned player's table is read-only: no dice to keep, no throw, no score, no Resign.
    Resigned seats carry a mark in the scorecard header and are named under the card; the
    lobby says "You resigned. …’s turn".
  - A table that ended with one player left says "… wins by resignation" and that points and
    banked throws were not compared, with no standings list. Resigned players are listed
    apart with their recorded points and no place, also in *Yatzy results* ("Resigned").
  - An action whose answer was lost is kept with its request ID, as before. Because anyone may
    resign at any time, a newer table no longer shows whether that action was saved. So when
    the table has moved past it, the same request is sent once more by itself: the server
    answers from what it saved, or `stale_revision` with the current table.
  - *Delete game…* stays as it was: finished games only, any seated player, same warnings.
- Player details (#113) need no endpoint of their own. Another player's details are drawn
  from the caller's own `GET /opponents?friends=1` answer (name, `connectedAt`,
  `sharedGames`, `lastSharedGameUpdatedAt`), so a player outside that list cannot be looked
  up, and no response about another player carries an email. A player's own details read
  their email from `GET /me` when opened. For a waiting chess-family game the creator's
  client asks `GET /games/:id/invitation` and shows the invited email in the lobby list and
  on the game page; any refusal (joined meanwhile, not the creator) shows nothing. Neither
  email is kept in `localStorage`, put in an address or logged.
- A shared game polls every 4 seconds while visible and refreshes on return to the page.
  A move shows as "saving" until the server confirms it. On a network or server failure
  the outcome is unknown: the page says it couldn't confirm whether the move was saved,
  shows the last confirmed position and offers Retry, which resends the same request ID
  and revision, so a request that did arrive is not applied twice. Game creation works
  the same way.
- Momentary server failures are repeated automatically, at most twice (after 0.4 s and
  1.2 s), only for requests the server deduplicates or that change nothing: reads, actions
  (request ID), game creation (request ID), joining, rematch, invitation renewal, friend
  invitations (creation by request ID; replacement and acceptance by design) and email
  entry (a repeat reaches the same player), after network errors and 500/502/503/504.
  Timeouts are not repeated.
- When polling shows the server has moved past an unconfirmed action's revision, the page
  resolves it: cleared if the server's next move is that move (or the player's resignation),
  otherwise reported as the game changing first.
- A stale revision (another tab or device moved first) replaces the board with the
  server's game and says so. There is no offline move queue.
- Every game request names the types the client can show (`src/games/registry.ts`, sent as
  `types`). The lobby uses the common `turn` and `moveCount`; the game page is the
  chess-family presenter. A game it cannot show (`unsupported_game`, or a type it does not
  know) is explained with "needs a newer version… Reload the page", never drawn as chess.

## Data model

Migrations live in `supabase/migrations/`.

| Table | Holds |
|---|---|
| `players` | id, display name, `credential_hash` (the first browser's; kept for compatibility with the previous function version, not used for authentication); `deleted_at` and, for 24 hours, the deletion proof on the anonymous record of a deleted profile (#137) |
| `player_credentials` | one SHA-256 credential hash per browser that entered the player's email |
| `player_contacts` | private email per player |
| `games` | envelope: type, schema version, status, result, termination, revision, timestamps, `move_grace` and `move_grace_fixed` (chess types: whether moves wait with Undo before they are sent, #190, and that this is settled for good, which it is once the game has started), `payload` (chess family: `{ initialFen, moves }`; Yatzy: `{ mode, players, log }`; Word duel: `{ schemaVersion, language, log }`, the one place its words are kept), `create_request_id`, `rematch_of` |
| `game_participants` | game, player, seat (`white`/`black`, `p1`–`p4` at a table, `p1`/`p2` in a duel; unique per game and per player) |
| `game_invitations` | token hash, seat, invited email, redemption; `recipient_removed_at` when the invited address was removed because its player deleted their profile (#137) |
| `game_actions` | every accepted move, castle, resignation, throw and score with request ID and resulting revision; for a Word duel the kind (`word`, `guess`, `leave`, `resign`) and a guess's number, never a word |
| `deleted_game_requests` | creator and creation request ID of each deleted game, with the deletion time (#93); nothing else about the game |
| `friend_invitations` | a friend link: creator, creation request ID, token hash, created and expiry times, who accepted and when (#110); no recipient |
| `player_connections` | a lasting connection between two players, one row per pair (#110) |
| `challenges` | a challenge: creator and request ID, type, options (for a chess type also `grace: false` when Undo before sending is off, #190), the rematch source as asked, state, the game once started, or the record that its game was deleted (#133) |
| `challenge_request_aliases` | the request ID of a player whose rematch request joined the other player's challenge |
| `challenge_seats` | its seats in turn order: the seat in the game to be, the player (none for an open link seat), when they accepted |
| `challenge_links` | the link of a challenge by email: token hash, the invited email (host only), who took it; `recipient_removed_at` as above |
| `player_notices` | a decline or cancellation to tell a player about, with the optional reason; deleted when acknowledged |
| `api_settings` | one row: whether legacy immediate starts are `allowed` or `refused` (the owner's cutover) |

All tables have row level security enabled without policies, and privileges are
revoked from `anon` and `authenticated`. The Supabase REST and GraphQL APIs therefore
expose nothing; tests assert both roles are denied.

## Not covered yet

- Verified authentication: email entry trusts whoever types the email (see Identity).
- No rate limiting or abuse protection; acceptable for a friends-only prototype, to revisit
  before wider use.
- CORS: production allows only `ALLOWED_ORIGINS` (the site); locally any origin. The API
  uses a custom header, not cookies, so CORS is defence in depth, not authentication.
- Deployment: docs/deployment.md.
