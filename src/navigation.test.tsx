// Going from page to page (#160): where focus goes and what the page is called. The views
// inside a page (tabs, Start a game, the sections of a table) are not pages and move nothing.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, gameApi } from './shared/gameApi';

const CREDENTIAL = 'C'.repeat(43);

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  document.title = 'FriendlyGames';
  localStorage.setItem('friendlygames.identity', JSON.stringify({ playerId: 'p-arne', displayName: 'Arne', credential: CREDENTIAL }));
  vi.spyOn(gameApi, 'listOpponents').mockResolvedValue({ opponents: [] });
  vi.spyOn(gameApi, 'listFriendInvitations').mockResolvedValue({ invitations: [], limit: 20, validDays: 30 });
  vi.spyOn(gameApi, 'listGames').mockResolvedValue({ games: [] });
  vi.spyOn(gameApi, 'history').mockResolvedValue({ history: [] });
});

async function go(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

describe('going to another page', () => {
  it('names each page in the browser, with nothing of a game or a link in the name', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Your games' });
    expect(document.title).toBe('Your games · FriendlyGames');
    await go('#/local');
    expect(document.title).toBe('Play on one device · FriendlyGames');
    const TOKEN = 'T'.repeat(43);
    vi.spyOn(gameApi, 'previewFriendInvitation').mockReturnValue(new Promise(() => {}));
    await go(`#/friend/${TOKEN}`);
    expect(document.title).toBe('Friend invitation · FriendlyGames');
    expect(document.title).not.toContain(TOKEN);
    await go('#/');
    expect(document.title).toBe('Your games · FriendlyGames');
  });

  it('leaves focus alone when the app opens, and puts it on the page’s content after a link, Back or Forward', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Your games' });
    expect(document.body).toHaveFocus();

    const user = userEvent.setup();
    await user.click(screen.getByRole('navigation', { name: 'Main' }).querySelector('a')!);
    await go('#/local');
    await screen.findByRole('heading', { level: 2, name: 'Playing on one device' });
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());

    await go('#/');
    await screen.findByRole('heading', { name: 'Your games' });
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
  });

  it('does not treat a view inside the page as another page: tabs and Start a game keep their own focus', async () => {
    render(<App />);
    const user = userEvent.setup();
    const waiting = await screen.findByRole('tab', { name: /^Waiting/ });
    await user.click(waiting);
    expect(waiting).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Start a game' }));
    expect(await screen.findByRole('heading', { name: 'Start a game' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Start a game' })).toHaveFocus();
    expect(document.title).toBe('Your games · FriendlyGames');
  });

  it('switching between the two one-device boards replaces the board: focus continues from the page, not from nowhere', async () => {
    window.location.hash = '#/local';
    render(<App />);
    screen.getByRole('link', { name: 'Fischer Random' }).focus();
    await go('#/local/chess960');
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
    // The switch is the first thing in the page, so the next Tab is back on it.
    await userEvent.setup().tab();
    expect(screen.getByRole('link', { name: 'Chess' })).toHaveFocus();
  });

  it.each([
    ['friend', 'previewFriendInvitation'],
    ['challenge', 'previewChallengeLink'],
  ] as const)('one %s link after another is another page: its content takes focus, and no token reaches the title', async (page, preview) => {
    const A = 'A'.repeat(43);
    const B = 'B'.repeat(43);
    vi.spyOn(gameApi, preview).mockRejectedValue(new ApiError(404, 'not_found', 'gone'));
    window.location.hash = `#/${page}/${A}`;
    render(<App />);
    const main = screen.getByRole('main');
    const link = await within(main).findByRole('link', { name: 'Your games' });
    link.focus();
    await go(`#/${page}/${B}`);
    await waitFor(() => expect(main).toHaveFocus());
    expect(document.title).not.toContain(A);
    expect(document.title).not.toContain(B);
    expect(gameApi[preview]).toHaveBeenLastCalledWith(B, CREDENTIAL);
  });

  it('one game invitation link after another is another page too', async () => {
    const A = 'A'.repeat(43);
    const B = 'B'.repeat(43);
    vi.spyOn(gameApi, 'redeemInvitation').mockReturnValue(new Promise(() => {}));
    window.location.hash = `#/join/${A}`;
    render(<App />);
    const main = screen.getByRole('main');
    // Nothing to press while it is joining: focus is put in the page by hand, as a reader's cursor would be.
    main.focus();
    (document.activeElement as HTMLElement).blur();
    await go(`#/join/${B}`);
    await waitFor(() => expect(main).toHaveFocus());
    expect(document.title).toBe('Invitation · FriendlyGames');
  });
});
