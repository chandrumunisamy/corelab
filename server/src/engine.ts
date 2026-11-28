import { recordDebit } from './ledger.ts';
import { randomUUID } from 'node:crypto';
import type { Store } from './db.ts';
import { iso } from './db.ts';
import type { User, Instrument, Grant, Booking, Sample, Charge, Audit } from '../../shared/types.ts';

export class GateError extends Error {
  code: string;
  path?: string[];
  constructor(code: string, message: string, path?: string[]) {
    super(message);
    this.code = code;
    this.path = path;
  }
}

const DAY = 86_400_000;
export const isExpired = (g: Grant, at: string) => new Date(g.expires).getTime() < new Date(at).getTime();
export const ageDays = (created: string, now: string) => (new Date(now).getTime() - new Date(created).getTime()) / DAY;

/** Recharge amount in whole dollars: hourly (assisted/self) or per-sample plus consumables. */
export function computeAmount(i: Instrument, input: { assisted?: boolean; hours?: number; count?: number }) {
  if (i.mode === 'queue') {
    const count = Math.max(1, Math.floor(input.count ?? 1));
    return i.sampleRate * count + i.consumableRate * count;
  }
  const hours = Math.max(1, Math.floor(input.hours ?? i.blockHours));
  return (input.assisted ? i.assistedRate : i.hourlyRate) * hours;
}

/** Training gate: current, unexpired certification enforced server-side. */
export function requireCertification(store: Store, user: User, i: Instrument, at: string) {
  const cert = store.all('certifications').find(
    (c) => c.userId === user.id && c.instrumentId === i.id && c.level === 'independent' && new Date(c.expires).getTime() >= new Date(at).getTime(),
  );
  if (!cert) {
    throw new GateError(
      'training_required',
      `Training required: ${i.trainingRequired}.`,
      ['Request training', `Next session: ${new Date(i.nextTraining).toLocaleDateString()}`],
    );
  }
  return cert;
}

/** Access tier gate: same-department use, network tier, or approved access request passes. */
export function requireAccess(store: Store, user: User, i: Instrument) {
  if (user.department === i.department || i.access === 'network') return;
  const approved = store.all('accessRequests').some(
    (r) => r.userId === user.id && r.instrumentId === i.id && r.status === 'approved',
  );
  if (!approved) {
    throw new GateError(
      'access_denied',
      i.access === 'collaboration'
        ? 'Collaboration-only instrument — custodian approval is required before booking.'
        : 'Restricted-tier instrument — custodian approval is required first.',
      ['Request access'],
    );
  }
}

/** Atomic check-and-charge: expiry and balance verified at activity start, grant debited, ledger row written. */
export function checkAndCharge(
  store: Store, user: User, i: Instrument, grant: Grant, amount: number, reference: string, description: string, at: string,
): Charge {
  if (grant.userId !== user.id) throw new GateError('grant_not_yours', 'Select one of your own grants.');
  if (isExpired(grant, at)) {
    throw new GateError(
      'grant_expired',
      `Grant ${grant.code} expired ${new Date(grant.expires).toLocaleDateString()} — before this activity starts.`,
      ['Choose an active grant'],
    );
  }
  if (grant.balance < amount) {
    throw new GateError(
      'insufficient_funds',
      `Grant ${grant.code} has $${grant.balance.toLocaleString()} remaining; this action charges $${amount.toLocaleString()}.`,
      ['Choose another grant'],
    );
  }
  grant.balance -= amount;
  store.put('grants', grant);
  const charge: Charge = {
    id: randomUUID(),
    instrumentId: i.id,
    userId: user.id,
    grantId: grant.id,
    reference,
    description,
    amount,
    status: 'pending',
    created: iso(),
  };
  store.put('charges', charge);
  recordDebit(store, charge);
  return charge;
}

/**
 * Queue priority rank:
 * 0 = protected class (home-department submitter OR network submission aged >= 7 days)
 * 1 = standard cross-department network submission (< 7 days old)
 */
export function sampleRank(sample: Sample, instrument: Instrument, submitter: User | undefined, now: string): number {
  const isHome = submitter?.department === instrument.department;
  const isAged = ageDays(sample.created, now) >= 7;
  return isHome || isAged ? 0 : 1;
}

export function orderQueue(samples: Sample[], instrument: Instrument, usersById: ReadonlyMap<string, User>, now: string): Sample[] {
  const active = samples.filter((sample) => sample.instrumentId === instrument.id &&
    (sample.status === 'waiting' || sample.status === 'running'));
  active.sort((a, b) => {
    // Running samples always sit ahead of waiting samples
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1;
    const ra = sampleRank(a, instrument, usersById.get(a.userId), now);
    const rb = sampleRank(b, instrument, usersById.get(b.userId), now);
    return ra - rb || a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
  });
  return active;
}

export function syncQueuePositions(store: Store, instrument: Instrument, now: string): Sample[] {
  const usersById = new Map(store.all('users').map((user) => [user.id, user]));
  const active = orderQueue(store.all('samples'), instrument, usersById, now);
  active.forEach((s, idx) => {
    const pos = idx + 1;
    if (s.position !== pos) {
      s.position = pos;
      store.put('samples', s);
    }
  });
  return active;
}

export function audit(store: Store, actor: string, action: string, entity: string, detail: string) {
  const row: Audit = { id: randomUUID(), actor, action, entity, detail, created: iso() };
  store.put('audit', row);
}

export function notify(store: Store, userId: string, title: string, message: string) {
  store.put('notices', { id: randomUUID(), userId, title, message, created: iso(), read: false });
}

export function bookingRow(b: Omit<Booking, 'id' | 'created'>): Booking {
  return { ...b, id: `bk-${randomUUID()}`, created: iso() };
}
