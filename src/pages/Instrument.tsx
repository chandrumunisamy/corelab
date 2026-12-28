import { SelectField } from '../components/SelectField';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Booking, Grant, Instrument as InstrumentRecord, Sample } from '../../shared/types';
import { InstrumentArtwork } from '../components/InstrumentArtwork';
import { api, useRegistry } from '../lib/registry';
import { money } from './Directory';
import { formatDeadline, grantOptions, fundingIssue } from '../lib/funding';
import { CalendarClock, CircleCheck, ShieldCheck } from 'lucide-react';

interface Slot {
  start: string;
  end: string;
  unavailable: string;
  waitlistId?: string;
  waiting?: boolean;
}
interface Availability {
  amount: number;
  slots: Slot[];
}

const formatRange = (slot: Slot, timeZone: string) =>
  new Intl.DateTimeFormat('en', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).formatRange(new Date(slot.start), new Date(slot.end));

const formatTime = (value: string, timeZone: string, showDay = false) =>
  new Intl.DateTimeFormat('en', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    ...(showDay ? { weekday: 'short', month: 'short', day: 'numeric' } : {}),
  }).format(new Date(value));

export default function Instrument() {
  const { id } = useParams();
  const { data, refresh } = useRegistry();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [cancelTarget, setCancelTarget] = useState('');
  const instrument = data?.instruments.find((item) => item.id === id);
  if (!data || !instrument)
    return (
      <main className="app-shell">
        <h1>Instrument unavailable</h1>
        <Link to="/">Back to instruments</Link>
      </main>
    );

  const timeZone = instrument.facility?.timeZone ?? 'UTC';
  const grants = data.grants.filter(
    (grant) =>
      grant.userId === data.user.id &&
      (!instrument.facility || grant.facilityIds?.includes(instrument.facility.id)),
  );
  const requests = data.accessRequests.filter(
    (row) => row.userId === data.user.id && row.instrumentId === id,
  );
  const access =
    instrument.access === 'network' ||
    data.user.department === instrument.department ||
    requests.some((row) => row.status === 'approved');
  const trainingRequested = data.trainingRequests.some(
    (row) => row.userId === data.user.id && row.instrumentId === id,
  );
  const mostRecentDecision = [...requests].sort((a, b) => b.created.localeCompare(a.created))[0]
    ?.status;
  const requestPending = requests.some((row) => row.status === 'pending');
  const certification = [...data.certifications]
    .sort((a, b) => b.expires.localeCompare(a.expires))
    .find(
      (row) =>
        row.userId === data.user.id && row.instrumentId === id && row.level === 'independent',
    );
  const trained = !!certification && Date.parse(certification.expires) >= Date.now();
  const bookings = data.bookings.filter(
    (row) => row.instrumentId === id && row.status === 'booked' && Date.parse(row.end) > Date.now(),
  );
  const samples = data.samples.filter(
    (row) => row.instrumentId === id && row.userId === data.user.id,
  );
  const run = async (action: () => Promise<string>) => {
    setError('');
    setMessage('');
    setPending(true);
    try {
      setMessage(await action());
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="app-shell instrument-workspace">
      <Link className="back-link" to="/">
        ← All instruments
      </Link>
      <header className="page-header instrument-header">
        <div>
          <p className="eyebrow">
            {instrument.facility?.name} · {instrument.category}
          </p>
          <h1>{instrument.name}</h1>
          <p>
            {instrument.location} · {instrument.custodian}
          </p>
        </div>
        <div className="detail-thumb">
          <InstrumentArtwork kind={instrument.image} />
        </div>
      </header>

      {message && (
        <p className="state ok" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="state err" role="alert">
          {error}
        </p>
      )}

      <div className="detail-grid">
        <div>
          {instrument.mode === 'scheduled' ? (
            <BookingForm instrument={instrument} grants={grants} pending={pending} run={run} />
          ) : (
            <SampleForm
              instrument={instrument}
              grants={grants}
              pending={pending}
              access={access}
              run={run}
            />
          )}
          {instrument.mode === 'scheduled' ? (
            <section className="panel">
              <h2>Upcoming reservations</h2>
              {!bookings.length && <p className="muted">No upcoming reservations.</p>}
              {bookings.map((booking) => (
                <div className="activity-row" key={booking.id}>
                  <div className="row spread">
                    <strong>{formatTime(booking.start, timeZone, true)}</strong>
                    <Link
                      className="linklike"
                      to={
                        '/grants?activity=' +
                        encodeURIComponent(booking.id) +
                        '#transaction-history'
                      }
                    >
                      View charge and refunds
                    </Link>
                  </div>
                  {Date.parse(booking.start) > Date.now() &&
                    (cancelTarget === booking.id ? (
                      <div className="cancel-confirm">
                        <p>
                          Cancel this reservation and return {money(booking.amount)} to the grant
                          that paid for it?
                        </p>
                        <div className="row">
                          <button
                            className="btn danger small"
                            disabled={pending}
                            onClick={() =>
                              void run(async () => {
                                await api('/api/bookings/' + booking.id + '/cancel', {});
                                setCancelTarget('');
                                return 'Reservation cancelled. The paying grant has been credited.';
                              })
                            }
                          >
                            Confirm cancellation
                          </button>
                          <button className="btn ghost small" onClick={() => setCancelTarget('')}>
                            Keep reservation
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="btn ghost small"
                        disabled={pending}
                        onClick={() => setCancelTarget(booking.id)}
                      >
                        Cancel reservation
                      </button>
                    ))}
                </div>
              ))}
            </section>
          ) : (
            <section className="panel">
              <h2>Your submissions</h2>
              {!samples.length && <p className="muted">No submissions for this instrument.</p>}
              {samples.map((sample) => (
                <div className="activity-row" key={sample.id}>
                  <div className="row spread">
                    <strong>{sample.name}</strong>
                    <span className="pill">
                      {sample.status === 'waiting'
                        ? 'Waiting for staff'
                        : sample.status === 'running'
                          ? 'Being processed'
                          : sample.status[0].toUpperCase() + sample.status.slice(1)}
                    </span>
                  </div>
                  <p>
                    {sample.count} samples · {money(sample.amount)}
                    {sample.status === 'waiting' ? ` · Queue position ${sample.position}` : ''}
                  </p>
                  {sample.reason && (
                    <p>
                      <strong>Return reason</strong> {sample.reason}
                    </p>
                  )}
                  <Link
                    className="linklike"
                    to={
                      '/grants?activity=' + encodeURIComponent(sample.id) + '#transaction-history'
                    }
                  >
                    View grant transactions
                  </Link>
                  {sample.resultUrl &&
                    URL.canParse(sample.resultUrl) &&
                    new URL(sample.resultUrl).protocol === 'https:' && (
                      <a href={sample.resultUrl} target="_blank" rel="noreferrer">
                        Open results
                      </a>
                    )}
                </div>
              ))}
            </section>
          )}
        </div>
        <aside>
          <section className="panel eligibility" id="use-requirements">
            <h2>
              {instrument.mode === 'scheduled'
                ? 'Can I use this instrument?'
                : 'Can I submit samples?'}
            </h2>
            <div className="eligibility-item">
              <span className="eligibility-icon">
                <ShieldCheck size={18} aria-hidden="true" />
              </span>
              <div>
                <h3>Facility permission</h3>
                <p className="eligibility-status">
                  {access
                    ? 'You have permission'
                    : requestPending
                      ? 'Request awaiting review'
                      : mostRecentDecision === 'rejected'
                        ? 'Previous request declined'
                        : 'Permission required'}
                </p>
                <p>
                  {access
                    ? instrument.access === 'network'
                      ? 'This facility lets eligible campus members use this instrument.'
                      : data.user.department === instrument.department
                        ? 'Your department can use this instrument.'
                        : 'The facility approved your access request.'
                    : requestPending
                      ? 'The facility will review your request before you can proceed.'
                      : 'Ask the facility to approve your use of this instrument.'}
                </p>
              </div>
            </div>
            {!access && !requestPending && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const reason = new FormData(event.currentTarget).get('reason');
                  void run(async () => {
                    await api('/api/access-requests', { instrumentId: id, reason });
                    return 'Access request sent.';
                  });
                }}
              >
                <div className="field">
                  <label htmlFor="access-reason">Why do you need this instrument?</label>
                  <textarea id="access-reason" name="reason" rows={3} maxLength={1500} required />
                </div>
                <button className="btn ghost" disabled={pending}>
                  Send access request
                </button>
              </form>
            )}
            <div className="eligibility-item">
              <span className="eligibility-icon">
                <CircleCheck size={18} aria-hidden="true" />
              </span>
              <div>
                <h3>
                  {instrument.mode === 'scheduled'
                    ? 'Operator training'
                    : 'Who operates the instrument'}
                </h3>
                {instrument.mode === 'scheduled' ? (
                  <>
                    <p className="eligibility-status">
                      {trained
                        ? 'You can operate it on your own'
                        : trainingRequested
                          ? 'Training request sent'
                          : certification
                            ? 'Your certification expired'
                            : 'Certification required'}
                    </p>
                    {certification && (
                      <p>
                        {trained ? 'Valid through' : 'Expired'}{' '}
                        {formatDeadline(certification.expires, timeZone)}.
                      </p>
                    )}
                    <p>Certification must last until the session ends.</p>
                    <p>{instrument.trainingRequired}</p>
                    {!trained &&
                      !trainingRequested &&
                      Date.parse(instrument.nextTraining) > Date.now() && (
                        <button
                          className="btn ghost"
                          disabled={pending}
                          onClick={() =>
                            void run(async () => {
                              await api('/api/training', { instrumentId: id });
                              return 'Training request sent. The facility will review it.';
                            })
                          }
                        >
                          Request training
                        </button>
                      )}
                    {!trained &&
                      !trainingRequested &&
                      Date.parse(instrument.nextTraining) <= Date.now() && (
                        <p>Contact {instrument.custodian} to arrange training.</p>
                      )}
                  </>
                ) : (
                  <p>Staff operate the instrument for you.</p>
                )}
              </div>
            </div>
          </section>
          <section className="panel">
            <h2>Instrument specifications</h2>
            <p>{instrument.description}</p>
            <dl className="kv">
              <dt>Model</dt>
              <dd>{instrument.model}</dd>
              <dt>Resolution</dt>
              <dd>{instrument.resolution}</dd>
              <dt>Sample types</dt>
              <dd>{instrument.sampleTypes.join(', ')}</dd>
              <dt>Capabilities</dt>
              <dd>{instrument.capabilities.join(', ')}</dd>
            </dl>
          </section>
        </aside>
      </div>
    </main>
  );
}

type Run = (action: () => Promise<string>) => Promise<void>;

function useRequestId() {
  const previous = useRef<{ input: string; id: string } | undefined>(undefined);
  return (input: unknown, reset = false) => {
    const key = JSON.stringify(input);
    if (reset || previous.current?.input !== key)
      previous.current = { input: key, id: crypto.randomUUID() };
    return previous.current!.id;
  };
}

function tomorrow(date: string) {
  return new Date(Date.parse(date + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10);
}

function BookingForm({
  instrument,
  grants,
  pending,
  run,
}: {
  instrument: InstrumentRecord;
  grants: Grant[];
  pending: boolean;
  run: Run;
}) {
  const [day, setDay] = useState(() => (instrument.today ? tomorrow(instrument.today) : ''));
  const requestId = useRequestId();
  const [grantId, setGrantId] = useState('');
  const [choice, setChoice] = useState('');
  const [preview, setPreview] = useState<{ key: string; value: Availability }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const selectedGrant =
    grants.find((grant) => grant.id === grantId) ??
    grants.find((grant) => grant.balance > 0 && Date.parse(grant.expires) >= Date.now());
  const funding = selectedGrant?.id ?? '';
  const timeZone = instrument.facility?.timeZone ?? 'UTC';

  const key = JSON.stringify([day, funding, revision]);
  const result = preview?.key === key ? preview.value : undefined;
  const slot = result?.slots.find((item) => item.start === choice && !item.unavailable);
  const slotPrice = result?.amount ?? instrument.hourlyRate * instrument.blockHours;

  useEffect(() => {
    const request = new AbortController();
    setPreview(undefined);
    setError('');
    setChoice('');
    if (!day) return;
    const params = new URLSearchParams({ day, grantId: funding });
    void api<Availability>(
      `/api/instruments/${instrument.id}/availability?${params}`,
      undefined,
      'GET',
      request.signal,
    )
      .then((value) => {
        if (request.signal.aborted) return;
        setPreview({ key, value });
        setChoice(value.slots.find((slot) => !slot.unavailable)?.start ?? '');
      })
      .catch((e: Error) => {
        if (!request.signal.aborted) setError(e.message);
      });
    return () => request.abort();
  }, [day, funding, instrument.id, key, pending]);

  return (
    <section className="panel">
      <div className="row spread booking-heading">
        <h2>Reserve instrument time</h2>
        <a className="small" href="#use-requirements">
          Check permission and training
        </a>
      </div>
      <p className="booking-facts">
        <CalendarClock size={17} aria-hidden="true" />
        <span>
          {instrument.blockHours}-hour {instrument.blockHours === 1 ? 'session' : 'sessions'} ·{' '}
          {money(instrument.hourlyRate)} per hour ·{' '}
          {timeZone === 'America/New_York' ? 'New York time' : timeZone.replaceAll('_', ' ')}
        </span>
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!slot || !selectedGrant || pending) return;
          void run(async () => {
            const input = {
              instrumentId: instrument.id,
              grantId: funding,
              start: slot.start,
              hours: instrument.blockHours,
            };
            const booking = await api<Booking>(
              '/api/bookings',
              input,
              'POST',
              undefined,
              requestId(input),
            );
            return `Reservation confirmed. ${money(booking.amount)} charged to ${selectedGrant.code}.`;
          });
        }}
      >
        <div className="booking-controls">
          <div className="field">
            <label htmlFor="booking-day">Booking date</label>
            <input
              id="booking-day"
              type="date"
              value={day}
              min={instrument.today}
              max={instrument.lastDay}
              onChange={(event) => setDay(event.target.value)}
              required
            />
          </div>
          <GrantSelect
            id="booking-fund"
            grants={grants}
            funding={funding}
            change={setGrantId}
            timeZone={timeZone}
          />
        </div>
        <fieldset className="booking-slots">
          <legend>Time blocks</legend>
          {!day && <p>Choose a date to see time blocks.</p>}
          {error && (
            <p className="state err" role="alert">
              {error}{' '}
              <button type="button" className="linklike" onClick={() => setRevision((n) => n + 1)}>
                Retry
              </button>
            </p>
          )}
          {!error && !result && day && <p role="status">Checking availability…</p>}
          {!!result && !result.slots.length && <p>No blocks available on this date.</p>}
          <div className="slots">
            {result?.slots.map((slot) => (
              <label
                className={`slot${choice === slot.start ? ' on' : ''}${slot.unavailable ? ' unavailable' : ''}`}
                key={slot.start}
              >
                <input
                  type="radio"
                  name="block"
                  disabled={!!slot.unavailable}
                  checked={choice === slot.start}
                  onChange={() => setChoice(slot.start)}
                />
                <b>{formatRange(slot, timeZone)}</b>
                <span>{slot.unavailable || 'Bookable'}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {result?.slots
          .filter((item) => item.waitlistId)
          .map((item) => (
            <div key={item.start} className="row spread">
              <span>
                {formatRange(item, timeZone)} · {item.waiting ? 'On waitlist' : 'Reserved'}
              </span>
              <button
                type="button"
                className="btn ghost small"
                disabled={pending || (!item.waiting && !funding)}
                onClick={() =>
                  void run(async () => {
                    const action = item.waiting ? 'leave' : 'join';
                    await api('/api/bookings/' + item.waitlistId + '/waitlist', {
                      action,
                      grantId: funding,
                      amount: slotPrice,
                    });
                    setRevision((value) => value + 1);
                    return item.waiting
                      ? 'Left the waitlist.'
                      : 'Joined. Your grant will be charged only if you get the slot.';
                  })
                }
              >
                {item.waiting ? 'Leave waitlist' : 'Join and auto-book for ' + money(slotPrice)}
              </button>
            </div>
          ))}
        {result?.slots.some((item) => item.waitlistId) && (
          <p className="booking-hint">
            If someone cancels, the first eligible person in line gets the block and their selected
            grant is charged automatically.
          </p>
        )}
        {!slot && result && day && (
          <p className="booking-hint" role="status">
            {bookingHint(result, selectedGrant)}
          </p>
        )}
        <div className="booking-total">
          <div>
            <span>{slot ? 'Total charged when you confirm' : 'Price per time block'}</span>
            <strong>{money(slotPrice)}</strong>
            {slot && selectedGrant && (
              <small>
                {selectedGrant.code} · {money(selectedGrant.balance - slotPrice)} left after booking
              </small>
            )}
          </div>
          <button className="btn" disabled={pending || !slot || !funding}>
            Confirm &amp; reserve block
          </button>
        </div>
        {instrument.assistedRate > 0 && (
          <p className="muted small">
            For a staff-assisted session, contact {instrument.custodian}.
          </p>
        )}
      </form>
    </section>
  );
}

function bookingHint(result: Availability, grant: Grant | undefined) {
  const reasons = new Set(result.slots.map((slot) => slot.unavailable));
  if (reasons.has('Access required')) return 'Request facility permission before booking.';
  if (reasons.has('Certification required'))
    return 'Choose a time covered by your training certification, or request training.';
  const firstExpired = result.slots.find((item) => item.unavailable === 'Grant expired');
  if (firstExpired && grant)
    return fundingIssue(grant, result.amount, Date.parse(firstExpired.start));
  if (reasons.has('Insufficient funds'))
    return 'Choose a grant with at least ' + money(result.amount) + ' left.';
  if (reasons.has('Choose a grant')) return 'Choose a grant that can cover this booking.';
  return 'No time blocks fit this date. Try another booking date.';
}

function GrantSelect({
  id,
  grants,
  funding,
  change,
  timeZone,
}: {
  id: string;
  grants: Grant[];
  funding: string;
  change: (id: string) => void;
  timeZone: string;
}) {
  const selected = grants.find((grant) => grant.id === funding);
  return (
    <div className="field">
      <label htmlFor={id}>Pay from research grant</label>
      <SelectField
        id={id}
        descriptionId={id + '-help'}
        value={funding}
        onChange={change}
        required
        disabled={!grants.length}
        placeholder={grants.length ? 'Choose a grant' : 'No grants assigned here'}
        options={grantOptions(grants, timeZone)}
      />
      <small id={id + '-help'} className="muted">
        {selected
          ? Date.parse(selected.expires) < Date.now()
            ? 'Expired ' +
              formatDeadline(selected.expires, timeZone) +
              '. ' +
              money(selected.balance) +
              ' remains on record and cannot fund a new charge.'
            : money(selected.balance) +
              ' left · Expires ' +
              formatDeadline(selected.expires, timeZone)
          : grants.length
            ? 'A grant is the research budget that pays for this request.'
            : 'Contact the facility to assign a research grant.'}
      </small>
    </div>
  );
}

function SampleForm({
  instrument,
  grants,
  pending,
  access,
  run,
}: {
  instrument: InstrumentRecord;
  grants: Grant[];
  pending: boolean;
  access: boolean;
  run: Run;
}) {
  const requestId = useRequestId();
  const [grantId, setGrantId] = useState('');
  const [count, setCount] = useState('1');
  const selected =
    grants.find((grant) => grant.id === grantId) ??
    grants.find((grant) => grant.balance > 0 && Date.parse(grant.expires) >= Date.now());
  const funding = selected?.id ?? '';
  const validCount = Number.isInteger(Number(count)) && Number(count) >= 1 && Number(count) <= 96;
  const price = instrument.sampleRate + instrument.consumableRate;
  const total = validCount ? Number(count) * price : 0;
  const issue = !access
    ? 'Request facility permission before submitting samples.'
    : instrument.status === 'maintenance'
      ? 'Sample submissions are paused while this instrument is under maintenance.'
      : validCount
        ? fundingIssue(selected, total)
        : 'Enter a sample count from 1 to 96.';
  return (
    <section className="panel">
      <h2>Submit samples</h2>
      <a className="small" href="#use-requirements">
        Check who can submit samples
      </a>
      <p className="muted">{money(price)} per sample including consumables.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (issue || pending) return;
          const form = event.currentTarget;
          const fields = Object.fromEntries(new FormData(form));
          const input = {
            ...fields,
            instrumentId: instrument.id,
            grantId: funding,
            count: Number(count),
          };
          void run(async () => {
            const saved = await api<Sample>(
              '/api/samples',
              input,
              'POST',
              undefined,
              requestId(input),
            );
            requestId(input, true);
            form.reset();
            setCount('1');
            return `Submitted. Queue position #${saved.position}. ${money(saved.amount)} charged.`;
          });
        }}
      >
        <GrantSelect
          id="sample-fund"
          grants={grants}
          funding={funding}
          change={setGrantId}
          timeZone={instrument.facility?.timeZone ?? 'UTC'}
        />
        <div className="field">
          <label htmlFor="sample-count">Samples</label>
          <input
            id="sample-count"
            type="number"
            value={count}
            min={1}
            max={96}
            step={1}
            required
            onChange={(event) => setCount(event.target.value)}
          />
        </div>
        {(
          [
            ['name', 'Sample name'],
            ['matrix', 'Matrix'],
            ['preparation', 'Sample preparation'],
            ['measurement', 'Requested measurement'],
          ] as const
        ).map(([name, label]) => (
          <div className="field" key={name}>
            <label htmlFor={`sample-${name}`}>{label}</label>
            <input id={`sample-${name}`} name={name} required maxLength={1000} />
          </div>
        ))}
        {issue && <p className="booking-hint">{issue}</p>}
        <div className="booking-total">
          <div>
            <span>Total charged on submission</span>
            <strong>{validCount ? money(total) : '—'}</strong>
          </div>
          <button className="btn" disabled={pending || !!issue}>
            Submit to queue
          </button>
        </div>
      </form>
    </section>
  );
}
