import React from 'react';
import ReactDOM from 'react-dom/client';
import { FlaskConical } from 'lucide-react';
import microscope from '../public/sem-chamber.jpg';
import WaitlistDemo from './WaitlistDemo';
import Sandbox from '../src/pages/Sandbox';
import type { SandboxReport } from '../shared/sandbox';
import sample from './recorded-run.json';
import trials from './booking-run.json';
import '@fontsource-variable/manrope/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import '../src/styles.css';
import './booking.css';

const api = import.meta.env.VITE_CORELAB_SANDBOX_API?.trim();

function BookingPreview() {
  const [trial, setTrial] = React.useState(0);
  const [revealed, setRevealed] = React.useState(false);
  const run = trials[trial];
  const passed = trials.filter(
    (t) =>
      t.statuses.includes(200) && t.statuses.includes(409) && t.charges === 1 && t.bookings === 1,
  ).length;
  return (
    <main className="booking-demo">
      <div className="booking-intro">
        <div>
          <p className="eyebrow">Lab equipment booking</p>
          <h1>Two researchers. One microscope.</h1>
          <p>
            Two people asked for the same four hours. Reveal the result, then try the waitlist and
            cancel the winning reservation.
          </p>
        </div>
        <figure>
          <img src={microscope} alt="Inside an electron microscope chamber" />
          <figcaption>
            <a href="https://commons.wikimedia.org/wiki/File:Scanning_electron_microscope_-_UFCH_JH_(2020)_04.jpg">
              T. Bednarz · CC BY-SA 4.0
            </a>
          </figcaption>
        </figure>
      </div>
      <section className="race-record" aria-label="Recorded booking requests">
        <div className="race-title">
          <strong>Helios 5 · 8 am – noon · Recorded test</strong>
          <label>
            Trial{' '}
            <select
              value={trial}
              onChange={(e) => {
                setTrial(Number(e.target.value));
                setRevealed(false);
              }}
            >
              {trials.map((_, i) => (
                <option value={i} key={i}>
                  {i + 1} of {trials.length}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div aria-live="polite">
          {run.statuses.map((status, i) => (
            <div className="race-row" key={i}>
              <strong>Researcher {i ? 'B' : 'A'}</strong>
              <span>
                {!revealed
                  ? 'Requested the slot'
                  : status === 200
                    ? 'Reserved · HTTP 200'
                    : 'Slot taken · HTTP 409'}
              </span>
              <b>{revealed ? (status === 200 ? 'One charge' : 'No charge') : '—'}</b>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setRevealed(!revealed)}>
          {revealed ? 'Hide result' : 'Show booking result'}
        </button>
      </section>
      <h2>
        {passed} of {trials.length} trials recorded a single charge
      </h2>
      <p>
        Two API processes shared a fresh SQLite database in each trial. A write lock protected the
        availability check, reservation and charge. The second request found the slot taken.
      </p>
      <p className="race-note">
        This replay uses test accounts. It does not reserve equipment.{' '}
        <a href="https://github.com/chandrumunisamy/corelab/blob/main/server/test/contention.test.ts">
          Read the concurrency test
        </a>
        .
      </p>
      {revealed && <WaitlistDemo key={trial} owner={run.statuses[0] === 200 ? 'A' : 'B'} />}
      <details>
        <summary>Explore cancellations and refunds</summary>
        <Sandbox
          endpoint={api ? new URL('/api/sandbox/refund', api).href : null}
          recording={sample as SandboxReport}
        />
      </details>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <header className="workspace-bar public-banner">
      <a className="brand" href="./">
        <span className="brand-mark" aria-hidden="true">
          <FlaskConical size={19} />
        </span>
        CoreLab
      </a>
      <a href="https://github.com/chandrumunisamy/corelab" className="sandbox-home">
        Source and local run instructions
      </a>
    </header>
    <BookingPreview />
  </React.StrictMode>,
);
