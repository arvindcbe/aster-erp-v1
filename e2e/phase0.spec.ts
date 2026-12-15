import { expect, test } from '@playwright/test';

test.describe('Phase 0 Shell Responsive Smoke', () => {
  test('renders login form cleanly across desktop, phone, and tablet viewports', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Aster Heat-Treatment ERP' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

    // Ensure no horizontal overflow on phone/tablet/desktop viewports
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
});
