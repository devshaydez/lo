# Lo privacy design

Status: contracts C1 to C10 are built and tested in the local FHE mock, and the Phase 7 plus pre-deploy audit fixes are in. Nothing is deployed yet, so this document describes the implemented design, not a live system. Rows are checked against the contract code in docs/AUDIT.md. Known access limits are in docs/LIMITS.md and measured observer leakage is in docs/LEAK_AUDIT.md.

Plain statement first: Zama FHE encrypts values. It does not hide addresses. Anyone watching the chain sees which addresses transacted, when, how often, and which Lo contract they used. Amounts, balances, caps and quotes stay encrypted.

## Public by design

- Addresses of every payer, contractor, issuer, lender, accountant, verifier, bidder and keeper.
- Timing and existence of every payment, advance, deposit, withdrawal, credential issue and revoke, schedule, invoice, bid, delegation and proof.
- The token contract and every Lo contract address.
- Workflow status: invoice status and due date, job deadline and bid count, schedule interval and executions left, delegation expiry, income proof label and expiry, policy window timing.
- The winning bidder identity at award, so the payer can hire them.
- Finalized period totals and pool epoch totals, once the payer or pool chose to close them. Permanent.
- Batch size, up to 2 per transaction, and the count of payments in a batch.
- Encrypted handle values in storage and in token transfer events. Handles are opaque 32 byte values. Seeing a handle is not decrypting it, decryption needs an ACL grant.

## Data table

| Data | Where stored | Encrypted or public | Who can decrypt | For how long | How access is revoked |
|---|---|---|---|---|---|
| Payment amount | Payroll router last payment handle and token balances | Encrypted | Payer and contractor | Until superseded by the next payment handle | New payments write new handles. Saved old handles still decrypt old values |
| Contractor and payer token balance | Confidential token wrapper | Encrypted | The holder only | While the account holds funds | Not applicable to own balance |
| Running total per payer and contractor | Payroll router | Encrypted | Payer, contractor, wired advance pool, wired income proof contract, payer registered AuditorAccess | While the relationship exists | Rewiring stops new grants. Saved handles still decrypt old totals |
| Scheduled payment amount | Payroll router | Encrypted | Payer and contractor | Until the schedule ends | Cancel stops execution. The amount handle stays decryptable by both |
| Per payment cap, window cap, spent in window, reserve floor, treasury snapshot, credential requirement, required tier | Spend policy | Encrypted | Payer and payer registered AuditorAccess | While the policy exists | Payer replaces values. Spent in window resets when the window rolls |
| Agent daily cap, per transaction cap, spent today | Spend policy | Encrypted | Payer and the agent | While the agent is registered | Payer revokes the agent, caps go to zero and the agent is deregistered |
| Vendor approved flag and tier | Credential registry | Encrypted | Issuer and subject | Until revoked or replaced by the same issuer | Issuer or owner revokes, stored handle becomes encrypted false. Saved old handles still decrypt the old value |
| Advance outstanding per payer and contractor, and aggregate per contractor | Advance pool | Encrypted | Contractor and payer for the pair handle, contractor for the aggregate | While an advance is open | Repayment reduces it. Handles update on every change |
| Last advance net received | Advance pool | Encrypted | Contractor | Until the next advance | Superseded by the next advance handle |
| Advance ceiling | Advance pool | Encrypted, ceilingSet flag public | Owner | Until the owner replaces it | Owner sets a new ceiling |
| Invoice advance ceiling | Invoice factoring | Encrypted, ceilingSet flag public | Owner | Until the owner replaces it | Owner sets a new ceiling |
| Lender pending fee share | Advance pool | Encrypted | The lender only | Until claimed | Claim pays it down, partly while fee cash is lent out |
| Fee index | Advance pool | Public plaintext, moves only at epoch finalize | Anyone | Permanent | Derived from published epoch totals, no per lender figure |
| Pool liquidity, total deposited, total outstanding, cumulative accrued fees | Advance pool | Encrypted, snapshot public after epoch finalize with lentWithinDeposits flag and utilisation | Owner before finalize, anyone for finalized epoch snapshot | Epoch snapshot permanent once finalized | Cannot unpublish a finalized epoch. Live handles keep updating |
| Lender position in pool and in factoring | Advance pool, invoice factoring | Encrypted | The lender only | While deposited | Withdrawal reduces it |
| Invoice face value and advance outstanding | Invoice factoring | Encrypted | Contractor and payer | Until settled and closed | Settlement reduces outstanding. Face handle stays decryptable by both |
| Invoice acceptance, settlement started, close approvals, status, due date | Invoice factoring | Public | Anyone | Permanent | Not revocable. This is workflow state, not an amount |
| Sealed bid reserve ceiling | Sealed bid jobs | Encrypted | Payer | While the job exists | Not revocable after posting |
| Sealed bid quotes | Sealed bid jobs | Encrypted | Each bidder for their own quote only | While the job exists | Losing bids are never granted to the payer or anyone else |
| Winning quote | Sealed bid jobs | Encrypted | Payer from evaluation, winner from award finalization | While the job exists | Not revocable once granted |
| Winning bidder identity | Sealed bid jobs | Encrypted until award, public after | Anyone after award finalization | Permanent after award | Cannot be unpublished |
| Accountant book view | ACL delegation through one AuditorAccess per payer | Encrypted data, delegated read | Accountant, scoped per Lo contract, only handles granted to that payer AuditorAccess | Until the expiry the payer chose | Payer revokes, or expiry passes. ACL enforces both, including handles already seen |
| Income proof yes or no | Income proof | Encrypted | Named verifier only. The contractor is not granted the result | Validity until expiry or revocation | Contractor revokes validity. A saved handle can still be decrypted, so verifiers must check isValid |
| Income proof threshold | Income proof computation only, not stored | Encrypted input | Nobody after creation | Not stored | Not applicable |
| Period total paid | Period totals | Encrypted until close, public after finalize | Payer and payer AuditorAccess before close, anyone after finalize | Permanent once finalized | Cannot be unpublished. Line items stay encrypted |
| Invite email, role, expiry, bound wallet | App server Postgres store, durable across restarts | Server side plaintext, token stored as hash only, email from verified Privy session | Server operator, and any signed in user through the lookup: signed in users can check whether an email is a Lo user and get its wallet address, which is how pay by email resolves. The lookup is rate limited and needs a verified Privy session. It returns the wallet address only, no amounts, balances or roles | Until bound, expired or revoked | Invite expiry and one-time token. No amounts are stored server side |
| Keeper schedule ids, operator expiry, job keys | Keeper config and state file | Server side plaintext | Keeper operator | While configured | Kill switch, config removal. No amounts or keys beyond the keeper gas wallet |
| Addresses, timing, payment existence, token contract | Chain | Public | Anyone | Permanent | Cannot be revoked |

## Who sees what, in one pass

- The payer sees their own treasury, policy, payments, running totals and pool exposure to their contractors. They do not see contractor balances or lender positions.
- The contractor sees their balance, running totals, advances, invoices and own bids. They do not see payer caps or the advance ceiling.
- The issuer sees credentials it issued. It does not see payments.
- The lender sees their own position, settled pending fee share and the public epoch snapshot. They do not see any borrower, payment or advance figure.
- The accountant sees the delegated books until expiry. They cannot move funds.
- The verifier sees one yes or no. They do not see the amount or the threshold.
- The keeper sees schedule ids, timing and public totals. It decrypts nothing. Only the payer or the registered keeper can execute a due schedule.
- The public sees addresses, timing, existence, workflow status and finalized totals.
- Signed in users can check whether an email is a Lo user and get its wallet address through the rate limited lookup, so pay by email can resolve. Anyone with an account can therefore test an email for Lo membership and learn the wallet behind it. Amounts, balances and roles are not returned.

## Known leaks and mitigation or accepted limit

- Payment frequency and counterparty graph are visible. Mitigation: none claimed. Listed in the leak audit as public by design.
- Correlation by timing between a payment, an advance request and later payments may be visible. AdvanceRequested is public with payer and contractor indexed, so borrowing existence and timing are visible. RepaymentConfirmed fires on every payment while the pool is wired, including payments with no advance, so it does not mark which payment repaid. The split stays encrypted.
- Gas differences between branches. Contracts clamp instead of reverting so success and failure have the same events and writes as far as FHE allows. The local mock leak audit still flags two rows as LEAKS: a clamped payment used about 3.1 percent less gas than the normal range, and an approved credential issue used about 6.2 percent more gas than a not approved issue in one pair. Both stay flagged until repeated testnet samples after deployment prove otherwise. Mock gas includes cleartext FHE host execution, so testnet shape may differ.
- Log count differences. A payment that moves funds emits more token and ACL logs than a clamped zero payment in the mock run. Event shape matches, log count does not always. This is part of the clamped LEAKS row.
- Pool epoch snapshot reveals aggregate size after finalization: outstanding, deposited, liquidity, cumulative accrued fees, lentWithinDeposits flag and utilisation. That is by design. The flag cannot detect a default, liquidity shows the cash actually available. Per lender and per borrower figures stay encrypted.
- Period totals reveal one payer aggregate per closed period. Closing is the payer choice, or the keeper with payer opt-in. Line items stay encrypted.
- A clamped advance looks the same on chain as a normal one, but the borrower can tell after decrypting their own result. That is expected. The same holds for clamped payments and withdrawals. An invoice advance that clamps stays retryable until an advance actually lands, and the retry transaction itself is public: an observer may infer the first attempt clamped, or is probing, and a successful retry timing may suggest liquidity or the ceiling changed. The contract never confirms the clamp, and amounts, ceiling and liquidity stay encrypted.
- Credential issuance and revocation are public events with subject and issuer indexed. The approved flag and tier stay encrypted, but the existence of a credential relationship is visible.
- Agent registration links payer and agent addresses publicly. Caps stay encrypted.
- Delegation links payer AuditorAccess, accountant and contract publicly, with expiry. Book contents stay encrypted.
- Invoice acceptance links payer and invoice publicly. Face value stays encrypted. A colluding contractor and payer pair can manufacture an accepted invoice with no real payment; the encrypted per-contractor ceiling bounds what that pair can extract from lenders.
- Operator grants are public with expiry. Anyone can see that a payer authorized the router until a date. The operator can move any amount while valid, so only Lo contracts should ever be operators.
- The advance is only safe if the payer actually pays through Lo. A payer who stops paying leaves the pool with the loss. Colluding payer and contractor pairs can manufacture running totals with real payments and draw against them. Self payment is blocked, collusion is the stated trust limit.

## Leak audit

`audit/leak-audit.ts` reads only public data for a recorded run, with no keys and no decryption, and answers six observer questions as PASS, LEAKS, PUBLIC BY DESIGN or UNTESTED. The committed table in docs/LEAK_AUDIT.md is a local mock run, labeled as such, with the two LEAKS rows kept. It must be regenerated from recorded testnet transactions after the approved deployment.
