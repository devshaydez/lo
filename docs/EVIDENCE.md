# Evidence

Status: local evidence, the completed staged probe, and the product deployment on BSC testnet. All 8 probe steps passed, chain steps 3 to 8 on 2026-12-29 and Privy steps 1 and 2 on 2026-12-31. Product contracts deployed 2026-12-31 with read-back and verify passing, and the end to end run passed all 18 steps on 2026-12-31. Required renounce pending. The app is live at https://private-lo.vercel.app (also https://lo-live.vercel.app). Local numbers are from the local FHE mock or local test runners on 2026-12-29, after the re-audit fixes, the 2026-12-29 decision approval and the app re-audit follow-up fixes, and stay labeled local. Deployment and end to end testnet evidence are recorded below.

## Test counts, source against executed

Source counts are test cases written in the files, counted by grep for it and test declarations. Executed counts are what the runners reported. App executed exceeds source because loop cases expand at runtime: one case runs for each of the 39 contract actions and one for each role route. Every other suite executes exactly its source count.

| Suite | Source cases | Executed | Command |
|---|---:|---:|---|
| Contracts and deploy script, unit plus invariant, local FHE mock | 111 | 111 passing | `npm test` |
| App | 91 | 137 passing | `npm run test:app` |
| Keeper | 33 | 33 passing | `npm run test:keeper` |
| Leak audit and verify CLI | 12 | 12 passing | `npm run test:audit-cli` |
| Total | 247 | 293 passing | `npm run test:all` |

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

Lo product contracts deployed once on BSC testnet chain 97 on 2026-12-31 with Shay approval. Deploy stage read-back passed with no failures or warnings, and `npm run verify` against the chain passed every check (chain, code hashes, recorded transactions). Parameters: multiplier 2, advance fee 500 bps, invoice advance rate 8000 bps, pool and invoice ceilings 1,000,000 test USDT per contractor each. Deployer 0x7231ddb33da1edbf5e722ea9df032fbafad89956. End to end run passed all 18 steps on 2026-12-31, recorded below. Renounce pending and required after the end to end run passes; until then the owner is trusted. AuditorAccess never renounces.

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

## End to end run on BSC testnet, completed 2026-12-31

All 18 of 18 steps passed on BSC testnet chain 97 on 2026-12-31, against the product contracts above, with 76 recorded transactions. Amounts below are test USDT, decrypted by the role that owns each figure. The run record file stays local and is gitignored; every transaction hash from it is listed here, grouped by step. Two checks were simulation only and sent no transaction: the stranger schedule execution and the deposit during epoch finalization. Sealed bid evaluate and award were not part of this run and were proven separately the same day, see the sealed bid live proof below. The app drip route was not tested, as the fresh wallet step states.

Role wallets:

```text
payer: 0x7231DdB33DA1eDbF5E722EA9DF032FBAfad89956

keeper: 0x443c34E2A77F7DB3930b1A7645dd4B91Ea7282Be

issuer: 0x9a156Dbe1793baf71D256a8804Ebd8291b4f8191

contractor: 0x4ebE947d65a8734Ca64fF6776dc2760A5d8e22cC

contractor2: 0x6E448C1BD78e5c5891b3DcAcD6E4222Cfb66D17f

lender: 0xdd8E2A45Af149B6FcF54C10c7a4745e56EA96dE9

auditor: 0x2d08BF919D37155403A1e115F8791b1E40FB546E

verifier: 0xd3638e63A32D3409ABcCf1f5F0AF8EF86A9EE444

freshWallet: 0xD9cD5e8D739443cde0C3693e2fA8C457252b7b4b
```

### Step 1: preflight-and-gas, passed

Wiring read back. Baselines decrypted: payer balance 0.1 test USDT, period 0 total 0, pool liquidity 0. Role wallets funded with tBNB, keeper period close opt-in true. Multiplier 2, advance fee 500 bps, invoice advance rate 8000 bps.

| Transaction | Hash |
|---|---|
| gas-topup:contractor:1 | [0xa84285eb7719e6b6aaa1937e8e45dc6aeb5c2cf6a1dba3d8effe690e0b3dca26](https://testnet.bscscan.com/tx/0xa84285eb7719e6b6aaa1937e8e45dc6aeb5c2cf6a1dba3d8effe690e0b3dca26) |
| gas-topup:contractor2:1 | [0x9e55793c5aacc6eec78641979e7f50776e338b3d56dc54d72ea913a284adaf68](https://testnet.bscscan.com/tx/0x9e55793c5aacc6eec78641979e7f50776e338b3d56dc54d72ea913a284adaf68) |
| gas-topup:lender:1 | [0x4407e002ae5e43cd6b8ce67401acfd9195809edd4143474947aea20ae952fef9](https://testnet.bscscan.com/tx/0x4407e002ae5e43cd6b8ce67401acfd9195809edd4143474947aea20ae952fef9) |
| gas-topup:auditor:1 | [0xc01cd066b21975b4b126eb3ab872647ce9a41eaed6022a5ad42a22ba5b6756d7](https://testnet.bscscan.com/tx/0xc01cd066b21975b4b126eb3ab872647ce9a41eaed6022a5ad42a22ba5b6756d7) |
| gas-topup:verifier:1 | [0x0257ee10475cbd2c2ba744f468d34ef14b4811b5ff6f6dcdf2ee30ac3bc3e3fc](https://testnet.bscscan.com/tx/0x0257ee10475cbd2c2ba744f468d34ef14b4811b5ff6f6dcdf2ee30ac3bc3e3fc) |

### Step 2: fund, passed

Payer wrapped 20,000 test USDT and lender wrapped 10,000. Decrypted balances: payer 20,000.1, lender 10,000.

| Transaction | Hash |
|---|---|
| fund:payer-mint | [0xb7a1818be46e3462b8d1e80a20df844b93400e500f10deebd19155bc3f75c774](https://testnet.bscscan.com/tx/0xb7a1818be46e3462b8d1e80a20df844b93400e500f10deebd19155bc3f75c774) |
| fund:payer-approve | [0xb00c6a02f5bbc9b1ab2fe87b89197a25fb22e1671702ff06467ab2d269e58ff4](https://testnet.bscscan.com/tx/0xb00c6a02f5bbc9b1ab2fe87b89197a25fb22e1671702ff06467ab2d269e58ff4) |
| fund:payer-wrap | [0xa6711177b58d9eea3136dad222517292fe1048d217460458e6bc7ab2683cd0c3](https://testnet.bscscan.com/tx/0xa6711177b58d9eea3136dad222517292fe1048d217460458e6bc7ab2683cd0c3) |
| fund:lender-mint | [0x58d8b89dda56f78b6a0b08148ae61cdfc68fa33c78de47027c6ecac9362936db](https://testnet.bscscan.com/tx/0x58d8b89dda56f78b6a0b08148ae61cdfc68fa33c78de47027c6ecac9362936db) |
| fund:lender-approve | [0x4c5aabfa408a95c3a765c7245d3b89e6917051a8cea5b02c5bfa87f0acc17795](https://testnet.bscscan.com/tx/0x4c5aabfa408a95c3a765c7245d3b89e6917051a8cea5b02c5bfa87f0acc17795) |
| fund:lender-wrap | [0x2e037c26850343149b61e9e53e66c770630377140b5ea22e6e617c2eb45dee29](https://testnet.bscscan.com/tx/0x2e037c26850343149b61e9e53e66c770630377140b5ea22e6e617c2eb45dee29) |

### Step 3: operator-grants, passed

Operator grants for 7 days: payer to router and factoring, lender to pool and factoring. No contractor grant, because the contracts never move contractor funds.

| Transaction | Hash |
|---|---|
| operator:payer-router:1799326747 | [0xd52646a5859d29e8aa8b53918019c87b87dd901e20b4b231688418d9197d92d7](https://testnet.bscscan.com/tx/0xd52646a5859d29e8aa8b53918019c87b87dd901e20b4b231688418d9197d92d7) |
| operator:payer-factoring:1799326747 | [0xc76275ee970a4d4f985ef152c03e40f61cb25be4675f8862695319d151cd2bb5](https://testnet.bscscan.com/tx/0xc76275ee970a4d4f985ef152c03e40f61cb25be4675f8862695319d151cd2bb5) |
| operator:lender-pool:1799326747 | [0x7926e422f190d590ee8ef0cd33e806e39253aff4137096c86de21da62c74eb5f](https://testnet.bscscan.com/tx/0x7926e422f190d590ee8ef0cd33e806e39253aff4137096c86de21da62c74eb5f) |
| operator:lender-factoring:1799326747 | [0x486e670956c0ed3e7f459466470ecf088a6e27e06afd24ff22056b2ad0b6845b](https://testnet.bscscan.com/tx/0x486e670956c0ed3e7f459466470ecf088a6e27e06afd24ff22056b2ad0b6845b) |

### Step 4: spend-policy, passed

Policy set: 5,000 test USDT per payment cap, decrypted back as set, credential required at tier 1, 30 day window.

| Transaction | Hash |
|---|---|
| policy:set | [0xb14512650121d476630460c1603fc777d6d34227fbde518951bdca106cd15060](https://testnet.bscscan.com/tx/0xb14512650121d476630460c1603fc777d6d34227fbde518951bdca106cd15060) |

### Step 5: credentials, passed

Issuer credentialed both contractors and the fresh wallet, approved tier 2. Contractor decrypted own flag true and tier 2.

| Transaction | Hash |
|---|---|
| credential:contractor | [0xbd09f29279d421610de53938edcb6bff5062967834a74e393520c5532bb76819](https://testnet.bscscan.com/tx/0xbd09f29279d421610de53938edcb6bff5062967834a74e393520c5532bb76819) |
| credential:contractor2 | [0x6de5200497c483d1e18472f1d2d46cae885d6ac2a2c5071afa0c90c22b989e67](https://testnet.bscscan.com/tx/0x6de5200497c483d1e18472f1d2d46cae885d6ac2a2c5071afa0c90c22b989e67) |
| credential:freshWallet | [0x5be4f4eca52f4256e80758d27ef64f9a53c84dfff8592a0e7151e147ba1ef0f1](https://testnet.bscscan.com/tx/0x5be4f4eca52f4256e80758d27ef64f9a53c84dfff8592a0e7151e147ba1ef0f1) |

### Step 6: single-pay, passed

Paid 2,000 test USDT. Contractor balance decrypted 0 to 2,000, running total 2,000.

| Transaction | Hash |
|---|---|
| pay:single | [0x59273bc29ed6f530ed261c038092ea3c56a1e82951a58fbed57683f4fc18b4bd](https://testnet.bscscan.com/tx/0x59273bc29ed6f530ed261c038092ea3c56a1e82951a58fbed57683f4fc18b4bd) |

### Step 7: batch-pay, passed

Batch of 2 paid 1,000 and 500 test USDT. Balances decrypted: contractor 3,000, contractor2 500.

| Transaction | Hash |
|---|---|
| pay:batch | [0x4f1050e6ed39fde3aab475808e57ef34fd259c50f62c91bc45574a4eca9c08b6](https://testnet.bscscan.com/tx/0x4f1050e6ed39fde3aab475808e57ef34fd259c50f62c91bc45574a4eca9c08b6) |

### Step 8: advance, passed

Lender deposited 5,000 test USDT, position decrypted 5,000. Contractor advanced 1,500 gross, fee 75 at 500 bps, net 1,425 landed, balance 3,000 to 4,425, outstanding decrypted 1,500.

| Transaction | Hash |
|---|---|
| gas-topup:lender:2 | [0xf5e4cbc9b5b2f759808d676ad9effdc0b7645dfa847b2037678a52276c2aaca0](https://testnet.bscscan.com/tx/0xf5e4cbc9b5b2f759808d676ad9effdc0b7645dfa847b2037678a52276c2aaca0) |
| pool:lender-deposit | [0x629314b2dcccf7147c264235572ddeb1cca4fa7aed610fcdfeadc9899c1b27ac](https://testnet.bscscan.com/tx/0x629314b2dcccf7147c264235572ddeb1cca4fa7aed610fcdfeadc9899c1b27ac) |
| pool:request-advance | [0x6325a9a0ba0aa8b853c91c013ba0026e3fcb6c204178fa778880b6b9492c3396](https://testnet.bscscan.com/tx/0x6325a9a0ba0aa8b853c91c013ba0026e3fcb6c204178fa778880b6b9492c3396) |

### Step 9: repayment-waterfall, passed

Payer paid 2,000 gross. Repayment leg 1,500 went to the pool, contractor net 500, balance 4,425 to 4,925, outstanding decrypted to zero, pool liquidity decrypted 5,075.

| Transaction | Hash |
|---|---|
| pay:waterfall | [0x4a5bd02fc4d523dd1a859d0db6f7b178ea27ec9eaa947ed8181c63fdeece7916](https://testnet.bscscan.com/tx/0x4a5bd02fc4d523dd1a859d0db6f7b178ea27ec9eaa947ed8181c63fdeece7916) |

### Step 10: invoice, passed

Invoice 0, face 1,000 test USDT. Advance 800 at 8000 bps landed, payer paid 1,000 through the router, residual 200 reached the contractor, outstanding decrypted to zero, both parties closed, status Settled.

| Transaction | Hash |
|---|---|
| gas-topup:lender:3 | [0x911fe13392b90531c3364aceebf0ec2b5bbbaabb4e0b5a37916606b5fedc6217](https://testnet.bscscan.com/tx/0x911fe13392b90531c3364aceebf0ec2b5bbbaabb4e0b5a37916606b5fedc6217) |
| gas-topup:contractor:2 | [0x272a119a45d8c3d8d6a10ac5360512c11b2ee826357dab09d005bf9f5f8333ae](https://testnet.bscscan.com/tx/0x272a119a45d8c3d8d6a10ac5360512c11b2ee826357dab09d005bf9f5f8333ae) |
| factoring:lender-deposit | [0x1e924e32a377b59761e158e2af0f8d11dee28bac3e28427ad1093265b206a3d8](https://testnet.bscscan.com/tx/0x1e924e32a377b59761e158e2af0f8d11dee28bac3e28427ad1093265b206a3d8) |
| invoice:issue | [0x504deec7e4aae16e1aaf82c5c29e0932bb384f68cec67222ef45c04b9b02be68](https://testnet.bscscan.com/tx/0x504deec7e4aae16e1aaf82c5c29e0932bb384f68cec67222ef45c04b9b02be68) |
| invoice:accept | [0xe474a1a7bbc565c485040589d844473200e2d7f55f5a8a03de8e43c57017f513](https://testnet.bscscan.com/tx/0xe474a1a7bbc565c485040589d844473200e2d7f55f5a8a03de8e43c57017f513) |
| invoice:advance | [0xf7985ab0bf44a2b120f6fc035932db93a9ae6b343ac5c8e75a77c25bc75fce2e](https://testnet.bscscan.com/tx/0xf7985ab0bf44a2b120f6fc035932db93a9ae6b343ac5c8e75a77c25bc75fce2e) |
| invoice:pay | [0x259a7d34765d5bb2e42658c5acbbbedabbe96f17bcfddefadff812ac23f0c962](https://testnet.bscscan.com/tx/0x259a7d34765d5bb2e42658c5acbbbedabbe96f17bcfddefadff812ac23f0c962) |
| invoice:close-contractor | [0x86d6a14f22595c6a79ae4c2a9838f0f67c02543f36dffe53353dab117ddefb2e](https://testnet.bscscan.com/tx/0x86d6a14f22595c6a79ae4c2a9838f0f67c02543f36dffe53353dab117ddefb2e) |
| invoice:close-payer | [0xfad0807975a419e1f461df7784e732621f7c76f0f17e5c66653bb207fe07f0f9](https://testnet.bscscan.com/tx/0xfad0807975a419e1f461df7784e732621f7c76f0f17e5c66653bb207fe07f0f9) |

### Step 11: scheduled-payment, passed

Scheduled 300 test USDT to the contractor. A stranger executeScheduled call reverted NotPayerOrKeeper in simulation, so no transaction hash exists for that check. The keeper executed at or after the due time, contractor balance decrypted 5,925 to 6,225, running total 6,300, executions left zero.

| Transaction | Hash |
|---|---|
| schedule:create | [0xc21d8c201906f8ae908030eb446ad11fd4fa6a9f22604b9dbe3f95b4a4036801](https://testnet.bscscan.com/tx/0xc21d8c201906f8ae908030eb446ad11fd4fa6a9f22604b9dbe3f95b4a4036801) |
| schedule:keeper-execute | [0x871efd1287144f3c95e019d8dfc7005e3ae01284723de3d74c6aaf1488d6e416](https://testnet.bscscan.com/tx/0x871efd1287144f3c95e019d8dfc7005e3ae01284723de3d74c6aaf1488d6e416) |

### Step 12: blocked-pay, passed

Paid 6,000 test USDT against the 5,000 per payment cap, with payer balance covering it. The transaction succeeded and the payment clamped to zero, not to the cap: contractor balance, payer balance and period total all decrypted unchanged, last payment 0. A blocked payment looks like a normal transaction on chain.

| Transaction | Hash |
|---|---|
| pay:blocked-over-cap | [0x1b11255f69117f77c02633541f4557217e2240729f8467f1fa55073182494e79](https://testnet.bscscan.com/tx/0x1b11255f69117f77c02633541f4557217e2240729f8467f1fa55073182494e79) |

### Step 13: period-close-finalize, passed

Period 0 closed by the keeper under payer opt-in. Public decrypted total 6,800 test USDT, finalized with KMS proof, periodInfo read back.

| Transaction | Hash |
|---|---|
| period:close | [0xf6b4be30e6271043befafbcd9c3d94fd96426fa9b4ab03ceac945041cf9e5525](https://testnet.bscscan.com/tx/0xf6b4be30e6271043befafbcd9c3d94fd96426fa9b4ab03ceac945041cf9e5525) |
| period:finalize | [0xcdda6fb75fa77b403e9b5bbefab31ec52aa8cefa7b232a8fda3a03540d83df33](https://testnet.bscscan.com/tx/0xcdda6fb75fa77b403e9b5bbefab31ec52aa8cefa7b232a8fda3a03540d83df33) |

### Step 14: epoch-close-finalize-claim-withdraw, passed

Epoch 0 closed by the keeper. Lender withdrew 500 test USDT before finalize and it succeeded, position decrypted 4,500. A 100 deposit in that window reverted EpochFinalizationPending in simulation, so no transaction hash exists for that check. Finalized snapshot: outstanding 0, deposited 5,000, liquidity 5,075, accrued fees 75. Lender claimed 67.5 in fees on the reduced position, withdrew 1,000 more, position decrypted 3,500.

| Transaction | Hash |
|---|---|
| gas-topup:lender:5 | [0xa12ef466bc692056fa2371ec6c781a34037ea8e780cf62392a0858919997007e](https://testnet.bscscan.com/tx/0xa12ef466bc692056fa2371ec6c781a34037ea8e780cf62392a0858919997007e) |
| epoch:close | [0x301a6ac40b029a08d8215fc1a62a2a049afb8e4ebd3dc91bff3f37ba9e0cd43a](https://testnet.bscscan.com/tx/0x301a6ac40b029a08d8215fc1a62a2a049afb8e4ebd3dc91bff3f37ba9e0cd43a) |
| pool:withdraw-before-finalize | [0x938a7875e6bb870029b69aa92b53b5b1fd192bc106c001ef53df4e94e3f0067e](https://testnet.bscscan.com/tx/0x938a7875e6bb870029b69aa92b53b5b1fd192bc106c001ef53df4e94e3f0067e) |
| epoch:finalize | [0x497216fbb7a40e7cc7e7f902d9240e94fb7f27846abf0745fb680b959b52810f](https://testnet.bscscan.com/tx/0x497216fbb7a40e7cc7e7f902d9240e94fb7f27846abf0745fb680b959b52810f) |
| pool:claim-fees | [0x33dad30976ad7f3b9f502f6f9a148a190fec0e5d45a38cde2740385deb8ae528](https://testnet.bscscan.com/tx/0x33dad30976ad7f3b9f502f6f9a148a190fec0e5d45a38cde2740385deb8ae528) |
| pool:withdraw | [0x5c8cea643593c6f681052e456d9932e2b37486a3ba742a9879dfeb148df8df26](https://testnet.bscscan.com/tx/0x5c8cea643593c6f681052e456d9932e2b37486a3ba742a9879dfeb148df8df26) |

### Step 15: auditor-delegate-read-revoke, passed

Short grant: auditor decrypted the period total 6,800 test USDT, the expiry passed, and a fresh permit read failed. Long grant: auditor decrypted 6,800, the grant was revoked early, expiryOf read zero, and a fresh permit read failed. Expiry and revocation are both enforced on a fresh permit.

| Transaction | Hash |
|---|---|
| auditor:delegate-short:1798722909 | [0xa3b6ec80fc7e0de28c78c7df94db8d6a3eea2752d3081e1e48378521d9e93f3e](https://testnet.bscscan.com/tx/0xa3b6ec80fc7e0de28c78c7df94db8d6a3eea2752d3081e1e48378521d9e93f3e) |
| auditor:delegate-long:1798809311 | [0xccc6db39f1c53b45292665650a1cddb3ba622c493005f0804cced29c6159c326](https://testnet.bscscan.com/tx/0xccc6db39f1c53b45292665650a1cddb3ba622c493005f0804cced29c6159c326) |
| auditor:revoke-period | [0xbf1de2af344e832b99c3a5b585ea3382008dbd96c7cfc6b2b805dc2047d962a4](https://testnet.bscscan.com/tx/0xbf1de2af344e832b99c3a5b585ea3382008dbd96c7cfc6b2b805dc2047d962a4) |

### Step 16: income-proof, passed

Income proof 0 created for a 1,000 test USDT threshold. The verifier decrypted the result to true. Amount and threshold stayed encrypted.

| Transaction | Hash |
|---|---|
| gas-topup:contractor:4 | [0x458a407f4b08c5a46776a71e91f73a0d8251614d49c5db9f9f67f159e6844df3](https://testnet.bscscan.com/tx/0x458a407f4b08c5a46776a71e91f73a0d8251614d49c5db9f9f67f159e6844df3) |
| income:prove | [0x1e0df4937449d8067eef15b6ec301ad02dcc4d0855a219f51d10ecca4dcef41e](https://testnet.bscscan.com/tx/0x1e0df4937449d8067eef15b6ec301ad02dcc4d0855a219f51d10ecca4dcef41e) |

### Step 17: factoring-ceiling, passed

Finding, stated plainly: the invoice advance ceiling is all or nothing. Invoice 1 had face 2,000,000 test USDT, so the advance at 8000 bps would be 1,600,000, above the 1,000,000 ceiling. The advance transaction succeeded and paid zero. It did not pay a partial amount up to the ceiling. A retry also paid zero, with the invoice still Advanced and unsettled, so it stayed retryable. The policy cap was then raised, the payer paid the full 2,000,000 through the router, the full residual landed, outstanding decrypted to zero, both parties closed, status Settled, and the policy cap was restored to 5,000.

| Transaction | Hash |
|---|---|
| gas-topup:lender:4 | [0x485df3128a6386c8dfbc011a9869db55ee80a78e62d9f564afd55ab2ec954682](https://testnet.bscscan.com/tx/0x485df3128a6386c8dfbc011a9869db55ee80a78e62d9f564afd55ab2ec954682) |
| gas-topup:contractor:3 | [0xb0bf393ff6b67ce90722568070378539c4a2d2384258734949b6af8f4abf5b7f](https://testnet.bscscan.com/tx/0xb0bf393ff6b67ce90722568070378539c4a2d2384258734949b6af8f4abf5b7f) |
| ceiling:lender-mint-1 | [0x382d2596f8b347ac1430ed7b4d5c0613883b2db383dffc5ac72ecc8dbe499205](https://testnet.bscscan.com/tx/0x382d2596f8b347ac1430ed7b4d5c0613883b2db383dffc5ac72ecc8dbe499205) |
| ceiling:lender-mint-2 | [0xde94b145e0e4542798b9fed93af114bb79d527a010d55b7a9c43e9c205389a03](https://testnet.bscscan.com/tx/0xde94b145e0e4542798b9fed93af114bb79d527a010d55b7a9c43e9c205389a03) |
| ceiling:lender-approve | [0x2f399155d0518625cbec56c4f6a1dd8cc2929533f6e33ff230a2a6e65d0990f9](https://testnet.bscscan.com/tx/0x2f399155d0518625cbec56c4f6a1dd8cc2929533f6e33ff230a2a6e65d0990f9) |
| ceiling:lender-wrap | [0x209a4395d5ad870765607f18c45dcb8ec9c7f11472d986e7e642490a38fa761d](https://testnet.bscscan.com/tx/0x209a4395d5ad870765607f18c45dcb8ec9c7f11472d986e7e642490a38fa761d) |
| ceiling:lender-deposit | [0x5b751df99f035af0698bb16777c266b7c07858aac9951d567cfae1fb258b3af7](https://testnet.bscscan.com/tx/0x5b751df99f035af0698bb16777c266b7c07858aac9951d567cfae1fb258b3af7) |
| ceiling:invoice-issue | [0x028924c83d6f4a58ff7572188a9e91db3b7453f4124fa94e03f094079884bde6](https://testnet.bscscan.com/tx/0x028924c83d6f4a58ff7572188a9e91db3b7453f4124fa94e03f094079884bde6) |
| ceiling:invoice-accept | [0xb54c418e521487a8bb5f125c985223d423a55ab2fcb6843b5faa864eec53ef93](https://testnet.bscscan.com/tx/0xb54c418e521487a8bb5f125c985223d423a55ab2fcb6843b5faa864eec53ef93) |
| ceiling:advance-over-ceiling | [0x043ea7f5ea4ac7e0e3c18d1310e44afd4a081da6e75c10b60fcd38e68db3ab1e](https://testnet.bscscan.com/tx/0x043ea7f5ea4ac7e0e3c18d1310e44afd4a081da6e75c10b60fcd38e68db3ab1e) |
| ceiling:advance-retry | [0xc38da96890c40cd8f534fe308da2847c283d2265ad0ad64a0492de517ad0941b](https://testnet.bscscan.com/tx/0xc38da96890c40cd8f534fe308da2847c283d2265ad0ad64a0492de517ad0941b) |
| ceiling:policy-raise | [0xe82be8d2cc540c6cd8fbf00f1ada32c4dea8d7cdb578926e183fa5ff9f7f361b](https://testnet.bscscan.com/tx/0xe82be8d2cc540c6cd8fbf00f1ada32c4dea8d7cdb578926e183fa5ff9f7f361b) |
| ceiling:payer-mint-1 | [0xd4dc913446f73e112a1d9c60b0b9f70f7f28b4f2656a64c948ab06780a02e349](https://testnet.bscscan.com/tx/0xd4dc913446f73e112a1d9c60b0b9f70f7f28b4f2656a64c948ab06780a02e349) |
| ceiling:payer-mint-2 | [0x551935a6e4dcafc9aa2ce027019e703a9ccb4082d8151a2a11355b4acb8a7817](https://testnet.bscscan.com/tx/0x551935a6e4dcafc9aa2ce027019e703a9ccb4082d8151a2a11355b4acb8a7817) |
| ceiling:payer-approve | [0x24bd3036738cc8f74b33ce36afa7c9980815966e4e6927fe9fa2df5ae1d7d551](https://testnet.bscscan.com/tx/0x24bd3036738cc8f74b33ce36afa7c9980815966e4e6927fe9fa2df5ae1d7d551) |
| ceiling:payer-wrap | [0xb5a0826c10324c1d21d662c39d63fdea21f7786c9bf04d11e3eb0f866e97814e](https://testnet.bscscan.com/tx/0xb5a0826c10324c1d21d662c39d63fdea21f7786c9bf04d11e3eb0f866e97814e) |
| ceiling:invoice-pay | [0x267c5518d2812bab442479665017599c630c856c4ca45a3503120e718b785383](https://testnet.bscscan.com/tx/0x267c5518d2812bab442479665017599c630c856c4ca45a3503120e718b785383) |
| ceiling:close-contractor | [0x2b6886e46e3a3995efd1be141106a977f11dbcfa872d2b284244469135baacb8](https://testnet.bscscan.com/tx/0x2b6886e46e3a3995efd1be141106a977f11dbcfa872d2b284244469135baacb8) |
| ceiling:close-payer | [0x72de88d9b0e51bc2fea766056ba7a0d777fa9a5ae208f633f3a1cd27594e034c](https://testnet.bscscan.com/tx/0x72de88d9b0e51bc2fea766056ba7a0d777fa9a5ae208f633f3a1cd27594e034c) |
| ceiling:policy-restore | [0x70decab8c5c471024991b97fe56645617d75a220019b6bb7c2792e4381333d20](https://testnet.bscscan.com/tx/0x70decab8c5c471024991b97fe56645617d75a220019b6bb7c2792e4381333d20) |

### Step 18: fresh-wallet, passed

Fresh wallet started at 0 wei, was funded 0.0002 tBNB, then spent 1 wei of dust. Every balance stayed below the 0.002 tBNB drip refill threshold, so the wallet was drip eligible throughout. The app drip route itself was not tested in this run, so only the threshold logic was checked at script level. Since 2027-01-01 the route needs a Privy session and DATABASE_URL but no app secret, the schema auto-creates on first use, and the client calls it once per embedded wallet after sign-in (docs/AUDIT.md findings 56 and 57); the live route test is still pending. The wallet wrapped 100 test USDT, the payer paid it 50, and its balance decrypted to 150.

| Transaction | Hash |
|---|---|
| fresh:gas-funding | [0xcddab8c70e57d03ad545eda54674ed94f83b66cc7851f20c2103c40fdc9b3731](https://testnet.bscscan.com/tx/0xcddab8c70e57d03ad545eda54674ed94f83b66cc7851f20c2103c40fdc9b3731) |
| fresh:dust-spend | [0x1a6cb7d203c1d647e307a9a6dde6fe89e416c75d8904d8605461f4af518a540b](https://testnet.bscscan.com/tx/0x1a6cb7d203c1d647e307a9a6dde6fe89e416c75d8904d8605461f4af518a540b) |
| fresh:mint | [0x4b86ac4b82a45023fa5e338492aca6c6285cd7b71465229cd113329e77d897e9](https://testnet.bscscan.com/tx/0x4b86ac4b82a45023fa5e338492aca6c6285cd7b71465229cd113329e77d897e9) |
| fresh:approve | [0x18020a8aae97b67682fb2adf3286e406e9c3348e9697552ceebfe698cc919602](https://testnet.bscscan.com/tx/0x18020a8aae97b67682fb2adf3286e406e9c3348e9697552ceebfe698cc919602) |
| fresh:wrap | [0xae209b95247a5a3c43a2c70c1c060c1b5e3a6f7e700ed190f8a25fc58b38d0cf](https://testnet.bscscan.com/tx/0xae209b95247a5a3c43a2c70c1c060c1b5e3a6f7e700ed190f8a25fc58b38d0cf) |
| fresh:payer-pay | [0xdbbc927a96939c90976bbe4a868f3a57e91556afc0636eba08bca87e52b71875](https://testnet.bscscan.com/tx/0xdbbc927a96939c90976bbe4a868f3a57e91556afc0636eba08bca87e52b71875) |
## Sealed bid live proof, 2026-12-31

All 8 steps passed on BSC testnet chain 97 against deployed SealedBidJobs, run by script/sealed-bid.ts with the approval gate. Job 0: payer posted an encrypted reserve ceiling of 5,000 test USDT and decrypted it back. Winner bidder 0x4ebE947d65a8734Ca64fF6776dc2760A5d8e22cC bid 3,200, loser bidder 0x6E448C1BD78e5c5891b3DcAcD6E4222Cfb66D17f bid 6,500 over the ceiling. Each bidder decrypted only their own quote. Before evaluation the payer could decrypt neither bid and the loser could not decrypt the winner bid, each fresh permit read failing with a not authorized error. After the deadline the keeper evaluated and the payer decrypted the best quote as 3,200, so the over-ceiling bid was not picked. Award made only the winning bidder handle publicly decryptable. Finalize verified the KMS decryption proof, stored winner 0x4ebE947d65a8734Ca64fF6776dc2760A5d8e22cC and set status Awarded. After finalize the winner decrypted the winning quote as 3,200. The losing quote never decrypted for the payer or the winner, and the loser could not decrypt the best quote. Only the winner identity became public, as designed.

| Transaction | Hash |
|---|---|
| gas-topup:loserBidder | [0x00fe37540599f4de81cf4d8921054669661b994371916e179f05fed15c40fda0](https://testnet.bscscan.com/tx/0x00fe37540599f4de81cf4d8921054669661b994371916e179f05fed15c40fda0) |
| post-job | [0xec8789a7adf9f3ac9e3f95d1d2c8eb641412fd2307f8a9220612b7747241b8a7](https://testnet.bscscan.com/tx/0xec8789a7adf9f3ac9e3f95d1d2c8eb641412fd2307f8a9220612b7747241b8a7) |
| bid:winner-3200 | [0x7ea2e1480877073e554cf1b3d6d254ca4a550f1adfceafbf9b030a2ab3192770](https://testnet.bscscan.com/tx/0x7ea2e1480877073e554cf1b3d6d254ca4a550f1adfceafbf9b030a2ab3192770) |
| bid:loser-6500 | [0xf4f42825b5c541850f4f1480f94a79257b9d178fcd874c7ba10e924fd7fbde94](https://testnet.bscscan.com/tx/0xf4f42825b5c541850f4f1480f94a79257b9d178fcd874c7ba10e924fd7fbde94) |
| evaluate | [0x0d70f2dec9933f92339cdf2dc09a431f4cd599d7d617a3b03d3ae04c276664a4](https://testnet.bscscan.com/tx/0x0d70f2dec9933f92339cdf2dc09a431f4cd599d7d617a3b03d3ae04c276664a4) |
| award | [0x2beb9a17b9c95c2347272911dedf4ef2ba381c1b42c2ce264d53cb28773daad4](https://testnet.bscscan.com/tx/0x2beb9a17b9c95c2347272911dedf4ef2ba381c1b42c2ce264d53cb28773daad4) |
| finalize-award | [0xb10a1bcfa5d7120f2dd297b071f3d2f75536508bac3d3800009b5ce9f11734a7](https://testnet.bscscan.com/tx/0xb10a1bcfa5d7120f2dd297b071f3d2f75536508bac3d3800009b5ce9f11734a7) |

Verify was rerun on the committed deployments.json on 2026-12-31 with the BSC testnet RPC set: all recorded checks passed.

## What is not evidence yet

- No transaction sent from a Privy embedded wallet yet, and no silent decrypt or sponsored gas proof. Sign-in, wallet creation and the drip to that wallet are proven above.
- No testnet gas table, HCU re-measurement or leak audit from recorded testnet transactions yet. The end to end run above is recorded, but those regenerations are still open in docs/AUDIT.md step 11.
- The app drip route was not tested in the end to end run. It still needs live proof on the hosted app with DATABASE_URL in host env; no Privy secret is needed for the drip since 2027-01-01, and renounce stays held until that live test passes.
- No independent audit. docs/AUDIT.md is a self-audit.
