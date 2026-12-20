// The v0.6.0 site's own pages, for the mixed-version checks. Its lobby is the one from before
// Your games became three views (#156), so it is waited for as it was then.
import type { Page } from '@playwright/test';
import { expect, LOAD_BUDGET } from '../../e2e/fixtures';

/** Navigate to the v0.6.0 lobby and wait until its games and history have loaded from the server. */
export async function openLobby(page: Page, budget = Number(process.env.E2E_LOAD_BUDGET ?? LOAD_BUDGET)) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Chess history' })).toBeVisible({ timeout: budget });
  await expect(page.getByText('Looking for your games…')).toBeHidden({ timeout: budget });
}
