# Architecture

Status: built and tested locally. Nothing is deployed yet. Deployment waits for Shay audit and approval, then one deployment to BSC testnet. See docs/AUDIT.md for the planned deploy sequence.

## Shape

Lo is four pieces around one confidential token:

- Contracts C1 to C10 in `contracts/`, Solidity with @fhevm/solidity 0.14.9, amounts as euint64 with 6 decimals.
- Next.js role app in `app/`, Privy email and Google embedded wallets, no wallet UI, visibility panel on every action.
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
| C5 | AdvancePool | Lender deposits, contractor advances against running totals, fee, epoch solvency totals |
| C6 | InvoiceFactoring | Encrypted invoices, payer acceptance, advance at a rate, settlement residual |
| C7 | SealedBidJobs | Encrypted ceiling and quotes, lowest quote under ceiling wins, losing bids stay encrypted |
| C8 | AuditorAccess | One per payer, ACL delegation to an accountant with expiry, per contract scope |
| C9 | IncomeProof | Encrypted yes or no against a threshold for one named verifier |
| C10 | PeriodTotals | Per payer period total, public after close and finalize |

Wiring is by constructor and owner setters. The router reads credentials through the registry, evaluates policy, quotes and confirms repayment with the pool, settles invoices through factoring and records period totals. The pool and income proof read running total handles from the router under persistent ACL grants. Only the wired router may call hooks or obtain credential transient handles.

## Money flow

1. Payer wraps test stablecoin into the confidential token and grants the router operator rights with an expiry.
2. Issuer issues the contractor credential. Payer sets encrypted policy.
3. Pay: amount, credential and policy combine in one encrypted expression. A failing payment clamps to zero with the same event. The repayment share goes to the pool first and the net leg moves only if repayment moved in full. Accounting uses transferred handles returned by the token, so an underfunded balance cannot inflate a running total.
4. Advance: limit is running total times multiplier minus outstanding, bounded by the aggregate per contractor ceiling and pool liquidity. Fee is deducted upfront. The next payment from the same payer repays first.
5. Invoice: contractor issues, payer accepts, contractor advances at the rate, payer settlement keeps the advance share in factoring and forwards the residual.
6. Public totals: period close and epoch close mark snapshot handles publicly decryptable, finalize verifies the KMS proof in a second transaction and stores plaintext totals. Line items stay encrypted.

## App

Role screens for payer, contractor, issuer, lender, accountant, verifier, public verify and a labeled demo walkthrough. Every action card shows the M13 visibility panel and, after deployment, the explorer link. The embedded wallet is the sender for every transaction because Zama binds encrypted input proofs to contract and sender. Gas path is the tBNB drip route first, Privy sponsorship only if the flag is set and testnet sponsorship is proven free. Invites use one-time hashed tokens, bind on first sign-in, and store no amounts. With no env set the app builds and renders honest unavailable states instead of placeholder numbers.

## Keeper

Reads schedule state, executes strictly before operator expiry with a 30 second margin, finalizes closed periods and epochs after public decryption is ready, retries with backoff and pre-send simulation, records idempotency keys, and stops on an env or file kill switch. It refuses chain 97 unless the approval flag is set by Shay. The keeper wallet holds only gas money.

## Evidence

- Contract, app, keeper and CLI tests run in CI on every push to main.
- docs/GAS.md and docs/gas-local.json carry local mock HCU measurements, labeled local.
- docs/LEAK_AUDIT.md carries the local mock leak table with honest LEAKS rows.
- `npm run verify` checks deployments.json against the chain. Before deployment it reports that nothing is deployed and exits 0.
- deployments.json is written only by the deploy script, incrementally, on the one approved deployment.

## Environment variables

Names only. Values live in a local .env or host settings, never in the repo. This table is enumerated from the code and matches .env.example.

| Name | Used by | Purpose |
|---|---|---|
| BSC_TESTNET_RPC_URL | deploy, keeper, app drip, verify | BSC testnet RPC endpoint |
| DEPLOYER_PRIVATE_KEY | hardhat config | Deployer key for the one approved deployment |
| LO_ALLOW_TESTNET_DEPLOY | deploy script | Approval flag, exact value set by Shay only |
| LO_MULTIPLIER | deploy script | Advance limit multiplier |
| LO_FEE_BPS | deploy script | Advance fee in basis points |
| LO_ADVANCE_RATE_BPS | deploy script | Invoice advance rate in basis points |
| LO_CEILING | deploy script | Encrypted per contractor advance ceiling, micro units |
| LO_KEEPER_ADDRESS | deploy script | Keeper address to wire at deploy time |
| LO_ISSUER_ADDRESS | deploy script | Issuer address to set at deploy time |
| NEXT_PUBLIC_PRIVY_APP_ID | app | Privy app id, public |
| PRIVY_APP_SECRET | reserved | Privy server secret for session checks, not read by code yet, host env only |
| NEXT_PUBLIC_LO_SPONSOR_GAS | app | Opt-in Privy gas sponsorship flag, default off |
| NEXT_PUBLIC_BSC_TESTNET_RPC_URL | app | Public RPC endpoint for browser reads |
| LO_SERVER_ADMIN_TOKEN | app server | Guards invite creation and listing |
| LO_INVITE_STORE_PATH | app server | File invite store path, single instance |
| LO_DRIP_ALLOW_TESTNET | app drip route | Approval flag for the tBNB drip |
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
| LO_KEEPER_SCHEDULE_IDS | keeper | Schedule ids to execute |
| LO_KEEPER_OPERATOR_EXPIRY | keeper | Per schedule operator expiry, scheduleId:unixExpiry |
| LO_KEEPER_PERIOD_PAYERS | keeper | Payers whose periods the keeper finalizes |
| LO_KEEPER_EPOCH_IDS | keeper | Epoch ids to finalize |
| LO_KEEPER_CLOSE_PERIODS | keeper | One-shot period close due flag |
| LO_KEEPER_CLOSE_EPOCH | keeper | One-shot epoch close due flag |
| LO_KEEPER_STATE_FILE | keeper | Idempotency state file path |
| LO_PAYROLL_ROUTER | keeper | Router address |
| LO_PERIOD_TOTALS | keeper | Period totals address |
| LO_ADVANCE_POOL | keeper | Advance pool address |
| LO_TOKEN | keeper | Confidential token address |
