// Contract call descriptors. Each action names the exact contract and
// function from the compiled ABIs in lib/abis.ts (names centralised in
// lib/abi-names.ts), which encrypted inputs it needs, and its visibility
// row. Screens render from this table so the UI cannot drift from the
// contract surface. Execution happens through the signed in embedded
// wallet only, and only once deployments.json has real addresses. Before
// deployment every action is unavailable.
import type { ActionId } from "./visibility";
import { MAX_BATCH } from "./config";
import { FN } from "./abi-names";

export type ContractAction = {
  id: string;
  action: ActionId;
  contract: string; // key in deployments.json loContracts, or token
  functionName: string;
  title: string;
  description: string;
  encryptedInputs: string[];
  plainInputs: string[];
  // Deployment keys that must exist before this action can run. Defaults
  // to the action contract itself.
  requires?: string[];
  note?: string;
};

const OPERATOR_WARNING =
  "Warning: an operator grant has no amount cap. While it is valid the operator contract can move any amount from your confidential balance. Only Lo contracts are ever operators here, and the grant stops at the expiry you choose. Payments clamp to zero after expiry.";

export const CONTRACT_ACTIONS: ContractAction[] = [
  { id: "fund", action: "fund-treasury", contract: "token", functionName: FN.wrap, title: "Fund treasury", description: "Mints test stablecoin to your account, approves the confidential token wrapper, then wraps it into your confidential treasury balance. Three transactions, each confirmed before the next.", encryptedInputs: [], plainInputs: ["amount"] },
  { id: "unwrap", action: "unwrap", contract: "token", functionName: FN.unwrap, title: "Unwrap to test stablecoin", description: "Requests an unwrap of a confidential amount, then finalises it with the public decryption proof so the test stablecoin lands back in your account. The unwrapped amount becomes public at finalisation, by design.", encryptedInputs: ["amount"], plainInputs: [] },
  { id: "operator-router", action: "operator-grant", contract: "token", functionName: FN.setOperator, title: "Allow payments (operator grant to router)", description: "Grants the payroll router operator rights on your confidential balance until the expiry you choose. Without a live grant every payment clamps to zero. Scheduled payments stop when the grant expires.", encryptedInputs: [], plainInputs: ["operator expiry days"], requires: ["token", "payrollRouter"], note: OPERATOR_WARNING },
  { id: "operator-pool", action: "operator-grant", contract: "token", functionName: FN.setOperator, title: "Allow pool deposits (operator grant to advance pool)", description: "Grants the advance pool operator rights until the expiry you choose, so lender deposits can move. Without a live grant a deposit clamps to zero.", encryptedInputs: [], plainInputs: ["operator expiry days"], requires: ["token", "advancePool"], note: OPERATOR_WARNING },
  { id: "operator-factoring", action: "operator-grant", contract: "token", functionName: FN.setOperator, title: "Allow invoice pool deposits (operator grant to factoring)", description: "Grants the invoice factoring contract operator rights until the expiry you choose, so invoice pool deposits can move. Without a live grant a deposit clamps to zero.", encryptedInputs: [], plainInputs: ["operator expiry days"], requires: ["token", "invoiceFactoring"], note: OPERATOR_WARNING },
  { id: "pay-one", action: "pay-one", contract: "payrollRouter", functionName: FN.pay, title: "Pay one contractor", description: "One encrypted payment through policy, credential and repayment waterfall checks. The contractor is resolved from their bound invite email.", encryptedInputs: ["amount"], plainInputs: ["contractor email"] },
  { id: "pay-batch", action: "pay-batch", contract: "payrollRouter", functionName: FN.payBatch, title: `Pay batch (CSV, up to ${MAX_BATCH} per transaction)`, description: `CSV rows are split into batches of ${MAX_BATCH}, the measured HCU depth limit, and run behind one progress bar. A 50 row payroll is 25 transactions. Every email is resolved before anything is sent, and each batch result is reported on its own.`, encryptedInputs: ["amount per row"], plainInputs: ["contractor email per row"] },
  { id: "pay-invoice", action: "invoice", contract: "payrollRouter", functionName: FN.payInvoice, title: "Pay an invoice", description: "Pays an accepted invoice through the router. The factoring contract keeps its advance share and forwards the rest to the contractor.", encryptedInputs: ["amount"], plainInputs: ["invoice"] },
  { id: "schedule", action: "schedule-payment", contract: "payrollRouter", functionName: FN.schedule, title: "Schedule a payment", description: "Standing payment the keeper executes while your operator grant to the router is live. Choose a grant expiry that covers the last execution.", encryptedInputs: ["amount"], plainInputs: ["contractor email", "interval seconds", "first due date", "executions"] },
  { id: "execute-schedule", action: "schedule-payment", contract: "payrollRouter", functionName: FN.executeScheduled, title: "Execute a due schedule", description: "Runs one due scheduled payment now. Only the payer or the keeper can execute a schedule.", encryptedInputs: [], plainInputs: ["schedule"] },
  { id: "cancel-schedule", action: "schedule-payment", contract: "payrollRouter", functionName: FN.cancelSchedule, title: "Cancel a schedule", description: "Stops a standing payment. Executions already made stay made.", encryptedInputs: [], plainInputs: ["schedule"] },
  { id: "policy", action: "policy-editor", contract: "spendPolicy", functionName: FN.setPolicy, title: "Policy editor", description: "Encrypted per payment cap, window cap, reserve floor and credential requirement. Over limit payments clamp to zero and never revert.", encryptedInputs: ["per payment cap", "window cap", "reserve floor", "treasury snapshot", "require credential (true or false)", "required tier"], plainInputs: ["window length seconds"] },
  { id: "treasury-snapshot", action: "policy-editor", contract: "spendPolicy", functionName: FN.setTreasurySnapshot, title: "Refresh treasury snapshot", description: "Reserve floor is checked against this encrypted snapshot minus window spend. It is not a live balance read.", encryptedInputs: ["treasury snapshot"], plainInputs: [] },
  { id: "sealed-bid-job", action: "sealed-bid-job", contract: "sealedBidJobs", functionName: FN.postJob, title: "Post sealed bid job", description: "Encrypted reserve ceiling. Losing bids are never granted to the payer.", encryptedInputs: ["reserve ceiling"], plainInputs: ["deadline date"] },
  { id: "submit-bid", action: "submit-bid", contract: "sealedBidJobs", functionName: FN.submitBid, title: "Submit a bid", description: "Encrypted quote. Only the winning identity becomes public at award.", encryptedInputs: ["quote"], plainInputs: ["job"] },
  { id: "evaluate-bid", action: "sealed-bid-job", contract: "sealedBidJobs", functionName: FN.evaluateJob, title: "Evaluate bids", description: "After the deadline, picks the best quote under the ceiling inside the encrypted comparison. Ties go to the earliest bidder.", encryptedInputs: [], plainInputs: ["job"] },
  { id: "award-bid", action: "sealed-bid-job", contract: "sealedBidJobs", functionName: FN.awardJob, title: "Award job", description: "Makes the winning bidder public and finalises the award with the public decryption proof. Losing quotes stay encrypted.", encryptedInputs: [], plainInputs: ["job"] },
  { id: "agent", action: "agent-sub-account", contract: "spendPolicy", functionName: FN.registerAgent, title: "Register agent sub-account", description: "Sub-account with its own encrypted caps under your policy. The agent is resolved from their bound invite email.", encryptedInputs: ["daily cap", "per transaction cap"], plainInputs: ["agent email"] },
  { id: "agent-revoke", action: "agent-sub-account", contract: "spendPolicy", functionName: FN.revokeAgent, title: "Revoke agent sub-account", description: "Zeroes the agent caps and removes the registration.", encryptedInputs: [], plainInputs: ["agent email"] },
  { id: "auditor-setup", action: "accountant-books", contract: "auditorAccess", functionName: "deploy", title: "Set up accountant access", description: "Deploys your own AuditorAccess contract, then registers it on the router, policy and period totals contracts so your bookkeeping handles are granted to it. One AuditorAccess per payer, never shared.", encryptedInputs: [], plainInputs: [], requires: ["payrollRouter", "spendPolicy", "periodTotals"] },
  { id: "auditor-delegate", action: "accountant-books", contract: "auditorAccess", functionName: FN.delegate, title: "Delegate read access to accountant", description: "Delegates decryption of your books to the accountant, once per Lo contract in scope, until the expiry date you choose. Expiry and revocation are enforced by the protocol. If a scope already has that exact expiry it is reported as already set.", encryptedInputs: [], plainInputs: ["accountant email", "your auditor access address", "expiry date", "contracts in scope (comma list, blank for all)"], requires: ["payrollRouter", "spendPolicy", "periodTotals"] },
  { id: "auditor-revoke", action: "accountant-books", contract: "auditorAccess", functionName: FN.revokeDelegation, title: "Revoke accountant access", description: "Revokes delegation for the accountant on every Lo contract in scope, effective immediately.", encryptedInputs: [], plainInputs: ["accountant email", "your auditor access address", "contracts in scope (comma list, blank for all)"], requires: ["payrollRouter", "spendPolicy", "periodTotals"] },
  { id: "period-close", action: "period-close", contract: "periodTotals", functionName: FN.closePeriod, title: "Close period and publish total", description: "Closes the current period, then finalises it with the public decryption proof so one period total becomes publicly decryptable. No line items.", encryptedInputs: [], plainInputs: [] },
  { id: "advance", action: "take-advance", contract: "advancePool", functionName: FN.requestAdvance, title: "Take an advance", description: "Limit is encrypted running total times multiplier minus outstanding. An advance request is all or nothing: request an amount that fits your limit, because a request above the limit pays zero and never a partial amount. Fee is deducted upfront. The payer is resolved from their bound invite email.", encryptedInputs: ["amount"], plainInputs: ["payer email"] },
  { id: "invoice-issue", action: "invoice", contract: "invoiceFactoring", functionName: FN.issueInvoice, title: "Issue invoice", description: "Encrypted face value with a public due date and status. The payer is resolved from their bound invite email and must accept before you can factor it.", encryptedInputs: ["face value"], plainInputs: ["payer email", "due date"] },
  { id: "invoice-accept", action: "invoice", contract: "invoiceFactoring", functionName: FN.acceptInvoice, title: "Accept invoice", description: "Payer accepts an invoice before the contractor can factor it. Acceptance is public workflow state, the amount stays encrypted.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "invoice-advance", action: "invoice", contract: "invoiceFactoring", functionName: FN.advanceAgainstInvoice, title: "Advance against invoice", description: "Factoring advance against an accepted invoice, inside the per-contractor ceiling. An advance request is all or nothing: the advance amount must fit the ceiling and pool liquidity, or it pays zero and never a partial amount. An advance that clamps to zero for liquidity or the ceiling stays retryable until an advance actually lands. The retry transaction itself is public, so an observer may infer the first attempt clamped or that liquidity or the ceiling changed. Amounts, ceiling and liquidity stay encrypted.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "invoice-close", action: "invoice", contract: "invoiceFactoring", functionName: FN.closeInvoice, title: "Close invoice", description: "Closing needs both parties. Your approval is recorded now; the invoice closes when the other party also approves.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "invoice-cancel", action: "invoice", contract: "invoiceFactoring", functionName: FN.cancelInvoice, title: "Cancel invoice", description: "Contractor cancels an invoice that has not advanced.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "income-proof", action: "income-proof", contract: "incomeProof", functionName: FN.prove, title: "Create income proof", description: "Yes or no against a threshold, for one named verifier, with label and expiry. Amount is never revealed. Payer and verifier are resolved from bound invite emails.", encryptedInputs: ["threshold"], plainInputs: ["payer email", "verifier email", "label", "expiry date"] },
  { id: "income-proof-revoke", action: "income-proof", contract: "incomeProof", functionName: FN.revokeProof, title: "Revoke income proof", description: "Marks the proof invalid. A verifier who saved the result handle can still decrypt that old value, so validity is checked at view time.", encryptedInputs: [], plainInputs: ["proof"] },
  { id: "issuer-issue", action: "issuer-approve", contract: "credentialRegistry", functionName: FN.issueCredential, title: "Approve payer or vendor", description: "Encrypted approved flag and tier. Contracts check it inside the amount expression. The subject is resolved from their bound invite email.", encryptedInputs: ["approved flag (true or false)", "tier"], plainInputs: ["subject email"] },
  { id: "issuer-revoke", action: "issuer-approve", contract: "credentialRegistry", functionName: FN.revokeCredential, title: "Revoke credential", description: "Replaces the stored handle. A saved old handle can still decrypt the old value.", encryptedInputs: [], plainInputs: ["subject email"] },
  { id: "lender-deposit", action: "lender-deposit", contract: "advancePool", functionName: FN.deposit, title: "Deposit to pool", description: "Encrypted deposit into the advance pool. Needs a live operator grant to the pool first. Your position is a principal claim plus a pro-rata share of epoch fees. Depositing during an epoch shares that epoch. Deposits wait while a closed epoch is unfinalized.", encryptedInputs: ["amount"], plainInputs: [] },
  { id: "lender-withdraw", action: "lender-withdraw", contract: "advancePool", functionName: FN.withdraw, title: "Withdraw from pool", description: "Encrypted withdrawal, clamped to available liquidity. Withdrawing during an epoch forfeits that unfinalized epoch fee share to remaining lenders. Settled pending fees stay claimable. Withdrawals stay open while a closed epoch is unfinalized.", encryptedInputs: ["amount"], plainInputs: [] },
  { id: "lender-claim-fees", action: "lender-claim-fees", contract: "advancePool", functionName: FN.claimFees, title: "Claim fee share", description: "Settles and claims your pro-rata share of epoch fees. Pays the smaller of pending fees, fee reserve and liquidity, so a claim while fee cash is lent out pays partly and the rest stays pending. Principal is untouched. Claims stay open while a closed epoch is unfinalized and settle finalized epochs only.", encryptedInputs: [], plainInputs: [] },
  { id: "lender-finalize-epoch", action: "lender-finalize-epoch", contract: "advancePool", functionName: FN.finalizeEpoch, title: "Finalise closed epoch", description: "Finalising an epoch is permissionless. If a closed epoch is waiting and the keeper has not finalised it, anyone signed in can fetch the public decryption proof and finalise it here, which publishes the epoch totals, reopens deposits and moves the fee index. This card shows when an epoch is closed awaiting finalisation.", encryptedInputs: [], plainInputs: [] },
  { id: "invoice-lender-deposit", action: "lender-deposit", contract: "invoiceFactoring", functionName: FN.deposit, title: "Deposit to invoice pool", description: "Encrypted deposit into the invoice factoring pool. Needs a live operator grant to factoring first.", encryptedInputs: ["amount"], plainInputs: [] },
  { id: "invoice-lender-withdraw", action: "lender-withdraw", contract: "invoiceFactoring", functionName: FN.withdraw, title: "Withdraw from invoice pool", description: "Encrypted withdrawal, clamped to available liquidity.", encryptedInputs: ["amount"], plainInputs: [] },
];

export function actionsFor(ids: string[]): ContractAction[] {
  return ids
    .map((id) => CONTRACT_ACTIONS.find((a) => a.id === id))
    .filter((a): a is ContractAction => Boolean(a));
}

export function requiredContracts(action: ContractAction): string[] {
  return action.requires ?? [action.contract];
}

// CSV batch parsing for payer payroll upload. Rows are email,amount.
// Amounts stay in the browser and are encrypted before any transaction.
// The server never receives them.
export function parsePayrollCsv(text: string): Array<{ email: string; amount: string }> {
  const rows: Array<{ email: string; amount: string }> = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^email\s*,/i.test(trimmed)) continue; // header
    const [email, amount] = trimmed.split(",").map((s) => s.trim());
    if (!email || !amount || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Bad CSV row: ${trimmed}`);
    }
    if (!/^\d+(\.\d{1,6})?$/.test(amount)) {
      throw new Error(`Bad amount in CSV row: ${trimmed}`);
    }
    rows.push({ email: email.toLowerCase(), amount });
  }
  if (!rows.length) throw new Error("CSV has no payment rows.");
  return rows;
}

export function chunkBatch<T>(rows: T[], size = MAX_BATCH): T[][] {
  if (size <= 0) throw new Error("Batch size must be positive.");
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
