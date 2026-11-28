import { useRegistry } from '../lib/registry';
import { when } from './Directory';

export default function Policy() {
  const { data } = useRegistry();
  if (!data) {
    return (
      <main className="app-shell policies-workspace">
        <p role="status">Loading operating policies…</p>
      </main>
    );
  }
  return (
    <main className="app-shell policies-workspace">
      <div className="page-header">
        <div>
          <h1>Facility policies</h1>
          <p style={{ maxWidth: 'none' }}>
            {data.demo ? 'Rules used by this demo workspace.' : 'Rules for bookings, sample requests, and grant charges.'}
          </p>
        </div>
      </div>

      {!data.policies.length && <p>No policies have been published for this workspace.</p>}
      {data.policies.map((p) => (
        <section className="panel" key={p.id} style={{ maxWidth: 960, marginBottom: 14 }}>
          <div className="row spread">
            <h2 style={{ margin: 0 }}>{p.title}</h2>
            <span className="pill info">v{p.version}</span>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Effective {when(p.effectiveDate)}
          </div>
          <p style={{ marginTop: 12, marginBottom: 0, whiteSpace: 'pre-wrap' }}>{p.body}</p>
        </section>
      ))}
    </main>
  );
}
