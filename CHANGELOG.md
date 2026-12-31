# Changelog

Changes accumulate here before an owner-authorised versioned release. Source
versions live in `package.json`; actual deployments are recorded separately in
[docs/deployment.md](docs/deployment.md).

## Unreleased

### Added

- **Face each player** in *Play on one device*, for Chess and Fischer Random: a choice by the
  board that turns Black's pieces to face the player sitting at the top, for two people with a
  tablet or phone laid flat between them. Only the pieces turn: the board stays with White at
  the bottom and never flips, squares keep their names and places, and moving works as
  before. When Black promotes, the four pieces to choose from are turned too. Things to know:
  it is off until you turn it on, and a reload or the other game type starts with it off
  again (a new game keeps it); captured pieces by the players' names are not turned; games
  with friends are unchanged (#204).
- With **Face each player** on, the board's markings face the players too. The player at the
  top gets their own coordinates, turned towards them: file letters along the top edge and
  rank numbers down the right, beside the usual ones at the bottom and left. The names
  shown on the squares a selected piece can go to, and the name shown under a finger, face
  whoever is to move; on Black's turn the name under a finger appears on the other side of
  the square, clear of that player's hand. Every label still names the real square. Things to
  know: the status line, messages, promotion words and castle buttons still face White; with
  the choice on, every coordinate label has a small light plate behind it, so it stays
  readable where it lies on a piece, and that plate covers a corner of the piece (#209).

## v0.10.0 — A voice at the table (2026-12-29)

Sprint 13. The release date is when this version was prepared; the `v0.10.0` tag marks the
accepted commit, published with `make release`. Everything in it is already live: the
statements backend since 2026-12-24 (`687a0c8`, with one migration) and Voice at the table
since the same day (site `b5d4cbe`); the chess grace setting's backend since 2026-12-25
(`1b03274`, with one migration) and Undo before sending since 2026-12-26 (site `dd5797b`).
The release itself deploys nothing and changes only the version in the footer.

### Added

- **Voice at the table**: at every game you play with friends (Chess, Fischer Random, Yatzy,
  Word duel) each player can write one short statement that the others at that game see, up
  to 280 characters and three lines. Writing a new one replaces the old one, and you can
  clear yours. It is not a chat: there is no history, no notification and nothing is sent
  while you type. Once a game is over nothing new can be written, and you can still clear
  your own. A new game or a rematch starts with nothing said. Things to know: FriendlyGames
  keeps no earlier versions, but someone with the page open may see the old text for a few
  seconds and backups made while it stood still hold it; anyone who enters your email can
  write as you, because sign-in is not verified; a browser tab opened before this existed
  shows no statements until it is reloaded; deleting a game or your profile removes the
  statements that belong to it (#188, #189).
- **Undo before sending** in Chess and Fischer Random games with friends: a move you make is
  shown on your board at once and waits 5 seconds before it is sent. In that time **Undo**
  takes it back and **Send now** sends it straight away. It is on unless you turn it off when
  you start the game; your friend sees the choice before accepting, it cannot be changed
  afterwards, and a rematch is played the same way. Things to know: once a move is sent it
  cannot be taken back; if you leave the game, switch to another tab or app, lock your phone
  or reload while a move is waiting, it is **not sent**, and when you are back the game tells
  you so until you dismiss it (after a crash or a closed tab there may be nothing to tell
  you, and the move was not sent either); if the game changes first, for example your friend
  resigns, the waiting move is dropped and you are told; resigning is never held; a friend
  whose browser still has an older version of the site open is not shown the choice and
  always sends at once; games started before this existed have it on; the five seconds are a
  convenience on your own device, not a rule the server enforces; playing on one device is
  unchanged (#190, #191).

### Known limitations

- **A statement has no history in the app, but it is not unsaid.** FriendlyGames keeps only
  the current statement of each player at each game. Replacing or clearing it does not call
  back what others have already read: a page that was open shows the old text until it next
  looks (a few seconds), someone may have copied it, and backups taken while it stood still
  contain it. Backups are not edited.
- **Anyone who enters your email can write as you.** Sign-in is still an unverified email, so
  a statement under your name is only as sure as that. There is no reporting, blocking or
  moderation; this is for people who know each other.
- When the answer to publishing or clearing a statement is lost and the statement has been
  replaced again before the page finds out, the page cannot tell whether the lost one was
  ever shown to the others, and says so.
- Statements are not a chat: no thread, no notification, no "seen", no typing indicator, and
  nothing in *Your games* shows that one is new. There are none in one-device games.
- **A move that has been sent is final.** Undo exists only in the five seconds before
  sending. There is no takeback after that, by either player.
- **A waiting move is cancelled, not sent, when you leave.** Switching tab or app, locking
  the phone, reloading, going Back, or the page being suspended while a move waits means it
  was never made, and it is still your turn. The game says so when you are back at it, until
  you dismiss it. If the tab is closed, crashes, or the browser throws the page away, there
  may be nothing to tell you; the move was not sent then either. A timer that wakes up more
  than two seconds late cancels the move too.
- **The five seconds are your own device's courtesy, not a rule.** The server makes every
  move the moment it arrives. A friend whose browser still shows an older version of the
  site is shown no choice before accepting a challenge, sees no countdown, and always sends
  at once, in games set up with Undo too. Whether Undo is on is fixed when the game is
  made and cannot be changed; a rematch is played the same way; games from before this
  version have it on.
- If the game server is ever rolled back to a version from before the setting, a challenge
  made in that time may not keep the choice you made. The site then says that the setting
  could not be confirmed, keeps the challenge visible and offers to cancel it. This has not
  happened on the live site.
- A browser tab from before this version that was never reloaded shows no statements, offers
  no Undo choice and sends moves at once. Reloading gives the current version.
- Accessibility of both features was checked by keyboard and by reading roles and names in
  Chromium: the statement area and its notices, the countdown's buttons (44 px high, in the
  tab order after the board), a status that is said once instead of every second, and no
  moving bar with reduced motion. Neither was tried with a screen reader, switch, voice
  control or magnifier, and contrast was not measured. No accessibility certification is
  claimed.
- Browser tests run in Chromium only; a hidden page is simulated in them. Real-browser use is
  the owner's own trials, recorded in [Sprint 13](docs/sprint-13.md) exactly as reported:
  Undo before sending on an iPhone 14 Plus in Safari on 2026-12-28, where all of it worked,
  and Voice at the table reported as working, without the detailed checks the sprint asked
  for (replace and clear seen in another browser, a statement at a Yatzy table, typing in a
  Word duel, clearing after the end), which are **not reported** and so not claimed.
- Neither feature adds a point the backend cannot go back behind: the limit stays
  `a5faad9`, from Word duel. See [deployment.md](docs/deployment.md).
- Everything listed for v0.9.0, v0.8.0 and v0.7.0 about words without a dictionary, the
  200-game cap, request recovery, identity and Log out, deletion, backups, notices, seasons,
  friend links and the footer version still holds.
- In CI the local backend still fails now and then, with a cause that is not established
  (tracked under #116): twice in this sprint its process crashed with a bus error, on pull
  requests, never on `main`. What was seen is recorded in
  [Sprint 13](docs/sprint-13.md). Nothing like it has been observed on the live site; #116
  stays open.

## v0.9.0 — Word duel with friends (2026-12-22)

Sprint 12. The release date is when this version was prepared; the `v0.9.0` tag marks the
accepted commit, published with `make release`. Everything in it is already live: Log out
since 2026-12-19 (site and backend `d28dac7`), the Word duel backend since 2026-12-20
(`a5faad9`, with one migration) and the Word duel screen since 2026-12-22 (site `2e2aa74`).
The release itself deploys nothing and changes only the version in the footer.

### Added

- **Log out**, in your own details. This browser forgets you and its sign-in is ended on the
  game server, so a tab left open as you stops working. Your other browsers stay signed in,
  nothing is resigned or deleted, and games played on one device stay. It is not a lock:
  anyone who enters your email can still open your games. If the server cannot be reached, the browser
  still forgets you and says that ending the sign-in could not be confirmed (#174).
- **Word duel**, a third game in *Start a game*. You and a friend each choose a secret
  five-letter word for the other, in Norwegian (with Æ, Ø, Å) or English, then guess on your
  own boards in your own time, six guesses each. Whoever needs fewer guesses wins; the same
  number, or neither finding it, is a draw. No list of words is checked, so agree between
  you to use ordinary words. You challenge a friend by name, or by email or link, as for the
  other games, and nothing starts until they accept. Clues are shown by colour, by a mark
  and in words; letters can be typed or tapped. The game is under *Needs you* whenever it
  waits for you, which can be for both of you at once. At the end both words and both
  boards are shown, and you can play again in the same language. Before both words are
  locked either of you can leave with no result, which is listed apart from wins, draws and
  losses and shows no word; after that, leaving is resigning. A word or guess you have typed
  but not sent is kept only in the open page: a reload loses it. Each plays on their own
  device; there is no *Play on one device* for Word duel (#177).

### Changed

- The page header and the invitation texts say "Games with friends" and "start a game
  together" instead of listing the games (#177).
- Tabs of one browser now agree on who is signed in: when you log out or someone else
  enters in one tab, the others follow instead of going on as the previous player, and a
  late answer for the previous player can no longer touch the next one's saved links (#174).
- Delete profile now speaks of the browsers you are signed in in, not of devices (#174).
- The game server knows **Word duel** (#176), the backend of the game above. A browser tab
  of the site that was never reloaded is sent nothing of a duel.
- Games that last changed at the same moment now always come in the same order in *Your
  games*; their order could differ between two looks before (#176).

### Known limitations

- **No list of words is checked.** Any five letters of the language are accepted as a word,
  and nothing tells an ordinary word from a made-up one: the game rests on the two of you
  using ordinary words. A word locked with a typing mistake stays as locked; it cannot be
  changed, and the other player guesses at exactly that.
- Word duel is one game: each sets a word for the other, five letters, six guesses,
  Norwegian or English. There is no setter-and-guesser game, hints, hard mode, daily word,
  clock or other length, and no Word duel on one device.
- A word or guess that is typed and not sent, and the question about an answer that was
  lost, live only in the open page. A reload, closing the tab, logging out or another
  player entering in the same browser discards them. A lock or guess that did reach the
  server is never lost that way.
- When the answer to locking a word is lost and setup then ends (the other player leaves,
  or a profile is deleted), the page cannot tell whether the word had been locked: locked
  words are removed when setup ends. It says so.
- A browser tab from before this version that was never reloaded is sent nothing of a Word
  duel: no game, challenge, notice or result. In such a tab, *Delete profile* is refused
  while that player has an unfinished Word duel or an open challenge to one; reloading the
  page gives the version that can.
- **Signing in is still entering an email**, with no proof that it is yours. *Log out* ends
  the sign-in of the browser it is pressed in and nothing else: your other browsers stay
  signed in, there is no "log out everywhere" and no list of where you are signed in, and
  anyone who enters your email can open your games again. It tidies a shared browser; it
  does not lock anyone out.
- If the game server cannot be reached when you log out, the browser still forgets you, but
  the sign-in may still be valid on the server, and the page says that it could not be
  confirmed as ended. If you log out while a request to delete a profile is still
  unanswered, the browser forgets the account and then says that the request may still go
  through and that it can no longer find out. That warning is only about an unanswered
  profile deletion.
- Accessibility of Word duel was checked by keyboard and by reading roles and names in
  Chromium. It was not tried with a screen reader, switch, voice control or magnifier, and
  contrast was not measured. On a 320 px phone the letter buttons are 44 px high and about
  26 px wide. This release claims no accessibility certification.
- Browser tests run in Chromium only, and they send Æ, Ø and Å from "the keyboard" as the
  key event a Norwegian keyboard gives. Real-browser use is the owner's own trials, recorded
  in [Sprint 12](docs/sprint-12.md) exactly as reported: both languages worked well on the
  live site on 2026-12-22, with friction at an initial refresh and with focus noted, cause
  not confirmed.
- The backend cannot go back behind `a5faad9`, the first that knows Word duels, once a duel
  exists; an earlier function would leave them unreadable and could not delete the profile
  of a player in one. See [deployment.md](docs/deployment.md).
- Everything listed for v0.8.0 and v0.7.0 about the 200-game cap, request recovery,
  identity, deletion, backups, notices, seasons, friend links and the footer version still
  holds.
- In CI the local backend still fails now and then, with a cause that is not established
  (tracked under #116). In this sprint no run on `main` failed; what was seen is recorded in
  [Sprint 12](docs/sprint-12.md). Nothing like it has been observed on the live site; #116
  stays open.

## v0.8.0 — Less scrolling, easier play (2026-12-19)

Sprint 11. The release date is when this version was prepared; the `v0.8.0` tag marks the
accepted commit, published with `make release`. Only the site changed: the backend is the
one v0.7.0 runs on, with no migration, deploy or cutover.

### Added

- *Your games* has three views: **Needs you** (games on your turn and challenges to answer),
  **Waiting** (games on someone else's turn, challenges you sent or accepted) and **Finished**.
  It opens on Needs you. Each view shows how many games and challenges it holds; a count that
  could not be loaded shows "?" or "at least", never 0. Long lists open a few at a time with
  *Show more*, and coming back from a table shows the view you left (#156).
- **Start a game** and **Invite a friend** are at the top of *Your games* and each open in place
  of the lists, with a way back to them; the long forms are gone from the bottom of the page.
  Starting shows each game with what it is and how many play, then who to play with, then what
  will be sent. A sent challenge is confirmed with where to find it (under Waiting).
  The game is chosen first and then its one choice: **Chess** → Standard or Fischer Random,
  **Yatzy** → Forced or Free. Each family keeps what you picked while you look at the other.
  Games already started, saved or sent are untouched: they are still chess, Fischer Random
  and Yatzy with its order (#163).
  *Got an invitation link?* opens the field to paste it in. Everything works by keyboard and on
  a narrow phone (#156, #157).
- A start or a friend invitation is no longer lost by leaving its form. While it is being sent
  the view stays open; if you go elsewhere anyway, *Your games* tells you when you are back
  whether it was sent, is still on its way, or could not be confirmed, and **Open it** shows it
  exactly as you asked. **Try again** repeats the same request, so nothing is ever made twice;
  **Discard…** gives it up and says plainly that it may still have been sent. A new friend link
  stays in *Invite a friend* until you choose Done or reload the page, also if it arrives after
  you left. All of this is kept only while the page is open: a reload forgets it, as before,
  and nothing new is saved in the browser (#157).

### Changed

- Yatzy keeps the dice, Throw and Score together. In Free order on a phone, a bar pinned to
  the bottom of the screen carries Throw and Score while you read the card, and the dice with
  Keep once the dice tray has scrolled away, so a whole turn needs no trip back to the top. In
  Forced order, and beside the card on a wide screen, Throw and Score sit side by side under
  the dice, and Forced marks your next row on the card. A throw or score that could not be
  confirmed is shown in that bar (otherwise under the dice) with Retry and Cancel, and nothing
  else can be done until it is settled. Dice you hold and the row you picked now stay through
  a refresh, an opened section, or another player resigning, and are dropped when the dice
  are thrown, a row is scored or the turn passes. *Resign from this table…* and *How this
  Yatzy works* are named sections under the card. Rules, scoring and banked throws are
  unchanged (#159).
- Going to another page, or back, now continues from that page for a keyboard or a screen
  reader instead of from the top of the site, and each page has its own name in the browser's
  tab and history (*Your games*, *Game table*, …). On a phone, buttons and the links in the
  top bar are taller and easier to press (#160).

- Chess and Fischer Random tables put first things first. What game it is and whose move
  comes above the board on a phone (status, both players and the whole board fit on the first
  screen) and at the top of the side column on a wide screen. Under the board comes only what
  needs you now: an unsaved move with Retry and Cancel, the offline warning, a link to send,
  and for a finished game the review buttons and Play again. Everything else has a named
  section that opens in place: **Moves (n)**, **Game** (Resign, cancelling an old invitation,
  the finished date and Delete game) and **About Fischer Random**. Opening one never disturbs
  the board: a selected piece, a move being saved and a position under review stay as they
  are. While you look at an earlier position of a finished game it is marked *Reviewing*,
  with *Back to the final position*. On a phone the move list no longer scrolls inside the
  page. One-device play has the same order (#158).

- Finished chess games are one row per friend and game type, with the tally on the row; open a
  row to see its games. Finished Yatzy tables keep their own list (#156).
- News about a declined or cancelled challenge is one line; open it to read the reason. It stays
  until you dismiss it (#156).
- A Yatzy table you resigned from, while the others play on, is listed under Waiting as one to
  watch (#156).

- Games now start only through challenges. On 2026-12-14 the owner cut over, so a browser tab
  from before v0.7.0 that was never reloaded can no longer start a game without the other
  player accepting; it is told to reload. Existing games are not affected (#133).

### Known limitations

- Your games shows at most the 200 most recently updated games, of all kinds together. With
  200 loaded the page says that lists and counts may be incomplete; older games, also ones
  still in progress, are then not listed. History and other lists keep their existing limits.
- A start or a friend invitation whose answer is late is remembered only while the page stays
  open. A reload forgets it: the challenge or link may still have been made and then shows up
  in the lists, but the page no longer asks about it. What was already kept across a reload
  before this version still is.
- Yatzy dice you marked to keep and a row you picked but did not send are lost on a reload.
  Throws already made, and the dice of the turn, are not.
- Back and Forward go between pages. Start a game and Invite a friend are views inside *Your
  games*, so Back leaves Your games; it does not close the view, and what you had typed in
  the view is gone when you come back.
- A notice about a declined challenge is one line only when the name fits; a very long name
  wraps and pushes the lists down.
- On a phone in Free order the pinned bar covers part of the card: with four players and the
  small dice showing, nine rows are readable above it on a 640 px tall screen, where the
  accepted layout specified eleven.
- Accessibility was checked by keyboard and by reading roles and names in Chromium. It was
  not tried with a screen reader, switch, voice control or magnifier, and contrast was not
  measured. This release claims no accessibility certification. Still smaller than 44 px: a
  board square on a 320 px phone, the score buttons on the Yatzy card, and links in running
  text.
- Real-phone use so far is the owner's own: the Yatzy table on an iPhone in Safari, and a
  trial of the finished result in which he saw no bugs, both on 2026-12-19. Browser tests
  run in Chromium only.
- Everything listed for v0.7.0 about identity, deletion, notices, seasons, friend links and
  the footer version still holds. The challenge cutover it mentions was made on 2026-12-14.
- In CI the local backend still fails now and then, with a cause that is not established
  (tracked under #116): two backend jobs on `main` in this sprint died with the runtime's
  "Bus error (core dumped)" and passed unchanged when repeated, and one browser journey needed
  a repeat on a pull request. Nothing like it has been observed on the live site; #116 stays
  open.

## v0.7.0 — Joining and leaving the table (2026-12-13)

Sprint 10. The release date is when this version was prepared; the `v0.7.0` tag marks the
accepted commit, published with `make release`.

### Added

- **The park follows the seasons.** Winter, spring and summer join autumn behind every page:
  the same hills, path and trees, in snow, in blossom and in full leaf. Everyone sees the
  season of the date in Oslo: winter December–February, spring March–May, summer
  June–August, autumn September–November. The date is checked when the page opens or comes
  back to the foreground, and a change of season never disturbs a game. Nothing drifts when
  the device asks for reduced motion. To look at a season, add `?season=winter` (or `spring`,
  `summer`, `autumn`) before the `#` of the address (#140).
- The footer now shows the version beside the build, for example "v0.7.0 · Build abc1234".
  The version is the last released one, so between releases a newer build carries the
  previous version. Both describe the site only; the backend is deployed separately (#139).
- **Everyone accepts before a game starts.** Starting Chess, Fischer Random or Yatzy, by name,
  by link or as a rematch, now sends a challenge. *Your games* lists *Invitations for you* with
  who invites you, the game, the Yatzy order and seats and who has accepted, and you choose
  *Accept* or *Decline*; opening a link or entering your email accepts nothing. You can decline
  without a reason, with "I don’t know this game" or "No time right now, let’s play later", or
  with a short reason of your own. Declining a table for several players cancels it for
  everyone. Challenges you sent wait under *Waiting for others*, where the host can cancel
  them, and a guest who accepted can still decline until the game starts. The game opens when
  the last player accepts (#134).
- Notices in *Your games* when a challenge you hosted or had accepted was declined or
  cancelled, with the reason, kept until you dismiss them (#134).
- *Cancel invitation…* on a game from before challenges that is still waiting for a friend:
  the game, its saved opening and its link are removed and nothing is recorded as a loss (#134).
- **Resign from a Yatzy table**, on or off your turn. You take no more turns, your recorded
  scores stay on the card marked as resigned, and the others play on. When one player is left
  the table ends and that player wins by resignation; the result then says so, compares no
  points, and gives resigned players no place. A finished table can be deleted as before (#136).
- **Delete your profile**, from your own details (your name in the top bar). The page says
  what will happen before you decide: which ongoing games you resign and who wins them,
  which challenges are cancelled and who is told, and that games you share stay with the
  other players under "Deleted player". You confirm by typing your email; leaving changes
  nothing. Afterwards you are signed out on every device, and the same email later makes a
  new player. If what would happen changes while you decide, nothing is deleted and you are
  asked again; if the answer is lost, the site says it could not be confirmed and asks the
  server about the same request instead of sending a new one. It stays undecided until the
  server confirms the deletion: a later try that is refused is called refused, with the
  earlier request still unconfirmed. If it finds itself signed out first it forgets the
  account at once and says the deletion could not be confirmed. Other players' invitations to
  your address keep working with the address removed, and a host can make a new link for a
  pending challenge (#137, #138).

### Development

- Backend for resigning from a Yatzy table: the player leaves the turn order and keeps their
  recorded scores, the others play on, and the last player left wins. A
  site that has not been reloaded never shows such a table with a wrong turn or ranking: it
  leaves it out and asks for a reload ([decision](docs/decisions/0003-yatzy-resignation.md), #135).
- Backend for challenges: every invited player accepts before a new game starts, for chess,
  Fischer Random, Yatzy tables and rematches. A guest can decline with an optional reason, the
  host can cancel, and both are told through in-app notices. A site that has
  not been reloaded still starts games as before until the owner cuts over (#133).
- Backend for cancelling a waiting game that nobody joined, by its creator (#133).
- `make cutover-challenges`: the owner's switch after which games start through challenges
  only. Until it is used, nothing changes for players (#133).
- Profile-deletion backend: the player's record stays as an anonymous one so shared games
  keep their history, with the name, email, device access, connections and pending
  invitations removed; other players' invitations to that address keep working without it
  (#137).
- Mixed versions are tested with the real v0.6.0 function and site, before and after the
  cutover, and not with an imitation (#133).
- Building the previous release's site for that check compares the dependencies it was
  released with against the installed ones without counting this project's own version
  number, which a release changes (#141).

### Known limitations

- Identity is still the prototype's: entering an email opens that player, with no proof that
  the email is yours. Typing your email to delete your profile guards against accidents, not
  against someone else who enters your email.
- Deleting a profile and resigning from a table cannot be undone. Database backups taken
  before a deletion still hold what was deleted until those backups are themselves removed.
- The owner has not yet cut over to challenges only. Until he does, a browser tab that was
  opened before this version and never reloaded can still start a game the old way, without
  the other player accepting. After the cutover such a tab is told to reload, except on *Play
  again*, where it can only say that the game server didn't answer.
- Challenge notices are shown in the app only; there is no email or push message. A challenge
  does not expire, and a friend whose tab is from before this version sees it only after a
  reload.
- Resigning from a table is for Yatzy. Chess and Fischer Random resign as before.
- The season follows the date in Oslo for everyone, wherever they are. A page left open over
  the turn of a season keeps its scene until it is reloaded or comes back to the foreground.
- The version in the footer describes the site, not the backend.
- A friend invitation link still works for whoever opens it first, and a connection can only
  be removed by deleting a profile.
- In CI the local backend had answered single requests with an error without a known cause
  (#116). Since v0.6.0 a request the local runtime refuses for a retired worker is repeated
  once in the backend tests, and no run on `main` in this sprint failed. One browser journey
  of the release's own run met such a refusal and passed when repeated. Nothing like it has
  been observed on the live site; the two earlier failures remain unexplained and #116 stays
  open.

## v0.6.0 — Invite friends before choosing a game (2026-11-22)

Sprint 9. The release date is when this version was prepared; the `v0.6.0` tag marks the
accepted commit, published with `make release`.

### Added

- **Invite a friend** on *Your games*, without choosing a game or typing their email. You get
  a link to send yourself. One link is for one friend and works for 30 days. Your friend sees
  who invites them, enters their email if they are new, and accepts. You then find each other
  under *Play with* and can start Chess, Fischer Random or Yatzy; accepting starts no game. A
  friend you haven't played yet shows as "No games together yet" (#111).
- Your waiting invitations are listed with when they were made and when they expire. A link is
  shown only when it is made, so a lost one is replaced: you get a new link for the same
  invitation, valid for 30 days, and the old link stops working. You can have 20 waiting at a
  time (#111).
- **Player details.** Your name in the top bar opens your own details, with the email you
  entered; only you see it. *Details* beside a name under *Play with* shows that player's name,
  whether you are connected by invitation and since when, and how many games you share. It
  never shows another player's email (#113).
- A game that is still waiting for the friend you invited by email now says who you invited,
  in *Games in progress* and on the game's page. Only you, the game's creator, see it, also on
  another device and for games created earlier; it goes away when someone joins (#113).

### Changed

- Opening the app from an iPhone or iPad Home Screen icon now starts on *Your games*, also for
  an icon that was added while a game was open (it used to open that same old game every
  time). Links to a game or an invitation, reloading, and coming back to a game from the
  background are unchanged. A new Home Screen icon on any phone starts on *Your games*. An
  existing Android shortcut made on a game page has to be removed and added again from *Your
  games* (#112, [launch paths](docs/launch-paths.md)).
- Game invitations by email work as before. A friend invitation has its own kind of link, and
  pasting either under *Got an invitation?* opens the right page (#111).

### Development

- Backend failures are traceable in CI: the function logs one safe line per unexpected error
  and puts its ID in the `500` answer; `make backend-errors` reads the whole runtime log after
  the backend tests and fails on any unexpected error other than the one a test makes on
  purpose (#120, first step of #116).
- Backend for inviting a friend before choosing a game: single-use friend links that expire
  after 30 days (at most 20 unused per player), a pending list with replacement, lasting
  connections that count for *Play with*, direct starts, tables and the deletion warning, and
  creator-only access to the recipient email of a pending game invitation. Nothing changes on
  the site yet; older clients get the picker exactly as before (#110).

### Known limitations

- Identity is still the prototype's: entering an email opens that player, with no proof that
  the email is yours. Your email is shown only to you, and an invited email only to the game's
  creator, but anyone who enters your email sees what you see.
- A friend invitation link works for whoever opens it first. It is not tied to an email, and
  no email is sent; you send the link yourself.
- A connection made by accepting an invitation cannot be removed, and a waiting invitation
  cannot be withdrawn, only replaced or left to expire.
- Player details open from *Play with* only, not from names on game cards or the board.
- An Android Home Screen shortcut made on a game page still opens that game until it is
  removed and added again. The iPhone change was confirmed on one iPhone; Android and
  `display: browser` on iOS 26 were not checked on a device.
- In CI the local backend has answered a single request with an error three times without a
  known cause (#116). Nothing like it has been observed on the live site, and whether it can
  happen there is not known.

## v0.5.0 — Finished game cleanup (2026-11-20)

Sprint 8. The release date is when this version was prepared; the `v0.5.0` tag marks the
accepted commit, published with `make release`.

### Added

- Delete a finished game. On a finished Chess, Fischer Random or Yatzy game, any player who
  took part can choose *Delete game…*. A confirmation names the game and says that it
  disappears for everyone, including from history and results, and can't be undone. If it is
  the last game you share with someone, it names them and says they leave *Play with* until
  you share another game. A rematch of the deleted game stays as a game of its own. Games
  still waiting or being played can't be deleted. The button appears once the backend
  supports it (#93).

### Changed

- "Local game" is now **Play on one device**, in the top bar and the lobby. The page says
  what it is: you take turns on this device, and the game is saved only in this browser, so it
  isn't one of your games with friends. Nothing else about it changes; saved games on a device
  are still there. On a narrow phone the top-bar link moves to its own line so your name stays
  readable (#82).

### Fixed

- When a friend accepted an invitation at the very moment White made the opening move, the
  move could be refused with an error about the game's seats. White is now told the game has
  changed and can make the move again; or, if the move was saved first, the friend finds it
  on joining (#100).

### Known limitations

- A deleted game cannot be brought back from the site. Any player who took part can delete
  it, for everyone; there is no private archive copy yet.
- An invitation nobody has accepted stays waiting; the inviter cannot withdraw it yet.
- A Yatzy table someone stops playing still stays in progress (as in v0.4.0), so it cannot be
  deleted either.

## v0.4.0 — Yatzy with friends (2026-11-12)

Sprint 7. The release date is when this version was prepared; the `v0.4.0` tag marks the
accepted commit, published with `make release`.

### Added

- Yatzy with friends, for two to four players. Under *Start a game*, choose Yatzy, Forced or
  Free order, and one to three people you've already played, in the order they take their
  turns; everyone is seated at once. The server throws the dice. Keep dice between throws, see
  what each row would score, and score with one explicit press. Scoring on your first or second
  throw banks extra throws for later; the table says what a throw costs and what a score banks
  before you commit. Works by keyboard and on a 320px phone with four players. A turn resumes
  on any device with the same dice, and a lost reply is retried without a second roll.
  Finished tables show the full scorecard, the places, and how a tie was settled, and are
  listed under *Yatzy results*, apart from the chess tallies (#86, PR #91).
- People who have shared a Yatzy table can start chess or Fischer Random with each other from
  *Play with* (#85, #86).

### Changed

- The top bar reads "Chess & Yatzy".
- While a new game is being created, the game choice is held until the server answers, so a
  start can't be sent twice (#86).

### Development

- Sprint 7 plan and the v0.4.0 milestone (#83, PR #88).
- Yatzy rules and saved-format proof: shared scoring, Forced/Free, banked throws, turn order
  for two to four players, ranking with the token tiebreak, and the schema change rehearsed
  over existing chess records ([decision 0002](docs/decisions/0002-yatzy-format.md); #84,
  PR #89).
- Yatzy on the server: tables for two to four previous opponents in turn order, server-rolled
  dice, throws and scores with safe retries, banked throws, finished rankings and per-table
  results kept apart from chess tallies. Seats are validated wherever a game is read, played,
  counted or continued; a chess game needs both seats once active. Additive migration
  `20261111120000_yatzy_games.sql` (#85, PR #90).
- This release (#87).

### Known limitations

- Email entry is prototype access: email ownership isn't checked.
- A Yatzy table stays in progress for everyone at it when someone stops playing: there is no
  leave, abandon, resign or "play again" for tables in this version.
- Everyone who has sat at a table with you can start a game with you directly, with no request
  to accept and no notification (a deliberate prototype choice, now reaching co-players too).
- Yatzy needs people you have already played: someone new joins through a chess invitation
  first.
- Other players see a throw on their next refresh (every few seconds), not as it happens.
- Guests take their turns in the order they were picked; to change it, unpick and pick again.
- Long names are shortened in the scorecard's column headers (the full name is in the standings).
- The lobby says "1 moves" for a single move, and its "Chess history" card holds both chess
  types.
- Rollback: the site can return to the v0.3.0 build, which never asks for Yatzy; tables then
  stay stored and hidden. The backend may go back to `1c0850a` (chess keeps working, tables
  are unavailable and untouched), never before the Fischer Random dispatcher (#53). The Yatzy
  migration and the unique-name index are forward-only.
- The first real chess game with Harald is still being played, so the v0.1.0 acceptance (#11)
  stays open.

## v0.3.0 — Play again with friends (2026-11-10)

Sprint 6. The release date is when this version was prepared; the `v0.3.0` tag marks the
accepted commit, published with `make release`.

### Added

- Start a game with someone you've played before by picking their name: no email, link or
  invitation. *Start a game* lists your previous opponents with how many games you share and
  when the last one was active; nobody is chosen until you pick someone. Choose Chess or Fischer
  Random and press *Start game*: you play White, they play Black, and it opens in both lobbies.
  *Invite someone new* keeps today's email-and-link invitation (#73, PR #79).

### Changed

- Player names are unique, ignoring case, surrounding spaces and how accented letters are
  encoded. Choosing a name someone already has says so and lets you pick another; nothing is
  created until the name is free. Existing players and names are unchanged, and an existing
  player's email still opens their own player whatever name is typed (#76, PR #77).

### Development

- `make prod-name-check`: a read-only check of the live database for player names that would
  collide, run by the owner and by `make deploy-backend` before it changes anything. Additive
  migration `20261108120000_unique_player_names.sql`, which refuses to run while names collide.
  Test players now get unique names (#76, PR #77).
- Server support for starting a game directly with someone you have played before:
  `GET /opponents` (people you have sat at a game with, by player ID and name) and
  `POST /games` with `friendPlayerId` (an active game with both seated, no invitation, safe to
  retry). No migration; old clients are unaffected (#72, PR #78).
- Sprint 6 plan and the v0.3.0 milestone (#70, PR #75); recording the v0.2.0 release (#56,
  PR #69); this release (#74).

### Known limitations

- Email entry is prototype access: email ownership isn't checked.
- Either of two players who have shared a game can start another with the other at any time,
  with no request to accept and no notification; it simply appears in both lobbies (a deliberate
  prototype choice).
- The list of previous opponents loads when the lobby opens and when you come back to the tab;
  it doesn't refresh while you keep the lobby open.
- The lobby says "1 moves" for a single move.
- The top bar reads "Chess" on every page, and the lobby's "Chess history" card holds both
  types (sectioned per type).
- Rollback: the site can return to the v0.2.0 build (it never asks for previous opponents). The
  backend should stay at `1c0850a` or later while this site is live: an older backend makes the
  picker say it couldn't load the list, though invitations keep working. The unique-name index
  is forward-only; the Fischer Random rollback limit (the #53 dispatcher) still applies.
- The first real game with Harald is still being played, so the v0.1.0 acceptance (#11)
  stays open.

## v0.2.0 — Chess and Fischer Random (2026-11-07)

Sprint 5. The release date is when this version was prepared; the `v0.2.0` tag marks the
accepted commit and is the first one published with `make release`.

### Added

- Fischer Random (Chess960) next to chess. Choose the game when inviting a friend; the server
  draws the starting arrangement, the same for both of you. Every game is labelled Chess or
  Fischer Random in your games, at the table, in the invitation and in the history, where
  tallies are kept per game. To castle in Fischer Random, select your king and use a castle
  button, which names where king and rook will end up; a king move never castles by accident.
  Review, captured pieces and "Play again" (a new start, colours swapped) work as in chess
  (#54, PR #61; #55, PR #65).
- Local Fischer Random, with its own saved game: switching between local chess and local
  Fischer Random keeps both (#55, PR #65).

### Changed

- FriendlyGames is now free software under GPL-3.0-or-later, so the site can include chessops
  (Niklas Fiekas, GPL-3.0-or-later) for Fischer Random; standard chess still uses chess.js. The
  page footer links to the source and to every licence (#55, PR #65; decision 0001).

### Development

- `make release` tags and publishes the merged release commit of `package.json`'s version as a
  GitHub release: a preflight that writes nothing, only the missing steps on a rerun, and a precise
  report after a part-way failure. It does not deploy. `make prod-status` now fails when the site
  or backend is unhealthy. Run by the owner only (#49, PR #66).
- Proof of the Chess960 rules engine and saved format: chessops for Chess960, fixtures run in
  Node, the browser, Deno and the Supabase Edge runtime, and a decision record with the licence
  and publication proposal (#52, PR #58).
- Game-type boundary: the server picks a rules adapter by each game's stored type and version,
  and clients say which types they can show (`types`). A game a client cannot show is explained
  instead of being drawn as chess (#53, PR #59).
- Fischer Random (Chess960) on the server: a fair random start saved once per game, explicit
  castling, all chess outcomes, retries, history per type and "Play again"; clients that read
  only chess never see these games. Additive migration `20261104120000_chess960_games.sql`
  (#54, PR #61).
- Backend tests run reliably in parallel: test players get random unique emails, migration
  rehearsals that change the schema run afterwards on their own, and setup failures report
  only the operation, status and error code, never credentials or tokens (#60, PR #64).
- Sprint 5 plan, game-type architecture and the v0.2.0 milestone (#51, PR #57); Claude guidance
  points at the active sprint (#62, PR #63); this release (#56).

### Known limitations

- Email entry is prototype access: email ownership isn't checked.
- The lobby says "1 moves" for a single move.
- The top bar reads "Chess" on every page, and the lobby's "Chess history" card holds both
  types (sectioned per type).
- Rollback: once Fischer Random games exist, the backend can only go back as far as the #53
  type dispatcher (it leaves unknown types out); an older backend would replay them as chess.
- The first real game with Harald is still being played, so the v0.1.0 acceptance (#11)
  stays open.

## v0.1.2 — Captured pieces at a glance (2026-11-03)

Sprint 4. The release date is when this version was prepared; the `v0.1.2` tag marks the
accepted commit.

### Added

- Each player's plate shows the pieces they have captured, "Captured by White" and
  "Captured by Black", on a light strip so both colours stand out against the wood. This
  works in shared and local games and when reviewing a finished game. Existing games show
  their captures straight away, from their saved moves (#44, PR #47).

### Development

- Sprint 4 plan and the v0.1.2 milestone (#43, PR #46).

### Known limitations

- Email entry is prototype access: email ownership isn't checked.
- The lobby says "1 moves" for a single move.
- The first real game with Harald is still being played, so the v0.1.0 acceptance (#11)
  stays open.

## v0.1.1 — Correct starts and repeatable development (2026-11-01)

Sprint 3. The release date is when this version was prepared; the `v0.1.1` tag marks the
accepted commit.

### Changed

- The player who creates a game can make the opening move before their friend joins;
  the friend finds it waiting and replies. Previously the board stayed locked until the
  friend joined, which looked as if Black moved first (#33, PR #39).

### Development

- `make` commands for local work, checks, backups, deploying the backend and production
  status; CI runs the same commands. Backups now keep only complete dumps (#32, PR #40).
- A PR check requires exactly one primary `Closes #N` for an issue with a version
  milestone (#36, PR #41).
- Versioned milestones, ordered sprints, issue/PR tracking and the human command
  contract (#31, PR #35).

### Known limitations

- Email entry is prototype access: email ownership isn't checked.
- The lobby says "1 moves" for a single move.
- The first real game with Harald is still being played, so the v0.1.0 acceptance (#11)
  stays open.

## Existing prototype baseline

The existing source version is 0.1.0. The deployed chess prototype includes shared
play, history and email entry across browsers. See the dated deployment record
for commits and evidence; this section does not invent a historical version tag
or completed first-game acceptance.
