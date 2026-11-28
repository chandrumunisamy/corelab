import { useState } from 'react';
import { ArrowRight, Download, Play } from 'lucide-react';
import type { SandboxCheck, SandboxReport, SandboxRequest, SandboxVariant } from '../../shared/sandbox';
import { api } from '../lib/registry';
import { money } from '../lib/format';
import './sandbox.css';

const variants = {
  legacy: { label: 'Original behavior', detail: 'Refund the grant selected when the booking was made.' },
  'balance-only': { label: 'Balance-only patch', detail: 'Put the money back on the paying grant without recording a refund in the ledger.' },
  'linked-ledger': { label: 'Linked refund', detail: 'Find the charge that still funds the booking and reverse that exact ledger entry.' },
};

function download(report: SandboxReport) {
  const file = new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'corelab-refund-' + report.runId + '.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface SandboxProps {
  endpoint?: string | null;
  recording?: SandboxReport;
}

export default function Sandbox({ endpoint = '/api/sandbox/refund', recording }: SandboxProps) {
  const [report, setReport] = useState<SandboxReport>();
  const [recorded, setRecorded] = useState(false);
  const [selected, setSelected] = useState<SandboxVariant['id']>('linked-ledger');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const active = report?.variants.find((item) => item.id === selected);
  const verified = report?.variants.find((item) => item.id === 'linked-ledger')?.checks.every((check) => check.passed)
    && report.regressions.checks.every((check) => check.passed);

  function showRecording() {
    setRecorded(true);
    setReport(recording);
    setSelected('linked-ledger');
    setError('');
  }

  async function run() {
    if (!endpoint) { showRecording(); return; }
    setRunning(true);
    setRecorded(false);
    setError('');
    setReport(undefined);
    try {
      setReport(await api<SandboxReport>(endpoint, {}, 'POST', AbortSignal.timeout(75000)));
      setSelected('linked-ledger');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The sandbox could not finish.');
    } finally { setRunning(false); }
  }

  return <main className="app-shell sandbox">
    <header className="page-header">
      <div>
        <h1>Booking and refund sandbox</h1>
        <p>Book a microscope, move the charge to a second research grant, then cancel. See where the refund goes.</p>
      </div>
      <button className="btn" disabled={running} onClick={() => void run()}>
        <Play size={17} aria-hidden="true" />{running ? 'Running…' : endpoint ? (report && !recorded ? 'Run again' : 'Run sandbox') : 'Show recorded run'}
      </button>
    </header>

    {!endpoint && <p className="state sandbox-recording">Recorded demo. This page shows evidence from a completed local run. <a href="https://github.com/chandrumunisamy/corelab#booking-and-refund-sandbox">Run it live locally</a>.</p>}
    {!report && <section className="sandbox-intro" aria-labelledby="sandbox-workload">
      <h2 id="sandbox-workload">What runs</h2>
      <ol className="sandbox-steps">
        <li>Reserve four hours on the Helios microscope <ArrowRight size={15} aria-hidden="true" /></li>
        <li>Reject the first charge and choose a replacement grant <ArrowRight size={15} aria-hidden="true" /></li>
        <li>Cancel and check both grants and the refund record</li>
      </ol>
      <p className="muted">{endpoint
        ? 'Each run sends real requests to CoreLab with a fresh database for each version.'
        : 'The recording comes from real CoreLab requests with a fresh database for each version.'} All three refund versions use the same workload and a rule to choose the replacement grant.</p>
    </section>}
    {running && <p className="state" role="status">Running the three refund versions and checking the results…</p>}
    {error && <div className="state err" role="alert">{error} {recording &&
      <button className="linklike" onClick={showRecording}>Show recorded run</button>}</div>}

    {report && active && <>
      <section className="sandbox-result" aria-label="Run result">
        <div role="status">
          <strong>{recorded ? 'Recorded result · Linked refund verified' : verified ? 'Linked refund verified' : 'Verification failed'}</strong>
          <p>{verified ? 'Both grants were restored and one refund was recorded on the grant that paid.' : 'Open the checks below to see what failed.'}</p>
        </div>
        <div className="sandbox-meta">
          <span>Run ID <code data-testid="sandbox-run-id">{report.runId}</code></span>
          <span>Run time {report.elapsedMs.toLocaleString()} ms · {recorded ? 'recorded locally' : 'measured in the sandbox'}</span>
        </div>
        <button className="btn ghost" onClick={() => download(report)}>
          <Download size={17} aria-hidden="true" /> Download run evidence
        </button>
      </section>

      <div className="sandbox-variants" role="group" aria-label="Refund versions">
        {report.variants.map((variant) => <button key={variant.id} type="button" aria-pressed={variant.id === selected}
          onClick={() => setSelected(variant.id)}>
          <strong>{variants[variant.id].label}</strong>
          <span>{variant.checks.filter((check) => check.passed).length} of {variant.checks.length} checks passed</span>
        </button>)}
      </div>

      <section className="panel sandbox-balances">
        <div className="row spread">
          <div><h2>{variants[active.id].label}</h2><p>{variants[active.id].detail}</p></div>
          <div className="sandbox-amount"><strong>{money(active.amountCents / 100)}</strong><small>Booking charge</small></div>
        </div>
        <div className="table-wrap" tabIndex={0} aria-label="Grant balances during the run">
          <table className="data sandbox-table">
            <thead><tr><th scope="col">Stage</th><th scope="col">Original grant<small>{report.originalGrant}</small></th>
              <th scope="col">Replacement grant<small>{report.replacementGrant}</small></th></tr></thead>
            <tbody>{active.balances.map((balance, index) => {
              const opening = active.balances[0];
              const final = index === active.balances.length - 1;
              return <tr key={balance.stage} className={final ? 'sandbox-final-row' : undefined}>
                <th scope="row">{balance.stage}</th>
                <Balance amount={balance.originalCents} opening={opening.originalCents} final={final} />
                <Balance amount={balance.replacementCents} opening={opening.replacementCents} final={final} />
              </tr>;
            })}</tbody>
          </table>
        </div>
        <h3>Verification checks</h3>
        <Checks checks={active.checks} />
        <Requests title="See the HTTP requests for this version" requests={active.requests} />
      </section>

      <section className="panel sandbox-regressions">
        <h2>Regression checks</h2>
        <p>CoreLab repeats a cancellation and refuses an invalid grant switch in a separate fresh database.</p>
        <Checks checks={report.regressions.checks} />
        <Requests title="See the HTTP requests for these checks" requests={report.regressions.requests} />
      </section>
    </>}
  </main>;
}

function Balance({ amount, opening, final }: { amount: number; opening: number; final: boolean }) {
  const delta = amount - opening;
  return <td><strong>{money(amount / 100)}</strong>{final &&
    <small className={delta ? 'sandbox-fail' : 'sandbox-pass'}>
      {delta ? (delta > 0 ? '+' : '−') + money(Math.abs(delta / 100)) + ' vs. start' : 'Back to starting balance'}
    </small>}
  </td>;
}

function Checks({ checks }: { checks: SandboxCheck[] }) {
  return <ul className="sandbox-checks">{checks.map((check) => <li key={check.name}>
    <span className={check.passed ? 'sandbox-pass' : 'sandbox-fail'}>{check.passed ? 'Pass' : 'Fail'}</span>
    <div><strong>{check.name}</strong><small>{check.detail}</small></div>
  </li>)}</ul>;
}

function Requests({ title, requests }: { title: string; requests: SandboxRequest[] }) {
  return <details className="sandbox-trace">
    <summary>{title} ({requests.length})</summary>
    <p className="small muted">Times measure one local request through receipt of its response. A 422 on the same-grant request is expected.</p>
    <ol>{requests.map((request, i) => <li key={i}>
      <div><strong>{request.step}</strong><span>HTTP {request.status} · {request.elapsedMs} ms</span></div>
      <code>{request.method} {request.path}</code>
      {(request.requestBody || request.evidence) && <details><summary>Request and response details</summary>
        <pre>{JSON.stringify({ requestBody: request.requestBody, responseEvidence: request.evidence }, null, 2)}</pre>
      </details>}
    </li>)}</ol>
  </details>;
}
