import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SeasonalPark from './SeasonalPark';

const scene = () => document.querySelector('.backdrop')!.getAttribute('data-season');
const foreground = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/#/game/00000000-0000-4000-8000-000000000001');
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('the park behind the pages', () => {
  it('shows winter in December, with no preview control and nothing stored', () => {
    vi.useFakeTimers({ now: new Date('2026-12-13T12:00:00Z'), toFake: ['Date'] });
    render(<SeasonalPark />);
    expect(scene()).toBe('winter');
    expect(document.documentElement.dataset.season).toBe('winter');
    expect(screen.queryByRole('navigation', { name: 'Season preview' })).not.toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(window.location.search).toBe('');
  });

  it('is checked again when the page returns to the foreground, and not before', () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T22:59:00Z'), toFake: ['Date'] });
    render(<SeasonalPark />);
    expect(scene()).toBe('autumn');
    vi.setSystemTime(new Date('2026-11-30T23:01:00Z'));
    expect(scene()).toBe('autumn'); // in view across midnight: unchanged until it comes back
    foreground();
    expect(scene()).toBe('winter');
    expect(document.documentElement.dataset.season).toBe('winter');
  });

  it('hidden is not the foreground', () => {
    vi.useFakeTimers({ now: new Date('2027-02-28T22:59:00Z'), toFake: ['Date'] });
    render(<SeasonalPark />);
    vi.setSystemTime(new Date('2027-02-28T23:01:00Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    foreground();
    expect(scene()).toBe('winter');
    visibility.mockReturnValue('visible');
    foreground();
    expect(scene()).toBe('spring');
    visibility.mockRestore();
  });

  it('draws the same park in all four seasons: six trees, the path, and nothing for a screen reader', () => {
    for (const season of ['winter', 'spring', 'summer', 'autumn']) {
      window.history.replaceState(null, '', `/?season=${season}`);
      const { unmount } = render(<SeasonalPark />);
      const backdrop = document.querySelector('.backdrop')!;
      expect(backdrop).toHaveAttribute('aria-hidden', 'true');
      expect(backdrop.getAttribute('data-season')).toBe(season);
      expect(backdrop.querySelectorAll('.backdrop-scene > g[transform*="scale"]')).toHaveLength(6);
      expect(backdrop.querySelectorAll('.falling-leaf')).toHaveLength(5);
      unmount();
    }
  });
});

describe('previewing a season', () => {
  it('?season= shows that season whatever the date, and the control switches between all four', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-13T12:00:00Z'), toFake: ['Date'] });
    window.history.replaceState(null, '', '/?season=summer#/game/00000000-0000-4000-8000-000000000001');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SeasonalPark />);
    expect(scene()).toBe('summer');
    const preview = screen.getByRole('navigation', { name: 'Season preview' });
    expect(screen.getByRole('button', { name: 'Summer' })).toHaveAttribute('aria-pressed', 'true');

    for (const [name, season] of [['Spring', 'spring'], ['Autumn', 'autumn'], ['Winter', 'winter']]) {
      await user.click(screen.getByRole('button', { name }));
      expect(scene()).toBe(season);
      expect(window.location.search).toBe(`?season=${season}`);
      // The page being looked at is the same one.
      expect(window.location.hash).toBe('#/game/00000000-0000-4000-8000-000000000001');
    }
    expect(preview).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('Today ends it: the date decides again and the address is as it was', async () => {
    vi.useFakeTimers({ now: new Date('2027-07-01T12:00:00Z'), toFake: ['Date'] });
    window.history.replaceState(null, '', '/?season=winter#/local');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SeasonalPark />);
    expect(scene()).toBe('winter');
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(scene()).toBe('summer');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#/local');
    expect(screen.queryByRole('navigation', { name: 'Season preview' })).not.toBeInTheDocument();
  });

  it('an unknown season in the address is ignored', () => {
    vi.useFakeTimers({ now: new Date('2027-04-01T12:00:00Z'), toFake: ['Date'] });
    window.history.replaceState(null, '', '/?season=monsoon');
    render(<SeasonalPark />);
    expect(scene()).toBe('spring');
    expect(screen.queryByRole('navigation', { name: 'Season preview' })).not.toBeInTheDocument();
  });
});
