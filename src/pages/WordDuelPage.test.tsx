// The Word duel page (#177) against views made by the server's own adapter (src/test/duelGame.ts):
// what a player is shown is exactly what the API would send them. The other player's word is in
// none of those views until the game has ended with a result, so nothing here could show it.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, gameApi, NetworkError, type DuelGame } from '../shared/gameApi';
import { forgetIdentity, saveIdentity, type Identity } from '../shared/identity';
import { duel, DUEL_ID, LOCKED, WRONG, type Play } from '../test/duelGame';
import { forgetStarts } from '../shared/contract';
import { forgetStatements, tellStatements } from '../shared/statementStore';
import WordDuelPage from './WordDuelPage';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
const guesses = (seat: 0 | 1, words: string[]): Play[] => words.map((word) => ['guess', seat, word]);

function show(initial: DuelGame) {
  const onIdentityRejected = vi.fn();
  const view = render(<WordDuelPage identity={identity} gameId={DUEL_ID} initial={initial} onIdentityRejected={onIdentityRejected} />);
  return { onIdentityRejected, ...view };
}
const status = () => screen.getAllByRole('status')[0];
const letters = () => screen.getByRole('group', { name: 'Letters' });
const key = (letter: string) => within(letters()).getByRole('button', { name: new RegExp(`^${letter}(,|$)`) });
const guessButton = () => within(letters()).getByRole('button', { name: 'Guess' });
const row = (n: number) => screen.getByRole('group', { name: new RegExp(`^Guess ${n}[:,]`) });
const tiles = (n: number) => within(row(n)).queryAllByRole('img').map((tile) => tile.getAttribute('aria-label'));
const everythingStored = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.location.href]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  localStorage.clear();
  saveIdentity(identity);
  vi.spyOn(gameApi, 'getGame').mockImplementation(() => new Promise(() => {}));
  vi.spyOn(gameApi, 'contract').mockResolvedValue({ contract: { level: 3, challenges: true, wordDuel: true, legacyStarts: 'refused' } });
  vi.spyOn(gameApi, 'listChallenges').mockResolvedValue({ incoming: [], outgoing: [], limit: 20 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('writing a statement at a duel (#189)', () => {
  it('letters and Enter typed in the statement editor reach neither the board nor the server as a guess', async () => {
    const user = userEvent.setup();
    forgetStarts();
    vi.mocked(gameApi.contract).mockResolvedValue({ contract: { level: 3, challenges: true, wordDuel: true, statements: true, legacyStarts: 'refused' } });
    const submit = vi.spyOn(gameApi, 'submitDuelAction');
    const write = vi.spyOn(gameApi, 'writeStatement');
    show(duel(LOCKED));
    await user.keyboard('slot');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOT');
    await act(async () => tellStatements(identity.credential, DUEL_ID, { you: { text: null, version: 0 }, others: [], canPublish: true, canClear: false, limits: { characters: 280, lineBreaks: 2 } }));
    await user.click(await screen.findByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    const editor = screen.getByLabelText('Your statement');
    expect(editor).toHaveFocus();
    await user.keyboard('h{Enter}crane{Enter}{Backspace}');
    expect(editor).toHaveValue('h\ncrane');
    // The board's draft is as it was: no fifth letter, nothing erased, nothing sent.
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOT');
    expect(submit).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent('Your guess · 6 left');
    // Leaving the editor gives the keys back to the board.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' })));
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
    forgetStatements();
    forgetStarts();
  });
});

describe('choosing a word', () => {
  it('explains the game, shows the spelling that will be locked, and locks only on an explicit yes', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([['word', 0, 'GRÅTE']], 'p1', 'no'), duplicate: false });
    show(duel([], 'p1', 'no'));

    expect(screen.getByRole('region', { name: 'Word duel with Harald' })).toBeInTheDocument();
    expect(screen.getByText('Word duel · Norwegian')).toBeInTheDocument();
    expect(status()).toHaveTextContent('Choose a word for Harald');
    expect(screen.getByText(/Harald: choosing a word\. Guessing starts when you have both locked a word\./)).toBeInTheDocument();
    const input = screen.getByLabelText('Your word for Harald');
    // Five letters of the language, no dictionary, trust, and what a reload does: all said by the field.
    expect(input).toHaveAccessibleDescription(/Five letters, A–Z and Æ, Ø, Å\. No list of words is checked.*agree between you to use ordinary words.*reloading loses what you have typed/);
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).not.toHaveAttribute('name');
    expect(screen.getByRole('button', { name: 'Check spelling' })).toBeDisabled();

    // Typed lower case, the Å as A with a combining ring: shown as it will be locked.
    await user.type(input, ' gra\u030ate');
    await user.click(screen.getByRole('button', { name: 'Check spelling' }));
    const confirm = screen.getByRole('group', { name: 'Lock this word?' });
    expect(within(confirm).getByRole('group', { name: 'Your word: GR\u00c5TE' })).toBeInTheDocument();
    expect(confirm).toHaveTextContent('It cannot be changed afterwards. Harald gets six guesses at it, and sees it only when you have both finished.');
    expect(within(confirm).getByText('Lock this word?')).toHaveFocus();
    expect(submit).not.toHaveBeenCalled();

    // Changing it goes back to the field with what was typed.
    await user.click(within(confirm).getByRole('button', { name: 'Change it' }));
    expect(screen.getByLabelText('Your word for Harald')).toHaveValue(' gra\u030ate');
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Check spelling' }));
    await user.click(screen.getByRole('button', { name: 'Lock GR\u00c5TE' }));

    // One request: the canonical word, a request ID, and no revision of any kind.
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(identity.credential, DUEL_ID, UUID, { type: 'word', word: 'GR\u00c5TE' });
    // Locked: the owner's words, the player's own word, and nothing to change it with.
    await waitFor(() => expect(status()).toHaveTextContent('Word locked—waiting for your opponent.'));
    expect(screen.getByRole('group', { name: 'Your word: GR\u00c5TE' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Your word for Harald')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Lock|Change it|Check spelling/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Harald: choosing a word\. You each get six guesses once Harald has locked a word too\./)).toBeInTheDocument();
  });

  it('keeps the word out of the browser’s storage and the address, before and after it is locked', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([['word', 0, 'QUILT']]), duplicate: false });
    const before = everythingStored();
    show(duel([]));
    await user.type(screen.getByLabelText('Your word for Harald'), 'quilt');
    expect(everythingStored()).toBe(before);
    await user.click(screen.getByRole('button', { name: 'Check spelling' }));
    expect(everythingStored()).toBe(before);
    await user.click(screen.getByRole('button', { name: 'Lock QUILT' }));
    await waitFor(() => expect(status()).toHaveTextContent('Word locked'));
    expect(everythingStored()).toBe(before);
    expect(everythingStored()).not.toMatch(/quilt/i);
  });

  it('says what is wrong with a word that is not five letters of the language, without sending or repeating it', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction');
    show(duel([]));
    const input = screen.getByLabelText('Your word for Harald');
    for (const [typed, message] of [['plan', 'A word has exactly 5 letters.'], ['plånt', 'Only the letters A–Z can be used.'], ['pl4nt', 'Only the letters A–Z can be used.']]) {
      await user.clear(input);
      await user.type(input, typed);
      await user.click(screen.getByRole('button', { name: 'Check spelling' }));
      const alert = screen.getAllByRole('alert').find((el) => el.textContent);
      expect(alert).toHaveTextContent(message);
      expect(alert?.textContent).not.toContain(typed);
      expect(screen.queryByRole('group', { name: 'Lock this word?' })).not.toBeInTheDocument();
    }
    expect(submit).not.toHaveBeenCalled();
    // What the server refuses is shown the same way, and the word can be changed.
    submit.mockRejectedValue(new ApiError(422, 'word_letters', 'Only the letters A–Z can be used.'));
    await user.clear(input);
    await user.type(input, 'plant');
    await user.click(screen.getByRole('button', { name: 'Check spelling' }));
    await user.click(screen.getByRole('button', { name: 'Lock PLANT' }));
    expect(await screen.findByText('Only the letters A–Z can be used.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change it' })).toBeEnabled();
  });

  it('shows that the other player has locked, and nothing of their word', () => {
    show(duel([['word', 1, 'CRANE']]));
    expect(screen.getByText(/Harald: word locked\. Guessing starts when you lock yours\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('CRANE');
  });

  it('can be left before both words are locked: asked once, and it ends with no result and no word', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([['word', 0, 'PLANT'], ['leave', 0]]), duplicate: false });
    show(duel([['word', 0, 'PLANT']]));
    await user.click(screen.getByText('Game'));
    expect(screen.queryByRole('button', { name: /Resign/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Leave game…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm leaving the game' });
    expect(confirm).toHaveTextContent('Leave this game? It ends with no result: nobody wins or loses, and it is not counted. Your locked word is removed and is never shown to Harald. Harald is told that you left.');
    expect(submit).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Stay' }));
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Leave game…' }));
    await user.click(screen.getByRole('button', { name: 'Leave game' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, DUEL_ID, UUID, { type: 'leave' });

    await waitFor(() => expect(status()).toHaveTextContent('No result'));
    expect(screen.getByText('You left before both words were locked.')).toBeInTheDocument();
    expect(screen.getByText(/Nobody won and nobody lost: this game is not counted in your results\. No word from it is kept/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('PLANT');
    expect(screen.queryByRole('group', { name: /board/ })).not.toBeInTheDocument();
  });

  it('is not turned into a resignation when the second word arrives first: the player is shown the game and decides again', async () => {
    const user = userEvent.setup();
    const on = duel(LOCKED);
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new ApiError(409, 'phase_changed', 'Both words are locked now: leaving would be a resignation.', on));
    show(duel([['word', 0, 'PLANT']]));
    await user.click(screen.getByText('Game'));
    await user.click(screen.getByRole('button', { name: 'Leave game…' }));
    await user.click(screen.getByRole('button', { name: 'Leave game' }));
    expect(await screen.findByText(/A word was locked just before that, so the game is on and can no longer be left\. Nothing was resigned for you/)).toBeInTheDocument();
    // One request, and it was the leave: nothing else was sent in its place.
    expect(submit).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent('Your guess · 6 left');
    expect(screen.queryByRole('group', { name: /Confirm/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resign…' })).toBeEnabled();
  });
});

describe('guessing', () => {
  it('has a board of six rows, the letters of the language on four rows, and counts the guesses left', () => {
    show(duel([['word', 0, 'GRÅTE'], ['word', 1, 'ØRRET'], ...guesses(0, ['SLÅTT'])], 'p1', 'no'));
    expect(status()).toHaveTextContent('Your guess · 5 left');
    expect(screen.getByRole('group', { name: 'Your board: 1 of 6 guesses made' })).toBeInTheDocument();
    expect([1, 2, 3, 4, 5, 6].map((n) => row(n).getAttribute('aria-label'))).toEqual([
      'Guess 1: SLÅTT', 'Guess 2: nothing typed yet', 'Guess 3: not made', 'Guess 4: not made', 'Guess 5: not made', 'Guess 6: not made',
    ]); // prettier-ignore
    const rows = [...letters().querySelectorAll('.duel-key-row')].map((el) => [...el.querySelectorAll('button')].map((b) => b.textContent!.replace(/[✓◦]/g, '')));
    expect(rows).toEqual([[...'QWERTYUIOP'], [...'ASDFGHJKL'], [...'ZXCVBNM'], ['Guess', 'Æ', 'Ø', 'Å', '⌫ Delete']]);
    expect(screen.getByText(/Your word for Harald:/)).toHaveTextContent('Your word for Harald: GRÅTE · Harald: still guessing');
  });

  it('an English game has no Æ, Ø or Å, and does not take them from the keyboard', async () => {
    const user = userEvent.setup();
    show(duel(LOCKED));
    expect([...letters().querySelectorAll('.duel-key-row-last button')].map((b) => b.textContent)).toEqual(['Guess', '⌫ Delete']);
    await user.keyboard('såløx');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLX');
  });

  it('takes a guess by touch or by keyboard, Æ Ø Å included, and sends it once with its own number', async () => {
    const user = userEvent.setup();
    const open: Play[] = [['word', 0, 'GRÅTE'], ['word', 1, 'ØRRET']];
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([...open, ...guesses(0, ['BÆRER'])], 'p1', 'no'), duplicate: false });
    show(duel(open, 'p1', 'no'));

    expect(guessButton()).toBeDisabled();
    expect(within(letters()).getByRole('button', { name: 'Delete the last letter' })).toBeDisabled();
    // By touch: B, Æ, then one too many deleted again.
    await user.click(key('B'));
    await user.click(key('Æ'));
    await user.click(key('X'));
    await user.click(within(letters()).getByRole('button', { name: 'Delete the last letter' }));
    // By keyboard: lower case, and Backspace.
    await user.keyboard('rq{Backspace}er');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: BÆRER');
    // A sixth letter is not taken.
    await user.keyboard('z');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: BÆRER');
    expect(submit).not.toHaveBeenCalled();
    // Enter sends the guess also while a letter button still has focus from the tap: it is not
    // a second press of that button. Space is.
    expect(within(letters()).getByRole('button', { name: 'Delete the last letter' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(identity.credential, DUEL_ID, UUID, { type: 'guess', word: 'BÆRER', attempt: 1 });
    // The server's clues, each said in words and marked, never by colour alone.
    await waitFor(() => expect(status()).toHaveTextContent('Your guess · 5 left'));
    expect(tiles(1)).toEqual(['B: not in the word', 'Æ: not in the word', 'R: right place', 'E: right place', 'R: elsewhere in the word']);
    expect([...row(1).querySelectorAll('.duel-tile')].map((tile) => tile.querySelector('.duel-mark')?.textContent ?? '')).toEqual(['', '', '✓', '✓', '◦']);
    // The next row is empty: what was typed went with the guess.
    expect(row(2)).toHaveAccessibleName('Guess 2: nothing typed yet');
    // The keyboard remembers the best the player's own guesses have said about each letter.
    expect(key('R')).toHaveAccessibleName('R, right place');
    expect(key('B')).toHaveAccessibleName('B, not in the word');
    expect(key('A')).toHaveAccessibleName('A');
    expect(screen.getByText('Guess 1. BÆRER: B not in the word, Æ not in the word, R right place, E right place, R elsewhere in the word.')).toHaveAttribute('aria-live', 'polite');
  });

  it('takes Å, Æ and Ø typed with Option or AltGr, and leaves Ctrl and ⌘ shortcuts alone', () => {
    show(duel([['word', 0, 'GRÅTE'], ['word', 1, 'ØRRET']], 'p1', 'no'));
    const press = (key: string, modifiers: KeyboardEventInit = {}) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key, ...modifiers })));
    // Option+A on a Mac with a US keyboard; AltGr on Windows reports Ctrl and Alt together.
    press('å', { altKey: true });
    press('æ', { altKey: true, ctrlKey: true });
    press('ø');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: ÅÆØ');
    // Shortcuts are the browser's: ⌘R, Ctrl+A.
    press('r', { metaKey: true });
    press('a', { ctrlKey: true });
    // Option with a letter gives a sign on those keyboards, which is no letter of the language.
    press('®', { altKey: true });
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: ÅÆØ');
  });

  it('sends one guess however the button is pressed, tapped twice or Enter held down', async () => {
    const user = userEvent.setup();
    const answer = deferred<{ game: DuelGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockReturnValue(answer.promise);
    show(duel(LOCKED));
    await user.keyboard('sloth');
    const press = guessButton();
    await user.dblClick(press);
    await user.keyboard('{Enter}{Enter}');
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true })));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent('Sending your guess…');
    // While it is on its way nothing can be typed or sent.
    for (const button of within(letters()).getAllByRole('button')) expect(button).toBeDisabled();
    await user.keyboard('abc');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
    await act(async () => answer.resolve({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]), duplicate: false }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(row(1)).toHaveAccessibleName('Guess 1: SLOTH');
  });

  it('takes no keys for the board while resignation is being asked: Enter on the question sends no guess', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]), duplicate: false });
    show(duel(LOCKED));
    await user.keyboard('slot');
    await user.click(screen.getByText('Game', { exact: true }));
    await user.click(screen.getByRole('button', { name: 'Resign…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm resignation' });
    expect(within(confirm).getByText(/Resign this game\?/)).toHaveFocus();
    // A fifth letter, Enter, Backspace: none of them is the board's while the question is open.
    await user.keyboard('h{Enter}{Backspace}');
    expect(submit).not.toHaveBeenCalled();
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOT');
    expect(confirm).toBeInTheDocument();
    // With the full guess typed first, the same: Enter on the question uses no attempt.
    await user.click(within(confirm).getByRole('button', { name: 'Keep playing' }));
    await user.keyboard('h');
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
    await user.click(screen.getByRole('button', { name: 'Resign…' }));
    expect(screen.getByText(/Resign this game\?/)).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(submit).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent('Your guess · 6 left');
    // Answered no, the board has its keys back.
    await user.click(screen.getByRole('button', { name: 'Keep playing' }));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(identity.credential, DUEL_ID, UUID, { type: 'guess', word: 'SLOTH', attempt: 1 });
  });

  it('does not claim a word was never saved when setup ended after its answer was lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new NetworkError('Could not reach the game server.'));
    // The lock did arrive; then Harald left, which removes every locked word.
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: duel([['word', 0, 'PLANT'], ['leave', 1]]) });
    show(duel([]));
    await user.type(screen.getByLabelText('Your word for Harald'), 'plant');
    await user.click(screen.getByRole('button', { name: 'Check spelling' }));
    await user.click(screen.getByRole('button', { name: 'Lock PLANT' }));
    await screen.findByText(/Couldn’t confirm whether your word was locked/);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_100)));
    await waitFor(() => expect(status()).toHaveTextContent('No result'));
    expect(screen.getByText('Harald left before both words were locked.')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(screen.queryByText(/was not saved/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Setup ended before your lock was confirmed\. Words locked during setup are removed when it ends, so it can’t be told now whether yours arrived\. Either way it is gone, and it was shown to nobody\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
    // The word itself is not on the page.
    expect(document.body).not.toHaveTextContent('PLANT');
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/Setup ended before/)).not.toBeInTheDocument();
  });

  it('sends one guess for two key presses that arrive before the page has drawn the first', async () => {
    const user = userEvent.setup();
    const answer = deferred<{ game: DuelGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockReturnValue(answer.promise);
    show(duel(LOCKED));
    await user.keyboard('sloth');
    // Both in one turn of the browser: the page has had no chance to show "Sending" in between.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(submit).toHaveBeenCalledTimes(1);
    await act(async () => answer.resolve({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]), duplicate: false }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('after an answer that never came, tries again with the same request and the same guess, and never by itself', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValueOnce(new NetworkError('Could not reach the game server.'));
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    const alert = await screen.findByText(/Couldn’t confirm whether your guess was saved: the game server didn’t answer\. Trying again is safe; it won’t use a second guess\./);
    expect(alert.closest('[role="alert"]')).toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
    // Nothing else can be sent meanwhile: the keys are off, and typing changes nothing.
    expect(guessButton()).toBeDisabled();
    await user.keyboard('{Backspace}{Backspace}xy{Enter}');
    expect(submit).toHaveBeenCalledTimes(1);

    submit.mockResolvedValueOnce({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]), duplicate: true });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    await waitFor(() => expect(row(1)).toHaveAccessibleName('Guess 1: SLOTH'));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(status()).toHaveTextContent('Your guess · 5 left');
  });

  it('says so when another guess took that place first, and neither resends the lost one nor calls it saved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new NetworkError('Could not reach the game server.'));
    // Another tab of the same player guessed BRICK as the first guess meanwhile.
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: duel([...LOCKED, ...guesses(0, ['BRICK'])]) });
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    await screen.findByText(/Couldn’t confirm whether your guess was saved/);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_100)));
    await waitFor(() => expect(row(1)).toHaveAccessibleName('Guess 1: BRICK'));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(screen.getByText(/Something else was saved for you before that arrived.*what you\s+sent from here was not saved/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
    // The player goes on from the board as it is.
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/Something else was saved/)).not.toBeInTheDocument();
    expect(row(2)).toHaveAccessibleName('Guess 2: nothing typed yet');
    expect(status()).toHaveTextContent('Your guess · 5 left');
  });

  it('finds out from the board itself that a guess whose answer was lost did arrive, without sending it again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new NetworkError('Could not reach the game server.'));
    const read = vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]) });
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    await screen.findByText(/Couldn’t confirm whether your guess was saved/);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_100)));
    expect(read).toHaveBeenCalled();
    await waitFor(() => expect(row(1)).toHaveAccessibleName('Guess 1: SLOTH'));
    expect(screen.queryByText(/Couldn’t confirm/)).not.toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(guessButton()).toBeDisabled();
    expect(key('S')).toBeEnabled();
    expect(row(2)).toHaveAccessibleName('Guess 2: nothing typed yet');
  });

  it('is shown its own board again when the guess was not the next one, and nothing is resent', async () => {
    const user = userEvent.setup();
    const now = duel([...LOCKED, ...guesses(0, ['BRICK'])]);
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new ApiError(409, 'stale_progress', 'Your board has changed. Look at it again before you guess.', now));
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    expect(await screen.findByText(/Your board had changed before that guess arrived.*that guess was not made\./)).toBeInTheDocument();
    expect(row(1)).toHaveAccessibleName('Guess 1: BRICK');
    expect(row(2)).toHaveAccessibleName('Guess 2: nothing typed yet');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain('SLOTH');
  });

  it('says what is wrong with a guess the rules refuse, keeps it to be corrected, and uses no attempt', async () => {
    const user = userEvent.setup();
    vi.spyOn(gameApi, 'submitDuelAction').mockRejectedValue(new ApiError(422, 'word_letters', 'Only the letters A–Z can be used.'));
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    expect(await screen.findByText('Only the letters A–Z can be used.')).toBeInTheDocument();
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
    expect(status()).toHaveTextContent('Your guess · 6 left');
    // Correcting it clears the message.
    await user.keyboard('{Backspace}');
    expect(screen.queryByText('Only the letters A–Z can be used.')).not.toBeInTheDocument();
  });

  it('having found the word or used all six, waits the same way and is told nothing of the other board', () => {
    const { unmount } = show(duel([...LOCKED, ...guesses(0, ['SLOTH', 'CRANE']), ...guesses(1, ['BRICK', 'JUMPY'])]));
    expect(status()).toHaveTextContent('You have finished · waiting for Harald');
    expect(screen.getByText(/You found the word in 2 guesses\. The words, Harald’s board and the result are shown when Harald has finished too\./)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Letters' })).not.toBeInTheDocument();
    expect(screen.getByText(/Harald: still guessing/)).toBeInTheDocument();
    // Harald has made two guesses; neither they nor their number is anywhere on the page.
    expect(document.body.textContent).not.toMatch(/BRICK|JUMPY/);
    unmount();

    show(duel([...LOCKED, ...guesses(0, WRONG)]));
    expect(status()).toHaveTextContent('You have finished · waiting for Harald');
    expect(screen.getByText(/You have used all six guesses without finding the word\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('CRANE');
  });

  it('shows the other player only as guessing or finished: solved and out of guesses look the same', () => {
    const lines = [guesses(1, ['PLANT']), guesses(1, WRONG)].map((theirs) => {
      const { unmount } = show(duel([...LOCKED, ...theirs]));
      const line = screen.getByText(/Your word for Harald:/).textContent;
      const page = document.body.textContent;
      unmount();
      return { line, page };
    });
    expect(lines[0].line).toBe('Your word for Harald: PLANT · Harald: has finished');
    expect(lines[1]).toEqual(lines[0]);
  });

  it('can be resigned once both words are locked: asked once, then the other player wins', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockResolvedValue({ game: duel([...LOCKED, ['resign', 0]]), duplicate: false });
    show(duel(LOCKED));
    await user.click(screen.getByText('Game'));
    expect(screen.queryByRole('button', { name: /Leave/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resign…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm resignation' });
    expect(confirm).toHaveTextContent('Resign this game? Harald wins. Both words and both boards are then shown to you both.');
    expect(submit).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Resign' }));
    expect(submit).toHaveBeenCalledWith(identity.credential, DUEL_ID, UUID, { type: 'resign' });
    await waitFor(() => expect(status()).toHaveTextContent('Harald won'));
    expect(screen.getByText('You resigned, so Harald wins.')).toBeInTheDocument();
  });
});

describe('answers that come too late', () => {
  it('for a player this browser no longer holds: nothing is shown, and nothing more is sent', async () => {
    const user = userEvent.setup();
    const answer = deferred<{ game: DuelGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockReturnValue(answer.promise);
    const read = vi.spyOn(gameApi, 'getGame');
    show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    // Another tab logged out, or let someone else in.
    forgetIdentity(identity.credential);
    await act(async () => answer.resolve({ game: duel([...LOCKED, ...guesses(0, ['SLOTH'])]), duplicate: false }));
    expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
    expect(screen.queryByRole('img', { name: /right place|elsewhere|not in the word/ })).not.toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it('after the page was left: nothing is sent again and nothing fails', async () => {
    const user = userEvent.setup();
    const answer = deferred<{ game: DuelGame; duplicate: boolean }>();
    const submit = vi.spyOn(gameApi, 'submitDuelAction').mockReturnValue(answer.promise);
    const { unmount, onIdentityRejected } = show(duel(LOCKED));
    await user.keyboard('sloth{Enter}');
    unmount();
    await act(async () => answer.reject(new ApiError(401, 'unauthorized', 'Not signed in.')));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(onIdentityRejected).not.toHaveBeenCalled();
  });
});

describe('the end', () => {
  const finalBoards = () => [screen.getByRole('group', { name: /^Your board, guessing/ }), screen.getByRole('group', { name: /^Harald’s board, guessing/ })];

  it('shows both words, both boards with every clue, how many guesses each needed, and why it ended as it did', () => {
    show(duel([...LOCKED, ...guesses(0, ['SLOTH', 'CRANE']), ...guesses(1, ['BRICK', 'JUMPY', 'PLANT'])]));
    expect(status()).toHaveTextContent('You won');
    expect(screen.getByText('You found the word in 2 guesses; Harald needed 3.')).toBeInTheDocument();
    const [mine, theirs] = finalBoards();
    expect(mine).toHaveAccessibleName('Your board, guessing CRANE');
    expect(theirs).toHaveAccessibleName('Harald’s board, guessing PLANT');
    // Only the rows that were used.
    expect(within(mine).getAllByRole('group').map((r) => r.getAttribute('aria-label'))).toEqual(['Guess 1: SLOTH', 'Guess 2: CRANE']);
    expect(within(theirs).getAllByRole('group').map((r) => r.getAttribute('aria-label'))).toEqual(['Guess 1: BRICK', 'Guess 2: JUMPY', 'Guess 3: PLANT']);
    expect(within(within(theirs).getByRole('group', { name: 'Guess 3: PLANT' })).getAllByRole('img').map((t) => t.getAttribute('aria-label'))).toEqual(['P', 'L', 'A', 'N', 'T'].map((l) => `${l}: right place`));
    expect(screen.getByText(/found in 2$/)).toHaveTextContent('guessing CRANE · found in 2');
    expect(screen.getByText(/found in 3$/)).toHaveTextContent('guessing PLANT · found in 3');
    // Nothing more to play; the game can be played again or deleted.
    expect(screen.queryByRole('group', { name: 'Letters' })).not.toBeInTheDocument();
    expect(screen.queryByText('Game')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play again in English' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete/ })).toBeInTheDocument();
    expect(screen.getByText('Finished 20 December 2026')).toBeInTheDocument();
  });

  it.each([
    ['a draw on the same number', [...guesses(0, ['SLOTH', 'CRANE']), ...guesses(1, ['BRICK', 'PLANT'])], 'Draw', 'You both found the word in 2 guesses.'],
    ['a draw when neither finds it', [...guesses(0, WRONG), ...guesses(1, WRONG)], 'Draw', 'Neither of you found the word in six guesses.'],
    ['a win by being the only one to find it', [...guesses(0, ['CRANE']), ...guesses(1, WRONG)], 'You won', 'You found the word in 1 guess. Harald did not find yours.'],
    ['a loss on more guesses', [...guesses(0, ['SLOTH', 'BRICK', 'CRANE']), ...guesses(1, ['PLANT'])], 'Harald won', 'Harald found the word in 1 guess; you needed 3.'],
    ['a loss by not finding it', [...guesses(0, WRONG), ...guesses(1, ['SLOTH', 'PLANT'])], 'Harald won', 'Harald found the word in 2 guesses. You did not find theirs.'],
    ['the other player resigning', [...guesses(0, ['SLOTH']), ['resign', 1] as Play], 'You won', 'Harald resigned, so you win.'],
  ])('explains %s', (_, script, headline, why) => {
    show(duel([...LOCKED, ...script]));
    expect(status()).toHaveTextContent(headline);
    expect(screen.getByText(why)).toBeInTheDocument();
    expect(finalBoards()).toHaveLength(2);
  });

  it('with no result names who left and shows no word, whatever the view holds', () => {
    // As the server sends it: the words are gone. And even a view that still carried them would not be shown.
    const ended = duel([['word', 0, 'PLANT'], ['leave', 1]]);
    const tampered: DuelGame = { ...ended, wordduel: { ...ended.wordduel, you: { ...ended.wordduel.you, word: 'PLANT' }, opponent: { status: 'finished', word: 'CRANE', guesses: [] } } };
    for (const game of [ended, tampered]) {
      const { unmount } = show(game);
      expect(status()).toHaveTextContent('No result');
      expect(screen.getByText('Harald left before both words were locked.')).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/PLANT|CRANE|Draw|You won|Harald won/);
      expect(screen.queryByRole('group', { name: /board/ })).not.toBeInTheDocument();
      // It can still be played again and deleted.
      expect(screen.getByRole('button', { name: 'Play again in English' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Delete/ })).toBeInTheDocument();
      unmount();
    }
  });

  it('against a deleted profile shows the anonymous name and offers no rematch', () => {
    const game = duel([...LOCKED, ['resign', 1]], 'p1', 'en', { players: { p1: { id: 'p-arne', displayName: 'Arne' }, p2: { id: 'p-gone', displayName: 'Deleted player', deleted: true } } });
    show(game);
    expect(screen.getByRole('region', { name: 'Word duel with Deleted player' })).toBeInTheDocument();
    expect(screen.getByText('Deleted player resigned, so you win.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Play again/ })).not.toBeInTheDocument();
    expect(screen.getByText('This player’s profile was deleted, so there is nobody to play again with.')).toBeInTheDocument();
  });

  it('leads to the rematch once there is one', () => {
    show(duel([...LOCKED, ['resign', 1]], 'p1', 'en', { rematchGameId: '88888888-2222-3333-4444-555555555555' }));
    expect(screen.getByRole('link', { name: 'Go to the rematch' })).toHaveAttribute('href', '#/game/88888888-2222-3333-4444-555555555555');
  });
});

describe('a duel this site cannot read', () => {
  it('is not guessed at', () => {
    show(duel(LOCKED, 'p1', 'en', { schemaVersion: 2 }));
    // Shown as loaded; the next look finds it is a version this site does not know.
    vi.spyOn(gameApi, 'getGame').mockResolvedValue({ game: duel(LOCKED, 'p1', 'en', { schemaVersion: 2 }) });
    act(() => void window.dispatchEvent(new Event('focus')));
    return waitFor(() => expect(screen.getByText('This game needs a newer version of FriendlyGames. Reload the page to update.')).toBeInTheDocument());
  });
});
