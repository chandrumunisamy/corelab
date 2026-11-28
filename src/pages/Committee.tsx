import { SelectField } from '../components/SelectField';
import { useState } from 'react';
import { useRegistry, api } from '../lib/registry';
import { when, userName } from './Directory';

export default function Committee() {
  const { data, refresh } = useRegistry();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ title: '', type: 'instrument', description: '', department: '', effectiveDate: '' });

  if (!data) {
    return (
      <main className="app-shell">
        <p role="status">Loading governance console…</p>
      </main>
    );
  }

  const act = async (fn: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const set =
    (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <main className="app-shell">
      <div className="page-header">
        <div>
          <h1>Committee proposals</h1>
          <p>
            Record decisions about equipment and policy. Approval here does not change a schedule, rate, or policy.
          </p>
        </div>
      </div>

      {error && (
        <div className="state err" role="alert" style={{ marginBottom: 14 }}>
          {error}
        </div>
      )}

      <div className="detail-grid">
        <section className="panel">
          <h2>Proposals</h2>
          {data.proposals.length === 0 && <p className="muted">No proposals filed.</p>}
          {data.proposals.map((p) => (
            <div key={p.id} className="activity-row">
              <div className="row spread">
                <b>{p.title}</b>
                <span className={`pill ${p.status === 'approved' ? 'ok' : p.status === 'rejected' ? 'err' : 'warn'}`}>
                  {p.status}
                </span>
              </div>
              <div className="small muted">
                {p.type} · {p.department} · raised {when(p.created)}
                {p.effectiveDate ? ` · proposed start ${p.effectiveDate.slice(0, 10)}` : ''}
              </div>
              <p className="small" style={{ marginBottom: 8 }}>
                {p.description}
              </p>
              {p.decision && <div className="state ok small">{p.decision}</div>}
              {data.user.role === 'committee' && p.status === 'pending' && (
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await api(`/api/proposals/${p.id}/decision`, {
                          status: 'approved',
                          decision: 'The committee approved this proposal.',
                        });
                      })
                    }
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn danger small"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await api(`/api/proposals/${p.id}/decision`, {
                          status: 'rejected',
                          decision: 'The committee declined this proposal.',
                        });
                      })
                    }
                  >
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))}

          {data.user.role === 'committee' && (
            <div className="activity-row">
              <h3>New proposal</h3>
              <div className="field">
                <label htmlFor="p-title">Title</label>
                <input id="p-title" value={form.title} onChange={set('title')} />
              </div>
              <div className="field">
                <label htmlFor="p-type">Category</label>
                <SelectField id="p-type" value={form.type}
                  onChange={(type) => setForm((previous) => ({ ...previous, type }))}
                  options={['instrument', 'rate', 'utilization', 'policy'].map((type) => ({ value: type, label: type[0].toUpperCase() + type.slice(1) }))} />
              </div>
              <div className="field">
                <label htmlFor="p-desc">What should change, and why?</label>
                <textarea
                  id="p-desc"
                  rows={3}
                  value={form.description}
                  onChange={set('description')}
                  placeholder="Explain who is affected and what would change."
                />
              </div>
              <div className="row">
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor="p-dept">Department</label>
                  <input id="p-dept" value={form.department} onChange={set('department')} placeholder="Proposing unit" />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor="p-date">Proposed start date</label>
                  <input id="p-date" type="date" value={form.effectiveDate} onChange={set('effectiveDate')} />
                </div>
              </div>
              <button
                type="button"
                className="btn"
                disabled={busy || !form.title.trim() || !form.description.trim()}
                onClick={() =>
                  act(async () => {
                    await api('/api/proposals', form);
                    setForm({ title: '', type: 'instrument', description: '', department: '', effectiveDate: '' });
                  })
                }
              >
                Submit proposal
              </button>
            </div>
          )}
        </section>

        <section>
          <div className="panel">
            <h2>Your activity</h2>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Event</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.audit]
                    .sort((a, b) => b.created.localeCompare(a.created))
                    .slice(0, 15)
                    .map((a) => (
                      <tr key={a.id}>
                        <td className="small muted">{when(a.created)}</td>
                        <td className="small">{userName(data, a.actor)}</td>
                        <td className="small">
                          <span className="pill">{a.action.replaceAll('_', ' ')}</span>{' '}
                          <span className="muted">{a.detail || a.entity}</span>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
