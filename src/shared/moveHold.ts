// The five seconds a chess move waits before it is sent (#191).
//
// A move the player has made is first only held, on this page: no request exists. It can be
// undone, or sent at once. When its time is up it is sent, unless anything has happened that
// means it should not be: then it is given up, and the page says so.
//
// One move at most is held, and it leaves the hold exactly once: `take` is the single way out,
// used by Undo, Send now, the deadline and every cancellation alike, so no two of them can both
// act on the same move however they race. Everything that decides whether a move may be sent is
// checked again at that moment, not when the timer was started.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardAction } from '../games/chessFamily';
import { storedIs } from './identity';
import { holdEnded, holdStarted, holdUnsent, type UnsentReason } from './unsentMove';

export const HOLD_MS = 5_000;
/**
 * A deadline that fires this much late was not running: the page was suspended or frozen. The
 * five seconds are a convenience in the foreground, not a promise kept across a sleep, so a
 * move whose time ran out unseen is given up, never sent on waking.
 */
export const LATE_MS = 2_000;

export interface HeldMove<T = unknown> {
  /** This hold's own number: a timer or a button made for another hold does nothing. */
  id: number;
  action: BoardAction;
  /** The move as shown to the player, e.g. "Qd4". */
  name: string;
  /** The confirmed revision the move was made on. It is sent on that revision or not at all. */
  baseRevision: number;
  /** When it is sent (ms since the epoch). */
  deadline: number;
  /** Whatever the page needs to draw and later send it. Never stored anywhere. */
  extra: T;
}

interface Options<T> {
  credential: string;
  playerId: string;
  gameId: string;
  /** The confirmed revision the page shows now, or null before the game has loaded. */
  revision: number | null;
  /** The move leaves the hold to be sent. Called at most once for each hold. */
  onSend: (held: HeldMove<T>) => void;
  /** The move was given up, and why. `session`: the browser is no longer this player's; nothing is told. */
  onUnsent?: (held: HeldMove<T>, reason: UnsentReason | 'session') => void;
}

let nextId = 1;

export function useMoveHold<T>({ credential, playerId, gameId, revision, onSend, onUnsent }: Options<T>) {
  const [held, setHeld] = useState<HeldMove<T> | null>(null);
  const current = useRef<HeldMove<T> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  // What the send boundary checks is what is true then, not what was true when the move was made.
  const now = useRef({ credential, playerId, gameId, revision, onSend, onUnsent });
  useEffect(() => {
    now.current = { credential, playerId, gameId, revision, onSend, onUnsent };
  });

  /** The single way out of the hold: whoever takes the move first has it, and nobody else does. */
  const take = useCallback((id?: number): HeldMove<T> | null => {
    const mine = current.current;
    if (!mine || (id !== undefined && mine.id !== id)) return null;
    current.current = null;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (alive.current) setHeld(null);
    return mine;
  }, []);

  const giveUp = useCallback(
    (reason: UnsentReason | 'session', id?: number) => {
      const mine = take(id);
      if (!mine) return;
      const at = now.current;
      // Told to the player it was made by, at the game it was made in. A browser that has
      // changed hands is told nothing: the note goes with the session.
      if (reason === 'session') holdEnded(at.playerId, at.gameId);
      else holdUnsent(at.playerId, at.gameId, mine.name, reason, reason === 'changed' ? Date.now() - 1 : Date.now());
      at.onUnsent?.(mine, reason);
    },
    [take],
  );

  /** The send boundary. Everything is checked here, once, for the move that is actually taken. */
  const release = useCallback(
    (id: number, by: 'deadline' | 'now') => {
      const mine = current.current;
      if (!mine || mine.id !== id) return;
      const at = now.current;
      const reason: UnsentReason | 'session' | null = !alive.current
        ? 'left'
        : !storedIs(at.credential)
          ? 'session'
          : document.visibilityState !== 'visible'
            ? 'left'
            : at.revision !== mine.baseRevision
              ? 'changed'
              : by === 'deadline' && Date.now() - mine.deadline > LATE_MS
                ? 'left'
                : null;
      if (reason) return giveUp(reason, id);
      if (!take(id)) return;
      holdEnded(at.playerId, at.gameId);
      at.onSend(mine);
    },
    [giveUp, take],
  );

  /** Hold a move. Answers false, and holds nothing, while another is held. */
  const hold = useCallback(
    (action: BoardAction, name: string, baseRevision: number, extra: T): boolean => {
      if (current.current || !alive.current) return false;
      const mine: HeldMove<T> = { id: nextId++, action, name, baseRevision, deadline: Date.now() + HOLD_MS, extra };
      current.current = mine;
      holdStarted(now.current.playerId, now.current.gameId, name);
      timer.current = setTimeout(() => release(mine.id, 'deadline'), HOLD_MS);
      setHeld(mine);
      return true;
    },
    [release],
  );

  /** Undo: the move is dropped and nothing is told, because the player did it. Answers the move undone. */
  const undo = useCallback(
    (id?: number): HeldMove<T> | null => {
      const mine = take(id);
      if (mine) holdEnded(now.current.playerId, now.current.gameId);
      return mine;
    },
    [take],
  );

  /** Send now. With the number of the hold the button was drawn for, it does nothing to any other. */
  const sendNow = useCallback(
    (id?: number) => {
      if (current.current) release(id ?? current.current.id, 'now');
    },
    [release],
  );

  /**
   * The server's game moved on: a move made on an older revision is never sent on a newer one.
   * The same revision again (a poll that found nothing new) changes nothing, and neither does
   * an older one arriving late.
   */
  const gameIsAt = useCallback(
    (revision: number) => {
      if (current.current && revision > current.current.baseRevision) giveUp('changed');
    },
    [giveUp],
  );

  // Leaving in any way gives the move up: hidden (another tab, the phone locked, the app
  // switched), the page put away or frozen, and the page closed as far as the browser tells.
  // Nothing is sent from any of these; there is no request to send.
  useEffect(() => {
    alive.current = true;
    const left = () => giveUp('left');
    const hidden = () => document.visibilityState !== 'visible' && giveUp('left');
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'friendlygames.identity') if (!storedIs(now.current.credential)) giveUp('session');
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', left);
    document.addEventListener('freeze', left);
    window.addEventListener('storage', storage);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', left);
      document.removeEventListener('freeze', left);
      window.removeEventListener('storage', storage);
      // Another game, another player, or away from the table altogether.
      giveUp(storedIs(now.current.credential) ? 'left' : 'session');
      alive.current = false;
    };
  }, [giveUp, credential, gameId]);

  return { held, hold, undo, sendNow, gameIsAt, giveUp };
}
