# Limits

Status: contracts C1 to C10 written and tested in the local FHE mock on 2026-12-28. Nothing is deployed. These limits are stated plainly so they are not discovered later as surprises.

## Trust and product limits

- The advance is only safe if the payer actually keeps paying through Lo. A payer who stops paying leaves the pool with the loss.
- An ERC-7984 operator can move any amount while the grant is valid. There is no amount cap. Only Lo contracts should ever be operators, and grants should carry a short expiry.
- Operator expiry boundary on the deployed cUSDCMock is untested because this phase sent no testnet transactions. Current OpenZeppelin source treats the operator as valid at the expiry second. Lo checks isOperator in plaintext before every transfer and clamps to zero when it returns false, and keepers must execute strictly before expiry.
- The reserve floor is checked against an encrypted treasury snapshot the payer refreshes, minus window spend. It is not a live token balance read, because future balance handles belong to the token contract and cannot be granted to the policy in advance.
- Advance fee is deducted upfront. The contractor receives amount minus fee and owes the full amount. Fees accrue into pool liquidity. Pro-rata fee distribution to lenders is not implemented: lender positions are principal claims.
- Batch payments are capped at 3 per transaction by HCU depth, measured in the mock. A batch is evaluated as a whole against cumulative limits, so one batch total over the window cap clamps every item.
- A clamped scheduled execution still consumes one execution.
- An invoice advance that clamps for liquidity still marks the invoice advanced. The contractor decrypts their own advance to see what landed.

## Access limits

- AuditorAccess is one contract per payer. Delegation is scoped per Lo contract, not per handle. A shared AuditorAccess across payers would let one payer accountant reach other books and must not be deployed that way.
- Income proof expiry and revocation are validity state the verifier must check with isValid. An ACL allow has no expiry, so a verifier who saved the result handle can still decrypt that handle later. Auditor access uses ACL delegation, where expiry and revocation are enforced by the protocol.
- Credential revocation replaces the stored handle. A subject who saved the old handle can still decrypt that old value. New payments read the new handle.
- The winning bidder identity becomes public at award so the payer can hire them. Quote amounts stay encrypted, and losing bids are never granted to the payer.
- Addresses, timing and payment existence are public. Zama protocol does not hide addresses.

## Deployment limits

- OpenZeppelin confidential contracts peer-pin fhevm solidity 0.11.1 and cannot be installed with the 0.14.9 BSC template. C1 is a minimal interface against the deployed cUSDCMock, probed read-only. The deployed wrapper behaviour that matters most, transferred handle transient access for the calling operator, follows ERC-7984 and OpenZeppelin documentation and still needs one live confirmation transaction after Shay approves deployment.
- Mock token contracts under contracts/mocks are test only and must never be deployed as part of Lo.
