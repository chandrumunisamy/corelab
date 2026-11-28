import { chargeStage, postingName } from '../lib/format';
import { SelectField } from '../components/SelectField';
import { useCallback, useEffect, useState } from 'react';
import { useRegistry, api } from '../lib/registry';
import { money, when, userName } from './Directory';
import './finance.css';

type BatchItem = {
  charge_id: string;
  grant_code: string;
  reference: string;
  amount_cents: number;
  decision: 'accepted' | 'rejected' | null;
  reason: string;
};

type Batch = { id: string; created: string; facilityId: string; items: BatchItem[] };
type FinanceState = { facilities: { id: string; eligibleCount: number }[]; batches: Batch[]; cancelled: string[] };

function download(path: string) {
  const link = document.createElement('a');
  link.href = path;
  link.click();
}

export default function Finance() {
  const { data, refresh } = useRegistry();
  const [finance, setFinance] = useState<FinanceState>();
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [batchId, setBatchId] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [receipt, setReceipt] = useState<File>();
  const [grantSelection, setGrantSelection] = useState<Record<string, string>>({});
  const isFinance = data?.user.role === 'finance';

  const refreshFinance = useCallback(async () => {
    setFinance(await api<FinanceState>('/api/finance/batches', undefined, 'GET'));
  }, []);

  useEffect(() => {
    setFinance(undefined);
    setBatchId('');
    setFacilityId('');
    setReceipt(undefined);
    if (isFinance) refreshFinance().catch((e: Error) => setError(e.message));
  }, [data?.user.id, isFinance, refreshFinance]);

  if (!data) return <main className="app-shell"><p role="status">Loading finance ledger…</p></main>;
  if (!isFinance) return <main className="app-shell"><h1>Finance review</h1><p>Finance staff only.</p></main>;

  const cancelled = new Set(finance?.cancelled ?? []);
  const facility = finance?.facilities.find((option) => option.id === facilityId) ?? finance?.facilities[0];
  const batches = finance?.batches.filter((entry) => entry.facilityId === facility?.id) ?? [];
  const open = batches.find((batch) => batch.items.some((item) => item.decision === null));
  const batch = batches.find((entry) => entry.id === batchId) ?? open ?? batches[0];
  const facilityNames = new Map(data.instruments.filter((instrument) => instrument.facility)
    .map((instrument) => [instrument.facility!.id, instrument.facility!.name]));
  const outstanding = batch?.items.filter((item) => item.decision === null).length ?? 0;
  const instruments = new Map(data.instruments.map((instrument) => [instrument.id, instrument]));
  const chargeFacility = (id: string | null) => id ? instruments.get(id)?.facility?.id : undefined;
  const charges = data.charges.filter((charge) => !facility || chargeFacility(charge.instrumentId) === facility.id).sort((a, b) => b.created.localeCompare(a.created));
  const rejected = charges.filter((c) => c.status === 'rejected' && !cancelled.has(c.id));

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setOk('');
    try {
      await fn();
      await Promise.all([refresh(), refreshFinance()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startBatch = () => act(async () => {
    const created = await api<{ id: string }>('/api/finance/batches', { facilityId: facility?.id });
    setBatchId(created.id);
    setReceipt(undefined);
    download(`/api/finance/batches/${created.id}/export`);
  });

  return (
    <main className="app-shell finance-workspace" aria-busy={busy}>
      <div className="page-header">
        <div>
          <h1>Finance review</h1>
          <p>Download charges for review and upload the results.</p>
        </div>
        <button className="btn" type="button" onClick={startBatch} disabled={busy || (!open && !facility?.eligibleCount)}>
          {open ? 'Download batch awaiting review' : 'Create and download batch (CSV)'}
        </button>
      </div>

      {error && <div className="state err" role="alert">{error}</div>}
      {ok && <div className="state ok" role="status">{ok}</div>}

      <div className="finance-layout">
        <section className="panel" aria-labelledby="batch-heading">
          <div className="row spread">
            <h2 id="batch-heading">Charge batches</h2>
            {facility && <span className="pill info">{facility.eligibleCount} ready for review</span>}
          </div>
          {!finance && !error && <p role="status">Loading batches…</p>}
          {facility && finance && finance.facilities.length > 1 && (
            <div className="field">
              <label htmlFor="finance-facility">Facility</label>
              <SelectField id="finance-facility" value={facility.id} disabled={busy}
              onChange={(value) => { setFacilityId(value); setBatchId(''); setReceipt(undefined); }}
              options={finance.facilities.map((option) => ({ value: option.id, label: facilityNames.get(option.id) ?? option.id }))} />
            </div>
          )}
          {finance && !batch && <p className="muted">{facility?.eligibleCount ? 'Create a batch to group charges into one CSV.' : 'No charges are ready for review at this facility.'}</p>}
          {batch && (
            <>
              <div className="field">
                <label htmlFor="finance-batch">Batch</label>
                <SelectField id="finance-batch" value={batch.id} disabled={busy}
                  onChange={(value) => { setBatchId(value); setReceipt(undefined); }}
                  options={batches.map((entry) => ({ value: entry.id, label: when(entry.created) + ' · ' + entry.id.slice(0, 8) }))} />
              </div>
              <p className="small muted">{outstanding} of {batch.items.length} charges awaiting a decision</p>
              <details className="batch-details small"><summary>CSV and batch details</summary>
                <p className="finance-ref">Batch ID <span className="mono">{batch.id}</span></p>
                <p>The export lists charge IDs and amounts in cents. A review results file uses those IDs to match each decision to a charge.</p>
              </details>
              <div className="row finance-downloads">
                <a className="btn ghost small" href={`/api/finance/batches/${batch.id}/export`}>Download charges CSV</a>
                {outstanding > 0 && (
                  <a className="btn ghost small" href={`/api/finance/batches/${batch.id}/receipt-template`}>Download results template</a>
                )}
              </div>
              <div className="table-wrap" tabIndex={0} aria-label="Charges in this batch">
                <table className="data">
                  <thead><tr><th scope="col">Reference</th><th scope="col">Amount</th><th scope="col">Review result</th></tr></thead>
                  <tbody>
                    {batch.items.map((item) => (
                      <tr key={item.charge_id}>
                        <td className="finance-ref">{item.reference}<div className="small muted">{item.grant_code}</div></td>
                        <td className="amount">{money(item.amount_cents / 100)}</td>
                        <td>
                          <span className={`pill ${item.decision === 'accepted' ? 'ok' : item.decision === 'rejected' ? 'err' : 'warn'}`}>
                            {item.decision === 'accepted' ? 'Accepted' : item.decision === 'rejected' ? 'Rejected' : 'Awaiting decision'}
                          </span>
                          {item.reason && <div className="small muted">{item.reason}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <form className="finance-receipt" onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                if (!receipt) return;
                void act(async () => {
                  if (receipt.size > 80_000) throw new Error('Choose a review results CSV under 80 KB.');
                  const result = await api<{ imported: number; unchanged: number }>(
                    `/api/finance/batches/${batch.id}/receipt`, { csv: await receipt.text() },
                  );
                  setOk(`${result.imported} new decisions recorded · ${result.unchanged} already recorded.`);
                  setReceipt(undefined);
                  form.reset();
                });
              }}>
                {data.demo && <p className="small muted">To simulate a finance decision, open the results template, enter <code>accepted</code> or <code>rejected</code> in <code>result</code>, then upload it here. Include a reason for a rejection.</p>}
                <div className="field">
                  <label htmlFor="receipt-csv">Review results CSV</label>
                  <input key={batch.id} id="receipt-csv" type="file" accept=".csv,text/csv" disabled={busy}
                    onChange={(e) => setReceipt(e.target.files?.[0])} />
                </div>
                <button className="btn small" type="submit" disabled={!receipt || busy}>Upload review results</button>
              </form>
            </>
          )}
        </section>

        <section className="panel" aria-labelledby="rejected-heading">
          <div className="row spread">
            <h2 id="rejected-heading">Rejected charges</h2>
            <span className="pill warn">{rejected.length} to review</span>
          </div>
          {!rejected.length && <p className="muted">No charges need a replacement grant.</p>}
          {rejected.map((c) => {
            const eligible = data.grants.filter((g) => g.id !== c.grantId && g.userId === c.userId
              && g.balance >= c.amount && Date.parse(g.expires) >= Date.now()
              && (g.facilityIds?.includes(chargeFacility(c.instrumentId) ?? '') ?? false));
            const selected = grantSelection[c.id] ?? '';
            return (
              <div className="finance-rejected" key={c.id}>
                <div className="row spread"><strong>{c.description}</strong><span className="amount">{money(c.amount)}</span></div>
                <p className="small muted">{userName(data, c.userId)} · {c.reference}</p>
                {eligible.length > 0 ? (
                  <>
                    <div className="field">
                      <label htmlFor={`grant-${c.id}`}>Replacement grant</label>
                      <SelectField id={`grant-${c.id}`} value={selected} disabled={busy} placeholder="Choose a grant"
                        onChange={(value) => setGrantSelection((grants) => ({ ...grants, [c.id]: value }))}
                        options={eligible.map((grant) => ({ value: grant.id, label: grant.code, description: money(grant.balance) + ' left' }))} />
                    </div>
                    <button className="btn small" type="button" disabled={busy || !selected} onClick={() => act(async () => {
                      await api(`/api/charges/${c.id}/recharge`, { grantId: selected });
                      setOk(`${c.reference} moved to ${data.grants.find((g) => g.id === selected)?.code ?? 'the replacement grant'}.`);
                    })}>Move charge</button>
                  </>
                ) : (
                  <p className="small muted">No other grant for this researcher is active, assigned here, and able to cover this charge.</p>
                )}
              </div>
            );
          })}
        </section>
      </div>

      <section className="panel finance-history" aria-labelledby="ledger-heading">
        <h2 id="ledger-heading">Charge and credit history</h2>
        {charges.length ? (
          <div className="table-wrap" tabIndex={0} aria-label="Charge and credit history">
            <table className="data">
              <thead><tr><th scope="col">Created</th><th scope="col">Researcher</th><th scope="col">Transaction</th>
                <th scope="col">Grant</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {charges.map((c) => (
                  <tr key={c.id}>
                    <td>{when(c.created)}</td>
                    <td>{userName(data, c.userId)}</td>
                    <td><strong>{postingName(c)}</strong><div>{c.description}</div><div className="small muted finance-ref">{c.reference}</div></td>
                    <td>{data.grants.find((g) => g.id === c.grantId)?.code ?? 'Restricted'}</td>
                    <td className="amount">{money(Math.abs(c.amount))}</td>
                    <td>{cancelled.has(c.id) ? 'Refund issued' : chargeStage(c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No recharge postings yet.</p>}
      </section>
    </main>
  );
}
