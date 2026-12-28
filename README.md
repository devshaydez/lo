# Lo

Private contractor payments and credit for businesses, built for the BNB Privacy Hackathon, Zama track (Confidential Onchain Finance).

Status: building. Contracts C1 to C10 are written and tested in the local FHE mock (49 tests passing). Nothing is deployed yet, and there is no live demo yet. Deployment waits for Shay audit and approval.

Deadline: 15 January 2027, 23:59 UTC. Target submission: 14 January 2027.

## What Lo is

Lo is a private payments and credit app for businesses that pay contractors. The plan is that amounts, balances, vendor lists and spending limits stay encrypted on BNB Smart Chain testnet using Zama FHE, and every person signs in with Google or email through Privy embedded wallets, with no wallet UI. Contractors can take an advance against their pay from a lender pool that never sees a single amount. Accountants get a view of the books that expires on a date the owner chose. Anyone can verify a period total and pool solvency without seeing any individual payment. A leak audit script will show what an outside observer can and cannot learn from the chain.

The contract ideas here have prior art. Lo aims to win on execution: deployed contracts, real transactions, email only use, a published leak table, measured gas, and a one command verify. The idea is not claimed as new.

## What exists today

- Contracts C1 to C10: wrapper interface, credential registry, payroll router, spend policy, advance pool, invoice factoring, sealed bid jobs, auditor delegation, income proof and period totals. See `docs/LIMITS.md` for stated limits and `docs/GAS.md` for measured local HCU.
- 49 local FHE mock tests passing, including invariant and seeded property tests. Run `npm test`.
- A guarded deploy script, `script/deploy.ts`, that refuses BSC testnet unless Shay sets the approval flag himself. Local dry run: `npm run deploy:local`.
- Verified Zama BSC testnet infrastructure addresses in `deployments.json`. These are Zama contracts, not Lo deployments.
- `PRIVACY_DESIGN.md` skeleton. It describes the intended design, not a finished or audited system.

Nothing in this repo has been audited. Testnet only. Mock tokens only. Do not use with real funds.

## Run locally

Requires Node 22.23.4 or newer (developed on Node 24).

```bash
npm install
npm run compile
npm test
```

## Layout

- `contracts/` Solidity contracts
- `test/` unit, invariant and end to end tests
- `script/` deploy, end to end run and seed scripts
- `audit/` leak audit
- `cli/` verify command
- `keeper/` scheduled payment service
- `app/` web app
- `docs/` gas, limits, architecture, evidence and demo notes

## Trust limit

The advance is only safe if the payer actually pays through Lo. That limit will stay stated in the docs and the app.
