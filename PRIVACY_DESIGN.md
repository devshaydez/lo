# Lo privacy design

Status: contracts C1 to C10 exist and are tested in the local FHE mock. Nothing is deployed yet, so rows describe the implemented design, not a live system. Known access limits are in `docs/LIMITS.md`.

## What stays public by design

Addresses, timing, the existence of a payment, and the token contract are public. Zama's protocol does not hide addresses.

## Data table

| Data | Where stored | Encrypted or public | Who can decrypt | For how long | How access is revoked |
|---|---|---|---|---|---|
| Payment amount | Payroll router and token | Encrypted | Payer and contractor | Until access is changed | ACL grants are per handle; new handles get new grants |
| Contractor balance | Confidential token | Encrypted | Contractor | While they hold the account | Not applicable to own balance |
| Running total per payer and contractor | Payroll router | Encrypted | Payer and contractor | While the relationship exists | New handles stop being granted |
| Spend caps and reserve floor | Spend policy | Encrypted | Payer | While the policy is active | Owner replaces the policy values |
| Vendor approval flag and tier | Credential registry | Encrypted | Issuer and subject | Until revoked | Issuer calls revoke |
| Advance limit inputs and outstanding | Advance pool and router | Encrypted | Contractor, and payer for own contractors | While an advance is open | Repayment closes the position |
| Lender position | Advance pool | Encrypted | Lender | While deposited | Withdrawal closes the position |
| Invoice face value | Invoice factoring | Encrypted | Contractor and payer | Until settled | Settlement closes the invoice |
| Sealed bids | Sealed bid jobs | Encrypted | Bidder for own bid; winning quote to payer and winner | Until award | Losing bids are never granted to the payer |
| Accountant view | Delegation on the ACL | Encrypted data, delegated read | Accountant, scoped per contract | Until the expiry the owner chose | Owner revokes the delegation |
| Income proof result | Income proof | Encrypted yes or no | Named verifier only | Until expiry | Contractor revokes |
| Period total paid | Period totals | Public after close | Anyone | Permanent once published | Cannot be unpublished; line items stay encrypted |
| Pool totals and solvency flag | Advance pool | Public after epoch close | Anyone | Permanent once published | Cannot be unpublished; positions stay encrypted |
| Addresses, timing, payment existence | Chain | Public | Anyone | Permanent | Cannot be revoked |

## Known leaks and limits

- Payment frequency is visible. Mitigation: none claimed. It is listed in the leak audit.
- Correlation by timing between a payment and an advance or repayment may be visible. Accepted limit, measured in the leak audit.
- Gas differences between branches may leak information. Contracts use clamping instead of reverting so success and failure look alike as far as FHE allows. The leak audit checks gas shape.
- Pool public totals reveal aggregate size. That is by design for solvency checks.
- A clamped advance looks the same on chain as a normal one, but the borrower can tell after decrypting their own result. That is expected.
- The advance is only safe if the payer actually pays through Lo.

## Leak audit

Planned at `audit/leak-audit.ts`. It will read only public chain data for a recorded demo run, with no keys, and publish a table of PASS, LEAKS or PUBLIC BY DESIGN per question. Honest failures stay in the table.
