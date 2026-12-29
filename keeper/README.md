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

- Schedule execution happens strictly before operator expiry, with a
  30 second margin. Near or at the expiry second it stops. Expiry per schedule is configured in
  `LO_KEEPER_OPERATOR_EXPIRY` as `scheduleId:unixExpiry` pairs because the
  token interface exposes `isOperator` but not the expiry timestamp.
- Idempotency keys are claimed before sending. A fresh claim or done key
  is skipped on later passes, a claim older than ten minutes is retryable
  after on chain state is rechecked, and writes simulate first and check
  receipt status so reverted transactions are never marked done.
- Kill switch: `LO_KEEPER_KILL=1` or a file at `LO_KEEPER_KILL_FILE`.
- Period and epoch close are one-shot due flags, `LO_KEEPER_CLOSE_PERIODS=1`
  and `LO_KEEPER_CLOSE_EPOCH=1`, recorded in the state file so leaving a
  flag on does not close fresh periods every pass. Period close also needs
  payer opt-in on chain. Finalisation waits until public decryption is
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
