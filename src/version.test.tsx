// The footer shows the released version beside the build (#139). package.json is the only
// source of the version: nothing in the site's code repeats it.
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../package.json';
import App from './App';

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '#/local';
});
afterEach(() => vi.unstubAllGlobals());

const label = () => screen.getByRole('contentinfo').querySelector('.build')!.textContent!.replace(/\s+/g, ' ').trim();

describe('the version in the footer', () => {
  it('is the one in package.json, beside the short build commit', () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    render(<App />);
    expect(label()).toMatch(new RegExp(`^v${version.replaceAll('.', '\\.')} · Build ([0-9a-f]{7}|unknown)$`));
    expect(screen.getByRole('contentinfo')).toHaveTextContent(`Source code, GPL-3.0-or-later · v${version} · Build`);
  });

  it('shows a real commit as seven characters and says so when the build is unknown', () => {
    vi.stubGlobal('__BUILD_COMMIT__', '0123456789abcdef0123456789abcdef01234567');
    const first = render(<App />);
    expect(label()).toBe(`v${version} · Build 0123456`);
    first.unmount();
    vi.stubGlobal('__BUILD_COMMIT__', '');
    render(<App />);
    expect(label()).toBe(`v${version} · Build unknown`);
  });
});
