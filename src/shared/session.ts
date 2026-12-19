import { useCallback, useEffect, useRef } from 'react';
import { storedIs } from './identity';

/**
 * Whether an answer still belongs here (#174): the page that asked is still shown, and the
 * browser still holds the session it asked for. Another tab may have logged out or let someone
 * else in while the request was under way; the answer is then that earlier player's, and is
 * neither shown to whoever is here now nor acted on. A page asked for nobody (signed out) only
 * needs to be shown still.
 */
export function useOwnSession(credential: string | undefined): () => boolean {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useCallback(() => shown.current && (credential === undefined || storedIs(credential)), [credential]);
}
