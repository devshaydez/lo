# Lo app

Next.js app for Lo. The frontend is Shay's supplied design, unchanged:
a hash SPA with landing, payer, contractor, issuer, lender, accountant,
verifier, public verify, demo walkthrough and invite screens at #home,
#payer and so on. The only routes are / and /invite (the invite magic
link target, which preserves its token and renders the same app).
`lib/api.ts` wires the supplied screens to Privy sign-in, the deployed
contracts through `lib/execute.ts`, and the invite server routes. Every
figure is read or decrypted from chain or absent; there are no mock
numbers. The app must build with no environment variables set, rendering
honest unavailable states.

Every action in `lib/contracts.ts` has an execution path in
`lib/execute.ts` through the signed in embedded wallet: fund (mint,
approve, wrap), unwrap with finalisation proof, operator grants to the
router, pool and factoring with a chosen expiry and a no-amount-cap
warning, pay one, CSV payroll split into batches of 2 behind one progress
bar with per batch results, pay invoice, schedule, execute and cancel
schedule, policy, treasury snapshot, sealed bid post, submit, evaluate
and award, agent register and revoke, per-payer AuditorAccess deploy and
registration on router, policy and period totals, delegate and revoke per
contract in scope (same-expiry delegation reports already set), period
close with finalisation, take advance, invoice issue, accept, advance,
close and cancel (a clamped invoice advance stays retryable until it
lands), income proof create and revoke, credential issue and
revoke, lender deposit and withdraw for both pools, and lender fee
claim with a pending-fees read. The lender screen shows position,
pending fees and the public epoch snapshot with lent-within-deposits
flag, liquidity, cumulative accrued fees and utilisation. Counterparty
emails resolve to bound wallets through the invite lookup route, which
requires a verified Privy session. An unknown email stops the action
before anything is sent. Every transaction receipt is awaited and its
status asserted, so success is never claimed from a hash alone.

## Run

```bash
npm install
npm run build
npm run test
npm run dev
```

Smoke against a running server: `npm run smoke`.

## Hosting decision

The app is hosted on Vercel and invite plus rate-limit state lives in
a Render Postgres database reached through `DATABASE_URL`, so records
and drip limits survive restarts and do not reset per invocation. The
keeper runs as its own process against the same database.

The schema is created automatically on first use from
`app/lib/server-store.ts`, mirroring `app/db/migrations/001_lo_server.sql`, so
a fresh database needs no manual migration step. Applying the file by
hand is optional. Postgres TLS is explicit in `app/lib/pg-config.ts`:
`sslmode=require` and Render and Neon hosts get TLS with
`rejectUnauthorized: false` because the Render external certificate
chain does not verify against the Node default CA store,
`sslmode=verify-full` keeps verification, and localhost gets no TLS.

Invite and rate-limit state lives in Postgres via `DATABASE_URL`. With
no `DATABASE_URL`, production refuses to start those routes rather than
falling back to process memory. Local development can set
`LO_ALLOW_LOCAL_DEV_STORE=1` for an explicit in-memory or file store that
warns loudly and loses data on restart. `LO_ALLOW_LOCAL_DEV_AUTH=1`
similarly allows a local dev identity header outside production only.
Neither flag is ever set on the host.

Server routes verify the Privy access token against the app JWKS. The
invite, bind and lookup routes also read the Privy profile with
`PRIVY_APP_SECRET`, so bind email, invite creation identity and lookup
come from Privy, never from the request body, and those routes fail
closed without the secret. The drip route needs no secret: after
sign-in the app requests it once per embedded wallet, the wallet signs
an ownership proof binding the token subject, the recipient address
and a fresh issued time, and the server recovers the signer. When the
secret is set, the recipient must also be a profile wallet. The drip
refills only below 0.002 tBNB, read over RPC, so an account that spent
most of one drip can top up again under the per-address rate limit. A
recipient at or above the threshold is refused.

## Configuration

Names only, values in host settings or a gitignored local env file. See
the repo root `.env.example` for the full list.

| Name | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | app, public | Privy email and Google embedded wallets on BSC testnet chain 97 |
| `PRIVY_APP_ID` | app server | Privy app id for server session verification (falls back to the public name) |
| `PRIVY_APP_SECRET` | app server | Privy app secret for profile reads on the email routes. The drip route works without it. Server only, never in chat or repo |
| `NEXT_PUBLIC_LO_SPONSOR_GAS` | app, public | Gas sponsorship opt in, off by default. The tBNB drip is the primary gas path |
| `NEXT_PUBLIC_BSC_TESTNET_RPC_URL` | app, public | Read RPC for receipts, reads and encrypted input binding |
| `NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE` | app, public | Optional override. The deploy script records the bytecode in deployments.json, so no env is needed after deployment |
| `DATABASE_URL` | app server | Postgres for durable invites and rate limits, schema auto-created on first use |
| `LO_SERVER_ADMIN_TOKEN` | app server | Optional operations token for invite creation and listing |
| `LO_ALLOW_LOCAL_DEV_STORE` | local only | Explicit local dev store fallback. Refused in production |
| `LO_ALLOW_LOCAL_DEV_AUTH` | local only | Explicit local dev identity header. Refused in production |
| `LO_INVITE_STORE_PATH` | local only | File path for the local dev invite store |
| `LO_DRIP_ALLOW_TESTNET` | app server | Drip approval flag, Shay sets it himself, default off |
| `LO_FAUCET_PRIVATE_KEY` | app server | Faucet key, host settings only |
| `BSC_TESTNET_RPC_URL` | app server, keeper, deploy | Server side RPC |
| `LO_DRIP_AMOUNT_TBNB` | app server | Drip size, capped at 0.01 |
| `LO_APP_BASE_URL` | app server | Public base URL for invite links |

Contract addresses come from the repo root `deployments.json`. Empty
`loContracts` means unavailable everywhere. The deploy script records
`auditorAccessBytecode` there from the compiled artifact, so payers can
deploy their own AuditorAccess from the app with no extra env; the env
name above overrides it when set. ABIs in `lib/abis.ts` are generated
from Hardhat artifacts; regenerate after any contract change. Function
names the app depends on are centralised in `lib/abi-names.ts`, confirmed
against the merged contracts.

Invites store a pending invite with a one-time token hashed at rest, role
and accountant expiry. Amounts are never stored server side.
