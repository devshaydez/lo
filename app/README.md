# Lo app

Next.js app for Lo. Role screens for payer, contractor, issuer, lender,
accountant, verifier, public verify and a labeled demo walkthrough. Every
action shows the M13 visibility panel from `lib/visibility.ts`.

Status: contracts are not deployed and Privy sign-in is not configured, so
screens render honest unavailable states with no placeholder numbers and no
fake login. The app must build with no environment variables set.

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

One primary host: one long-lived Render instance running the app and the
keeper together, with Postgres for invites and rate limits. Not
serverless: invite records and drip limits must survive restarts and
must not reset per invocation. The keeper runs as a second process on
the same instance next to `next start`; both read the same host
environment. Nothing is provisioned yet. This is the decision to
provision against after Shay approves deployment.

Before serving traffic, apply the schema once:

```bash
psql "$DATABASE_URL" -f app/db/migrations/001_lo_server.sql
```

Invite and rate-limit state lives in Postgres via `DATABASE_URL`. With
no `DATABASE_URL`, production refuses to start those routes rather than
falling back to process memory. Local development can set
`LO_ALLOW_LOCAL_DEV_STORE=1` for an explicit in-memory or file store that
warns loudly and loses data on restart. `LO_ALLOW_LOCAL_DEV_AUTH=1`
similarly allows a local dev identity header outside production only.
Neither flag is ever set on the host.

Server routes verify the Privy session from the access token signature
and profile, so invite bind email, invite creation identity, lookup and
the drip recipient all come from Privy, never from the request body. The
drip refills only below 0.002 tBNB, read over RPC, so an account that spent most of one drip can top up again under the per-address rate limit. A recipient at or above the threshold is refused.

## Configuration

Names only, values in host settings or a gitignored local env file. See
the repo root `.env.example` for the full list.

| Name | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | app, public | Privy email and Google embedded wallets on BSC testnet chain 97 |
| `PRIVY_APP_ID` | app server | Privy app id for server session verification (falls back to the public name) |
| `PRIVY_APP_SECRET` | app server | Privy app secret for profile reads. Server only, never in chat or repo |
| `NEXT_PUBLIC_LO_SPONSOR_GAS` | app, public | Gas sponsorship opt in, off by default. The tBNB drip is the primary gas path |
| `NEXT_PUBLIC_BSC_TESTNET_RPC_URL` | app, public | Read RPC for receipts, reads and encrypted input binding |
| `NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE` | app, public | Optional override. The deploy script records the bytecode in deployments.json, so no env is needed after deployment |
| `DATABASE_URL` | app server | Postgres for durable invites and rate limits |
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
