# Decisions Shay approves before renounce

Status: proposals, not facts. Nothing here is set on chain. Shay approves
or changes each line before the deploy stage, and the renounce stage
freezes all of it. Values below are the deploy script defaults, justified
at demo scale. Test money only: amounts are test stablecoin on BSC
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

## Proposed defaults for Shay to approve or change

| Decision | Proposal | Why, at demo scale |
|---|---|---|
| Keeper address | A dedicated hot wallet Shay controls, separate from the deployer, key only in the Render host env | After renounce `closeEpoch` is keeper-only, so epochs stop closing if this key is lost. Finalize stays permissionless, schedules can still be executed by each payer, and period close stays with each payer, so a lost keeper degrades automation, it does not freeze funds. Lenders can always withdraw and claim, including while an epoch finalization is pending |
| Keeper backup | Shay keeps an offline backup of the keeper key before renounce | There is no rotation after renounce, so the backup plan is key recovery, not a second address. A second funded address cannot take over `closeEpoch` |
| Issuer address | A dedicated address Shay controls, separate from deployer and keeper | The issuer approves payers and vendors. It cannot be rotated or revoked after renounce, so a lost issuer key means no new credentials, and a compromised issuer key can issue credentials forever. Keeping it separate from the hot keeper key limits both risks |
| Multiplier (`LO_MULTIPLIER`) | 2 | Advance limit is running total times multiplier minus outstanding. At 2, a contractor who has been paid 0.5 test USDT through Lo can advance up to 1 test USDT gross. Brief scale, and the ceiling below still bounds it |
| Advance fee (`LO_FEE_BPS`) | 500, which is 5 percent | Fee is deducted upfront and accrues to lenders pro-rata. On a 0.4 test USDT advance the fee is 0.02, visible in the demo fee claim without eating the advance |
| Invoice advance rate (`LO_ADVANCE_RATE_BPS`) | 8000, which is 80 percent | A 0.5 test USDT accepted invoice advances 0.4. The remaining 20 percent is the residual at settlement |
| Pool ceiling (`LO_CEILING`) | 5000000 micro units, which is 5 test USDT | Per-contractor aggregate advance ceiling. Ten times a 0.5 demo payment, so the demo never hits it, and a colluding payer and contractor pair can extract at most 5 test USDT from lenders |
| Invoice ceiling (`LO_INVOICE_CEILING`) | 5000000 micro units, which is 5 test USDT | Same bound for factoring, where a fake accepted invoice needs no real payment behind it. The ceiling is the whole defence, so it stays at demo scale, not production scale |

## Fee share time weighting: Shay decision

Fee shares use the record position at epoch close, with no time
weighting. Depositing just before an epoch closes earns a pro-rata share
of that whole epoch fees with no time at risk. The bounds today: deposit
is blocked while a closed epoch is unfinalized, so nobody can buy in
after the snapshot, and the keeper controls epoch length.

Proposal: keep the record position rule for this deployment. Time
weighting encrypted positions needs per lender time integrals or
repeated position snapshots, which adds HCU to every lender action and
new freeze and clamp-shape risk before the probe has even run. At demo
scale the sniped amount is a share of test fees. If Shay wants time
weighting, it is a contract change before the probe, not after deploy,
because renounce freezes the pool logic.

## How Shay approves

Shay confirms the keeper and issuer addresses and either approves the
parameter proposals above or names replacements. The deploy stage
refuses BSC testnet without `LO_KEEPER_ADDRESS` and `LO_ISSUER_ADDRESS`,
records every parameter in deployments.json, and refuses a resume with
changed parameters, so what Shay approved is what gets frozen.
