// M13 visibility matrix. One shared data model drives the panel shown on
// every action. Wording is plain and matches docs/LIMITS.md: addresses,
// timing and payment existence are public by design. Amounts, balances,
// caps and quotes stay encrypted unless a row says otherwise.

export const AUDIENCES = [
  "issuer",
  "counterparty",
  "auditor",
  "lender",
  "public",
] as const;
export type Audience = (typeof AUDIENCES)[number];

export type VisibilityCell = {
  level: "sees" | "cannot-see" | "public-by-design";
  text: string;
};

export type ActionId =
  | "fund-treasury"
  | "unwrap"
  | "operator-grant"
  | "pay-one"
  | "pay-batch"
  | "schedule-payment"
  | "policy-editor"
  | "invite"
  | "sealed-bid-job"
  | "submit-bid"
  | "agent-sub-account"
  | "period-close"
  | "pool-exposure"
  | "contractor-balance"
  | "take-advance"
  | "repayment-status"
  | "invoice"
  | "income-proof"
  | "issuer-approve"
  | "lender-deposit"
  | "lender-withdraw"
  | "lender-claim-fees"
  | "lender-finalize-epoch"
  | "accountant-books"
  | "verifier-proof"
  | "public-verify";

export type VisibilityRow = {
  action: ActionId;
  title: string;
  you: string;
  cells: Record<Audience, VisibilityCell>;
};

const no = (text: string): VisibilityCell => ({ level: "cannot-see", text });
const yes = (text: string): VisibilityCell => ({ level: "sees", text });
const pub = (text: string): VisibilityCell => ({
  level: "public-by-design",
  text,
});

const publicPaymentShape = pub(
  "That a payment happened, the two addresses and the time. Not the amount.",
);
const publicTxShape = pub(
  "That this transaction happened, the addresses and the time. Not the amount.",
);

export const VISIBILITY: Record<ActionId, VisibilityRow> = {
  "fund-treasury": {
    action: "fund-treasury",
    title: "Fund treasury",
    you: "Your treasury balance after funding, decrypted for you only.",
    cells: {
      issuer: no("Your balance or funding amount."),
      counterparty: no("Your balance or funding amount."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Your balance or funding amount."),
      public: publicTxShape,
    },
  },

  unwrap: {
    action: "unwrap",
    title: "Unwrap to test stablecoin",
    you: "The unwrapped amount back in your account.",
    cells: {
      issuer: no("Your remaining confidential balance."),
      counterparty: no("Your remaining confidential balance."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Your remaining confidential balance."),
      public: pub(
        "That an unwrap happened, the address, the time and the unwrapped amount once finalised. Not your remaining balance.",
      ),
    },
  },
  "operator-grant": {
    action: "operator-grant",
    title: "Operator grant",
    you: "Which Lo contract you allowed, and until when. The grant has no amount cap while live.",
    cells: {
      issuer: no("Your balance or amounts."),
      counterparty: no("Your balance or amounts."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Your balance or amounts."),
      public: pub(
        "That an operator grant exists, the holder and operator addresses and its expiry. Not amounts.",
      ),
    },
  },
  "pay-one": {
    action: "pay-one",
    title: "Pay one contractor",
    you: "The amount you sent and your running total for this contractor.",
    cells: {
      issuer: no("The amount. The issuer only set the encrypted approval flag."),
      counterparty: yes("The amount they received and their own running total."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("The amount or who was paid beyond public addresses."),
      public: publicPaymentShape,
    },
  },
  "pay-batch": {
    action: "pay-batch",
    title: "Pay a batch (up to 2 per transaction)",
    you: "Every amount in the batch and each running total.",
    cells: {
      issuer: no("Any amount in the batch."),
      counterparty: yes("Only their own amount and their own running total."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Any amount in the batch."),
      public: pub(
        "That a batch happened, the payer address, the count (up to 2) and the time. Not the amount of any row.",
      ),
    },
  },
  "schedule-payment": {
    action: "schedule-payment",
    title: "Schedule a payment",
    you: "The scheduled amount, the contractor and the timing you chose.",
    cells: {
      issuer: no("The scheduled amount."),
      counterparty: no("The amount before it is paid. They see it once paid."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("The scheduled amount."),
      public: pub(
        "That a schedule exists, the payer and contractor addresses and execution times. Not the amount.",
      ),
    },
  },
  "policy-editor": {
    action: "policy-editor",
    title: "Spend policy",
    you: "Your caps, window, reserve floor and credential requirement.",
    cells: {
      issuer: no("Your caps or reserve floor."),
      counterparty: no("Your caps. A clamped payment looks the same on chain."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Your caps or reserve floor."),
      public: pub("That a policy was set and when. Not the values."),
    },
  },
  invite: {
    action: "invite",
    title: "Invite by email",
    you: "Who you invited, their role and any expiry you chose.",
    cells: {
      issuer: yes("Signed in users can check whether an email is a Lo user and get its wallet address, so pay by email can resolve. That lookup is rate limited and needs a verified sign in."),
      counterparty: yes("Their own invite and role."),
      auditor: no("Other invites. An accountant sees only their own expiry."),
      lender: yes("Signed in users can check whether an email is a Lo user and get its wallet address. Not amounts, balances or roles."),
      public: pub(
        "Only the later on chain step (credential, delegation or registration) with its addresses. Not the email.",
      ),
    },
  },
  "sealed-bid-job": {
    action: "sealed-bid-job",
    title: "Sealed bid job",
    you: "That bids arrived, and the winning bidder identity at award. Losing quotes stay encrypted.",
    cells: {
      issuer: no("Your reserve ceiling or any quote."),
      counterparty: yes("Their own quote. Not other quotes or your ceiling."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Your ceiling or any quote."),
      public: pub(
        "That a job was posted, bidder addresses, the deadline and the winner at award. Not quotes.",
      ),
    },
  },
  "submit-bid": {
    action: "submit-bid",
    title: "Submit a bid",
    you: "Your own quote.",
    cells: {
      issuer: no("Your quote."),
      counterparty: no("Your quote. The payer never gets losing bids."),
      auditor: no("Your quote unless the payer delegated and the handle was granted."),
      lender: no("Your quote."),
      public: pub("That you bid on this job and when. Not the quote."),
    },
  },
  "agent-sub-account": {
    action: "agent-sub-account",
    title: "Agent sub-account",
    you: "The agent cap and what it spent under your policy.",
    cells: {
      issuer: no("The agent cap."),
      counterparty: yes("Only a payment they themselves received."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("The agent cap or its spend."),
      public: pub("That an agent was registered or revoked, with addresses. Not caps."),
    },
  },
  "period-close": {
    action: "period-close",
    title: "Close a period",
    you: "Your period total and every payment behind it.",
    cells: {
      issuer: no("Line items behind the total."),
      counterparty: no("Your period total beyond the public figure, or other payments."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Line items behind the total."),
      public: pub(
        "The period total once finalised, by design. No line items.",
      ),
    },
  },
  "pool-exposure": {
    action: "pool-exposure",
    title: "Pool exposure to your contractors",
    you: "Exposure linked to your own contractors, decrypted for you.",
    cells: {
      issuer: no("Exposure figures."),
      counterparty: yes("Only their own advance and repayment state."),
      auditor: yes("Only if you delegated access that has not expired."),
      lender: no("Which contractor or payer an advance belongs to."),
      public: pub(
        "Pool lent-within-deposits flag and liquidity once an epoch is finalised. Not per contractor figures.",
      ),
    },
  },
  "contractor-balance": {
    action: "contractor-balance",
    title: "Your balance and running total",
    you: "Your balance, running total per payer and advance limit, decrypted for you.",
    cells: {
      issuer: no("Your balance or running total."),
      counterparty: yes("The payer sees payments they sent you and that running total."),
      auditor: no("Your figures unless the payer delegated and handles were granted."),
      lender: no("Your balance, running total or limit."),
      public: pub("Payment existence, addresses and timing. Not amounts."),
    },
  },
  "take-advance": {
    action: "take-advance",
    title: "Take an advance",
    you: "What landed after the fee and what you owe.",
    cells: {
      issuer: no("The advance amount."),
      counterparty: no("The amount. The payer is not told the figure."),
      auditor: no("The amount unless access was delegated and granted."),
      lender: no("Who borrowed or how much. Only pool totals at epoch close."),
      public: pub(
        "That an advance was requested, payer and contractor addresses and time. Not the amount. A clamped request looks the same.",
      ),
    },
  },
  "repayment-status": {
    action: "repayment-status",
    title: "Repayment status",
    you: "What you still owe and what the last payment repaid.",
    cells: {
      issuer: no("Your outstanding amount."),
      counterparty: no("The split between repayment and pay in their payment."),
      auditor: no("The split unless access was delegated and granted."),
      lender: no("Who repaid or how much."),
      public: pub(
        "That a payment happened. Not whether any of it repaid an advance.",
      ),
    },
  },
  invoice: {
    action: "invoice",
    title: "Invoice and invoice advance",
    you: "The face value, any advance against it and settlement state.",
    cells: {
      issuer: no("The face value."),
      counterparty: yes("The payer sees the invoice they must pay, not your advance split."),
      auditor: no("Face value unless access was delegated and granted."),
      lender: no("The face value or who advanced."),
      public: pub(
        "That an invoice exists, contractor and payer addresses, due date and status. Not the value.",
      ),
    },
  },
  "income-proof": {
    action: "income-proof",
    title: "Income proof",
    you: "The threshold, label, verifier and expiry you chose.",
    cells: {
      issuer: no("The result or your income."),
      counterparty: no("The result. Your payer is not the verifier unless you name them."),
      auditor: no("The result unless you name them as verifier."),
      lender: no("The result or your income."),
      public: pub(
        "That a proof exists for a contractor and verifier, with expiry state. Not the yes or no result.",
      ),
    },
  },
  "issuer-approve": {
    action: "issuer-approve",
    title: "Approve or revoke a credential",
    you: "Credentials you issued, as encrypted flags and tiers.",
    cells: {
      issuer: yes("Other issuers see only their own issued credentials."),
      counterparty: no("Whether a vendor is approved. The flag stays encrypted."),
      auditor: no("Approval flags unless access was delegated and granted."),
      lender: no("Which vendors are approved."),
      public: pub(
        "That a credential was issued or revoked for an address, and by which issuer. Not the approved flag or tier.",
      ),
    },
  },
  "lender-deposit": {
    action: "lender-deposit",
    title: "Deposit to the pool",
    you: "Your own position and settled pending fee share, decrypted for you. Depositing during an epoch shares that epoch fees.",
    cells: {
      issuer: no("Your deposit amount."),
      counterparty: no("Your deposit amount."),
      auditor: no("Your position unless access was delegated and granted."),
      lender: no("Other lenders see only their own position."),
      public: pub("That a deposit happened and the lender address. Not the amount."),
    },
  },
  "lender-withdraw": {
    action: "lender-withdraw",
    title: "Withdraw from the pool",
    you: "Your remaining position. A withdrawal over available liquidity clamps. Withdrawing during an epoch forfeits that unfinalized epoch fee share; settled pending fees stay claimable.",
    cells: {
      issuer: no("Your withdrawal amount."),
      counterparty: no("Your withdrawal amount."),
      auditor: no("Your position unless access was delegated and granted."),
      lender: no("Other lenders see only their own position."),
      public: pub("That a withdrawal happened and the lender address. Not the amount."),
    },
  },
  "lender-claim-fees": {
    action: "lender-claim-fees",
    title: "Claim fee share",
    you: "Your settled pending fees, decrypted for you. A claim pays the smaller of pending fees, fee reserve and liquidity, so it can pay partly while fee cash is lent out and the rest stays pending.",
    cells: {
      issuer: no("Your fee share or claim amount."),
      counterparty: no("Your fee share or claim amount."),
      auditor: no("Your fee share unless access was delegated and granted."),
      lender: no("Other lenders see only their own fee share."),
      public: pub("That a fee claim happened and the lender address. Not the amount, and the same event fires whether it pays in full, partly or zero."),
    },
  },
  "lender-finalize-epoch": {
    action: "lender-finalize-epoch",
    title: "Finalise closed epoch",
    you: "The published epoch totals once finalised, and your own position and fee share as before.",
    cells: {
      issuer: yes("The same published epoch totals as everyone."),
      counterparty: yes("The same published epoch totals as everyone."),
      auditor: yes("The same published epoch totals as everyone."),
      lender: yes("The same published epoch totals. Other lenders positions stay encrypted."),
      public: pub("The epoch snapshot once finalised: lent-within-deposits flag, outstanding, deposited, liquidity, cumulative accrued fees and utilisation, plus who finalised it and when. No per lender or per borrower figure."),
    },
  },
  "accountant-books": {
    action: "accountant-books",
    title: "Accountant read only books",
    you: "What the owner delegated, until the expiry date. Read only.",
    cells: {
      issuer: no("The books."),
      counterparty: no("That you are reading, beyond the public delegation record."),
      auditor: yes("Other accountants see only what was delegated to them."),
      lender: no("The books."),
      public: pub(
        "That a delegation exists for an accountant address, its contract scope and expiry. Not the figures.",
      ),
    },
  },
  "verifier-proof": {
    action: "verifier-proof",
    title: "Verifier proof view",
    you: "One yes or no result, its label and expiry. Never the amount.",
    cells: {
      issuer: no("The result."),
      counterparty: no("The result, unless they are the named verifier."),
      auditor: no("The result, unless they are the named verifier."),
      lender: no("The result."),
      public: pub("That the proof exists and whether it is still valid. Not the result."),
    },
  },
  "public-verify": {
    action: "public-verify",
    title: "Public verify page",
    you: "Period totals, the pool lent-within-deposits flag, liquidity, cumulative accrued fees and utilisation, contract addresses and code hashes. The flag cannot detect a defaulting payer.",
    cells: {
      issuer: yes("The same public figures as everyone."),
      counterparty: yes("The same public figures as everyone."),
      auditor: yes("The same public figures, plus delegated books if any."),
      lender: yes("The same public figures as everyone."),
      public: pub("Period totals and the pool epoch snapshot once finalised: lent-within-deposits flag, outstanding, deposited, liquidity, cumulative accrued fees and utilisation. No line items."),
    },
  },
};

export function visibilityFor(action: ActionId): VisibilityRow {
  return VISIBILITY[action];
}

export function allActions(): ActionId[] {
  return Object.keys(VISIBILITY) as ActionId[];
}
