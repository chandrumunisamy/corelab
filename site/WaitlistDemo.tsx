import { useState } from 'react';
import { ArrowUpRight, RotateCcw } from 'lucide-react';

// The recorded outcome above stays intact while the visitor tries a cancellation.
export default function WaitlistDemo({ owner }: { owner: 'A' | 'B' }) {
  const [waiting, setWaiting] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [funded, setFunded] = useState(true);
  const next = owner === 'A' ? 'B' : 'A';
  function reset() {
    setWaiting(false);
    setFunded(true);
    setCancelled(false);
  }
  function outcome() {
    if (!waiting) return 'The slot is free. No replacement charge was issued.';
    if (!funded) return 'The next grant could not cover the cost. The slot is free.';
    return 'Researcher ' + next + ' now has the slot and was charged once.';
  }
  return (
    <section className="practice">
      <div className="edge">
        <h3>Waitlist simulation</h3>
        <a href="https://github.com/chandrumunisamy/corelab/blob/main/server/src/waitlist.ts">
          Rules <ArrowUpRight size={14} />
        </a>
      </div>
      {cancelled ? (
        <>
          <p role="status">
            Researcher {owner} was refunded. {outcome()}
          </p>
          <button className="side-action" onClick={reset}>
            <RotateCcw size={15} />
            Try another outcome
          </button>
        </>
      ) : (
        <>
          <p role="status">
            {waiting
              ? 'Researcher ' + next + ' is first in line. No charge yet.'
              : 'Add ' +
                next +
                ' to the waitlist or cancel ' +
                owner +
                '’s booking with the list empty.'}
          </p>
          {waiting && (
            <label>
              <input
                type="checkbox"
                checked={funded}
                onChange={(event) => setFunded(event.target.checked)}
              />{' '}
              {next} has enough funding
            </label>
          )}
          <div className="practice-actions">
            <button className="side-action" onClick={() => setWaiting(!waiting)}>
              {waiting ? 'Leave waitlist' : 'Join waitlist as ' + next}
            </button>
            <button className="action" onClick={() => setCancelled(true)}>
              Cancel {owner}’s booking
            </button>
          </div>
        </>
      )}
    </section>
  );
}
