import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { parse } from 'csv-parse/sync';
import type { Booking, Bootstrap, Charge } from '../../shared/types.ts';
import type { SandboxBalance, SandboxCheck, SandboxReport, SandboxRequest, SandboxVariant } from '../../shared/sandbox.ts';
import { proposeByRules } from '../../shared/funding-policy.ts';
import { createApp, type BookingRefund } from './app.ts';
import { iso } from './db.ts';

const grantA = 'g1';
const grantB = 'g2';
const strategies: SandboxVariant['id'][] = ['legacy', 'balance-only', 'linked-ledger'];
const cents = (amount: number) => Math.round(amount * 100);
const ms = (elapsed: number) => Math.round(elapsed * 100) / 100;
const packCheck = (name: string, passed: boolean, detail: string): SandboxCheck => ({ name, passed, detail });

function exerciseRefund(useActiveGrant: boolean): BookingRefund {
  return (store, _actorId, booking) => {
    const charge = useActiveGrant
      ? store.db.prepare(`SELECT p.grant_id FROM ledger_postings p
          WHERE p.activity_id = ? AND p.delta_cents < 0 AND NOT EXISTS
            (SELECT 1 FROM ledger_postings r WHERE r.reverses_id = p.id)`).get(booking.id)
      : undefined;
    if (useActiveGrant && !charge) throw new Error('No grant currently funds the booking.');
    const grantId = charge ? String(charge.grant_id) : booking.grantId;
    store.db.prepare('UPDATE grants SET balance = balance + ? WHERE id = ?').run(booking.amount, grantId);
    if (!useActiveGrant) {
      // Recreate the old behavior: credit the original grant and log a correction without a posting link.
      store.put('charges', {
        id: randomUUID(), reference: 'CORR-' + randomUUID(), instrumentId: booking.instrumentId,
        userId: booking.userId, grantId, amount: -booking.amount, status: 'refunded',
        description: 'Original booking grant refund · ' + booking.id, created: iso(),
      });
    }
  };
}

type ApiClient = Awaited<ReturnType<typeof openFixture>>;

async function openFixture(bookingRefund?: BookingRefund) {
  const { app, db } = createApp({ dbPath: ':memory:', authMode: 'demo', sandboxRefund: bookingRefund });
  const server = app.listen(0, '127.0.0.1');
  try { await once(server, 'listening'); } catch (error) { db.close(); throw error; }
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const requests: SandboxRequest[] = [];

  async function send<T>(step: string, path: string, options: {
    cookie?: string; input?: object; expected?: number; pick?: (data: T) => object;
  } = {}) {
    const method = options.input === undefined ? 'GET' : 'POST';
    const start = performance.now();
    const response = await fetch(base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: {
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.input === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: options.input === undefined ? undefined : JSON.stringify(options.input),
    });
    const body = await response.text();
    const elapsedMs = ms(performance.now() - start);
    const data = (response.headers.get('content-type')?.includes('application/json') ? JSON.parse(body) : body) as T;
    const expected = options.expected ?? 200;
    if (response.status !== expected) throw new Error(`${step} returned HTTP ${response.status}; expected ${expected}.`);
    requests.push({ step, method, path, status: response.status, elapsedMs, requestBody: options.input, evidence: options.pick?.(data) });
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  async function close() {
    try { await new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done())); }
    finally { db.close(); }
  }

  const balance = async (cookie: string, stage: string): Promise<SandboxBalance> => {
    const { data } = await send<Bootstrap>(stage, '/api/bootstrap', {
      cookie, pick: (snapshot) => ({ grants: snapshot.grants.filter((grant) => [grantA, grantB].includes(grant.id))
        .map((grant) => ({ code: grant.code, balanceCents: cents(grant.balance) })) }),
    });
    const original = data.grants.find((grant) => grant.id === grantA)!;
    const replacement = data.grants.find((grant) => grant.id === grantB)!;
    return { stage, originalCents: cents(original.balance), replacementCents: cents(replacement.balance) };
  };

  async function signIn(userId: string, role: string) {
    const { cookie } = await send<{ user: { role: string } }>('Open ' + role + ' session', '/api/session/switch', {
      input: { userId }, pick: (payload) => ({ role: payload.user.role }),
    });
    if (!cookie) throw new Error('Demo session cookie was missing.');
    return cookie;
  }
  return { requests, send, balance, signIn, close };
}

async function book(api: ApiClient, cookie: string, expectedDay?: string) {
  const { data: snapshot } = await api.send<Bootstrap>('Read facility booking dates', '/api/bootstrap', { cookie });
  const today = snapshot.instruments.find((item) => item.id === 'i1')?.today;
  if (!today) throw new Error('Sample instrument was missing.');
  const day = expectedDay ?? new Date(Date.parse(today + 'T12:00:00Z') + 3 * 86_400_000).toISOString().slice(0, 10);
  const { data: availability } = await api.send<{ amount: number; slots: { start: string; unavailable: string }[] }>(
    'Check availability for original grant', '/api/instruments/i1/availability?' + new URLSearchParams({ day, grantId: grantA }), {
      cookie, pick: (result) => ({ quoteCents: cents(result.amount), selectedStart: result.slots.find((slot) => !slot.unavailable)?.start }),
    });
  const start = availability.slots.find((slot) => !slot.unavailable)?.start;
  if (!start) throw new Error('Sample instrument had no open slot.');
  const { data: booking } = await api.send<Booking>('Book a four-hour session', '/api/bookings', {
    cookie, input: { instrumentId: 'i1', grantId: grantA, start, hours: 4 },
    pick: (result) => ({ bookingId: result.id, grantId: result.grantId, amountCents: cents(result.amount), start: result.start }),
  });
  return { booking, day };
}

type BatchRow = { batch_id: string; reference: string; charge_id: string; amount_cents: string };

function bookingRow(csv: string, bookingId: string) {
  return (parse(csv, { columns: true }) as BatchRow[]).find((row) => row.reference === bookingId);
}

async function rejectCharge(api: ApiClient, cookie: string, booking: Booking) {
  const { data: batch } = await api.send<{ id: string }>('Create finance batch', '/api/finance/batches', {
    cookie, input: { facilityId: 'materials' }, pick: (result) => ({ batchId: result.id }),
  });
  const path = '/api/finance/batches/' + batch.id;
  const exported = await api.send<string>('Download finance CSV', path + '/export', { cookie, pick: (csv) => {
    const row = bookingRow(csv, booking.id);
    return { batchId: row?.batch_id, chargeId: row?.charge_id, reference: row?.reference, amountCents: row ? Number(row.amount_cents) : undefined };
  }});
  const row = bookingRow(exported.data, booking.id);
  if (!row || Number(row.amount_cents) !== cents(booking.amount)) throw new Error('The export did not contain the booking charge.');
  await api.send('Import a sample rejection', path + '/receipt', {
    cookie, input: { csv: 'batch_id,charge_id,result,reason\n' + [batch.id, row.charge_id, 'rejected', 'Sample finance rejection'].join(',') + '\n' },
    pick: (result) => ({ batchId: batch.id, chargeId: row.charge_id, result: 'rejected', ...(result as object) }),
  });
  return row.charge_id;
}

const unchanged = (a: SandboxBalance, b: SandboxBalance) =>
  a.originalCents === b.originalCents && a.replacementCents === b.replacementCents;

async function readRefunds(api: ApiClient, cookie: string, booking: Booking) {
  const { data } = await api.send<Bootstrap>('Read the booking ledger', '/api/bootstrap', {
    cookie, pick: (snapshot) => ({ postings: snapshot.charges.filter((row) =>
      row.activityId === booking.id || row.description.includes(booking.id))
      .map(({ id, grantId, amount, postingKind, balanceChange, reversesChargeId }) => ({ id, grantId, chargeCents: cents(amount), postingKind, reversesChargeId,
        ledgerDeltaCents: balanceChange === undefined ? undefined : cents(balanceChange) })) }),
  });
  return data.charges.filter((row) => row.activityId === booking.id && row.postingKind === 'cancellation');
}

async function variant(id: SandboxVariant['id'], expectedDay?: string): Promise<{ result: SandboxVariant; day: string }> {
  const api = await openFixture(id === 'linked-ledger' ? undefined : exerciseRefund(id === 'balance-only'));
  try {
    const researcher = await api.signIn('u1', 'researcher');
    const finance = await api.signIn('u3', 'finance');
    const opening = await api.balance(researcher, 'Before booking');
    const { booking, day } = await book(api, researcher, expectedDay);
    const afterBooking = await api.balance(researcher, 'After booking');
    const chargeId = await rejectCharge(api, finance, booking);
    const amount = cents(booking.amount);
    const reviewAt = iso();
    const fundingEvidence = (state: Bootstrap) => {
      const charge = state.charges.find((item) => item.id === chargeId);
      if (!charge) throw new Error('The booking charge was missing from the finance response.');
      return {
        charge: { originalGrant: charge.grantId, amountCents: cents(charge.amount), status: charge.status },
        reviewAt,
        candidates: state.grants.map((grant) => ({
          id: grant.id, balanceCents: cents(grant.balance), expiresAt: grant.expires,
          sameResearcher: grant.userId === charge.userId, usableAtFacility: !!grant.facilityIds?.includes('materials'),
        })),
      };
    };
    const { data: funding } = await api.send<Bootstrap>('Read finance evidence for the grant rule', '/api/bootstrap', {
      cookie: finance, pick: (state) => {
        const evidence = fundingEvidence(state);
        return { ...evidence, proposal: proposeByRules(evidence) };
      },
    });
    const proposal = proposeByRules(fundingEvidence(funding));
    if (proposal?.action !== 'move') throw new Error('The grant rule did not find a unique eligible replacement.');
    const moved = await api.send<Charge>('Move charge to replacement grant', '/api/charges/' + chargeId + '/recharge', {
      cookie: finance, input: { grantId: proposal.grantId },
      pick: (charge) => ({ chargeId: charge.id, grantId: charge.grantId, amountCents: cents(charge.amount) }),
    });
    const afterMove = await api.balance(researcher, 'After grant switch');
    await api.send<Booking>('Cancel the booking', '/api/bookings/' + booking.id + '/cancel', {
      cookie: researcher, input: {}, pick: (result) => ({ bookingId: result.id, status: result.status }),
    });
    const afterRefund = await api.balance(researcher, 'After cancellation');
    const refunds = await readRefunds(api, researcher, booking);
    const { data: accounting } = await api.send<{grantId:string; opening:number; debits:number; credits:number}[]>(
      'Read grant ledger totals', '/api/grants/accounting', {
        cookie: researcher, pick: (rows) => ({ totals: rows.filter((row) => [grantA, grantB].includes(row.grantId)) }),
      });
    const tracks = (grantId: string, actual: number) => accounting.some((row) =>
      row.grantId === grantId && cents(row.opening - row.debits + row.credits) === actual);
    const checks = [
      packCheck('The replacement grant paid the charge',
        moved.data.grantId === grantB && afterBooking.originalCents === opening.originalCents - amount &&
        afterBooking.replacementCents === opening.replacementCents &&
        afterMove.originalCents === opening.originalCents && afterMove.replacementCents === opening.replacementCents - amount,
        'The first grant is credited and the replacement grant is charged the same amount.'),
      packCheck('Both grants returned to their starting balances', unchanged(opening, afterRefund),
        'Recovery requires each grant to reconcile separately. A combined total can hide an error.'),
      packCheck('One refund is linked to the booking on the paying grant', refunds.length === 1 &&
        refunds[0].grantId === grantB && refunds[0].reversesChargeId === moved.data.id && cents(refunds[0].balanceChange ?? 0) === amount,
        'The ledger must contain one refund for the full amount on the replacement grant.'),
      packCheck('Recorded transactions explain both final balances',
        tracks(grantA, afterRefund.originalCents) && tracks(grantB, afterRefund.replacementCents),
        'Starting ledger balance minus charges plus credits equals the balance shown for each grant.'),
    ];
    return { result: { id, bookingId: booking.id, amountCents: amount,
      balances: [opening, afterBooking, afterMove, afterRefund], checks, requests: api.requests }, day };
  } finally { await api.close(); }
}

async function regressions(day: string): Promise<SandboxReport['regressions']> {
  const api = await openFixture();
  try {
    const researcher = await api.signIn('u1', 'researcher');
    const finance = await api.signIn('u3', 'finance');
    const start = await api.balance(researcher, 'Before booking');
    const { booking } = await book(api, researcher, day);
    const chargeId = await rejectCharge(api, finance, booking);
    const beforeAttempt = await api.balance(researcher, 'Before same-grant request');
    const refused = await api.send<{code: string; error: string}>('Try to move the charge to the same grant',
      '/api/charges/' + chargeId + '/recharge', {
        cookie: finance, input: { grantId: grantA }, expected: 422, pick: (result) => result,
      });
    const afterAttempt = await api.balance(researcher, 'After same-grant request');
    const cancel = '/api/bookings/' + booking.id + '/cancel';
    await api.send('Cancel booking with no grant switch', cancel, { cookie: researcher, input: {} });
    const afterCancel = await api.balance(researcher, 'After the first cancellation');
    await api.send('Retry the same cancellation', cancel, { cookie: researcher, input: {} });
    const afterRetry = await api.balance(researcher, 'After cancellation retry');
    const refunds = await readRefunds(api, researcher, booking);
    return {
      checks: [
        packCheck('A same-grant move is refused', refused.data.code === 'invalid_submission' && unchanged(beforeAttempt, afterAttempt),
          'Expected HTTP 422 and unchanged balances. The request would not move the charge.'),
        packCheck('Cancellation without a grant switch refunds the original grant', unchanged(start, afterCancel) &&
          refunds.length === 1 && refunds[0].grantId === grantA && refunds[0].reversesChargeId === chargeId,
          'The original grant paid this booking, so it receives the credit.'),
        packCheck('Retrying cancellation does not issue a second refund', unchanged(afterCancel, afterRetry) && refunds.length === 1,
          'Expected HTTP 200 for the retry, with one refund and unchanged balances.'),
      ],
      requests: api.requests,
    };
  } finally { await api.close(); }
}

export async function runSandbox(): Promise<SandboxReport> {
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const runId = randomUUID();
  const results: SandboxVariant[] = [];
  let day: string | undefined;
  for (const strategy of strategies) {
    const answer = await variant(strategy, day);
    day = answer.day;
    results.push(answer.result);
  }
  const verification = await regressions(day!);
  return { runId, startedAt, elapsedMs: ms(performance.now() - start), originalGrant: 'NSF-DMR-2408812',
    replacementGrant: 'DOE-BES-2510440', variants: results, regressions: verification };
}

export function registerSandbox(app: Express, { allowCrossSiteFrom }: { allowCrossSiteFrom?: string } = {}) {
  let running = false;
  app.post('/api/sandbox/refund', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.get('sec-fetch-site') === 'cross-site' && (!allowCrossSiteFrom || req.get('origin') !== allowCrossSiteFrom)) {
      res.status(403).json({ error: 'Open the sandbox directly in the demo to run it.' });
      return;
    }
    if (running) {
      res.status(429).json({ error: 'A sandbox run is in progress. Try again in a moment.' });
      return;
    }
    running = true;
    try { res.json(await runSandbox()); }
    catch (error) {
      console.error('Sandbox run failed:', error instanceof Error ? error.message : String(error));
      res.status(500).json({ error: 'The sandbox could not complete this run. Try a fresh run.' });
    } finally { running = false; }
  });
}
