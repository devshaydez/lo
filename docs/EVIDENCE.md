# Evidence

Status: local evidence, the completed staged probe, and the product deployment on BSC testnet. All 8 probe steps passed, chain steps 3 to 8 on 2026-12-29 and Privy steps 1 and 2 on 2026-12-31. Product contracts deployed 2026-12-31 with read-back and verify passing; end to end run and required renounce pending. The app is live at https://private-lo.vercel.app (also https://lo-live.vercel.app). Every number below is from the local FHE mock or local test runners on 2026-12-29, after the re-audit fixes, the 2026-12-29 decision approval and the app re-audit follow-up fixes. Testnet evidence replaces this page after the approved deployment and end to end run in docs/AUDIT.md.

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
- `npm run verify` checks deployments.json against BSC testnet: chain, code hashes and recorded transactions all passed after the 2026-12-31 deploy.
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

The probe record file stays local and is gitignored. The probe is complete: all 8 steps passed, and the full deploy followed on 2026-12-31.

## Verified read-only facts

Zama BSC testnet infrastructure addresses in deployments.json were verified on chain 97 by read-only calls in Phase 0 and probed again for the wrapper interface on 2026-12-28. Those are Zama contracts, not Lo deployments. Details are in the Phase 0 report and contracts/LoToken.sol comments.

## Deployed on BSC testnet, 2026-12-31

Lo product contracts deployed once on BSC testnet chain 97 on 2026-12-31 with Shay approval. Deploy stage read-back passed with no failures or warnings, and `npm run verify` against the chain passed every check (chain, code hashes, recorded transactions). Parameters: multiplier 2, advance fee 500 bps, invoice advance rate 8000 bps, pool and invoice ceilings 1,000,000 test USDT per contractor each. Deployer 0x7231ddb33da1edbf5e722ea9df032fbafad89956. End to end run pending. Renounce pending and required after the end to end run passes; until then the owner is trusted. AuditorAccess never renounces.

| Contract | Address |
|---|---|
| Token (Zama cUSDCMock) | [0xbD875FBC6048461f703691793049Da082CeF9e78](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| CredentialRegistry | [0x17696a384860e1df282432353e0ab9cc989dfe22](https://testnet.bscscan.com/address/0x17696a384860e1df282432353e0ab9cc989dfe22) |
| SpendPolicy | [0x69b26ba4e611a4d461c1ef42f4ad5430e39ce223](https://testnet.bscscan.com/address/0x69b26ba4e611a4d461c1ef42f4ad5430e39ce223) |
| PayrollRouter | [0x3040aca844e64c7ea77d55a28e0a8988983e05ab](https://testnet.bscscan.com/address/0x3040aca844e64c7ea77d55a28e0a8988983e05ab) |
| AdvancePool | [0xf748188ba071845db2778be0f339cb1eaa64596b](https://testnet.bscscan.com/address/0xf748188ba071845db2778be0f339cb1eaa64596b) |
| InvoiceFactoring | [0xc958d4f9cd06ed9f74b48481705ad26962361626](https://testnet.bscscan.com/address/0xc958d4f9cd06ed9f74b48481705ad26962361626) |
| PeriodTotals | [0x2ef5b9d4219209c5453bb8ce5346e161a26bb4ff](https://testnet.bscscan.com/address/0x2ef5b9d4219209c5453bb8ce5346e161a26bb4ff) |
| IncomeProof | [0x70fbf1ca99fd02727da596ba0274d5dbc8036169](https://testnet.bscscan.com/address/0x70fbf1ca99fd02727da596ba0274d5dbc8036169) |
| SealedBidJobs | [0x42d6e6e8c57d18978e3cdbf658de7a024625aafd](https://testnet.bscscan.com/address/0x42d6e6e8c57d18978e3cdbf658de7a024625aafd) |
| AuditorAccess (demo payer) | [0x1f82c495a9cbf1a4a02eb2cb1f3b89a6e8dfb972](https://testnet.bscscan.com/address/0x1f82c495a9cbf1a4a02eb2cb1f3b89a6e8dfb972) |
| Keeper | [0x443c34E2A77F7DB3930b1A7645dd4B91Ea7282Be](https://testnet.bscscan.com/address/0x443c34E2A77F7DB3930b1A7645dd4B91Ea7282Be) |
| Issuer | [0x9a156Dbe1793baf71D256a8804Ebd8291b4f8191](https://testnet.bscscan.com/address/0x9a156Dbe1793baf71D256a8804Ebd8291b4f8191) |

Deploy and wire transactions, 28 total, each receipt confirmed before the step was recorded:

| Step | Transaction |
|---|---|
| deploy:credentialRegistry | [0x1d3c76cab9afd5712635ea30990ada32df6699760b7245f54900abf8273b278f](https://testnet.bscscan.com/tx/0x1d3c76cab9afd5712635ea30990ada32df6699760b7245f54900abf8273b278f) |
| deploy:spendPolicy | [0x0c61f6eb692baad76a86e754a884733c8f99a244b7ad6675d42987f28e135ba8](https://testnet.bscscan.com/tx/0x0c61f6eb692baad76a86e754a884733c8f99a244b7ad6675d42987f28e135ba8) |
| deploy:payrollRouter | [0xeb39fab04558a38a583cd33075450313315dd95ce5b2e41aebea511a7752db8a](https://testnet.bscscan.com/tx/0xeb39fab04558a38a583cd33075450313315dd95ce5b2e41aebea511a7752db8a) |
| deploy:advancePool | [0x53893c5ba64a8c349a79798c5012412df78aefc4f24f104ba0616ab7c0fe3a21](https://testnet.bscscan.com/tx/0x53893c5ba64a8c349a79798c5012412df78aefc4f24f104ba0616ab7c0fe3a21) |
| deploy:invoiceFactoring | [0xde067d2f0c000190f4f03ad9eed309c2aa0725e0c3d258c3c963667f8e844c19](https://testnet.bscscan.com/tx/0xde067d2f0c000190f4f03ad9eed309c2aa0725e0c3d258c3c963667f8e844c19) |
| deploy:periodTotals | [0x8fc93e59ac756a5699c724cb7c0f60d266c9d72fb9f6aa2bb542b3196957f4fe](https://testnet.bscscan.com/tx/0x8fc93e59ac756a5699c724cb7c0f60d266c9d72fb9f6aa2bb542b3196957f4fe) |
| deploy:incomeProof | [0x96b66997307d1adf5ce8f381a6122b08745d6ab65656f4de3412b8545dec4bf3](https://testnet.bscscan.com/tx/0x96b66997307d1adf5ce8f381a6122b08745d6ab65656f4de3412b8545dec4bf3) |
| deploy:sealedBidJobs | [0x9d2ef2ce90f73320d43330048ad628ba0e28b9011b2a81a60af5f806cb15cef0](https://testnet.bscscan.com/tx/0x9d2ef2ce90f73320d43330048ad628ba0e28b9011b2a81a60af5f806cb15cef0) |
| deploy:auditorAccess | [0x60c061b1ff8a70a741c9d65f754d91fdf0fdf52cfead0c2e41af9815fb53fbc9](https://testnet.bscscan.com/tx/0x60c061b1ff8a70a741c9d65f754d91fdf0fdf52cfead0c2e41af9815fb53fbc9) |
| wire:registry-router | [0x8e273406bd14bc02fca7f641c3ce9aca0fdbeffff2a1be75d9b16ce0e4b11c03](https://testnet.bscscan.com/tx/0x8e273406bd14bc02fca7f641c3ce9aca0fdbeffff2a1be75d9b16ce0e4b11c03) |
| wire:policy-router | [0xf31b34cc710d43fdf1ac963905c351ee92e4051ed8180be37ef53cfc1a8df402](https://testnet.bscscan.com/tx/0xf31b34cc710d43fdf1ac963905c351ee92e4051ed8180be37ef53cfc1a8df402) |
| wire:pool-router | [0xd1ef35d004a6eab58720b821180e94747966c6ded2432df61874736139dc6321](https://testnet.bscscan.com/tx/0xd1ef35d004a6eab58720b821180e94747966c6ded2432df61874736139dc6321) |
| wire:factoring-router | [0xa88960d856b212cd9a44ec7500192c1555cc7ec8062ba6e8bc6c1f9771d3d69f](https://testnet.bscscan.com/tx/0xa88960d856b212cd9a44ec7500192c1555cc7ec8062ba6e8bc6c1f9771d3d69f) |
| wire:period-router | [0x2123b6fe67fad5ff6b63e610c7e404381a6dfe8d0c2d098e6ea0481aabcfbcc9](https://testnet.bscscan.com/tx/0x2123b6fe67fad5ff6b63e610c7e404381a6dfe8d0c2d098e6ea0481aabcfbcc9) |
| wire:router-pool | [0xfc62a5f306d59cdb8fe8c5bdbaa0a4944f036f7270add06578e0c40ba76c195a](https://testnet.bscscan.com/tx/0xfc62a5f306d59cdb8fe8c5bdbaa0a4944f036f7270add06578e0c40ba76c195a) |
| wire:router-factoring | [0x0deed53903273d3fba667bd1c4991a34245814585f947834203d63d7df440568](https://testnet.bscscan.com/tx/0x0deed53903273d3fba667bd1c4991a34245814585f947834203d63d7df440568) |
| wire:router-period | [0xd50a2122ad58f406b416edee9777ca82e5165973eff5253404d84b4e6a5fa8e8](https://testnet.bscscan.com/tx/0xd50a2122ad58f406b416edee9777ca82e5165973eff5253404d84b4e6a5fa8e8) |
| wire:router-income-proof | [0x08d83bd45232de714f5be701af086e9252093905fdacff36d581f82c2a19fd1a](https://testnet.bscscan.com/tx/0x08d83bd45232de714f5be701af086e9252093905fdacff36d581f82c2a19fd1a) |
| wire:router-auditor | [0xd36beb32bc72f7bcc46143b6d26a7ad51ee6a93f7d0d9cdd192c78d80ceb9113](https://testnet.bscscan.com/tx/0xd36beb32bc72f7bcc46143b6d26a7ad51ee6a93f7d0d9cdd192c78d80ceb9113) |
| wire:policy-auditor | [0x4f8e8df54d97347c119177d170944eb858def38b7c64cfd79c22f93734c84c53](https://testnet.bscscan.com/tx/0x4f8e8df54d97347c119177d170944eb858def38b7c64cfd79c22f93734c84c53) |
| wire:period-auditor | [0xba1165e53512d4652acd34d87d25475799fd41104cd3f2b235605abe986fc9f5](https://testnet.bscscan.com/tx/0xba1165e53512d4652acd34d87d25475799fd41104cd3f2b235605abe986fc9f5) |
| wire:period-keeper-opt-in | [0x1122244a7a081203aaed8d0aa0678a07b32bfcfd5b1bc3a0fb8a4ecece650104](https://testnet.bscscan.com/tx/0x1122244a7a081203aaed8d0aa0678a07b32bfcfd5b1bc3a0fb8a4ecece650104) |
| wire:pool-keeper | [0x54cd4e807c9387288cc896cc5ae5ebebc656dd6c8fb699a393f1a4a1bd106aa7](https://testnet.bscscan.com/tx/0x54cd4e807c9387288cc896cc5ae5ebebc656dd6c8fb699a393f1a4a1bd106aa7) |
| wire:period-keeper | [0xf897a1633550d88ea8f69d3d9570db0f20a463e53226310ff7eb5ce1ca359123](https://testnet.bscscan.com/tx/0xf897a1633550d88ea8f69d3d9570db0f20a463e53226310ff7eb5ce1ca359123) |
| wire:router-keeper | [0x41345e36f167ffbb23d9f4b26c99aba48a58e6da1ff782d167bd38f2b193a8b7](https://testnet.bscscan.com/tx/0x41345e36f167ffbb23d9f4b26c99aba48a58e6da1ff782d167bd38f2b193a8b7) |
| wire:issuer | [0xd85fe68ee6eef163e5449fa184ae9b1913f2b7ca2f0418caf1e2217663119e84](https://testnet.bscscan.com/tx/0xd85fe68ee6eef163e5449fa184ae9b1913f2b7ca2f0418caf1e2217663119e84) |
| wire:pool-ceiling | [0x7cd0cc6ab4d887de58acdaf688f6c21a6e9a19387fe7fd2eeb038a82c9e30e10](https://testnet.bscscan.com/tx/0x7cd0cc6ab4d887de58acdaf688f6c21a6e9a19387fe7fd2eeb038a82c9e30e10) |
| wire:invoice-ceiling | [0x0293acd9ff4e00f73c35929568bbd1e873e8edad69b91f2a9dbb376d7399fbfb](https://testnet.bscscan.com/tx/0x0293acd9ff4e00f73c35929568bbd1e873e8edad69b91f2a9dbb376d7399fbfb) |

## What is not evidence yet

- No deployed Lo product contract addresses or code hashes from chain. Probe contract addresses above are the only Lo testnet deployments.
- No transaction sent from a Privy embedded wallet yet, and no silent decrypt or sponsored gas proof. Sign-in, wallet creation and the drip to that wallet are proven above.
- No testnet gas, HCU, leak or end to end measurements.
- No independent audit. docs/AUDIT.md is a self-audit.
