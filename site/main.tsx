import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Clock3,
  Code2,
  Check,
  RotateCcw,
  CircleCheck,
  Microscope,
  LockKeyhole,
  ReceiptText,
} from 'lucide-react';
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
const portfolio = '/chandrumunisamy/';
const repo = 'https://github.com/chandrumunisamy/corelab';
const successful = trials.map(
  (run) =>
    run.statuses.includes(200) &&
    run.statuses.includes(409) &&
    run.charges === 1 &&
    run.bookings === 1,
);

function TrialPicker({ trial, choose }: { trial: number; choose: (n: number) => void }) {
  return (
    <div className="race-title">
      <button aria-label="Previous trial" disabled={trial === 0} onClick={() => choose(trial - 1)}>
        <ChevronLeft size={19} />
      </button>
      <label>
        <select
          aria-label="Recorded trial"
          value={trial}
          onChange={(event) => choose(Number(event.target.value))}
        >
          {trials.map((_, i) => (
            <option key={i} value={i}>
              Trial {i + 1} of {trials.length}
            </option>
          ))}
        </select>
        <ChevronDown size={16} />
      </label>
      <button
        aria-label="Next trial"
        disabled={trial === trials.length - 1}
        onClick={() => choose(trial + 1)}
      >
        <ChevronRight size={19} />
      </button>
    </div>
  );
}

function Instrument({ amount }: { amount: number }) {
  return (
    <section className="instrument" aria-labelledby="instrument-name">
      <div className="equipment-photo">
        <img src={microscope} alt="Sample electron microscope chamber" />
        <span>
          <Microscope size={17} aria-hidden="true" /> Electron microscopy
        </span>
      </div>
      <div className="instrument-info">
        <h2 id="instrument-name">Helios 5 DualBeam</h2>
        <p>
          <Clock3 size={17} /> 8:00 am – 12:00 pm <span>4 hours</span>
        </p>
        <div className="timeline" aria-label="Both requests cover the entire four-hour block">
          <div className="hours" aria-hidden="true">
            {[8, 9, 10, 11].map((time) => (
              <span key={time} />
            ))}
          </div>
          <div className="ticks" aria-hidden="true">
            {['8 am', '9', '10', '11', 'Noon'].map((time) => (
              <span key={time}>{time}</span>
            ))}
          </div>
        </div>
        <div className="price edge">
          <span>Cost per booking</span>
          <strong>${amount}</strong>
        </div>
      </div>
    </section>
  );
}

function BookingPreview() {
  const [trial, setTrial] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const run = trials[trial];
  const owner = run.statuses[0] === 200 ? 'A' : 'B';
  function choose(index: number) {
    setTrial(index);
    setRevealed(false);
  }
  return (
    <>
      <div className="frame booking-demo">
        <main>
          <div className="mast">
            <div>
              <h1>Two requests, one microscope</h1>
              <p>
                Two researchers asked for the same time slot. See who got it and what happens if
                they cancel.
              </p>
            </div>
            <TrialPicker trial={trial} choose={choose} />
          </div>
          <div className="booking-grid">
            <Instrument amount={run.amount} />
            <section className="requests" aria-label="Recorded booking requests">
              <div className="edge">
                <h2>Booking requests</h2>
                <span className="recording">
                  <span />
                  Recorded test
                </span>
              </div>
              <p className="instruction">
                Both requests reached the same database through separate API processes.
              </p>
              <div aria-live="polite" className="people">
                {run.statuses.map((status, index) => {
                  const booked = status === 200;
                  return (
                    <div key={index} className="person">
                      <div className="avatar" aria-hidden="true">
                        {index ? 'B' : 'A'}
                      </div>
                      <div className="participant">
                        <h3>Researcher {index ? 'B' : 'A'}</h3>
                        <span>{revealed ? 'HTTP ' + status : '8:00 am – 12:00 pm'}</span>
                      </div>
                      <div className="outcome">
                        {revealed ? (
                          <>
                            <span className={booked ? 'accepted' : 'conflict'}>
                              {booked ? <Check size={15} /> : <LockKeyhole size={13} />}
                              {booked ? 'Booked' : 'Slot taken'}
                            </span>
                            <small>{booked ? 'One charge' : 'No charge'}</small>
                          </>
                        ) : (
                          <span className="pending">
                            <Clock3 size={14} />
                            Requested
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {!revealed ? (
                <div className="reveal-actions">
                  <button className="action" onClick={() => setRevealed(true)}>
                    Show booking result
                    <ArrowRight size={19} />
                  </button>
                  <span>Uses test accounts only</span>
                </div>
              ) : (
                <>
                  <div className="verdict edge">
                    <span>
                      <CircleCheck size={18} /> {run.bookings} booking · {run.charges} charge
                    </span>
                    <button className="reset" onClick={() => setRevealed(false)}>
                      <RotateCcw size={15} />
                      Reset
                    </button>
                  </div>
                  <WaitlistDemo key={trial} owner={owner} />
                </>
              )}
            </section>
          </div>
          <section className="evidence" aria-label="Results across trials">
            <div>
              <h2>
                {successful.filter(Boolean).length} of {trials.length} trials passed
              </h2>
              <p>Each successful trial recorded one reservation and one charge.</p>
            </div>
            <div className="trial-strip">
              <div>
                {successful.map((passed, i) => (
                  <button
                    key={i}
                    aria-label={'Show trial ' + (i + 1) + (passed ? ', passed' : ', failed')}
                    title={'Trial ' + (i + 1) + (passed ? ' passed' : ' failed')}
                    className={passed ? 'pass' : 'fail'}
                    aria-pressed={i === trial}
                    onClick={() => choose(i)}
                  />
                ))}
              </div>
              <div className="scale edge">
                <span>Trial 1</span>
                <span>Select a trial</span>
                <span>{trials.length}</span>
              </div>
            </div>
          </section>
          <details className="explanation">
            <summary>
              <LockKeyhole size={19} />
              How double bookings are prevented
              <ChevronDown size={18} />
            </summary>
            <p>
              SQLite locks the database for writing before checking availability. The reservation
              and charge are saved together. When the second process checks, the slot is already
              taken and the server returns HTTP 409.
            </p>
            <a href={repo + '/blob/main/server/test/contention.test.ts'}>
              Read the concurrency test <ArrowUpRight size={15} />
            </a>
          </details>
        </main>
        <details className="explanation">
          <summary>
            <ReceiptText size={20} />
            Explore cancellations and refunds
            <ChevronDown size={18} />
          </summary>
          <Sandbox
            endpoint={api ? new URL('/api/sandbox/refund', api).href : null}
            recording={sample as SandboxReport}
          />
        </details>
        <footer className="page-end">
          <span>CoreLab · Sample equipment and accounts</span>
          <span>
            Photo by{' '}
            <a href="https://commons.wikimedia.org/wiki/File:Scanning_electron_microscope_-_UFCH_JH_(2020)_04.jpg">
              Tadeáš Bednarz
            </a>{' '}
            · <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a> · Cropped
          </span>
        </footer>
      </div>
    </>
  );
}
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <header className="topbar">
      <div className="frame">
        <div className="identity">
          <a className="cm" href={portfolio} aria-label="Chandru Munisamy">
            cm<span>.</span>
          </a>
          <span className="name">Lab booking</span>
        </div>
        <nav aria-label="Project links">
          <a href={portfolio}>
            Portfolio <ArrowUpRight size={15} />
          </a>
          <a href={repo} className="code">
            <Code2 size={17} /> Code
          </a>
        </nav>
      </div>
    </header>
    <BookingPreview />
  </React.StrictMode>,
);
