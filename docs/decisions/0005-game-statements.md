# 0005 — One current statement per seated player

Decided for [#188](https://github.com/Aha43/FriendlyGames/issues/188), Sprint 13. The proposal
and its revision were posted on the issue; the owner approved the revision on 2026-12-23 with
two clarifications, which are part of this record (sections 3 and 5). This is the contract as
built. The screen is #189.

## 1. What it is

At a shared game (Chess, Fischer Random, Yatzy, Word duel) every seated player has at most one
current written statement, which everyone seated at that game can read. Publishing again
replaces it; the author can clear it. There is no history, feed, notification or timestamp.
Challenges and one-device games have none.

Statements live beside the game and never in it. Writing one changes no game column, action,
notice, list or history entry: a move is never made stale by one, the order of *Your games*
does not move, and nothing of a Word duel's private progress is carried by one.

## 2. Storage

`game_statements (game_id, player_id, text, version, request_id)`, one row per seat that has
ever written.

- The key references the seat (`game_participants (game_id, player_id)`, cascading): only a
  seated player can have a row, and rows go with their game whatever deletes it.
- `text` is null once cleared. The row stays, with its version, so that a late request written
  against an earlier version cannot bring a text back.
- `version` starts at 1 with the first accepted write and grows by one with every accepted
  write, publish or clear. A seat with no row is at **version 0**.
- `request_id` is the last accepted write. Nothing earlier is kept: no replaced text, no
  earlier ID, no time. There is no time column at all.
- A profile deletion keeps the player row and the seats as an anonymous record (#137), so no
  foreign key removes anything. A trigger on `players` deletes the author's statements, in
  every game, when `deleted_at` is set, inside the deleting transaction and for any function
  version; `refuse_deleted_player` refuses a row for a deleted player.
- A length check (1–280 code points) is a backstop; the function validates first.
- Row level security with no policy, privileges revoked from `anon` and `authenticated`.

## 3. Reading and writing

`GET /contract` says `statements: true`. The level stays 3.

**Reading.** `GET /games/:id?statements=1` answers `{ game, statements }`. Without the
parameter the answer is byte for byte what it was before statements existed, which is what
every released site asks. Nothing else carries statements.

```json
"statements": {
  "you":    { "text": "God jul!", "version": 3 },
  "others": [ { "seat": "black", "text": "Takk, likeså" } ],
  "canPublish": true,
  "canClear": true,
  "limits": { "characters": 280, "lineBreaks": 2 }
}
```

`you` is the caller's own, `{ "text": null, "version": 0 }` before a first write. `others`
lists only seats with a current text, by seat, and nothing else about them: no version, no
time. A cleared statement and one never written look the same. `canPublish` is false once the
game is finished; `canClear` is true while the caller has a current text, finished or not.

**Writing.** `POST /games/:id/statement` with `{ requestId, expectedVersion, op: "publish",
text }` or `{ requestId, expectedVersion, op: "clear" }`. `expectedVersion` is required on
both: the version of the author's own statement that they were editing. The first row that
applies answers. `statements` is always the shape above as it stands at that moment.

| # | When | Status and code | Written | Returned |
| --- | --- | --- | --- | --- |
| 1 | Malformed: `requestId` not a UUID, `expectedVersion` missing or not an integer ≥ 0, unknown `op`, `text` missing on publish or present on clear | `400 bad_request` | nothing | – |
| 2 | Publish whose text breaks a rule of section 5 | `422 statement_characters` (with `kind`, `at`), `statement_empty`, `statement_too_long`, `statement_lines` | nothing | – |
| 3 | Not signed in, or the profile is deleted (also if the request waited for the deletion) | `401 unauthenticated` | nothing | – |
| 4 | The game is one a direct read refuses: no such game, not seated, a type or format the client does not declare or the server cannot read, a roster the game type does not allow, a saved record its rules cannot read | exactly what that read answers: `404 game_not_found`, `422 unsupported_game`, `409 invalid_seats`, … | nothing | – (no statement state) |
| 5 | An exact repeat of the latest accepted write (see below) | `200`, `duplicate: true` | nothing | `statements`; `you.version` is what that write produced |
| 6 | The latest accepted write's `requestId`, with anything else different | `409 request_id_reused` | nothing | – |
| 7 | `expectedVersion` is not the current version | `409 stale_statement` | nothing | `error.statements`, current |
| 8 | Publish, and the game is finished | `409 game_finished` | nothing | `error.statements`, current |
| 9 | Clear, and there is no current text | `409 nothing_to_clear` | nothing: no new version, no row | `error.statements`, current |
| 10 | Otherwise | `200`, `duplicate: false` | text or null, version + 1, this `requestId` | `statements` after the write |

Rows 1 and 2 are decided before any database work, rows 3 to 10 after the locks of section 4.
Row 4 is the game read itself (`loadView`), run under those locks and before the statement row
is looked at: a game that cannot be read is refused in the read's own words for every request,
an exact repeat included, and its statements are neither told nor changed.

**How an exact repeat is recognised (row 5).** From the row alone, which holds the result of the
latest accepted write and nothing more. A request is that write again when all three hold:

1. its `requestId` is the row's `request_id`;
2. its `expectedVersion` is the row's version minus one, the version that write was made against;
3. its result is what the row holds: for a publish, the canonical text (section 5) equals the
   row's text; for a clear, the row's text is null. A clear leaves no text to compare, and needs
   none: a row with no text under that ID can only have been left by that clear.

Any other request under that ID is row 6. **Reused-ID detection is limited to that one ID**: the
row remembers no other. A request under any other ID is judged by its version alone, so an older
request repeated with its original version, whatever it once did, is stale (row 7).

What follows:

- A repeat of the latest write is a duplicate at any later time. In particular **a repeat of an
  accepted publish that arrives after the game has ended is `200 duplicate: true`**, with the
  statement as published and `canPublish: false`, and a repeat of the latest clear is a duplicate
  and never `nothing_to_clear`: row 5 comes before rows 8 and 9.
- A repeat of an older write that has since been replaced or cleared is stale. **Whether that
  text was ever published cannot be told from the answer, by design**: telling would need the
  history that is not kept. It is never applied; applying it would need its old version to be
  current.
- Two devices of one author: the second writer's version is old, so it is stale and is shown
  the current statement. Two authors never meet: their rows are separate.
- An old request ID sent with the current version is, by its content, a new write and is
  accepted as one. The ID alone decides nothing.
- After the game: publish is row 8, clearing a current text is row 10, clearing nothing is row 9.

## 4. Locks

Every signed-in transaction begins with the caller guard. The order is the same everywhere:
player rows, then game rows, then, for a statement only, the caller's own seat row.

| Transaction | Player | Game | After |
| --- | --- | --- | --- |
| **Statement write** | own, `FOR KEY SHARE` | `FOR SHARE` | own seat row `FOR NO KEY UPDATE`, then the statement row |
| Move, resignation, Word duel action, any ending | own, `FOR KEY SHARE` | `FOR UPDATE` | – |
| Finished-game deletion | own `FOR KEY SHARE`; every seated player `FOR NO KEY UPDATE`, by ID | `FOR UPDATE` | the delete cascades to seats and statements |
| Profile deletion | email lock; own, `FOR UPDATE` | waiting-game invitations, then own unfinished games `FOR UPDATE` by ID, then pending challenges | setting `deleted_at` fires the trigger, which deletes the author's statement rows |

A statement write holds only share-strength locks on player and game and never upgrades one, so
it waits or is waited for and is never part of a cycle. It is ordered against its author's
profile deletion by the player row, against an ending and a game's deletion by the game row, and
against the same author's other device by the seat row, which nothing else locks. Where a
transaction takes several rows of one kind (the players of a deleted game, the games of a
deleted profile) it takes them by ID. The trigger's deletes touch only rows of the player being
deleted, whose own writes the player lock shuts out; a game's deletion reaches the same rows
only after taking that player's row too.

Each of these is tested with two connections, in both orders, and a rehearsal runs the previous
function over populated statements (section 6).

## 5. Text

For a publish, in this order. The stored and compared text is the result.

1. Refuse, wherever it is, a character of the table below → `422 statement_characters` with
   `error.kind` and `error.at`.
2. CRLF and CR become LF.
3. Normalise to NFC.
4. Trim white space and line breaks at both ends.
5. Nothing a reader would see is left (only white space, joiners, non-joiners, variation
   selectors) → `422 statement_empty`. More than 280 code points → `422 statement_too_long`.
   More than two line breaks → `422 statement_lines`.

**`error.at`** counts Unicode code points from zero in the text **exactly as it was sent**,
before step 2. An emoji is one, or several when it is a sequence (a skin tone, a joiner, a
variation selector each count); a letter with a separate combining mark is two; CR LF is two;
spaces at the start count. It is neither a count of UTF-16 units nor of what a reader sees as
one character. Example: thumbs up, medium skin tone, space, `ok`, then a tab: the tab is at 5
(it would be 7 in UTF-16 units).

| `error.kind` | Refused | The author is told |
| --- | --- | --- |
| `control` | Category Cc except line feed and carriage return (tab, NUL, escape, U+0085, …); U+2028, U+2029 | "Your statement contains a control character, such as a tab. Remove it and try again." |
| `direction` | U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069 | "Your statement contains an invisible character that changes the direction of text. Remove it and try again." |
| `invisible` | Every other format character (Cf) that is not kept below: zero-width space, word joiner, byte-order mark, soft hyphen, invisible operators, … | "Your statement contains an invisible formatting character, such as a soft hyphen or a zero-width space. These often come along when text is pasted. Remove it and try again." |
| `tag` | A tag character (U+E0001, U+E0020–U+E007F) that is not part of a flag sequence | "Your statement contains hidden tag characters that are not part of a flag. Remove them and try again." |
| `malformed` | A lone surrogate | "Your statement contains a damaged character. Remove it and try again." |

Kept, though format characters or easily mistaken for them:

- zero-width joiner U+200D (emoji sequences) and **zero-width non-joiner U+200C** (Persian and
  several Indic scripts spell with it);
- **the visible signs written before numbers** (Unicode's Prepended_Concatenation_Mark): the
  Arabic number signs U+0600–U+0605 and U+0890–U+0891, the end of ayah U+06DD, U+08E2, the
  Syriac abbreviation mark U+070F, the Kaithi number signs U+110BD and U+110CD;
- **emoji tag sequences**: a black flag U+1F3F4, one or more tag letters or digits
  (U+E0030–U+E0039, U+E0061–U+E007A), then the cancel tag U+E007F: the flags of England,
  Scotland and Wales;
- combining marks, variation selectors, no-break spaces inside the text, letters of every script.

Nothing is ever stripped silently: a refused character is refused, and the author removes it.
The refused text is never echoed, logged or put in an error; the message is one of the fixed
sentences above.

| Sent | Result |
| --- | --- |
| `Blåbærsyltetøy på brødskiva` | accepted as is |
| `  Lykke til!  ` | accepted as `Lykke til!` |
| `Linje én` CR LF `Linje to` | accepted with one LF |
| `e` + U+0301 | accepted, stored as `é` |
| `می` + U+200C + `خواهم` | accepted, the non-joiner kept |
| U+1F468 U+200D U+1F469 U+200D U+1F467 (a family) | accepted; five code points |
| U+1F3F4 U+E0067 U+E0062 U+E0073 U+E0063 U+E0074 U+E007F (Scotland) | accepted; seven code points |
| U+0600 + `١٢٣` (Arabic number sign) | accepted |
| `a` + tab + `b` | `control`, `at: 1` |
| U+1F44D U+1F3FD + space + `ok` + tab | `control`, `at: 5` |
| `abc` + U+202E + `def` | `direction`, `at: 3` |
| `myk` + U+00AD + `bindestrek` | `invisible`, `at: 3` |
| U+FEFF + `hei` | `invisible`, `at: 0` |
| `a` + U+E0061 | `tag`, `at: 1` |
| U+1F3F4 U+E0067 U+E0062 (never closed) | `tag`, `at: 1` |
| a lone U+D83D | `malformed`, `at: 0` |
| three spaces; U+200C U+200D alone | `statement_empty` |
| 281 letters | `statement_too_long` |
| four lines | `statement_lines` |

The rules are one module, `supabase/functions/_shared/statements/text.ts`, used by the function
and available to the site. Categories are the runtime's Unicode tables; the tests pin named
characters on both sides of each rule.

## 6. Compatibility and rollback

- Released sites (v0.6.0, v0.8.0, v0.9.0) never ask for statements and never call the route:
  every answer they get is unchanged. The v0.9.0 site is run against this backend with
  statements at its games (`e2e-legacy/v0.9.0`).
- **Statements add no rollback floor.** The function rolled back to `a5faad9`, with the schema
  left in place, reads and plays as before, ends games, deletes a finished game (the cascade
  removes its statements) and deletes a profile (the trigger removes the author's statements).
  Rolled forward, today's function finds nothing of a deleted player and no row without a seat.
  Rehearsed in `tests/backend/migrations/game-statements.test.ts`.
- The migration is not reversed once statements exist (they would be lost), and need not be.
- On a backend without `statements` in its contract the site shows no statement area (#189).

## 7. Limits, stated

- "No history" means the application keeps no replaced text. It does not recall what a reader
  already has on screen, and existing backups hold what they held.
- A lost answer to a write that has since been replaced cannot be resolved to "published" or
  "never arrived".
- Sign-in is an unverified email: whoever can enter a player's address can publish under that
  player's name.
- There is no rate limit on writes (the API has none). One row per seat bounds what is stored.
- The profile-deletion preview does not mention statements, and its impact token does not
  depend on them; the site says so in general words (#189).
