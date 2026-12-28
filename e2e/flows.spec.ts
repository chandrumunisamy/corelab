import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'csv-parse/sync';
import { test, expect, type Page } from '@playwright/test';

const switchPersona = async (page: Page, id: string) => {
  await page.goto('/');
  const names: Record<string, string> = { u1: 'Dr. Elena Rostova', u2: 'Dr. Priya Nair', u3: 'Jordan Lee', u4: 'Prof. Sam Rivera' };
  const account = page.getByRole('combobox', { name: 'Switch active persona' });
  await account.click();
  await page.getByRole('option').filter({ hasText: names[id] }).click();
  await expect(account).toContainText(names[id]);
  await expect(page.getByRole('heading', { name: 'Instrument directory', exact: true })).toBeVisible();
};

test('expired grant is blocked, then an eligible grant records the matching charge and refund', async ({ page }) => {
  await switchPersona(page, 'u1');
  await page.getByText('Helios 5 DualBeam FIB-SEM', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Facility permission' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Operator training' })).toBeVisible();
  const grant = page.getByRole('combobox', { name: 'Pay from research grant' });
  const confirm = page.getByRole('button', { name: 'Confirm & reserve block' });
  await grant.click();
  const expired = page.getByRole('option').filter({ hasText: 'SEED-2025-019' });
  await expect(expired).toContainText('Expired');
  await expect(expired).toContainText('$2,400 remaining on record');
  await expired.click();
  await expect(page.getByText('Grant expired', { exact: true }).first()).toBeVisible();
  await expect(confirm).toBeDisabled();
  await grant.click();
  await page.getByRole('option').filter({ hasText: 'DOE-BES-2510440' }).click();
  await expect(confirm).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse((result) => result.url().endsWith('/api/bookings') && result.request().method() === 'POST'),
    confirm.click(),
  ]);
  const booking = await response.json() as { id: string; grantId: string; amount: number };
  expect(booking.grantId).toBe('g2');
  expect(booking.amount).toBe(340);
  await expect(page.getByRole('status').filter({ hasText: 'Reservation confirmed' })).toContainText('$340');
  await page.getByRole('link', { name: 'View charge and refunds' }).click();
  const history = page.getByRole('region', { name: 'Transaction history' });
  const debit = history.getByRole('row').filter({ hasText: booking.id });
  await expect(debit).toContainText('DOE-BES-2510440');
  await expect(debit).toContainText('-$340');
  await page.goBack();
  await page.getByRole('button', { name: 'Cancel reservation', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'paying grant has been credited' })).toBeVisible();
  await page.goto('/grants?activity=' + booking.id + '#transaction-history');
  await expect(history.getByRole('row').filter({ hasText: 'Refund' })).toContainText('+$340');
});

test('researcher requests access to a restricted instrument', async ({ page }) => {
  await switchPersona(page, 'u1');
  await page.goto('/instruments/i9');
  await expect(page.getByText('Permission required', { exact: true })).toBeVisible();
  await page.getByLabel('Why do you need this instrument?').fill('Shared microscope screening.');
  await page.getByRole('button', { name: 'Send access request' }).click();
  await expect(page.getByText('Request awaiting review')).toBeVisible();
});

test('sample preparation, queue order and completion', async ({ page }) => {
  await switchPersona(page, 'u1');
  await page.goto('/instruments/i2');
  await page.getByLabel('Sample name').fill('Training batch');
  await page.getByLabel('Samples', { exact: true }).fill('2');
  await page.getByLabel('Matrix').fill('Reference solution');
  await page.getByLabel('Sample preparation').fill('Diluted in standard solvent');
  await page.getByLabel('Requested measurement').fill('Quantification');
  await page.getByRole('button', { name: 'Submit to queue' }).click();
  await expect(page.getByRole('status')).toContainText('Queue position #3');

  await switchPersona(page, 'u2');
  await page.getByRole('link', { name: 'Facility Console' }).click();
  await page.getByRole('combobox', { name: 'Managed instrument' }).click();
  await page.getByRole('option', { name: /Orbitrap Exploris/ }).click();
  const queue = page.getByRole('heading', { name: 'Sample queue' });
  await expect(queue).toBeVisible();
  const submitted = page.locator('.queue-card', { hasText: 'Training batch' });
  await expect(submitted.getByRole('button', { name: 'Start run' })).toBeDisabled();
  const first = page.locator('.queue-card', { hasText: 'Kinase inhibitor panel' });
  await first.getByRole('button', { name: 'Complete run' }).click();
  await first.getByRole('button', { name: 'Save result' }).click();
  await expect(first.locator('.pill')).toHaveText('Completed');
  const aged = page.locator('.queue-card', { hasText: 'MoS2 monolayer digest' });
  await aged.getByRole('button', { name: 'Start run' }).click();
  await aged.getByRole('button', { name: 'Complete run' }).click();
  await aged.getByRole('button', { name: 'Save result' }).click();
  await submitted.getByRole('button', { name: 'Start run' }).click();
  await submitted.getByRole('button', { name: 'Complete run' }).click();
  await submitted.getByLabel('Result link (optional, HTTPS)').fill('https://example.com/results/demo');
  await submitted.getByRole('button', { name: 'Save result' }).click();
  await expect(submitted.locator('.pill')).toHaveText('Completed');
});

test('finance downloads an identified CSV and committee records a decision', async ({ page }) => {
  await switchPersona(page, 'u3');
  await page.getByRole('link', { name: 'Finance Office' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Create and download batch (CSV)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('corelab-recharge-export.csv');
  const contents = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of contents) chunks.push(chunk);
  const exported = Buffer.concat(chunks).toString();
  expect(exported).toMatch(/batch_id.*charge_id.*grant_code.*amount_cents/);
  const [entry] = parse(exported, { columns: true }) as { batch_id: string; charge_id: string }[];
  await page.getByText('CSV and batch details', { exact: true }).click();
  await expect(page.getByText(entry.batch_id, { exact: true })).toBeVisible();
  const receipt = { name: 'receipt.csv', mimeType: 'text/csv', buffer: Buffer.from(
    'batch_id,charge_id,result,reason\n' + [entry.batch_id, entry.charge_id, 'accepted', ''].join(',') + '\n'
  ) };
  for (const expected of ['1 new decision recorded', '0 new decisions recorded']) {
    await page.getByLabel('Review results CSV').setInputFiles(receipt);
    await page.getByRole('button', { name: 'Upload review results' }).click();
    await expect(page.getByRole('status').filter({ hasText: expected })).toBeVisible();
  }

  await switchPersona(page, 'u4');
  await page.getByRole('link', { name: 'Governance' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.pill', { hasText: 'approved' }).first()).toBeVisible();
});

test('finance resolves a rejected refund with a new CSV and the same credit', async ({ page }) => {
  const post = async (path: string, data: object) => {
    const r = await page.request.post('/api' + path, { data });
    expect(r.ok(), await r.text()).toBeTruthy();
  };
  // This confirmed demo booking belongs to the Materials facility.
  await post('/session/switch', { userId: 'u5' });
  await post('/bookings/bk-seed-01/cancel', {});
  await post('/session/switch', { userId: 'u3' });
  const header = 'batch_id,charge_id,result,reason\n';
  const { batches } = await (await page.request.get('/api/finance/batches')).json();
  // A different flow may have left a partially reviewed batch in the shared demo.
  for (const batch of batches) {
    if (batch.facilityId !== 'materials') continue;
    const pending = batch.items.filter((i: { decision: string | null }) => i.decision === null);
    if (pending.length) await post(`/finance/batches/${batch.id}/receipt`, {
      csv: header + pending.map((i: { charge_id: string }) => `${batch.id},${i.charge_id},accepted,\n`).join(''),
    });
  }

  await page.goto('/finance');
  await page.getByRole('combobox', { name: 'Facility', exact: true }).click();
  await page.getByRole('option', { name: /Materials and Physical Sciences/ }).click();
  const download = async (name: string) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return parse(Buffer.concat(chunks), { columns: true }) as {
      batch_id: string; charge_id: string; amount_cents: string; reference: string;
    }[];
  };
  const upload = async (row: { batch_id: string; charge_id: string }, result: string) => {
    await page.getByLabel('Review results CSV').setInputFiles({
      name: 'review.csv', mimeType: 'text/csv',
      buffer: Buffer.from(header + `${row.batch_id},${row.charge_id},${result}\n`),
    });
    await page.getByRole('button', { name: 'Upload review results' }).click();
  };
  const original = (await download('Create and download batch (CSV)')).find((r) => r.amount_cents === '-34000');
  expect(original).toBeDefined();
  await upload(original!, 'rejected,Accounting period closed');
  const queue = page.getByRole('region', { name: 'Rejected refunds' });
  await expect(queue).toContainText('Accounting period closed');
  await queue.getByLabel('What changed?').fill('Reopened the accounting period');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  const [retry] = await download('Create retry CSV');
  expect(retry.batch_id).not.toBe(original!.batch_id);
  expect(retry).toEqual({ ...original, batch_id: retry.batch_id });
  await expect(queue).toBeHidden();
  await expect(page.getByText('Reopened the accounting period', { exact: true })).toBeVisible();
  await upload(retry, 'accepted,');
  const history = page.getByRole('region', { name: 'Charge and credit history' });
  const refund = history.getByRole('row').filter({ hasText: retry.reference });
  await expect(refund).toHaveCount(1);
  await expect(refund).toContainText('Credited to grant');
  await expect(refund).toContainText('Finance accepted');
});

test('cancelled equipment time goes to the next eligible researcher', async ({ page, baseURL }) => {
  const zone = 'America/New_York';
  const day = Temporal.Now.plainDateISO(zone).add({ days: 12 }).toString();
  const instrument = '/instruments/i1';
  async function viewDay(userId: string) {
    const login = await page.request.post('/api/session/switch', {
      data: { userId },
      headers: { origin: baseURL! },
    });
    expect(login.ok()).toBeTruthy();
    await page.goto(instrument);
    await page.locator('#booking-day').fill(day);
  }
  await viewDay('u1');
  const request = page.waitForResponse(
    (r) => r.url().endsWith('/api/bookings') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Confirm & reserve block' }).click();
  const booking = await request;
  expect(booking.ok()).toBeTruthy();
  const { id } = await booking.json();

  await viewDay('u5');
  await page.getByRole('button', { name: /Join and auto-book/ }).click();
  await expect(page.getByRole('button', { name: 'Leave waitlist' })).toBeVisible();

  // Use the first researcher's session to release exactly the block that was just booked.
  const login = await page.request.post('/api/session/switch', {
    data: { userId: 'u1' },
    headers: { origin: baseURL! },
  });
  expect(login.ok()).toBeTruthy();
  const cancel = await page.request.post('/api/bookings/' + id + '/cancel', {
    data: {},
    headers: { origin: baseURL! },
  });
  expect(cancel.ok()).toBeTruthy();

  await viewDay('u5');
  const state = await page.request.get('/api/bootstrap');
  const { bookings } = await state.json();
  const replacement = bookings.find(
    (b: { start: string; userId: string; status: string; instrumentId: string }) =>
      b.start.startsWith(day) &&
      b.userId === 'u5' &&
      b.status === 'booked' &&
      b.instrumentId === 'i1',
  );
  expect(replacement).toBeDefined();
  const release = await page.request.post('/api/bookings/' + replacement.id + '/cancel', {
    data: {},
    headers: { origin: baseURL! },
  });
  expect(release.ok()).toBeTruthy();
});
