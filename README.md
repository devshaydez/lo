# Lo

Private contractor payments and credit with amounts encrypted on chain, email, Google, or wallet sign-in.

```bash
npm run verify
```

That command checks deployments.json against BSC testnet. Lo is deployed on BSC testnet chain 97 (2026-12-31, read-back and verify passed), the staged probe passed all 8 steps, the end to end run passed all 18 steps on 2026-12-31, and the app is live at https://private-lo.vercel.app. Required renounce pending.

Status: contracts C1 to C10, role app, keeper, leak audit and verify CLI are built, and the pre-deploy audit fixes are in: pro-rata lender fee shares, invoice ceiling and retry, lent-within-deposits epoch snapshot with liquidity and accrued fees, app execution for every action, durable Postgres invite and rate-limit store, staged probe and required renounce. 301 tests pass across four suites (263 source cases, loop cases expand), the app builds with no env set, and CI runs everything on each push. The app is live at https://private-lo.vercel.app, the staged probe passed all 8 steps on BSC testnet (chain steps 2026-12-29, Privy sign-in wallet and drip 2026-12-31), the product contracts deployed on 2026-12-31 with read-back and verify passing, and the end to end run passed all 18 steps on 2026-12-31. Required renounce pending. Deadline 15 January 2027, 23:59 UTC, target submission 14 January 2027. Built for the BNB Privacy Hackathon, Zama track.

## What Lo does

A business pays contractors through Lo on BNB Smart Chain testnet using Zama FHE. Amounts, balances, vendor lists and spending limits stay encrypted, and every person signs in with Google, email, or their own wallet through Privy; email and Google accounts get an embedded wallet, a connected wallet keeps its own funds and history. Contractors can take an advance against their pay from a lender pool that never sees a single amount. Accountants get a view of the books that expires on a date the owner chose. Lenders earn a pro-rata share of advance fees. Anyone can verify a period total and the pool epoch snapshot, lent-within-deposits flag, liquidity, cumulative accrued fees and utilisation, without seeing any individual payment. The flag cannot detect a defaulting payer, which is why liquidity is published alongside it. A leak audit script shows what an outside observer can and cannot learn from the chain, including the rows that leak.

The contract ideas here have prior art: confidential payroll, spend caps, auditor access and advances against future pay all exist in earlier work. Lo aims to win on execution: deployed contracts, real transactions, email only use, a published leak table, measured gas and a one command verify. The idea is not claimed as new, and the contracts are now deployed on BSC testnet with the end to end run passed.

Trust limit, stated plainly: the advance is only safe if the payer actually pays through Lo. A payer who stops paying leaves the pool with the loss.

## Evidence today

- 105 contract and deploy script tests in the local FHE mock, including invariant tests, Phase 7 audit regression tests, pre-deploy audit regression tests for fee shares, invoice ceiling and retry, epoch snapshot and renounce, and re-audit regression tests for the lender freeze removal, close epoch guard and mulDiv probe, decision approval tests for the approved ceiling defaults and gas wallet preflight, and chain-only probe tests. `npm test`
- 107 app tests, 22 keeper tests, 12 leak audit and verify CLI tests. `npm run test:all`
- App builds with no env set, 14 routes, honest unavailable states instead of placeholder numbers. `npm run build:app`
- Self-audit, pre-deploy audit and re-audit fixes, residual risks, trust table and the staged deploy sequence (fix, probe, deploy, verify, end to end, renounce with the e2e approval flag): [docs/AUDIT.md](docs/AUDIT.md). Decisions Shay approved on 2026-12-29 before renounce, including both ceilings at 1,000,000 test USDT per contractor: [docs/DECISIONS.md](docs/DECISIONS.md)
- Privacy design with a row per data item and known leaks: [PRIVACY_DESIGN.md](PRIVACY_DESIGN.md)
- Local gas and HCU measurements, mock labeled until testnet re-measurement: [docs/GAS.md](docs/GAS.md). Local leak table with two LEAKS rows kept: [docs/LEAK_AUDIT.md](docs/LEAK_AUDIT.md)
- Test counts reconciled source against executed: [docs/EVIDENCE.md](docs/EVIDENCE.md)
- Architecture and env var table: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). How Lo behaves: [docs/LIMITS.md](docs/LIMITS.md). Demo shot list: [docs/DEMO.md](docs/DEMO.md)
- Deployed on BSC testnet 2026-12-31, read-back and verify passed, end to end run passed all 18 steps the same day with 76 recorded transactions. Required renounce pending. PayrollRouter [0x3040aca844e64c7ea77d55a28e0a8988983e05ab](https://testnet.bscscan.com/address/0x3040aca844e64c7ea77d55a28e0a8988983e05ab), AdvancePool [0xf748188ba071845db2778be0f339cb1eaa64596b](https://testnet.bscscan.com/address/0xf748188ba071845db2778be0f339cb1eaa64596b). Full address and transaction tables in [docs/EVIDENCE.md](docs/EVIDENCE.md).

## Scoring map

| Criterion | Evidence |
|---|---|
| Use case | Private contractor payments and credit, roles and flows in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), demo shot list in [docs/DEMO.md](docs/DEMO.md) |
| Confidentiality design | [PRIVACY_DESIGN.md](PRIVACY_DESIGN.md) data table, [docs/LEAK_AUDIT.md](docs/LEAK_AUDIT.md) observer table, clamp logic and ACL grants in contracts/ |
| End to end function on BSC testnet | Contracts deployed 2026-12-31, read-back and verify passed, staged probe passed all 8 steps, end to end run passed all 18 steps with 76 recorded transactions, sealed bid job 0 proven live the same day with the losing quote never decrypting. The app drip route was not in that run. Required renounce pending. Proof in [docs/EVIDENCE.md](docs/EVIDENCE.md), sequence in [docs/AUDIT.md](docs/AUDIT.md) |
| UX | Email, Google, and wallet sign-in, visibility panel on every action, every action executes through the signed-in wallet, CSV payroll in batches of 2 behind one progress bar, invites with one-time hashed tokens and server-verified email, app/ role screens |
| Mainnet readiness | Self-audit and trust table in [docs/AUDIT.md](docs/AUDIT.md), owner trusted until the required renounce, AuditorAccess never renounces, [docs/LIMITS.md](docs/LIMITS.md), mock HCU labeled until testnet re-measurement in [docs/GAS.md](docs/GAS.md), durable Postgres store on one Render instance, CI on every push, one command verify |

## Run locally, no keys needed

Requires Node 22.23.4 or newer.

```bash
npm install
npm run compile
npm test
npm run verify
```

Optional local pieces, still no keys and no testnet transactions:

```bash
npm run deploy:local
npm run gas:local
npm run leak-audit
npm --prefix app install
npm run build:app
npm --prefix keeper install
npm run build:keeper
```

The deploy script, keeper and drip route refuse BSC testnet unless Shay sets the exact approval flag himself. Local runs use the mock token and write local files only.

## Layout

- `contracts/` Solidity contracts C1 to C10, mocks are test only
- `test/` unit, invariant and audit regression tests
- `app/` Next.js role app
- `keeper/` scheduled payment and finalization service
- `audit/` leak audit, `cli/` verify command
- `script/` deploy, operator probe, gas and leak fixture scripts
- `docs/` audit, architecture, evidence, demo, gas, leak audit and limits
- `deployments.json` Lo deployment record: addresses, code hashes, deploy and wire transactions, deploy state

Testnet only. Mock tokens only in local runs. Do not use with real funds.
