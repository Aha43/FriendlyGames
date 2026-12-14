// Pieces the three views of Your games share (#156): lists that open a few items at a time, and
// keeping focus somewhere sensible when the item that had it goes away.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { rememberedShown, rememberShown, type LobbyTab } from './lobbyView';

export const tabId = (tab: LobbyTab) => `lobby-tab-${tab}`;
export const panelId = (tab: LobbyTab) => `lobby-panel-${tab}`;

/**
 * How much of a list is shown. It opens a few items first and more on request, and remembers how
 * far it was opened for the life of the page. Every item stays reachable; nothing scrolls inside.
 */
export function useShown(playerId: string, list: string, total: number, first: number, step = 10) {
  const [shown, setShown] = useState(() => rememberedShown(playerId, list) ?? first);
  const ref = useRef<HTMLElement | null>(null);
  // The item to move focus to once it exists: the first one that Show more revealed.
  const focusAt = useRef<number | null>(null);
  const visible = Math.min(Math.max(shown, first), total);
  const remaining = total - visible;

  const showMore = useCallback(() => {
    focusAt.current = visible;
    const next = visible + (remaining > step ? step : remaining);
    rememberShown(playerId, list, next);
    setShown(next);
  }, [visible, remaining, step, playerId, list]);

  useEffect(() => {
    if (focusAt.current === null) return;
    const item = ref.current?.children[focusAt.current];
    focusAt.current = null;
    item?.querySelector<HTMLElement>('a[href], button:not([disabled]), summary')?.focus();
  });

  return { visible, remaining, next: remaining > step ? step : remaining, showMore, ref };
}

/**
 * A refresh can remove the very thing the player had focus on (a game that finished, a challenge
 * someone cancelled). Focus then goes to `fallback` instead of being dropped to the top of the
 * page. It is never moved while what had it is still there.
 */
export function useFocusFallback(container: RefObject<HTMLElement | null>, fallback: RefObject<HTMLElement | null>) {
  const last = useRef<Element | null>(null);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const onFocusIn = (event: FocusEvent) => (last.current = event.target as Element);
    // Focus that moved somewhere else on purpose is not ours to bring back.
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget && !el.contains(event.relatedTarget as Node)) last.current = null;
    };
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    return () => {
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
    };
  }, [container]);

  useLayoutEffect(() => {
    const had = last.current;
    if (!had || had.isConnected) return;
    last.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) fallback.current?.focus();
  });
}
