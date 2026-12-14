// The tab row of Your games (#156), and the button that opens more of a list.
import { useRef, type KeyboardEvent } from 'react';
import { countText, countWords, type TabCount } from '../shared/lobbyLists';
import { panelId, tabId } from '../shared/lobbyParts';
import { LOBBY_TABS, type LobbyTab } from '../shared/lobbyView';

export interface TabInfo {
  id: LobbyTab;
  label: string;
  count: TabCount;
  /** The count's unit in words: "1 game", "3 games and challenges". */
  unit: (n: number) => string;
}


/**
 * A tab row: one tab stop, Left and Right move and select, Home and End go to the ends. The
 * count is part of each tab's name with its unit, and is never a number for what did not load.
 */
export function TabRow({ tabs, selected, onSelect }: { tabs: TabInfo[]; selected: LobbyTab; onSelect: (tab: LobbyTab) => void }) {
  const row = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent) {
    const at = LOBBY_TABS.indexOf(selected);
    const to =
      event.key === 'ArrowRight'
        ? LOBBY_TABS[(at + 1) % LOBBY_TABS.length]
        : event.key === 'ArrowLeft'
          ? LOBBY_TABS[(at + LOBBY_TABS.length - 1) % LOBBY_TABS.length]
          : event.key === 'Home'
            ? LOBBY_TABS[0]
            : event.key === 'End'
              ? LOBBY_TABS[LOBBY_TABS.length - 1]
              : null;
    if (!to) return;
    event.preventDefault();
    onSelect(to);
    row.current?.querySelector<HTMLElement>(`#${tabId(to)}`)?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label="Your games" ref={row} onKeyDown={onKeyDown}>
      {tabs.map(({ id, label, count, unit }) => {
        const on = id === selected;
        // Something to do stands out; a count that could not be loaded does not pose as one.
        const attention = id === 'needs' && (count.kind === 'known' || count.kind === 'atLeast') && count.count > 0;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={tabId(id)}
            className={`tab${attention ? ' tab-attention' : ''}`}
            aria-selected={on}
            aria-controls={panelId(id)}
            tabIndex={on ? 0 : -1}
            onClick={() => onSelect(id)}
          >
            <span className="tab-label">{label}</span>
            <span className="tab-count" aria-hidden="true">
              {countText(count)}
            </span>
            <span className="visually-hidden">, {countWords(count, unit)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ShowMore({ count, what, onClick }: { count: number; what: string; onClick: () => void }) {
  if (count <= 0) return null;
  return (
    <p className="more">
      <button type="button" className="text-button show-all" onClick={onClick} aria-label={`Show ${count} more ${what}`}>
        Show {count} more
      </button>
    </p>
  );
}
