// The notice about a held chess move that was never sent (#191): what is kept, for whom, how long.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetIdentity, saveIdentity, type Identity } from './identity';
import { adoptOrphan, dismissUnsent, forgetUnsent, holdEnded, holdStarted, holdUnsent, useUnsentMove } from './unsentMove';

const arne: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'A'.repeat(43) };
const harald: Identity = { playerId: 'p-harald', displayName: 'Harald', credential: 'H'.repeat(43) };
const KEY = 'friendlygames.unsentMove';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetUnsent();
  saveIdentity(arne);
});

describe('the notice of a move that was not sent', () => {
  it('is for the game and the player it was made by, stays until dismissed, and survives a new page in the same tab', () => {
    const { result } = renderHook(() => useUnsentMove('p-arne', 'g-1'));
    expect(result.current).toBeNull();
    act(() => holdStarted('p-arne', 'g-1', 'Qd4'));
    // Still waiting: nothing to tell.
    expect(result.current).toBeNull();
    act(() => holdUnsent('p-arne', 'g-1', 'Qd4', 'left', 1_000));
    expect(result.current).toEqual({ name: 'Qd4', reason: 'left', at: 1_000 });
    // Another game, another player: nothing.
    expect(renderHook(() => useUnsentMove('p-arne', 'g-2')).result.current).toBeNull();
    expect(renderHook(() => useUnsentMove('p-harald', 'g-1')).result.current).toBeNull();
    // A new page (a reload, or coming back to the game) reads it from the tab's storage.
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current).toEqual({ name: 'Qd4', reason: 'left', at: 1_000 });
    act(() => dismissUnsent('p-arne', 'g-1'));
    expect(result.current).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('keeps one for each game, and a move sent or undone leaves none', () => {
    holdUnsent('p-arne', 'g-1', 'Qd4', 'left', 1);
    holdStarted('p-arne', 'g-2', 'O-O');
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current?.name).toBe('Qd4');
    holdEnded('p-arne', 'g-2');
    expect(JSON.parse(sessionStorage.getItem(KEY)!).games).toEqual({ 'g-1': { state: 'unsent', name: 'Qd4', reason: 'left', at: 1 } });
    // Ending a hold never removes a notice that is waiting to be read.
    holdEnded('p-arne', 'g-1');
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current?.name).toBe('Qd4');
  });

  it('a move left waiting by a page that is gone is told as not sent, once the game is opened again', () => {
    holdStarted('p-arne', 'g-1', 'exd8=Q+');
    vi.spyOn(Date, 'now').mockReturnValue(5_000);
    adoptOrphan('p-arne', 'g-1');
    adoptOrphan('p-arne', 'g-2');
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current).toEqual({ name: 'exd8=Q+', reason: 'closed', at: 4_999 });
    // Opening it again does not turn the notice into something else.
    adoptOrphan('p-arne', 'g-1');
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current?.reason).toBe('closed');
    vi.restoreAllMocks();
  });

  it('goes with the session: logging out, or another player entering here, finds nothing', () => {
    const { result } = renderHook(() => useUnsentMove('p-arne', 'g-1'));
    act(() => holdUnsent('p-arne', 'g-1', 'Qd4', 'left'));
    expect(result.current).not.toBeNull();
    act(() => void forgetIdentity(arne.credential));
    expect(result.current).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();

    saveIdentity(arne);
    act(() => holdUnsent('p-arne', 'g-1', 'Qd4', 'left'));
    act(() => void saveIdentity(harald));
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(renderHook(() => useUnsentMove('p-harald', 'g-1')).result.current).toBeNull();
    // The same player saving their identity again (a new name, say) keeps it.
    saveIdentity(arne);
    act(() => holdUnsent('p-arne', 'g-1', 'Qd4', 'left'));
    act(() => void saveIdentity({ ...arne, displayName: 'Arne H' }));
    expect(result.current).not.toBeNull();
  });

  it('another player’s leftover in storage is never shown, and is replaced, not added to', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ playerId: 'p-harald', games: { 'g-1': { state: 'unsent', name: 'Nf6', reason: 'left', at: 1 } } }));
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current).toBeNull();
    holdUnsent('p-arne', 'g-2', 'Qd4', 'left', 2);
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ playerId: 'p-arne', games: { 'g-2': { state: 'unsent', name: 'Qd4', reason: 'left', at: 2 } } });
  });

  it('works for the life of the page where the browser gives no storage, and reads nonsense as nothing', () => {
    sessionStorage.setItem(KEY, '{not json');
    expect(renderHook(() => useUnsentMove('p-arne', 'g-1')).result.current).toBeNull();
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { result } = renderHook(() => useUnsentMove('p-arne', 'g-1'));
    act(() => holdUnsent('p-arne', 'g-1', 'Qd4', 'left', 3));
    expect(result.current).toEqual({ name: 'Qd4', reason: 'left', at: 3 });
    act(() => dismissUnsent('p-arne', 'g-1'));
    expect(result.current).toBeNull();
    set.mockRestore();
    get.mockRestore();
  });
});
