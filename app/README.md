# Lo app

Next.js app for Lo. Role screens for payer, contractor, issuer, lender,
accountant, verifier, public verify and a labeled demo walkthrough. Every
action shows the M13 visibility panel from `lib/visibility.ts`.

Status: contracts are not deployed and Privy sign-in is not configured, so
screens render honest unavailable states with no placeholder numbers and no
fake login. The app must build with no environment variables set.

## Run

```bash
npm install
npm run build
npm run test
npm run dev
```

Smoke against a running server: `npm run smoke`.

## Configuration

Names only, values in host settings or a gitignored local env file. See the
repo root `.env.example`. `NEXT_PUBLIC_PRIVY_APP_ID` enables Privy email and
Google embedded wallets on BSC testnet chain 97. Gas sponsorship
(`NEXT_PUBLIC_LO_SPONSOR_GAS`) is off by default; the rate limited tBNB drip
route is the primary gas path and refuses unless its server guards are set.

Contract addresses come from the repo root `deployments.json`. Empty
`loContracts` means unavailable everywhere. ABIs in `lib/abis.ts` are
generated from Hardhat artifacts; regenerate after any contract change.

Invites store a pending invite with a one-time token hashed at rest, role
and accountant expiry. Amounts are never stored server side. The default
store is in-memory dev only; `LO_INVITE_STORE_PATH` switches to a file dev
store behind the same interface.

Known gap before deployment: counterparty email to bound account lookup and
Privy server session checks go live with the approved deployment. Actions
needing a counterparty stop with a plain message until then. Amount only
actions are wired through encrypted inputs and the embedded wallet sender.
