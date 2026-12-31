# Sprint 14 — Across the table

[v0.11.0](https://github.com/Aha43/FriendlyGames/milestone/15), proposed under
[#203](https://github.com/Aha43/FriendlyGames/issues/203). The owner wants to lay an iPad
flat between two people in a pub or park and use it as their chessboard. The selected
scope is two presentation improvements to **Play on one device**, for **Chess and Fischer
Random**. The original plan merged in #207; #204 shipped as #208 (`51ffb5d`). After trying
it, the owner selected the board-markings extension below, before #205. Claude reviews
this amendment and the owner authorizes its merge before #209 starts. This amendment
changes planning documents only.

## Ordered work

| Order | Issue | Result and gate |
| --- | --- | --- |
| Plan | [#203](https://github.com/Aha43/FriendlyGames/issues/203) | This plan and acceptance criteria; Claude feasibility review, then owner merge. |
| 1 | [#204](https://github.com/Aha43/FriendlyGames/issues/204) | Opt-in Face each player, fixed board and side-facing artwork; preserve local play and shared presentation. |
| 2 | [#209](https://github.com/Aha43/FriendlyGames/issues/209) | Extend Face each player to both players’ coordinate edges and turn-facing square/move text; owner-selected after trying #204. |
| 3 | [#205](https://github.com/Aha43/FriendlyGames/issues/205) | Opt-in Board only, large complete board with essential controls and safe exit; owner real-iPad gate. |
| 4 | [#206](https://github.com/Aha43/FriendlyGames/issues/206) | Integrated qualification, owner acceptance, version/changelog preparation and later release record. |

One issue/branch/PR at a time from updated main. Claude implements/tests and stops;
Codex reviews the exact head; the owner authorizes merges and release. An implementation
PR may publish before the next is ready if the owner authorizes it. A live-build trial
requires an explicitly authorized merge; otherwise arrange a branch preview or local build
reachable by the owner's iPad. A passing Chromium run is not an iPad trial.

## Owner-selected experience

### Face each player

Two players face one another across the iPad. White pieces face the player at the bottom;
Black pieces face the player at the top. For the pieces, only Black's artwork rotates 180 degrees.
The board stays in its current standard White-bottom layout, including after a move.
Actual square names, rank/file values, hit targets and keyboard arrow directions never change.
Every moved, captured or promoted piece retains its correct identity and facing.

This is an optional presentation choice, off by default, available in both one-device
chess types. It is independent of Board only. Shared boards and replay do not gain it.
Promotion artwork follows the promoting side. After the owner's trial of #204, #209
extends the visual board markings as specified below. Promotion text, status, notices,
castle buttons and other controls still face White. Captured-piece plates keep their
existing artwork. All four promotion choices and
Cancel remain available from touch and keyboard. The Face each player toggle lives in
normal view, reachable through Exit, and is inert while the promotion dialog is open.

### Board markings — owner-selected extension (#209)

With Face each player enabled, each player gets coordinates facing their edge of the
fixed board: White-facing files at the bottom and ranks on the left; Black-facing files
at the top and ranks on the right, with Black-facing glyphs rotated 180 degrees. Every
label names the actual file/rank at that edge, without renaming squares or changing their
order. Both sets remain visible regardless of whose turn it is. Mirror the coordinate
positions, but separate the two labels sharing a corner at a8 and h1: put the Black-facing
label beside the White-facing one along the edge. They must not overlap or cover pieces;
prove legibility at 320 px rather than shrinking them into unreadable text.

Square-name touch bubbles and textual legal-target/capture-square labels face the player
whose turn the current position says it is: White upright, Black rotated 180 degrees.
Use the position's turn, not the colour of a tapped piece. The facing updates with the
turn. On Black's turn, put the square-name bubble below the touched square (towards
White's edge), not above it under Black's hand; rotate its content. Move a capture-square
label from top-right to bottom-left and rotate it. A centred legal-target label only
rotates. Never rotate the square, event target or focus indicator. Symmetric legal-target
dots, capture rings, check/last-move highlights need no rotation.

After the game ends the position still identifies the side that was to move: a touch
bubble faces that side, with no target labels. Pass the turn down as an explicit display
prop from PlayBoard; the default/off path retains today's shared-game presentation.
Tests can use touch-type pointer events on desktop and actual touch-capable Chromium
contexts on phone; neither is Safari evidence.

Coordinate copies and transient labels remain visual/aria-hidden. Accessible square
names, keyboard arrows and real square identity are unchanged. Keep labels/bubbles
legible and unclipped at tablet and 320 px sizes, without obscuring pieces or blocking
taps. #209 must keep these readable in the ordinary local view. For #205, bubbles can
extend above rank 8 on White's turn and below rank 1 on Black's turn: reserve room at both
edges or contain/reposition edge bubbles inside the visible board area without blocking
actionable squares. Resolve that expanded-view layout in #205 and test both edges; do
not defer or waive its no-clipping criterion. Off restores today's board markings. Shared games and replay are untouched.
The Face choice's lifetime and modal restriction remain as shipped. This is one extension
of the first feature, not a new presentation choice or a broader dual-facing UI. Claude
reviewed amendment head `ae99844` as feasible; the corner separation, hand-aware placement
and #205 edge allowance above settle its three follow-up findings.

### Board only

An explicit button expands the local board to the largest complete square that fits the
visible viewport, after reserving space for the exit and essential controls. Hide the
normal top bar, credits, background decoration, side panels, history and captured-piece
plates. Keep minimal turn/check/result feedback, the existing notice line (including
illegal-move and explicit-castling guidance), and a clearly named **Exit board only**
control. Do not distort the board to fill a rectangular screen: unused margins are fine.

This is an in-page view for iPad Safari. Native fullscreen is not implemented this sprint;
there are no Fullscreen API or system-fullscreen exit states to manage. No orientation
lock or wake-lock feature is selected. Browser/OS chrome may remain; maximize the usable
page viewport rather than promise control of the entire physical display.

Promotion, legal-move feedback and explicit castling remain usable in Board only. In
particular Fischer Random must retain its existing unambiguous castling controls even
when the king moves zero or one square. Reserve a fixed control strip in Fischer Random,
even while no king is selected, so showing the castle buttons does not shrink or shift
the board under a finger. Keep board geometry stable when ordinary notices or castle
controls appear; reducing its size throughout is preferable to a sudden reflow. Show the
finished result and let the player exit; never silently start over. New game, game-type choice and
full history can remain in normal view, reachable through Exit. During a modal promotion,
the visible exit and all other outside controls are inert until promotion is chosen or
cancelled; Cancel is always reachable inside the dialog. Exiting never selects a piece.

## Planning defaults for Claude to review

- Both choices are opt-in and live in local-page memory, separate from game records. No
  new storage format or preference persistence. Reload restores the saved game in normal
  presentation. Navigating to another game type starts its normal view; changing either
  display choice or starting a new game in the same view preserves the other choice.
- Enter/exit Board only by its buttons preserves position, ordered history and selected
  square. The modal promotion makes Enter, Exit and the Face each player toggle inert;
  choose or cancel promotion before using them. An open promotion survives resize and
  device rotation. Do not remount the stateful board/table to change layout. Existing saves
  keep working separately for Chess and Fischer Random; moves use the current save path.
- Entry moves focus deliberately into the expanded view (exit or board). Hidden normal
  content cannot retain keyboard focus. Exit restores a visible control without moving a
  piece. Escape performs exactly one step per press: cancel promotion, else clear the
  current selection, else exit Board only. Consume the handled key so it cannot also exit
  through a parent handler. Selection preservation applies to the Exit button; keyboard
  Escape deliberately clears selection first. No focus trap that prevents leaving.
- Exit is visible, plainly named and at least 44 px high/wide. Fit the board and controls
  within the dynamic visible viewport, respecting safe areas and toolbar changes. Nothing
  is cropped, horizontally scrollable or hidden by browser chrome; controls never cover
  a square the player needs. At small sizes prioritize operability over a literal board
  filling every pixel. Check reduced motion, readable focus and existing keyboard names.
- Remove any shell/layout changes whenever local Board only is exited or its page is
  replaced/unmounted, including navigation or external app/session events that replace
  the page. Do not rely only on the Exit button; later routes get the usual app shell.
- Local play remains immediate. Shared chess's five-second Undo and its setting do not
  migrate into local play. No new local takeback feature, player accounts, network game,
  voice statements, clocks, AI, automatic board flipping or game rule changes.

Claude should challenge an infeasible interaction or scope change in the plan review,
not improvise a new product decision in implementation. A compact sketch/screenshots in
#205 are sufficient; no separate design-project issue is planned.

## Clarifications after Claude review

Claude reviewed plan head `f7b0a94` against `main@cd1916e` and found no feasibility blocker.
The promotion-modal restriction, one-step Escape order, essential notice line and fixed
Fischer Random castling strip above settle its four findings. Also accepted: White-facing
text, ordinary captured plates, Face toggle in normal view, no native fullscreen, and
cleanup when a page is replaced. These clarified the original criteria rather than add a
third feature. The earlier White-facing-board-text default was superseded only for the
board markings by the owner's later #209 decision; other text remains White-facing. A branch preview can support the iPad trial without a merge; its local
saves belong to that preview origin and are separate from the live site's saves. Record
which origin/build was tried. CI tablet viewports remain Chromium, not Safari evidence.

## As built in #204

This records the first shipped artwork-only step; #209 extends its White-facing markings
rather than changing what was shipped or reopening #204.

- The choice is a checkbox, **Face each player**, in the one-device page's panel beside or
  below the board. Its state lives in `LocalPage` (React state only): `App` keys that page
  by game type, so a reload or the other type starts ordinary, and *New game*, which only
  remounts the board, keeps it. Nothing is written to local or session storage for it.
- It travels as one display prop, `facePlayers`, from `LocalPage` through `ChessTable` and
  `PlayBoard` to `ChessBoard` and `PromotionPicker`. With it, a Black piece's image gets the
  class `piece-turned` (`transform: rotate(180deg)`). No square, label, handler, rule or
  record is involved, and no component is remounted by a change. The default is off, so the
  shared game page, which passes nothing, is unchanged.
- The promotion dialog is unchanged apart from the artwork: it stays modal, so the choice
  cannot be changed while it is open. Captured-piece plates, coordinates, the square-name
  bubble, target labels, castle buttons and all words face White.
- Checked on the actual routes in Chromium (desktop and Pixel 7 projects, plus 820×1180,
  1180×820 and 320×640 viewports): computed transforms, unchanged square and piece
  positions, moves and captures by both colours, promotion by both sides with Cancel by key
  and button, standard castling by both sides, Fischer Random castle controls for both
  sides, selection kept across a change, keyboard directions, saves and separate histories.
  **Not checked:** Safari, any real tablet, and a screen reader.

## As built in #209

- `PlayBoard` passes the position's turn to `ChessBoard` as a display prop, `turn`, beside
  `facePlayers`. Without `facePlayers` it has no effect, so shared boards are unchanged.
- **Coordinates.** With `facePlayers`, the top row's squares also carry their file letter
  and the right-hand file's squares their rank number (`coord-far`, turned 180°, still
  `aria-hidden`). They are a point mirror of the near labels: far files top-left, far ranks
  bottom-right. In a8 and h1, where that is the near label's own corner, the far label has
  `coord-beside` and sits further along the edge, past the near label. Same size and
  colour as the near labels; nothing was shrunk.
- **Legibility over pieces (review of `cf44f72`, P2).** Black's turned back rank has its
  bases along the top edge, exactly where the far file letters are, and at 320px the bare
  letters were hard to read there. With the choice on, the board has the class
  `board-facing` and every coordinate label, near and far, gets a small light plate
  (94% opaque paper colour, hairline edge) drawn above the artwork: the same dark letter on
  the same ground over a piece as over an empty square. Both sets get it so neither player
  reads worse. Without the choice the labels have no plate, as before.
- **Names on legal squares.** On Black's turn the label gets `label-turned`: the centred one
  turns in place; a capture square's moves from the top-right to the bottom-left corner and
  turns. **The touch bubble** gets `square-name-turned`: drawn 6px below the touched square
  instead of above it, turned. Both follow the turn at render, not the touched piece.
- No square, handler, focus ring, highlight, rule or record changed.
- Checked in Chromium on the actual routes, both types and both turns, at the desktop and
  Pixel 7 projects and at 820×1180, 1180×820 and 320×640: every coordinate's text, square,
  facing and corner; all 32 inside their squares, at least 10.5px, none overlapping
  another, each on a plate at least 90% solid with contrast of at least 7:1 even over a
  black piece, drawn above the artwork, in the occupied starting position (24 of the 32
  labels lie on a piece there); label and bubble facing, side and position; bubbles on screen at a8, h8, a1 and
  h1; selection kept across the choice; taps and keys landing on the same squares; saves.
- **Limits.** A label's plate covers the corner of a piece standing on its square: under a
  fifth of the square each, measured; a8 and h1 carry two. At 320px that hides part of a
  back-rank piece's base or top; the pieces stay recognisable in the screenshots, which is
  a judgement by eye, not a measurement. A bubble for rank 1 on Black's turn extends below the board, over
  White's plate, the mirror of rank 8 on White's turn; #205 must keep both visible in
  Board only. **Not checked:** Safari, a real tablet, a real finger, a screen reader.

## Code boundary and evidence

At released v0.10.0, LocalPage selects the rules and renders ChessTable, which owns the
record and saves. PlayBoard owns selection/promotion/castling and is shared with network
play; ChessBoard owns artwork, hit targets and keyboard navigation. App owns the global
shell. Prefer explicit local presentation props/state through this boundary, with current
behaviour as the default, rather than globally rotating pieces or hiding every app route.
No implementation strategy may change the rules, save records, full move history or API.

Each feature PR exercises its claimed path through actual local routes. Cover both
colours, both game types, legal moves, capture, promotion/Cancel and castling, with ordinary
and facing pieces. #209 adds observed coordinates/transforms and touch/target text on
both turns, turn changes, selection retained across toggling, saves and ordinary/shared
defaults. Board-only tests retain the #209 markings and cover entering/exiting, selection and promotion
preservation, modal inertness, reload/save recovery, resize/rotation, one-step keyboard
focus/Escape handling and navigation back to the normal shell. Check that castle controls
appearing do not shift board squares, and that notices remain visible. A visual snapshot
alone cannot prove a move or save survived.
Inspect tablet portrait/landscape, desktop and 320 px; include screenshots. Check that
shared boards, Undo, statements and other games are unaffected by shell/CSS changes.

Existing check/backend/migration/browser and released-site checks remain intact on real
Supabase CI. Stand-in results are supplementary and disclosed. Do not weaken assertions
or add retries to make the new presentation pass; #116 remains separate. No production
players or shared games are written by routine qualification.

## Acceptance, release and deployment

The owner tries the combined view on a real iPad laid flat, in Safari: both sides' pieces
and edge coordinates, square/target labels facing the player on turn, a move by each side, enter/exit, portrait/landscape and moving toolbar, promotion, explicit
Fischer Random castling, and reload resuming the same game. Record actual device, browser,
build and observations, and leave untried cases explicit. This is the device gate for #205
and release acceptance. A failed trial returns to implementation/review or to the owner
for a documented scope decision; a code approval alone does not satisfy it.

#206 prepares 0.11.0 only after integrated evidence and owner acceptance of any remaining
limits. Keep user-visible implementation entries under Unreleased until that release PR.
The owner authorizes its merge and runs make release; then a reviewed docs-only record
captures the tag/release and actual live commits. Do not close milestones or #11/#116 by
inference. Maxi Yatzy and other backlog work remain outside this sprint.

This sprint is site-only: no backend deploy or migration is expected. Frontend merges
auto-publish. Current released baseline is v0.10.0 at tag 5d6640d; the backend was last
reported at 1b03274. Re-read actual live state when qualifying rather than infer it from
local HEAD. Rollback republishes a previous site build, with existing local save records
unchanged; no backend rollback is required. No tag, release or production change is made
by this planning PR.
