import { Link, useSearchParams } from 'react-router-dom';
import { formatDeadline } from '../lib/funding';
import { chargeStage, postingName } from '../lib/format';
import { useEffect, useState } from 'react';
import { useRegistry, api } from '../lib/registry';
import { money, when } from './Directory';
import './finance.css';

type Accounting = { grantId: string; opening: number; debits: number; credits: number };

export default function Grants() {
  const [params] = useSearchParams();
  const activity = params.get('activity');
  const { data, refresh } = useRegistry();
  const [accounting, setAccounting] = useState<Accounting[]>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState('');
  const userId = data?.user.id;
  const grants = data?.grants;
  useEffect(() => {
    if (activity && data && window.location.hash === '#transaction-history') {
      document.getElementById('transaction-history')?.focus();
    }
  }, [activity, data]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setAccounting(undefined);
    setError('');
    api<Accounting[]>('/api/grants/accounting', undefined, 'GET')
      .then((rows) => { if (active) setAccounting(rows); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [userId, grants]);

  if (!data) return <main className="app-shell"><p role="status">Loading grant ledger…</p></main>;

  const post = async (noticeId: string) => {
    setReading(noticeId);
    setError('');
    try {
      await api(`/api/notices/${noticeId}/read`, {});
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading('');
    }
  };

  const grantCodes = new Map(data.grants.map((grant) => [grant.id, grant.code]));
  const charges = data.charges.filter((charge) => !activity || charge.activityId === activity || charge.reference === activity).sort((a, b) => b.created.localeCompare(a.created));

  return (
    <main className="app-shell finance-workspace">
      <div className="page-header">
        <div>
          <h1>Grants and ledger</h1>
          <p>Grants are research budgets. The ledger records charges and money returned to each budget.</p>
        </div>
      </div>
      {error && <div className="state err" role="alert">{error}</div>}

      <div className="finance-layout">
        <section className="panel" aria-labelledby="funding-heading">
          <h2 id="funding-heading">Research budgets</h2>
          {grants?.length && !accounting && !error ? <p role="status">Loading balance details…</p> : null}
          {!data.grants.length && <p className="muted">No grants assigned to this account.</p>}
          {data.grants.map((grant) => {
            const summary = accounting?.find((row) => row.grantId === grant.id);
            const expired = Date.parse(grant.expires) < Date.now();
            const difference = summary ? Math.round((summary.opening - summary.debits + summary.credits - grant.balance) * 100) : 0;
            return (
              <div key={grant.id} className="finance-rejected">
                <div className="row spread">
                  <strong className="mono">{grant.code}</strong>
                  <span className={`pill ${expired ? 'err' : 'ok'}`}>{expired ? 'Expired' : 'Active'}</span>
                </div>
                <p>{grant.name}</p>
                <p className="small muted">{expired ? 'Expired' : 'Expires'} {formatDeadline(grant.expires)}</p>
                {summary && (
                  <dl className="grant-breakdown">
                    <dt>Balance when tracking began</dt><dd>{money(summary.opening)}</dd>
                    <dt>Charges to this grant</dt><dd>{money(summary.debits)}</dd>
                    <dt>Money returned to this grant</dt><dd>{money(summary.credits)}</dd>
                  </dl>
                )}
                <dl className="grant-breakdown grant-breakdown-total">
                  <dt>{expired ? 'Balance on record' : 'Current balance'}</dt><dd>{money(grant.balance)}</dd>
                </dl>
                {expired && <p className="small muted">This balance cannot fund a new booking or sample request.</p>}
                {difference !== 0 && <p className="state warn">The displayed balance differs from recorded postings.</p>}
              </div>
            );
          })}
        </section>

        <section className="panel" aria-labelledby="notices-heading">
          <h2 id="notices-heading">Notices</h2>
          {!data.notices.length && <p className="muted">No notices.</p>}
          {data.notices.map((notice) => (
            <div className="finance-rejected" key={notice.id}>
              <div className="row spread"><strong>{notice.title}</strong><small className="muted">{when(notice.created)}</small></div>
              <p>{notice.message}</p>
              {!notice.read && <button className="btn ghost small" type="button" disabled={!!reading}
                onClick={() => void post(notice.id)}>Mark read</button>}
            </div>
          ))}
        </section>
      </div>

      <section className="panel finance-history" id="transaction-history" tabIndex={-1} aria-labelledby="grant-history">
        <div className="row spread"><h2 id="grant-history">Transaction history</h2>
          {activity && <Link to="/grants#transaction-history">Show all transactions</Link>}
        </div>
        {activity && <p className="small muted finance-ref">Showing charges and refunds for <span className="mono">{activity}</span>.</p>}
        {charges.length ? (
          <div className="table-wrap" tabIndex={0} aria-label="Grant transactions">
            <table className="data">
              <thead><tr><th scope="col">Created</th><th scope="col">Transaction</th><th scope="col">Grant</th>
                <th scope="col">Balance change</th><th scope="col">Review status</th></tr></thead>
              <tbody>
                {charges.map((charge) => (
                  <tr key={charge.id}>
                    <td>{when(charge.created)}</td>
                    <td><strong>{postingName(charge)}</strong><div>{charge.description}</div><div className="small muted finance-ref">{charge.reference}</div></td>
                    <td>{grantCodes.get(charge.grantId) ?? 'Restricted'}</td>
                    <td className="amount">{charge.balanceChange === undefined ? '—' : (charge.balanceChange > 0 ? '+' : '') + money(charge.balanceChange)}</td>
                    <td>{chargeStage(charge)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">{activity ? 'No recorded transactions match this reference.' : 'No transactions yet.'}</p>}
      </section>
    </main>
  );
}
