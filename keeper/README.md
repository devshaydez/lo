# Lo keeper

Executes scheduled payments through the router operator grant (only the
payer or the registered keeper can execute a schedule), closes and
finalises periods and pool epochs in close order, over the four epoch
snapshot handles (outstanding, deposited, liquidity, cumulative accrued
fees), after public decryption is ready, with
idempotency keys, safe retries with backoff, a kill switch and structured
logs that never decrypt and never log amounts or secrets.

Status: not deployed and not run against testnet. The keeper refuses chain
97 unless `LO_KEEPER_ALLOW_TESTNET=shay-approved`, which Shay sets himself
after audit and deployment approval.

Rules baked in:

- Schedules are discovered from the router: with no
  `LO_KEEPER_SCHEDULE_IDS` the keeper serves every schedule created, so a
  schedule made in the app runs with no environment edit. Execution
  happens strictly before operator expiry. A configured expiry in
  `LO_KEEPER_OPERATOR_EXPIRY` (`scheduleId:unixExpiry`) adds a 30 second
  margin; without one the token `isOperator` check is the authority,
  because it already accounts for the grant expiry.
- Idempotency keys are claimed before sending. A fresh claim or done key
  is skipped on later passes, a claim older than ten minutes is retryable
  after on chain state is rechecked, and writes simulate first and check
  receipt status so reverted transactions are never marked done.
- Kill switch: `LO_KEEPER_KILL=1` or a file at `LO_KEEPER_KILL_FILE`.
- Period and epoch close run at a cadence, `LO_KEEPER_PERIOD_SECONDS`
  and `LO_KEEPER_EPOCH_SECONDS`, decided from on-chain `openedAt`
  timestamps, not the state file, so a wiped state cannot close a fresh
  empty period or epoch. Job keys carry the period and epoch id, so each
  closes once. Payers are discovered from `KeeperCloseAllowedSet` events
  scanned from `LO_KEEPER_FROM_BLOCK`, merged with
  `LO_KEEPER_PERIOD_PAYERS`, and period close needs payer opt-in on
  chain. Epochs with no configured ids serve every unfinalized epoch.
  Job state is durable in Postgres when `DATABASE_URL` is set, with an
  advisory lock so a second keeper instance exits; production refuses
  memory state. Finalisation waits until public decryption is
  ready, then sends the proof into the finalize call. Epochs finalize
  strictly in close order: a later epoch waits while an earlier one is
  unfinalized, and the pass stops at the first epoch that cannot finalize.
- The keeper wallet holds only gas money. Its key is server env only.

## Run

```bash
npm install
npm run build
npm run test
node dist/index.js --once
```

Configuration names are in the repo root `.env.example`.
