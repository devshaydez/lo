# Architecture

Status: contracts deployed once on BSC testnet on 2026-12-31 with wiring read-back and verify passing, end to end run passed 18 of 18, sealed bids proven live, required renounce pending until the hosted drip route passes live. The app is hosted on Vercel with Postgres state in a Render Postgres database reached through DATABASE_URL. See docs/AUDIT.md and docs/EVIDENCE.md.

## Shape

Lo is four pieces around one confidential token:

- Contracts C1 to C10 in `contracts/`, Solidity with @fhevm/solidity 0.14.9, amounts as euint64 with 6 decimals.
- Next.js role app in `app/`, Privy email, Google, and external wallet sign-in (embedded wallet for email/Google, connected address is the identity for wallet sign-in, auto-drip embedded only), visibility panel on every action.
- Keeper in `keeper/`, a Node service that executes due schedules and finalizes public totals. It decrypts nothing.
- Evidence tools: `audit/leak-audit.ts` and `cli/verify.ts`, both read-only and keyless.

The token is the deployed Zama ERC-7984 wrapper cUSDCMock on BSC testnet. Lo contracts never custody the underlying token. They move confidential tokens only as operators with an expiry the holder chose. Local tests use a mock wrapper with the same clamp semantics under `contracts/mocks/`, which must never be deployed as part of Lo.

## Contracts

| Id | Contract | Job |
|---|---|---|
| C1 | LoToken interface | Minimal ERC-7984 wrapper surface against the deployed cUSDCMock, plus shared transfer helpers |
| C2 | CredentialRegistry | Encrypted approved flag and tier per subject, issued and revoked by issuers |
| C3 | PayrollRouter | Pay, batch of up to 2, schedule, invoice payment, running totals, repayment waterfall routing |
| C4 | SpendPolicy | Encrypted caps, window, reserve floor, credential requirement, agent sub-accounts |
| C5 | AdvancePool | Lender deposits, contractor advances against running totals, pro-rata lender fee shares, epoch snapshot with lentWithinDeposits flag, liquidity and cumulative accrued fees |
| C6 | InvoiceFactoring | Encrypted invoices, payer acceptance, advance at a rate inside a per-contractor ceiling, clamped advance retryable until it lands, settlement residual |
| C7 | SealedBidJobs | Encrypted ceiling and quotes, lowest quote under ceiling wins, losing bids stay encrypted |
| C8 | AuditorAccess | One per payer, ACL delegation to an accountant with expiry, per contract scope |
| C9 | IncomeProof | Encrypted yes or no against a threshold for one named verifier |
| C10 | PeriodTotals | Per payer period total, public after close and finalize |

Wiring is by constructor and owner setters. The router reads credentials through the registry, evaluates policy, quotes and confirms repayment with the pool, settles invoices through factoring and records period totals. The pool and income proof read running total handles from the router under persistent ACL grants. Only the wired router may call hooks or obtain credential transient handles.

## Money flow

1. Payer wraps test stablecoin into the confidential token and grants the router operator rights with an expiry.
2. Issuer issues the contractor credential. Payer sets encrypted policy.
3. Pay: amount, credential and policy combine in one encrypted expression. A failing payment clamps to zero with the same event. The repayment share goes to the pool first and the net leg moves only if repayment moved in full. Accounting uses transferred handles returned by the token, so an underfunded balance cannot inflate a running total.
4. Advance: an advance request is all or nothing, so a contractor should request an amount that fits. A request above the limit, ceiling or pool liquidity pays zero and never a partial amount, because a partial payout would reveal how close the contractor is to the encrypted ceiling. Limit is running total times multiplier minus outstanding, bounded by the aggregate per contractor ceiling and pool liquidity. Fee is deducted upfront and accrues to lenders pro-rata through a fee index that moves at epoch finalize. The next payment from the same payer repays first. Only deposit waits while a closed epoch is unfinalized; withdraw and fee claim stay open so a stalled finalization cannot freeze lender funds, the next epoch cannot close until the pending one finalizes, and a claim pays partly while fee cash is lent out.
5. Invoice: contractor issues, payer accepts, contractor advances at the rate inside the per-contractor ceiling, all or nothing with no partial advance up to the ceiling, payer settlement keeps the advance share in factoring and forwards the residual. A clamped advance stays retryable until an advance actually lands; the public retry may suggest the first attempt clamped.
6. Public totals: period close and epoch close mark snapshot handles publicly decryptable, finalize verifies the KMS proof in a second transaction and stores plaintext totals. Epoch finalize covers four handles in order, outstanding, deposited, liquidity and cumulative accrued fees, and epochs finalize in close order. The lentWithinDeposits flag cannot detect a default; liquidity and utilisation show the cash actually available. Line items stay encrypted.

## App

Role screens for payer, contractor, issuer, lender, accountant, verifier, public verify and a labeled demo walkthrough. Every action card shows the M13 visibility panel and, after deployment, the explorer link. Every action executes through the signed in embedded wallet, including fund, operator grants, CSV payroll in batches of 2 behind one progress bar, per-payer AuditorAccess deploy from the bytecode recorded in deployments.json, and lender fee claim with a pending-fees read. The embedded wallet is the sender for every transaction because Zama binds encrypted input proofs to contract and sender. Gas path is the tBNB drip route first, Privy sponsorship only if the flag is set and testnet sponsorship is proven free. After sign-in the app requests the drip once per embedded wallet address, silently, so a fresh wallet holds gas before the first action. The drip route needs no Privy app secret: the access token is verified against the Privy JWKS with the app ID alone, and wallet ownership is proven by an EIP-191 signature over a message binding the token subject, the lowercase recipient address and a fresh issued time (five minute window), recovered server side. When PRIVY_APP_SECRET is set, the recipient must also be a profile wallet of that session. Invites use one-time hashed tokens, bind email comes from the verified Privy session, and counterparty emails resolve through the session-checked lookup; those email routes still need PRIVY_APP_SECRET for the verified email and fail closed without it. Invite plus rate-limit state lives in Postgres via DATABASE_URL, and the schema (lo_invites, lo_rate_limits) is created automatically on first use from create table and index if not exists statements mirroring app/db/migrations/001_lo_server.sql, once per query function with retry after a failure, so a fresh hosted database needs no manual migration step. The keeper job table is created the same way. Postgres TLS is explicit in lib/pg-config.ts, duplicated in keeper/src/pg-config.ts: sslmode=require and Render and Neon hosts get TLS with rejectUnauthorized false because the Render external certificate chain does not verify against the Node default CA store, sslmode=verify-full keeps chain verification, localhost and sslmode=disable get no TLS, and sslmode is stripped from the connection string handed to pg so the explicit ssl option is the only TLS instruction. With no env set the app builds and renders honest unavailable states instead of placeholder numbers.

## Keeper

Reads schedule state, executes due schedules strictly before operator expiry with a 30 second margin (only the payer or the registered keeper can execute), finalizes closed periods and epochs in close order over the four epoch snapshot handles after public decryption is ready, retries with backoff and pre-send simulation, records idempotency keys, and stops on an env or file kill switch. It refuses chain 97 unless the approval flag is set by Shay. The keeper wallet holds only gas money. Node relayer calls need IPv4-first DNS on this host class: the keeper entry and chain setup, and the probe and deploy scripts, set dns.setDefaultResultOrder('ipv4first') before any fetch, because the IPv6 route to the Zama relayer closed the socket mid request (AUDIT finding 48). Browser app code is unchanged.

## Evidence

- Contract, app, keeper and CLI tests run in CI on every push to main. Counts reconciled source against executed in docs/EVIDENCE.md: 263 source, 301 executed.
- docs/GAS.md and docs/gas-local.json carry local mock HCU measurements, mock labeled until testnet re-measurement.
- docs/LEAK_AUDIT.md carries the local mock leak table with honest LEAKS rows.
- `npm run verify` checks deployments.json against the chain. Before deployment it reports that nothing is deployed and exits 0.
- deployments.json is written only by the deploy script, incrementally, on the one approved deployment, including the AuditorAccess creation bytecode. The operator probe runs staged before the full deploy, and renounce is the required final stage. AuditorAccess never renounces.

## Environment variables

Names only. Values live in a local .env or host settings, never in the repo. This table is enumerated from the code and matches .env.example.

| Name | Used by | Purpose |
|---|---|---|
| BSC_TESTNET_RPC_URL | deploy, keeper, app drip, verify | BSC testnet RPC endpoint |
| SEPOLIA_RPC_URL | deploy, probe, keeper | Sepolia RPC endpoint for SDK FHE key verification, default publicnode |
| DEPLOYER_PRIVATE_KEY | hardhat config | Deployer key for the one approved deployment |
| LO_ALLOW_TESTNET_DEPLOY | deploy script | Approval flag, exact value set by Shay only |
| LO_DEPLOY_STAGE | deploy script | deploy or renounce stage |
| LO_ALLOW_TESTNET_RENOUNCE | deploy script | Renounce approval flag, Shay only |
| LO_E2E_PASSED | deploy script | End to end confirmation flag before renounce, Shay only |
| LO_MULTIPLIER | deploy script | Advance limit multiplier |
| LO_FEE_BPS | deploy script | Advance fee in basis points |
| LO_ADVANCE_RATE_BPS | deploy script | Invoice advance rate in basis points |
| LO_CEILING | deploy script | Encrypted per contractor pool advance ceiling, micro units, default 1000000000000 (1,000,000 test USDT, approved 2026-12-29) |
| LO_INVOICE_CEILING | deploy script | Encrypted per contractor invoice advance ceiling, micro units, default 1000000000000 (1,000,000 test USDT, approved 2026-12-29) |
| LO_KEEPER_ADDRESS | deploy script | Keeper address to wire at deploy time, frozen by renounce |
| LO_ISSUER_ADDRESS | deploy script | Issuer address to set at deploy time, frozen by renounce |
| LO_ALLOW_TESTNET_PROBE | probe script | Probe approval flag, Shay only, default off |
| LO_PROBE_RECORD_PATH | probe script | Probe checklist record file path |
| LO_PROBE_PRIVY_WALLET_ADDRESS | probe script | Privy embedded wallet address confirmed in the probe session |
| LO_PROBE_PRIVY_CONFIRMED | probe script | Privy sign-in step confirmation for the probe |
| LO_PROBE_DRIP_TX_HASH | probe script | Drip transaction hash recorded by the probe |
| LO_PROBE_RECIPIENT_ADDRESS | probe script | Probe transfer recipient address |
| LO_PROBE_DELEGATE_ADDRESS | probe script | Probe delegation accountant address |
| LO_PROBE_AMOUNT | probe script | Probe transfer amount, micro units |
| NEXT_PUBLIC_PRIVY_APP_ID | app | Privy app id, public |
| PRIVY_APP_ID | app server | Privy app id for server session verification |
| PRIVY_APP_SECRET | app server | Privy app secret for profile reads on the email routes (invites, bind, lookup) and the drip profile wallet check when set. The drip route works without it. Host env only |
| NEXT_PUBLIC_LO_SPONSOR_GAS | app | Opt-in Privy gas sponsorship flag, default off |
| NEXT_PUBLIC_BSC_TESTNET_RPC_URL | app | Public RPC endpoint for browser reads |
| NEXT_PUBLIC_SEPOLIA_RPC_URL | app | Sepolia RPC endpoint for SDK FHE key verification, default publicnode |
| NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE | app | Optional override for the AuditorAccess bytecode recorded in deployments.json |
| DATABASE_URL | app server | Postgres for durable invites and rate limits, schema auto-created on first use |
| LO_SERVER_ADMIN_TOKEN | app server | Optional operations token for invite creation and listing |
| LO_ALLOW_LOCAL_DEV_STORE | local only | Explicit local dev store fallback, refused in production |
| LO_ALLOW_LOCAL_DEV_AUTH | local only | Explicit local dev identity header, refused in production |
| LO_INVITE_STORE_PATH | local only | File invite store path for the local dev store |
| LO_DRIP_ALLOW_TESTNET | app drip route | Approval flag for the tBNB drip, Shay only |
| LO_FAUCET_PRIVATE_KEY | app drip route | Faucet wallet key, server env only, holds only testnet gas |
| LO_DRIP_AMOUNT_TBNB | app drip route | Drip amount, capped at 0.01 in code |
| LO_APP_BASE_URL | app smoke script | Base URL for smoke checks |
| LO_KEEPER_ALLOW_TESTNET | keeper | Approval flag, exact value set by Shay only |
| LO_KEEPER_PRIVATE_KEY | keeper | Keeper gas wallet key, server env only |
| LO_KEEPER_CHAIN_ID | keeper | 97 for BSC testnet, 31337 for local |
| LO_KEEPER_KILL | keeper | Env kill switch, read at startup |
| LO_KEEPER_KILL_FILE | keeper | Kill switch file path, checked every pass |
| LO_KEEPER_POLL_SECONDS | keeper | Poll interval, 5 to 86400 |
| LO_KEEPER_MAX_RETRIES | keeper | Retry count, 0 to 10 |
| LO_KEEPER_SCHEDULE_IDS | keeper | Schedule ids to execute; empty serves every schedule the router created |
| LO_KEEPER_OPERATOR_EXPIRY | keeper | Optional per schedule operator expiry, scheduleId:unixExpiry, adds a 30 second margin; without it the token isOperator check is the authority |
| LO_KEEPER_PERIOD_PAYERS | keeper | Extra payers whose periods the keeper serves; opted in payers are discovered from chain events |
| LO_KEEPER_EPOCH_IDS | keeper | Epoch ids to finalize; empty serves every unfinalized epoch in close order |
| LO_KEEPER_CLOSE_PERIODS | keeper | Period close on: closes opted in payers periods at cadence age, decided from on-chain openedAt |
| LO_KEEPER_CLOSE_EPOCH | keeper | Epoch close on: closes at cadence age, decided from on-chain openedAt |
| LO_KEEPER_STATE_FILE | keeper | Idempotency state file path, used when DATABASE_URL is unset |
| LO_KEEPER_EPOCH_SECONDS | keeper | Minimum epoch age before close, default 86400, minimum 60 |
| LO_KEEPER_PERIOD_SECONDS | keeper | Minimum period age before close, default 86400, minimum 60 |
| LO_KEEPER_FROM_BLOCK | keeper | First block scanned for keeper close opt-in events, set to the deploy block |
| DATABASE_URL | app and keeper | Postgres connection; keeper job state lives there, its table is auto-created on first use, and an advisory lock enforces one keeper instance |
| LO_PAYROLL_ROUTER | keeper | Router address |
| LO_PERIOD_TOTALS | keeper | Period totals address |
| LO_ADVANCE_POOL | keeper | Advance pool address |
| LO_TOKEN | keeper | Confidential token address |
