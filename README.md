# Lo

Private contractor payments and credit with amounts encrypted on chain, email sign-in and no wallet.

```bash
npm run verify
```

That command checks deployments.json against the chain. Right now it reports the honest pre-deployment state: Lo is built and tested locally, deployment is pending Shay audit and approval, and nothing is live yet.

Status: contracts C1 to C10, role app, keeper, leak audit and verify CLI are built. 118 tests pass across four suites, the app builds with no env set, and CI runs everything on each push. There is no live demo yet. Deadline 15 January 2027, 23:59 UTC, target submission 14 January 2027. Built for the BNB Privacy Hackathon, Zama track.

## What Lo does

A business pays contractors through Lo on BNB Smart Chain testnet using Zama FHE. Amounts, balances, vendor lists and spending limits stay encrypted, and every person signs in with Google or email through Privy embedded wallets, with no wallet UI. Contractors can take an advance against their pay from a lender pool that never sees a single amount. Accountants get a view of the books that expires on a date the owner chose. Anyone can verify a period total and pool solvency without seeing any individual payment. A leak audit script shows what an outside observer can and cannot learn from the chain, including the rows that leak.

The contract ideas here have prior art: confidential payroll, spend caps, auditor access and advances against future pay all exist in earlier work. Lo aims to win on execution: deployed contracts, real transactions, email only use, a published leak table, measured gas and a one command verify. The idea is not claimed as new, and the deployed part of that list is still ahead.

Trust limit, stated plainly: the advance is only safe if the payer actually pays through Lo. A payer who stops paying leaves the pool with the loss.

## Evidence today, local only

- 58 contract tests in the local FHE mock, including invariant tests and Phase 7 audit regression tests. `npm test`
- 30 app tests, 18 keeper tests, 12 leak audit and verify CLI tests. `npm run test:all`
- App builds with no env set, 14 routes, honest unavailable states instead of placeholder numbers. `npm run build:app`
- Self-audit with findings, fixes, residual risks, trust table and the planned one deploy sequence: [docs/AUDIT.md](docs/AUDIT.md)
- Privacy design with a row per data item and known leaks: [PRIVACY_DESIGN.md](PRIVACY_DESIGN.md)
- Local gas and HCU measurements: [docs/GAS.md](docs/GAS.md). Local leak table with two LEAKS rows kept: [docs/LEAK_AUDIT.md](docs/LEAK_AUDIT.md)
- Test counts reconciled source against executed: [docs/EVIDENCE.md](docs/EVIDENCE.md)
- Architecture and env var table: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Limits: [docs/LIMITS.md](docs/LIMITS.md). Demo shot list: [docs/DEMO.md](docs/DEMO.md)
- Zama BSC testnet infrastructure addresses verified read-only in deployments.json. Those are Zama contracts, not Lo deployments. Lo contracts are not deployed yet.

## Scoring map

| Criterion | Evidence |
|---|---|
| Use case | Private contractor payments and credit, roles and flows in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), demo shot list in [docs/DEMO.md](docs/DEMO.md) |
| Confidentiality design | [PRIVACY_DESIGN.md](PRIVACY_DESIGN.md) data table, [docs/LEAK_AUDIT.md](docs/LEAK_AUDIT.md) observer table, clamp logic and ACL grants in contracts/ |
| End to end function on BSC testnet | Not yet. Contracts, app, keeper and deploy script are ready, deployment waits for Shay audit. Local proof in [docs/EVIDENCE.md](docs/EVIDENCE.md), deploy sequence in [docs/AUDIT.md](docs/AUDIT.md) |
| UX | Email and Google sign-in, no wallet UI, visibility panel on every action, invites with one-time hashed tokens, app/ role screens |
| Mainnet readiness | Self-audit and trust table in [docs/AUDIT.md](docs/AUDIT.md), limits in [docs/LIMITS.md](docs/LIMITS.md), measured HCU in [docs/GAS.md](docs/GAS.md), CI on every push, one command verify |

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
- `script/` deploy, gas and leak fixture scripts
- `docs/` audit, architecture, evidence, demo, gas, leak audit and limits
- `deployments.json` Zama infrastructure today, Lo deployment record after the approved deploy

Testnet only. Mock tokens only in local runs. Do not use with real funds.
