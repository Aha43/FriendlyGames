// A labelled section of a table that opens and closes in place (#158): the moves, the game's
// management, the rules. Its contents stay in the page while closed, and nothing else on the
// table is touched by opening it: the board keeps its selected piece and a move being sent.
import { useState, type ReactNode } from 'react';

interface DisclosureProps {
  title: string;
  /** How it starts. After that it is the player's: an update of the table never opens or closes it. */
  defaultOpen?: boolean;
  children: ReactNode;
}

export default function Disclosure({ title, defaultOpen = false, children }: DisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className="disclosure" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <h2 className="disclosure-title">{title}</h2>
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}
