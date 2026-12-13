# Third-party code and artwork

Record every external asset here before it is merged: what it is, where it came
from, who made it, the license it is used under and what that license requires.

## Chess rules — chess.js

| | |
|---|---|
| Package | [`chess.js`](https://github.com/jhlywa/chess.js) 1.4.0 (npm, pinned exactly), no runtime dependencies |
| Author | Jeff Hlywa |
| License | BSD-2-Clause (`node_modules/chess.js/LICENSE`) |
| Obligations | Keep the copyright notice with source; reproduce it with binary distributions |
| How we comply | Copy of the license in [`public/licenses/chess.js.txt`](../public/licenses/chess.js.txt), shipped with every build and linked from the page footer. Refresh it when upgrading chess.js |
| Used for | Move legality, check/checkmate and draw detection in `supabase/functions/_shared/chess/game.ts`, in the browser and in the `game-api` Edge Function |

## Fischer Random rules — chessops

| | |
|---|---|
| Package | [`chessops`](https://github.com/niklasf/chessops) 0.15.1 (npm, pinned exactly) |
| Author | Niklas Fiekas |
| License | GPL-3.0-or-later (`node_modules/chessops/LICENSE.txt`) |
| Used for | Fischer Random (Chess960) rules in `supabase/functions/_shared/chess960/rules.ts`: on the server (`game-api`, #54) and, since #55, in the browser build (`src/games/chess960.ts`). Standard chess still uses chess.js. See [decision 0001](decisions/0001-chess960-engine.md) |
| Obligations | Conveying it in the browser build requires FriendlyGames to be licensed compatibly and its corresponding source offered, with the licence text |
| How we comply | FriendlyGames is GPL-3.0-or-later ([`LICENSE`](../LICENSE)); the source is the public repository, linked from the page footer; the licence text ships as [`public/licenses/chessops.txt`](../public/licenses/chessops.txt), also linked from the footer. Checklist: [source-publication.md](source-publication.md). Refresh the copy when upgrading chessops |

## chessops dependency — @badrap/result

| | |
|---|---|
| Package | [`@badrap/result`](https://github.com/badrap/result) 0.3.1 (npm, via chessops) |
| Author | Badrap Oy |
| License | MIT (`node_modules/@badrap/result/LICENSE`) |
| Obligations | Include the copyright and permission notice with copies |
| How we comply | Copy in [`public/licenses/badrap-result.txt`](../public/licenses/badrap-result.txt), shipped with every build and linked from the page footer |

## Database client — postgres.js

| | |
|---|---|
| Package | [`postgres`](https://github.com/porsager/postgres) 3.4.9 (npm, pinned exactly) |
| Author | Rasmus Porsager |
| License | Unlicense (public domain dedication) |
| Obligations | None |
| Used for | Server-side only: the `game-api` Edge Function's database connection, and the backend integration tests. Never shipped to the browser |

## Chess pieces — Cburnett set

| | |
|---|---|
| Files | `src/assets/pieces/cburnett/{w,b}{K,Q,R,B,N,P}.svg` (12 files) |
| Author | [Cburnett](https://commons.wikimedia.org/wiki/User:Cburnett) |
| Source | Wikimedia Commons `Chess_{k,q,r,b,n,p}{l,d}t45.svg`, e.g. [Chess_klt45.svg](https://commons.wikimedia.org/wiki/File:Chess_klt45.svg); downloaded 2026-10-11 |
| Licensing on source | Each file: `{{self\|GFDL\|migration=relicense\|BSD\|GPL}}` — GFDL (migrated to CC BY-SA 3.0), BSD or GPL, recipient's choice |
| Used under | **BSD 3-clause** (Commons `{{BSD}}` default), copyright holder Cburnett |
| Changes | None to the artwork; files renamed (`Chess_klt45.svg` → `wK.svg`, etc.) |
| Obligations | Keep the copyright notice, conditions and disclaimer with the files and reproduce them with the built app; do not use the author's name to endorse FriendlyGames |
| How we comply | Full notice in [`public/licenses/cburnett-chess-pieces.txt`](../public/licenses/cburnett-chess-pieces.txt), shipped with every build and linked from the page footer credit |

The set is swappable: `src/components/pieceSet.ts` is the only module that
imports the files. Replacing it means new files, a new entry here and an updated
footer credit (`PIECE_SET_CREDIT`).

## Park backdrop

`src/components/ParkBackdrop.tsx` and the favicon are original artwork written for
FriendlyGames. No external source, no image files, nothing bought and nothing hosted
elsewhere: every scene is SVG drawn by code in that one file, shipped inside the site's
own script.

| Scene | What is drawn | Source | Licence |
|---|---|---|---|
| Autumn (since v0.1) | Late-afternoon sky, olive hills, sand path, six trees in rust and gold, fallen and falling leaves | Written for FriendlyGames | GPL-3.0-or-later, with the rest of the source |
| Winter (#140) | Pale sky with a low sun, snow on the hills, a trodden path, the six trees bare with frost where their crowns are, drifts of snow, falling snow | Written for FriendlyGames by Claude (Anthropic) on the owner's instruction, 2026-12-13; no reference image or third-party asset | Same |
| Spring (#140) | Light sky, fresh grass, four trees in new leaf and two in pink and white blossom, small flowers, drifting petals | Same | Same |
| Summer (#140) | Blue sky with a high sun, deep green grass and full crowns, daisies and poppies, drifting dandelion seeds | Same | Same |

The four share one scene: the hills, the path and the six trees are the same shapes in the
same places (`TREES`, `GROUND`), and a season is a palette (`SCENES`) plus what the trees
carry, what lies on the ground and what drifts down. Boards, cards and dice do not change
with the season.

Cost of the three new scenes: about 4.7 kB of script before compression (1.6 kB gzipped)
and 1 kB of CSS. No new request is made and no image is loaded.

### Which season is shown

- One calendar for everyone, by the date in Oslo (`Europe/Oslo`): **winter** December–February,
  **spring** March–May, **summer** June–August, **autumn** September–November
  (`src/shared/season.ts`). Each starts at midnight in Oslo on the 1st. It is the owner's
  chosen calendar and not a guess at where the player is: no location or permission is
  asked for, and there is no hemisphere setting.
- The date is read when the page loads and each time it returns to the foreground
  (`visibilitychange`, `pageshow`). A page left open and in view across midnight keeps its
  scene until then. There is no timer.
- The season is worked out from the clock every time and never stored: not in the browser,
  not in a saved game, not on the server. `SeasonalPark` is a sibling of the pages, so a
  new season redraws the backdrop only; a board, a picked-up piece, thrown dice or a
  half-filled form are not rendered again.
- What drifts (leaves, snow, petals, seeds) is hidden under `prefers-reduced-motion: reduce`,
  in every season.

### Looking at a season

Add `?season=winter` (or `spring`, `summer`, `autumn`) before the `#` of any page, for
example `/?season=summer#/local`. That scene is shown whatever the date, and a small
*Preview* control appears below the credits to switch between the four; *Today* removes it
and the date decides again. The preview lives in the address only. It is not a setting:
nothing is saved, and a link without it shows today's season.
