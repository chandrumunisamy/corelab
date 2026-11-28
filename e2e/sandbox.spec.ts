import { expect, test } from '@playwright/test';
import type { SandboxReport } from '../shared/sandbox';

test('a signed-out visitor runs the sandbox twice and downloads the displayed evidence', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Run refund sandbox' }).click();
  await expect(page.getByRole('heading', { name: 'Booking and refund sandbox' })).toBeVisible();
  expect(await page.context().cookies()).toHaveLength(0);
  const [response] = await Promise.all([
    page.waitForResponse((result) => result.url().endsWith('/api/sandbox/refund') && result.request().method() === 'POST'),
    page.getByRole('button', { name: 'Run sandbox', exact: true }).click(),
  ]);
  const report = await response.json() as SandboxReport;
  await expect(page.getByRole('status')).toContainText('Linked refund verified');
  await expect(page.getByTestId('sandbox-run-id')).toHaveText(report.runId);
  await page.getByRole('button', { name: /Original behavior/ }).click();
  await expect(page.getByRole('row', { name: /After cancellation/ })).toContainText('+$340 vs. start');
  await page.getByRole('button', { name: /Balance-only patch/ }).click();
  await expect(page.getByText('2 of 4 checks passed')).toBeVisible();
  await page.getByText('See the HTTP requests for these checks', { exact: false }).click();
  await expect(page.getByText(/^HTTP 422/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download run evidence' }).click(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(download.suggestedFilename()).toBe('corelab-refund-' + report.runId + '.json');
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual(report);
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(page.getByRole('status')).toContainText('Linked refund verified');
  await expect(page.getByTestId('sandbox-run-id')).not.toHaveText(report.runId);
  await expect(page.getByRole('row', { name: /Before booking/ })).toContainText('$18,420');
});
