# Evidence

Status: local evidence only. Nothing is deployed, there are no testnet transactions, no live demo and no explorer links yet. Every number below is from the local FHE mock or local test runners on 2026-12-28. Testnet evidence replaces this page after the approved deployment and end to end run in docs/AUDIT.md.

## Test counts, source against executed

Source counts are test cases written in the files. Executed counts are what the runners reported. App executed exceeds source because loop and table cases expand at runtime.

| Suite | Source cases | Executed | Command |
|---|---:|---:|---|
| Contracts, unit plus invariant, local FHE mock | 58 | 58 passing | `npm test` |
| App | 22 | 30 passing | `npm run test:app` |
| Keeper | 18 | 18 passing | `npm run test:keeper` |
| Leak audit and verify CLI | 12 | 12 passing | `npm run test:audit-cli` |
| Total | 110 | 118 passing | `npm run test:all` |

Contract coverage by area: token wrapper usage, credential issue and revoke, policy caps, window, reserve, tier, wraparound and agent caps, router pay, batch, schedule and operator expiry, advance limit, fee, waterfall and withdraw clamp, invoice advance and settlement, sealed bid evaluation and award, auditor delegation expiry and revocation, income proof, period totals, invariants for conservation and limits, and Phase 7 audit regression tests in `test/unit/AuditFixes.ts`.

## Builds

- `npm run compile` compiles 11 Solidity files with solc 0.8.27.
- `npm run build:app` builds the Next.js app with no env set. Screens render honest unavailable states.
- `npm run build:keeper` typechecks and builds the keeper.
- `npm run deploy:local` runs the full deploy and wiring sequence against the local mock and writes deployments.local.json only. deployments.json is untouched.
- `npm run verify` reports the pre-deployment state and exits 0.
- CI runs install, compile, all four test suites, app build, keeper build, markdown link check and verify on every push to main. See .github/workflows/ci.yml.

## Measured local numbers

- Gas and HCU per function: docs/GAS.md, raw data docs/gas-local.json. Local mock only.
- Leak audit: docs/LEAK_AUDIT.md, fixture audit/fixtures/local-mock-run.json. Local mock only, two LEAKS rows kept.
- MAX_BATCH is 2 and MAX_BIDS is 20, measured in the mock. See docs/GAS.md.

## Verified read-only facts

Zama BSC testnet infrastructure addresses in deployments.json were verified on chain 97 by read-only calls in Phase 0 and probed again for the wrapper interface on 2026-12-28. Those are Zama contracts, not Lo deployments. Details are in the Phase 0 report and contracts/LoToken.sol comments.

## What is not evidence yet

- No deployed Lo contract addresses, code hashes from chain, or transaction hashes.
- No Privy embedded wallet transaction, silent decrypt, or sponsored gas proof.
- No testnet gas, HCU, leak or end to end measurements.
- No independent audit. docs/AUDIT.md is a self-audit.
