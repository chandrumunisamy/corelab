import { SelectField } from '../components/SelectField';
import { useEffect, useState } from 'react';
import { api, useRegistry } from '../lib/registry';
import type { Instrument, Sample } from '../../shared/types';

interface Downtime { id: string; start: string; end: string; reason: string }
const local = (value: string, zone = 'UTC') => new Date(value).toLocaleString('en', {
  timeZone: zone, dateStyle: 'medium', timeStyle: 'short',
});

export default function Custodian() {
  const { data, refresh } = useRegistry();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [selection, setSelection] = useState('');
  const [operatorId, setOperatorId] = useState('');
  if (!data) return null;

  const managed = data.instruments.filter((instrument) => instrument.canManage);
  if (!managed.length) return <main className="app-shell"><h1>Facility console</h1><p>No assigned instruments.</p></main>;

  const run = async (action: () => Promise<string>) => {
    setPending(true);
    setMessage('');
    setError('');
    try { setMessage(await action()); await refresh(); }
    catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  };
  const choose = managed.find((instrument) => instrument.id === selection) ?? managed[0];
  const name = (id: string) => data.users.find((user) => user.id === id)?.name ?? id;
  const samples = data.samples.filter((sample) => sample.instrumentId === choose.id);
  const running = samples.some((sample) => sample.status === 'running');
  const waiting = samples.filter((sample) => sample.status === 'waiting').sort((a, b) => a.position - b.position);
  const access = data.accessRequests.filter((request) => request.instrumentId === choose.id && request.status === 'pending');
  const training = data.trainingRequests.filter((request) => request.instrumentId === choose.id);
  const certifications = data.certifications.filter((item) => item.instrumentId === choose.id && Date.parse(item.expires) > Date.now());

  return <main className="app-shell">
    <header className="page-header">
      <div><h1>Facility console</h1><p>{choose.facility?.name}</p></div>
      <div className="field"><label htmlFor="managed-instrument">Managed instrument</label>
        <SelectField id="managed-instrument" value={choose.id} onChange={(value) => { setSelection(value); setOperatorId(''); }}
          options={managed.map((instrument) => ({ value: instrument.id, label: instrument.name }))} /></div>
    </header>
    {error && <p className="state err" role="alert">{error}</p>}
    {message && <p className="state ok" role="status">{message}</p>}
    <div className="detail-grid">
      <div>
        {choose.mode === 'queue' && <section className="panel">
          <h2>Sample queue</h2>
          <p className="muted small">Finish the current run before starting the next sample group.</p>
          {!samples.length && <p className="muted">No submissions.</p>}
          {[...samples].sort((a, b) => a.position - b.position).map((sample) => <article className="activity-row queue-card" key={sample.id}>
            <div>
              <div className="row spread"><strong>{sample.name}</strong><span className="pill">{sample.status === 'running' ? 'In progress' : sample.status[0].toUpperCase() + sample.status.slice(1)}</span></div>
              <p>{sample.count} samples · {name(sample.userId)} · {sample.measurement}</p>
              <p className="muted">{sample.matrix} · {sample.preparation}</p>
              {sample.reason && <p>{sample.reason}</p>}
              <SampleActions sample={sample} pending={pending}
                canStart={choose.status !== 'maintenance' && !running && waiting[0]?.id === sample.id}
                run={run} />
            </div>
          </article>)}
        </section>}
        {choose.mode === 'scheduled' && <section className="panel" key={choose.id + '-training'}>
          <h2>Operator training</h2>
          <h3>Training requested</h3>
          {!training.length && <p className="muted">No upcoming requests.</p>}
          {training.map((request) => <p key={request.userId + request.starts}>{name(request.userId)} · {local(request.starts, choose.facility?.timeZone)}</p>)}
          <h3>Trained operators</h3>
          {!certifications.length && <p className="muted">No operators currently certified.</p>}
          {certifications.map((item) => <p key={item.id}>{name(item.userId)} · expires {local(item.expires, choose.facility?.timeZone)}</p>)}
          <form onSubmit={(event) => {
            event.preventDefault();
            const userId = new FormData(event.currentTarget).get('userId');
            void run(async () => { await api('/api/certifications', { userId, instrumentId: choose.id }); return 'Operator certification recorded.'; });
          }}>
            <div className="field"><label htmlFor="cert-user">Researcher who completed training</label><SelectField id="cert-user" name="userId" value={operatorId} onChange={setOperatorId}
              required placeholder="Choose researcher"
              options={data.users.filter((user) => user.role === 'researcher').map((user) => ({ value: user.id, label: user.name }))} /></div>
            <button className="btn" disabled={pending || !operatorId}>Confirm training completed</button>
          </form>
        </section>}
        <section className="panel">
          <h2>Access requests</h2>
          {!access.length && <p className="muted">No pending requests.</p>}
          {access.map((request) => <div className="activity-row" key={request.id}>
            <strong>{name(request.userId)}</strong><p>{request.reason}</p>
            <div className="row">{(['approved', 'rejected'] as const).map((status) =>
              <button className={`btn small ${status === 'rejected' ? 'danger' : ''}`} key={status} disabled={pending} onClick={() => void run(async () => {
                await api(`/api/access-requests/${request.id}/decision`, { status }); return `Access request ${status}.`;
              })}>{status === 'approved' ? 'Approve' : 'Reject'}</button>)}</div>
          </div>)}
        </section>
      </div>
      <DowntimeForm key={choose.id} instrument={choose} revision={data} pending={pending} run={run} />
    </div>
  </main>;
}

type Run = (action: () => Promise<string>) => Promise<void>;

function SampleActions({ sample, pending, canStart, run }: { sample: Sample; pending: boolean; canStart: boolean; run: Run }) {
  const [action, setAction] = useState<'completed' | 'returned'>();
  const change = async (status: string, value?: FormDataEntryValue | null) => {
    await api(`/api/samples/${sample.id}/status`, {
      status, ...(status === 'returned' ? { reason: value } : status === 'completed' ? { resultUrl: value } : {}),
    });
    setAction(undefined);
    return `${sample.name} · ${status}`;
  };

  if (!['waiting', 'running'].includes(sample.status)) return null;
  return <>
    <div className="row">
      {sample.status === 'waiting' && <button className="btn small" disabled={pending || !canStart} onClick={() => void run(() => change('running'))}>Start run</button>}
      {sample.status === 'running' && <button className="btn small" disabled={pending} onClick={() => setAction('completed')}>Complete run</button>}
      <button className="btn danger small" disabled={pending} onClick={() => setAction('returned')}>Return samples</button>
    </div>
    {action && <form onSubmit={(event) => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('value');
      void run(() => change(action, value));
    }}>
      <div className="field">
        <label htmlFor={sample.id + '-result'}>{action === 'completed' ? 'Result link (optional, HTTPS)' : 'Why are you returning these samples?'}</label>
        <input id={sample.id + '-result'} name="value" type={action === 'completed' ? 'url' : 'text'} required={action === 'returned'} maxLength={1000} />
      </div>
      <div className="row"><button className="btn small" disabled={pending}>Save result</button>
        <button type="button" className="btn ghost small" onClick={() => setAction(undefined)}>Close</button></div>
    </form>}
  </>;
}

function DowntimeForm({ instrument, revision, pending, run }: { instrument: Instrument; revision: object; pending: boolean; run: Run }) {
  const [windows, setWindows] = useState<Downtime[]>();
  const [error, setError] = useState('');
  const endpoint = `/api/instruments/${instrument.id}`;
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void api<Downtime[]>(endpoint + '/downtime', undefined, 'GET', controller.signal)
      .then((value) => { if (!controller.signal.aborted) setWindows(value); })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [endpoint, revision]);

  return <section className="panel">
    <h2>Take this instrument out of service</h2>
    <p className="muted">Times are in {instrument.facility?.timeZone.replaceAll('_', ' ')}. Scheduling downtime immediately cancels and refunds overlapping reservations. Closing downtime does not reinstate those bookings.</p>
    {error && <p role="alert">{error}</p>}
    {!error && windows?.length === 0 && <p>No upcoming downtime.</p>}
    {windows?.map((window) => <div className="activity-row" key={window.id}>
      <b>{window.reason}</b>
      <p>{local(window.start, instrument.facility?.timeZone)} to {local(window.end, instrument.facility?.timeZone)}</p>
      <button className="btn ghost small" disabled={pending} onClick={() => void run(async () => {
        await api(endpoint + '/restore', { windowId: window.id }); return 'Downtime closed.';
      })}>End downtime</button>
    </div>)}
    {instrument.status === 'maintenance' && !windows?.length && <button className="btn ghost small" disabled={pending} onClick={() => void run(async () => {
      await api(endpoint + '/restore', {}); return 'Instrument restored.';
    })}>Restore service</button>}
    <form className="activity-row" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const input = Object.fromEntries(new FormData(form));
      void run(async () => {
        const result = await api<{ cancelled: number }>(endpoint + '/maintenance', input);
        form.reset();
        return `Downtime scheduled. Reservations cancelled and refunded: ${result.cancelled}.`;
      });
    }}>
      <div className="field"><label htmlFor="down-start">Starts</label><input id="down-start" name="localStart" type="datetime-local" required /></div>
      <div className="field"><label htmlFor="down-end">Ends</label><input id="down-end" name="localEnd" type="datetime-local" required /></div>
      <div className="field"><label htmlFor="down-reason">Service note</label><textarea id="down-reason" name="reason" required maxLength={500} /></div>
      <button className="btn" disabled={pending}>Schedule downtime</button>
    </form>
  </section>;
}
