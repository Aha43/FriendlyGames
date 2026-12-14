// A view that takes the place of the lists in Your games for one job: starting a game or
// inviting a friend (#157). Not a dialog: the rest of the page stays reachable, the browser's
// Back leaves Your games as before, and nothing about it is in the address.
import { useEffect, useRef, type ReactNode } from 'react';
import { useFocusFallback } from '../shared/lobbyParts';

interface FocusViewProps {
  title: string;
  className?: string;
  /** A request is on its way: the view stays until its answer is here. Back still leaves, safely. */
  held: boolean;
  /** Put focus on the heading when the view opens. Off when the view focuses something of its own. */
  focusTitle?: boolean;
  onClose: () => void;
  children: ReactNode;
}

export default function FocusView({ title, className = '', held, focusTitle = true, onClose, children }: FocusViewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useRef<HTMLElement>(null);
  // A form that is replaced by its answer takes the focused button with it: focus goes to the heading.
  useFocusFallback(section, heading);

  useEffect(() => {
    if (focusTitle) heading.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView?.({ block: 'start' });
  }, [focusTitle]);

  // Escape closes, unless something inside (a dialog, the board) already took the key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || held) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [held, onClose]);

  return (
    <section ref={section} className={`card focus-view ${className}`} aria-labelledby="focus-title">
      <div className="focus-head">
        <h2 id="focus-title" tabIndex={-1} ref={heading}>
          {title}
        </h2>
        <button type="button" className="button button-quiet focus-close" onClick={onClose} disabled={held} aria-describedby={held ? 'focus-held' : undefined}>
          <span aria-hidden="true">←</span> Your games
        </button>
      </div>
      {held && (
        <p id="focus-held" className="visually-hidden">
          This stays open until the game server has answered.
        </p>
      )}
      {children}
    </section>
  );
}
