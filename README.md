# Lab equipment booking system

[Open the demo](https://chandrumunisamy.github.io/corelab/) · [Booking route](server/src/app.ts) · [Waitlist](server/src/waitlist.ts) · [Concurrency test](server/test/contention.test.ts)

Two researchers request the same microscope. Only one should be charged. If that person cancels, the first eligible researcher on the waitlist gets the slot.

## Public demo

Select a recorded trial and reveal the result. Try joining the waitlist and cancelling the reservation. Repeat with the funding checkbox cleared. The public page replays 25 real two-process test runs and illustrates the waitlist in the browser. The full application runs the database operations below.

## Read the code

1. [BookingForm](src/pages/Instrument.tsx) requests available time blocks and lets the researcher explicitly approve the price of a waitlisted slot.
2. [The API](server/src/app.ts) uses a SQLite write transaction to check availability, reserve the block and charge a grant together.
3. [The waitlist](server/src/waitlist.ts) keeps entries in arrival order. A cancellation rechecks training, access, grant balance, price and downtime. It skips ineligible users and preserves the remaining queue. An unexpected write failure rolls back the whole transaction.
4. [Waitlist tests](server/test/waitlist.test.ts) cover duplicate requests, leaving the queue, insufficient balance and a simulated database failure.

To reproduce the race with fresh databases, set `CORELAB_RACE_TRIALS=25` and run `npm run test:contention`. Set `CORELAB_RECORD_RACES=1` as well to refresh the recording.

## Run the full workspace locally

Requires Node 24.13 or later. The demo binds to loopback and uses synthetic data.

~~~sh
npm ci
npm run dev
~~~

Open [localhost:5174](http://localhost:5174) and continue as a researcher. Pick the Helios FIB-SEM, choose an available block, and check Grants & Ledger. Switch to **Finance Office** and choose **Create and download batch (CSV)**. Select **Download results template**, fill in a result for each charge you want to review, then choose **Upload review results**. After a rejection, move the charge to an eligible grant. Switch back to the researcher and cancel the booking to see the linked refund.

The demo persists in `data/registry.sqlite`. To make a fresh fixture without overwriting the existing file, run `npm run reseed -- data/new-demo.sqlite` and set `REGISTRY_DB_PATH` to that file for the next run.

## Retrying a rejected refund

Cancelling a booking credits the paying grant immediately. What happens if the accounting office rejects the exported credit because the accounting period has closed? The grant already has its money back. Recording another refund would credit it twice.

The full workspace keeps the ledger posting separate from each export attempt. After confirming the original credit did not post externally and resolving the rejection, a finance reviewer records the correction and downloads a new CSV. Only the batch ID changes. The original receipt stays intact, and repeating the same request returns the same batch. The demo simulates accounting decisions through CSV uploads.

![Finance Office showing a rejected $340 refund, the rejection reason and a correction note](docs/refund-reconciliation.png)

To reproduce the example on a fresh local demo, run the following commands after `npm ci`. The browser test cancels a seeded reservation, downloads the CSV, rejects the $340 credit, resubmits it, and accepts the new batch. The server tests also check that the ledger and grant balance stay unchanged throughout the retry.

~~~sh
npx playwright install chromium
npm run test:e2e -- e2e/flows.spec.ts -g "resolves a rejected refund"
npx tsx --test server/test/ledger.test.ts
~~~

## Booking and refund sandbox

Open [localhost:5174/sandbox](http://localhost:5174/sandbox) and choose **Run sandbox**. This local demo needs no visitor account. Every run gets a new ID and four disposable in-memory SQLite databases, one for each refund version and one for regression checks.

The runner sends HTTP requests to an isolated loopback Express instance for each fixture. It reserves the same four-hour Helios block on the original grant, exports a finance CSV, imports a synthetic rejection of that exact charge, moves the charge to the replacement grant, and cancels. Only the cancellation strategy changes across the three versions.

- **Original behavior** credits the grant saved on the booking, recreating the wrong-grant refund.
- **Balance-only patch** restores the paying grant balance directly. It fails verification because no linked refund explains the change.
- **Linked refund** reverses the active charge. It passes when both starting balances are restored and exactly one refund reverses the charge that paid.

A separate fixture checks a refused same-grant move (HTTP 422 and unchanged balances), cancellation with no grant change, and a cancellation retry without a duplicate refund. **Download run evidence** saves the exact report used by the UI, with request methods, paths, statuses, local timings, selected response fields, and per-grant balances. These timings measure local loopback requests, with no production throughput claim.

The sandbox runs only in demo mode. Its requests and balances are isolated from the normal workspace database. To run its isolated tests, use `npx tsx --test server/test/sandbox.test.ts`.

## Grant selection evaluation

An offline comparison tested the rules and a local Qwen2.5-1.5B-Instruct model on the same 12 synthetic finance cases. The rules selected all six expected grants and correctly abstained six times. The model abstained on all 12 cases. The sandbox uses the rules to select a replacement after reading the actual finance API response. See the [method and reproduction instructions](evaluation/README.md) and [raw results](evaluation/funding-results.json).

## Design

| Component | Responsibility |
| --- | --- |
| React and Vite | Instrument register, facility-local availability, sample intake, and role-specific workspaces |
| Express | Session lifecycle, facility authorization, booking validation, and finance batch routes |
| SQLite in WAL mode | Reservations, budgets, immutable ledger postings, audit events, and finance receipts |
| Node test runner and Playwright | Transaction, migration, access, and browser checks |

A reservation acquires SQLite's writer lock before checking overlap and funding, then saves the reservation, debit, and audit event together. Optional idempotency keys keep repeated booking and sample submissions from creating new charges. A separate-process test verifies one booking and one debit when two API processes compete for a slot.

The ledger records opening balances in integer cents and links transfers and reversals to the posting they replace. A refund goes to the grant funding the active posting. Legacy balances are preserved through a one-time opening entry. Review imported historical entries before treating them as a finance source of record.

The demo receipt format uses `batch_id,charge_id,result,reason`. Use `accepted` or `rejected` for `result`. Receipts can arrive in parts. Replaying an identical receipt leaves postings unchanged, and a conflicting receipt is rejected. This format is a working example for a finance integration.

## Verify

~~~sh
npm run typecheck
npm test
npm run build
npm run build:sandbox
npx playwright install chromium
npm run test:e2e
~~~

## Deploy the public sandbox

The GitHub Pages workflow builds the signed-out page with `npm run build:pages`. Run `npm run record:sandbox` to refresh its captured local run.

The public API exposes only the refund exercise. For Vercel, import this repository under a personal Hobby account with the configured **Other** framework and Node 24. The root `vercel.json` compiles the backend with `npm run build:sandbox` and deploys the function at `/api/sandbox/refund`. The same app can run as a standalone service via `npm run start:sandbox`, including with the free Render blueprint in this repo. The API allows browser calls from `https://chandrumunisamy.github.io` by default. Set `CORELAB_PAGES_ORIGIN` if that origin changes.

After deploying and testing the endpoint, set the GitHub repository Actions variable `CORELAB_SANDBOX_API` to the API origin and rerun the Pages workflow. Without the variable, the page shows the recorded run. To exercise the two-origin setup locally, set `CORELAB_PAGES_ORIGIN` for the API and `VITE_CORELAB_SANDBOX_API` for the Pages build.

## Full workspace deployment

`npm run build` followed by `npm start` serves the SPA and API from the same origin. OIDC mode requires `CORELAB_ORIGIN`, `CORELAB_OIDC_ISSUER`, `CORELAB_OIDC_CLIENT_ID` and `CORELAB_OIDC_CLIENT_SECRET`. Register `/api/session/callback` at the configured HTTPS origin and deploy behind a TLS reverse proxy. A database administrator provisions facilities, users, issuer/subject identities, memberships, and grant assignments before sign-in. Demo and OIDC modes require separate databases. Run `npm run backup -- data/corelab.sqlite data/corelab-backup.sqlite` to create a checked snapshot. Restore by pointing `REGISTRY_DB_PATH` at a copy of the snapshot, then check roles and current balances before reopening writes. To preview the compiled demo on loopback, run `npm start -- --demo`.

The portfolio version focuses on a single campus and two demo facilities. It uses a synchronous local database, a synthetic finance CSV exchange, and contact-based scheduling for staff-assisted sessions. Real institutional SSO and accounting deployments require provider onboarding and institution-specific validation.

## Image credit

[SEM specimen chamber photograph](https://commons.wikimedia.org/wiki/File:Scanning_electron_microscope_-_UFCH_JH_(2020)_04.jpg) by Tadeáš Bednarz, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Displayed with a crop. The photograph shows the chamber at the J. Heyrovský Institute of Physical Chemistry.
