// The Yatzy table's turn controls (#159): where Throw and Score sit on each screen, the bar
// that keeps them (and the dice) at hand while the card is read, where an unconfirmed throw or
// score is shown, and which local choices survive what. The rules and the server calls are
// tested in pages/YatzyPage.test.tsx; this is about the table staying usable around them.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Scripted } from '@shared/yatzy/fixtures.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YatzyPage from './pages/YatzyPage';
import { gameApi, NetworkError, type TableGame } from './shared/gameApi';
import type { Identity } from './shared/identity';
import { table, TABLE_ID } from './test/yatzyTable';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
const FIRST: Scripted[] = [{ throw: [5, 5, 3, 1, 5] }];
const thrown = (mode: 'forced' | 'free' = 'free', players = 2) => table(mode, players, [{ throw: [5, 5, 3, 1, 5] }]);

function show(initial: TableGame) {
  return render(<YatzyPage identity={identity} gameId={TABLE_ID} initial={initial} onIdentityRejected={vi.fn()} />);
}
const top = () => screen.getByRole('region', { name: /^Yatzy: you with/ });
const card = () => screen.getByRole('region', { name: 'Scorecard' });
const tray = () => within(top()).getByRole('group', { name: 'Your dice' });
const die = (n: number) => within(tray()).getByRole('button', { name: new RegExp(`^Die ${n}:`) });
const bar = () => screen.queryByRole('group', { name: 'Your turn' });
const pressed = (group: HTMLElement) => within(group).getAllByRole('button').map((button) => button.getAttribute('aria-pressed') === 'true');
const pick = (row: string) => screen.getByRole('button', { name: new RegExp(`^${row}: would score`) });
const buttons = (name: RegExp) => screen.queryAllByRole('button', { name });
const section = (name: string) => screen.getByRole('heading', { level: 2, name }).closest('details')!;

/** The screen the table is on. Nothing can be pinned where the screen cannot be asked, which is how the other tests run. */
function screenIs(kind: 'phone' | 'wide' | 'short') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') ? kind === 'wide' : kind === 'short',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}
/** Lets a test say when the dice tray has scrolled out of sight, or back. */
function watchTray() {
  let report: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  return (inSight: boolean) => act(() => report?.([{ isIntersecting: inSight }]));
}

beforeEach(() => {
  vi.spyOn(gameApi, 'getGame').mockImplementation(() => new Promise(() => {}));
  vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, yatzyResignation: true, legacyStarts: 'refused' } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.style.scrollPaddingBottom = '';
});

describe('Free on a phone: the pinned turn bar', () => {
  beforeEach(() => screenIs('phone'));

  it('is not there before the first throw: the one thing to do is under the dice', () => {
    show(table('free', 2));
    expect(bar()).not.toBeInTheDocument();
    expect(within(top()).getByRole('button', { name: 'Throw the dice' })).toBeEnabled();
  });

  it('carries the one Throw and the one Score once the dice are thrown, with the chosen row named', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockResolvedValue({ game: table('free', 2, [...FIRST, { score: 'fives' }]), duplicate: false });
    show(thrown());

    const turn = bar()!;
    expect(card()).toContainElement(turn); // it belongs to the card it scrolls over
    expect(within(turn).getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
    expect(within(turn).getByRole('button', { name: 'Throw all five again' })).toHaveTextContent(/^Throw all five$/);
    expect(within(turn).getByRole('button', { name: 'Pick a row' })).toBeDisabled();
    expect(within(turn).getByText('Tap a number on your card to choose a row.')).toBeInTheDocument();
    // Never two of either: nothing under the dice repeats what the bar has.
    expect(buttons(/throw/i)).toHaveLength(1);
    expect(within(top()).queryByRole('button', { name: /throw|score|pick a row/i })).not.toBeInTheDocument();

    await user.click(pick('Fives'));
    const score = within(turn).getByRole('button', { name: 'Score 15 in Fives' });
    expect(score).toHaveTextContent('Score 15Fives');
    expect(within(turn).getByText('Banks 2 throws for later.')).toBeInTheDocument();
    expect(buttons(/^Score/)).toHaveLength(1);
    await user.click(score);
    expect(submit).toHaveBeenCalledWith(identity.credential, TABLE_ID, UUID, 1, { type: 'score', row: 'fives' });
    // The turn is over: no bar for someone else's turn.
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('says in the bar what another throw costs, and why it cannot be made', async () => {
    const user = userEvent.setup();
    // Three throws used, one banked from an earlier turn.
    const banked = table('free', 2, [
      { throw: [1, 1, 1, 2, 3] },
      { score: 'ones' },
      { throw: [6, 6, 6, 1, 2] },
      { score: 'sixes' },
      { throw: [5, 5, 3, 1, 5] },
      { throw: [5, 5, 3, 2, 5], keep: [0, 1, 2, 4] },
      { throw: [5, 5, 3, 4, 5], keep: [0, 1, 2, 4] },
    ]);
    show(banked);
    const again = within(bar()!).getByRole('button', { name: 'Keep 4, throw 1 again' });
    expect(again).toBeEnabled();
    expect(again).toHaveAccessibleDescription('Another throw uses 1 of your 2 banked throws.');
    await user.click(die(4));
    expect(within(bar()!).getByRole('button', { name: 'Keep 5, throw 0 again' })).toBeDisabled();
    expect(within(bar()!).getByText('Keep at most four dice to throw again.')).toBeInTheDocument();
  });

  it('shows the dice in the bar once the tray has scrolled away: the same dice, the same holds', async () => {
    const scrolled = watchTray();
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockReturnValue(new Promise(() => {}));
    show(thrown());
    expect(screen.queryByRole('group', { name: 'Dice in the turn bar' })).not.toBeInTheDocument();
    await user.click(die(1));

    await scrolled(false);
    const mini = within(bar()!).getByRole('group', { name: 'Dice in the turn bar' });
    expect(within(mini).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Die 1: 5', 'Die 2: 5', 'Die 3: 3', 'Die 4: 1', 'Die 5: 5']);
    expect(pressed(mini)).toEqual([true, false, false, false, false]);
    // Keeping by keyboard in the bar is keeping in the tray.
    within(mini).getByRole('button', { name: 'Die 2: 5' }).focus();
    await user.keyboard(' ');
    within(mini).getByRole('button', { name: 'Die 5: 5' }).focus();
    await user.keyboard('{Enter}');
    expect(pressed(mini)).toEqual([true, true, false, false, true]);
    expect(pressed(tray())).toEqual([true, true, false, false, true]);
    expect(within(mini).getByRole('button', { name: 'Die 2: 5' })).toHaveTextContent('Kept');

    // Back in sight, the bar gives the room back; the holds are where they were.
    await scrolled(true);
    expect(screen.queryByRole('group', { name: 'Dice in the turn bar' })).not.toBeInTheDocument();
    expect(pressed(tray())).toEqual([true, true, false, false, true]);
    await scrolled(false);
    await user.click(within(bar()!).getByRole('button', { name: 'Keep 3, throw 2 again' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, TABLE_ID, UUID, 1, { type: 'throw', keep: [0, 1, 4] });
  });

  it('an unconfirmed throw lives in the bar with Retry and Cancel; nothing new can be done until it is resolved', async () => {
    const scrolled = watchTray();
    const user = userEvent.setup();
    const after = table('free', 2, [...FIRST, { throw: [5, 5, 6, 2, 5], keep: [0, 1, 4] }]);
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValue({ game: after, duplicate: true });
    show(thrown());
    await user.click(die(1));
    await user.click(die(2));
    await user.click(die(5));
    await user.click(pick('Fives'));
    await scrolled(false);
    await user.click(within(bar()!).getByRole('button', { name: 'Keep 3, throw 2 again' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t confirm whether your throw was saved: the game server didn’t answer. Retrying is safe; it won’t roll or cost a banked throw twice.');
    expect(bar()).toContainElement(alert);
    expect(screen.getAllByRole('alert')).toHaveLength(1); // said once, where it cannot scroll away
    expect(within(top()).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    // The bar is the outcome now: its dice are shown and cannot be changed, Throw and Score are gone.
    const mini = within(bar()!).getByRole('group', { name: 'Dice in the turn bar' });
    for (const button of [...within(mini).getAllByRole('button'), ...within(tray()).getAllByRole('button')]) expect(button).toBeDisabled();
    expect(pressed(mini)).toEqual([true, true, false, false, true]);
    expect(buttons(/throw|^Score|pick a row/i)).toHaveLength(0);
    // Every other new action on the page waits too.
    expect(pick('Sixes')).toBeDisabled();
    expect(within(section('Table')).getByRole('button', { name: 'Resign from this table…', hidden: true })).toBeDisabled();

    await user.click(within(bar()!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(within(bar()!).getByRole('button', { name: 'Keep 3, throw 2 again' })).toBeEnabled();
    expect(within(tray()).getByRole('button', { name: 'Die 3: 6' })).toBeInTheDocument();
  });

  it('an unconfirmed score lives in the bar too, keeps its row, and Cancel gives the turn back as the server has it', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockRejectedValue(new NetworkError('lost'));
    show(thrown());
    await user.click(pick('Fives'));
    await user.click(within(bar()!).getByRole('button', { name: 'Score 15 in Fives' }));
    const alert = await screen.findByRole('alert');
    expect(bar()).toContainElement(alert);
    expect(alert).toHaveTextContent('Couldn’t confirm whether your score was saved');
    expect(screen.getByRole('row', { name: /^Fives/ })).toHaveClass('scorecard-chosen');

    vi.mocked(gameApi.getGame).mockResolvedValue({ game: thrown() });
    await user.click(within(bar()!).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(submit).toHaveBeenCalledTimes(1);
    expect(within(bar()!).getByRole('button', { name: 'Score 15 in Fives' })).toBeEnabled(); // the row was still the player's choice
  });

  it('keeps room for itself when the page scrolls to a focused control, and gives it back when it goes', () => {
    const view = show(thrown());
    expect(document.documentElement.style.scrollPaddingBottom).toMatch(/^\d+px$/);
    view.unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });

  it('is not shown to someone watching another player’s turn', () => {
    show(table('free', 2, FIRST, { yourSeat: 'p2' }));
    expect(bar()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /throw|^Score/i })).not.toBeInTheDocument();
    expect(within(top()).getByRole('group', { name: 'Arne’s dice' })).toBeInTheDocument();
  });
});

describe('where no bar is pinned', () => {
  it('Free beside the card on a wide screen: Throw and Score side by side under the dice, and an unconfirmed action there too', async () => {
    screenIs('wide');
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'submitTableAction').mockRejectedValue(new NetworkError('lost'));
    show(thrown());
    expect(bar()).not.toBeInTheDocument();
    expect(within(top()).getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
    expect(within(top()).getByRole('button', { name: 'Pick a row to score' })).toBeDisabled();
    await user.click(pick('Fives'));
    const score = within(top()).getByRole('button', { name: 'Score 15 in Fives' });
    expect(buttons(/^Score/)).toHaveLength(1);
    await user.click(score);
    const alert = await screen.findByRole('alert');
    expect(top()).toContainElement(alert);
    expect(alert.closest('details')).toBeNull();
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(within(top()).getByRole('button', { name: 'Throw all five again' })).toBeDisabled();
  });

  it('Forced on a phone: one row is possible, so Throw and Score sit under the dice and the row is marked on the card', async () => {
    screenIs('phone');
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockResolvedValue({ game: table('forced', 2, [...FIRST, { score: 'ones' }]), duplicate: false });
    show(thrown('forced'));
    expect(bar()).not.toBeInTheDocument();
    expect(within(top()).getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
    expect(within(top()).getByText('Banks 2 throws for later. Forced order: this is your next row.')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /^Ones/ })).toHaveClass('scorecard-next');
    expect(screen.getByRole('row', { name: /^Twos/ })).not.toHaveClass('scorecard-next');
    await user.click(within(top()).getByRole('button', { name: 'Score 1 in Ones' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, TABLE_ID, UUID, 1, { type: 'score', row: 'ones' });
  });

  it('Free on a screen too low for a bar: Throw stays under the dice, Score sits under the card, unpinned', async () => {
    screenIs('short');
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'submitTableAction').mockRejectedValue(new NetworkError('lost'));
    show(thrown());
    expect(bar()).not.toBeInTheDocument();
    expect(within(top()).getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
    expect(within(top()).queryByRole('button', { name: /^Score|pick a row/i })).not.toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Pick a row to score' })).toBeDisabled();
    await user.click(pick('Fives'));
    await user.click(within(card()).getByRole('button', { name: 'Score 15 in Fives' }));
    expect(top()).toContainElement(await screen.findByRole('alert')); // under the dice, as on a wide screen
  });

  it('the offline warning and a table that changed first are said under the dice, never inside a section', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(gameApi.getGame).mockRejectedValue(new NetworkError('offline'));
    show(thrown());
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    const warning = await screen.findByText('Can’t reach the game server. Showing the last saved table.');
    expect(top()).toContainElement(warning);
    expect(warning.closest('details')).toBeNull();
  });
});

describe('what is kept of a turn in progress', () => {
  it('held dice and the picked row stay through a refresh that changes nothing, sections opening, and someone else resigning', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const mine = table('free', 3, FIRST);
    const get = vi.mocked(gameApi.getGame).mockResolvedValue({ game: mine });
    const submit = vi.spyOn(gameApi, 'submitTableAction').mockReturnValue(new Promise(() => {}));
    show(mine);
    await user.click(die(1));
    await user.click(die(2));
    await user.click(pick('Fives'));
    const chosen = () => [pressed(tray()), screen.getByRole('row', { name: /^Fives/ }).className];
    const before = chosen();

    await act(() => vi.advanceTimersByTimeAsync(4_100)); // the same table again
    expect(get).toHaveBeenCalled();
    expect(chosen()).toEqual(before);
    await user.click(screen.getByRole('heading', { name: 'Table' }));
    await user.click(screen.getByRole('heading', { name: 'How this Yatzy works' }));
    await user.click(screen.getByRole('heading', { name: 'Table' }));
    expect(chosen()).toEqual(before);

    // William resigns while Arne is choosing: a newer revision, the same moment of Arne's turn.
    const resigned = table('free', 3, [...FIRST, { resign: 2 }]);
    expect(resigned.revision).toBeGreaterThan(mine.revision);
    get.mockResolvedValue({ game: resigned });
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    expect(screen.getByRole('columnheader', { name: /William/ })).toHaveTextContent('Resigned');
    expect(chosen()).toEqual(before);
    await user.click(screen.getByRole('button', { name: 'Score 15 in Fives' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, TABLE_ID, UUID, resigned.revision, { type: 'score', row: 'fives' });
  });

  it('they go when the dice are thrown again: the holds become what the server kept, and the row is picked anew', async () => {
    const user = userEvent.setup();
    const again = table('free', 2, [...FIRST, { throw: [5, 5, 6, 2, 5], keep: [0, 1, 4] }]);
    vi.spyOn(gameApi, 'submitTableAction').mockResolvedValue({ game: again, duplicate: false });
    show(thrown());
    await user.click(die(1));
    await user.click(die(2));
    await user.click(die(5));
    await user.click(pick('Chance'));
    await user.click(screen.getByRole('button', { name: 'Keep 3, throw 2 again' }));
    expect(await screen.findByText(/^Throw 2 of 3/)).toBeInTheDocument();
    expect(pressed(tray())).toEqual([true, true, false, false, true]);
    expect(screen.getByRole('row', { name: /^Chance/ })).not.toHaveClass('scorecard-chosen');
    expect(screen.getByRole('button', { name: 'Pick a row to score' })).toBeDisabled();
  });

  it('they do not come back in a later round with the same seat, the same throw number and even the same dice', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const get = vi.mocked(gameApi.getGame);
    show(thrown());
    await user.click(die(1));
    await user.click(die(3));
    await user.click(pick('Fives'));
    expect(screen.getByRole('button', { name: 'Score 15 in Fives' })).toBeEnabled();

    // The turn was finished on another device, Harald played, and Arne has thrown the very same dice.
    const nextRound = table('free', 2, [...FIRST, { score: 'chance' }, { throw: [6, 6, 6, 1, 2] }, { score: 'sixes' }, { throw: [5, 5, 3, 1, 5] }]);
    expect([nextRound.yatzy.current, nextRound.yatzy.turn.throws, nextRound.yatzy.turn.dice]).toEqual(['p1', 1, [5, 5, 3, 1, 5]]);
    get.mockResolvedValue({ game: nextRound });
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    await waitFor(() => expect(within(screen.getByRole('row', { name: /^Chance/ })).getAllByRole('cell')[0]).toHaveTextContent('19')); // Chance is on the card now
    expect(pressed(tray())).toEqual([false, false, false, false, false]);
    expect(screen.getByRole('row', { name: /^Fives/ })).not.toHaveClass('scorecard-chosen');
    expect(screen.getByRole('button', { name: 'Pick a row to score' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
  });

  it('they go with the turn: the next player’s dice never show this player’s holds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show(thrown());
    await user.click(die(4));
    vi.mocked(gameApi.getGame).mockResolvedValue({ game: table('free', 2, [...FIRST, { score: 'chance' }, { throw: [6, 6, 6, 1, 2] }]) });
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    const theirs = await within(top()).findByRole('group', { name: 'Harald’s dice' });
    expect(pressed(theirs)).toEqual([false, false, false, false, false]);
    for (const button of within(theirs).getAllByRole('button')) expect(button).toBeDisabled();
  });
});

describe('the rest of the table', () => {
  it('has leaving the table and the rules as named sections under the card, closed until asked for', async () => {
    const user = userEvent.setup();
    show(thrown('free', 3));
    expect(await screen.findByRole('heading', { level: 2, name: 'Table' })).toBeInTheDocument();
    for (const name of ['Table', 'How this Yatzy works']) {
      expect(card()).toContainElement(section(name));
      expect(section(name)).not.toHaveAttribute('open');
    }
    await user.click(screen.getByRole('heading', { name: 'Table' }));
    await user.click(within(section('Table')).getByRole('button', { name: 'Resign from this table…' }));
    expect(within(section('Table')).getByRole('group', { name: 'Confirm resigning from the table' })).toHaveTextContent('Harald and William play on.');
    await user.click(screen.getByRole('heading', { name: 'How this Yatzy works' }));
    expect(within(section('How this Yatzy works')).getByText(/Free: score any empty row you like\./)).toBeVisible();
  });
});
