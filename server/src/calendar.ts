import { Temporal } from '@js-temporal/polyfill';
import type { Store } from './db.ts';
import type { Instrument, User } from '../../shared/types.ts';
import { GateError, computeAmount, requireAccess, requireCertification, isExpired } from './engine.ts';
import { getFacility, grantAtFacility } from './facilities.ts';

type Facility = ReturnType<typeof getFacility>;
export const bookingHorizon = 60;

export function instant(input: unknown) {
  if (typeof input !== 'string') throw new GateError('invalid_window', 'Provide a date and time with a UTC offset.');
  try { return Temporal.Instant.from(input).toString({ smallestUnit: 'millisecond' }); }
  catch { throw new GateError('invalid_window', 'Provide a date and time with a UTC offset.'); }
}

function localDay(value: unknown) {
  try {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError();
    return Temporal.PlainDate.from(value);
  } catch { throw new GateError('invalid_window', 'Choose a calendar date.'); }
}

export function facilityInstant(input: unknown, facility: Facility) {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) {
    throw new GateError('invalid_window', 'Enter a local date and time.');
  }
  try {
    return Temporal.PlainDateTime.from(input).toZonedDateTime(facility.timeZone, { disambiguation: 'reject' })
      .toInstant().toString({ smallestUnit: 'millisecond' });
  } catch { throw new GateError('invalid_window', 'Choose a time that occurs exactly once in the facility time zone.'); }
}

export function dayBounds(facility: Facility) {
  const today = Temporal.Now.plainDateISO(facility.timeZone);
  return { today: today.toString(), lastDay: today.add({ days: bookingHorizon }).toString() };
}

function localTime(day: Temporal.PlainDate, hour: number, facility: Facility) {
  const date = hour === 24 ? day.add({ days: 1 }) : day;
  return date.toZonedDateTime({ timeZone: facility.timeZone, plainTime: { hour: hour % 24 } });
}

export function windows(instrument: Instrument, day: Temporal.PlainDate, facility: Facility) {
  const opening = localTime(day, facility.opens, facility);
  const closing = localTime(day, facility.closes, facility);
  const step = instrument.blockHours;
  if (!Number.isInteger(step) || step < 1) throw new Error('Instrument has an invalid block length.');
  const slots = [];
  for (let start = opening; ; start = start.add({ hours: step })) {
    const end = start.add({ hours: step });
    if (Temporal.ZonedDateTime.compare(end, closing) > 0) break;
    slots.push({ start: start.toInstant().toString({ smallestUnit: 'millisecond' }),
      end: end.toInstant().toString({ smallestUnit: 'millisecond' }) });
  }
  return slots;
}

export function bookingWindow(instrument: Instrument, facility: Facility, start: string, hours: unknown) {
  const count = hours ?? instrument.blockHours;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 24 || count % instrument.blockHours) {
    throw new GateError('granularity', 'Choose a duration in whole instrument blocks.');
  }
  const at = Temporal.Instant.from(start);
  const day = at.toZonedDateTimeISO(facility.timeZone).toPlainDate();
  const { lastDay } = dayBounds(facility);
  if (at.epochMilliseconds <= Date.now() || day.toString() > lastDay) {
    throw new GateError('invalid_window', 'Choose a future time within the booking window.');
  }
  const slots = windows(instrument, day, facility);
  const index = slots.findIndex((slot) => slot.start === start);
  const last = slots[index + (count / instrument.blockHours) - 1];
  if (index < 0 || !last) throw new GateError('granularity', 'Choose a block within facility operating hours.');
  return { start, end: last.end, hours: count };
}

export function hasDowntime(store: Store, id: string, start: string, end: string) {
  return Boolean(store.db.prepare('SELECT 1 FROM downtime WHERE instrument_id = ? AND closed IS NULL AND start < ? AND end > ? LIMIT 1')
    .get(id, end, start));
}

export function calendar(store: Store, instrument: Instrument, facility: Facility, dayValue: unknown, user: User, grantId: unknown, assisted: boolean) {
  const day = localDay(dayValue);
  const bounds = dayBounds(facility);
  if (day.toString() < bounds.today || day.toString() > bounds.lastDay) {
    throw new GateError('invalid_window', 'Choose a date within the booking window.');
  }
  const grant = typeof grantId === 'string' ? store.get('grants', grantId) : undefined;
  const amount = computeAmount(instrument, { assisted });
  return { ...bounds, facility, amount, slots: windows(instrument, day, facility).map((slot) => {
    let unavailable = '';
    if (Date.parse(slot.start) <= Date.now()) unavailable = 'Past';
    else if (instrument.status === 'maintenance' || hasDowntime(store, instrument.id, slot.start, slot.end)) unavailable = 'Maintenance';
    else if (assisted) unavailable = 'Contact the facility for assistance';
    else if (store.hasBookingOverlap(instrument.id, slot.start, slot.end)) unavailable = 'Reserved';
    else {
      try {
        requireAccess(store, user, instrument);
        requireCertification(store, user, instrument, slot.end);
        if (!grant || grant.userId !== user.id || !grantAtFacility(store, grant.id, facility.id)) unavailable = 'Choose a grant';
        else if (isExpired(grant, slot.start)) unavailable = 'Grant expired';
        else if (grant.balance < amount) unavailable = 'Insufficient funds';
      } catch (error) {
        if (!(error instanceof GateError)) throw error;
        unavailable = error.code === 'training_required' ? 'Certification required' : 'Access required';
      }
    }
    return { ...slot, unavailable };
  }) };
}
