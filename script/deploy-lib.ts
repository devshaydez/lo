// Pure logic for script/deploy.ts and script/probe.ts: approval gates,
// the central setter and getter registry, the resume state machine,
// receipt assertions, read-back wiring evaluation and the renounce plan.
// No network, no filesystem and no secrets in this file, so every rule
// here is unit tested with mocks in test/unit/DeployScript.ts.
//
// Central ABI registry: every contract setter and getter name the deploy
// and probe scripts call is named here, in one place, and nowhere else in
// script/. If a contract name ever changes, this file is the only script
// file that changes, and preflight refuses until it matches.
//
// Contract names confirmed against the merged contracts:
// - AdvancePool and InvoiceFactoring both carry setCeiling(externalEuint64,
//   bytes), ceilingHandle() and ceilingSet() returning true once a ceiling
//   was set. The read-back asserts ceilingSet, it does not warn.
// - PayrollRouter carries setKeeper(address) plus keeper(), the same shape
//   as AdvancePool and PeriodTotals, for the executeScheduled
//   payer-or-keeper restriction.
// - Every system contract keeps renounceOwnership() and owner() from
//   LoBase. AuditorAccess also has them, and the deploy script must
//   never call renounceOwnership on it. Its creation bytecode is recorded
//   in deployments.json as auditorAccessBytecode so the app can deploy a
//   per-payer instance without extra env.

export const APPROVAL_VALUE = 'shay-approved';
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const ZERO_HANDLE =
  '0x0000000000000000000000000000000000000000000000000000000000000000';

export const CONTRACT_SETTERS = {
  credentialRegistry: { setRouter: 'setRouter', setIssuer: 'setIssuer' },
  spendPolicy: { setRouter: 'setRouter', setAuditorAccess: 'setAuditorAccess' },
  payrollRouter: {
    setRegistry: 'setRegistry',
    setPolicy: 'setPolicy',
    setAdvancePool: 'setAdvancePool',
    setInvoiceFactoring: 'setInvoiceFactoring',
    setPeriodTotals: 'setPeriodTotals',
    setIncomeProof: 'setIncomeProof',
    setAuditorAccess: 'setAuditorAccess',
    setKeeper: 'setKeeper',
  },
  advancePool: { setRouter: 'setRouter', setKeeper: 'setKeeper', setCeiling: 'setCeiling' },
  invoiceFactoring: {
    setRouter: 'setRouter',
    setCeiling: 'setCeiling',
  },
  periodTotals: {
    setRouter: 'setRouter',
    setKeeper: 'setKeeper',
    setAuditorAccess: 'setAuditorAccess',
    setKeeperCloseAllowed: 'setKeeperCloseAllowed',
  },
  incomeProof: { setRouter: 'setRouter' },
  sealedBidJobs: {},
  auditorAccess: { delegate: 'delegate', revoke: 'revoke' },
  renounceOwnership: 'renounceOwnership',
} as const;

export const CONTRACT_GETTERS = {
  owner: 'owner',
  token: 'token',
  router: 'router',
  registry: 'registry',
  policy: 'policy',
  advancePool: 'advancePool',
  invoiceFactoring: 'invoiceFactoring',
  periodTotals: 'periodTotals',
  incomeProof: 'incomeProof',
  keeper: 'keeper',
  auditorAccessOf: 'auditorAccessOf',
  keeperCloseAllowed: 'keeperCloseAllowed',
  isIssuer: 'isIssuer',
  ceilingHandle: 'ceilingHandle',
  ceilingSet: 'ceilingSet',
} as const;

// Functions the compiled artifacts must carry before any transaction,
// local or testnet. The deploy script checks these against the artifacts
// in preflight and refuses plainly if one is missing, so a name mismatch
// fails before the single deploy is spent, never mid-run.
export const REQUIRED_CONTRACT_FUNCTIONS: Array<{
  key: string;
  functionName: string;
  label: string;
}> = [
  { key: 'advancePool', functionName: CONTRACT_SETTERS.advancePool.setCeiling, label: 'AdvancePool encrypted ceiling setter' },
  { key: 'advancePool', functionName: CONTRACT_GETTERS.ceilingSet, label: 'AdvancePool ceilingSet flag' },
  { key: 'advancePool', functionName: CONTRACT_GETTERS.ceilingHandle, label: 'AdvancePool ceiling handle getter' },
  { key: 'invoiceFactoring', functionName: CONTRACT_SETTERS.invoiceFactoring.setCeiling, label: 'InvoiceFactoring encrypted ceiling setter' },
  { key: 'invoiceFactoring', functionName: CONTRACT_GETTERS.ceilingSet, label: 'InvoiceFactoring ceilingSet flag' },
  { key: 'invoiceFactoring', functionName: CONTRACT_GETTERS.ceilingHandle, label: 'InvoiceFactoring ceiling handle getter' },
  { key: 'payrollRouter', functionName: CONTRACT_SETTERS.payrollRouter.setKeeper, label: 'PayrollRouter keeper registration setter' },
  { key: 'payrollRouter', functionName: CONTRACT_GETTERS.keeper, label: 'PayrollRouter keeper getter' },
];

export function missingRequiredFunctions(
  hasFunction: (key: string, functionName: string) => boolean,
): Array<{ key: string; functionName: string; label: string }> {
  return REQUIRED_CONTRACT_FUNCTIONS.filter(
    (entry) => !hasFunction(entry.key, entry.functionName),
  );
}

// AuditorAccess creation bytecode recorded in deployments.json, taken from
// the compiled artifact by the deploy script. Public data, not a secret.
// The app reads it from deployments.json so auditor setup works after the
// deploy with no extra env; an env override still wins in the app config.
export function auditorAccessBytecodeRecord(bytecode: string): { auditorAccessBytecode: string } {
  if (!/^0x[0-9a-fA-F]+$/.test(bytecode) || bytecode.length <= 2) {
    throw new Error(
      'AuditorAccess creation bytecode from the compiled artifact is missing or malformed. ' +
        'Refusing to record deployments without it, because app auditor setup needs it.',
    );
  }
  return { auditorAccessBytecode: bytecode };
}

// Solidity types per function name, enough to build a one-function ABI
// fragment for viem simulate, write and read calls. externalEuint64 is
// bytes32 on the wire.
const FUNCTION_TYPES: Record<string, { inputs: string[]; outputs: string[]; view: boolean }> = {
  setRouter: { inputs: ['address'], outputs: [], view: false },
  setRegistry: { inputs: ['address'], outputs: [], view: false },
  setPolicy: { inputs: ['address'], outputs: [], view: false },
  setAdvancePool: { inputs: ['address'], outputs: [], view: false },
  setInvoiceFactoring: { inputs: ['address'], outputs: [], view: false },
  setPeriodTotals: { inputs: ['address'], outputs: [], view: false },
  setIncomeProof: { inputs: ['address'], outputs: [], view: false },
  setAuditorAccess: { inputs: ['address'], outputs: [], view: false },
  setKeeper: { inputs: ['address'], outputs: [], view: false },
  setIssuer: { inputs: ['address', 'bool'], outputs: [], view: false },
  setKeeperCloseAllowed: { inputs: ['bool'], outputs: [], view: false },
  setCeiling: { inputs: ['bytes32', 'bytes'], outputs: [], view: false },
  renounceOwnership: { inputs: [], outputs: [], view: false },
  delegate: { inputs: ['address', 'address', 'uint64'], outputs: [], view: false },
  revoke: { inputs: ['address', 'address'], outputs: [], view: false },
  owner: { inputs: [], outputs: ['address'], view: true },
  token: { inputs: [], outputs: ['address'], view: true },
  router: { inputs: [], outputs: ['address'], view: true },
  registry: { inputs: [], outputs: ['address'], view: true },
  policy: { inputs: [], outputs: ['address'], view: true },
  advancePool: { inputs: [], outputs: ['address'], view: true },
  invoiceFactoring: { inputs: [], outputs: ['address'], view: true },
  periodTotals: { inputs: [], outputs: ['address'], view: true },
  incomeProof: { inputs: [], outputs: ['address'], view: true },
  keeper: { inputs: [], outputs: ['address'], view: true },
  auditorAccessOf: { inputs: ['address'], outputs: ['address'], view: true },
  keeperCloseAllowed: { inputs: ['address'], outputs: ['bool'], view: true },
  isIssuer: { inputs: ['address'], outputs: ['bool'], view: true },
  ceilingHandle: { inputs: [], outputs: ['bytes32'], view: true },
  ceilingSet: { inputs: [], outputs: ['bool'], view: true },
};

export function functionAbi(name: string): unknown[] {
  const types = FUNCTION_TYPES[name];
  if (!types) throw new Error(`No ABI fragment registered for function ${name}. Add it to script/deploy-lib.ts.`);
  return [
    {
      type: 'function',
      name,
      stateMutability: types.view ? 'view' : 'nonpayable',
      inputs: types.inputs.map((type, i) => ({ name: `arg${i}`, type })),
      outputs: types.outputs.map((type) => ({ name: '', type })),
    },
  ];
}

// System contracts whose ownership is renounced in the final stage, in
// renounce order: hook contracts first, the router last, so a mid-stage
// failure leaves the router owner able to fix wiring longest.
export const SYSTEM_CONTRACT_KEYS = [
  'credentialRegistry',
  'spendPolicy',
  'advancePool',
  'invoiceFactoring',
  'periodTotals',
  'incomeProof',
  'sealedBidJobs',
  'payrollRouter',
] as const;

export const NEVER_RENOUNCE_KEYS = ['auditorAccess'] as const;

export const DEPLOY_CONTRACT_KEYS = [
  'credentialRegistry',
  'spendPolicy',
  'payrollRouter',
  'advancePool',
  'invoiceFactoring',
  'periodTotals',
  'incomeProof',
  'sealedBidJobs',
  'auditorAccess',
] as const;

export function assertRenounceAllowed(key: string): void {
  if ((NEVER_RENOUNCE_KEYS as readonly string[]).includes(key)) {
    throw new Error(
      `Refusing to renounce ownership of ${key}. AuditorAccess ownership stays with its payer ` +
        'so delegation can still be managed. This refusal is hard coded and has no override flag.',
    );
  }
  if (!(SYSTEM_CONTRACT_KEYS as readonly string[]).includes(key)) {
    throw new Error(`Refusing to renounce ownership of unknown contract key ${key}.`);
  }
}

// Ordered staged sequence. Renounce is a required final stage, never an
// optional extra, and it runs only after keeper and issuer are set, the
// wiring read-back passes and the end to end run is confirmed.
export const STAGED_SEQUENCE = [
  'probe-token-behaviour',
  'deploy-contracts',
  'wire-hooks',
  'set-keeper-and-issuer',
  'set-encrypted-ceilings',
  'verify-wiring-readback',
  'end-to-end-run',
  'renounce-system-contracts',
] as const;

export function requireApproval(env: Record<string, string | undefined>, name: string, what: string): void {
  if (env[name] !== APPROVAL_VALUE) {
    throw new Error(
      `Refusing to ${what}. Set ${name}=${APPROVAL_VALUE} only when Shay has approved it himself.`,
    );
  }
}

export function hasApproval(env: Record<string, string | undefined>, name: string): boolean {
  return env[name] === APPROVAL_VALUE;
}

// Deploy parameters Shay approved on 2026-12-29. Both ceilings are
// 1,000,000 test USDT per contractor (1000000000000 micro units), set
// explicitly and independently: the invoice ceiling never inherits the
// pool ceiling value silently. Renounce freezes both ceilings, so they
// sit far above any realistic demo invoice or advance, while still
// bounding what a colluding payer and contractor pair can extract from
// lenders. Test money only, no real funds move.
export const DEFAULT_CEILING_MICRO_UNITS = '1000000000000';

export interface DeployParameters {
  multiplier: bigint;
  feeBps: bigint;
  advanceRateBps: bigint;
  ceiling: bigint;
  invoiceCeiling: bigint;
}

function envBigInt(
  env: Record<string, string | undefined>,
  name: string,
  fallback: string,
  min: bigint,
  max: bigint,
): bigint {
  const raw = env[name] ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  const value = BigInt(raw);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

export function parseDeployParameters(
  env: Record<string, string | undefined>,
): DeployParameters {
  return {
    multiplier: envBigInt(env, 'LO_MULTIPLIER', '2', 1n, 10n),
    feeBps: envBigInt(env, 'LO_FEE_BPS', '500', 0n, 5000n),
    advanceRateBps: envBigInt(env, 'LO_ADVANCE_RATE_BPS', '8000', 1n, 10000n),
    ceiling: envBigInt(env, 'LO_CEILING', DEFAULT_CEILING_MICRO_UNITS, 1n, 10n ** 15n),
    invoiceCeiling: envBigInt(
      env,
      'LO_INVOICE_CEILING',
      DEFAULT_CEILING_MICRO_UNITS,
      1n,
      10n ** 15n,
    ),
  };
}

// Gas wallet preflight for the testnet deploy stage. Renounce freezes
// the keeper and issuer addresses, so both must hold tBNB before the
// single deploy starts, not after. The deployer needs gas for the
// deploy itself. Pure evaluation, balances are read by the caller.
export interface GasWalletBalance {
  role: 'deployer' | 'keeper' | 'issuer';
  address: string;
  balanceWei: bigint;
}

export function evaluateGasPreflight(wallets: GasWalletBalance[]): string[] {
  const failures: string[] = [];
  for (const wallet of wallets) {
    if (wallet.balanceWei > 0n) continue;
    if (wallet.role === 'deployer') {
      failures.push(
        `Deployer ${wallet.address} holds 0 tBNB. Fund it before the deploy stage.`,
      );
    } else {
      failures.push(
        `${wallet.role === 'keeper' ? 'Keeper' : 'Issuer'} ${wallet.address} holds 0 tBNB. ` +
          'Fund it before the deploy stage, because renounce freezes this address and it cannot be swapped afterwards.',
      );
    }
  }
  return failures;
}

export interface DeployState {
  stage: string;
  completedSteps: string[];
  pendingDeploy?: { key: string; address: string; nonce: number; hash?: string } | null;
  readback?: { status: string; failures: string[]; warnings: string[] } | null;
  e2e?: { status: string; note: string } | null;
  renounce?: { status: string; renounced: string[]; auditorAccess: string } | null;
}

export function emptyDeployState(): DeployState {
  return {
    stage: 'deploying',
    completedSteps: [],
    pendingDeploy: null,
    readback: null,
    e2e: { status: 'pending', note: 'End to end run not done yet.' },
    renounce: { status: 'pending-required', renounced: [], auditorAccess: 'never-renounce' },
  };
}

export interface ExistingDeployments {
  loContracts?: Record<string, string>;
  deployState?: DeployState;
  deployer?: string;
  parameters?: Record<string, string>;
  transactions?: Array<{ label: string; hash: string }>;
  auditorAccessBytecode?: string;
  [key: string]: unknown;
}

export type ClassifyResult =
  | { action: 'fresh' | 'resume' | 'renounce' | 'resume-renounce'; reason: string }
  | { action: 'refuse'; reason: string };

// Resume state machine. A partial run resumes and skips completed steps.
// A completed deploy refuses a second full deploy. A completed renounce
// refuses everything. The renounce stage only runs from the
// deploy-complete or renouncing states.
export function classifyExisting(
  existing: ExistingDeployments | null | undefined,
  requestedStage: string,
): ClassifyResult {
  const state = existing?.deployState;
  const contractCount = Object.keys(existing?.loContracts ?? {}).filter(
    (key) => key !== 'token' && key !== 'keeper' && key !== 'issuer',
  ).length;
  if (!state && contractCount === 0) {
    if (requestedStage === 'renounce') {
      return { action: 'refuse', reason: 'Nothing is deployed yet, so there is nothing to renounce. Run the deploy stage first.' };
    }
    return { action: 'fresh', reason: 'No Lo contracts recorded yet.' };
  }
  if (!state && contractCount > 0) {
    return {
      action: 'refuse',
      reason:
        'deployments.json records Lo contracts but no deployState, so the script cannot tell which steps finished. ' +
        'Refusing to guess. Check the recorded addresses by hand before running anything.',
    };
  }
  const stage = state?.stage ?? '';
  if (requestedStage === 'deploy') {
    if (stage === 'deploying') return { action: 'resume', reason: 'A previous deploy run stopped partway. Resuming and skipping completed steps.' };
    if (stage === 'deploy-complete-awaiting-e2e-and-renounce') {
      return {
        action: 'refuse',
        reason:
          'The deploy stage already completed and passed the wiring read-back. Refusing a second full deploy. ' +
          'Next step: run the end to end checks, then run the renounce stage with Shay approval.',
      };
    }
    if (stage === 'renouncing') {
      return { action: 'refuse', reason: 'The renounce stage is partway done. Finish it with the renounce stage, not a new deploy.' };
    }
    if (stage === 'complete') {
      return { action: 'refuse', reason: 'Deployment and renounce are complete. Refusing a second deployment.' };
    }
    return { action: 'refuse', reason: `Unknown deploy stage "${stage}" in deployments.json. Refusing to guess.` };
  }
  if (requestedStage === 'renounce') {
    if (stage === 'deploy-complete-awaiting-e2e-and-renounce') {
      return { action: 'renounce', reason: 'Deploy complete and wiring verified. Renounce stage may run once Shay approves and the end to end run is confirmed.' };
    }
    if (stage === 'renouncing') return { action: 'resume-renounce', reason: 'A previous renounce run stopped partway. Resuming; contracts already renounced are skipped by owner read-back.' };
    if (stage === 'complete') return { action: 'refuse', reason: 'Ownership is already renounced on every system contract. Nothing left to renounce.' };
    if (stage === 'deploying') {
      return { action: 'refuse', reason: 'The deploy stage has not finished and the wiring read-back has not passed. Finish the deploy stage before renouncing anything.' };
    }
    return { action: 'refuse', reason: `Unknown deploy stage "${stage}" in deployments.json. Refusing to guess.` };
  }
  return { action: 'refuse', reason: `Unknown requested stage "${requestedStage}". Use deploy or renounce.` };
}

// On resume the parameters must match the recorded ones. Changing the
// keeper, issuer or a ceiling mid-run would silently freeze the wrong
// values at renounce time, so it is refused plainly.
export function validateResumeParameters(
  recorded: Record<string, string> | undefined,
  current: Record<string, string>,
): string[] {
  if (!recorded) return [];
  const failures: string[] = [];
  for (const [key, value] of Object.entries(current)) {
    if (recorded[key] !== undefined && recorded[key] !== value) {
      failures.push(
        `Parameter ${key} was recorded as ${recorded[key]} but this run has ${value}. ` +
          'Resume with the recorded parameters, or stop and check by hand.',
      );
    }
  }
  return failures;
}

export function recordStep(state: DeployState, label: string): DeployState {
  if (!state.completedSteps.includes(label)) state.completedSteps.push(label);
  return state;
}

export function isStepDone(state: DeployState, label: string): boolean {
  return state.completedSteps.includes(label);
}

export function remainingSteps(state: DeployState, allSteps: string[]): string[] {
  return allSteps.filter((step) => !state.completedSteps.includes(step));
}

export function recordTransaction(
  transactions: Array<{ label: string; hash: string }>,
  label: string,
  hash: string,
): Array<{ label: string; hash: string }> {
  const existing = transactions.find((tx) => tx.label === label);
  if (existing) existing.hash = hash;
  else transactions.push({ label, hash });
  return transactions;
}

// Every transaction the scripts send goes through this assertion. A
// reverted receipt is a plain failure naming the step, never a success.
export function assertReceiptSuccess(label: string, receipt: { status?: string } | null | undefined): void {
  if (!receipt) throw new Error(`Step ${label}: no transaction receipt returned. Treating this as failure, not success.`);
  if (receipt.status !== 'success') {
    throw new Error(`Step ${label}: transaction reverted on chain (receipt status ${String(receipt.status)}). Nothing was recorded as done for this step.`);
  }
}

export interface ReadbackCheck {
  label: string;
  // Wire step to re-run on resume if this check fails, when one exists.
  step?: string;
  expected: string;
  actual: string | undefined;
  kind: 'address' | 'bool' | 'nonzero-handle';
}

export interface ReadbackResult {
  failures: string[];
  warnings: string[];
  failedSteps: string[];
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// Final wiring read-back evaluation. Returns a plain failure list. Every
// check asserts: an unreadable value is a failure, never a warning,
// because ceilingSet and the keeper getter exist in the contracts.
export function evaluateReadback(checks: ReadbackCheck[]): ReadbackResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const failedSteps: string[] = [];
  for (const check of checks) {
    let ok = false;
    if (check.actual === undefined) {
      ok = false;
    } else if (check.kind === 'address') {
      ok = sameAddress(check.expected, check.actual);
    } else if (check.kind === 'bool') {
      ok = check.expected === check.actual;
    } else if (check.kind === 'nonzero-handle') {
      ok = check.actual.toLowerCase() !== ZERO_HANDLE && check.actual !== '0x';
    }
    if (ok) continue;
    failures.push(
      `${check.label}: expected ${check.expected}, read back ${check.actual ?? 'unreadable'}.`,
    );
    if (check.step && !failedSteps.includes(check.step)) failedSteps.push(check.step);
  }
  return { failures, warnings, failedSteps };
}

// Renounce plan from recorded addresses and current owners. AuditorAccess
// is never in the plan, and asking for it throws. Contracts whose owner
// is already the zero address are skipped, which is what makes a resumed
// renounce safe.
export function planRenounce(
  addresses: Record<string, string>,
  owners: Record<string, string | undefined>,
  deployer: string,
): { toRenounce: string[]; alreadyRenounced: string[]; failures: string[] } {
  const toRenounce: string[] = [];
  const alreadyRenounced: string[] = [];
  const failures: string[] = [];
  for (const key of SYSTEM_CONTRACT_KEYS) {
    assertRenounceAllowed(key);
    if (!addresses[key]) {
      failures.push(`${key}: no address recorded, cannot renounce.`);
      continue;
    }
    const owner = owners[key];
    if (owner === undefined) {
      failures.push(`${key}: owner could not be read back, refusing to renounce blind.`);
    } else if (sameAddress(owner, ZERO_ADDRESS)) {
      alreadyRenounced.push(key);
    } else if (sameAddress(owner, deployer)) {
      toRenounce.push(key);
    } else {
      failures.push(`${key}: owner is ${owner}, not the deployer ${deployer}. Refusing to renounce a contract this wallet does not own.`);
    }
  }
  return { toRenounce, alreadyRenounced, failures };
}

// Encrypt one euint64 with the @fhevm/sdk client, exactly the
// encryptValues shape app/lib/fhe.ts uses. The client is injected so
// tests can mock it and prove the call shape without any network.
export async function encryptUint64WithSdk(args: {
  client: {
    encryptValues: (input: {
      values: Array<{ type: string; value: bigint }>;
      contractAddress: string;
      userAddress: string;
    }) => Promise<{ encryptedValues: readonly string[]; inputProof: string }>;
  };
  contractAddress: string;
  userAddress: string;
  value: bigint;
}): Promise<{ externalEuint64: string; inputProof: string }> {
  const result = await args.client.encryptValues({
    values: [{ type: 'euint64', value: args.value }],
    contractAddress: args.contractAddress,
    userAddress: args.userAddress,
  });
  if (!result.encryptedValues?.[0] || !result.inputProof) {
    throw new Error('encryptValues returned no encrypted value or no input proof. Refusing to send setCeiling with empty input.');
  }
  return { externalEuint64: result.encryptedValues[0], inputProof: result.inputProof };
}
