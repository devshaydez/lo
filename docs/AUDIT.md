# Self-audit (Phase 7) and pre-deploy audit fixes

Status: self-audit by the build agent, 2026-12-28, then a pre-deploy audit of commit `8b5ab6f` whose findings were fixed and reconciled on 2026-12-29, before any deployment. Nothing was deployed and no testnet transaction was sent during either audit. This is not an independent audit. Shay audits next, then the staged deployment.

Scope checked: every contract in `contracts/` against brief section 5 hard rules, app server routes, keeper, verify CLI, leak audit, deploy script and env surface. Phase 7 fixes landed in `8d5c226` (contracts) and `073e80e` (off-chain, deploy recording, regenerated gas and leak tables). Pre-deploy fixes landed across the audit contracts, deploy and app workstreams and their seam reconciliation. Regression tests are in `test/unit/AuditFixes.ts` and `test/unit/PreDeployAuditFixes.ts` plus added cases in app, keeper, deploy script, audit and CLI suites. Test counts, source against executed, are reconciled in docs/EVIDENCE.md: 182 source cases, 227 executed.

## Checked list

- ACL grants after every ciphertext update: stored handles get allowThis plus named readers. Transient grants reviewed per call site, including who can obtain them.
- Clamp instead of revert on encrypted conditions: no require reads an encrypted value. Plaintext reverts are workflow state only (status, deadline, ownership, batch size, self payment).
- Event leaks: every event reviewed. No event carries an amount or a value derived from one. Addresses, ids, counts, expiries and workflow status are public by design and listed in PRIVACY_DESIGN.md.
- Overflow and wraparound on every add, multiply and subtract, including fee and advance rate math, multiplier saturation, aggregate totals and schedule time.
- Operator and delegation expiry boundaries: keeper executes strictly before expiry with a 30 second margin, delegation expiry is ACL enforced, income proof validity is expiry checked in plaintext.
- Reentrancy and order of operations on token transfers: accounting uses transferred handles returned by the token, waterfall leg ordering, quote and confirm split, invoice settlement residual.
- Who can call what: every external function, owner powers, hook callers, keeper powers, issuer powers.
- Batch cumulative accounting: cumulative limits on the batch total, per item caps and credentials, duplicate contractors, zero and self addresses, payment id sequence.
- Advance limit formula edge cases: multiplier, aggregate ceiling across payers, liquidity, fee floor, outstanding after repayment.
- Sealed bid evaluation correctness and ties: strict less than, earliest bidder wins a tie, no bid under ceiling gives the zero address, payer cannot bid.
- Invoice settlement residual: partial settlement, overpayment residual, settlement before advance, unilateral close.
- Period and epoch finalize proof binding: checkSignatures inputs are the stored snapshot handles in order, finalized flags block replay, a proof for a different handle does not verify.
- Credential revoke effect on in-flight work: new payments read the new handle, saved old handles still decrypt the old value, stated as a limit.
- Agent caps against payer policy: agent daily and per transaction caps apply on top of payer window, reserve, per payment and credential checks.
- App server routes: invite token storage, bind race and rate limits, admin token comparison, drip guards and caps.
- Keeper idempotency and kill switch: claim records, stale claims, receipt status, retry simulation, one-shot close flags, corrupt state handling.
- Verify CLI and leak audit honesty: invalid records, missing evidence, untested rows, conditional evidence text.
- Deploy script: parameter validation before any deployment, one deploy refusal, incremental recording of addresses, code hashes and transaction hashes.

## Findings fixed

Contracts, commit `8d5c226`:

1. Credential transient handles were callable by anyone. Transient computation access is a decryption oracle through derived handles, so `approvedHandleFor` and `tierHandleFor` are now wired-router only and grant transient access to the router and the policy contract directly. No transient re-delegation chain is relied on.
2. A second issuer could overwrite another issuer credential. Replacement now requires the original issuer or the owner.
3. Self payment manufactured a running total for advances against recycled money. Pay, batch, schedule, advance, invoice issue and sealed bid self cases now revert in plaintext. Colluding payer and contractor pairs remain the stated trust limit.
4. Waterfall bypass: with balance between the net leg and the gross, the repayment leg clamped to zero at the token while the net leg landed. Net now moves only when the repayment leg moved in full.
5. Advance ceiling was per request. It is now aggregate outstanding per contractor across payers.
6. Multiplier overflow clamped every advance. The limit now saturates, still bounded by ceiling and liquidity. Fee and invoice advance math is overflow safe basis points with exact floor.
7. Fake invoices could drain factoring: anyone could name any payer and draw 80 percent of an invented face value. Advance now requires payer acceptance, no prior settlement, and not past due. Settlement consumes the advance right, so an invoice paid without an advance cannot then be factored. Close requires both parties, so neither side can block settlement unilaterally while an advance is outstanding.
8. Batch accepted zero and self contractors. Both revert in plaintext before any transfer.
9. Keeper could close any payer period and publish the total without consent. Keeper close now requires payer opt-in with `setKeeperCloseAllowed`. The payer can always close their own period.
10. Auditor grant view reported active after expiry. It now reports live status against block time.
11. Aggregate outstanding subtraction could wrap if totals had clamped on overflow. Aggregates now floor at zero.
12. Schedule next due could overflow uint64 and stick. It saturates.
13. Reentrancy guard added on fund-moving entry points and hooks in the router, pool and factoring contracts. Accounting must follow token calls to read transferred handles, so the guard is the defense if a wired token ever called back. Non-fund paths rely on caller checks, which keeps batch HCU in bounds.
14. Ownership can be renounced after wiring and verification, freezing owner setters. Renounce is a required final stage of the deploy sequence, not optional, because until it runs the owner is trusted and can rewire hooks. AuditorAccess never renounces.
15. MAX_BATCH dropped from 3 to 2. After the fixes above, a batch of 3 estimates above the mock transaction gas cap. Contract, app, visibility copy and tests all say 2, and docs/GAS.md carries the new measurements.

Off-chain, commit `073e80e`:

16. Keeper marked reverted transactions done because receipt status was never checked. Writes now simulate first and throw on a reverted receipt, so retries recheck on-chain state instead of resending blindly.
17. A keeper claim older than ten minutes blocked its job forever. Stale claims are retryable after the caller rechecked on-chain state. Corrupt keeper state now fails closed instead of forgetting every claim. State writes are atomic.
18. Period close due flag left on closed a fresh empty period every pass. Close is one-shot per state file. All closed periods are finalized, not only the latest. A just-closed epoch is finalized in the same pass when decryption is ready.
19. Keeper config accepted bad poll, retry, address and id values, and the chain client always used the BSC testnet chain object even for local 31337. Both fixed. Operator expiry margin is 30 seconds.
20. Invite bind could race itself and had no rate limit. Binds serialise in-process and the route is rate limited. Invite ttl and accountant expiry are capped. Admin token comparison is timing safe. File stores write atomically.
21. Drip global limit was 3 per day in total because both checks shared one limiter. Per address and global limits are separate, amount is capped at 0.01 tBNB, and the zero address is refused.
22. Verify CLI silently dropped invalid recorded addresses and could report nothing deployed, passed with no recorded transactions, and did not check chain id. All three now fail plainly. Artifact paths resolve from the repo, not the working directory.
23. Leak audit printed PASS for untested questions and evidence text that assumed its conclusion. Missing samples are UNTESTED and evidence is conditional on the data.
24. Deploy script recorded nothing on testnet, swallowed ceiling failure, and validated parameters after deploying. It now validates first, refuses a second deployment, and rewrites deployments.json after every step with addresses, code hashes and transaction hashes. It also wires the registry router, demo payer auditor registration and keeper close opt-in, and can set the issuer and keeper from env.

Pre-deploy audit fixes, 2026-12-29:

25. Deploy ceiling encryption used the Hardhat plugin helpers, which throw on chain 97 after every contract is deployed. Ceilings now encrypt with the fhevm SDK encryptValues call, exactly as the app does. Every wiring transaction waits for its receipt and asserts success, the script resumes from deployments.json after a mid-run failure, refuses a second full deploy, and finishes the deploy stage with a wiring read-back check. Preflight checks the compiled artifacts carry both ceiling setters, both ceilingSet flags and the router keeper before any transaction, local and testnet alike.
26. Token behaviour every payment depends on was unconfirmed. A staged operator probe (LoProbe plus LoOperatorProbe) now runs before the full deploy and confirms Privy wallet creation, drip, encryptValues acceptance, operator transfer returning a usable handle, the operator expiry boundary second, user decrypt and one delegate plus revoke, stopping on the first failure.
27. The trust table was false until renounce, and renounce was listed as optional. Renounce is now a required final stage with its own Shay approval flag and end to end confirmation, hook contracts first and the router last, owner read back per contract. AuditorAccess renounce is blocked in the contract and hard refused in the deploy script with no override. Until renounce runs the owner is trusted, stated plainly in the trust table and docs/LIMITS.md.
28. InvoiceFactoring could be drained by two colluding accounts with no real payment and no ceiling. It now has an encrypted per-contractor ceiling bounding aggregate advance outstanding across every invoice, the same pattern as AdvancePool, with a public ceilingSet flag the deploy read-back asserts. Colluding invoice pairs are bounded by that ceiling, stated in docs/LIMITS.md.
29. The pool epoch flag compared outstanding with deposits and could not detect a default, while the README sold it as a health proof. It is renamed lentWithinDeposits, the epoch snapshot also publishes liquidity and cumulative accrued fees so utilisation is visible, and every surface states the flag cannot detect a default. Epochs finalize in close order over the four snapshot handles, in the keeper, the gas script and the app wording.
30. Fees stayed in the pool and lenders held principal only. Lenders now earn pro-rata fee shares through a fee index that moves at epoch finalize. The position at epoch close is the record position: depositing during an epoch shares it, withdrawing during an epoch forfeits the unfinalized share, settled pending fees are preserved. Deposit, withdraw and claim wait while a closed epoch is unfinalized. A claim pays the smaller of pending fees, fee reserve and liquidity, so it can pay partly while fee cash is lent out.
31. A clamped invoice advance could not be retried. It now stays retryable until an advance actually lands, gated in encrypted form on advance outstanding still being zero, so a landed advance can never be drawn twice. Leak wording, exactly as implemented: an advance that does not fit liquidity or the ceiling clamps to zero and still marks the invoice advanced, with the same writes and event as a landed advance, so status does not reveal the clamp. The retry transaction itself is public, so an observer may infer the contractor believes the first attempt clamped, or is probing, and a successful retry timing may suggest liquidity or the ceiling changed. The contract never confirms the clamp, and amounts, ceiling and liquidity stay encrypted.
32. The app could not execute the core flow. Every action in lib/contracts.ts now executes through the signed in embedded wallet, including fund with mint, approve and wrap, operator grants, pay, CSV batches of 2 behind one progress bar, schedule, advance, invoice issue, accept, advance and retry, credential issue, income proof, per-payer AuditorAccess deploy and registration, delegate and revoke, period close, and lender deposit, withdraw and fee claim with a pending-fees read. Counterparty emails resolve through the invite lookup with a verified Privy session. The deploy script records the AuditorAccess creation bytecode in deployments.json so auditor setup works post-deploy with no extra env, and an env override still wins.
33. Invites and rate limits assumed one long-lived server and invite bind trusted a client-supplied email. Invite and rate-limit state now lives in Postgres, durable across restarts, hosting is one long-lived Render instance for app and keeper, invite bind email comes from the verified Privy server session, and the drip refuses a recipient that already holds tBNB and requires a verified Privy token.
34. Scheduled payments could be griefed by anyone firing executeScheduled at the due second. Only the payer or the registered keeper can execute a schedule now. A clamped run by the payer or keeper still consumes one execution, stated in docs/LIMITS.md.

## Residual risks

- Owner is fully trusted until the required renounce stage runs: rewiring any hook contract to a hostile address breaks the invariants that hook protects and can expose later running totals. See the trust table. AuditorAccess never renounces.
- The deployed cUSDCMock wrapper behavior that matters most, transferred handle transient access for the calling operator and the operator expiry boundary second, is documented and probed read-only but not transaction tested. The first end to end run after deployment must confirm both before any demo claim.
- Privy sponsorship on BSC testnet is unverified. The tBNB drip is the primary gas path and sponsorship stays opt in until proven free on testnet. Invite and rate-limit state is durable in Postgres on the one Render instance; the keeper state file lives on that same instance.
- Gas shape leaks stay flagged in docs/LEAK_AUDIT.md: clamped versus normal and approved versus not approved differ in mock gas. Repeated testnet samples after deployment decide whether they persist.
- Reserve floor uses a payer refreshed treasury snapshot, not a live balance read. A payer can set a snapshot that makes the floor meaningless for their own policy.
- Fee shares settle from the epoch fee index with floored math, so rounding dust stays in the fee reserve and total entitlements never pass epoch fees. A fee claim while fee cash is lent out pays partly.
- An invoice advance that clamps stays retryable until it lands, and the public retry transaction may suggest the first attempt clamped. A clamped scheduled execution by the payer or keeper still consumes one execution.
- HCU figures are local mock measurements until re-measured on testnet. Batch of 2 at 11,516,676 global HCU and advance at 8,427,224 sit under the 20 million per transaction limit in the mock only.
- Income proof and credential revocation cannot un-grant a saved handle. Validity state must be checked. Auditor delegation does enforce expiry and revocation in the ACL.
- Period and epoch totals, once finalized, are public forever. Closing is a publishing decision.
- Batch duplicate contractors each pass the per payment cap individually while the batch total passes cumulative caps. Multiple single payments have the same property against the per payment cap. The window cap is the cumulative bound.
- Sealed bid ties go to the earliest bidder in submission order. A zero quote under the ceiling wins.

## Trust table

The owner is trusted until ownership is renounced, and renounce is a required final stage of the deploy sequence, not an optional extra. Until renounce runs, the owner can rewire hook contracts and thereby see later running totals, as the owner row states plainly. After renounce, the wiring, issuer, keeper and parameter setters are frozen forever. AuditorAccess is never renounced: each payer keeps ownership of their own AuditorAccess so delegation can still be managed.

| Actor | Can do | Cannot do |
|---|---|---|
| Owner (deployer), until renounce | Wire and rewire contracts, set issuers, keeper, multiplier, fee, ceilings, advance rate, revoke any credential, close epochs, renounce ownership. Rewiring a hook setter such as setAdvancePool, setIncomeProof or setPeriodTotals to a contract the owner controls grants that contract persistent access to every later running total, so the owner can thereby see later running totals and each gross payment the hook receives. The owner can also swap the router policy and registry | Move user funds directly. After renounce the owner can do none of the wiring, issuer, keeper or parameter changes in the previous column |
| Issuer | Issue and revoke own credentials, decrypt flag and tier it issued | Overwrite another issuer credential, decrypt payments |
| Keeper | Execute due schedules with fixed amounts (only the payer or keeper can), close opted-in periods, close and finalize epochs in close order over four handles, finalize periods | Change amounts, decrypt anything, close a period without payer opt-in, execute at or after operator expiry through Lo checks |
| Operator grant holder (router, pool, factoring) | Move any amount from the granting holder while the grant is valid, within Lo contract logic | Act after expiry, exceed Lo contract logic |
| Payer | Set own policy and snapshot, pay, schedule, register agents, delegate auditor access, close own period, accept invoices | Decrypt contractor balance, bypass own caps through Lo, pay themselves |
| Contractor | Take advances within limit, issue invoices, create income proofs, bid | Advance against self payments or unaccepted invoices, decrypt payer policy |
| Lender | Deposit and withdraw within position and liquidity, claim pro-rata fee share, decrypt own position and pending fees | Decrypt other positions or borrower figures |
| Accountant | Decrypt delegated book handles until expiry or revocation | Move funds, decrypt after expiry or revocation |
| Verifier | Decrypt the one income proof result granted to them | Decrypt the amount or threshold |
| Public | See addresses, timing, existence, workflow status, finalized period and epoch totals, leak audit | Decrypt amounts, balances, caps, bids or positions |

## Planned deploy sequence after Shay approval

Staged order, in this order, with no step skipped. The deploy script implements the deploy, wiring, read-back and renounce stages and refuses BSC testnet without the exact Shay approval flag for each stage. Renounce is required, not optional.

1. Contract edits first, with tests, then freeze the contracts. Done for the pre-deploy fixes. The deploy script preflight checks the compiled artifacts for both ceiling setters, both ceilingSet flags and the PayrollRouter keeper setter and getter before any transaction, local or testnet, and refuses if one is missing.
2. Shay audits this file and the contracts and decides parameters (multiplier, fee, advance rate, pool ceiling, invoice ceiling), the issuer address and the keeper address. Keeper and issuer are required before the deploy stage because renounce freezes both.
3. Privy app created by Shay, app ID into host env. Deployer and keeper wallets funded with tBNB. Faucet wallet funded if the drip path is used.
4. Preflight: `npm run compile`, `npm test`, `npm run test:all`, `npm run build:app`, `npm run verify` shows pre-deployment, CI green on the exact commit to deploy.
5. Probe deploy, a few transactions, before the full deploy. Shay sets `LO_ALLOW_TESTNET_PROBE=shay-approved` and runs `script/probe.ts` against BSC testnet. It deploys LoProbe and LoOperatorProbe and records every checklist step to the probe record file, stopping on the first failure with a plain next step: Privy email sign-in creates a wallet, the drip funds it, encryptValues input is accepted, the operator transfer returns a handle the operator can add on, the operator expiry boundary second, user decrypt, and one delegate plus revoke. If any step fails, it is fixed before the real deploy is spent.
6. Set env names only from .env.example in the shell or host settings. Set `LO_ALLOW_TESTNET_DEPLOY=shay-approved` for the deploy stage only.
7. Run the deploy stage once against BSC testnet. It deploys registry, policy, router, pool, factoring, period totals, income proof, sealed bids and the demo payer AuditorAccess in that order, wires every hook setter, registers the demo auditor, opts the demo payer in to keeper close, sets keeper and issuer, and sets the encrypted pool and invoice ceilings with the fhevm SDK encryptValues call. Every transaction waits for its receipt and asserts success before the step is recorded. deployments.json is rewritten after each step with loContracts, codeHashes, transactions and deployState, so a mid-run failure resumes and skips completed steps, while a second full deploy after a completed deploy stage is refused.
8. The deploy stage finishes with a read-back wiring check before anything else runs: pool, registry, policy, factoring, period and income proof router values, every router hook setter including advancePool, invoiceFactoring, periodTotals, incomeProof and policy, the demo auditor registrations, keeper values, the issuer flag, and the ceiling handles and ceilingSet flags, asserted, not warned. A failure prints the plain failure list and unmarks the failed wire steps so a resumed run re-sends those setters.
9. Commit deployments.json immediately. Run `npm run verify` with the RPC set. It must pass chain, code hash and recorded transaction checks before anything else.
10. End to end run on testnet with demo accounts: credential issue, policy set, operator grants with short expiry, pay, batch of 2, schedule and keeper execution before expiry, advance, repayment waterfall, invoice issue, accept, advance and settle, sealed bid evaluate and award, auditor delegate, read, revoke and expiry, income proof, period close and finalize, epoch close and finalize. Record every transaction hash, label, target and expected topic into deployments.json transactions. This run confirms wrapper transferred handle access and the operator expiry boundary with real transactions.
11. Regenerate evidence: leak audit from recorded testnet transactions, gas table from testnet receipts, docs/EVIDENCE.md with explorer links, README proof section with addresses and hashes. Local tables stay labeled local.
12. Host the app and keeper on the one Render instance with Postgres and env set, apply the schema once, smoke every role screen signed in, confirm the drip or sponsor gas path with a fresh embedded wallet. The app executes every action, including lender fee claim, against the recorded deployments.json, whose AuditorAccess bytecode needs no extra env.
13. Renounce stage, required. After the end to end run passes, Shay sets `LO_E2E_PASSED=shay-approved` and `LO_ALLOW_TESTNET_RENOUNCE=shay-approved` and runs the deploy script with `LO_DEPLOY_STAGE=renounce`. The script re-runs the wiring read-back first, refuses if keeper or issuer is not recorded, then renounces ownership on the system contracts with a receipt and owner read-back per contract, hook contracts first and the router last. A resumed renounce skips contracts whose owner is already zero. AuditorAccess is never renounced and the script hard refuses it with no override flag, then reads its owner back to prove it still belongs to its payer. Until this stage runs the owner is trusted and can rewire hooks and thereby see later running totals.
14. Submission pack: video to docs/DEMO.md shot list, X thread draft for Shay approval, HackQuest form.

What would force a redeploy: a contract bug found after step 7, wrong constructor wiring that setters cannot fix (token address, router in IncomeProof is settable, registry and policy in the router are settable), a wrong ceiling or parameter is not a redeploy because setters exist, and a lost deployments.json is not a redeploy because the script records after every step and the commit in step 9 preserves it. The sequence avoids redeploy by probing the token behaviour first, validating parameters before deploying, recording incrementally, resuming after a mid-run failure, refusing a second full deploy, verifying the wiring by read-back before the end to end run, and keeping every tunable behind a setter until the required renounce.

## What remains for Shay

- Audit the contracts and this file. Decide parameters, issuer and keeper. Renounce is required, not a question; Shay sets its approval flag after the end to end run.
- Create the Privy app, enable email and Google plus embedded wallets, check fee sponsorship on BSC testnet without a card, share only the app ID. App secret goes to host env through a secure route, never chat.
- Fund deployer, keeper and faucet wallets with tBNB, or say which faucet route to use.
- Ask the organizers: prior code reuse, ID check at payout and for whom, winner selection and payment, one entry per person.
- Check the Zama bonus pool: earlier Developer Program participation under the GitHub username devshaydez.
- Approve the single deployment by setting the approval flag himself when ready.
