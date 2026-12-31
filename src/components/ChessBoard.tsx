import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { FILES, pieceName, type Board, type Color } from '@shared/chess/board.ts';
import { pieceImage } from './pieceSet';

interface ChessBoardProps {
  board: Board;
  /** The side shown at the bottom. */
  orientation?: Color;
  selected: string | null;
  /** Squares the selected piece can move to. */
  targets: ReadonlySet<string>;
  lastMove: { from: string; to: string } | null;
  /** A move shown on the board but not yet confirmed as saved. */
  pendingMove?: { from: string; to: string } | null;
  /** What that move is called on its square: "not saved yet", or "not sent yet" while it is held (#191). */
  pendingLabel?: string;
  checkSquare: string | null;
  /** The square that holds keyboard focus (roving tabindex). */
  focusSquare: string;
  disabled?: boolean;
  /** Black's artwork turned to face a player sitting at the top of the board (#204). Display only. */
  facePlayers?: boolean;
  /**
   * Whose turn the position says it is. With `facePlayers`, the square-name bubble and the
   * names on legal squares face that player (#209). Display only; unused without it.
   */
  turn?: Color;
  onFocusSquare: (square: string) => void;
  onActivate: (square: string) => void;
  onCancel: () => void;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

function squareAt(file: number, rank: number) {
  return `${FILES[file]}${rank}`;
}

export default function ChessBoard({
  board,
  orientation = 'w',
  selected,
  targets,
  lastMove,
  pendingMove = null,
  pendingLabel = 'not saved yet',
  checkSquare,
  focusSquare,
  disabled = false,
  facePlayers = false,
  turn = 'w',
  onFocusSquare,
  onActivate,
  onCancel,
}: ChessBoardProps) {
  const squareRefs = useRef(new Map<string, HTMLDivElement>());
  const wrapRef = useRef<HTMLDivElement>(null);
  // A finger covers the square it touches, so its name is shown just above it; for the player
  // at the top of a device laid flat, "above" is the other side of the square (#209).
  const [touched, setTouched] = useState<{ square: string; left: number; top: number; bottom: number } | null>(null);
  // Text on the board faces the player to move, when players face each other across it.
  const textTurned = facePlayers && turn === 'b';
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hideTimer.current), []);

  function showTouchedSquare(event: PointerEvent<HTMLDivElement>, square: string) {
    if (event.pointerType !== 'touch' || !wrapRef.current) return;
    clearTimeout(hideTimer.current);
    const wrap = wrapRef.current.getBoundingClientRect();
    const cell = event.currentTarget.getBoundingClientRect();
    setTouched({ square, left: cell.left - wrap.left + cell.width / 2, top: cell.top - wrap.top, bottom: cell.bottom - wrap.top });
  }

  function hideTouchedSquare() {
    // Linger briefly so a quick tap still shows the name.
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setTouched(null), 700);
  }
  // Board rows run rank 8 → 1; with Black at the bottom both rows and files are reversed.
  const order = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>, square: string) {
    const arrow = ARROWS[event.key];
    if (arrow) {
      event.preventDefault();
      // Arrows follow the screen: with Black at the bottom, "up" is towards rank 1.
      const flip = orientation === 'w' ? 1 : -1;
      const file = Math.min(7, Math.max(0, FILES.indexOf(square[0] as (typeof FILES)[number]) + arrow[0] * flip));
      const rank = Math.min(8, Math.max(1, Number(square[1]) + arrow[1] * flip));
      const next = squareAt(file, rank);
      onFocusSquare(next);
      squareRefs.current.get(next)?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onActivate(square);
    } else if (event.key === 'Escape') {
      onCancel();
    }
  }

  return (
    <div className="board-wrap" ref={wrapRef}>
      <div className={`board${disabled ? ' board-disabled' : ''}${facePlayers ? ' board-facing' : ''}`} role="grid" aria-label="Chess board">
        {order.map((r, rowIndex) => (
          <div className="board-row" role="row" key={r}>
            {order.map((c, colIndex) => {
              const piece = board[r][c];
              const square = squareAt(c, 8 - r);
              const isTarget = targets.has(square);
              const isPending = square === pendingMove?.from || square === pendingMove?.to;
              const label = [
                square,
                piece ? pieceName(piece) : 'empty',
                square === selected && 'selected',
                isTarget && (piece ? 'capture' : 'legal move'),
                square === checkSquare && 'in check',
                square === pendingMove?.to && pendingLabel,
              ]
                .filter(Boolean)
                .join(', ');
              const classes = [
                'square',
                (r + c) % 2 === 1 ? 'square-dark' : 'square-light',
                square === selected && 'square-selected',
                (square === lastMove?.from || square === lastMove?.to) && 'square-last',
                isPending && 'square-pending',
                square === checkSquare && 'square-check',
                isTarget && (piece ? 'square-capture' : 'square-target'),
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <div
                  key={square}
                  ref={(el) => {
                    if (el) squareRefs.current.set(square, el);
                    else squareRefs.current.delete(square);
                  }}
                  role="gridcell"
                  aria-label={label}
                  aria-selected={square === selected}
                  tabIndex={square === focusSquare ? 0 : -1}
                  className={classes}
                  data-square={square}
                  title={square}
                  onPointerDown={(event) => showTouchedSquare(event, square)}
                  onPointerUp={hideTouchedSquare}
                  onPointerCancel={hideTouchedSquare}
                  onClick={() => {
                    onFocusSquare(square);
                    onActivate(square);
                  }}
                  onKeyDown={(event) => handleKeyDown(event, square)}
                >
                  {colIndex === 0 && (
                    <span className="coord coord-rank" aria-hidden="true">
                      {8 - r}
                    </span>
                  )}
                  {rowIndex === 7 && (
                    <span className="coord coord-file" aria-hidden="true">
                      {FILES[c]}
                    </span>
                  )}
                  {/* The same real names again for the player at the far edge, turned to face
                      them: files along the top, ranks down the right (#209). Where one would
                      land on the near player's label, in two corners, it sits beside it. */}
                  {facePlayers && rowIndex === 0 && (
                    <span className={`coord coord-file coord-far${colIndex === 0 ? ' coord-beside' : ''}`} aria-hidden="true">
                      {FILES[c]}
                    </span>
                  )}
                  {facePlayers && colIndex === 7 && (
                    <span className={`coord coord-rank coord-far${rowIndex === 7 ? ' coord-beside' : ''}`} aria-hidden="true">
                      {8 - r}
                    </span>
                  )}
                  {piece && (
                    <img
                      className={facePlayers && piece.color === 'b' ? 'piece piece-turned' : 'piece'}
                      src={pieceImage(piece)}
                      alt=""
                      draggable={false}
                    />
                  )}
                  {isTarget && (
                    // The destination's real name, whichever way the board faces. Accessible
                    // names already say "legal move", so this is visual only.
                    <span className={`target-label${piece ? ' target-label-capture' : ''}${textTurned ? ' label-turned' : ''}`} aria-hidden="true">
                      {square}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {touched && (
        <span
          className={textTurned ? 'square-name square-name-turned' : 'square-name'}
          style={{ left: touched.left, top: textTurned ? touched.bottom : touched.top }}
          aria-hidden="true"
        >
          {touched.square}
        </span>
      )}
    </div>
  );
}
