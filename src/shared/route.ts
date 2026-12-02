import { useEffect, useState } from 'react';

export type Route =
  | { page: 'home' }
  | { page: 'local'; type: 'chess' | 'chess960' }
  | { page: 'game'; gameId: string }
  | { page: 'join'; token: string }
  /** A friend invitation link (#111): connects two players, creates no game. */
  | { page: 'friend'; token: string }
  /** A challenge link (#134): shows who invites to which game; opening it never accepts. */
  | { page: 'challenge'; token: string };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '');
  const game = path.match(/^\/game\/([0-9a-f-]{36})$/i);
  if (game) return { page: 'game', gameId: game[1] };
  const join = path.match(/^\/join\/([A-Za-z0-9_-]{43})$/);
  if (join) return { page: 'join', token: join[1] };
  const friend = path.match(/^\/friend\/([A-Za-z0-9_-]{43})$/);
  if (friend) return { page: 'friend', token: friend[1] };
  const challenge = path.match(/^\/challenge\/([A-Za-z0-9_-]{43})$/);
  if (challenge) return { page: 'challenge', token: challenge[1] };
  if (path === '/local') return { page: 'local', type: 'chess' };
  if (path === '/local/chess960') return { page: 'local', type: 'chess960' };
  return { page: 'home' };
}

export function navigate(hash: string, { replace = false } = {}): void {
  if (replace) {
    window.history.replaceState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = hash;
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const update = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}
