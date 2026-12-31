import { useState } from 'react';
import ChessTable from '../components/ChessTable';
import SharedHistory from '../components/SharedHistory';
import AboutChess960 from '../components/AboutChess960';
import { GAME_TYPES } from '../games/registry';

// Both sides on one device, kept in this browser only. Separate from shared games by design.
// Each type has its own saved game (#55); switching between them keeps both.
const PLAYERS = { w: 'White', b: 'Black' };

export default function LocalPage({ type = 'chess' }: { type?: 'chess' | 'chess960' }) {
  const entry = GAME_TYPES[type];
  // How the pieces are shown, for two people sitting across the device (#204). Kept in this
  // page's memory only: never in the saved game, and gone with a reload or the other game type.
  const [facePlayers, setFacePlayers] = useState(false);
  // What this page is, for players who know only games shared with a friend (#82).
  const headTop = (
    <>
      <h2 className="one-device-title">Playing on one device</h2>
      <nav className="type-switch" aria-label="Game type">
        <a href="#/local" aria-current={type === 'chess' ? 'page' : undefined}>
          {GAME_TYPES.chess.label}
        </a>
        <a href="#/local/chess960" aria-current={type === 'chess960' ? 'page' : undefined}>
          {GAME_TYPES.chess960.label}
        </a>
      </nav>
    </>
  );
  const panelTop = (
    <>
      <p className="one-device">
        You take turns on this device. The game is saved only in this browser: it isn’t one of your games with friends, and nobody can open it from another device.
      </p>
      <label className="face-choice">
        <input
          type="checkbox"
          name="face-players"
          checked={facePlayers}
          onChange={(event) => setFacePlayers(event.target.checked)}
          aria-labelledby="face-players-title"
          aria-describedby="face-players-line"
        />
        <span className="choice-text">
          <span id="face-players-title" className="choice-title">
            Face each player
          </span>
          <span id="face-players-line" className="choice-desc">
            For two people sitting across this device: Black’s pieces and a second set of coordinates face the player at the top, and square names face whoever is to move. The board stays as it is.
          </span>
        </span>
      </label>
    </>
  );
  return (
    <>
      <ChessTable
        players={PLAYERS}
        rules={entry.rules}
        label={entry.label}
        headTop={headTop}
        facePlayers={facePlayers}
        panelTop={panelTop}
        panelEnd={type === 'chess960' ? <AboutChess960 /> : null}
      />
      <SharedHistory />
    </>
  );
}
