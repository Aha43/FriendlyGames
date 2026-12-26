// The notice about a held chess move that was never sent (#191): what is kept, for whom, how long.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetIdentity, saveIdentity, type Identity } from './identity';
import { adoptOrphan, dismissUnsent, forgetUnsent, holdEnded, holdStarted, holdUnsent, useUnsentMove } from './unsentMove';

const arne: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'A'.repeat(43) };
const harald: Identity = { playerId: 'p-harald', displayName: 'Harald', credential: 'H'.repeat(43) };
const KEY = 'friendlygames.unsentMove';
/** What is kept, without the session's fingerprint (asserted on its own). */
const kept = () => {
  const { session, ...rest } = JSON.parse(sessionStorage.getItem(KEY)!);
  expect(session).toMatch(/^[0-9a-f]{8}$/);
  return rest;
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetUnsent();
  saveIdentity(arne);
});

describe('the notice of a move that was not sent', () => {
  it('is for the game and the player it was made by, stays until dismissed, and survives a new page in the same tab', () => {
    const { result } = renderHook(() => useUnsentMove(arne, 'g-1'));
    expect(result.current).toBeNull();
    act(() => holdStarted(arne, 'g-1', 'Qd4'));
    // Still waiting: nothing to tell.
    expect(result.current).toBeNull();
    act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left', 1_000));
    expect(result.current).toEqual({ name: 'Qd4', reason: 'left', at: 1_000 });
    // Another game, another player: nothing.
    expect(renderHook(() => useUnsentMove(arne, 'g-2')).result.current).toBeNull();
    expect(renderHook(() => useUnsentMove(harald, 'g-1')).result.current).toBeNull();
    // A new page (a reload, or coming back to the game) reads it from the tab's storage.
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current).toEqual({ name: 'Qd4', reason: 'left', at: 1_000 });
    act(() => dismissUnsent(arne, 'g-1'));
    expect(result.current).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('keeps one for each game, and a move sent or undone leaves none', () => {
    holdUnsent(arne, 'g-1', 'Qd4', 'left', 1);
    holdStarted(arne, 'g-2', 'O-O');
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current?.name).toBe('Qd4');
    holdEnded(arne, 'g-2');
    expect(kept().games).toEqual({ 'g-1': { state: 'unsent', name: 'Qd4', reason: 'left', at: 1 } });
    // Ending a hold never removes a notice that is waiting to be read.
    holdEnded(arne, 'g-1');
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current?.name).toBe('Qd4');
  });

  it('a move left waiting by a page that is gone is told as not sent, once the game is opened again', () => {
    holdStarted(arne, 'g-1', 'exd8=Q+');
    vi.spyOn(Date, 'now').mockReturnValue(5_000);
    adoptOrphan(arne, 'g-1');
    adoptOrphan(arne, 'g-2');
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current).toEqual({ name: 'exd8=Q+', reason: 'closed', at: 4_999 });
    // Opening it again does not turn the notice into something else.
    adoptOrphan(arne, 'g-1');
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current?.reason).toBe('closed');
    vi.restoreAllMocks();
  });

  it('goes with the session: logging out, or another player entering here, finds nothing', () => {
    const { result } = renderHook(() => useUnsentMove(arne, 'g-1'));
    act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left'));
    expect(result.current).not.toBeNull();
    act(() => void forgetIdentity(arne.credential));
    expect(result.current).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();

    saveIdentity(arne);
    act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left'));
    act(() => void saveIdentity(harald));
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(renderHook(() => useUnsentMove(harald, 'g-1')).result.current).toBeNull();
    // The same player saving their identity again (a new name, say) keeps it.
    saveIdentity(arne);
    act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left'));
    act(() => void saveIdentity({ ...arne, displayName: 'Arne H' }));
    expect(result.current).not.toBeNull();
  });

  it('another session’s leftover in storage is never shown, and is replaced, not added to', () => {
    saveIdentity(harald);
    holdUnsent(harald, 'g-1', 'Nf6', 'left', 1);
    const left = sessionStorage.getItem(KEY)!;
    // Put back as if nothing had cleared it (a tab that heard nothing).
    forgetIdentity(harald.credential);
    saveIdentity(arne);
    sessionStorage.setItem(KEY, left);
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current).toBeNull();
    expect(renderHook(() => useUnsentMove(harald, 'g-1')).result.current).toBeNull();
    holdUnsent(arne, 'g-2', 'Qd4', 'left', 2);
    expect(kept()).toEqual({ playerId: 'p-arne', games: { 'g-2': { state: 'unsent', name: 'Qd4', reason: 'left', at: 2 } } });
  });

  it('keeps a fingerprint of the session and never the credential', () => {
    holdStarted(arne, 'g-1', 'Qd4');
    holdUnsent(arne, 'g-2', 'O-O', 'left', 2);
    const raw = sessionStorage.getItem(KEY)!;
    expect(JSON.parse(raw).session).toMatch(/^[0-9a-f]{8}$/);
    expect(raw).not.toContain(arne.credential);
    expect(raw).not.toContain(arne.credential.slice(0, 12));
    // Another credential, another fingerprint.
    const first = JSON.parse(raw).session;
    forgetIdentity(arne.credential);
    const again = { ...arne, credential: 'B'.repeat(43) };
    saveIdentity(again);
    holdStarted(again, 'g-1', 'Qd4');
    expect(JSON.parse(sessionStorage.getItem(KEY)!).session).not.toBe(first);
  });

  // Review of #199 at ddf805c: a notice belongs to a session, not to a player.
  describe('ends with its session', () => {
    const again: Identity = { ...arne, credential: 'B'.repeat(43) };
    const remote = (next: Identity | null) => {
      // Another tab changed the identity: this tab only hears a storage event.
      if (next) localStorage.setItem('friendlygames.identity', JSON.stringify(next));
      else localStorage.removeItem('friendlygames.identity');
      window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' }));
    };

    it('the same player entering again with a new credential, in this tab, finds nothing', () => {
      const { result } = renderHook(() => useUnsentMove(arne, 'g-1'));
      act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left'));
      expect(result.current).not.toBeNull();
      // Out and in again in one step: the same player, another session.
      act(() => void saveIdentity(again));
      expect(sessionStorage.getItem(KEY)).toBeNull();
      expect(result.current).toBeNull();
      expect(renderHook(() => useUnsentMove(again, 'g-1')).result.current).toBeNull();
    });

    it('a logout in another tab ends it here, and so does the same player entering again there', () => {
      for (const next of [null, again, harald]) {
        saveIdentity(arne);
        const { result, unmount } = renderHook(() => useUnsentMove(arne, 'g-1'));
        act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left'));
        expect(result.current).not.toBeNull();
        act(() => remote(next));
        expect(result.current, String(next?.credential)).toBeNull();
        expect(sessionStorage.getItem(KEY), String(next?.credential)).toBeNull();
        if (next) expect(renderHook(() => useUnsentMove(next, 'g-1')).result.current).toBeNull();
        unmount();
        localStorage.clear();
      }
    });

    it('a session that ended while this tab heard nothing (it was reloading) is not shown its notice, nor is the next one', () => {
      holdUnsent(arne, 'g-1', 'Qd4', 'left');
      holdStarted(arne, 'g-2', 'Nf3');
      // No event at all: the browser simply holds another session of the same player now.
      localStorage.setItem('friendlygames.identity', JSON.stringify(again));
      expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current).toBeNull();
      expect(renderHook(() => useUnsentMove(again, 'g-1')).result.current).toBeNull();
      // Nor is a move left waiting by the old session told to the new one as "closed".
      adoptOrphan(again, 'g-2');
      expect(renderHook(() => useUnsentMove(again, 'g-2')).result.current).toBeNull();
      // The ended session can write nothing more.
      holdUnsent(arne, 'g-3', 'e4', 'left');
      expect(JSON.parse(sessionStorage.getItem(KEY)!).games).not.toHaveProperty('g-3');
      // The new one's own note replaces what was left.
      holdUnsent(again, 'g-4', 'd4', 'left', 9);
      expect(kept()).toEqual({ playerId: 'p-arne', games: { 'g-4': { state: 'unsent', name: 'd4', reason: 'left', at: 9 } } });
    });
  });

  it('works for the life of the page where the browser gives no storage, and reads nonsense as nothing', () => {
    sessionStorage.setItem(KEY, '{not json');
    expect(renderHook(() => useUnsentMove(arne, 'g-1')).result.current).toBeNull();
    // The tab's own storage is refused; the identity, in the browser's other storage, is still there.
    const realSet = Storage.prototype.setItem;
    const realGet = Storage.prototype.getItem;
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === window.sessionStorage) throw new Error('denied');
      realSet.call(this, key, value);
    });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (this === window.sessionStorage) throw new Error('denied');
      return realGet.call(this, key);
    });
    const { result } = renderHook(() => useUnsentMove(arne, 'g-1'));
    act(() => holdUnsent(arne, 'g-1', 'Qd4', 'left', 3));
    expect(result.current).toEqual({ name: 'Qd4', reason: 'left', at: 3 });
    act(() => dismissUnsent(arne, 'g-1'));
    expect(result.current).toBeNull();
    set.mockRestore();
    get.mockRestore();
  });
});
