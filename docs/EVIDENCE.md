# Evidence

Status: local evidence plus the completed staged probe on BSC testnet. All 8 probe steps passed, chain steps 3 to 8 on 2026-12-29 and Privy steps 1 and 2 on 2026-12-31. The app preview is live at https://private-lo.vercel.app (also https://lo-live.vercel.app) for sign-in; the Lo product contracts are not deployed yet, so there is no working end to end demo yet, and the only Lo testnet transactions are the probe steps below. Every number below is from the local FHE mock or local test runners on 2026-12-29, after the re-audit fixes, the 2026-12-29 decision approval and the app re-audit follow-up fixes. Testnet evidence replaces this page after the approved deployment and end to end run in docs/AUDIT.md.

## Test counts, source against executed

Source counts are test cases written in the files, counted by grep for it and test declarations. Executed counts are what the runners reported. App executed exceeds source because loop cases expand at runtime: one case runs for each of the 39 contract actions and one for each role route. Every other suite executes exactly its source count.

| Suite | Source cases | Executed | Command |
|---|---:|---:|---|
| Contracts and deploy script, unit plus invariant, local FHE mock | 111 | 111 passing | `npm test` |
| App | 77 | 123 passing | `npm run test:app` |
| Keeper | 31 | 31 passing | `npm run test:keeper` |
| Leak audit and verify CLI | 12 | 12 passing | `npm run test:audit-cli` |
| Total | 231 | 277 passing | `npm run test:all` |

Contract coverage by area: token wrapper usage, credential issue and revoke, policy caps, window, reserve, tier, wraparound and agent caps, router pay, batch of 2, schedule and operator expiry, advance limit, fee, waterfall and withdraw clamp, invoice advance, ceiling, retry and settlement, sealed bid evaluation and award, auditor delegation expiry and revocation, income proof, period totals, invariants for conservation and limits, Phase 7 audit regression tests in `test/unit/AuditFixes.ts`, pre-deploy audit regression tests in `test/unit/PreDeployAuditFixes.ts` and `test/unit/DeployScript.ts`, and re-audit regression tests in `test/unit/ReAuditFixes.ts`: fee shares, epoch snapshot, invoice ceiling and retry, payer-or-keeper schedule execution, renounce with AuditorAccess blocked, ceilingSet flags, deploy preflight, read-back, AuditorAccess bytecode recording, lender withdraw and claim during a stalled epoch finalization, close epoch guard, and the mulDiv probe shape, plus decision approval tests for the approved ceiling defaults, explicit invoice ceiling default and gas wallet preflight, and chain-only probe tests for pending Privy steps, holder funding and the tBNB preflight, IPv4-first DNS tests for the Node relayer entry points (AUDIT finding 48), and ClearValue normalization tests in the app and probe suites (AUDIT finding 49), and explicit script exit tests for the probe and deploy entry points (AUDIT finding 50), and keeper discovery, on-chain age close, opt-in and Postgres store tests (AUDIT findings 51 to 55). Mock token capacity was checked read-only on BSC testnet on 2026-12-29, see docs/DECISIONS.md.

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

## Staged probe on BSC testnet, completed 2026-12-31

All 8 steps passed on BSC testnet chain 97. Chain steps 3 to 8 ran in chain-only mode and passed on 2026-12-29. The Privy app Lo (app ID cmybirgju006p0gjsdmkcuhu7, email and Google login, embedded wallets created on login) was created on 2026-12-31, the app preview went live at https://private-lo.vercel.app with the account address shown in the header after sign-in (commit 48b2dc4), Shay signed in and the embedded wallet was created, the drip funded it, and a full probe rerun without chain-only mode passed all 8 steps. Probe contracts, not product contracts:

```text
loProbe: 0xbccab2c257832ed9667b78e4a46950a1050ffba0

loOperatorProbe: 0x8e05ef41f0e9d90a963068690b4273838342ab18

probeAuditorAccess: 0x1c8578c34a3ebbdab3135b9fc3e59d40b72a09d1

holder: 0x7231ddb33da1edbf5e722ea9df032fbafad89956

privyWallet: 0x6ad604f4930b4a50048e543F0955d387cF927518
```

Per step, from the probe record:

- privy-sign-in-wallet: passed 2026-12-31. Shay signed in through the live preview and Privy created the embedded wallet 0x6ad604f4930b4a50048e543F0955d387cF927518, confirmed in the probe record.
- drip: passed 2026-12-31. Drip of 0.002 tBNB (2000000000000000 wei) confirmed to the Privy wallet. Transaction `0x4fecb830a9ce9a25431279018fab0430425abb0ff57c200e9796b13666bacb73`.

- encrypt-values-accepted: passed. SDK encryptValues input of 12345 accepted by LoProbe, total handle set. Transaction `0x29834f4ae36fde20dfe9b0fc338a17f5f1871317ec28ceaf2480f91b77998515`.
- operator-handle-usable: passed. The holder auto-funded by mint, approve and wrap of 100000 micro units of test money, then LoOperatorProbe as operator called confidentialTransferFrom on cUSDCMock for 1000 micro units and FHE.added the returned transferred handle in the same transaction. Recorded transactions: `0x17f7b28439feced2f6f65ce8381da0801613cd8218d21e5411b238851078afbc`, `0x76ee6783a11a469acfb57d2867618eee7a2caa87bde787f2c2b35d61bb536026`, `0xf61f8d1e3f7572b0f9c4540e68e2428460d21eda2dcd50d308f8cb7fcbb9d709`, `0x0b1a90d82575c90c55d4b3b413ba8727ea3b88604b949fec499a1af1205cf363`, `0x77717cc0415f9c7008aba5b617bd14393db43dfc01b86fcf77047ef04d07f4bb`.
- fhe-muldiv: passed. FHE.mulDiv in the AdvancePool fee settlement shape, encrypted position 2000000 times plaintext chunk 10000000000 over divisor 1000000000000, user decrypted to the expected 20000. Transaction `0x7668635d1e7fec4e075f58a1188a7044b6f363a2bb75682c38323d41a3da9e9b`. An earlier run of this step failed reading the ClearValue result shape, fixed in AUDIT finding 49.
- operator-expiry-boundary: passed on retry. The first attempt was inconclusive: the block landed 1 second past expiry and the operator was invalid there. The retry landed in the block at the exact expiry second 1798540185 and isOperator returned true. Conclusion: the deployed cUSDCMock treats timestamp == until as still valid. Lo checks isOperator before every transferFrom and executes strictly before expiry regardless, so Lo behaviour does not depend on the boundary second. Transaction `0x1516690937f8dc08e654f33bcc2b293791cb4f1b1c0deb387aea30e5ea007c0c`.
- user-decrypt: passed. Both probe totals user decrypted to the amounts sent, LoProbe 12345 and LoOperatorProbe 1000.
- delegate-and-revoke: passed. AuditorAccess probe contract deployed, delegate set the expiry and revoke cleared it, both read back on chain. Transactions `0xedcc2e24b8dca94044c76d44189cd05814ed5023d44a5d5600f43aac6f9107b8` and `0xe83b522da87ecac33245d7d0c2a538211421b425471e9e04b744302f9aece615`.

The probe record file stays local and is gitignored. The probe is complete: all 8 steps passed, so the next staged step is the full deploy with read-back, then end to end, verify and the required renounce.

## Verified read-only facts

Zama BSC testnet infrastructure addresses in deployments.json were verified on chain 97 by read-only calls in Phase 0 and probed again for the wrapper interface on 2026-12-28. Those are Zama contracts, not Lo deployments. Details are in the Phase 0 report and contracts/LoToken.sol comments.

## What is not evidence yet

- No deployed Lo product contract addresses or code hashes from chain. Probe contract addresses above are the only Lo testnet deployments.
- No transaction sent from a Privy embedded wallet yet, and no silent decrypt or sponsored gas proof. Sign-in, wallet creation and the drip to that wallet are proven above.
- No testnet gas, HCU, leak or end to end measurements.
- No independent audit. docs/AUDIT.md is a self-audit.
