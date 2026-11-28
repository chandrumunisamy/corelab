import { test, expect } from '@playwright/test';

test('catalog search and filters work on the narrow layout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as researcher' }).click();
  await expect(page.getByRole('heading', { name: 'Instrument directory', exact: true })).toBeVisible();
  await expect(page.getByText('18 of 18 instruments')).toBeVisible();
  await page.getByText('Filters', { exact: true }).click();
  const department = page.getByRole('combobox', { name: 'Department' });
  await department.focus();
  await department.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(department).toBeFocused();
  await department.press('ArrowDown');
  await page.keyboard.type('materials science');
  await page.keyboard.press('Enter');
  await expect(department).toContainText('Materials Science');
  await expect(page.getByText('18 of 18 instruments')).toBeHidden();
  await department.click();
  await page.getByRole('option', { name: 'Any', exact: true }).click();
  await expect(page.getByText('18 of 18 instruments')).toBeVisible();
  await page.getByRole('button', { name: 'Bookable', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bookable', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Orbitrap Exploris 480 LC-MS/MS')).toBeHidden();
  await page.getByRole('button', { name: 'All instruments', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
