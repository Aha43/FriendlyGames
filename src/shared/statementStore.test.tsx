// The statement store (#189): what a page is told, and how often.
import { act, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Statements } from './gameApi';
import { forgetStatements, tellStatements, useStatementsOf } from './statementStore';

const CRED = 'C'.repeat(43);
const state = (text: string | null, version: number): Statements => ({ you: { text, version }, others: [], canPublish: true, canClear: text !== null, limits: { characters: 280, lineBreaks: 2 } });
afterEach(() => forgetStatements());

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
