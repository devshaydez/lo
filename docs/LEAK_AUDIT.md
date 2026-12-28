# Leak audit

Run: Local mock run (Hardhat FHE mock, chain 31337, mock token). Not testnet. Regenerate after deployment from recorded testnet transactions.

Chain: 31337. Transactions analysed: 10.

Method: public data only. Logs, receipts, gas used, storage handles and timing. No keys and no decryption. Ground truth labels and amounts from the recorded run score the answers and are never used as observer features. Honest failures stay in the table.

| Question | Verdict | Evidence |
|---|---|---|
| Can I tell who was paid and when? | PUBLIC BY DESIGN | Payment event indexes payer 0x70997970c51812dc3a010c7d01b50e0d17dc79c8 and contractor 0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc with block timestamp 1798498294. Addresses, timing and payment existence are public. The amount is not in the event. |
| Can I rank payment sizes from gas or handle changes? | PASS | Gas order (pay-small > pay-repaying > pay-normal-after > pay-large > pay-clamped) does not match amount order (pay-large > pay-repaying > pay-normal-after > pay-small > pay-clamped). Running total handles are opaque 32 byte values that change each payment (yes), with no size ordering. Gas varies, but not with amount in this run. |
| Can I tell a clamped call from a normal one? | LEAKS | Event and log shape match normal payments (95 logs, Payment event present: true). Gas differs in this run: clamped 4480868 versus normal range 4620192 to 4795684, 3.0% below the normal minimum. That gas gap is a potential clamped signal and stays flagged until repeated testnet samples prove otherwise. Local mock gas includes cleartext FHE host execution, so testnet shape may differ. Log shape same as a normal payment: true. |
| Can I tell which vendors are approved? | LEAKS | CredentialIssued event shape is identical (9 logs each) and the approved flag is not in the event. Gas differs: approved 686370 versus not approved 646546, a 6.2% gap. One pair cannot separate approval from first write order effects, so this stays flagged as a potential leak until repeated samples in both orders are recorded after deployment. |
| Can I estimate the pool balance? | PUBLIC BY DESIGN | Before epoch finalisation the liquidity handle is an opaque 32 byte value (10 samples, no plaintext amount in logs). Epoch close is present in this run and makes total outstanding versus total deposited publicly decryptable by design once finalised. That solvency total is intentional. Per lender and per borrower figures stay encrypted. |
| Can I tell when an advance was repaid? | PASS | AdvanceRequested is public when an advance is requested (present in this run, with payer and contractor indexed), so borrowing existence and timing are visible. RepaymentConfirmed appears in 5 of 5 payments, including payments before any advance, so it does not mark which payment repaid. The repayment amount and split stay encrypted. |

## Recorded transactions (public shape)

| Label | Gas used | Logs | Payment event | RepaymentConfirmed |
|---|---:|---:|---|---|
| credential-approved | 686370 | 9 | no | no |
| credential-not-approved | 646546 | 9 | no | no |
| pay-small | 4795684 | 101 | yes | yes |
| pay-large | 4620192 | 95 | yes | yes |
| pay-clamped | 4480868 | 95 | yes | yes |
| advance | 3610803 | 64 | no | no |
| pay-repaying | 4743592 | 95 | yes | yes |
| pay-normal-after | 4683856 | 95 | yes | yes |
| period-close | 140337 | 4 | no | no |
| epoch-close | 204764 | 3 | no | no |

This table is from a local mock run and must be regenerated after the approved deployment from recorded testnet transactions. Local mock gas includes cleartext FHE host execution and will differ on BSC testnet.
