// Contract call descriptors. Each action names the exact contract and
// function from the compiled ABIs in lib/abis.ts, which encrypted inputs
// it needs, and its visibility row. Screens render from this table so the
// UI cannot drift from the contract surface. Execution happens through
// the signed in embedded wallet only, and only once deployments.json has
// real addresses. Before deployment every action is unavailable.
import type { ActionId } from "./visibility";
import { MAX_BATCH } from "./config";

export type ContractAction = {
  id: string;
  action: ActionId;
  contract: string; // key in deployments.json loContracts, or token
  functionName: string;
  title: string;
  description: string;
  encryptedInputs: string[];
  plainInputs: string[];
  note?: string;
};

export const CONTRACT_ACTIONS: ContractAction[] = [
  { id: "fund", action: "fund-treasury", contract: "token", functionName: "wrap", title: "Fund treasury", description: "Wrap test stablecoin into the confidential token treasury balance.", encryptedInputs: [], plainInputs: ["amount"] },
  { id: "pay-one", action: "pay-one", contract: "payrollRouter", functionName: "pay", title: "Pay one contractor", description: "One encrypted payment through policy, credential and repayment waterfall checks.", encryptedInputs: ["amount"], plainInputs: ["contractor email"] },
  { id: "pay-batch", action: "pay-batch", contract: "payrollRouter", functionName: "payBatch", title: `Pay batch (CSV, up to ${MAX_BATCH} per transaction)`, description: `CSV upload is split into batches of ${MAX_BATCH}, the measured HCU depth limit. Larger payrolls run as several batches.`, encryptedInputs: ["amount per row"], plainInputs: ["contractor email per row"] },
  { id: "schedule", action: "schedule-payment", contract: "payrollRouter", functionName: "schedule", title: "Schedule a payment", description: "Standing payment the keeper executes before the operator grant expires.", encryptedInputs: ["amount"], plainInputs: ["contractor email", "interval", "executions"] },
  { id: "policy", action: "policy-editor", contract: "spendPolicy", functionName: "setPolicy", title: "Policy editor", description: "Encrypted per payment cap, window cap, reserve floor and credential requirement. Over limit payments clamp to zero and never revert.", encryptedInputs: ["per payment cap", "window cap", "reserve floor", "treasury snapshot", "require credential (true or false)", "required tier"], plainInputs: ["window length seconds"] },
  { id: "treasury-snapshot", action: "policy-editor", contract: "spendPolicy", functionName: "setTreasurySnapshot", title: "Refresh treasury snapshot", description: "Reserve floor is checked against this encrypted snapshot minus window spend. It is not a live balance read.", encryptedInputs: ["treasury snapshot"], plainInputs: [] },
  { id: "sealed-bid-job", action: "sealed-bid-job", contract: "sealedBidJobs", functionName: "postJob", title: "Post sealed bid job", description: "Encrypted reserve ceiling. Losing bids are never granted to the payer.", encryptedInputs: ["reserve ceiling"], plainInputs: ["deadline"] },
  { id: "agent", action: "agent-sub-account", contract: "spendPolicy", functionName: "registerAgent", title: "Agent sub-accounts", description: "Sub-account with its own encrypted caps under your policy.", encryptedInputs: ["daily cap", "per transaction cap"], plainInputs: ["agent label"] },
  { id: "period-close", action: "period-close", contract: "periodTotals", functionName: "closePeriod", title: "Close period and publish total", description: "Makes one period total publicly decryptable. No line items.", encryptedInputs: [], plainInputs: [] },
  { id: "advance", action: "take-advance", contract: "advancePool", functionName: "requestAdvance", title: "Take an advance", description: "Limit is encrypted running total times multiplier minus outstanding. Above limit clamps to zero. Fee is deducted upfront.", encryptedInputs: ["amount"], plainInputs: ["payer"] },
  { id: "invoice-issue", action: "invoice", contract: "invoiceFactoring", functionName: "issueInvoice", title: "Issue invoice", description: "Encrypted face value with a public due date and status.", encryptedInputs: ["face value"], plainInputs: ["payer", "due date"] },
  { id: "invoice-accept", action: "invoice", contract: "invoiceFactoring", functionName: "acceptInvoice", title: "Accept invoice", description: "Payer accepts an invoice before the contractor can factor it. Acceptance is public workflow state, the amount stays encrypted.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "invoice-advance", action: "invoice", contract: "invoiceFactoring", functionName: "advanceAgainstInvoice", title: "Advance against invoice", description: "Factoring advance. If liquidity clamps, the invoice is still marked advanced.", encryptedInputs: [], plainInputs: ["invoice"] },
  { id: "income-proof", action: "income-proof", contract: "incomeProof", functionName: "prove", title: "Create income proof", description: "Yes or no against a threshold, for one named verifier, with label and expiry. Amount is never revealed.", encryptedInputs: ["threshold"], plainInputs: ["verifier email", "label", "expiry"] },
  { id: "submit-bid", action: "submit-bid", contract: "sealedBidJobs", functionName: "submitBid", title: "Submit a bid", description: "Encrypted quote. Only the winning identity becomes public at award.", encryptedInputs: ["quote"], plainInputs: ["job"] },
  { id: "issuer-issue", action: "issuer-approve", contract: "credentialRegistry", functionName: "issue", title: "Approve payer or vendor", description: "Encrypted approved flag and tier. Contracts check it inside the amount expression.", encryptedInputs: ["approved flag", "tier"], plainInputs: ["subject email"] },
  { id: "issuer-revoke", action: "issuer-approve", contract: "credentialRegistry", functionName: "revoke", title: "Revoke credential", description: "Replaces the stored handle. A saved old handle can still decrypt the old value.", encryptedInputs: [], plainInputs: ["subject email"] },
  { id: "lender-deposit", action: "lender-deposit", contract: "advancePool", functionName: "deposit", title: "Deposit to pool", description: "Encrypted deposit. Your position is a principal claim; fee distribution is not implemented.", encryptedInputs: ["amount"], plainInputs: [] },
  { id: "lender-withdraw", action: "lender-withdraw", contract: "advancePool", functionName: "withdraw", title: "Withdraw from pool", description: "Encrypted withdrawal, clamped to available liquidity.", encryptedInputs: ["amount"], plainInputs: [] },
];

export function actionsFor(ids: string[]): ContractAction[] {
  return ids
    .map((id) => CONTRACT_ACTIONS.find((a) => a.id === id))
    .filter((a): a is ContractAction => Boolean(a));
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
    rows.push({ email, amount });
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
