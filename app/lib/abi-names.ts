// Centralised contract and function names for the app execution layer.
// Names are confirmed against the merged contracts and lib/abis.ts is
// regenerated from the compiled artifacts after any contract change.
//
// - AdvancePool epoch snapshot: epochInfo returns closed, finalized,
//   lentWithinDeposits, outstanding, deposited, liquidity and cumulative
//   accruedFees. The flag measures lent out within deposits only. It
//   cannot detect a default, and liquidity is published alongside so
//   utilisation is visible.
// - Lenders earn pro-rata fee shares: claimFees settles and pays the
//   smaller of pending fees, fee reserve and liquidity, and
//   pendingFeesHandle reads settled pending fees for one lender.
// - InvoiceFactoring has a per-contractor ceiling and a clamped advance
//   stays retryable until an advance actually lands, so
//   advanceAgainstInvoice can be sent again for the same invoice id.
// - executeScheduled only succeeds for the payer or the keeper, so the
//   app offers it on the payer screen only and never impersonates a keeper.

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
  claimFees: "claimFees",
  pendingFeesHandle: "pendingFeesHandle",
  currentEpoch: "currentEpoch",
  epochInfo: "epochInfo",
  epochHandles: "epochHandles",
  finalizeEpoch: "finalizeEpoch",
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

// Receipt events the execution layer reads back instead of trusting a
// simulation or a pre-read, so a state change between simulate and
// send cannot point finalisation at the wrong request or period.
// UnwrapRequested is the ERC-7984 wrapper event: receiver indexed, the
// unwrap request id (the burned amount handle) in data.
export const unwrapRequestedEvent = {
  type: "event",
  name: "UnwrapRequested",
  inputs: [
    { name: "receiver", type: "address", indexed: true },
    { name: "unwrapAmount", type: "bytes32", indexed: false },
  ],
} as const;

export const periodClosedEvent = {
  type: "event",
  name: "PeriodClosed",
  inputs: [
    { name: "payer", type: "address", indexed: true },
    { name: "periodId", type: "uint256", indexed: true },
  ],
} as const;
