// Voice at the table (#189): what a player is shown of the statements at a game, and what the
// page sends for their own. The server's answers are given in the shape of the contract
// (docs/decisions/0005-game-statements.md); phrases are made up.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetStarts } from '../shared/contract';
import { ApiError, gameApi, NetworkError, statementOrder, type Statements } from '../shared/gameApi';
import { forgetIdentity, saveIdentity, type Identity } from '../shared/identity';
import { forgetStatements, tellStatements } from '../shared/statementStore';
import Voice from './Voice';

const identity: Identity = { playerId: 'p-arne', displayName: 'Arne', credential: 'C'.repeat(43) };
const GAME = { id: '11111111-1111-4111-8111-111111111111', status: 'active', players: { white: { displayName: 'Arne' }, black: { displayName: 'Harald' } } };
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/);
const LIMITS = { characters: 280, lineBreaks: 2 };
const state = (you: string | null, version: number, others: [string, string][] = [], finished = false): Statements => ({
  you: { text: you, version },
  others: others.map(([seat, text]) => ({ seat, text })),
  canPublish: !finished,
  canClear: you !== null,
  limits: LIMITS,
});
const told = (statements: Statements) => act(() => tellStatements(identity.credential, GAME.id, statements));
const stale = (statements: Statements) => new ApiError(409, 'stale_statement', 'Changed.', undefined, undefined, undefined, undefined, statements);
/** The API client hands what a write is answered with to the store; these stand in for it. */
const answering = (statements: Statements, duplicate: boolean) => async () => {
  tellStatements(identity.credential, GAME.id, statements);
  return { statements, duplicate };
};
const refusing = (error: ApiError) => async () => {
  if (error.statements) tellStatements(identity.credential, GAME.id, error.statements);
  throw error;
};
const storedIsNow = () => localStorage.getItem('friendlygames.identity')?.includes(identity.credential) ?? false;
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

let offered = true;
async function show(initial: Statements | null = state(null, 0), game: Parameters<typeof Voice>[0]['game'] = GAME) {
  const view = render(<Voice identity={identity} game={game} />);
  // The backend's contract is asked when the area opens.
  await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  if (initial) await told(initial);
  return view;
}
const area = () => document.querySelector('details.voice')!;
const list = () => screen.getByRole('list', { name: 'What each player says now' });
const said = () => within(list()).queryAllByRole('listitem').map((item) => item.textContent);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  saveIdentity(identity);
  forgetStarts();
  forgetStatements();
  offered = true;
  vi.spyOn(gameApi, 'contract').mockImplementation(async () => ({ contract: { level: 3, challenges: true, statements: offered, legacyStarts: 'refused' as const } }));
  vi.spyOn(gameApi, 'getGame').mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  forgetStarts();
  forgetStatements();
});

describe('what is shown', () => {
  it('nothing at all on a backend that keeps no statements, and nothing is asked of it', async () => {
    offered = false;
    const get = vi.spyOn(gameApi, 'getGame');
    const { container } = await show(null);
    expect(container).toBeEmptyDOMElement();
    // Even if statements were somehow known, the area stays away.
    await told(state('Hei', 1));
    expect(container).toBeEmptyDOMElement();
    expect(get).not.toHaveBeenCalled();
  });

  it('asks for the game once when the backend keeps statements and none are known yet, and appears when told', async () => {
    const get = vi.spyOn(gameApi, 'getGame');
    const { container } = await show(null);
    expect(container).toBeEmptyDOMElement();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(identity.credential, GAME.id);
    await told(state(null, 0));
    expect(screen.getByRole('heading', { name: 'Voice at the table' })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('each author’s one statement under their name, the player’s own as "You", and a count in the heading', async () => {
    await show(state('Lykke til!', 2, [['black', 'Takk, i like måte']]));
    expect(screen.getByRole('heading', { name: 'Voice at the table (2)' })).toBeInTheDocument();
    expect(said()).toEqual(['HaraldTakk, i like måte', 'YouLykke til!']);
    // Open by itself when there is something to read; closed when there is nothing.
    expect(area()).toHaveAttribute('open');
    // No time, no version, no edit of another's words.
    expect(list()).not.toHaveTextContent(/version|ago|\d\d:\d\d|[0-9]/i);
    expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear my statement' })).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Replace my statement…', 'Clear my statement']);
  });

  it('starts closed and says so plainly when nobody has written, and stays as the player left it afterwards', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await show(state(null, 0));
    expect(area()).not.toHaveAttribute('open');
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    expect(area()).toHaveAttribute('open');
    expect(said()).toEqual(['Nobody has written anything at this game.']);
    // Closed by the player: a statement arriving does not open it again, only counts.
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await told(state(null, 0, [['black', 'Hallo?']]));
    expect(area()).not.toHaveAttribute('open');
    expect(screen.getByRole('heading', { name: 'Voice at the table (1)' })).toBeInTheDocument();
  });

  it('names every seat at a Yatzy table, a deleted player’s seat having nothing', async () => {
    const table = { id: GAME.id, status: 'active', players: { p1: { displayName: 'Arne' }, p2: { displayName: 'Harald' }, p3: { displayName: 'Deleted player' }, p4: { displayName: 'Ingrid' } } };
    await show(state(null, 0, [['p2', 'Min tur snart'], ['p4', 'Yatzy!']]), table);
    expect(said()).toEqual(['HaraldMin tur snart', 'IngridYatzy!']);
  });

  it('shows text as text: markup is not run, lines are kept, and long or stacked text stays in its box', async () => {
    const stacked = `Z${'\u0301'.repeat(60)}`;
    await show(state(null, 0, [['black', `<img src=x onerror="alert(1)">\n<b>fet</b>\n${'a'.repeat(200)}`], ['white', stacked]]));
    const item = within(list()).getAllByRole('listitem')[0];
    expect(item.querySelector('img, b, script')).toBeNull();
    expect(item).toHaveTextContent('<img src=x onerror="alert(1)">');
    const text = item.querySelector('.voice-text')!;
    expect(text.textContent).toContain('\n<b>fet</b>\n');
    expect(text).toHaveClass('voice-text');
  });

  it('does not redraw or announce when a poll tells the same thing again', async () => {
    await show(state('Hei', 1, [['black', 'Hei selv']]));
    const before = list().firstElementChild;
    const text = before!.querySelector('.voice-text')!.firstChild;
    for (let i = 0; i < 3; i++) await told(state('Hei', 1, [['black', 'Hei selv']]));
    // The very same nodes: nothing was replaced, so a live region has nothing to say.
    expect(list().firstElementChild).toBe(before);
    expect(list().firstElementChild!.querySelector('.voice-text')!.firstChild).toBe(text);
    expect(list()).toHaveAttribute('aria-live', 'polite');
  });

  it('keeps what is being written when a poll brings another player’s new statement', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    const editor = screen.getByLabelText('Your statement');
    expect(editor).toHaveFocus();
    await user.type(editor, 'Halvveis i en setn');
    await told(state(null, 0, [['black', 'Er du der?']]));
    expect(screen.getByLabelText('Your statement')).toBe(editor);
    expect(editor).toHaveValue('Halvveis i en setn');
    expect(editor).toHaveFocus();
    expect(said()).toEqual(['HaraldEr du der?']);
  });
});

describe('writing', () => {
  it('sends nothing while typing; Publish sends the text once, against the version shown, and shows the answer', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(answering(state('God jul!', 1), false));
    await show(state(null, 0, [['black', 'Hei']]));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), '  God jul!  ');
    expect(screen.getByText('8 / 280')).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    // Nothing typed is kept outside the page.
    expect(everythingStored()).not.toContain('God jul');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 0, op: 'publish', text: 'God jul!' });
    await waitFor(() => expect(screen.getByText('God jul!')).toBeInTheDocument());
    expect(screen.queryByLabelText('Your statement')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeInTheDocument();
    expect(everythingStored()).not.toContain('God jul');
  });

  it('Enter in the editor is a new line and sends nothing; it reaches no key handler of the game', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement');
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Linje én{Enter}Linje to');
    expect(screen.getByLabelText('Your statement')).toHaveValue('Linje én\nLinje to');
    expect(write).not.toHaveBeenCalled();
    // Every key was typed in a text area: that is how the Word duel board knows to leave it alone.
    expect(heard.mock.calls.every(([event]) => (event.target as HTMLElement).tagName === 'TEXTAREA')).toBe(true);
    window.removeEventListener('keydown', heard);
  });

  it('replaces from the statement as it stands, and Cancel leaves it as it was', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(answering(state('Nytt', 4), false));
    await show(state('Gammelt', 3));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    expect(screen.getByLabelText('Your statement')).toHaveValue('Gammelt');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(write).not.toHaveBeenCalled();
    expect(said()).toEqual(['YouGammelt']);
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.clear(screen.getByLabelText('Your statement'));
    await user.type(screen.getByLabelText('Your statement'), 'Nytt');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 3, op: 'publish', text: 'Nytt' });
    await waitFor(() => expect(said()).toEqual(['YouNytt']));
  });

  it('Clear sends a clear against the version shown', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(answering(state(null, 3), false));
    await show(state('Bort med dette', 2));
    await user.click(screen.getByRole('button', { name: 'Clear my statement' }));
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 2, op: 'clear' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Write a statement…' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Clear my statement' })).not.toBeInTheDocument();
  });

  it('says what is wrong with a text before sending it, without sending it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement');
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    const editor = screen.getByLabelText('Your statement');
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled(); // nothing written

    await user.click(editor);
    await user.paste('myk\u00adbindestrek');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Your statement contains an invisible formatting character, such as a soft hyphen or a zero-width space. These often come along when text is pasted. Remove it and try again. Nothing was published.');
    expect(editor).toHaveValue('myk\u00adbindestrek'); // nothing is stripped for the author
    expect(editor).toBeInvalid();

    await user.clear(editor);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.paste('a\nb\nc\nd');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A statement can have at most 3 lines.');

    await user.clear(editor);
    await user.paste('\u{1f600}'.repeat(281));
    expect(screen.getByText('281 / 280')).toHaveClass('voice-count-over');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A statement can be at most 280 characters.');
    expect(write).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal of a text in the server’s words, and keeps what was written', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(new ApiError(422, 'statement_characters', 'Your statement contains a control character, such as a tab. Remove it and try again.'));
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Noe serveren ikke vil ha');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your statement contains a control character, such as a tab. Remove it and try again. Nothing was published.');
    expect(screen.getByLabelText('Your statement')).toHaveValue('Noe serveren ikke vil ha');
    expect(screen.getByLabelText('Your statement')).toBeEnabled();
  });

  it('one press, one request: a second press while it is being sent does nothing', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const answer = deferred<{ statements: Statements; duplicate: boolean }>();
    const write = vi.spyOn(gameApi, 'writeStatement').mockReturnValue(answer.promise);
    await show(state('Hei', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.type(screen.getByLabelText('Your statement'), ' igjen');
    const form = screen.getByLabelText('Your statement').closest('form')!;
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(screen.getByLabelText('Your statement')).toBeDisabled();
    await act(async () => {
      if (storedIsNow()) tellStatements(identity.credential, GAME.id, state('Hei igjen', 2));
      answer.resolve({ statements: state('Hei igjen', 2), duplicate: false });
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('after the game', () => {
  it('offers no writing; the author may still clear their own', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(answering(state(null, 3, [['black', 'Takk for spillet']], true), false));
    await show(state('Bra spilt', 2, [['black', 'Takk for spillet']], true), { ...GAME, status: 'finished' });
    expect(screen.queryByRole('button', { name: /Write|Replace/ })).not.toBeInTheDocument();
    expect(screen.getByText('The game is over: statements can be cleared, not written.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear my statement' }));
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 2, op: 'clear' });
    await waitFor(() => expect(said()).toEqual(['HaraldTakk for spillet']));
    expect(screen.queryByRole('button', { name: 'Clear my statement' })).not.toBeInTheDocument();
  });

  it('a publish that arrives after the game ended is told so, and the editor closes on the state the server gives', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.spyOn(gameApi, 'writeStatement').mockImplementation(refusing(new ApiError(409, 'game_finished', 'Over.', undefined, undefined, undefined, undefined, state('Før slutt', 1, [], true))));
    await show(state('Før slutt', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.type(screen.getByLabelText('Your statement'), ' og etter');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(await screen.findByText(/The game is over, so nothing new can be written\. You can still clear your own statement\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Your statement')).not.toBeInTheDocument();
    expect(said()).toEqual(['YouFør slutt']);
  });
});

describe('an answer that is lost, late or for someone else', () => {
  const lost = () => new NetworkError('Could not reach the game server.');

  it('keeps an unanswered publish, says it cannot confirm it, and Try again sends the very same request', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValueOnce(lost()).mockImplementationOnce(answering(state('Kom den fram?', 1), true));
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Kom den fram?');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t confirm whether your statement was published. Trying again is safe: it can’t publish twice, and it can’t bring back something you have replaced since.');
    // Not discarded, not claimed either way; nothing else can be sent in its place meanwhile.
    expect(screen.getByLabelText('Your statement')).toHaveValue('Kom den fram?');
    expect(screen.getByLabelText('Your statement')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(alert).not.toHaveTextContent(/not published|never/i);

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
    await waitFor(() => expect(said()).toEqual(['YouKom den fram?']));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Your statement')).not.toBeInTheDocument();
  });

  it('finds out from the next poll that an unanswered write did arrive, and sends nothing more', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
    await show(state('Først', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.clear(screen.getByLabelText('Your statement'));
    await user.type(screen.getByLabelText('Your statement'), 'Så dette');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await screen.findByRole('alert');
    // A poll with the old state settles nothing.
    await told(state('Først', 1, [['black', 'Hm']]));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    // The next one shows the write, one version on: it arrived.
    await told(state('Så dette', 2, [['black', 'Hm']]));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Your statement')).not.toBeInTheDocument();
    expect(said()).toEqual(['HaraldHm', 'YouSå dette']);
    expect(write).toHaveBeenCalledTimes(1);
    // Writing again starts from what stands now, against its version.
    write.mockImplementation(answering(state('Og mer', 3), false));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    expect(screen.getByLabelText('Your statement')).toHaveValue('Så dette');
    await user.type(screen.getByLabelText('Your statement'), '!');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenLastCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 2, op: 'publish', text: 'Så dette!' });
  });

  it('when something else stands after an unanswered write, says that nobody can tell whether it was shown, and never that it was not published', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
    await show(state('Først', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.clear(screen.getByLabelText('Your statement'));
    await user.type(screen.getByLabelText('Your statement'), 'Fra denne fanen');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await screen.findByRole('alert');
    // Another device of the same player wrote meanwhile: two versions on, other words.
    await told(state('Fra telefonen', 3));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const notice = screen.getByText(/Whether what you sent from here was ever shown can’t be told; it is not what is shown now\./);
    expect(notice).not.toHaveTextContent(/was not published|never/i);
    expect(said()).toEqual(['YouFra telefonen']);
    expect(write).toHaveBeenCalledTimes(1);
    // What was written here is still in the editor, to send again if the player wants, against today's version.
    expect(screen.getByLabelText('Your statement')).toHaveValue('Fra denne fanen');
    expect(screen.getByLabelText('Your statement')).toBeEnabled();
    write.mockImplementation(answering(state('Fra denne fanen', 4), false));
    // Having read how it stands, a further press replaces that, knowingly.
    await user.click(screen.getByRole('button', { name: 'OK' }));
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenLastCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 3, op: 'publish', text: 'Fra denne fanen' });
    expect(write.mock.calls[1][2].requestId).not.toBe(write.mock.calls[0][2].requestId);
  });

  it('a retry that the server answers as stale says the same: cannot tell, nothing restored', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValueOnce(lost()).mockImplementationOnce(refusing(stale(state('Noe annet', 5))));
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Det gamle');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Whether what you sent from here was ever shown can’t be told/)).toBeInTheDocument();
    expect(said()).toEqual(['YouNoe annet']);
    expect(list()).not.toHaveTextContent('Det gamle');
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a first write that is stale was not published, and says so with how things stand; the words stay in the editor', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.spyOn(gameApi, 'writeStatement').mockImplementation(refusing(stale(state('Skrevet på telefonen', 2))));
    await show(state('Opprinnelig', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.type(screen.getByLabelText('Your statement'), ' pluss litt');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(await screen.findByText(/what you wrote here was not published\. This is how it stands now\./)).toBeInTheDocument();
    expect(said()).toEqual(['YouSkrevet på telefonen']);
    expect(screen.getByLabelText('Your statement')).toHaveValue('Opprinnelig pluss litt');
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/was not published/)).not.toBeInTheDocument();
  });

  it('an answer that comes after the browser changed hands is shown to nobody and changes nothing', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const answer = deferred<{ statements: Statements; duplicate: boolean }>();
    vi.spyOn(gameApi, 'writeStatement').mockReturnValue(answer.promise);
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Arnes ord');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    // Another tab logged this player out.
    forgetIdentity(identity.credential);
    await act(async () => {
      if (storedIsNow()) tellStatements(identity.credential, GAME.id, state('Arnes ord', 1));
      answer.resolve({ statements: state('Arnes ord', 1), duplicate: false });
    });
    // The session is over in this tab: what was kept for it went with it, and the late answer brings nothing back.
    expect(document.querySelector('details.voice')).toBeNull();
    expect(screen.queryByText('Arnes ord')).not.toBeInTheDocument();
    // Entering again as the same player finds nothing of it either, until the server is asked.
    saveIdentity(identity);
    cleanup();
    await show(state(null, 0));
    expect(said()).toEqual(['Nobody has written anything at this game.']);
    expect(screen.queryByRole('button', { name: 'Replace my statement…' })).not.toBeInTheDocument();
  });

  it('another player’s statements are not kept beside this one’s when the browser changes hands', async () => {
    const view = await show(state('Arnes ord', 1, [['black', 'Til Arne']]));
    const other: Identity = { playerId: 'p-ingrid', displayName: 'Ingrid', credential: 'D'.repeat(43) };
    saveIdentity(other);
    view.rerender(<Voice key={other.playerId} identity={other} game={GAME} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    // Nothing of Arne's view is shown to Ingrid before the server has told her own.
    expect(screen.queryByText(/Arnes ord|Til Arne/)).not.toBeInTheDocument();
    await act(() => tellStatements(other.credential, GAME.id, state(null, 0, [['white', 'Arnes ord']])));
    expect(said()).toEqual(['ArneArnes ord']);
    // And Arne's are gone from memory: going back shows nothing until asked again.
    view.rerender(<Voice key={identity.playerId} identity={identity} game={GAME} />);
    expect(screen.queryByText('Til Arne')).not.toBeInTheDocument();
  });
});

describe('review of #196', () => {
  const lost = () => new NetworkError('Could not reach the game server.');

  it('1. a replacement is written against the version the editor was opened on, not whatever a poll has shown since: another device’s update is a conflict, never written over', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(refusing(stale(state('Fra telefonen', 2))));
    await show(state('Opprinnelig', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.type(screen.getByLabelText('Your statement'), ' pluss litt');
    // While the editor is open, a poll brings what another device of the same player published.
    await told(state('Fra telefonen', 2));
    expect(said()).toEqual(['YouFra telefonen']);
    expect(screen.getByLabelText('Your statement')).toHaveValue('Opprinnelig pluss litt');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    // Sent against version 1, where the editing began: the server can refuse it as stale.
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 1, op: 'publish', text: 'Opprinnelig pluss litt' });
    expect(await screen.findByText(/what you wrote here was not published\. This is how it stands now\./)).toBeInTheDocument();
    expect(said()).toEqual(['YouFra telefonen']);
    expect(screen.getByLabelText('Your statement')).toHaveValue('Opprinnelig pluss litt');
    // Shown how it stands, a second press is the player's decision to replace that.
    write.mockImplementation(answering(state('Opprinnelig pluss litt', 3), false));
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenLastCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 2, op: 'publish', text: 'Opprinnelig pluss litt' });
    await waitFor(() => expect(said()).toEqual(['YouOpprinnelig pluss litt']));
  });

  it('1. the same for a first statement: begun on nothing, it does not replace what arrived meanwhile', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockImplementation(refusing(stale(state('Skrevet et annet sted', 1))));
    await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'Mitt første');
    await told(state('Skrevet et annet sted', 1));
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 0, op: 'publish', text: 'Mitt første' });
  });

  it('2. an older answer that arrives after a clear was answered does not bring the cleared text back on screen', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    // A read of the game is on its way when the player clears.
    const read = statementOrder();
    vi.spyOn(gameApi, 'writeStatement').mockImplementation(async () => {
      const order = statementOrder();
      tellStatements(identity.credential, GAME.id, state(null, 2, [['black', 'Hei']]), order);
      return { statements: state(null, 2, [['black', 'Hei']]), duplicate: false };
    });
    await show(state('Dette skal bort', 1, [['black', 'Hei']]));
    await user.click(screen.getByRole('button', { name: 'Clear my statement' }));
    await waitFor(() => expect(said()).toEqual(['HaraldHei']));
    // Now the read answers, with the game as it was before the clear.
    act(() => tellStatements(identity.credential, GAME.id, state('Dette skal bort', 1, [['black', 'Hei']]), read));
    expect(said()).toEqual(['HaraldHei']);
    expect(document.body).not.toHaveTextContent('Dette skal bort');
    expect(screen.getByRole('button', { name: 'Write a statement…' })).toBeInTheDocument();
    // A later read that the server answered from before the clear (its own version is lower) is dropped as well.
    act(() => tellStatements(identity.credential, GAME.id, state('Dette skal bort', 1, [['black', 'Hei']])));
    expect(document.body).not.toHaveTextContent('Dette skal bort');
    // An answer older by its order is dropped even when the player's own version is the same:
    // another author's cleared text does not come back either, and no version of theirs is needed.
    const older = statementOrder();
    act(() => tellStatements(identity.credential, GAME.id, state(null, 2, [])));
    expect(said()).toEqual(['Nobody has written anything at this game.']);
    act(() => tellStatements(identity.credential, GAME.id, state(null, 2, [['black', 'Hei']]), older));
    expect(said()).toEqual(['Nobody has written anything at this game.']);
    // A newer answer is shown as ever.
    await told(state(null, 2, [['black', 'Hei igjen']]));
    expect(said()).toEqual(['HaraldHei igjen']);
  });

  it('3. an unanswered write is still unanswered, with its request, after leaving the game and coming back', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
    const first = await show(state('Først', 1));
    await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
    await user.clear(screen.getByLabelText('Your statement'));
    await user.type(screen.getByLabelText('Your statement'), 'Sendt, men uten svar');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await screen.findByRole('alert');
    // Back to Your games, and into the game again: a new page, the same session.
    first.unmount();
    await show(null);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t confirm whether your statement was published.');
    expect(document.querySelector('details.voice')).toHaveAttribute('open');
    // Nothing else can be written in its place meanwhile, and the draft itself did not survive the page.
    expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear my statement' })).toBeDisabled();
    expect(screen.queryByLabelText('Your statement')).not.toBeInTheDocument();
    // Try again sends the original request, byte for byte.
    write.mockImplementation(answering(state('Sendt, men uten svar', 2), true));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
    await waitFor(() => expect(said()).toEqual(['YouSendt, men uten svar']));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('3. on return it is reconciled by what the server shows: arrived, or nobody can tell', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
    for (const [after, arrived] of [[state('Uten svar', 2), true], [state('Noe helt annet', 3), false]] as const) {
      forgetStatements();
      const first = await show(state('Først', 1));
      await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
      await user.clear(screen.getByLabelText('Your statement'));
      await user.type(screen.getByLabelText('Your statement'), 'Uten svar');
      await user.click(screen.getByRole('button', { name: 'Replace' }));
      await screen.findByRole('alert');
      first.unmount();
      // While the player was elsewhere nothing was told. Coming back, the game is read again.
      const back = await show(after);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      if (arrived) {
        expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
        expect(said()).toEqual(['YouUten svar']);
      } else {
        expect(screen.getByText(/Whether what you sent from here was ever shown can’t be told/)).toBeInTheDocument();
        expect(said()).toEqual(['YouNoe helt annet']);
        // The notice is kept until read, also across another visit.
        back.unmount();
        await show(null);
        await user.click(screen.getByRole('button', { name: 'OK' }));
        expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
      }
      expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeEnabled();
      cleanup();
    }
  });

  it('3. a write that is answered after the player has left the game is finished all the same, and shown on return', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const answer = deferred<{ statements: Statements; duplicate: boolean }>();
    vi.spyOn(gameApi, 'writeStatement').mockReturnValue(answer.promise);
    const first = await show(state(null, 0));
    await user.click(screen.getByRole('heading', { name: 'Voice at the table' }));
    await user.click(screen.getByRole('button', { name: 'Write a statement…' }));
    await user.type(screen.getByLabelText('Your statement'), 'På vei');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    first.unmount();
    await act(async () => {
      tellStatements(identity.credential, GAME.id, state('På vei', 1));
      answer.resolve({ statements: state('På vei', 1), duplicate: false });
    });
    await show(null);
    expect(said()).toEqual(['YouPå vei']);
    expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('4. a clear answered after a later-made poll brought the old state is not dropped: the text goes, and stays gone', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const answer = deferred<{ statements: Statements; duplicate: boolean }>();
    let order = 0;
    vi.spyOn(gameApi, 'writeStatement').mockImplementation(async () => {
      order = statementOrder();
      return answer.promise;
    });
    await show(state('Skal bort', 1, [['black', 'Hei']]));
    await user.click(screen.getByRole('button', { name: 'Clear my statement' }));
    // A poll made after the clear is answered first, from before it.
    await told(state('Skal bort', 1, [['black', 'Hei igjen']]));
    const cleared = state(null, 2, [['black', 'Hei']]);
    await act(async () => {
      tellStatements(identity.credential, GAME.id, cleared, order);
      answer.resolve({ statements: cleared, duplicate: false });
    });
    expect(said()).toEqual(['HaraldHei igjen']);
    expect(screen.getByRole('button', { name: 'Write a statement…' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Clear my statement' })).not.toBeInTheDocument();
    // A read from before the clear that is still on its way changes nothing.
    await act(async () => tellStatements(identity.credential, GAME.id, state('Skal bort', 1, [['black', 'Hei']]), order - 1));
    expect(said()).toEqual(['HaraldHei igjen']);
  });

  it('5. a second sending refused after the player has left: "can’t be told" is there on return, until read, and gone with the session', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    for (const ends of ['read', 'logout'] as const) {
      forgetStatements();
      const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
      const first = await show(state('Først', 1));
      await user.click(screen.getByRole('button', { name: 'Replace my statement…' }));
      await user.clear(screen.getByLabelText('Your statement'));
      await user.type(screen.getByLabelText('Your statement'), 'Uten svar');
      await user.click(screen.getByRole('button', { name: 'Replace' }));
      await screen.findByRole('alert');
      const refusal = deferred<never>();
      write.mockImplementation(() => refusal.promise);
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      // Away before the answer comes; it is a refusal: something else stands now.
      first.unmount();
      const now = state('Noe helt annet', 3);
      await act(async () => {
        tellStatements(identity.credential, GAME.id, now);
        refusal.reject(stale(now));
      });
      if (ends === 'logout') {
        forgetIdentity(identity.credential);
        saveIdentity(identity);
        await show(now);
        expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
        continue;
      }
      // Elsewhere and back again, more than once: still there, and the area is open for it.
      (await show(null)).unmount();
      const back = await show(null);
      expect(screen.getByText(/can’t be told/)).toBeInTheDocument();
      expect(area()).toHaveAttribute('open');
      expect(said()).toEqual(['YouNoe helt annet']);
      await user.click(screen.getByRole('button', { name: 'OK' }));
      expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
      back.unmount();
      await show(null);
      expect(screen.queryByText(/can’t be told/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Replace my statement…' })).toBeEnabled();
      cleanup();
    }
  });

  it('3. none of it outlives the session: logged out, or another player entering, finds nothing kept', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(lost());
    const first = await show(state('Arnes ord', 1, [['black', 'Til Arne']]));
    await user.click(screen.getByRole('button', { name: 'Clear my statement' }));
    await screen.findByRole('alert');
    first.unmount();

    // Another tab of this browser logs Arne out and Ingrid enters there: this tab hears of it.
    const other: Identity = { playerId: 'p-ingrid', displayName: 'Ingrid', credential: 'D'.repeat(43) };
    saveIdentity(other);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'friendlygames.identity' })));
    render(<Voice identity={other} game={GAME} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(() => tellStatements(other.credential, GAME.id, state(null, 0, [['white', 'Arnes ord']])));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(said()).toEqual(['ArneArnes ord']);
    expect(write).toHaveBeenCalledTimes(1);
    cleanup();

    // Arne back in this browser, as the same credential would look had it been kept: nothing of the unanswered clear is left.
    saveIdentity(identity);
    await show(state('Arnes ord', 1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear my statement' })).toBeEnabled();
  });
});

describe('what the player is told about statements', () => {
  it('no history kept, loaded copies and backups, unverified email, old tabs, and what deletion removes', async () => {
    await show(state(null, 0));
    const about = screen.getByText('About statements').closest('details')!;
    expect(about).toHaveTextContent('Writing a new one replaces the old; FriendlyGames keeps no earlier versions.');
    expect(about).toHaveTextContent('Someone who already has the page open may still see the old one for a few seconds, and backups made while it stood still hold it.');
    expect(about).toHaveTextContent('anyone who enters a player’s email can write as that player');
    expect(about).toHaveTextContent('A browser tab from before statements existed shows none until it is reloaded.');
    expect(about).toHaveTextContent('Deleting a game or a profile removes the statements that belong to it.');
  });
});
