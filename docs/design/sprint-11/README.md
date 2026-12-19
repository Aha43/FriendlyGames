# Sprint 11 layouts and specification (#155)

Proposed layouts for [Sprint 11](../../sprint-11.md), v0.8.0 — Less scrolling, easier play.
**Status: accepted.** Codex approved the layouts at `71075fb` and the owner accepted them on
2026-12-14; they were merged as `6e137f2`. The issues build from this document in order:
#156 (Your games) first. One gate is still open and belongs to #159: the pinned Yatzy bar has to
be tried in Safari on a real phone before #159 is accepted (section 8). Nothing here is
application code.

- [`prototype.html`](prototype.html) is one self-contained page: open it in a browser. A dark
  bar at the top switches screen and state. It uses invented data and sends nothing anywhere.
- [`img/`](img) holds before/after sheets at desktop (1366 px) and phone (320 × 640 px).
- This document is the specification #156–#160 and #163 build from once it is accepted.

What the prototype is and is not:

- Its first style block is a snapshot of `src/index.css` at `5fb9704`, and the park, footer and
  chess board were captured from the app at that commit, so sizes and colours are the app's.
  The board is a fixed picture of the start position; pieces do not move.
- Tabs, Show more, the start and invite views, keeping dice, throwing, picking a row and
  scoring work, so the three tasks can be tried by hand. Dice are random in the browser.
- "Today" pictures and numbers come from the current site (`5fb9704`) against a local stand-in
  backend with a disposable busy account: 40-character names, 5 games on the player's turn,
  4 on someone else's, 2 challenges to answer, 5 waiting for others, a notice with a long
  reason, about 20 finished chess games, 2 finished tables and a four-player Free table.
- Address options: `?screen=lobby|start|invite|chess|yatzy`, `&state=…` (the State list),
  `&tab=needs|waiting|finished`, `&bare=1` to hide the prototype bar.

## 1. What hurts today (measured)

Distance from the top of the page, in CSS pixels. A phone screen here is 640 px tall.

| Today, busy account | Phone 320 px | Desktop 1366 px |
| --- | --- | --- |
| Your games: page height | 8170 (12.8 screens) | 6334 |
| Games in progress (where "your move" is) | 2422 | 1707 |
| Start a game | 6069 | 4888 |
| Invite a friend | 7157 | 5599 |
| Chess history / Yatzy results | 3227 / 5821 | 2477 / 4677 |
| Chess: status line | 598, under the board | 106, beside it |
| Yatzy: dice / scorecard start / page height | 197 / 436 / 1606 | side by side |

Three things follow from this:

- **Your games** is one long page in a fixed order: challenges, games, history, start, invite.
  What needs the player is under everything that waits for others, and starting a game is at
  the bottom.
- **Chess** is already close. The board fits a phone screen; the status sits under it.
- **Yatzy** already pins its Score bar to the bottom of the screen (it is not under the card,
  as the planning review assumed). What is lost is the dice: with the lower half of the card on
  screen they are out of sight, and throwing again means scrolling about 1000 px up and back.

## 2. The three tasks, before and after

| Task | Today (phone) | Proposed (phone) |
| --- | --- | --- |
| Return to my own turn | Scroll 2422 px past challenges to the game list. | First own-turn game at 452 px: on the first screen, under the default tab. |
| Pick friends and a game, send a challenge | Scroll 6069 px to the form at the bottom. | **Start a game** at 148 px opens a view with only that form. One downward pass: game, who, send. |
| Roll and score (Free) | Dice and Throw at the top; reading the lower rows hides the dice; back up to throw. | Layout A: dice, Throw and Score stay on screen while the card scrolls. 11 card rows are readable above them at 640 px. |

Desktop: Start a game at 87 px, first own-turn game at 348 px; the page is 1367 px for the
same kind of account.

## 3. Your games

![Your games on a phone](img/your-games-phone.png)

One card, top to bottom:

1. **Heading and actions.** "Your games", then **Start a game** (primary) and **Invite a
   friend** side by side, always visible, outside the tabs. Under them a text link, **Got an
   invitation link?**, which opens the invite view at its paste field.
2. **Unconfirmed request strip** (only when there is one; section 6).
3. **Load problems** (only when there are any; "Counts" below).
4. **Notices**, above the tabs so they show on every tab. One line each ("William declined
   your Chess challenge"), **Read** to open the reason, **Dismiss** as today. Nothing but
   Dismiss dismisses one.
5. **Tabs**: Needs you, Waiting, Finished, each with its count.
6. **The selected tab's lists.**

### Membership

Every record is in exactly one tab, decided from data the client already has.

| Record | Tab | Rule |
| --- | --- | --- |
| Game where it is my turn | Needs you | `turn === yourSeat`, not finished, and I have not resigned |
| Legacy waiting chess game, nobody joined, my move open | Needs you | `status === 'waiting'` and `turn === yourSeat` |
| Challenge waiting for my answer | Needs you | the server's `incoming` list; includes rematch challenges to me |
| Game where it is someone else's turn | Waiting | not finished, not my turn |
| Legacy waiting game, my move already made | Waiting | `status === 'waiting'`, `turn !== yourSeat` |
| Yatzy table I resigned from, still going | Waiting | marked "You resigned · watch"; it is never my turn |
| Challenge I sent, or accepted and others have not | Waiting | the server's `outgoing` list |
| Finished chess-family game | Finished | from `/history`, under its friend and game type |
| Finished Yatzy table | Finished | from `/history` tables |

A rematch challenge to me is in Needs you while the game it comes from is in Finished. They
are different records. One challenge has one role for the player, so none is listed twice.

Order inside **Needs you**: "Your turn" first, then "Challenges to answer". Returning to a
turn is the more frequent task and a game row is a third the height of a challenge card.
Inside **Waiting**: "Their turn", then "Challenges waiting for others". Lists keep the order
the server gives.

### Counts

- The unit is one game or one challenge. Needs you and Waiting count both kinds; Finished
  counts finished chess-family games plus Yatzy tables, each once, not the friend rows.
- The count is in the tab's accessible name with its unit: "Needs you, 9 games and
  challenges".
- **Not known yet** (first load, or the backend's contract not answered, so challenges are
  not asked for yet): the count shows "…", never 0.
- **One source failed** on first load: the count of what did load with a plus ("7+"), a
  banner naming what is missing with **Try again**, and a line in the tab saying there may be
  more. After a first success, a failed refresh keeps what was shown, as today.
- **200 games returned**: a standing note that these are the 200 most recently active games
  and older ones, also ones still going, may be missing from lists and counts. The server
  cuts at 200 before it leaves out games it cannot read, so the note appears from 200 and
  the wording stays "may". This concerns Needs you and Waiting. Finished comes from another
  request: chess history has no cap, finished tables have their own cap of 200.

![Your games: states](img/your-games-states-phone.png)

### Bounded lists

- Game lists show 5, challenge lists 3, friends in Finished 6; **Show n more** reveals the
  rest of that list in place (10 at a time when more than 10 remain). No inner scrolling.
- **Finished** shows one row per friend and game type with its tally; opening a row shows
  its games. Yatzy tables are a separate list. Replay, rematch and delete stay on the game's
  page, where they are today; no new list buttons, and no Yatzy rematch.

### Empty, loading and new player

- New player: "Nothing needs you. You have no games yet: Invite a friend to connect, then
  Start a game." Both actions are right above it.
- Loading: counts "…", and "Loading your games…" in the tab.
- An empty tab says what it is for; it never looks like a failure.

## 4. Tabs, views and navigation state

- **Not in the address.** The selected tab, which lists are expanded, and whether a start or
  invite view is open live in memory at app level, outside the lobby component. No hash,
  query or storage. `useStillHere` therefore keeps working unchanged: a tab switch is not
  leaving the page.
- **Fresh visit**: Needs you. A reload or a Home Screen launch is a fresh visit.
- **Returning from a table** in the same page session restores the selected tab and expanded
  lists. It does not reopen a start or invite view; an unconfirmed request shows its strip.
- **Refresh** (every 15 s and on return to the foreground) updates lists and counts and never
  changes the selected tab or moves focus. If the focused item leaves the list, focus goes to
  that list's heading.
- **All three tab panels stay in the page** and the inactive ones are hidden, so a half-typed
  decline reason, an open confirmation and a "couldn't confirm" message survive a tab switch.
  The same holds for the lists while a start or invite view is open.
- **Start and invite open in place of the lists**, as a view with its own heading and a
  **← Your games** button, not as a dialog: the forms are long on a phone and a dialog would
  scroll inside the page.
- **Back** follows real pages only. With a view open, Back leaves Your games for the page
  before it; it does not close the view. Nothing is lost (section 6), and coming back shows
  the lists. This is the accepted cost of keeping views out of the address.
- **Keyboard and focus.** Tabs are a tablist: Left/Right move and select, Home/End go to the
  ends, one tab stop. Opening a view moves focus to its heading; closing returns it to the
  button that opened it. Escape closes a view unless a request is being sent.
- **Polling continues** while a view is open.

### As built in #160

#160 went through the views together and changed only what did not hold across them.

- **Going to another page moves focus to the page's content.** A link, Back or Forward used to
  leave focus on nothing, so the next Tab began at the top of the document. Now the `main`
  region takes focus (it has no ring: it is a place to continue from, not a control), unless
  the new page has already put focus on something of its own. Opening the app moves nothing.
  A tab, a focus view or a section of a table is not a page and is untouched: each keeps the
  focus rule it had. A page is whatever replaces the content: each table, each invitation or
  challenge link (told apart by its token, which is compared and never shown), and each of the
  two one-device boards.
- **Each page has a name in the browser**: *Your games*, *Game table*, *Play on one device*,
  *Invitation*, *Friend invitation*, *Challenge*, each followed by "· FriendlyGames". So Back
  and Forward, the history list and a screen reader say where they lead. The name never holds
  a player, a game or anything from a link.
- **Things to press on a phone are 44 px tall**: buttons, the links and the name in the top
  bar, *Got an invitation link?*, the one-device board switch and *← Your games*. Moves in the
  move list are 28 px. Below 960 px wide only; nothing changes on a wide screen but the moves.
- **Checked and left as they were**: tabs (one Tab stop, arrows, Home and End, the count in
  words in the name, selection shown by the tab's raised, bordered shape as well as colour); focus views and
  confirmations (labelled, Escape, focus back to the opener); a question left open in one tab
  is still open, unanswered, after looking at another; Back from a table shows the tab it was
  opened from, and opening the app again shows Needs you; Back and Forward never answer,
  dismiss or resend; tab and panel state stays out of the address, so the late-answer guards
  (`useStillHere`) do not see a tab or a panel as leaving.
- **Measured at 320 px and 1366 px** over Your games (three tabs), Start a game (both
  families), Invite a friend, Your details, a chess table (running, finished, Fischer Random),
  a Yatzy table for four, one-device play, and a challenge and a friend link: no sideways
  scrolling, nothing that scrolls inside the page, and with reduced motion asked for, nothing
  moving.

**Limits of this pass. It is not an accessibility certification.**

- Checked in Chromium only, by keyboard and by reading roles and names from the page. **Not
  tried with a screen reader** (VoiceOver, NVDA, TalkBack), and not with a switch, voice
  control or screen magnifier. Contrast was not measured.
- The only real phone is the owner's iPhone in Safari on 2026-12-19, for the Yatzy table,
  with the result "looks good". Home Screen entry was not tried on a device in this pass;
  its rule (start at Needs you) is checked in the browser tests.
- Smaller than 44 px and left so: a square of the board at 320 px (33 px; the board is as wide
  as the phone allows), a row's score button on the Yatzy card (28 × 29 px, the accepted
  layout), radio buttons (their whole card is the target), and links inside running text.
- Back does not close a focus view, a draft in a view does not survive leaving the page, and
  recovery is memory-only until reload: the limits in section 11, unchanged.

## 5. Start a game and Invite a friend

![Start and invite on a phone](img/start-invite-phone.png)

### Start a game, step one (#157)

Today's three choices, each as a card with its player count and one line: Chess (2 players),
Fischer Random (2 players), Yatzy (2 to 4 players). Then **Who**:

- Chess and Fischer Random: the Play with list, no default, **Details** per friend, **Show
  all**, and "Someone new, by a link you send" with the email field and its privacy note.
- Yatzy: Forced or Free, then 1 to 3 friends in playing order with "Plays second/third/fourth".
- A summary line says what will be sent and who has to accept; then one Send button.
- After sending: a confirmation naming the Waiting tab, **Back to Your games** and **Start
  another**. A link challenge shows its link here, as today, and again under Waiting.
- **Play on one device** is named at the bottom as a separate thing; its routes and saves are
  untouched.

### Start a game, step two (#163)

**Game**: Chess or Yatzy. Then **Variant** (Standard, Fischer Random) or **Order** (Forced,
Free). Then Who, as above. Stored and sent values stay `chess`, `chess960`, `yatzy` and the
mode. No Maxi and no placeholder for a future game. A third family adds a card, not a tab.

### Invite a friend

The current text and button; the new link when one was just made; "Waiting to be accepted
(n of 20)" with **Replace link…**; and **Got an invitation link?** with the paste field.
A new link stays in this view across close and reopen until the page is reloaded
(section 6); the view says so.

## 6. Unanswered requests: the coordinator

One small in-memory module at app level owns every start and friend-invitation request. The
views only show its state.

- **Scope.** One record for a start and one for a friend invitation, each stamped with the
  player it belongs to. Cleared on sign-out, identity change and profile deletion. A reply
  that arrives for another player than the current one is dropped.
- **It sends.** A view asks the coordinator to send; the coordinator makes the call and
  receives the answer. The answer therefore arrives whether or not the view still exists:
  after Close, after Back, after opening a table.
- **A start record** holds the full intent (game, variant or mode, opponent or email, or the
  ordered guests), its request ID, and its state: sending, unconfirmed, or done.
- **Sending.** The form is held, the view's close button is held, and a second send is
  refused. Back still works and loses nothing.
- **Unconfirmed** (no answer or a server error). The lobby shows a strip, "Your Chess
  challenge to Harald couldn't be confirmed", with **Open it**. The view opens prefilled with
  that exact intent, locked, with **Try again** (same request ID) and **Discard…**.
- **One at a time.** To start something different the player first tries again or discards.
  Discard asks once and says the plain truth: it may still have been sent; if so it is under
  Waiting and can be cancelled there; discarding only stops this view from trying again.
- **Same intent, same ID; changed intent, new ID**, as today. Chess: type and target. Yatzy:
  mode and the guests in order.
- **Friend invitation.** The same for its one request. The link returned is kept in the
  record, so it is shown when the view is reopened and when the reply arrives after the view
  was closed.
- **Reload forgets all of this**, as today. What already survives a reload still does:
  challenge links saved in the browser, and pending friend invitations with Replace. No email
  or token is newly stored.
- **Late replies never navigate** unless the view that asked is still open and the player is
  still on that page (the existing rule).

### As built in #157

- An unanswered or still-travelling start is **read back** (game, order, players in turn
  order, or who it is with) instead of shown as a disabled form: disabled controls cannot be
  reached by keyboard or read reliably, and the list of friends may not have loaded. After
  **Discard…** the form comes back filled in as it was, ready to change.
- The strip on the lists covers every state the player has not seen the end of, not only
  unconfirmed: still sending (after Back and return), refused, and done while they were
  elsewhere (sent, started, or a link ready). It disappears once its view has shown it.
- The friend invitation has the same strip for an unanswered creation or replacement and for
  a new link not yet looked at. Its "discard" is **Stop trying**, with one line saying where
  the invitation is if it was made after all.
- While a friend invitation is being made or replaced its view is held too, like a start.

## 7. Chess and Fischer Random

![Chess on a phone](img/chess-phone.png)

- **Phone order**: status ("Chess · Your move"), opponent's plate, board, own plate, then the
  primary area, then closed disclosures. Status, both plates and the board are on the first
  screen (ends at 602 px of 640). The board keeps its size.
- **Wide screen**: board on the left as today; on the right the status, then the primary
  area, then the disclosures, Moves open.
- **Primary area**, always visible, never inside a disclosure: the offline banner, an
  unconfirmed move with Retry and Cancel, Fischer Random's castle buttons, a legacy waiting
  game's invitation link, and for a finished game the review controls and Play again.
- **Disclosures**: **Moves (n)**; **Game** (Resign… while playing; invited email and Cancel
  invitation… for a legacy waiting game; finished date and Delete this game… when finished);
  **About Fischer Random**. Confirmations, warnings and permissions are unchanged.
- **The board stays mounted** when a disclosure opens, so a selected piece and a move being
  sent are kept. Promotion stays where it is today.
- **Review** is for finished shared games and existing local review; no live review is added.
  While a position other than the last is shown, a "Reviewing" mark says so beside the
  position, with **Back to the final position**.
- One-device play keeps its page; it takes the same order and disclosures.

### As built in #158

- The sections are native disclosures with their name as a heading: **Moves (n)** counts
  single moves (plies), as the lists do. Moves starts open on a wide screen and for a
  finished game, closed under the board on a phone; Game and About Fischer Random start
  closed. After that they are the player's: an update of the table never opens or closes one.
- The deletion button keeps its existing label, **Delete game…**.
- A notice from the board ("That move isn't allowed", the castle hint) is the first line under
  the board, in the primary area, so it never moves the board.
- Below the wide layout the move list grows with the page instead of scrolling inside it.
- One-device play: the head carries the page's name, the Chess / Fischer Random switch and
  whose move; the sentence saying what one-device play is, and New game with its question,
  are the primary area. It has Moves and, for Fischer Random, the rules; there is no Game
  section because there is nothing to manage.

## 8. Yatzy

![Free mode on a phone: today, A and B](img/yatzy-free-phone.png)

### Free mode on a phone: the choice

**A. Pinned turn bar (recommended).** The top of the page is as today. The bar pinned to the
bottom of the screen, which today holds only Score, becomes the turn bar: when the dice tray
has scrolled out of sight it shows five small dice with Keep, and always **Throw again** and
**Score n** with the chosen row named under them. The card scrolls above it.

- Measured at 320 × 640: the bar is 142 px with dice; 11 card rows are fully readable above
  it. Dice in the bar are 44 px touch targets.
- The whole turn (keep, throw, read every row, pick, score) needs no scroll back to the top.
- On screens under 520 px tall the bar is not pinned and sits under the card. On wide screens
  nothing is pinned: dice and both buttons are in the left column, the card on the right.
- **An unconfirmed throw or score lives in the bar.** While one is unconfirmed the bar turns
  into the outcome: what could not be confirmed, **Retry** and **Cancel**. Its dice are shown
  and cannot be changed, and Throw and Score are gone. Keep, pick-a-row and every other new
  action on the page is disabled until it is resolved. The recovery controls therefore stay
  on screen wherever the card is scrolled. Where no bar is pinned (wide screens, screens
  under 520 px tall, Forced mode) the same outcome and controls sit directly under the dice.
- **Gate for #159: a trial in Safari on a real phone.** #159 is not accepted until the owner
  has tried the pinned bar there: that it stays put under Safari's moving toolbar, and that it
  never hides a focused control (the page keeps scroll padding of the bar's height).
- **If A fails the phone trial, #159 stops.** It returns to Codex and the owner with a
  revised design for approval. B is not a fallback and is not implemented in its place.

**B. Compact top, card directly below (shown for comparison, not proposed).** The status, dice
and Throw are tightened, about 40 px shorter than today, and the card follows. The Score bar
stays pinned as today. The dice still leave the screen in the lower half of the card, so the
repeated travel remains for throwing again. B does not meet #159.

Neither puts all 15 rows beside the dice, and neither shrinks the card or its numbers.

### Forced mode, watching, and wide screens

![Yatzy: other states, with A's unconfirmed throw](img/yatzy-other-phone.png)

- **Forced**: one row is possible, so **Throw** and **Score n in Row** sit side by side under
  the dice and the next row is marked on the card. No bar is needed.
- **Watching**: the dice show what the player to move has, with no controls; the card below.
- **Primary area**: the offline banner sits under the dice, never in a disclosure. An
  unconfirmed throw or score is shown under the dice too, except where the turn bar is
  pinned: there it is in the bar (above), so it cannot scroll away.
- **Disclosures** under the card: **Table** (Resign from this table…) and **How this Yatzy
  works**. Results, resigned markers, standings and finished deletion are unchanged.

### Which local choices survive

Kept dice not yet thrown and the picked row belong to one moment of one turn. That moment is:
the seat to play, how many rows that seat has filled, the throw number, and the five dice.

- While all four are the same, the choices stay: across opening a disclosure, a refresh, and
  a revision that only records someone else's resignation.
- When any of them changes, the choices are dropped: a new throw, a score, another player's
  turn. A picked row is also dropped if it is no longer open.
- Seat and throw number alone would repeat in a later round; the filled-row count and the
  dice tell the rounds apart.
- A reload restores what the server holds (throws, dice, the dice kept for the last throw).
  Choices not yet sent are lost; nothing new is stored.

### As built in #159

- Exactly one Throw and one Score exist at a time; the page chooses where from the screen:
  **inline** under the dice (Forced everywhere; Free on a wide screen), the **pinned bar**
  (Free below 960 px wide and at least 520 px tall), or, on a lower screen, Throw under the
  dice and Score under the card, unpinned. With the bar pinned there is no Throw under the
  dice, as in the prototype; before the first throw of a turn there is no bar and *Throw the
  dice* is under the dice.
- The bar's buttons say "Throw all five" / "Keep 2, throw 3" and "Score 15" with the row under
  it; their names for assistive technology are the usual full ones ("Throw all five again",
  "Score 15 in Fives"). What another throw costs, and why one cannot be made, is said in the bar.
- Measured at 320 × 640 the bar is about 110 px without dice and 175 px with them (the
  prototype had 142 px): the note under the buttons is allowed to wrap instead of being cut.
- At the very end of the page the bar rests in its place under the card, above the sections.
- The moment a choice belongs to is, as specified, the seat to play, that seat's filled rows,
  the throw number and the five dice.
- An unconfirmed resignation, and any unconfirmed action while no bar is pinned, is under the
  dice. The offline warning and "the table changed first" are under the dice too.
- The finished date and *Delete game…* stay outside the sections, unchanged.
- **The trial in Safari on a real phone: done by the owner on 2026-12-19, on an iPhone, with
  the result "looks good".** That accepted layout A for #159. It is the owner's look at the
  page in use; no list of cases was worked through, and nothing here claims more than that.

## 9. Desktop

![Your games and start on a wide screen](img/your-games-desktop.png)
![Tables on a wide screen](img/tables-desktop.png)

Your games keeps its single column. The tables keep two columns. Nothing is pinned.

## 10. What the owner is asked to accept

1. Yatzy Free on a phone: **A** (pinned turn bar), including its unconfirmed state. If the
   phone trial in #159 shows A is not comfortable, the work stops and a revised design comes
   back for approval; B is not built instead.
2. Needs you lists "Your turn" before "Challenges to answer".
3. Notices are one line each with Read and Dismiss, above the tabs.
4. Finished shows one row per friend and game, opened to see its games; the count is games.
5. Start and Invite open in place of the lists, and Back leaves Your games.
6. One unconfirmed start at a time: Try again or Discard before starting something else.
7. Chess on a phone: status above the board, Moves closed until opened.

## 11. Feasibility notes and limits

- **Frontend only.** Every rule above uses fields the current responses carry. No server
  change, migration or new stored value.
- **Where the work lands.** #156: the lobby's lists and a small app-level view state.
  #157: the coordinator, and the two forms moved into views that read it. #163: a catalogue
  over the existing registry. #158 and #159: page order and CSS, the primary area, and for
  Yatzy the turn bar and the validity key.
- **Tests.** Headings change ("Games in progress" is in 17 places across 10 browser specs and
  in the shared lobby fixtures). They move to the new names without loosening what they check.
- **Not verified here.** The prototype was checked for sideways overflow (none at 320 px or
  1366 px in any state) and by eye. It was not tried with a screen reader, on a real phone,
  or in Safari; those belong to the implementation issues and #161.
- **Known limits that stay**: the 200-game cap; memory-only recovery until reload; unsent
  Yatzy choices lost on reload; Back does not close a view.
