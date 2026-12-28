import { useState } from 'react';

// A local illustration. The full app checks eligibility and charges in SQLite.
export default function WaitlistDemo({ owner }: { owner: 'A' | 'B' }) {
  const [waiting, setWaiting] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [funded, setFunded] = useState(true);
  const next = owner === 'A' ? 'B' : 'A';
  const reassigned = waiting && funded;
  function reset() {
    setWaiting(false);
    setCancelled(false);
    setFunded(true);
  }
  return (
    <section className="race-record practice">
      <h2>What if {owner} cancels?</h2>
      <p>Waitlist simulation · Try the next step locally. These actions use sample accounts.</p>
      {!cancelled ? (
        <>
          <p role="status">
            {waiting
              ? 'Researcher ' + next + ' is first in line. No charge yet.'
              : 'The slot belongs to researcher ' + owner + '. The waitlist is empty.'}
          </p>
          {waiting && (
            <label>
              <input
                type="checkbox"
                checked={funded}
                onChange={(event) => setFunded(event.target.checked)}
              />{' '}
              {next} still has enough funding
            </label>
          )}
          <div>
            <button onClick={() => setWaiting(!waiting)}>
              {waiting ? 'Leave waitlist' : 'Join waitlist as ' + next}
            </button>
            <button onClick={() => setCancelled(true)}>Cancel {owner}’s booking</button>
          </div>
        </>
      ) : (
        <>
          <p role="status">
            Researcher {owner} was refunded.{' '}
            {reassigned
              ? 'Researcher ' + next + ' now has the slot and was charged once.'
              : waiting
                ? 'The next grant could not cover the cost. The slot is free.'
                : 'The slot is free. No replacement charge was issued.'}
          </p>
          <button onClick={reset}>Try another outcome</button>
        </>
      )}
      <p>
        <a href="https://github.com/chandrumunisamy/corelab/blob/main/server/src/waitlist.ts">
          How automatic booking works
        </a>
      </p>
    </section>
  );
}
