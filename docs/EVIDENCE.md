# Evidence

Status: local evidence only. Nothing is deployed, there are no testnet transactions, no live demo and no explorer links yet. Every number below is from the local FHE mock or local test runners on 2026-12-29, after the re-audit fixes, the 2026-12-29 decision approval and the app re-audit follow-up fixes. Testnet evidence replaces this page after the approved deployment and end to end run in docs/AUDIT.md.

## Test counts, source against executed

Source counts are test cases written in the files, counted by grep for it and test declarations. Executed counts are what the runners reported. App executed exceeds source because loop cases expand at runtime: one case runs for each of the 39 contract actions and one for each role route. Every other suite executes exactly its source count.

| Suite | Source cases | Executed | Command |
|---|---:|---:|---|
| Contracts and deploy script, unit plus invariant, local FHE mock | 107 | 107 passing | `npm test` |
| App | 75 | 121 passing | `npm run test:app` |
| Keeper | 24 | 24 passing | `npm run test:keeper` |
| Leak audit and verify CLI | 12 | 12 passing | `npm run test:audit-cli` |
| Total | 218 | 264 passing | `npm run test:all` |

Contract coverage by area: token wrapper usage, credential issue and revoke, policy caps, window, reserve, tier, wraparound and agent caps, router pay, batch of 2, schedule and operator expiry, advance limit, fee, waterfall and withdraw clamp, invoice advance, ceiling, retry and settlement, sealed bid evaluation and award, auditor delegation expiry and revocation, income proof, period totals, invariants for conservation and limits, Phase 7 audit regression tests in `test/unit/AuditFixes.ts`, pre-deploy audit regression tests in `test/unit/PreDeployAuditFixes.ts` and `test/unit/DeployScript.ts`, and re-audit regression tests in `test/unit/ReAuditFixes.ts`: fee shares, epoch snapshot, invoice ceiling and retry, payer-or-keeper schedule execution, renounce with AuditorAccess blocked, ceilingSet flags, deploy preflight, read-back, AuditorAccess bytecode recording, lender withdraw and claim during a stalled epoch finalization, close epoch guard, and the mulDiv probe shape, plus decision approval tests for the approved ceiling defaults, explicit invoice ceiling default and gas wallet preflight, and chain-only probe tests for pending Privy steps, holder funding and the tBNB preflight, and IPv4-first DNS tests for the Node relayer entry points (AUDIT finding 48). Mock token capacity was checked read-only on BSC testnet on 2026-12-29, see docs/DECISIONS.md.

## Builds

- `npm run compile` compiles 13 Solidity files with solc 0.8.27, including the operator probe.
- `npm run build:app` builds the Next.js app with no env set. Screens render honest unavailable states.
- `npm run build:keeper` typechecks and builds the keeper.
- `npm run deploy:local` runs the full deploy, wiring, read-back and renounce rehearsal against the local mock and writes deployments.local.json only, including the AuditorAccess creation bytecode. deployments.json is untouched. Router keeper and both ceilings run for real locally, nothing is skipped.
- `npm run verify` reports the pre-deployment state and exits 0.
- CI runs install, compile, all four test suites, app build, keeper build, markdown link check and verify on every push to main. See .github/workflows/ci.yml.

## Measured local numbers

- Gas and HCU per function: docs/GAS.md, raw data docs/gas-local.json. Local mock only, HCU mock labeled until testnet re-measurement. Batch of 2 is 11,516,676 global HCU, advance 8,427,224, invoice advance 6,538,192, fee claim 4,324,160.
- Leak audit: docs/LEAK_AUDIT.md, fixture audit/fixtures/local-mock-run.json. Local mock only, two LEAKS rows kept.
- MAX_BATCH is 2 and MAX_BIDS is 20, measured in the mock. CSV payroll splits into batches of 2 behind one progress bar. See docs/GAS.md.

## Verified read-only facts

Zama BSC testnet infrastructure addresses in deployments.json were verified on chain 97 by read-only calls in Phase 0 and probed again for the wrapper interface on 2026-12-28. Those are Zama contracts, not Lo deployments. Details are in the Phase 0 report and contracts/LoToken.sol comments.

## What is not evidence yet

- No deployed Lo contract addresses, code hashes from chain, or transaction hashes.
- No Privy embedded wallet transaction, silent decrypt, or sponsored gas proof.
- No testnet gas, HCU, leak or end to end measurements.
- No independent audit. docs/AUDIT.md is a self-audit.
