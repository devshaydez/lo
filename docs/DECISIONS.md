# Decisions Shay approved before renounce

Status: approved by Shay on 2026-12-29. Two lines changed from the
proposal, both ceilings raised to 1,000,000 test USDT per contractor,
and everything else stayed as proposed. Nothing here is set on chain
yet. The renounce stage freezes all of it. Values below are the deploy
script defaults. Test money only: amounts are test stablecoin on BSC
testnet and no real funds move.

## What renounce freezes

Renounce is the required final stage, after the end to end run passes
with `LO_E2E_PASSED=shay-approved`. It renounces ownership on the eight
system contracts, hooks first and router last. AuditorAccess is never
renounced, so each payer keeps managing their own delegation. After
renounce, every owner setter below reverts forever:

- Wiring: every `setRouter`, and the router hook setters `setRegistry`,
  `setPolicy`, `setAdvancePool`, `setInvoiceFactoring`,
  `setPeriodTotals`, `setIncomeProof`. A wiring mistake found after
  renounce cannot be fixed without a redeploy, which is why the deploy
  read-back check and the end to end run come first.
- Keeper: `setKeeper` on PayrollRouter, AdvancePool and PeriodTotals.
  One keeper address serves all three.
- Issuer: `setIssuer` on CredentialRegistry. An issuer cannot be added,
  revoked or rotated after renounce.
- Parameters: AdvancePool `setParameters` (multiplier and fee) and
  `setCeiling`, InvoiceFactoring `setAdvanceRateBps` and `setCeiling`.
- Ownership itself: `transferOwnership` and `renounceOwnership`.

What renounce does not freeze: payer policy and auditor delegation,
contractor advances and invoices, lender deposit, withdraw and fee
claim, epoch and period finalize (permissionless), payer execution of
their own schedules and period close.

## Approved values

| Decision | Approved value | Why |
|---|---|---|
| Keeper address | A dedicated hot wallet Shay controls, separate from the deployer, key only in the Render host env | After renounce `closeEpoch` is keeper-only, so epochs stop closing if this key is lost. Finalize stays permissionless, schedules can still be executed by each payer, and period close stays with each payer, so a lost keeper degrades automation, it does not freeze funds. Lenders can always withdraw and claim, including while an epoch finalization is pending |
| Keeper backup | Shay keeps an offline backup of the keeper key before renounce | There is no rotation after renounce, so the backup plan is key recovery, not a second address. A second funded address cannot take over `closeEpoch` |
| Issuer address | A dedicated address Shay controls, separate from deployer and keeper | The issuer approves payers and vendors. It cannot be rotated or revoked after renounce, so a lost issuer key means no new credentials, and a compromised issuer key can issue credentials forever. Keeping it separate from the hot keeper key limits both risks |
| Multiplier (`LO_MULTIPLIER`) | 2 | Advance limit is running total times multiplier minus outstanding. At 2, a contractor who has been paid 0.5 test USDT through Lo can advance up to 1 test USDT gross. Brief scale, and the ceiling below still bounds it |
| Advance fee (`LO_FEE_BPS`) | 500, which is 5 percent | Fee is deducted upfront and accrues to lenders pro-rata. On a 0.4 test USDT advance the fee is 0.02, visible in the demo fee claim without eating the advance |
| Invoice advance rate (`LO_ADVANCE_RATE_BPS`) | 8000, which is 80 percent | A 0.5 test USDT accepted invoice advances 0.4. The remaining 20 percent is the residual at settlement |
| Pool ceiling (`LO_CEILING`) | 1000000000000 micro units, which is 1,000,000 test USDT | Per-contractor aggregate advance ceiling. Renounce freezes it, so it sits far above any realistic demo advance, for example 2,000 test USDT, and still bounds what a colluding payer and contractor pair can extract from lenders at 1,000,000 test USDT. Test tokens have no value, so the high bound costs nothing |
| Invoice ceiling (`LO_INVOICE_CEILING`) | 1000000000000 micro units, which is 1,000,000 test USDT | Same bound for factoring, where a fake accepted invoice needs no real payment behind it. Renounce freezes it, so a realistic demo invoice never hits it, and the ceiling still bounds collusion extraction at 1,000,000 test USDT |

## Fee share time weighting: approved

Fee shares use the record position at epoch close, with no time
weighting. Depositing just before an epoch closes earns a pro-rata share
of that whole epoch fees with no time at risk. The bounds today: deposit
is blocked while a closed epoch is unfinalized, so nobody can buy in
after the snapshot, and the keeper controls epoch length.

Approved by Shay on 2026-12-29: keep the record position rule for this deployment. Time
weighting encrypted positions needs per lender time integrals or
repeated position snapshots, which adds HCU to every lender action and
new freeze and clamp-shape risk before the probe has even run. At demo
scale the sniped amount is a share of test fees. If Shay wants time
weighting, it is a contract change before the probe, not after deploy,
because renounce freezes the pool logic.

## Mock token capacity, checked read-only on 2026-12-29

The fund flow mints USDCMock, approves the wrapper, then wraps into
cUSDCMock. Checked against BSC testnet chain 97 with read-only calls
only, no transaction sent: USDCMock `mint(address,uint256)` simulated
successfully from an arbitrary caller for both 2,000 test USDT and
1,000,000 test USDT, so minting is permissionless at demo scale and no
per-call cap showed at those amounts. Its total supply already stood
above one billion test USDT. cUSDCMock `underlying()` returns the
USDCMock address and both tokens report 6 decimals. A wrap simulation
without allowance reverted with the standard insufficient allowance
error at both amounts, which is the step the app approval covers, and
no amount cap error appeared. The app amount input has no cap below
realistic demo amounts. A big demo can mint and wrap in one pass each.

## Probe order: chain steps before Privy steps

Shay approved running the probe on 2026-12-29 before the Privy app
exists. Chain-only mode (`LO_PROBE_CHAIN_ONLY=shay-approved`, with the
probe approval flag still required) runs chain steps 3 to 8 now and
records the Privy sign-in and drip steps as pending, never passed.
The holder wallet is auto-funded with 100,000 micro units of test
cUSDCMock when it has no balance handle, mint, approve and wrap each
receipt confirmed and recorded, and a holder with zero tBNB refuses
before any transaction. Once the Privy app exists, a rerun without
the chain-only flag passes steps 1 and 2. They remain required before
the full deploy.

## How approval is enforced

Shay approved the values above on 2026-12-29 and still confirms the
keeper and issuer addresses themselves. The deploy stage refuses BSC
testnet without `LO_KEEPER_ADDRESS` and `LO_ISSUER_ADDRESS`, checks
read-only that the deployer, keeper and issuer wallets each hold tBNB
before any transaction, records every parameter in deployments.json,
and refuses a resume with changed parameters, so what Shay approved is
what gets frozen.
