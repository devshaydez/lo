# Leak audit

Run: Local mock run (Hardhat FHE mock, chain 31337, mock token). Not testnet. Regenerate after deployment from recorded testnet transactions.

Chain: 31337. Transactions analysed: 10.

Method: public data only. Logs, receipts, gas used, storage handles and timing. No keys and no decryption. Ground truth labels and amounts from the recorded run score the answers and are never used as observer features. Honest failures stay in the table.

| Question | Verdict | Evidence |
|---|---|---|
| Can I tell who was paid and when? | PUBLIC BY DESIGN | Payment event indexes payer 0x70997970c51812dc3a010c7d01b50e0d17dc79c8 and contractor 0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc with block timestamp 1798523503. Addresses, timing and payment existence are public. The amount is not in the event. |
| Can I rank payment sizes from gas or handle changes? | PASS | Gas order (pay-small > pay-repaying > pay-normal-after > pay-large > pay-clamped) does not match amount order (pay-large > pay-repaying > pay-normal-after > pay-small > pay-clamped). Running total handles are opaque 32 byte values (yes), with no size ordering in the handle values themselves. |
| Can I tell a clamped call from a normal one? | LEAKS | Clamped sample has 109 logs, Payment event present: true, log count matches a normal payment: true. Gas in this run: clamped 5014434 versus normal range 5173622 to 5351606. That is 3.1% below the normal minimum, a potential clamped signal that stays flagged until repeated testnet samples prove otherwise. Local mock gas includes cleartext FHE host execution, so testnet shape may differ. |
| Can I tell which vendors are approved? | LEAKS | CredentialIssued log counts: approved 9, not approved 9. The approved flag is not in the event. Gas differs: approved 686617 versus not approved 646805, a 6.2% gap. One pair cannot separate approval from first write order effects, so this stays flagged as a potential leak until repeated samples in both orders are recorded after deployment. |
| Can I estimate the pool balance? | PUBLIC BY DESIGN | Before epoch finalisation the liquidity handle is an opaque 32 byte value (10 samples, no plaintext amount in logs). Epoch close is present in this run and makes the epoch snapshot publicly decryptable by design once finalised: total outstanding, total deposited, liquidity and cumulative accrued fees, with the lentWithinDeposits flag and utilisation derived from them. That aggregate publication is intentional. The flag measures lent out within deposits only and cannot detect a default. Per lender and per borrower figures stay encrypted. |
| Can I tell when an advance was repaid? | PASS | AdvanceRequested is public when an advance is requested (present in this run, with payer and contractor indexed), so borrowing existence and timing are visible. RepaymentConfirmed appears in 5 of 5 payments, including payments before any advance, so it does not mark which payment repaid. The repayment amount and split stay encrypted. |

## Recorded transactions (public shape)

| Label | Gas used | Logs | Payment event | RepaymentConfirmed |
|---|---:|---:|---|---|
| credential-approved | 686617 | 9 | no | no |
| credential-not-approved | 646805 | 9 | no | no |
| pay-small | 5351606 | 116 | yes | yes |
| pay-large | 5173622 | 109 | yes | yes |
| pay-clamped | 5014434 | 109 | yes | yes |
| advance | 4313298 | 80 | no | no |
| pay-repaying | 5297022 | 109 | yes | yes |
| pay-normal-after | 5237322 | 109 | yes | yes |
| period-close | 140337 | 4 | no | no |
| epoch-close | 319026 | 5 | no | no |

This table is from a local mock run and must be regenerated after the approved deployment from recorded testnet transactions. Local mock gas includes cleartext FHE host execution and will differ on BSC testnet.
