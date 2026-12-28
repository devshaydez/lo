# Limits

Status: contracts C1 to C10 built and tested in the local FHE mock, Phase 7 self-audit fixes in, 2026-12-28. Nothing is deployed. These limits are stated plainly so they are not discovered later as surprises. Full findings and residual risks are in docs/AUDIT.md.

## Trust and product limits

- The advance is only safe if the payer actually keeps paying through Lo. A payer who stops paying leaves the pool with the loss. Colluding payer and contractor pairs can manufacture running totals with real payments. Self payment is blocked on chain.
- An ERC-7984 operator can move any amount while the grant is valid. There is no amount cap. Only Lo contracts should ever be operators, and grants should carry a short expiry.
- Operator expiry boundary on the deployed cUSDCMock is untested because no testnet transaction has been sent. Current OpenZeppelin source treats the operator as valid at the expiry second. Lo checks isOperator in plaintext before every transfer and clamps to zero when it returns false, and the keeper executes strictly before expiry with a 30 second margin.
- The reserve floor is checked against an encrypted treasury snapshot the payer refreshes, minus window spend. It is not a live token balance read, because future balance handles belong to the token contract and cannot be granted to the policy in advance. A payer can set a snapshot that makes their own floor meaningless.
- Advance fee is deducted upfront. The contractor receives amount minus fee and owes the full amount. Fees accrue into pool liquidity. Pro-rata fee distribution to lenders is not implemented: lender positions are principal claims.
- Batch payments are capped at 2 per transaction after the audit fixes, measured in the mock. A batch is evaluated as a whole against cumulative limits, so one batch total over the window cap clamps every item. Duplicate contractors in a batch each pass the per payment cap individually, the window cap is the cumulative bound.
- A clamped scheduled execution still consumes one execution. Schedules that fall behind can execute back to back until caught up, bounded by executions left and policy caps.
- An invoice advance that clamps for liquidity still marks the invoice advanced and cannot be retried. The contractor decrypts their own advance to see what landed.
- Invoice advance requires payer acceptance and cannot happen after the due date or after any settlement payment. Closing an invoice needs both parties.
- Sealed bid ties go to the earliest bidder. A zero quote under the ceiling wins. The payer cannot bid on their own job.
- Owner powers are broad until ownership is renounced: rewiring, issuers, keeper, parameters and ceiling. See the trust table in docs/AUDIT.md.

## Access limits

- AuditorAccess is one contract per payer. Delegation is scoped per Lo contract, not per handle. A shared AuditorAccess across payers would let one payer accountant reach other books and must not be deployed that way.
- Keeper period close requires payer opt-in, because closing publishes the period total.
- Income proof expiry and revocation are validity state the verifier must check with isValid. An ACL allow has no expiry, so a verifier who saved the result handle can still decrypt that handle later. Auditor access uses ACL delegation, where expiry and revocation are enforced by the protocol.
- Credential revocation replaces the stored handle. A subject who saved the old handle can still decrypt that old value. New payments read the new handle.
- The winning bidder identity becomes public at award so the payer can hire them. Quote amounts stay encrypted, and losing bids are never granted to the payer.
- Addresses, timing and payment existence are public. Zama protocol does not hide addresses.
- Invite bind email is client supplied until Privy server session checks are wired. The invite token is the secret. File invite and keeper stores are single instance.
- Counterparty email resolution in the app is blocked until Privy session checks exist. Amount-only actions execute, counterparty actions stop with a plain message.

## Deployment limits

- OpenZeppelin confidential contracts peer-pin fhevm solidity 0.11.1 and cannot be installed with the 0.14.9 BSC template. C1 is a minimal interface against the deployed cUSDCMock, probed read-only. The deployed wrapper behaviour that matters most, transferred handle transient access for the calling operator, follows ERC-7984 and OpenZeppelin documentation and still needs one live confirmation transaction after Shay approves deployment.
- Mock token contracts under contracts/mocks are test only and must never be deployed as part of Lo.
- Gas and leak tables are local mock measurements. Testnet shape may differ, and the two LEAKS rows stay flagged until repeated testnet samples decide.
