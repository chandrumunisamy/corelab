import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { runSandbox } from '../src/sandbox.ts';

test('the refund sandbox uses fresh state and distinguishes a balance patch from a linked refund', async () => {
  const first = await runSandbox();
  const second = await runSandbox();
  assert.notEqual(first.runId, second.runId);
  const one = first.variants[0];
  assert.equal(one.amountCents, 34000);
  assert.deepEqual(first.variants.map((variant) => variant.checks.map((check) => check.passed)), [
    [true, false, false, false], [true, true, false, false], [true, true, true, true],
  ]);
  assert.deepEqual(first.regressions.checks.map((check) => check.passed), [true, true, true]);
  const base = one.balances[0];
  for (const report of [first, second]) {
    assert.deepEqual(report.variants.map((variant) => variant.amountCents), [34000, 34000, 34000]);
    const [original, balanceOnly, linked] = report.variants;
    for (const variant of report.variants) {
      assert.deepEqual(variant.balances[0], base);
      const requests = variant.requests;
      assert(requests.every((row) => row.status === 200 && row.elapsedMs >= 0));
      const booked = requests.find((row) => row.step === 'Book a four-hour session')?.evidence;
      assert.deepEqual(booked && 'bookingId' in booked && booked.bookingId, variant.bookingId);
      const exported = requests.find((row) => row.step === 'Download finance CSV')?.evidence;
      assert.deepEqual(exported && 'reference' in exported && exported.reference, variant.bookingId);
    }
    const ending = (variant: typeof one) => variant.balances.at(-1)!;
    assert.equal(ending(original).originalCents, base.originalCents + 34000);
    assert.equal(ending(original).replacementCents, base.replacementCents - 34000);
    assert.deepEqual(ending(balanceOnly), ending(linked));
    const refusal = report.regressions.requests.find((row) => row.status === 422);
    assert.match(refusal?.step ?? '', /same grant/);
  }
  const allBookings = [first, second].flatMap((report) => report.variants.map((variant) => variant.bookingId));
  assert.equal(new Set(allBookings).size, 6);
});

test('refund experiment overrides require an in-memory demo fixture', () => {
  assert.throws(() => createApp({ authMode: 'oidc', dbPath: ':memory:', sandboxRefund: () => {} }), /in-memory demo/);
  assert.throws(() => createApp({ authMode: 'demo', sandboxRefund: () => {} }), /in-memory demo/);
});
