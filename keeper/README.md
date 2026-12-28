# Lo keeper

Executes scheduled payments through the router operator grant, closes and
finalises periods and pool epochs after public decryption is ready, with
idempotency keys, safe retries with backoff, a kill switch and structured
logs that never decrypt and never log amounts or secrets.

Status: not deployed and not run against testnet. The keeper refuses chain
97 unless `LO_KEEPER_ALLOW_TESTNET=shay-approved`, which Shay sets himself
after audit and deployment approval.

Rules baked in:

- Schedule execution happens strictly before operator expiry. At the expiry
  second it stops. Expiry per schedule is configured in
  `LO_KEEPER_OPERATOR_EXPIRY` as `scheduleId:unixExpiry` pairs because the
  token interface exposes `isOperator` but not the expiry timestamp.
- Idempotency keys are claimed before sending. A claimed or done key is
  skipped on later passes. On chain state is the second guard.
- Kill switch: `LO_KEEPER_KILL=1` or a file at `LO_KEEPER_KILL_FILE`.
- Period and epoch close are due driven by `LO_KEEPER_CLOSE_PERIODS=1` and
  `LO_KEEPER_CLOSE_EPOCH=1`. Finalisation waits until public decryption is
  ready, then sends the proof into the finalize call.
- The keeper wallet holds only gas money. Its key is server env only.

## Run

```bash
npm install
npm run build
npm run test
node dist/index.js --once
```

Configuration names are in the repo root `.env.example`.
