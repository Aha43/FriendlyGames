// The five seconds before a chess move is sent (#191): what is waiting, how long, and the two
// things that can be done about it. It sits right under the board, in the flow of the page.
//
// The seconds are for the eye only. A screen reader is told once, by the game's status line,
// that the move is not sent yet; a number read out every second would drown everything else.
// With reduced motion there is no moving bar, and the number still counts.
import { useEffect, useState, type Ref } from 'react';
import { HOLD_MS } from '../shared/moveHold';

interface MoveHoldBarProps {
  /** The move as shown, e.g. "Qd4". */
  name: string;
  /** When it is sent (ms since the epoch). */
  deadline: number;
  onUndo: () => void;
  onSendNow: () => void;
  ref?: Ref<HTMLDivElement>;
}

const secondsLeft = (deadline: number) => Math.min(HOLD_MS / 1000, Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));

export default function MoveHoldBar({ name, deadline, onUndo, onSendNow, ref }: MoveHoldBarProps) {
  const [left, setLeft] = useState(() => secondsLeft(deadline));
  // The number shown follows the clock, not a count of ticks: a slow tick cannot make it lie.
  useEffect(() => {
    const tick = setInterval(() => setLeft(secondsLeft(deadline)), 200);
    return () => clearInterval(tick);
  }, [deadline]);

  return (
    <div className="move-hold" role="group" aria-label={`Your move ${name} is not sent yet`} ref={ref}>
      <p className="move-hold-text">
        <strong className="move-hold-name">{name}</strong>
        <span aria-hidden="true">
          {' '}
          · Sending in {left} {left === 1 ? 'second' : 'seconds'}
        </span>
      </p>
      <div className="move-hold-actions">
        <button type="button" className="button button-primary" onClick={onUndo}>
          Undo
        </button>
        <button type="button" className="button" onClick={onSendNow}>
          Send now
        </button>
      </div>
      <span className="move-hold-time" aria-hidden="true">
        <span className="move-hold-time-left" style={{ animationDuration: `${HOLD_MS}ms` }} />
      </span>
    </div>
  );
}
