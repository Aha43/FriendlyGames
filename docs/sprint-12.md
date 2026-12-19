# Sprint 12 — Word duel with friends

[v0.9.0](https://github.com/Aha43/FriendlyGames/milestone/13), proposed 2026-12-19
under [#173](https://github.com/Aha43/FriendlyGames/issues/173). The owner selected
head-to-head word guessing and Log out after the released v0.8.0. Claude reviews
this plan against the code; owner approval of its merge precedes implementation.
No version bump, application change, backend deploy or release belongs to this plan.

## Ordered work

| Order | Issue | Result / gate |
| --- | --- | --- |
| Plan | [#173](https://github.com/Aha43/FriendlyGames/issues/173) | This plan, Claude review, owner merge. |
| 1 | [#174](https://github.com/Aha43/FriendlyGames/issues/174) | Log out from your own details, clear this browser's private state, enter another player. |
| 2 | [#175](https://github.com/Aha43/FriendlyGames/issues/175) | Deterministic rules, private saved-record/API contract and migration proof. Codex contract review before #176. |
| 3 | [#176](https://github.com/Aha43/FriendlyGames/issues/176) | Backend, caller-specific views, independent actions and lifecycle integration. Owner deploy/verify before #177 merges. |
| 4 | [#177](https://github.com/Aha43/FriendlyGames/issues/177) | Family choice, challenge, word setup, guessing, results and management on desktop/phone. |
| 5 | [#178](https://github.com/Aha43/FriendlyGames/issues/178) | Integrated qualification, owner observations, release preparation and reviewed publication record. |

One issue/branch/PR at a time. Claude implements/tests and stops; Codex reviews the
current commit; the owner decides merges, deployments and release acceptance.
Issue acceptance criteria are the detailed contract. Implementation discoveries
that change these rules come back for review rather than being silently adopted.

## Selected game

Working product name **Word duel**. It uses familiar letter clues with a word
chosen by a human opponent, not a daily puzzle. This sprint implements one variant:
both players set a word and both try to solve the other's. Setter-and-guesser can
reuse the rules and presentation later; do not implement or list that variant now.

- Two players. Use today's challenge acceptance, by known/connected friend or
  email/link. Both accept before a game exists; the new game starts in word setup.
- Language is selected before sending the challenge and immutable within it/game:
  **Norwegian** or **English**. Proposed initial UI default: Norwegian. Language is
  an option of one stored game type, not two engines or a new top-level tab.
- Each privately enters a five-letter word for the other, reviews its canonical
  spelling, then explicitly locks it. No change after locking. No guessing until
  both words are locked. A typo has no automatic repair: resign and make a new game.
- No dictionary check of secrets or guesses. Explain the trust rule: agree on
  ordinary words. Servers enforce format, not whether the string is a real word.
- Trim surrounding whitespace, Unicode NFC, case-insensitive comparison. English:
  A–Z. Norwegian: A–Z plus Æ, Ø, Å. Exactly five letters; no punctuation, digits,
  inner spaces or other letters. Do not transliterate. Reject invalid input without
  spending an attempt. Accents other than Norwegian Å are not admitted.
- Six guesses each, independently and asynchronously, with no timer, expiry or
  speed advantage. Each accepted submission consumes one attempt, even if a player
  repeats a previous guess with a new request ID; retrying the same request does not.
- Clues: exact letter/place first, then present elsewhere only as many times as the
  remaining target contains it, otherwise absent. Repeated letters are essential.
- One solver beats a non-solver. If both solve, fewer guesses wins. Equal successful
  guess counts or both exhausting six is a draw. A solved/exhausted player waits;
  do not finish a duel before both are done just because a winner seems inevitable.
- Before completion each sees their own guesses/clues and the word they set, but
  never the word they are solving, the other board or the other's attempt count.
  The other player's broad choosing/playing/finished status is visible. After both
  finish, show both words, both full boards and the result.
- Either participant may resign during setup or play, even after finishing their
  own board: immediate forfeit, opponent wins. Profile deletion uses that same
  outcome, preserving anonymous shared history. Resignation also ends the game
  and permits the final reveal. Finished games are immutable.

These are the planning defaults for Claude to review; the owner has chosen the
head-to-head scope and both languages without dictionaries. Any requested rule
change is a product decision, not a reason to extend scope unnoticed.

## Log out first

Place Log out in **your own player-details dialog**, distinct from Delete profile.
Return to the main email-entry screen, leaving no private game/link in the address.
The next player enters their email and reaches their own Your games. No quick-switch
account list is needed.

Forget this browser's identity/credential and stored account links, private cached
views, typed emails, request coordinator, fresh links and drafts; reset lobby state.
Keep one-device Chess/Chess960 saves and public settings. Invalidate the session
before clearing it. Late successes, 401s, contract reads, polling, link writes and
navigation must not affect a signed-out or later session, including the same player
signing back in. Cover other same-origin tabs and storage failure honestly.

Log out does not cancel an already sent action or deletion; preserve the existing
honest warning that an unanswered deletion may complete. Do not retain credentials
for recovery. It does not resign or delete anything, affect other devices, revoke
the credential server-side or add verified authentication. Email entry still opens
a player without ownership verification: do not describe this as secure account
access. Server-side revocation and account management are outside this sprint.

## Rules and privacy gate (#175)

The current boundary is not enough unchanged. `GameTypeAdapter.turn` returns one
seat, `apply` is gated by that seat, and `view(payload)` has no caller. A duel can
have two eligible players and must project different private views. Propose the
smallest explicit extension for this game, without forcing it into chess turns or
Yatzy rankings and without a general plugin framework.

Before #176, deliver a reviewed decision document and executable rules/record proof:

- Stored type/schema, language, two seats, setup/playing/finished states, full ordered
  secret/guess/resign record, replay and win/draw/forfeit outcomes. Deterministic rules
  separate from auth, storage and presentation. Preserve prior games byte-for-byte.
- Caller-specific projections for detail, list, history, action success/error/stale
  revision/duplicate, challenge started replies, rematch and profile impact. Persisted
  payload must never be sent as a client view. The browser never gets the hidden target
  to compute clues; the server evaluates each guess.
- Atomic revision-based writes with independent eligibility, canonical retry intent
  and request IDs. Define simultaneous secret locks/guesses and conflicts: no lost
  writes, double attempts, unintended resubmission or cross-player data leak.
- New-type opt-in, options/retry comparison, existing challenge/cutover compatibility,
  result representation separate from chess tallies and Yatzy standings. Resign,
  profile deletion, anonymous names, finished deletion, rematch, source-game deletion,
  tombstones and previous-opponent eligibility must all be specified.
- Additive migration proposal/rehearsal and a concrete rollback floor. Old function
  on new schema with new records must be exercised. Keep today's legacy v0.6.0 checks;
  add v0.8.0 compatibility coverage for this release rather than relabelling the old tests.
- Focused 320px/desktop layouts for secret confirmation, guesses, Norwegian keyboard
  and final boards. Clues have text/symbol/accessible equivalents beyond colour.

No new persistence of words/drafts in browser storage, no words in URLs or logs,
and no hidden data in stale-error bodies or artifacts. Use disposable example words
in tests. Existing prototype identity limitations apply: this is privacy between
player identities, not verified ownership of their email. Words must not be used to
store personal secrets. Profile deletion must not add a new retained name/email in
records; game words/guesses are game history, like chess moves.

## Frontend and shared lifecycle

Word duel is one card in the existing family catalogue; language is its choice.
No new primary navigation tab, local word game or daily-puzzle route. Preserve the
Sprint 11 focused start/recovery coordinator, long-name wrapping, keyboard focus,
phone touch targets and seasonal park. Do not add a second UI redesign.

Needs you uses the caller's ability to lock a word or make a guess. Both players can
have the same game there at once. Waiting covers a locked word awaiting the other
or a completed board while the other continues. Finished contains one duel result,
not entries folded into chess or Yatzy totals. Refresh/return restores server state;
unsent word/guess text is memory only, and that limitation is stated.

Use current challenge flows and retry/session protections. Rematch is a fresh
same-language challenge and setup, without copied secret words. A backend capability
must gate offering the family. New site/old backend, old site/new backend and existing
games remain safe and are tested. Owner deployment precedes enabling the new site.

## Delivery and qualification

1. #174 is expected site-only: merge publishes Log out; no backend deploy needed.
2. #175 proves the contract; no playable type enabled yet.
3. #176 merges backend/migration code with the family still unavailable in the site.
   Owner runs `make deploy-backend` (backup, migration, function), then `make prod-status`
   and an existing-game check. Record actual commit/backup/migration and capability.
4. Only then may #177 merge and publish the new family. No challenge-cutover change.
5. #178 reviews the integrated result on current-head real-Supabase CI. Owner tries
   Log out and a full duel in each language with disposable players/two browsers and
   opens an existing game; record only what was actually reported. Prepare 0.9.0 in
   package/lockfile and dated release notes only there. Owner accepts/merges and runs
   `make release`. A reviewed follow-up records the tag/release and actual live commits.

Rules need boundary/duplicate-letter/Unicode/draw/forfeit tests. Real API tests cover
serialized privacy on every path and deterministic concurrency orderings. Browser
journeys cover independent play, lock/guess retry, reload, session switch and final
boards at desktop and phone sizes. Keep existing game tests and truthful failure
reporting. Stand-in evidence is supplementary; current-head real-stack CI is authoritative.
Any rollback must use the boundary proved in #175/#176; a backup does not get
restored as an incidental test or code fix. No production-writing tests without
owner authorization. Do not close milestones automatically.

## Outside this sprint

Dictionary checks, setter-and-guesser, local word play, hints, hard mode, daily words,
clocks, public matchmaking, ratings, tournaments, verified authentication, account
lists, global logout/revocation, Maxi Yatzy and player voice. The earlier provisional
0.9.0 Maxi Yatzy idea is superseded by this owner-selected release; other future ideas
have no promised version here. #11, #116 and the other backlog remain untouched.
