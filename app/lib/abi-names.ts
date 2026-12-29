// Centralised contract and function names for the app execution layer.
//
// The contracts workstream is changing semantics concurrently with this
// app work: the AdvancePool solvent flag becomes a lent-within-deposits
// flag with liquidity in the epoch snapshot, InvoiceFactoring gains a
// per-contractor ceiling and a retryable clamped advance, lenders gain
// pro-rata fee shares, and executeScheduled is restricted to the payer or
// the keeper. Those changes are internal to the contracts or read-only
// epoch fields, so no user action below changes shape. If a function name
// does change in that workstream, this module is the one place to update,
// together with regenerating lib/abis.ts from artifacts.
//
// Assumptions coded against, to confirm at merge time:
// - Epoch snapshot read fields are named for lent-within-deposits plus
//   liquidity, never solvency. The app does not call epoch getters yet.
// - A clamped invoice advance stays retryable, so advanceAgainstInvoice
//   can be sent again for the same invoice id.
// - executeScheduled only succeeds for the payer or the keeper, so the
//   app offers it on the payer screen only and never impersonates a keeper.
// - Fee shares accrue inside AdvancePool; lender deposit and withdraw
//   keep their current signatures.

export const FN = {
  wrap: "wrap",
  unwrap: "unwrap",
  finalizeUnwrap: "finalizeUnwrap",
  setOperator: "setOperator",
  underlying: "underlying",
  mint: "mint",
  approve: "approve",
  pay: "pay",
  payBatch: "payBatch",
  payInvoice: "payInvoice",
  schedule: "schedule",
  executeScheduled: "executeScheduled",
  cancelSchedule: "cancelSchedule",
  setPolicy: "setPolicy",
  setTreasurySnapshot: "setTreasurySnapshot",
  registerAgent: "registerAgent",
  revokeAgent: "revokeAgent",
  setAuditorAccess: "setAuditorAccess",
  delegate: "delegate",
  revokeDelegation: "revoke",
  auditorExpiryOf: "expiryOf",
  closePeriod: "closePeriod",
  finalizePeriod: "finalizePeriod",
  currentPeriodOf: "currentPeriodOf",
  periodTotalHandle: "totalHandle",
  requestAdvance: "requestAdvance",
  deposit: "deposit",
  withdraw: "withdraw",
  issueInvoice: "issueInvoice",
  acceptInvoice: "acceptInvoice",
  advanceAgainstInvoice: "advanceAgainstInvoice",
  closeInvoice: "closeInvoice",
  cancelInvoice: "cancelInvoice",
  prove: "prove",
  revokeProof: "revoke",
  issueCredential: "issue",
  revokeCredential: "revoke",
  postJob: "postJob",
  submitBid: "submitBid",
  evaluateJob: "evaluate",
  awardJob: "award",
  finalizeAward: "finalizeAward",
  bestBidderHandle: "bestBidderHandle",
} as const;

// Deployment keys in deployments.json loContracts, plus token.
export const CONTRACT_KEYS = [
  "token",
  "credentialRegistry",
  "spendPolicy",
  "payrollRouter",
  "advancePool",
  "invoiceFactoring",
  "sealedBidJobs",
  "auditorAccess",
  "incomeProof",
  "periodTotals",
] as const;
export type ContractKey = (typeof CONTRACT_KEYS)[number];

// Contracts a payer registers their own AuditorAccess on, and the scope
// list delegation runs over, one delegate call per contract in scope.
export const AUDITOR_REGISTRATION_CONTRACTS: ContractKey[] = [
  "payrollRouter",
  "spendPolicy",
  "periodTotals",
];
export const AUDITOR_SCOPE_CONTRACTS: ContractKey[] = [
  "payrollRouter",
  "spendPolicy",
  "periodTotals",
];

// Operator grants the app can make. ERC-7984 has no amount cap, so every
// grant carries an expiry the user chooses and a plain warning in the UI.
export const OPERATOR_TARGETS: Record<string, ContractKey> = {
  "operator-router": "payrollRouter",
  "operator-pool": "advancePool",
  "operator-factoring": "invoiceFactoring",
};

// Minimal USDCMock surface for the fund flow: mint test stablecoin to
// self, approve the confidential token wrapper, then wrap. The mock is a
// Zama testnet contract, not a Lo deployment.
export const usdcMockAbi = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// ACL revert when a delegation expiry is set to the value it already has.
// The UI treats this as an already-set state, not a failure.
export const SAME_EXPIRY_ERROR = "ExpirationDateAlreadySetToSameValue";

export function isSameExpiryError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.includes(SAME_EXPIRY_ERROR);
}
