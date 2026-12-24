// The statement store (#189): what a page is told, and how often.
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Statements } from './gameApi';
import { forgetIdentity, saveIdentity } from './identity';
import { beginWrite, forgetStatements, tellStatements, useOwnWrites, useStatementsOf, writeUnanswered } from './statementStore';

const CRED = 'C'.repeat(43);
const state = (text: string | null, version: number): Statements => ({ you: { text, version }, others: [], canPublish: true, canClear: text !== null, limits: { characters: 280, lineBreaks: 2 } });
beforeEach(() => void saveIdentity({ playerId: 'p-arne', displayName: 'Arne', credential: CRED }));
afterEach(() => {
  forgetStatements();
  forgetIdentity(CRED);
});

it('draws a page again only when what the server says has changed: an unchanged poll costs nothing', () => {
  let draws = 0;
  function Shown() {
    draws += 1;
    return <p>{useStatementsOf(CRED, 'g1')?.you.text ?? 'ingenting'}</p>;
  }
  const { container } = render(<Shown />);
  const first = draws;
  act(() => tellStatements(CRED, 'g1', state('Hei', 1)));
  expect(container).toHaveTextContent('Hei');
  const afterChange = draws;
  expect(afterChange).toBeGreaterThan(first);
  // The same again, as a new object each time, the way every poll delivers it.
  for (let i = 0; i < 5; i++) act(() => tellStatements(CRED, 'g1', state('Hei', 1)));
  expect(draws).toBe(afterChange);
  // Another game's statements are another page's.
  act(() => tellStatements(CRED, 'g2', state('Annet spill', 1)));
  expect(container).toHaveTextContent('Hei');
  act(() => tellStatements(CRED, 'g1', state('Hei igjen', 2)));
  expect(container).toHaveTextContent('Hei igjen');
});

it('holds one write at a time: while one is unanswered only that very request may be sent again', () => {
  const first = { requestId: 'r1', expectedVersion: 1, op: 'publish', text: 'Første' } as const;
  expect(beginWrite(CRED, 'g1', first, false)).toBe(true);
  // On its way: nothing else, not even itself.
  expect(beginWrite(CRED, 'g1', first, true)).toBe(false);
  expect(beginWrite(CRED, 'g1', { ...first, requestId: 'r2' }, false)).toBe(false);
  act(() => writeUnanswered(CRED, 'g1', 'r1'));
  // Unanswered: a new write is not taken, a "retry" under another request neither, the same request is.
  expect(beginWrite(CRED, 'g1', { requestId: 'r2', expectedVersion: 1, op: 'clear' }, false)).toBe(false);
  expect(beginWrite(CRED, 'g1', { ...first, requestId: 'r3' }, true)).toBe(false);
  expect(beginWrite(CRED, 'g1', first, false)).toBe(false);
  expect(beginWrite(CRED, 'g1', first, true)).toBe(true);
  // Another game is another matter.
  expect(beginWrite(CRED, 'g2', { ...first, requestId: 'r4' }, false)).toBe(true);
});

it('drops everything when the browser’s identity changes in another tab, and only then', () => {
  const shown = renderHook(() => ({ statements: useStatementsOf(CRED, 'g1'), own: useOwnWrites(CRED, 'g1') }));
  act(() => tellStatements(CRED, 'g1', state('Hei', 1)));
  act(() => void beginWrite(CRED, 'g1', { requestId: 'r1', expectedVersion: 1, op: 'clear' }, false));
  act(() => writeUnanswered(CRED, 'g1', 'r1'));
  expect(shown.result.current.own.write).toMatchObject({ requestId: 'r1', unanswered: true });
  // Another tab saved a one-device chess game: nothing of the session changed.
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.localChess' })));
  expect(shown.result.current.statements?.you.text).toBe('Hei');
  expect(shown.result.current.own.write).toMatchObject({ requestId: 'r1', unanswered: true });
  // Another tab changed who is signed in (here: to the same player again, which a page cannot tell apart).
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' })));
  expect(shown.result.current).toEqual({ statements: null, own: { write: null, cannotTell: false, arrivals: 0 } });
});
