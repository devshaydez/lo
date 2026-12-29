# How Lo behaves

Lo is built for BNB Smart Chain testnet with Zama FHE. This page says what the system does and what it does not do, in one line each. Status: built and tested locally, nothing deployed yet. Full findings and residual risks are in docs/AUDIT.md.

## Rules

- A payment that fails a policy, credential or balance check clamps to zero and writes the same state and event as one that passes.
- Sealed-bid ties go to the earliest bidder. A zero quote under the ceiling wins. The payer cannot bid on their own job. The winning bidder identity becomes public at award so the payer can hire them, and losing bids are never granted to the payer.
- Closing a period or epoch publishes its total. Totals stay encrypted until the payer chooses to close. Keeper period close needs payer opt-in, because closing publishes the total.
- Epoch close publishes outstanding, deposited, liquidity and cumulative accrued fees once finalised, with the lentWithinDeposits flag and utilisation derived from them. The flag measures gross outstanding against deposits only and cannot detect a default. Liquidity is published alongside so the cash actually available is visible.
- Epochs finalize in close order, because the fee index increment is the fee delta since the previous finalized epoch.
- Lenders earn pro-rata fee shares. The position held at epoch close is the record position for that epoch fees: depositing during an epoch shares that epoch, withdrawing during an epoch forfeits the unfinalized epoch share to remaining lenders, and settled pending fees are preserved either way. Depositing after an epoch is finalized cannot claim that epoch.
- Deposit, withdraw and fee claim wait while a closed epoch is unfinalized, so no position changes between the close snapshot and the fee index update. Finalize is permissionless.
- A fee claim pays the smaller of pending fees, fee reserve and liquidity. A claim while fee cash is lent out pays partly and the rest stays pending for a later claim. Rounding dust stays in the fee reserve.
- A standing payment stops when the payer's operator grant expires. Only the payer or the registered keeper can execute a due schedule, so a stranger cannot burn a period. A clamped execution by the payer or keeper still consumes one execution.
- An invoice advance needs the payer to accept the invoice first, and cannot happen after the due date or after any settlement payment. Closing an invoice needs both parties.
- An invoice advance that does not fit liquidity or the per-contractor ceiling clamps to zero and still marks the invoice advanced, with the same writes and event as a landed advance, so status does not reveal the clamp. The invoice stays retryable until an advance actually lands: a retry is gated in encrypted form on advance outstanding still being zero, so a landed advance can never be drawn twice and a clamped attempt can be retried after the pool is funded or the ceiling is raised. Leak tradeoff, stated plainly: the retry transaction itself is public, so an observer may infer the contractor believes the first attempt clamped, or is probing, and a successful retry timing may suggest liquidity or the ceiling changed. The contract never confirms the clamp, and amounts, ceiling and liquidity stay encrypted.
- A colluding contractor and payer pair can manufacture an accepted invoice with no real payment. The encrypted per-contractor ceiling bounds aggregate advance outstanding across every invoice for that contractor, so the ceiling is the bound on what that pair can extract from lenders. The same ceiling pattern bounds pool advances, and self payment is blocked on chain.
- Batches run up to 2 payments per transaction, the measured HCU limit. The app splits larger payrolls into batches of 2 behind one progress bar, so a 50 row payroll is 25 transactions. A batch is evaluated as a whole against cumulative limits, so one batch total over the window cap clamps every item. Duplicate contractors in a batch each pass the per payment cap individually, the window cap is the cumulative bound.
- Auditor access is one AuditorAccess contract per payer, delegated per Lo contract, and expires on the date the owner chose. A shared AuditorAccess across payers must not be deployed, because one payer accountant could reach other books.
- The reserve floor is checked against an encrypted treasury snapshot the payer refreshes, minus window spend. It is not a live token balance read, so a payer can set a snapshot that makes their own floor meaningless.
- Counterparty emails resolve to bound embedded wallets through the invite lookup, which requires a verified Privy session. Invite bind email comes from the verified Privy server session, never from the request body. Invite and rate-limit state lives in Postgres, durable across restarts and instances.
- The owner is trusted until the required renounce stage runs: rewiring a hook contract to a contract the owner controls would grant it access to later running totals. Renounce is a required final stage of the deploy sequence, after wiring read-back and the end to end run. AuditorAccess never renounces, so each payer keeps managing their own delegation.

## What Lo does not hide

- Addresses, timing and the existence of a payment are public on-chain.
- Someone who saved an encrypted handle can still decrypt that value after revocation or expiry. Zama's access control cannot un-grant it. Auditor delegation is enforced by the protocol and does expire. Income proof and credential validity must be checked at view time, because a saved handle still decrypts the old value.
- An ERC-7984 operator can move any amount while its grant is valid. Only Lo contracts are ever operators, and grants carry a short expiry.
- An advance is only safe if the payer keeps paying through Lo. A payer who stops paying leaves the pool with the loss. Colluding payer and contractor pairs can manufacture running totals with real payments and draw against them.
- The operator expiry boundary on the deployed cUSDCMock is untested because no testnet transaction has been sent. Lo checks isOperator in plaintext before every transfer and clamps to zero when it returns false, and the keeper executes strictly before expiry with a 30 second margin. The staged probe confirms the boundary second before the full deploy.

## Deployment

- Lo contracts are deployed once, by script, in staged order: contract edits, deploy script, operator probe, full deploy with wiring read-back, end to end run, verify, then the required renounce. Every address and transaction hash is recorded in `deployments.json`, including the AuditorAccess creation bytecode the app needs for per-payer auditor setup. `npm run verify` checks them against the chain.
- The app and keeper host on one long-lived Render instance, with Postgres for invites and rate limits. Nothing is provisioned yet. Serverless hosting is not used, because invite records and drip limits must survive restarts and must not reset per invocation.
- Mock tokens under `contracts/mocks` are test-only and are never deployed. The deployed token behaviour that payments depend on, transferred handle access for the calling operator, is confirmed by the probe before the full deploy.
- Gas and HCU figures are local mock measurements until testnet figures replace them. The leak table is a local mock run with two LEAKS rows kept, regenerated from recorded testnet transactions after deployment.
