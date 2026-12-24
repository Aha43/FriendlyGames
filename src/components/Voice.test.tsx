// Voice at the table (#189): what a player is shown of the statements at a game, and what the
// page sends for their own. The server's answers are given in the shape of the contract
// (docs/decisions/0005-game-statements.md); phrases are made up.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetStarts } from '../shared/contract';
import { ApiError, gameApi, NetworkError, type Statements } from '../shared/gameApi';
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
    const write = vi.spyOn(gameApi, 'writeStatement').mockResolvedValue({ statements: state('God jul!', 1), duplicate: false });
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
    const write = vi.spyOn(gameApi, 'writeStatement').mockResolvedValue({ statements: state('Nytt', 4), duplicate: false });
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
    const write = vi.spyOn(gameApi, 'writeStatement').mockResolvedValue({ statements: state(null, 3), duplicate: false });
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
    await act(async () => answer.resolve({ statements: state('Hei igjen', 2), duplicate: false }));
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('after the game', () => {
  it('offers no writing; the author may still clear their own', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockResolvedValue({ statements: state(null, 3, [['black', 'Takk for spillet']], true), duplicate: false });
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
    vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(new ApiError(409, 'game_finished', 'Over.', undefined, undefined, undefined, undefined, state('Før slutt', 1, [], true)));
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
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValueOnce(lost()).mockResolvedValueOnce({ statements: state('Kom den fram?', 1), duplicate: true });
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
    write.mockResolvedValue({ statements: state('Og mer', 3), duplicate: false });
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
    write.mockResolvedValue({ statements: state('Fra denne fanen', 4), duplicate: false });
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(write).toHaveBeenLastCalledWith(identity.credential, GAME.id, { requestId: UUID, expectedVersion: 3, op: 'publish', text: 'Fra denne fanen' });
    expect(write.mock.calls[1][2].requestId).not.toBe(write.mock.calls[0][2].requestId);
  });

  it('a retry that the server answers as stale says the same: cannot tell, nothing restored', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const write = vi.spyOn(gameApi, 'writeStatement').mockRejectedValueOnce(lost()).mockRejectedValueOnce(stale(state('Noe annet', 5)));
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
    vi.spyOn(gameApi, 'writeStatement').mockRejectedValue(stale(state('Skrevet på telefonen', 2)));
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
    await act(async () => answer.resolve({ statements: state('Arnes ord', 1), duplicate: false }));
    expect(said()).toEqual(['Nobody has written anything at this game.']);
    expect(list()).not.toHaveTextContent('Arnes ord');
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
