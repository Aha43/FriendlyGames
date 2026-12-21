# 0004 — Word duel: rules, the private saved game and its contract

**Status: the backend is built to this contract in #176** (see [As built](#as-built-in-176)
for what was added or done differently); the screen is #177. Codex accepted the six
technical choices and the owner confirmed the five product ones on 2026-12-20; both are
recorded under [Decisions](#decisions). The sections below are the contract as reviewed in
#175, kept as written: "proposal" there means what #176 was to build.

## Decision in one paragraph

Word duel is a fourth game type, `wordduel`, for two players in seats `p1` (the challenger)
and `p2`. Its saved game is one small record: the language and an ordered log of words
locked, guesses, and one ending. **That record is the only place a word is ever kept**, and it
is never sent to a browser. A pure function, `viewFor(state, seat)`, makes what one player may
see; the API sends that and nothing else, on every path that answers with a game. Players
act independently: a guess names the guesser's own attempt number instead of the game's
revision, so the other player's guess can neither refuse it nor be counted from it. The
shared row keeps its lock and its internal revision for atomic writes, but the revision,
time and list order a player is given move only on things both players are told. The schema
change widens six checks and adds nothing. Leaving before both words are locked ends the
game with no result and removes the words from the record in the same write.

## Rules module (proved)

`supabase/functions/_shared/wordduel/rules.ts`: no dependency, no randomness, no clock, no
dictionary. 245 unit tests (`rules.test.ts`), and the fixture tables (`fixtures.ts`) are run
again inside the Edge runtime in CI (`supabase/functions/wordduel-proof`, local and CI only,
never deployed; `tests/backend/wordduel-runtime.test.ts`).

| Function | What it decides |
| --- | --- |
| `normalizeWord(language, input)` | The canonical word, or `word_length` / `word_letters` |
| `cluesFor(target, guess)` | `correct` / `present` / `absent` for each letter |
| `newRecord`, `replay(record)` | A new saved game; the game a saved record describes, or `invalid_record` |
| `applyWord`, `applyGuess`, `applyLeave`, `applyResign` | One accepted step, or the reason it is refused; the input record is never changed |
| `departure(state)` | How a player who is going away ends the game now: `leave` or `resign` |
| `viewFor(state, seat)`, `statusOf`, `movesFor`, `awaited` | What ONE seat may see and do |
| `versionFor(state, seat)` | The caller's own version of the game |
| `sharedEvent(before, after)` | Whether a step is something both players are told |

**Words.** Surrounding white space is dropped (an explicit list of the Unicode White_Space
code points, the same in every runtime), then NFC, then each code point is looked up in a
fixed table: `a`–`z` and `A`–`Z` for English, plus `æøå` / `ÆØÅ` for Norwegian (`no`, for
Bokmål and Nynorsk alike). Upper case is what is stored. Case is mapped by that table only,
never by the runtime's case functions, so `ß` (which upper-cases to two letters), `İ`, `ı`,
the `ﬁ` ligature and `ǆ` are simply not letters. Nothing is repaired: `é` is not E, `ö` is not
Ø, `ae` is two letters, a sixth letter is an error, and so is white space or a zero-width
character inside the word. A + combining ring and the Ångström sign are Å, because NFC says
so; by the same rule the Kelvin sign is K. A test tries every code point of the first plane
and finds exactly the letters of the language, their lower case and those signs accepted. The same
function checks secret words and guesses. Error messages are two fixed sentences and never
repeat the input.

**Clues.** Letters in the right place are marked first; each remaining letter of the guess,
left to right, is `present` only while the target has an unmatched copy left. 41 cases worked
out by hand (five equal letters, more copies in the guess, more in the target, an exact match
plus a misplaced copy, an exact match that takes the only copy although a misplaced copy comes
first, Norwegian letters) agree with the function. So does a second statement of the rule as
counting, on all 59,049 pairs of five-letter words over three letters.

**Play.** Each seat locks one word; it cannot be changed, replaced or set again. Guessing
starts when both are locked. Each seat has six guesses of its own, in any order between the
two; every accepted guess uses one, also a repeated word; a refused guess uses none. Whether
the seat may act is decided before the word is looked at. A seat that has solved, or used
six, guesses no more and waits. When both have finished: the only solver wins; of two
solvers the one with fewer guesses; otherwise a draw. `resign` after both words are locked
(also after finishing one's own guesses) gives the other seat the win. `leave` before that
ends the game with **no result**. Each is refused in the other phase (`phase_changed`) and
is never turned into the other: when the second word and a leave cross, the one saved first
decides and the other is refused. A finished game takes nothing more.

**What mistakes the tests catch.** Each of these, made on purpose, fails tests and was put
back: copies not used up in the clues (8 fail); the other board always sent (40); the
caller's version counting the other's guesses (21); words kept after no result (14); case by
`toUpperCase` (7); the guess count deciding against a lone solver (4).

## Saved record

```json
{ "schemaVersion": 1, "language": "no", "log": [
  { "type": "word",  "seat": 0, "word": "GRÅTE" },
  { "type": "word",  "seat": 1, "word": "ØRRET" },
  { "type": "guess", "seat": 0, "word": "BLÅBÆ" },
  { "type": "guess", "seat": 1, "word": "SLOTH" },
  { "type": "resign", "seat": 1 } ] }
```

- `seat` 0 is `p1`, 1 is `p2`. A `word` entry is the word that seat set **for the other**.
- Words are stored canonical (upper case, NFC). Clues, counts, phase, result and winner are
  not stored: `replay` derives them. A stored word that is not canonical, an unknown key in
  an entry, a step the rules would have refused: each of 40 malformed shapes tested makes the
  whole record `invalid_record`; such a game is not shown, played or counted, as for other
  types.
- **The record has exactly three fields**, and `replay` refuses any other before it looks at
  the log (found in review: a field such as `extraWord: "PLANT"` was accepted, and carried
  through `applyLeave`, so a word could outlive the no-result clean-up). Every step refuses
  such a record and produces nothing from it, and what a step returns is built from the
  three fields, never copied whole.
- **No result drops the words.** `applyLeave` returns a record in which every `word` entry
  holds `null`, with the `leave` last: `[{word, seat 0, null}, {leave, seat 1}]`. It still
  replays (who had locked, who left). `null` is valid in exactly that record and in no other,
  and a no-result record that kept a word is invalid.

## What a player is sent

`viewFor(state, seat)` is the type's whole client view, sent as `game.wordduel`:

```ts
{ language, phase: 'setup'|'playing'|'finished', seat: 0|1,
  you:      { status, word, guesses: [{ word, clues }], guessesLeft },
  opponent: { status }                       // + { word, guesses } only once revealed
  moves: ('word'|'guess'|'leave'|'resign')[], nextGuess: 1..6 | null,
  outcome: null | { kind:'complete', winner:'you'|'opponent'|null }
                | { kind:'forfeit',  winner:'you'|'opponent' }
                | { kind:'none',     leftBy:'you'|'opponent' },
  version }
```

| | While the game runs | Finished with a result | No result |
| --- | --- | --- | --- |
| Own word, own guesses and clues | yes | yes | guesses none; own word **gone** |
| Opponent's status | `choosing` / `playing` / `finished` | `finished` | `finished` |
| Opponent's word (the caller's target) | **never** | yes | **never** |
| Opponent's guesses, clues, count | **never** | yes | none exist |
| Whether the opponent solved or ran out | **never**: both are `finished` | yes | — |
| Result and winner | none | yes | "no result", and who left |

`status` is `choosing` until a seat has locked a word, `playing` from then on (also while it
waits for the other word), and `finished` when it guesses no more. The page words the
in-between state itself: to the player who has locked while the other is choosing it says
**"Word locked—waiting for your opponent."** (the owner's wording), and of the other player
"word locked". That a seat has locked,
and that it has finished, are the two signals about the other player; a seat that solved in
one and a seat that failed in six give the same view to the other, at every count (tested).
Tests go through every moment of fifteen scripted games and check, for each seat, that the
serialized view holds no word or count of the other seat before the end, and both boards
after it.

**The envelope** (`GameView`) for this type, all per caller:

| Field | Value | Why |
| --- | --- | --- |
| `revision` | `versionFor(state, seat)` | Changes exactly when the caller's view changes (tested): own steps, the opponent locking, the opponent finishing, the end. The saved row's revision is never sent, in a view, an error or a retry |
| `updatedAt` | `games.updated_at` | For this type the column moves only on a shared event (below) |
| `moveCount` | the caller's own accepted guesses | Never the sum |
| `turn` | `null` | Nobody is "to move" |
| `canAct` (new, this type only) | `awaited(state, seat)` | The lobby's *Needs you*: a word to lock or a guess to make |
| `players`, `yourSeat` | `{ p1, p2 }`, `'p1'` or `'p2'` | Seats without chess colours |
| `result`, `termination` | `null` until finished | Columns are written only at the end |

**Shared events.** `sharedEvent(before, after)` is true when a word is locked, a seat
finishes its guesses, or the game ends, and false for an ordinary guess (tested on every
step of every script). Only on a shared event does the write set `updated_at = now()`.
Lists are ordered, and capped at 200, by `updated_at`; history takes its finished time from
it; the opponents list takes "last shared game" from it.

**Stable order.** `GET /games` orders by `updated_at desc` alone today (`api.ts:693`), so
games with the same time have no defined order, also at the 200th place. #176 makes it
`order by g.updated_at desc, g.id desc`, for every type: the same games are returned, in the
same order, on every read, and which games fall inside the cap never depends on anything
but those two columns. The type filter is applied before the cap, as today, so a client
that does not ask for duels has its 200 chosen without them. So an ordinary guess moves no
counter, time, order or cap selection the other player can observe. It does not move the
guesser's own list order either. That is the price of one row with one time, and I think it
is right: own progress is in `revision`, which the page polls.

What remains observable, and is accepted by the plan: *when* the two signals happen. A
player polling sees the moment the opponent finishes, not what led to it.

## Storage change (proposal)

`supabase/migrations/20261220120000_wordduel_games.sql` (reviewed in #175 as
`supabase/proposals/wordduel_games.sql`; #176 moved it, unchanged below its header). Six checks are dropped and re-added wider, as the Yatzy
migration did. No table, column, index, trigger or function changes.

| Check | Added |
| --- | --- |
| `games_game_type_check` | `wordduel` |
| `games_result_check` | `p1`, `p2` (the winning seat), `none` (no result). A draw is the existing `draw` |
| `games_termination_check` | `duel-complete` (both finished: a winner or a draw), `left-setup` (no result). A forfeit is the existing `resignation` |
| `game_actions_kind_check` | `word`, `guess`, `leave` |
| `game_actions_move_check` | `guess` with `attempt:1`…`attempt:6`; `word` and `leave` with no notation |
| `move_has_notation` | `guess` has notation |

Unchanged: seats (`p1`, `p2` are already allowed), `finished_has_result` (a no-result game
is finished with `none` / `left-setup`, distinct from a draw and from a forfeit),
`keep_finished_games_unchanged`, challenges (their type and options are validated by the
function, not by a check).

### Every place a word is, or is not

| Place | Words? |
| --- | --- |
| `games.payload` log | **Yes: the one copy.** Two secrets and the guesses. Nulled for the secrets at a no-result ending, in the same write |
| `game_actions` | **No.** `kind` and, for a guess, the attempt number. The checks refuse any other notation, a word included (rehearsed: `CRANE`, `ØRRET`, `attempt:1:CRANE` are refused) |
| Challenges, challenge links, friend links, notices | No. A challenge carries the type and the language; the game does not exist before acceptance |
| Request bodies | The word being locked or guessed, in the JSON body only: never in a URL, a header or a request ID |
| Responses | The caller's view |
| Function logs | No. The unexpected-error line takes no body and no row value; the rule errors are fixed sentences |
| The browser | In memory while the page is open. **No storage**: a rule for #177 (no draft of a word or a guess in `localStorage`, `sessionStorage` or the address) |
| Owner-run backups | **Yes**, as part of the payload, until the backup is discarded. Deleting a game or ending it with no result does not reach into a backup already made. A documented retention limit, not solved here |

After the end with a result, the words stay in the payload: they are what both players are
shown. A participant deleting the finished game removes the row, its seats and its actions
(rehearsed), and with them the last copy outside backups.

**Retry intent without a second copy.** A retry is recognised by `(game, player, request ID)`
as today. For a guess, the stored attempt number says which entry of the payload to compare
the retried word with; for a locked word, the seat's secret. No word needs to be in
`game_actions`. After a no-result ending the secret is gone, so a late retry of that lock
cannot be compared: it is answered with the caller's current view (the game ended, no result)
like any duplicate. Nothing can be gained by reusing that request ID with another word,
because nothing is written.

## API (proposal for #176)

A duel is acted on through the existing `POST /games/:id/actions`, with
`{ requestId, action }`:

| Action | Accepted when | Refused otherwise |
| --- | --- | --- |
| `{ type: 'word', word }` | setup, caller has not locked | `word_locked`, `game_finished` (409); `word_length`, `word_letters` (422) |
| `{ type: 'guess', word, attempt }` | playing, caller not finished, `attempt` is the caller's next | `stale_progress` (409, with the caller's view) if `attempt` is not the next; `not_started`, `no_guesses_left`, `game_finished` (409); the word errors (422) |
| `{ type: 'leave' }` | setup | `phase_changed` (409, with the caller's view), `game_finished` |
| `{ type: 'resign' }` | playing | `phase_changed`, `game_finished` |

- **The precondition is the caller's own progress and the phase**, never the shared
  revision. `expectedRevision` is not read for this type. `attempt` is what makes a resend
  safe: a second request for the same guess with a new request ID names an attempt that is
  already taken and is refused, so no guess is ever counted twice, and none is replayed by
  the server on the player's behalf.
- **An opponent's guess never refuses mine.** Both requests take the row lock in turn (the
  existing `for update`, then a fresh read); the second applies to the record the first
  saved. Nothing is dropped. The row's internal revision goes up by one on every write, and
  `game_actions (game_id, revision)` stays unique.
- **Phase changes do refuse.** `leave` sent as the second word arrives gets `phase_changed`:
  leaving would now be a resignation with a loss, so the player is shown the new state and
  asked again. Nothing is converted silently in either direction.
- **A duplicate** (same request ID, same intent) is answered `200` with `duplicate: true`
  and the caller's **current** view, built at that moment by `viewFor`. No reply is stored,
  so a retry cannot carry anything the caller may not see now. A different intent under the
  same request ID is the existing `request_id_reused`.
- **Every answer that carries a game** carries the caller's view: success, duplicate,
  `stale_progress`, `phase_changed`, and the list. `toView` passes the caller's seat to the
  adapter; there is no path that serializes the payload.
- A refused word (422) writes nothing: no action row, no attempt used.

### Every path, and what it may carry

| Path | For a duel |
| --- | --- |
| `GET /games` | The caller's view of each duel, by the envelope rules above; order and the 200 cap by `updated_at`, which ordinary guesses do not move |
| `GET /games/:id` | The caller's view. A non-participant gets `game_not_found`, as today |
| `POST /games/:id/actions` | As above: success, duplicate, stale and refused all carry the caller's view only |
| `GET /history` | A duel family beside chess and tables: per opponent, wins, draws and losses from `result` and the caller's seat. **No-result games are not counted**; they are listed with the finished games, marked. Built from columns; no word |
| `POST /challenges`, accept, decline, cancel, links, previews | Type and `language`. No word exists yet |
| Rematch | From any finished duel, a no-result one included: a new challenge in the same language |
| `GET /notices` | Type only. Filtered by the client's declared types: a notice about a duel is not sent to a client that did not ask for `wordduel`, and is kept, unread, for one that does |
| `GET` / `POST /profile/deletion` | Below. The impact names the game and the effect, never a word or a count. **Refused for a client that did not declare `wordduel` while the player is in an unfinished duel** (old-client policy below) |
| `DELETE /games/:id` | Any participant, finished games only, as today |
| `GET /opponents` | Counts shared games and the last shared `updated_at` (shared events only) |
| Errors and logs | Fixed sentences; no word, no payload, no shared revision |

## Challenges, rematch, starting

`POST /challenges { requestId, type: 'wordduel', language: 'en' | 'no', friendPlayerId |
friendEmail }`. The options stored are `{ via, language }`; "same request" compares the
language as it compares Yatzy's mode today (`sameRequest`, `challenges.ts:239`). Accepting,
by a known player or through a link, creates the game `active` with `newRecord(language)`,
the challenger in `p1` and the accepter in `p2`, revision 0. There is no `waiting` duel and
no game-invitation row (those are White/Black only). Each player then locks a word: both
are in *Needs you* until they have.

## Profile deletion and deleting a finished game

- The plan asks the rules, as it does for a Yatzy table: `departure(state)` is `leave` in
  setup and `resign` after. The impact lists the two separately ("ends with no result" /
  "forfeits, the opponent wins") and the impact token covers the effect per game, so a word
  locked between preview and confirmation changes the token and the existing refusal asks
  the player to look again. Execution takes the row lock and applies whichever holds then.
- Stored as action kind `leave` or `resign`; the seat becomes anonymous as in every game.
- A duel the player has already finished guessing in, but which is still running, is
  forfeited like any other: the rule is the phase, not the player's own progress.
- Finished duels are kept, and any participant may delete one, as today.

## Adapter and service changes this needs

The three methods named in the plan are not the boundary. Everything that changes:

1. `family` gains `'duel'`: two seats `p1`/`p2`, pairwise history, rematch, challenges by
   player or email, no game invitations, no waiting game.
2. `view(payload, seat)`: the caller's seat is passed. Chess and Yatzy ignore it.
3. The envelope's `revision`, `moveCount`, `turn` and the new `canAct` come from the adapter
   for this family (`versionFor`, own guesses, `null`, `awaited`).
4. `submitAction`: for this family no `expectedRevision` is required and no
   `stale_revision` or `not_your_turn` is raised; eligibility is the adapter's. `resign` is
   not the common chess resignation (`api.ts:1737`) but a typed action, like `leave`.
5. `apply` also says whether the step is a shared event; only then is `updated_at` written.
6. `isRetryOf(earlier, action, payload, seat)`: gets the payload and the seat (above).
7. `Outcome` widens to `p1` / `p2` / `draw` / `none` and `duel-complete` / `left-setup`.
8. `create({ language })`; `seatsValid`: exactly `p1` and `p2`, `p1` the creator.
9. `/contract` gains `wordDuel: true`; the level stays 3. The type is opt-in through `types`.

**Every family branch today**, and what a duel does there (line numbers at `d28dac7`):

| Where | Today | Duel |
| --- | --- | --- |
| `api.ts:349` `route` | history: chess list, or tables when asked | adds the duel tallies |
| `api.ts:644`, `648` `toView` | players `{white, black}` or seats; deleted-player wording | `{p1, p2}`; passes the seat to `view` |
| `api.ts:833` `createGame` | legacy starts (refused since the cutover) | not creatable there: challenges only |
| `api.ts:1231`, `1259` invitations | chess family only | refused (`NOT_FOR_THIS_GAME`), as for tables |
| `api.ts:1306`, `1322` `loadHistory` | chess: per opponent | a duel branch: per opponent, no-result apart |
| `api.ts:1370`, `1378` `loadTables` | tables: one ranking | not a table |
| `api.ts:1411` `startRematch`; `challenges.ts:319` | chess only | allowed, same language |
| `api.ts:1508` `cancelWaitingGame` | chess only | refused: no waiting duel |
| `api.ts:1691`, `1695`, `1737` `submitAction` | common resign, table resign | typed `leave` / `resign`; no turn, no revision check |
| `challenges.ts:202` `targetOf` | table roster or one player / email | one player or email, plus `language` |
| `challenges.ts:239` `sameRequest` | compares `mode` | compares `language` |
| `challenges.ts:346`, `456` `createChallenge`, `start` | seats and payload by family | `p1` / `p2`, `newRecord(language)` |
| `profile.ts:97` `plan` | unknown type: refuse | — |
| `profile.ts:103`, `300` `plan`, `erase` | chess resigns; table leaves | by `departure`: no result or forfeit |

## Compatibility and rollback (rehearsed)

`tests/backend/migrations/wordduel-format.test.ts`, inside one rolled-back transaction on the
real local database (in CI: real Supabase):

1. Chess, Fischer Random and Yatzy records are made through the API: a finished chess game,
   a finished Fischer Random game, a chess game and a Yatzy table under way, a pending
   challenge. Today's schema refuses a duel row, a `none` result and a `guess` action.
2. The proposal is applied. A hash of every game, seat, invitation, action and challenge row
   is unchanged, six API reads are equal to what they were, and chess and Yatzy play on.
3. Rows as #176 will write them are accepted: a running Norwegian duel, one in setup, and
   games finished with a winner, a draw, a forfeit and no result. The payload read back
   equals the record and replays; the word typed decomposed is stored composed, once; the
   no-result game holds no word in any of its rows; no action row of any duel holds a word.
   Wrong shapes are refused (13 action shapes, results, terminations, seats). Finished duels
   are frozen by the existing trigger, no-result included, and deleting one leaves no seat
   or action row.
4. **Today's function over those rows.** It has no duel adapter, and in what matters here it
   is the released `4317032`: `profile.ts` is byte-identical, and the only change in
   `api.ts` since is `POST /logout`. Lists and history leave the duels out and are otherwise
   unchanged; a duel asked for by ID, guessed at or resigned is refused whole as
   `unsupported_game` with no payload in the answer, and its row is untouched. **A player in
   an unfinished duel cannot delete their profile**: preview and execution are refused, and
   nothing is resigned, deleted or signed out. A player whose duels are all finished can, and
   those duels are kept as they are.

So:

- **Rollback floor: the first backend that knows the type, from the moment a duel exists.**
  Returning the function to `d28dac7` or `4317032` after that is safe for data and hides
  every duel, but blocks profile deletion for anyone in an unfinished one, with a message
  ("needs a newer version") that reloading cannot fix. It is an emergency state, not a
  supported one. Before any duel exists, the function can go back freely.
- The schema change is not reversed: with duel rows present the old checks cannot be put
  back, and they need not be, since the older function tolerates the wider ones.
- **Order for #176:** migration (additive) → function → site. A site that knows the type
  offers it only when `/contract` says `wordDuel: true`.
- **Old clients: the agreed policy.** A v0.8.0 site never names `wordduel` in `types`, so
  it gets no duel in lists, reads, challenges or history. The two paths not filtered by type
  today are closed in #176:
  1. **Notices are filtered** by the client's declared types. A duel's notice is not sent to
     a client that cannot name or open it. It is not deleted or marked read: a client that
     knows the type gets it.
  2. **A profile deletion that would act on an unfinished duel is refused** for a client
     that did not declare the type, before anything is changed, at preview and again at
     execution, with the existing update-required answer (`unsupported_game`, "needs a newer
     version"). Reloading gets the new site, where the impact can be shown truthfully. A
     player with no unfinished duel is not held back; finished duels are kept as every
     finished game is.
  Both are tested against the real v0.8.0 site in #176, as its issue says. No answer to any
  client carries a duel's payload.

## As built in #177

The screen uses the contract as built in #176 and asks for nothing new from the backend.
What it relies on, so that a later change to the contract knows what would break:

- `wordDuel` in `GET /contract` is the only thing that makes the site offer the game. The
  site always declares the type, so a duel that exists is shown whatever that flag says.
- `canAct` alone decides *Needs you* or *Waiting*; the page derives nothing from phases.
- The page never computes a clue. It shows `you.guesses[].clues`, and at the end the
  opponent's as sent; the shared rules it imports are the alphabet, the lengths and the
  spelling normaliser used to show a word before it is locked.
- Whether an unconfirmed step arrived is read from the caller's own view: `you.word` for a
  lock, `you.guesses[attempt - 1].word` for a guess, the game being finished for leave and
  resign. A repeat carries the same request ID; `stale_progress` and `phase_changed` are
  taken as news of the game, never as a reason to send something else.
- A word is sent only in the body of the lock or the guess. It is not put in an address, a
  request ID, storage, an error message or the console.

## As built in #176

The backend follows the contract above. What it adds, and the one place it goes further:

1. **A pending challenge to a duel also holds back an older client's profile deletion.** The
   agreed policy names an unfinished duel. The v0.8.0 page words a challenge it would cancel
   or decline by its type, and would show this one as `wordduel`; it could not say what it
   was closing. So the preview and the deletion are refused for a client that did not declare
   the type while such a challenge is open too, with the same answer. This is an addition
   for review, not part of what was accepted in #175.
2. **`expectedRevision`** is not read for a duel and may be left out. If it is sent it must
   still be a non-negative integer: a malformed request is refused as for every type. For the
   other types it stays required; a request without it is now refused once the game's type is
   known (after "not found" and "unsupported"), not before.
3. **The attempt number is checked before the word.** A guess that is not the caller's next
   is `stale_progress` even if its word is not one, so a stale request is never told
   something about a word it should not have sent. A caller who may not guess at all is
   told that first (`not_started`, `no_guesses_left`, `game_finished`).
4. **The adapter boundary as built.** `view(payload, seat)` and `isRetryOf(…, payload,
   seat)` as listed; `caller(payload, seat)` gives the envelope's `revision`, `moveCount` and
   `canAct`; `apply` answers `shared` (whether both players are told) and marks the refusals
   that carry the caller's view (`stale_progress`, `phase_changed`); `departure(payload)`
   gives the action a departing player ends the game with. `leave` and `resign` are typed
   actions of this adapter. A duel's actions go through their own function in the service
   (`submitDuelAction`), beside the turn-and-revision path, which is unchanged. The adapter
   never makes a view without a seat: there is no default.
5. **History** is `duels`, beside `history` and `tables`, with `noResult` counted apart and
   `outcome: "none"` on such a game; sent only to a client that asks for the type.
6. **The deletion impact** is `endsDuels: [{ gameId, type, language, opponent, effect }]`,
   sent only to a client that asks for the type; every other client gets exactly the impact
   it got before.
7. **`language`** is on a challenge, its link preview and its notices for this type only;
   nothing is added to the answers about other types.
8. **Legacy routes.** `POST /games` and `POST /games/:id/rematch` answer
   `422 unsupported_action` for a duel whatever the cutover switch says: challenges only.
   A rematch challenge seats the asker in `p1`.
9. **Lists are ordered `updated_at desc, id desc`**, and so is the duel history. Three
   earlier rehearsals compared a list from the old function with one from the new, made
   inside one transaction where every game has the same time; they now compare the same
   games in any order.

10. **A rematch challenge validates its finished game as a direct read does** (review of
    #183): stored schema version, saved record and whole roster, before a challenge is
    created or joined, for chess as for a duel. The check by type name and two players that
    was there before let a game of an unknown schema version, or one seated `p1`/`p3`, be
    played again. A request ID recorded earlier is still answered with its challenge.

Proved in #176 on the real stack (`tests/backend/wordduel.test.ts`,
`wordduel-races.test.ts`, `wordduel-lifecycle.test.ts`, the rehearsal, `make e2e-legacy`):
privacy on the serialized answers of every path while a game runs; both orders of two locks,
two guesses, the second word against leaving, the last guess against a resignation, and the
second word or a resignation against a profile deletion, each forced with one request held
open until the other waits; retries after a lost answer; every outcome; deletion in each
phase; deleting a finished duel; rematch; the v0.8.0 function over duel rows; and the
released v0.6.0 and v0.8.0 sites. Twelve deliberate mistakes in the service each fail at
least one of those tests.

Still not proved: WebKit; a copy of production data; the hosting platform's own request
logs (the function logs no body). The rollback floor is the function of #176's merge commit.

## Layout sketch

`docs/design/sprint-12/prototype.html` (static, not the app) with screenshots at 320 px and
1100 px in `img/`. The clues in it are the rules module's own output. It was redrawn after
the owner's decisions of 2026-12-20.

| | 320 px | Desktop |
| --- | --- | --- |
| 1 · Locking the word | ![](../design/sprint-12/img/phone-confirm.png) | ![](../design/sprint-12/img/desktop-confirm.png) |
| 2 · Locked, the other choosing | ![](../design/sprint-12/img/phone-locked.png) | ![](../design/sprint-12/img/desktop-locked.png) |
| 3 · Guessing | ![](../design/sprint-12/img/phone-play.png) | ![](../design/sprint-12/img/desktop-play.png) |
| 4 · Finished first | ![](../design/sprint-12/img/phone-wait.png) | ![](../design/sprint-12/img/desktop-wait.png) |
| 5 · Both boards | ![](../design/sprint-12/img/phone-finish.png) | ![](../design/sprint-12/img/desktop-finish.png) |
| 6 · No result | ![](../design/sprint-12/img/phone-none.png) | ![](../design/sprint-12/img/desktop-none.png) |

- **Confirmation** shows the canonical word in tiles, says it cannot be changed, and names
  the button after the word ("Lock GRÅTE").
- **Locked and waiting** reads "Word locked—waiting for your opponent."
- **Clues beyond colour:** a correct tile is solid with a ✓; a present tile has a dotted
  border and a ◦; an absent tile is plain. Each tile and key has a text label ("R: right
  place"), and a legend is on the page.
- **Keyboard in four rows:** the three QWERTY rows as everyone knows them, and a fourth with
  Æ Ø Å between *Guess* and *Delete* (in an English game, those two alone). It runs to the
  card's edges. The player's own keyboard should type into the board too (#177).
- **Finish:** both words, both counts and both boards; **one above the other on a phone**,
  side by side from 700 px. Only the rows that were used are drawn.
- **No result** names who left: "Harald left before both words were locked."
- Measured at 320 px: no sideways overflow; the narrowest key is 25 × 46 px (it was 22 px
  with eleven keys to a row); finish tiles 38 px, stacked.

## Not proved here

- The API: nothing of the proposal above is implemented. Concurrency, retries and every
  projection path are argued from the existing code and the rules tests; #176 must test
  them against the real stack, including two simultaneous guesses and the crossing lock and
  leave.
- The Edge-runtime proof ran only in CI, not in this workspace (it has no Deno). No browser
  runs the rules: a browser needs only `normalizeWord` for the confirmation, and #177 should
  check it in the browsers it supports. WebKit is not available to the test suite.
- The rehearsal applies the proposal to data made in the test, not to a copy of production.
- Request bodies outside the function (the hosting platform's own request logs, proxies)
  were not examined. The function logs none.
- The sketch is a picture: not keyboard-tested, not read by a screen reader.

## Decisions

**Technical, accepted by Codex in review of `63baf3e`:**

1. A guess names the caller's own `attempt`; `expectedRevision` is not read for this type,
   and the opponent's steps never refuse the caller's.
2. `updated_at` moves only on shared events, so an ordinary guess moves nobody's list
   order, the guesser's own included.
3. No word in `game_actions`: one stored copy, a retry compared through the attempt number,
   and a lock retried after a no-result ending answered without comparison.
4. `result` reuses `draw` and adds `p1` / `p2` / `none`; `termination` reuses `resignation`
   and adds `duel-complete` / `left-setup`.
5. A third family, `duel`.
6. `leave` and `resign` as two typed actions, each refused in the other phase.

Added in that review: unknown top-level fields are refused (above); list order is
`updated_at desc, id desc`, also at the cap; and the old-client policy is fixed as written
under Compatibility.

**Product, confirmed by the owner on 2026-12-20:**

7. Locked while the other chooses: "Word locked—waiting for your opponent." No fourth
   status.
8. A no-result game names who left.
9. Finished boards are stacked on phones.
10. The keyboard has four rows, for larger keys.
11. Internal language codes `en` and `no`.
