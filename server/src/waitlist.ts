import type { Booking, User } from '../../shared/types.ts';
import type { Store } from './db.ts';
import {
  audit,
  bookingRow,
  checkAndCharge,
  computeAmount,
  GateError,
  isExpired,
  notify,
  requireAccess,
  requireCertification,
} from './engine.ts';
import { bookingWindow, hasDowntime } from './calendar.ts';
import { grantAtFacility, instrumentFacility, isMember } from './facilities.ts';

export function createWaitlist(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS waitlist (
    position INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id TEXT NOT NULL REFERENCES bookings(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    grant_id TEXT NOT NULL REFERENCES grants(id),
    approved_amount INTEGER NOT NULL,
    UNIQUE(booking_id, user_id)
  )`);
}

// Recheck every condition at cancellation. A grant can expire while its owner waits.
function eligible(store: Store, user: User, booking: Booking, grantId: string, limit: number) {
  const instrument = store.get('instruments', booking.instrumentId);
  const facility = instrumentFacility(store, booking.instrumentId);
  if (
    !instrument ||
    instrument.mode !== 'scheduled' ||
    !facility ||
    !isMember(store, user, facility.id)
  ) {
    throw new GateError('forbidden', 'You need access to this facility.');
  }
  const block = bookingWindow(instrument, facility, booking.start, instrument.blockHours);
  if (
    block.end !== booking.end ||
    instrument.status === 'maintenance' ||
    hasDowntime(store, instrument.id, block.start, block.end)
  ) {
    throw new GateError('invalid_window', 'Choose a single scheduled block outside maintenance.');
  }
  requireAccess(store, user, instrument);
  requireCertification(store, user, instrument, block.end);
  const grant = store.get('grants', grantId);
  if (
    !grant ||
    grant.userId !== user.id ||
    !grantAtFacility(store, grant.id, facility.id) ||
    isExpired(grant, block.start)
  ) {
    throw new GateError('forbidden', 'Select your own active grant at this facility.');
  }
  const amount = computeAmount(instrument, { hours: block.hours });
  if (!Number.isSafeInteger(limit) || limit !== amount || grant.balance < amount) {
    throw new GateError('invalid_submission', 'Check the current price and available balance.');
  }
  return { instrument, grant, amount };
}

export function changeWaitlist(
  store: Store,
  user: User,
  bookingId: string,
  action: unknown,
  grantId: string,
  amount: number,
) {
  if (action === 'leave') {
    store.db
      .prepare('DELETE FROM waitlist WHERE booking_id=? AND user_id=?')
      .run(bookingId, user.id);
    return { joined: false };
  }
  if (action !== 'join') throw new GateError('invalid_submission', 'Choose join or leave.');
  const booking = store.get('bookings', bookingId);
  if (!booking || booking.status !== 'booked' || booking.userId === user.id) {
    throw new GateError('invalid_state', 'This booking cannot be waitlisted.');
  }
  eligible(store, user, booking, grantId, amount);
  // Updating the funding account keeps the original place in line.
  store.db
    .prepare(
      `INSERT INTO waitlist(booking_id,user_id,grant_id,approved_amount)
    VALUES(?,?,?,?) ON CONFLICT(booking_id,user_id)
    DO UPDATE SET grant_id=excluded.grant_id, approved_amount=excluded.approved_amount`,
    )
    .run(bookingId, user.id, grantId, amount);
  return { joined: true };
}

export function waitingStatus(
  store: Store,
  instrumentId: string,
  start: string,
  end: string,
  userId: string,
) {
  const row = store.db
    .prepare(
      `SELECT b.id, w.position FROM bookings b
      LEFT JOIN waitlist w ON w.booking_id=b.id AND w.user_id=?
      WHERE b.instrument_id=? AND b.start=? AND b.end=? AND b.status='booked' AND b.user_id!=?`,
    )
    .get(userId, instrumentId, start, end, userId);
  if (!row) return {};
  return { waitlistId: String(row.id), waiting: row.position !== null };
}

export function clearWaitlist(store: Store, bookingId: string) {
  store.db.prepare('DELETE FROM waitlist WHERE booking_id=?').run(bookingId);
}

// Runs INSIDE the transaction that refunds the first researcher. Unexpected errors
// roll the entire operation back. Only a failed eligibility check may skip a person.
export function fillCancellation(store: Store, previous: Booking) {
  const entries = store.db
    .prepare('SELECT * FROM waitlist WHERE booking_id=? ORDER BY position')
    .all(previous.id);
  for (const entry of entries) {
    store.db.prepare('DELETE FROM waitlist WHERE position=?').run(entry.position);
    const user = store.get('users', String(entry.user_id));
    if (!user) continue;
    let approval;
    try {
      approval = eligible(
        store,
        user,
        previous,
        String(entry.grant_id),
        Number(entry.approved_amount),
      );
    } catch (error) {
      if (!(error instanceof GateError)) throw error;
      notify(store, user.id, 'Waitlist skipped', error.message);
      continue;
    }
    const { instrument, grant, amount } = approval;
    if (store.hasBookingOverlap(instrument.id, previous.start, previous.end)) {
      throw new GateError('overlap', 'The released block is no longer free.');
    }
    const next = bookingRow({
      instrumentId: instrument.id,
      userId: user.id,
      grantId: grant.id,
      start: previous.start,
      end: previous.end,
      status: 'booked',
      assisted: false,
      amount,
    });
    checkAndCharge(
      store,
      user,
      instrument,
      grant,
      amount,
      next.id,
      instrument.name + ' · waitlist',
      next.start,
    );
    store.put('bookings', next);
    // Preserve everyone behind the new owner in case that person cancels too.
    store.db
      .prepare('UPDATE waitlist SET booking_id=? WHERE booking_id=?')
      .run(next.id, previous.id);
    audit(store, user.id, 'booked', 'booking:' + next.id, 'Waitlist promotion from ' + previous.id);
    notify(
      store,
      user.id,
      'Waitlist reservation confirmed',
      instrument.name + ' · ' + next.start + ' · $' + amount + ' charged to ' + grant.code,
    );
    return;
  }
}
