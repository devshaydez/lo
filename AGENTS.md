# Lo agent notes

Lo is Shay's BNB Privacy Hackathon Zama-track build: private contractor payments and credit on BSC testnet with Zama FHE, email sign-in and no wallet UI. Deadline 15 January 2027, 23:59 UTC. Target submission 14 January 2027.

## Hard gate

No deployment, no testnet transactions and no hosting until Shay audits and approves. The deploy script, keeper and drip route all refuse chain 97 without an exact approval flag that Shay sets himself. Read-only chain reads are fine. Code must be right first time because the plan is one deployment.

## Commands

- Compile: `npm run compile`
- Contract tests, local FHE mock: `npm test`
- All suites: `npm run test:all`
- App tests and build: `npm run test:app`, `npm run build:app`
- Keeper build and tests: `npm run build:keeper`, `npm run test:keeper`
- Audit and verify CLI tests: `npm run test:audit-cli`
- Verify pre-deployment state: `npm run verify`
- Leak audit from local fixture: `npm run leak-audit`
- Gas report, local mock: `npm run gas:local`
- Local deploy dry run: `npm run deploy:local`
- Markdown link check: `npm run check-links`
- Demo: app #demo screen is a labeled walkthrough until deployment. Shot list in docs/DEMO.md.

## Rules

- Only script/deploy.ts writes deployments.json, and only on the approved testnet run, incrementally. Local runs write deployments.local.json.
- Commit per chunk, push main, verify remote. No force-push.
- No secrets in repo or chat. Env names only in .env.example and docs/ARCHITECTURE.md.
- No em dashes in docs, README or UI copy.
- Honest labels everywhere: local, mock, pre-deployment. Never claim testnet evidence that does not exist.
- MAX_BATCH is 2, MAX_BIDS is 20. Recount test totals from runners before writing them anywhere.
- After any contract change: rerun contract tests, regenerate app/lib/abis.ts from artifacts, rerun gas and leak fixture, sweep stale numbers.
- Read docs/AUDIT.md before touching contracts, keeper, app routes or the deploy script. It lists what was checked, what was fixed and what remains for Shay.
