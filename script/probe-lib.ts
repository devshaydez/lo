// Pure checklist logic for script/probe.ts: the staged probe steps in
// order, the probe record shape, resume behaviour and the operator
// expiry boundary evaluation. No network and no filesystem here, so the
// refusal and checklist rules are unit tested with mocks in
// test/unit/DeployScript.ts. Nothing in this file sends a transaction.
import { hasApproval } from './deploy-lib.ts';

export interface ProbeStep {
  id: string;
  title: string;
  nextStepOnFailure: string;
}

// The staged probe checklist, in order. Each step records its result to
// the probe record file and the script stops on the first failure or
// inconclusive result with the plain next step named here.
export const PROBE_STEPS: ProbeStep[] = [
  {
    id: 'privy-sign-in-wallet',
    title: 'Privy email sign-in creates a wallet',
    nextStepOnFailure:
      'Sign in through the app with email, confirm an embedded wallet was created, set ' +
      'LO_PROBE_PRIVY_WALLET_ADDRESS to that wallet and LO_PROBE_PRIVY_CONFIRMED=shay-approved, then rerun the probe.',
  },
  {
    id: 'drip',
    title: 'Drip funds the Privy wallet with tBNB',
    nextStepOnFailure:
      'Run the app drip for the Privy wallet, or set LO_PROBE_DRIP_TX_HASH to the drip transaction, then rerun the probe. ' +
      'The wallet needs a tBNB balance above zero.',
  },
  {
    id: 'encrypt-values-accepted',
    title: 'encryptValues input is accepted by LoProbe.add',
    nextStepOnFailure:
      'Check the @fhevm/sdk encryptValues call shape against app/lib/fhe.ts and the relayer reachability, then rerun the probe. ' +
      'Do not deploy Lo until encrypted inputs are accepted.',
  },
  {
    id: 'operator-handle-usable',
    title: 'Operator confidentialTransferFrom returns a usable handle',
    nextStepOnFailure:
      'Fund the holder wallet with cUSDCMock (mint USDCMock, approve, wrap), confirm the operator grant, then rerun the probe. ' +
      'If the transfer landed but FHE.add on the returned handle reverted, the token does not grant transient access ' +
      'to the calling operator and the Lo contracts need a redesign before deployment.',
  },
  {
    id: 'fhe-muldiv',
    title: 'FHE.mulDiv in the AdvancePool fee settlement shape',
    nextStepOnFailure:
      'Check the LoProbe.mulDivProbe call shape: encrypted position input, plaintext chunk, divisor 1e12 hardcoded in the contract. ' +
      'If the recorded loProbe address in the probe record predates mulDivProbe, remove that recorded address so a fresh LoProbe deploys, then rerun. ' +
      'Do not deploy AdvancePool until mulDiv runs and user decrypts to the expected value, because lender fee settlement depends on it.',
  },
  {
    id: 'operator-expiry-boundary',
    title: 'Operator expiry boundary second',
    nextStepOnFailure:
      'Rerun the probe to retry the boundary step with a fresh short expiry. ' +
      'Lo code must keep executing strictly before expiry until this step proves the boundary second.',
  },
  {
    id: 'user-decrypt',
    title: 'User decrypt of probe handles',
    nextStepOnFailure:
      'Check the decryption permit signing against app/lib/fhe.ts userDecryptHandles, then rerun the probe.',
  },
  {
    id: 'delegate-and-revoke',
    title: 'AuditorAccess delegate then revoke',
    nextStepOnFailure:
      'Set LO_PROBE_DELEGATE_ADDRESS to a distinct accountant address and rerun the probe. ' +
      'Delegate and revoke need separate blocks for the same tuple.',
  },
];

// Values for the fhe-muldiv step, mirroring a real AdvancePool epoch:
// a 2,000,000 position and a fee index chunk of 10,000,000,000 against
// the 1e12 scale, which is the increment 20,000 of epoch fees on
// 2,000,000 of deposits would produce. The expected result is exact
// and nonzero, so a wrong divisor, a clamped result or a zero handle
// cannot pass by accident.
export const PROBE_MULDIV_POSITION = 2_000_000n;
export const PROBE_MULDIV_CHUNK = 10_000_000_000n;
export const PROBE_MULDIV_DIVISOR = 1_000_000_000_000n;

export function probeMulDivExpected(): bigint {
  return (PROBE_MULDIV_POSITION * PROBE_MULDIV_CHUNK) / PROBE_MULDIV_DIVISOR;
}

export interface ProbeStepResult {
  status: 'pending' | 'passed' | 'failed' | 'inconclusive';
  detail: string;
  nextStep?: string;
  transactions?: string[];
  data?: Record<string, string>;
}

export interface ProbeRecord {
  network: string;
  chainId: number;
  holder?: string;
  contracts: Record<string, string>;
  steps: Record<string, ProbeStepResult>;
  note: string;
}

export function emptyProbeRecord(chainId: number): ProbeRecord {
  const steps: Record<string, ProbeStepResult> = {};
  for (const step of PROBE_STEPS) steps[step.id] = { status: 'pending', detail: 'Not run yet.' };
  return {
    network: chainId === 97 ? 'bscTestnet' : 'local',
    chainId,
    contracts: {},
    steps,
    note: 'Staged probe record written by script/probe.ts. A passed step is skipped on rerun.',
  };
}

export function recordProbeStep(
  record: ProbeRecord,
  stepId: string,
  result: ProbeStepResult,
): ProbeRecord {
  const step = PROBE_STEPS.find((entry) => entry.id === stepId);
  if (!step) throw new Error(`Unknown probe step ${stepId}.`);
  record.steps[stepId] = {
    ...result,
    nextStep:
      result.status === 'passed' ? undefined : (result.nextStep ?? step.nextStepOnFailure),
  };
  return record;
}

// First step that is not passed, in checklist order. A failed or
// inconclusive step is retried on rerun; passed steps are skipped.
// skipStepIds is for chain-only mode: the Privy steps stay pending in
// the record and are skipped for execution order only. They are never
// treated as passed, and probeComplete still requires them.
export function nextProbeStep(
  record: ProbeRecord,
  options: { skipStepIds?: string[] } = {},
): ProbeStep | null {
  for (const step of PROBE_STEPS) {
    if (options.skipStepIds?.includes(step.id)) continue;
    if (record.steps[step.id]?.status !== 'passed') return step;
  }
  return null;
}

// Chain-only mode, approved by Shay on 2026-12-29: the Privy app does
// not exist yet, so steps 1 and 2 cannot pass honestly. With
// LO_PROBE_CHAIN_ONLY=shay-approved the chain steps 3 to 8 run now and
// the Privy steps are recorded pending, never passed. A later rerun
// without the flag, with the Privy env set, passes steps 1 and 2 the
// normal way. The Privy steps remain required before the full deploy.
export const CHAIN_ONLY_PENDING_STEP_IDS = ['privy-sign-in-wallet', 'drip'];

export function probeChainOnly(env: Record<string, string | undefined>): boolean {
  return hasApproval(env, 'LO_PROBE_CHAIN_ONLY');
}

export function markChainOnlyPending(record: ProbeRecord): string[] {
  const marked: string[] = [];
  for (const stepId of CHAIN_ONLY_PENDING_STEP_IDS) {
    if (record.steps[stepId]?.status === 'passed') continue;
    recordProbeStep(record, stepId, {
      status: 'pending',
      detail:
        'Pending: the Privy app is not created yet, so this step cannot pass honestly. ' +
        'Chain-only probe mode ran the chain steps first. Rerun without LO_PROBE_CHAIN_ONLY ' +
        'once the Privy app exists. This step remains required before the full deploy.',
    });
    marked.push(stepId);
  }
  return marked;
}

// Holder funding for the operator step. Test money only, no value: if
// the holder has no cUSDCMock balance handle, the probe mints USDCMock
// (permissionless), approves the wrapper and wraps this amount from
// the holder wallet, each receipt confirmed and recorded. An existing
// balance handle means funding is skipped.
export const PROBE_FUND_AMOUNT = 100_000n;
export const ZERO_HANDLE =
  '0x0000000000000000000000000000000000000000000000000000000000000000';

export function holderFundingNeeded(balanceHandle: string | null | undefined): boolean {
  return !balanceHandle || balanceHandle === ZERO_HANDLE;
}

// Chain-only preflight: the holder pays gas for every chain step, so a
// zero tBNB balance refuses plainly, naming the holder address, before
// any transaction is sent.
export function evaluateHolderGasPreflight(args: {
  holderAddress: string;
  balanceWei: bigint;
}): { ok: boolean; reason: string } {
  if (args.balanceWei > 0n) {
    return { ok: true, reason: `Holder ${args.holderAddress} holds ${args.balanceWei} wei of tBNB.` };
  }
  return {
    ok: false,
    reason:
      `Refusing chain-only probe: holder ${args.holderAddress} has zero tBNB balance. ` +
      'Fund the holder wallet with tBNB from a faucet first, then rerun.',
  };
}

export function probeComplete(record: ProbeRecord): boolean {
  return nextProbeStep(record) === null;
}

// Refusal gate, same pattern as the deploy script: BSC testnet needs
// the exact Shay approval flag. A local run is a dry run that only
// prints the checklist and sends nothing.
export function probeGate(args: {
  wantsBscTestnet: boolean;
  chainId?: number;
  env: Record<string, string | undefined>;
}): { action: 'run' | 'dry-run' | 'refuse'; reason: string } {
  const approved = hasApproval(args.env, 'LO_ALLOW_TESTNET_PROBE');
  if (args.wantsBscTestnet || args.chainId === 97) {
    if (!approved) {
      return {
        action: 'refuse',
        reason:
          'Refusing to run the probe against BSC testnet. Set LO_ALLOW_TESTNET_PROBE=shay-approved ' +
          'only when Shay has approved the staged probe himself.',
      };
    }
    return { action: 'run', reason: 'Shay approval flag present for the BSC testnet probe.' };
  }
  if (args.chainId !== undefined && args.chainId !== 31337) {
    return { action: 'refuse', reason: `Refusing to probe unsupported chain ${args.chainId}. Lo is BSC testnet only.` };
  }
  return {
    action: 'dry-run',
    reason: 'Local dry run: prints the checklist and sends no transaction. The real probe runs on BSC testnet with Shay approval.',
  };
}

// Operator expiry boundary evaluation. The exact boundary second is
// only proven by a read in a block whose timestamp equals the expiry.
// A later block with the operator already invalid is inconclusive, not
// a pass, because it does not answer the boundary question. An operator
// still valid after expiry is a failure worth stopping for.
export function evaluateExpiryBoundary(args: {
  until: number;
  observedBlockTimestamp: number;
  isOperator: boolean;
}): { status: 'passed' | 'failed' | 'inconclusive'; detail: string } {
  if (args.observedBlockTimestamp === args.until) {
    return {
      status: 'passed',
      detail: args.isOperator
        ? `Operator was still valid in the block at the exact expiry second ${args.until}.`
        : `Operator was already invalid in the block at the exact expiry second ${args.until}.`,
    };
  }
  if (args.observedBlockTimestamp > args.until && args.isOperator) {
    return {
      status: 'failed',
      detail:
        `Operator was still valid at block timestamp ${args.observedBlockTimestamp}, after expiry ${args.until}. ` +
        'Lo expiry checks cannot rely on the token grant ending on time.',
    };
  }
  if (args.observedBlockTimestamp > args.until) {
    return {
      status: 'inconclusive',
      detail:
        `First block at or after expiry landed at ${args.observedBlockTimestamp}, past the boundary second ${args.until}, ` +
        'and the operator was invalid there. The exact boundary second was not observed.',
    };
  }
  return {
    status: 'inconclusive',
    detail: `Observed block timestamp ${args.observedBlockTimestamp} is before expiry ${args.until}. The boundary was not reached.`,
  };
}

// Decrypt results are ClearValue objects, not plain values: value, type
// (uint64, bool, address, without the e prefix), handle and typedValue
// getters, toString ClearValue<euint64>. Live probe step 5 failed on
// BigInt(String(decrypted)) for this reason (AUDIT finding 49). Same
// normalization as app/lib/fhe.ts, duplicated because scripts do not
// import app code: bigint for euint*, boolean for ebool, string for
// eaddress, SDK number values for euint8/16/32 become bigint.
export type ClearPlainValue = bigint | boolean | string;

export function normalizeClearValue(input: unknown): ClearPlainValue {
  if (input && typeof input === 'object' && 'value' in input) {
    const clear = input as { value: unknown; type?: unknown };
    const type = typeof clear.type === 'string' ? clear.type.replace(/^e/, '') : '';
    if (type === 'bool') return Boolean(clear.value);
    if (type === 'address') return String(clear.value);
    if (type.startsWith('uint')) return BigInt(clear.value as bigint | number | string);
    return normalizeClearValue(clear.value);
  }
  if (typeof input === 'bigint' || typeof input === 'boolean' || typeof input === 'string') {
    return input;
  }
  if (typeof input === 'number') return BigInt(input);
  throw new Error('Decrypt returned a value the probe cannot read.');
}

export function normalizeClearValues(values: readonly unknown[]): ClearPlainValue[] {
  return values.map(normalizeClearValue);
}
