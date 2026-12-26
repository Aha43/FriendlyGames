// The hold before a chess move is sent (#191), with the clock in the test's hands: what is sent,
// when, how many times, and what is given up instead.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetIdentity, saveIdentity, type Identity } from './identity';
import { HOLD_MS, LATE_MS, useMoveHold, type HeldMove } from './moveHold';
import { adoptOrphan, forgetUnsent } from './unsentMove';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const GAME = 'g-1';
const MOVE = { type: 'move', from: 'e2', to: 'e4' } as const;
/** What the tab keeps for the notice, without the session's fingerprint. */
const stored = () => {
  const raw = sessionStorage.getItem('friendlygames.unsentMove');
  if (raw === null) return null;
  const { session, ...rest } = JSON.parse(raw);
  expect(session).toMatch(/^[0-9a-f]{8}$/);
  return rest;
};
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

function setup(initial: { revision: number | null; gameId?: string; credential?: string } = { revision: 3 }) {
  const onSend = vi.fn<(held: HeldMove<string>) => void>();
  const onUnsent = vi.fn();
  const hook = renderHook(
    (props: { revision: number | null; gameId?: string; credential?: string }) =>
      useMoveHold<string>({
        credential: props.credential ?? identity.credential,
        playerId: identity.playerId,
        gameId: props.gameId ?? GAME,
        revision: props.revision,
        onSend,
        onUnsent,
      }),
    { initialProps: initial },
  );
  const holdMove = (revision = 3) => {
    let held = false;
    act(() => {
      held = hook.result.current.hold(MOVE, 'e4', revision, 'extra');
    });
    return held;
  };
  return { ...hook, onSend, onUnsent, holdMove };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  forgetUnsent();
  saveIdentity(identity);
});
afterEach(() => {
  visibility('visible');
  vi.useRealTimers();
});

describe('a held move', () => {
  it('is not sent for five seconds, then sent exactly once, on the revision it was made on', () => {
    const { result, onSend, holdMove } = setup();
    expect(holdMove()).toBe(true);
    expect(result.current.held).toMatchObject({ name: 'e4', baseRevision: 3, action: MOVE, extra: 'extra' });
    act(() => void vi.advanceTimersByTime(HOLD_MS - 1));
    expect(onSend).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toMatchObject({ name: 'e4', baseRevision: 3, extra: 'extra' });
    expect(result.current.held).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onSend).toHaveBeenCalledTimes(1);
    // Sent: there is nothing to tell later.
    expect(stored()).toBeNull();
  });

  it('is the only one: a second move is refused while one is held', () => {
    const { result, onSend, holdMove } = setup();
    expect(holdMove()).toBe(true);
    const first = result.current.held!.id;
    expect(holdMove()).toBe(false);
    expect(result.current.held!.id).toBe(first);
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('undone is never sent, tells nothing, and leaves room for another', () => {
    const { result, onSend, onUnsent, holdMove } = setup();
    holdMove();
    let undone: HeldMove<string> | null = null;
    act(() => {
      undone = result.current.undo();
    });
    expect(undone).toMatchObject({ name: 'e4' });
    expect(result.current.held).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onSend).not.toHaveBeenCalled();
    expect(onUnsent).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
    // Another move gets its own five seconds.
    expect(holdMove()).toBe(true);
    act(() => void vi.advanceTimersByTime(HOLD_MS - 1));
    expect(onSend).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('sent now is sent at once and once: the deadline, another Send now and Undo afterwards do nothing', () => {
    const { result, onSend, holdMove } = setup();
    holdMove();
    act(() => void vi.advanceTimersByTime(1_200));
    act(() => {
      result.current.sendNow();
      result.current.sendNow();
      expect(result.current.undo()).toBeNull();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('whichever of Undo, Send now and the deadline comes first wins, in every order, and nothing is sent twice or after Undo', () => {
    const ways = {
      undo: (r: ReturnType<typeof setup>['result']) => void r.current.undo(),
      now: (r: ReturnType<typeof setup>['result']) => r.current.sendNow(),
      deadline: () => void vi.advanceTimersByTime(HOLD_MS),
    };
    type Way = keyof typeof ways;
    const orders: Way[][] = [
      ['undo', 'now', 'deadline'],
      ['undo', 'deadline', 'now'],
      ['now', 'undo', 'deadline'],
      ['now', 'deadline', 'undo'],
      ['deadline', 'undo', 'now'],
      ['deadline', 'now', 'undo'],
    ];
    for (const order of orders) {
      const { result, onSend, holdMove, unmount } = setup();
      holdMove();
      // All three in the same turn of the event loop: no render in between to tidy up.
      act(() => order.forEach((way) => ways[way](result)));
      expect(onSend, order.join(' → ')).toHaveBeenCalledTimes(order[0] === 'undo' ? 0 : 1);
      act(() => void vi.advanceTimersByTime(60_000));
      expect(onSend, order.join(' → ')).toHaveBeenCalledTimes(order[0] === 'undo' ? 0 : 1);
      unmount();
    }
  });

  it('a button or timer made for an earlier hold does nothing to a later one', () => {
    const { result, onSend, holdMove } = setup();
    holdMove();
    const first = result.current.held!.id;
    act(() => void vi.advanceTimersByTime(4_000));
    act(() => void result.current.undo(first));
    holdMove();
    // The first hold's deadline passes: only the second's own deadline sends.
    act(() => void vi.advanceTimersByTime(HOLD_MS - 10));
    expect(onSend).not.toHaveBeenCalled();
    // Its buttons, pressed late, do nothing to the move now held.
    act(() => {
      result.current.sendNow(first);
      expect(result.current.undo(first)).toBeNull();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(result.current.held).not.toBeNull();
    act(() => void vi.advanceTimersByTime(10));
    expect(onSend).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

describe('leaving while a move is held', () => {
  for (const [how, leave] of [
    ['the page is hidden (another tab, a locked phone)', () => visibility('hidden')],
    ['the page is put away', () => window.dispatchEvent(new Event('pagehide'))],
    ['the page is frozen', () => document.dispatchEvent(new Event('freeze'))],
  ] as const) {
    it(`gives it up when ${how}: nothing is sent then, on return, or later`, () => {
      const { result, onSend, onUnsent, holdMove } = setup();
      holdMove();
      act(() => void vi.advanceTimersByTime(2_000));
      act(() => leave());
      expect(result.current.held).toBeNull();
      expect(onUnsent).toHaveBeenCalledWith(expect.objectContaining({ name: 'e4' }), 'left');
      act(() => visibility('visible'));
      act(() => void vi.advanceTimersByTime(60_000));
      act(() => result.current.sendNow());
      expect(onSend).not.toHaveBeenCalled();
      // What is kept for the notice: the name, why and when. No action, no request, no credential.
      expect(stored()).toEqual({ playerId: 'p-arne', games: { [GAME]: { state: 'unsent', name: 'e4', reason: 'left', at: expect.any(Number) } } });
      expect(sessionStorage.getItem('friendlygames.unsentMove')).not.toMatch(/e2|from|requestId|CCCC/);
    });
  }

  it('gives it up when the page is left for another route, and a deadline that was already running does not send', () => {
    const { onSend, onUnsent, holdMove, unmount } = setup();
    holdMove();
    unmount();
    expect(onUnsent).toHaveBeenCalledWith(expect.objectContaining({ name: 'e4' }), 'left');
    vi.advanceTimersByTime(60_000);
    expect(onSend).not.toHaveBeenCalled();
    expect(stored().games[GAME]).toMatchObject({ state: 'unsent', reason: 'left' });
  });

  it('gives it up when the page shows another game', () => {
    const { rerender, onSend, onUnsent, holdMove } = setup();
    holdMove();
    rerender({ revision: 3, gameId: 'g-2' });
    expect(onUnsent).toHaveBeenCalledWith(expect.anything(), 'left');
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onSend).not.toHaveBeenCalled();
    // Told at the game it was made in, not the one now shown.
    expect(Object.keys(stored().games)).toEqual([GAME]);
  });

  it('a deadline that fires late, after the page was suspended, gives the move up and does not send it', () => {
    const { onSend, onUnsent, holdMove } = setup();
    holdMove();
    // The clock ran on while no timer did: a laptop lid, a phone asleep.
    vi.setSystemTime(Date.now() + HOLD_MS + LATE_MS + 1);
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    expect(onSend).not.toHaveBeenCalled();
    expect(onUnsent).toHaveBeenCalledWith(expect.anything(), 'left');
  });

  it('a deadline that is only a little late, on a busy page, still sends', () => {
    const { onSend, holdMove } = setup();
    holdMove();
    vi.setSystemTime(Date.now() + LATE_MS - 100);
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('writes a note while the move waits, so a page that dies without a word still leaves the truth: never sent', () => {
    const { holdMove } = setup();
    holdMove();
    expect(stored()).toEqual({ playerId: 'p-arne', games: { [GAME]: { state: 'held', name: 'e4' } } });
    // No event at all: the next page for this game finds the note.
    adoptOrphan(identity, GAME);
    expect(stored().games[GAME]).toMatchObject({ state: 'unsent', name: 'e4', reason: 'closed' });
  });
});

describe('at the moment of sending', () => {
  it('a game that moved on is not sent to: at once when the page hears of it, and in any case at the deadline', () => {
    const heard = setup();
    heard.holdMove();
    act(() => heard.result.current.gameIsAt(4));
    expect(heard.result.current.held).toBeNull();
    expect(heard.onUnsent).toHaveBeenCalledWith(expect.objectContaining({ name: 'e4' }), 'changed');
    act(() => void vi.advanceTimersByTime(60_000));
    expect(heard.onSend).not.toHaveBeenCalled();
    heard.unmount();

    // Not told through gameIsAt, only shown a newer revision: caught at the boundary, by deadline and by Send now.
    for (const by of ['deadline', 'now'] as const) {
      const late = setup();
      late.holdMove();
      late.rerender({ revision: 4 });
      act(() => (by === 'now' ? late.result.current.sendNow() : void vi.advanceTimersByTime(HOLD_MS)));
      expect(late.onSend, by).not.toHaveBeenCalled();
      expect(late.onUnsent, by).toHaveBeenCalledWith(expect.anything(), 'changed');
      expect(stored().games[GAME]).toMatchObject({ reason: 'changed' });
      late.unmount();
    }
  });

  it('the same revision again, or an older one arriving late, changes nothing: the countdown is not reset or cancelled', () => {
    const { result, rerender, onSend, onUnsent, holdMove } = setup();
    holdMove();
    const deadline = result.current.held!.deadline;
    act(() => void vi.advanceTimersByTime(3_000));
    act(() => {
      result.current.gameIsAt(3);
      result.current.gameIsAt(2);
    });
    rerender({ revision: 3 });
    expect(result.current.held!.deadline).toBe(deadline);
    expect(onUnsent).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_999));
    expect(onSend).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('a browser that is no longer this player’s sends nothing and is told nothing', () => {
    for (const by of ['deadline', 'now', 'another tab'] as const) {
      saveIdentity(identity);
      const { result, onSend, onUnsent, holdMove, unmount } = setup();
      holdMove();
      forgetIdentity(identity.credential);
      act(() => {
        if (by === 'now') result.current.sendNow();
        else if (by === 'deadline') vi.advanceTimersByTime(HOLD_MS);
        else window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' }));
      });
      expect(onSend, by).not.toHaveBeenCalled();
      expect(onUnsent, by).toHaveBeenCalledWith(expect.anything(), 'session');
      expect(stored(), by).toBeNull();
      act(() => void vi.advanceTimersByTime(60_000));
      expect(onSend, by).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('a page that is hidden at the deadline sends nothing, even if no event said so', () => {
    const { onSend, onUnsent, holdMove } = setup();
    holdMove();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    expect(onSend).not.toHaveBeenCalled();
    expect(onUnsent).toHaveBeenCalledWith(expect.anything(), 'left');
  });
});
