// Lo end to end run on BSC testnet (AUDIT.md staged step 10).
//
// Safety gate: refuses to send anything unless Shay sets
// LO_ALLOW_TESTNET_E2E=shay-approved himself, same pattern as the probe
// and deploy scripts. Without the flag this prints the checklist and
// exits, sending nothing and writing nothing. With the flag it still
// verifies the RPC really is chain 97 before any transaction.
//
// What it does, in order, against the contracts recorded in
// deployments.json, with the deployer as demo payer, the recorded
// keeper and issuer keys, and six fresh role wallets (contractor,
// contractor2, lender, auditor, verifier, freshWallet). Sequence
// design for the redeploy-deciding checks: the scheduled payment and
// the blocked over-cap pay run before the period closes, so the
// period total includes the scheduled 300 and the blocked step can
// assert the open period total is unchanged. The factoring ceiling
// invoice runs after the period closes, because payInvoice records
// into the period total and needs the policy cap raised to
// 3,000,000; running it after the close keeps the closed period
// total at the small payments and the blocked step still sees the
// 5,000 cap. The policy is restored to a 5,000 per payment cap
// after, with the window cap left raised because spent-in-window
// (about 2,006,800 by then) is preserved across policy edits and a
// restored 1,000,000 window would clamp every later payment.
//   0. Preflight and gas: wiring read-back (router keeper included),
//      baselines decrypted by the payer, role wallets topped up with
//      tBNB from the deployer, except freshWallet, which is funded
//      in its own step so the drip threshold check is honest.
//   1. Fund: payer wraps 20,000 test USDT, lender wraps 10,000.
//   2. Operator grants with a 7 day expiry.
//   3. Spend policy: 5,000 per payment cap, credential required.
//   4. Credentials for both contractors and freshWallet, issued by
//      the issuer. FreshWallet needs one or the policy clamps the
//      payer payment in the last step to zero.
//   5. Single pay 2,000, contractor decrypts the balance back.
//   6. Batch pay 2: 1,000 and 500, balances decrypted back.
//   7. Lender deposits 5,000 into AdvancePool, contractor advances
//      1,500 gross against a 3,000 running total (multiplier 2).
//   8. Repayment waterfall: payer pays 2,000, 1,500 repays the pool,
//      500 reaches the contractor, outstanding decrypts to zero.
//   9. Invoice: lender deposits 2,000 into InvoiceFactoring,
//      contractor issues 1,000, payer accepts, advance pays 800,
//      payer pays 1,000 through the router, 200 residual lands,
//      both parties close, status settles.
//  10. Scheduled payment: payer schedules 300 to the contractor, a
//      stranger executeScheduled reverts, the keeper executes when
//      due, contractor balance decrypts up 300.
//  11. Blocked pay: 6,000 against the 5,000 per payment cap. The
//      transaction must succeed and clamp to zero, not to the cap,
//      with contractor balance, payer balance and the open period
//      total all decrypted unchanged.
//  12. Period close by the keeper (demo payer opted in at deploy),
//      public decrypt with proof, finalize, public total read back.
//      Total delta 6,800: single, batch, waterfall, invoice and
//      scheduled payments, blocked pay contributing zero.
//  13. Factoring ceiling: lender adds 2,000,000 factoring liquidity,
//      contractor issues a 2,000,000 invoice, payer accepts. The
//      80 percent advance is 1,600,000, above the 1,000,000
//      per-contractor ceiling. The contract is all or nothing, not a
//      partial clamp to the ceiling: the advance clamps to zero,
//      outstanding decrypts to zero, a retry also pays zero and the
//      invoice stays retryable. Policy cap raised to 3,000,000 so
//      the payer can pay the 2,000,000 invoice through the router,
//      residual 2,000,000 lands, both close, policy restored.
//  14. Epoch window: keeper closes the epoch, lender withdraws 500
//      before finalize and it succeeds, a lender deposit in the
//      window reverts, then finalize with the KMS proof, lender
//      claims fees on the reduced position and withdraws 1,000.
//  15. Auditor delegation on the deployed demo AuditorAccess:
//      short expiry grant, auditor decrypts the period total, wait
//      past expiry, a fresh permit read must fail. Then a longer
//      grant, read succeeds, revoke early, expiry zero, read fails.
//  16. Income proof: contractor proves a 1,000 threshold to the
//      verifier, verifier decrypts the result to true.
//  17. Fresh wallet: funded 0.0002 tBNB from the faucet wallet when
//      its key is in env, else the deployer, source recorded.
//      Drip refill threshold checked at script level against the
//      live balance (the app drip route is not tested here, it
//      needs a Privy session, DATABASE_URL and its secret). Fresh
//      wallet mints and wraps 100, payer pays it 50, balance
//      decrypts to 150.
//
// Amounts are micro units, 6 decimals, test money with no value.
//
// Resumable: every step, transaction hash, gas used and decrypted
// read-back is recorded to e2e-record.json (gitignored, override with
// LO_E2E_RECORD_PATH) as it lands. A transaction hash is recorded
// before its receipt is awaited, so a rerun after a crash checks that
// receipt instead of resending. Passed steps are skipped. A failed
// step records a short error and stops the run.
//
// Role private keys are generated once and stored only in
// ~/.lo-e2e-keys.env with mode 600, outside the repo. A role added
// after the keys file exists (freshWallet) is generated and appended
// to the same file. The record file holds addresses only. If the
// record names a role address but its key is gone, the script
// refuses rather than orphaning it.
//
// Run with the keeper service stopped: a live keeper could close the
// demo payer period or an epoch mid-run and split the totals this
// script asserts. The script checks for that and fails plainly.
//
// Run command (Shay sets the approval flag himself):
//   cd ~/workspace/lo
//   set -a; source ~/.lo-keys.env; set +a
//   BSC_TESTNET_RPC_URL=https://bsc-testnet-rpc.publicnode.com \
//     LO_ALLOW_TESTNET_E2E=shay-approved node script/e2e.ts
// Env names: DEPLOYER_PRIVATE_KEY, KEEPER_PRIVATE_KEY (or
// LO_KEEPER_PRIVATE_KEY), ISSUER_PRIVATE_KEY (or
// LO_ISSUER_PRIVATE_KEY), FAUCET_PRIVATE_KEY (or
// LO_FAUCET_PRIVATE_KEY, optional, fresh wallet gas only),
// BSC_TESTNET_RPC_URL, SEPOLIA_RPC_URL, LO_E2E_RECORD_PATH. Values
// never belong in the repo or chat.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  parseAbi,
} from 'viem';
import { bscTestnet as viemBscTestnet, sepolia as viemSepolia } from 'viem/chains';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { assertReceiptSuccess, hasApproval, requireApproval } from './deploy-lib.ts';
import { normalizeClearValues } from './probe-lib.ts';
import { exitAfterMain, preferIpv4FirstDns } from './node-runtime.ts';

// Relayer calls from Node need IPv4-first DNS on this host class:
// the IPv6 route closed the socket mid request. See AUDIT finding 48.
preferIpv4FirstDns();

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ZERO_HANDLE = '0x0000000000000000000000000000000000000000000000000000000000000000';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DEFAULT_BSC_RPC = 'https://bsc-testnet-rpc.publicnode.com';
const DEFAULT_SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';

// Test USDT amounts in whole units, converted to micro units below.
const U = (whole: number): bigint => BigInt(whole) * 1_000_000n;
const AMOUNTS = {
  payerFund: U(20_000),
  lenderFund: U(10_000),
  perPaymentCap: U(5_000),
  windowCap: U(1_000_000),
  treasurySnapshot: U(1_000_000),
  singlePay: U(2_000),
  batchPay1: U(1_000),
  batchPay2: U(500),
  poolDeposit: U(5_000),
  advanceGross: U(1_500),
  waterfallPay: U(2_000),
  factoringDeposit: U(2_000),
  invoiceFace: U(1_000),
  invoicePay: U(1_000),
  lenderWithdraw: U(1_000),
  incomeThreshold: U(1_000),
  blockedPay: U(6_000),
  scheduledPay: U(300),
  epochWithdrawBeforeFinalize: U(500),
  epochDepositAttempt: U(100),
  factoringCeiling: U(1_000_000),
  ceilingLiquidity: U(2_000_000),
  ceilingInvoiceFace: U(2_000_000),
  raisedPerPaymentCap: U(3_000_000),
  raisedWindowCap: U(10_000_000),
  freshWrap: U(100),
  freshPay: U(50),
};
// Router actual totals recorded into the period before it closes:
// single 2,000 + batch 1,500 + waterfall gross 2,000 + invoice 1,000
// + scheduled 300. Blocked pay clamps to zero and adds nothing. The
// 2,000,000 ceiling invoice is paid after the close, into the next
// period, so it is not in this total.
const PERIOD_TOTAL_DELTA = U(6_800);
// Drip refill threshold from app/lib/drip.ts
// (DRIP_REFILL_THRESHOLD_WEI). Replicated, not imported: drip.ts
// pulls server modules with extensionless imports that Node cannot
// load from this script. Keep the two values in step.
const DRIP_REFILL_THRESHOLD_WEI = 2_000_000_000_000_000n; // 0.002 tBNB
const FRESH_WALLET_GAS_WEI = 200_000_000_000_000n; // 0.0002 tBNB

const ROLE_NAMES = ['contractor', 'contractor2', 'lender', 'auditor', 'verifier', 'freshWallet'] as const;
type RoleName = (typeof ROLE_NAMES)[number];
// Rough gas unit budgets per role across the whole run, from the local
// mock table in docs/GAS.md with headroom. The tBNB target is the
// larger of 0.0003 tBNB and budget times the live gas price, capped
// so a spiked gas price cannot drain the deployer in one top-up.
const ROLE_GAS_UNITS: Record<string, bigint> = {
  contractor: 20_000_000n,
  contractor2: 1_000_000n,
  lender: 16_000_000n,
  auditor: 1_000_000n,
  verifier: 1_000_000n,
  freshWallet: 2_000_000n,
  keeper: 4_000_000n,
  issuer: 3_000_000n,
};
const MIN_ROLE_WEI = 300_000_000_000_000n; // 0.0003 tBNB
const MAX_TOPUP_WEI = 20_000_000_000_000_000n; // 0.02 tBNB per role

const STEPS: Array<{ id: string; title: string }> = [
  { id: 'preflight-and-gas', title: 'Wiring read-back incl. router keeper, decrypted baselines, role wallets funded with tBNB except freshWallet' },
  { id: 'fund', title: 'Payer wraps 20,000 test USDT, lender wraps 10,000, balances decrypted back' },
  { id: 'operator-grants', title: 'Operator grants with 7 day expiry: payer to router and factoring, lender to pool and factoring' },
  { id: 'spend-policy', title: 'Payer policy: 5,000 per payment cap, credential required tier 1, cap decrypted back' },
  { id: 'credentials', title: 'Issuer issues approved tier 2 credentials to both contractors and freshWallet, read back decrypted' },
  { id: 'single-pay', title: 'Pay 2,000 payer to contractor, contractor balance and running total decrypted' },
  { id: 'batch-pay', title: 'Batch pay 1,000 and 500, both contractor balances decrypted' },
  { id: 'advance', title: 'Lender deposits 5,000, contractor advances 1,500 gross, net and outstanding decrypted' },
  { id: 'repayment-waterfall', title: 'Payer pays 2,000, repayment leg to pool, net to contractor, outstanding to zero' },
  { id: 'invoice', title: 'Invoice 1,000 issued, accepted, 800 advanced, 1,000 paid, 200 residual, closed settled' },
  { id: 'scheduled-payment', title: 'Schedule 300 to contractor, stranger execute reverts, keeper executes when due, balance up 300 decrypted' },
  { id: 'blocked-pay', title: 'Pay 6,000 over the 5,000 cap: tx succeeds, contractor, payer and period total decrypted unchanged' },
  { id: 'period-close-finalize', title: 'Keeper closes payer period, public decrypt with proof, finalize, total read back (delta 6,800)' },
  { id: 'factoring-ceiling', title: 'Invoice 2,000,000: 1,600,000 advance over the 1,000,000 ceiling clamps to zero, retry zero, payer pays in full, policy raised then restored' },
  { id: 'epoch-close-finalize-claim-withdraw', title: 'Keeper closes epoch, lender withdraws 500 before finalize, deposit in window reverts, finalize, claim fees, withdraw 1,000' },
  { id: 'auditor-delegate-read-revoke', title: 'Auditor short expiry grant reads total, expiry passes and read fails, longer grant revoked early and read fails' },
  { id: 'income-proof', title: 'Contractor proves 1,000 threshold, verifier decrypts true' },
  { id: 'fresh-wallet', title: 'Fresh wallet funded 0.0002 tBNB, drip threshold checked, wraps 100, payer pays 50, balance decrypts to 150' },
];

const tokenAbi = parseAbi([
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function setOperator(address operator, uint48 until)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function underlying() view returns (address)',
  'function decimals() view returns (uint8)',
]);
const underlyingAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
]);
const routerAbi = parseAbi([
  'function pay(address contractor, bytes32 amountInput, bytes inputProof) returns (uint256)',
  'function payBatch(address[] contractors, bytes32[] amountInputs, bytes inputProof) returns (uint256)',
  'function payInvoice(uint256 invoiceId, bytes32 amountInput, bytes inputProof) returns (uint256)',
  'function runningTotalHandle(address payer, address contractor) view returns (bytes32)',
  'function lastPaymentHandle(address payer, address contractor) view returns (bytes32)',
  'function auditorAccessOf(address payer) view returns (address)',
  'function setAuditorAccess(address auditorAccess)',
  'function schedule(address contractor, bytes32 amountInput, bytes inputProof, uint64 interval, uint64 firstDue, uint32 executions) returns (uint256)',
  'function executeScheduled(uint256 scheduleId) returns (uint256)',
  'function scheduleInfo(uint256 scheduleId) view returns (address payer, address contractor, uint64 interval, uint64 nextDue, uint32 executionsLeft, bool cancelled, bool exists)',
  'function nextScheduleId() view returns (uint256)',
  'function keeper() view returns (address)',
  'event Payment(uint256 indexed paymentId, address indexed payer, address indexed contractor)',
  'event ScheduleCreated(uint256 indexed scheduleId, address indexed payer, address indexed contractor)',
  'event ScheduleExecuted(uint256 indexed scheduleId, uint256 indexed paymentId)',
  'error NotPayerOrKeeper()',
  'error ScheduleNotDue()',
  'error ScheduleNotActive()',
]);
const policyAbi = parseAbi([
  'function setPolicy(bytes32 perPaymentCapInput, bytes32 windowCapInput, bytes32 reserveFloorInput, bytes32 treasurySnapshotInput, bytes32 requireCredentialInput, bytes32 requiredTierInput, uint64 windowLength, bytes inputProof)',
  'function policyExists(address payer) view returns (bool)',
  'function policyHandles(address payer) view returns (bytes32, bytes32, bytes32, bytes32, bytes32, bytes32, bytes32)',
  'function auditorAccessOf(address payer) view returns (address)',
  'function setAuditorAccess(address auditorAccess)',
]);
const registryAbi = parseAbi([
  'function issue(address subject, bytes32 approvedInput, bytes32 tierInput, bytes inputProof)',
  'function hasCredential(address subject) view returns (bool)',
  'function credentialIssuer(address subject) view returns (address)',
  'function isIssuer(address account) view returns (bool)',
  'function approvedHandle(address subject) view returns (bytes32)',
  'function tierHandle(address subject) view returns (bytes32)',
]);
const poolAbi = parseAbi([
  'function deposit(bytes32 amountInput, bytes inputProof)',
  'function withdraw(bytes32 amountInput, bytes inputProof)',
  'function claimFees()',
  'function requestAdvance(address payer, bytes32 amountInput, bytes inputProof)',
  'function closeEpoch() returns (uint256)',
  'function finalizeEpoch(uint256 epochId, bytes abiEncodedCleartexts, bytes decryptionProof)',
  'function currentEpoch() view returns (uint256)',
  'function epochInfo(uint256 epochId) view returns (bool closed, bool finalized, bool lentWithinDeposits, uint64 outstanding, uint64 deposited, uint64 liquidity, uint64 accruedFees)',
  'function epochHandles(uint256 epochId) view returns (bytes32, bytes32, bytes32, bytes32)',
  'function positionHandle(address lender) view returns (bytes32)',
  'function pendingFeesHandle(address lender) view returns (bytes32)',
  'function outstandingHandle(address payer, address contractor) view returns (bytes32)',
  'function lastAdvanceNetHandle(address contractor) view returns (bytes32)',
  'function liquidityHandle() view returns (bytes32)',
  'function totalDepositedHandle() view returns (bytes32)',
  'function totalOutstandingHandle() view returns (bytes32)',
  'function accruedFeesHandle() view returns (bytes32)',
  'function multiplier() view returns (uint64)',
  'function feeBps() view returns (uint64)',
  'function keeper() view returns (address)',
  'event EpochClosed(uint256 indexed epochId)',
  'error EpochFinalizationPending()',
]);
const factoringAbi = parseAbi([
  'function deposit(bytes32 amountInput, bytes inputProof)',
  'function issueInvoice(address payer, bytes32 faceValueInput, uint64 dueDate, bytes inputProof) returns (uint256)',
  'function acceptInvoice(uint256 invoiceId)',
  'function advanceAgainstInvoice(uint256 invoiceId)',
  'function closeInvoice(uint256 invoiceId)',
  'function invoiceInfo(uint256 invoiceId) view returns (address contractor, address payer, uint64 dueDate, uint8 status)',
  'function invoiceFlags(uint256 invoiceId) view returns (bool payerAccepted, bool settlementStarted, bool contractorCloseApproved, bool payerCloseApproved)',
  'function nextInvoiceId() view returns (uint256)',
  'function advanceOutstandingHandle(uint256 invoiceId) view returns (bytes32)',
  'function positionHandle(address lender) view returns (bytes32)',
  'function liquidityHandle() view returns (bytes32)',
  'function advanceRateBps() view returns (uint64)',
  'function ceilingSet() view returns (bool)',
  'function ceilingHandle() view returns (bytes32)',
  'function outstandingByContractorHandle(address contractor) view returns (bytes32)',
  'event InvoiceIssued(uint256 indexed invoiceId, address indexed contractor, address indexed payer)',
]);
const periodAbi = parseAbi([
  'function closePeriod(address payer) returns (uint256)',
  'function finalizePeriod(address payer, uint256 periodId, bytes abiEncodedCleartexts, bytes decryptionProof)',
  'function currentPeriodOf(address payer) view returns (uint256)',
  'function periodInfo(address payer, uint256 periodId) view returns (bool closed, bool finalized, uint64 publicTotal)',
  'function totalHandle(address payer, uint256 periodId) view returns (bytes32)',
  'function auditorAccessOf(address payer) view returns (address)',
  'function setAuditorAccess(address auditorAccess)',
  'function keeperCloseAllowed(address payer) view returns (bool)',
  'event PeriodClosed(address indexed payer, uint256 indexed periodId)',
]);
const auditorAbi = parseAbi([
  'function delegate(address accountant, address contractAddress, uint64 expiry)',
  'function revoke(address accountant, address contractAddress)',
  'function expiryOf(address accountant, address contractAddress) view returns (uint64)',
  'function owner() view returns (address)',
]);
const incomeAbi = parseAbi([
  'function prove(address payer, address verifier, bytes32 thresholdInput, uint64 expiry, string label, bytes inputProof) returns (uint256)',
  'function nextProofId() view returns (uint256)',
  'function proofInfo(uint256 proofId) view returns (address contractor, address payer, address verifier, uint64 expiry, string label, bool revoked)',
  'function isValid(uint256 proofId) view returns (bool)',
  'function resultHandle(uint256 proofId) view returns (bytes32)',
  'event ProofCreated(uint256 indexed proofId, address indexed contractor, address indexed verifier)',
]);

interface TxRecord {
  label: string;
  hash: string;
  from?: string;
  to?: string;
  gasUsed?: string;
}
interface StepRecord {
  status: 'pending' | 'passed' | 'failed';
  detail: string;
  transactions: TxRecord[];
  data: Record<string, string>;
  error?: string;
}
interface E2eRecord {
  network: string;
  chainId: number;
  contracts: Record<string, string>;
  roles: Record<string, string>;
  steps: Record<string, StepRecord>;
  note: string;
  updatedAt: string;
}

function printChecklist(): void {
  console.log('Lo end to end run checklist, in order. Nothing was sent.');
  STEPS.forEach((step, index) => {
    console.log(`${index}. ${step.id}: ${step.title}`);
  });
  console.log('');
  console.log('Gate: the real run refuses BSC testnet unless Shay sets LO_ALLOW_TESTNET_E2E=shay-approved himself.');
  console.log('Env names: DEPLOYER_PRIVATE_KEY, KEEPER_PRIVATE_KEY, ISSUER_PRIVATE_KEY, FAUCET_PRIVATE_KEY (optional), BSC_TESTNET_RPC_URL, SEPOLIA_RPC_URL.');
  console.log('Role keys are generated once into ~/.lo-e2e-keys.env (mode 600, outside the repo); a later role is appended to the same file.');
  console.log('Progress records to e2e-record.json (gitignored). Passed steps are skipped on rerun.');
  console.log('Run with the keeper service stopped so it cannot close the period or epoch mid-run.');
  console.log('Run: set -a; source ~/.lo-keys.env; set +a');
  console.log(`     BSC_TESTNET_RPC_URL=${DEFAULT_BSC_RPC} LO_ALLOW_TESTNET_E2E=shay-approved node script/e2e.ts`);
}

function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').slice(0, 400);
}

function assertEq(label: string, actual: bigint, expected: bigint): void {
  if (actual !== expected) {
    throw new Error(`${label}: decrypted ${actual} micro units, expected ${expected}.`);
  }
}
function assertTrue(label: string, value: boolean): void {
  if (!value) throw new Error(`${label}: expected true, read false.`);
}
function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
// Basis points floor, matching the contract _bpsOf for these amounts.
function bpsOf(amount: bigint, bps: bigint): bigint {
  return (amount / 10_000n) * bps + ((amount % 10_000n) * bps) / 10_000n;
}

async function main(): Promise<void> {
  if (!hasApproval(process.env, 'LO_ALLOW_TESTNET_E2E')) {
    printChecklist();
    return;
  }
  requireApproval(process.env, 'LO_ALLOW_TESTNET_E2E', 'run the end to end checks against BSC testnet');

  const deployments = JSON.parse(readFileSync(join(REPO_ROOT, 'deployments.json'), 'utf8'));
  const contracts: Record<string, string> = deployments.loContracts ?? {};
  const requiredKeys = [
    'token', 'credentialRegistry', 'spendPolicy', 'payrollRouter', 'advancePool',
    'invoiceFactoring', 'periodTotals', 'incomeProof', 'auditorAccess', 'keeper', 'issuer',
  ];
  for (const key of requiredKeys) {
    if (!ADDRESS_RE.test(contracts[key] ?? '')) {
      throw new Error(`deployments.json loContracts.${key} is missing or not an address. Refusing to run blind.`);
    }
  }
  const underlying = deployments.zamaInfrastructure?.USDCMock;
  if (!ADDRESS_RE.test(underlying ?? '')) {
    throw new Error('deployments.json zamaInfrastructure.USDCMock is missing. Refusing to run blind.');
  }
  if (deployments.chainId !== 97) {
    throw new Error(`deployments.json chainId is ${deployments.chainId}, not 97. Refusing.`);
  }

  const rpcUrl = process.env.BSC_TESTNET_RPC_URL ?? DEFAULT_BSC_RPC;
  const pc: any = createPublicClient({ chain: viemBscTestnet, transport: http(rpcUrl) });
  const chainId = await pc.getChainId();
  if (chainId !== 97) {
    throw new Error(`RPC ${rpcUrl} reports chain ${chainId}, not BSC testnet 97. Refusing to send anything.`);
  }

  function envKey(names: string[]): string {
    for (const name of names) {
      const value = process.env[name]?.trim();
      if (value) return value.startsWith('0x') ? value : `0x${value}`;
    }
    throw new Error(`None of ${names.join(', ')} is set. Source ~/.lo-keys.env first. Nothing was sent.`);
  }
  function walletFromKey(key: string): any {
    return createWalletClient({
      account: privateKeyToAccount(key as `0x${string}`),
      chain: viemBscTestnet,
      transport: http(rpcUrl),
    });
  }
  const payer = walletFromKey(envKey(['DEPLOYER_PRIVATE_KEY']));
  const keeper = walletFromKey(envKey(['KEEPER_PRIVATE_KEY', 'LO_KEEPER_PRIVATE_KEY']));
  const issuer = walletFromKey(envKey(['ISSUER_PRIVATE_KEY', 'LO_ISSUER_PRIVATE_KEY']));
  const payerAddress: string = payer.account.address;
  if (!sameAddress(payerAddress, deployments.deployer ?? '')) {
    throw new Error(`DEPLOYER_PRIVATE_KEY is ${payerAddress}, deployments.json deployer is ${deployments.deployer}. The demo payer must be the deployer. Refusing.`);
  }
  if (!sameAddress(keeper.account.address, contracts.keeper)) {
    throw new Error(`Keeper key is ${keeper.account.address}, deployments.json keeper is ${contracts.keeper}. Refusing.`);
  }
  if (!sameAddress(issuer.account.address, contracts.issuer)) {
    throw new Error(`Issuer key is ${issuer.account.address}, deployments.json issuer is ${contracts.issuer}. Refusing.`);
  }

  // Role keys: generated once, stored only outside the repo, mode 600.
  const recordPath = process.env.LO_E2E_RECORD_PATH ?? join(REPO_ROOT, 'e2e-record.json');
  const keysPath = process.env.LO_E2E_KEYS_PATH ?? join(homedir(), '.lo-e2e-keys.env');
  const record: E2eRecord = existsSync(recordPath)
    ? JSON.parse(readFileSync(recordPath, 'utf8'))
    : {
        network: 'bscTestnet',
        chainId: 97,
        contracts: { ...contracts, underlying },
        roles: {},
        steps: {},
        note: 'Lo end to end record written by script/e2e.ts. Passed steps are skipped on rerun. Addresses only, no keys.',
        updatedAt: new Date().toISOString(),
      };
  for (const step of STEPS) {
    record.steps[step.id] ??= { status: 'pending', detail: 'Not run yet.', transactions: [], data: {} };
  }
  record.contracts = { ...contracts, underlying };
  record.roles.payer = payerAddress;
  record.roles.keeper = keeper.account.address;
  record.roles.issuer = issuer.account.address;

  const roleWallets: Record<RoleName, any> = {} as Record<RoleName, any>;
  if (existsSync(keysPath)) {
    const parsed: Record<string, string> = {};
    for (const line of readFileSync(keysPath, 'utf8').split('\n')) {
      const match = line.match(/^([A-Z0-9_]+)=(.+)$/);
      if (match) parsed[match[1]] = match[2].trim();
    }
    const appended: string[] = [];
    for (const role of ROLE_NAMES) {
      const key = parsed[`LO_E2E_${role.toUpperCase()}_PRIVATE_KEY`];
      if (key) {
        roleWallets[role] = walletFromKey(key.startsWith('0x') ? key : `0x${key}`);
      } else if (record.roles[role]) {
        throw new Error(
          `${recordPath} names ${role} ${record.roles[role]} but ${keysPath} has no LO_E2E_${role.toUpperCase()}_PRIVATE_KEY. Refusing to regenerate over a recorded role and orphan it.`,
        );
      } else {
        // A role added after the keys file was created, freshWallet:
        // generate it and append to the same file, mode 600.
        const freshKey = generatePrivateKey();
        roleWallets[role] = walletFromKey(freshKey);
        appended.push(`LO_E2E_${role.toUpperCase()}_PRIVATE_KEY=${freshKey}`);
      }
    }
    if (appended.length > 0) {
      const existingText = readFileSync(keysPath, 'utf8');
      const separator = existingText.endsWith('\n') || existingText === '' ? '' : '\n';
      writeFileSync(keysPath, `${existingText}${separator}${appended.join('\n')}\n`, { mode: 0o600 });
      chmodSync(keysPath, 0o600);
      console.log(`Generated ${appended.length} new role wallet(s) and appended to ${keysPath} (mode 600).`);
    }
  } else {
    if (ROLE_NAMES.some((role) => record.roles[role])) {
      throw new Error(
        `${recordPath} names role addresses but ${keysPath} is missing. Refusing to generate new role wallets and orphan the recorded ones. Restore the keys file or remove the record to start fresh.`,
      );
    }
    const lines: string[] = [];
    for (const role of ROLE_NAMES) {
      const key = generatePrivateKey();
      roleWallets[role] = walletFromKey(key);
      lines.push(`LO_E2E_${role.toUpperCase()}_PRIVATE_KEY=${key}`);
    }
    writeFileSync(keysPath, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(keysPath, 0o600);
    console.log(`Generated fresh role wallets. Keys stored only in ${keysPath} (mode 600).`);
  }
  for (const role of ROLE_NAMES) {
    const address: string = roleWallets[role].account.address;
    if (record.roles[role] && !sameAddress(record.roles[role], address)) {
      throw new Error(`Record role ${role} is ${record.roles[role]} but the keys file gives ${address}. Refusing to mix runs.`);
    }
    record.roles[role] = address;
  }
  const addr = (role: RoleName): string => roleWallets[role].account.address;
  console.log(`Lo e2e: BSC testnet chain 97, payer ${payerAddress}, record ${recordPath}`);
  for (const role of ROLE_NAMES) console.log(`  ${role}: ${addr(role)}`);

  function save(): void {
    record.updatedAt = new Date().toISOString();
    mkdirSync(dirname(recordPath), { recursive: true });
    const tmp = `${recordPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(tmp, recordPath);
  }
  save();

  // Record a value once (baseline, before balance, next id) so a rerun
  // after a mid-step failure asserts against the original reading.
  async function recorded(stepId: string, key: string, produce: () => Promise<string>): Promise<string> {
    const data = record.steps[stepId].data;
    if (data[key] === undefined) {
      data[key] = await produce();
      save();
    }
    return data[key];
  }
  function setData(stepId: string, key: string, value: string): void {
    record.steps[stepId].data[key] = value;
    save();
  }

  async function waitSuccess(stepId: string, label: string, hash: string): Promise<any> {
    const receipt = await pc.waitForTransactionReceipt({ hash });
    assertReceiptSuccess(label, receipt);
    const tx = record.steps[stepId].transactions.find((entry) => entry.label === label);
    if (tx && tx.gasUsed === undefined) {
      tx.gasUsed = String(receipt.gasUsed);
      save();
    }
    return receipt;
  }

  // Simulate, broadcast, record the hash, then await the receipt. A
  // recorded label is never resent: its receipt is rechecked instead.
  async function send(
    stepId: string,
    label: string,
    wallet: any,
    address: string,
    abi: unknown,
    functionName: string,
    args: unknown[],
  ): Promise<any> {
    const existing = record.steps[stepId].transactions.find((entry) => entry.label === label);
    if (existing) {
      console.log(`  ${label}: already sent ${existing.hash}, rechecking receipt.`);
      return waitSuccess(stepId, label, existing.hash);
    }
    let request: any = { address, abi, functionName, args, account: wallet.account.address };
    try {
      const simulated = await pc.simulateContract(request);
      request = simulated.request;
    } catch (error) {
      // An RPC gas cap on eth_call is not proof the transaction would
      // revert. FHE calls are heavy, so only that failure sends anyway,
      // and the receipt assertion still decides pass or fail.
      if (/gas|out of gas|exceeds/i.test(shortError(error))) {
        console.log(`  ${label}: simulation hit an RPC gas limit, sending and letting the receipt decide.`);
      } else {
        throw error;
      }
    }
    request.account = wallet.account;
    const hash: string = await wallet.writeContract(request);
    record.steps[stepId].transactions.push({ label, hash, from: wallet.account.address, to: address });
    save();
    const receipt = await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} gasUsed ${receipt.gasUsed}`);
    return receipt;
  }

  async function sendNative(
    stepId: string,
    label: string,
    to: string,
    value: bigint,
    fromWallet: any = payer,
  ): Promise<any> {
    const existing = record.steps[stepId].transactions.find((entry) => entry.label === label);
    if (existing) return waitSuccess(stepId, label, existing.hash);
    const hash: string = await fromWallet.sendTransaction({ to, value, chain: viemBscTestnet });
    record.steps[stepId].transactions.push({ label, hash, from: fromWallet.account.address, to });
    save();
    const receipt = await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} value ${value} wei gasUsed ${receipt.gasUsed}`);
    return receipt;
  }

  async function read(address: string, abi: unknown, functionName: string, args: unknown[] = []): Promise<any> {
    return pc.readContract({ address, abi, functionName, args });
  }

  // Assert a call reverts, by simulation only, nothing sent. The
  // revert message is returned for the record verbatim. A call that
  // simulates cleanly fails the step plainly.
  async function expectRevert(args: {
    label: string;
    from: string;
    address: string;
    abi: unknown;
    functionName: string;
    callArgs: unknown[];
    errorName: string;
  }): Promise<string> {
    try {
      await pc.simulateContract({
        address: args.address,
        abi: args.abi,
        functionName: args.functionName,
        args: args.callArgs,
        account: args.from,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const verbatim = message.replace(/\s+/g, ' ').slice(0, 1000);
      if (!verbatim.includes(args.errorName)) {
        throw new Error(
          `${args.label}: reverted, but not with ${args.errorName}. Verbatim revert: ${verbatim}`,
        );
      }
      console.log(`  ${args.label}: reverted as expected (${args.errorName}).`);
      return verbatim;
    }
    throw new Error(`${args.label}: simulated cleanly, expected a ${args.errorName} revert. Nothing was sent for this check.`);
  }

  // SDK client exactly as app/lib/fhe.ts and script/probe.ts build it.
  let fheClient: any = null;
  async function fhe(): Promise<any> {
    if (fheClient) return fheClient;
    const [{ createFhevmClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig }, { bscTestnet, sepolia }] =
      await Promise.all([import('@fhevm/sdk/viem'), import('@fhevm/sdk/chains')]);
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
    // Chain 97 has no KMSGeneration contract, so key verification runs
    // against Sepolia, same relayer and gateway. See AUDIT finding 47.
    fheClient = createFhevmClient({
      publicClient: createPublicClient({ chain: viemBscTestnet, transport: http(rpcUrl) }) as any,
      chain: bscTestnet,
      options: {
        keyVerification: {
          chain: sepolia,
          client: createPublicClient({
            chain: viemSepolia,
            transport: http(process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC),
          }),
        },
      },
    });
    return fheClient;
  }
  async function encrypt(
    contractAddress: string,
    userAddress: string,
    values: Array<{ type: string; value: boolean | bigint | number }>,
  ): Promise<{ encryptedValues: string[]; inputProof: string }> {
    const client = await fhe();
    const result = await client.encryptValues({ values, contractAddress, userAddress });
    if (!result.encryptedValues?.length || !result.inputProof) {
      throw new Error('encryptValues returned no encrypted value or no input proof. Refusing to send.');
    }
    return { encryptedValues: result.encryptedValues, inputProof: result.inputProof };
  }
  async function encrypt64(contractAddress: string, userAddress: string, value: bigint) {
    const enc = await encrypt(contractAddress, userAddress, [{ type: 'euint64', value }]);
    return { handle: enc.encryptedValues[0], inputProof: enc.inputProof };
  }

  // User decrypt with a permit per signer, app/lib/fhe.ts shape. The
  // relayer can lag a fresh handle, so failures retry a few times.
  // Signer is the local account object, not the wallet client: the
  // SDK viem adapter calls signer.signTypedData({ account: address,
  // ... }), and a wallet client treats a bare address account as a
  // JSON-RPC account, which sends eth_signTypedData_v4 to the RPC
  // and fails on BSC testnet. A privateKeyToAccount local account
  // signs the same call locally and ignores the address field. The
  // probe only worked because the Hardhat node answers that RPC.
  async function userDecrypt(args: {
    contractAddress: string;
    handles: string[];
    signer: any;
    delegatorAddress?: string;
    attempts?: number;
    retryDelayMs?: number;
  }): Promise<Array<bigint | boolean | string>> {
    const attempts = args.attempts ?? 5;
    const retryDelayMs = args.retryDelayMs ?? 10_000;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const client = await fhe();
        const transportKeyPair = await client.generateTransportKeyPair();
        const signedPermit = await client.signDecryptionPermit({
          contractAddresses: [args.contractAddress],
          startTimestamp: Math.floor(Date.now() / 1000),
          durationSeconds: 24 * 3600,
          signerAddress: args.signer.account.address,
          signer: args.signer.account,
          delegatorAddress: args.delegatorAddress,
          transportKeyPair,
        });
        const values = await client.decryptValues({
          encryptedValues: args.handles,
          contractAddress: args.contractAddress,
          transportKeyPair,
          signedPermit,
        });
        return normalizeClearValues(values as unknown[]);
      } catch (error) {
        lastError = error;
        if (attempt < attempts - 1) await sleep(retryDelayMs);
      }
    }
    throw lastError;
  }
  // One decrypt attempt with a fresh transport keypair and permit,
  // for reads that must fail (expired or revoked delegation). No
  // retries: a retry loop would only blur the failure being proven.
  async function expectDecryptFails(args: {
    label: string;
    contractAddress: string;
    handle: string;
    signer: any;
    delegatorAddress?: string;
  }): Promise<string> {
    try {
      const [value] = await userDecrypt({
        contractAddress: args.contractAddress,
        handles: [args.handle],
        signer: args.signer,
        delegatorAddress: args.delegatorAddress,
        attempts: 1,
      });
      throw new Error(
        `${args.label}: decrypt succeeded with a fresh permit and returned ${String(value)}, expected it to fail. ` +
          'A saved handle staying decryptable after expiry or revocation is a redeploy-deciding finding, recorded as a step failure, not faked as a pass.',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('expected it to fail')) throw error;
      const verbatim = message.replace(/\s+/g, ' ').slice(0, 1000);
      console.log(`  ${args.label}: decrypt failed as expected.`);
      return verbatim;
    }
  }
  async function decrypt64(contractAddress: string, handle: string, signer: any, delegatorAddress?: string): Promise<bigint> {
    if (!handle || handle === ZERO_HANDLE) return 0n;
    const [value] = await userDecrypt({ contractAddress, handles: [handle], signer, delegatorAddress });
    return BigInt(value as bigint);
  }
  async function tokenBalance(wallet: any): Promise<bigint> {
    const handle = await read(contracts.token, tokenAbi, 'confidentialBalanceOf', [wallet.account.address]);
    return decrypt64(contracts.token, String(handle), wallet);
  }
  // Public decrypt with the KMS proof a finalize call verifies, the
  // keeper and app publicDecryptWithProof shape. Retries while the
  // relayer catches up with a fresh close.
  async function publicDecryptWithProof(handles: string[]): Promise<{
    clearValues: Array<bigint | boolean | string>;
    abiEncodedCleartexts: string;
    decryptionProof: string;
  }> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        const client = await fhe();
        const result = await client.decryptPublicValuesWithSignatures({ encryptedValues: handles });
        const cleartexts = result.checkSignaturesArgs?.abiEncodedCleartexts;
        const proof = result.checkSignaturesArgs?.decryptionProof;
        if (!cleartexts || !proof) throw new Error('Public decryption returned no proof.');
        return {
          clearValues: normalizeClearValues(result.clearValues as unknown[]),
          abiEncodedCleartexts: cleartexts,
          decryptionProof: proof,
        };
      } catch (error) {
        lastError = error;
        if (attempt < 11) await sleep(15_000);
      }
    }
    throw lastError;
  }

  async function gasTargetWei(role: string): Promise<bigint> {
    const gasPrice: bigint = await pc.getGasPrice();
    const byBudget = gasPrice * (ROLE_GAS_UNITS[role] ?? 1_000_000n);
    const target = byBudget > MIN_ROLE_WEI ? byBudget : MIN_ROLE_WEI;
    return target > MAX_TOPUP_WEI ? MAX_TOPUP_WEI : target;
  }
  // Top a role wallet up from the deployer when below its target.
  // Labels carry a count so a later top-up is a new transaction while
  // a recorded one is never resent.
  async function ensureGas(stepId: string, role: string, wallet: any): Promise<void> {
    const target = await gasTargetWei(role);
    const balance: bigint = await pc.getBalance({ address: wallet.account.address });
    if (balance >= target) return;
    const amount = target - balance;
    const deployerBalance: bigint = await pc.getBalance({ address: payerAddress });
    if (deployerBalance <= amount) {
      throw new Error(
        `Deployer ${payerAddress} holds ${deployerBalance} wei, not enough to top up ${role} by ${amount} wei. Fund the deployer with tBNB and rerun.`,
      );
    }
    const count = STEPS.reduce(
      (sum, step) =>
        sum + record.steps[step.id].transactions.filter((tx) => tx.label.startsWith(`gas-topup:${role}:`)).length,
      0,
    );
    await sendNative(stepId, `gas-topup:${role}:${count + 1}`, wallet.account.address, amount);
  }

  function eventArg(receipt: any, address: string, abi: unknown, eventName: string, argName: string): bigint | null {
    for (const log of receipt.logs ?? []) {
      if (!sameAddress(log.address, address)) continue;
      try {
        const decoded: any = decodeEventLog({ abi: abi as never, topics: log.topics, data: log.data });
        if (decoded.eventName === eventName && decoded.args?.[argName] !== undefined) {
          return BigInt(decoded.args[argName]);
        }
      } catch {
        // A different event from the same contract. Keep looking.
      }
    }
    return null;
  }
  async function waitNextBlock(afterBlock: bigint): Promise<void> {
    while ((await pc.getBlock()).number <= afterBlock) await sleep(2_000);
  }

  async function step(
    id: string,
    run: () => Promise<{ detail: string; data?: Record<string, string> }>,
  ): Promise<void> {
    const entry = record.steps[id];
    if (entry.status === 'passed') {
      console.log(`Step ${id}: already passed, skipped.`);
      return;
    }
    const title = STEPS.find((entry2) => entry2.id === id)?.title;
    console.log(`Step ${id}: ${title}`);
    try {
      const result = await run();
      entry.status = 'passed';
      entry.detail = result.detail;
      entry.error = undefined;
      Object.assign(entry.data, result.data ?? {});
      save();
      console.log(`Step ${id} passed: ${result.detail}`);
    } catch (error) {
      entry.status = 'failed';
      entry.error = shortError(error);
      entry.detail = `Failed: ${entry.error}`;
      save();
      throw new Error(`Step ${id} failed: ${entry.error}\nRecorded in ${recordPath}. Fix the cause and rerun; passed steps and sent transactions are skipped.`);
    }
  }

  const baseline = async (key: string): Promise<bigint> =>
    BigInt(record.steps['preflight-and-gas'].data[key] ?? '0');

  // 0. Preflight and gas.
  await step('preflight-and-gas', async () => {
    for (const key of requiredKeys.filter((k) => k !== 'keeper' && k !== 'issuer')) {
      const code = await pc.getCode({ address: contracts[key] });
      if (!code || code === '0x') throw new Error(`No code at ${key} ${contracts[key]}. Refusing.`);
    }
    const tokenUnderlying = String(await read(contracts.token, tokenAbi, 'underlying'));
    if (!sameAddress(tokenUnderlying, underlying)) {
      throw new Error(`Token underlying reads ${tokenUnderlying}, deployments.json records ${underlying}. Refusing.`);
    }
    assertEq('token decimals', BigInt(await read(contracts.token, tokenAbi, 'decimals')), 6n);
    assertTrue('issuer isIssuer', Boolean(await read(contracts.credentialRegistry, registryAbi, 'isIssuer', [contracts.issuer])));
    const poolKeeper = String(await read(contracts.advancePool, poolAbi, 'keeper'));
    if (!sameAddress(poolKeeper, contracts.keeper)) throw new Error(`AdvancePool keeper reads ${poolKeeper}, expected ${contracts.keeper}.`);
    const routerKeeper = String(await read(contracts.payrollRouter, routerAbi, 'keeper'));
    if (!sameAddress(routerKeeper, contracts.keeper)) {
      throw new Error(
        `PayrollRouter keeper reads ${routerKeeper}, expected ${contracts.keeper}. The scheduled payment step needs the keeper wired on the router, executeScheduled only accepts the payer or that keeper. Refusing.`,
      );
    }
    assertTrue('factoring ceilingSet', Boolean(await read(contracts.invoiceFactoring, factoringAbi, 'ceilingSet')));
    const auditorOwner = String(await read(contracts.auditorAccess, auditorAbi, 'owner'));
    if (!sameAddress(auditorOwner, payerAddress)) {
      throw new Error(`Deployed AuditorAccess owner is ${auditorOwner}, not the demo payer ${payerAddress}. This run uses the demo payer instance only.`);
    }
    const multiplier = BigInt(await read(contracts.advancePool, poolAbi, 'multiplier'));
    const feeBps = BigInt(await read(contracts.advancePool, poolAbi, 'feeBps'));
    const advanceRateBps = BigInt(await read(contracts.invoiceFactoring, factoringAbi, 'advanceRateBps'));
    if (multiplier * U(3_000) < AMOUNTS.advanceGross) {
      throw new Error(`Multiplier ${multiplier} on a 3,000 running total cannot cover the 1,500 advance. Refusing.`);
    }
    const keeperCloseAllowed = Boolean(
      await read(contracts.periodTotals, periodAbi, 'keeperCloseAllowed', [payerAddress]),
    );
    const currentEpoch = BigInt(await read(contracts.advancePool, poolAbi, 'currentEpoch'));
    if (currentEpoch > 0n) {
      const info: any = await read(contracts.advancePool, poolAbi, 'epochInfo', [currentEpoch - 1n]);
      if (info[0] && !info[1]) {
        throw new Error(
          `Epoch ${currentEpoch - 1n} is closed but unfinalized, so lender deposit would revert. Finalize it first (keeper or the app lender screen), then rerun.`,
        );
      }
    }
    // Baselines, decrypted by the payer. The payer is the contract
    // owner, so pool and factoring totals are granted to this wallet.
    // Recorded once: a rerun asserts against the original readings.
    const data: Record<string, string> = {};
    data.multiplier = String(multiplier);
    data.feeBps = String(feeBps);
    data.advanceRateBps = String(advanceRateBps);
    data.keeperCloseAllowed = String(keeperCloseAllowed);
    data.baselineEpoch = String(currentEpoch);
    data.baselinePayerBalance = await recorded('preflight-and-gas', 'baselinePayerBalance', async () =>
      String(await tokenBalance(payer)),
    );
    const periodId = BigInt(await read(contracts.periodTotals, periodAbi, 'currentPeriodOf', [payerAddress]));
    data.baselinePeriodId = await recorded('preflight-and-gas', 'baselinePeriodId', async () => String(periodId));
    data.baselinePeriodTotal = await recorded('preflight-and-gas', 'baselinePeriodTotal', async () => {
      const handle = await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, BigInt(data.baselinePeriodId)]);
      return String(await decrypt64(contracts.periodTotals, String(handle), payer));
    });
    for (const [key, fn] of [
      ['baselinePoolLiquidity', 'liquidityHandle'],
      ['baselinePoolDeposited', 'totalDepositedHandle'],
      ['baselinePoolOutstanding', 'totalOutstandingHandle'],
      ['baselinePoolAccruedFees', 'accruedFeesHandle'],
    ] as const) {
      data[key] = await recorded('preflight-and-gas', key, async () => {
        const handle = await read(contracts.advancePool, poolAbi, fn);
        return String(await decrypt64(contracts.advancePool, String(handle), payer));
      });
    }
    data.baselineFactoringLiquidity = await recorded('preflight-and-gas', 'baselineFactoringLiquidity', async () => {
      const handle = await read(contracts.invoiceFactoring, factoringAbi, 'liquidityHandle');
      return String(await decrypt64(contracts.invoiceFactoring, String(handle), payer));
    });
    // Gas: deployer must cover role top-ups plus its own heavy calls.
    const gasPrice: bigint = await pc.getGasPrice();
    const deployerBalance: bigint = await pc.getBalance({ address: payerAddress });
    console.log(`  deployer balance ${deployerBalance} wei, gas price ${gasPrice} wei`);
    // freshWallet is deliberately not topped up here: its step funds
    // it with exactly 0.0002 tBNB and checks the drip threshold
    // against that balance.
    for (const role of ROLE_NAMES.filter((name) => name !== 'freshWallet')) {
      await ensureGas('preflight-and-gas', role, roleWallets[role]);
    }
    await ensureGas('preflight-and-gas', 'keeper', keeper);
    await ensureGas('preflight-and-gas', 'issuer', issuer);
    const afterTopups: bigint = await pc.getBalance({ address: payerAddress });
    const ownGasReserve = gasPrice * 40_000_000n;
    if (afterTopups < ownGasReserve) {
      throw new Error(
        `Deployer holds ${afterTopups} wei after role top-ups, under the ${ownGasReserve} wei reserve estimated for its own pay, batch and invoice calls at the live gas price. Fund the deployer with tBNB and rerun.`,
      );
    }
    data.deployerBalanceAfterTopups = String(afterTopups);
    data.gasPriceWei = String(gasPrice);
    return {
      detail:
        `Wiring read back, baselines decrypted (payer balance ${data.baselinePayerBalance}, period ${data.baselinePeriodId} total ${data.baselinePeriodTotal}, ` +
        `pool liquidity ${data.baselinePoolLiquidity}), role wallets funded, keeper period close opt-in ${keeperCloseAllowed}.`,
      data,
    };
  });

  // 1. Fund payer and lender by mint, approve, wrap.
  await step('fund', async () => {
    for (const [label, wallet, amount] of [
      ['payer', payer, AMOUNTS.payerFund],
      ['lender', roleWallets.lender, AMOUNTS.lenderFund],
    ] as const) {
      await send('fund', `fund:${label}-mint`, wallet, underlying, underlyingAbi, 'mint', [wallet.account.address, amount]);
      await send('fund', `fund:${label}-approve`, wallet, underlying, underlyingAbi, 'approve', [contracts.token, amount]);
      await send('fund', `fund:${label}-wrap`, wallet, contracts.token, tokenAbi, 'wrap', [wallet.account.address, amount]);
    }
    const payerBalance = await tokenBalance(payer);
    assertEq('payer balance after wrap', payerBalance, (await baseline('baselinePayerBalance')) + AMOUNTS.payerFund);
    const lenderBalance = await tokenBalance(roleWallets.lender);
    assertEq('lender balance after wrap', lenderBalance, AMOUNTS.lenderFund);
    return {
      detail: `Payer wrapped 20,000 and lender 10,000 test USDT. Decrypted balances payer ${payerBalance}, lender ${lenderBalance} micro units.`,
      data: { payerBalance: String(payerBalance), lenderBalance: String(lenderBalance) },
    };
  });

  // 2. Operator grants. The router moves payer funds for pay, batch
  // and payInvoice, so payer to factoring is not strictly needed by
  // the contracts; it is granted as tasked and expires in 7 days.
  // Contractor to pool is not needed: the pool pays advances from its
  // own balance and repayment moves payer to pool through the router.
  await step('operator-grants', async () => {
    const block = await pc.getBlock();
    const until = Number(block.timestamp) + 7 * 24 * 3600;
    const grants: Array<[string, any, string]> = [
      ['payer-router', payer, contracts.payrollRouter],
      ['payer-factoring', payer, contracts.invoiceFactoring],
      ['lender-pool', roleWallets.lender, contracts.advancePool],
      ['lender-factoring', roleWallets.lender, contracts.invoiceFactoring],
    ];
    for (const [label, wallet, operator] of grants) {
      const active = Boolean(await read(contracts.token, tokenAbi, 'isOperator', [wallet.account.address, operator]));
      if (!active) {
        await send('operator-grants', `operator:${label}:${until}`, wallet, contracts.token, tokenAbi, 'setOperator', [operator, until]);
      }
      assertTrue(`isOperator ${label}`, Boolean(await read(contracts.token, tokenAbi, 'isOperator', [wallet.account.address, operator])));
    }
    return {
      detail: `Operator grants live until ${until} (7 days): payer to router and factoring, lender to pool and factoring. No contractor grant: the contracts never move contractor funds.`,
      data: { operatorUntil: String(until) },
    };
  });

  // 3. Spend policy. Window cap and snapshot are large so the per
  // payment cap is the binding constraint in the blocked step, even
  // with spent-in-window preserved from any earlier demo policy.
  await step('spend-policy', async () => {
    const enc = await encrypt(contracts.spendPolicy, payerAddress, [
      { type: 'euint64', value: AMOUNTS.perPaymentCap },
      { type: 'euint64', value: AMOUNTS.windowCap },
      { type: 'euint64', value: 0n },
      { type: 'euint64', value: AMOUNTS.treasurySnapshot },
      { type: 'ebool', value: true },
      { type: 'euint8', value: 1 },
    ]);
    await send('spend-policy', 'policy:set', payer, contracts.spendPolicy, policyAbi, 'setPolicy', [
      ...enc.encryptedValues,
      30n * 24n * 3600n,
      enc.inputProof,
    ]);
    assertTrue('policyExists', Boolean(await read(contracts.spendPolicy, policyAbi, 'policyExists', [payerAddress])));
    const handles: any = await read(contracts.spendPolicy, policyAbi, 'policyHandles', [payerAddress]);
    const cap = await decrypt64(contracts.spendPolicy, String(handles[0]), payer);
    assertEq('per payment cap read back', cap, AMOUNTS.perPaymentCap);
    return {
      detail: `Policy set: 5,000 per payment cap decrypted back as ${cap} micro units, credential required tier 1, 30 day window.`,
      data: { perPaymentCap: String(cap) },
    };
  });

  // 4. Credentials for both contractors and freshWallet. The batch
  // item check needs contractor2 credentialed too, or that item
  // clamps to zero, and the fresh wallet payment needs freshWallet
  // credentialed for the same reason.
  await step('credentials', async () => {
    await ensureGas('credentials', 'issuer', issuer);
    for (const role of ['contractor', 'contractor2', 'freshWallet'] as const) {
      const enc = await encrypt(contracts.credentialRegistry, issuer.account.address, [
        { type: 'ebool', value: true },
        { type: 'euint8', value: 2 },
      ]);
      await send('credentials', `credential:${role}`, issuer, contracts.credentialRegistry, registryAbi, 'issue', [
        addr(role),
        enc.encryptedValues[0],
        enc.encryptedValues[1],
        enc.inputProof,
      ]);
      assertTrue(`hasCredential ${role}`, Boolean(await read(contracts.credentialRegistry, registryAbi, 'hasCredential', [addr(role)])));
      const credentialIssuer = String(await read(contracts.credentialRegistry, registryAbi, 'credentialIssuer', [addr(role)]));
      if (!sameAddress(credentialIssuer, contracts.issuer)) {
        throw new Error(`Credential issuer for ${role} reads ${credentialIssuer}, expected ${contracts.issuer}.`);
      }
    }
    const approvedHandle = await read(contracts.credentialRegistry, registryAbi, 'approvedHandle', [addr('contractor')]);
    const tierHandle = await read(contracts.credentialRegistry, registryAbi, 'tierHandle', [addr('contractor')]);
    const [approved, tier] = await userDecrypt({
      contractAddress: contracts.credentialRegistry,
      handles: [String(approvedHandle), String(tierHandle)],
      signer: roleWallets.contractor,
    });
    if (approved !== true) throw new Error(`Contractor approved flag decrypted to ${String(approved)}, expected true.`);
    assertEq('contractor tier', BigInt(tier as bigint), 2n);
    return {
      detail: 'Both contractors and freshWallet credentialed approved tier 2 by the issuer. Contractor decrypted own flag true and tier 2.',
      data: { contractorApproved: String(approved), contractorTier: String(tier) },
    };
  });

  // 5. Single pay.
  await step('single-pay', async () => {
    const before = BigInt(await recorded('single-pay', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const enc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.singlePay);
    await send('single-pay', 'pay:single', payer, contracts.payrollRouter, routerAbi, 'pay', [
      addr('contractor'),
      enc.handle,
      enc.inputProof,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    assertEq('contractor balance after single pay', after, before + AMOUNTS.singlePay);
    const totalHandle = await read(contracts.payrollRouter, routerAbi, 'runningTotalHandle', [payerAddress, addr('contractor')]);
    const runningTotal = await decrypt64(contracts.payrollRouter, String(totalHandle), payer);
    assertEq('running total after single pay', runningTotal, AMOUNTS.singlePay);
    return {
      detail: `Paid 2,000. Contractor balance decrypted ${before} to ${after}, running total ${runningTotal} micro units.`,
      data: { contractorAfter: String(after), runningTotal: String(runningTotal) },
    };
  });

  // 6. Batch pay of 2, one input proof.
  await step('batch-pay', async () => {
    const contractorBefore = BigInt(await recorded('batch-pay', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const contractor2Before = BigInt(await recorded('batch-pay', 'contractor2Before', async () =>
      String(await tokenBalance(roleWallets.contractor2)),
    ));
    const enc = await encrypt(contracts.payrollRouter, payerAddress, [
      { type: 'euint64', value: AMOUNTS.batchPay1 },
      { type: 'euint64', value: AMOUNTS.batchPay2 },
    ]);
    await send('batch-pay', 'pay:batch', payer, contracts.payrollRouter, routerAbi, 'payBatch', [
      [addr('contractor'), addr('contractor2')],
      enc.encryptedValues,
      enc.inputProof,
    ]);
    const contractorAfter = await tokenBalance(roleWallets.contractor);
    const contractor2After = await tokenBalance(roleWallets.contractor2);
    assertEq('contractor balance after batch', contractorAfter, contractorBefore + AMOUNTS.batchPay1);
    assertEq('contractor2 balance after batch', contractor2After, contractor2Before + AMOUNTS.batchPay2);
    return {
      detail: `Batch paid 1,000 and 500. Balances decrypted contractor ${contractorAfter}, contractor2 ${contractor2After} micro units.`,
      data: { contractorAfter: String(contractorAfter), contractor2After: String(contractor2After) },
    };
  });

  // 7. Advance. Running total is 3,000, multiplier 2 gives 6,000
  // headroom, gross 1,500 fits, fee is feeBps of gross deducted
  // upfront, net lands, gross is owed.
  await step('advance', async () => {
    await ensureGas('advance', 'lender', roleWallets.lender);
    await ensureGas('advance', 'contractor', roleWallets.contractor);
    const depositEnc = await encrypt64(contracts.advancePool, addr('lender'), AMOUNTS.poolDeposit);
    await send('advance', 'pool:lender-deposit', roleWallets.lender, contracts.advancePool, poolAbi, 'deposit', [
      depositEnc.handle,
      depositEnc.inputProof,
    ]);
    const positionHandle = await read(contracts.advancePool, poolAbi, 'positionHandle', [addr('lender')]);
    const position = await decrypt64(contracts.advancePool, String(positionHandle), roleWallets.lender);
    assertEq('lender pool position', position, AMOUNTS.poolDeposit);
    const lenderBalance = await tokenBalance(roleWallets.lender);
    assertEq('lender balance after deposit', lenderBalance, AMOUNTS.lenderFund - AMOUNTS.poolDeposit);

    const feeBps = await baseline('feeBps');
    const fee = bpsOf(AMOUNTS.advanceGross, feeBps);
    const net = AMOUNTS.advanceGross - fee;
    const before = BigInt(await recorded('advance', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const advanceEnc = await encrypt64(contracts.advancePool, addr('contractor'), AMOUNTS.advanceGross);
    await send('advance', 'pool:request-advance', roleWallets.contractor, contracts.advancePool, poolAbi, 'requestAdvance', [
      payerAddress,
      advanceEnc.handle,
      advanceEnc.inputProof,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    assertEq('contractor balance after advance', after, before + net);
    const netHandle = await read(contracts.advancePool, poolAbi, 'lastAdvanceNetHandle', [addr('contractor')]);
    assertEq('last advance net', await decrypt64(contracts.advancePool, String(netHandle), roleWallets.contractor), net);
    const outstandingHandle = await read(contracts.advancePool, poolAbi, 'outstandingHandle', [payerAddress, addr('contractor')]);
    const outstanding = await decrypt64(contracts.advancePool, String(outstandingHandle), roleWallets.contractor);
    assertEq('advance outstanding', outstanding, AMOUNTS.advanceGross);
    return {
      detail:
        `Lender deposited 5,000 (position decrypted ${position}). Contractor advanced 1,500 gross, fee ${fee} micro units at ${feeBps} bps, ` +
        `net ${net} landed, balance ${before} to ${after}, outstanding decrypted ${outstanding}.`,
      data: {
        lenderPosition: String(position),
        advanceFee: String(fee),
        advanceNet: String(net),
        contractorAfter: String(after),
        outstanding: String(outstanding),
      },
    };
  });

  // 8. Repayment waterfall: repay is min(gross, outstanding).
  await step('repayment-waterfall', async () => {
    const before = BigInt(await recorded('repayment-waterfall', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const enc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.waterfallPay);
    await send('repayment-waterfall', 'pay:waterfall', payer, contracts.payrollRouter, routerAbi, 'pay', [
      addr('contractor'),
      enc.handle,
      enc.inputProof,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    const expectedNet = AMOUNTS.waterfallPay - AMOUNTS.advanceGross;
    assertEq('contractor net from waterfall pay', after, before + expectedNet);
    const outstandingHandle = await read(contracts.advancePool, poolAbi, 'outstandingHandle', [payerAddress, addr('contractor')]);
    const outstanding = await decrypt64(contracts.advancePool, String(outstandingHandle), roleWallets.contractor);
    assertEq('outstanding after waterfall', outstanding, 0n);
    const liquidityHandle = await read(contracts.advancePool, poolAbi, 'liquidityHandle');
    const liquidity = await decrypt64(contracts.advancePool, String(liquidityHandle), payer);
    const fee = bpsOf(AMOUNTS.advanceGross, await baseline('feeBps'));
    assertEq(
      'pool liquidity after waterfall',
      liquidity,
      (await baseline('baselinePoolLiquidity')) + AMOUNTS.poolDeposit - (AMOUNTS.advanceGross - fee) + AMOUNTS.advanceGross,
    );
    return {
      detail:
        `Payer paid 2,000 gross. Repayment leg ${AMOUNTS.advanceGross} went to the pool, contractor net ${expectedNet} micro units ` +
        `(balance ${before} to ${after}), outstanding decrypted to zero, pool liquidity decrypted ${liquidity}.`,
      data: { contractorAfter: String(after), outstanding: String(outstanding), poolLiquidity: String(liquidity) },
    };
  });

  // 9. Invoice factoring. Liquidity must exist in InvoiceFactoring
  // itself, so the lender deposits there too. Settlement keeps the
  // advance share and forwards the residual. Status stays Advanced
  // after settlement until both parties close, which this step does.
  await step('invoice', async () => {
    await ensureGas('invoice', 'lender', roleWallets.lender);
    await ensureGas('invoice', 'contractor', roleWallets.contractor);
    const depositEnc = await encrypt64(contracts.invoiceFactoring, addr('lender'), AMOUNTS.factoringDeposit);
    await send('invoice', 'factoring:lender-deposit', roleWallets.lender, contracts.invoiceFactoring, factoringAbi, 'deposit', [
      depositEnc.handle,
      depositEnc.inputProof,
    ]);
    const positionHandle = await read(contracts.invoiceFactoring, factoringAbi, 'positionHandle', [addr('lender')]);
    const position = await decrypt64(contracts.invoiceFactoring, String(positionHandle), roleWallets.lender);
    assertEq('lender factoring position', position, AMOUNTS.factoringDeposit);

    const invoiceId = BigInt(await recorded('invoice', 'invoiceId', async () =>
      String(await read(contracts.invoiceFactoring, factoringAbi, 'nextInvoiceId')),
    ));
    const dueDate = BigInt(await recorded('invoice', 'dueDate', async () => {
      const block = await pc.getBlock();
      return String(Number(block.timestamp) + 7 * 24 * 3600);
    }));
    const issueEnc = await encrypt64(contracts.invoiceFactoring, addr('contractor'), AMOUNTS.invoiceFace);
    const issueReceipt = await send('invoice', 'invoice:issue', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'issueInvoice', [
      payerAddress,
      issueEnc.handle,
      dueDate,
      issueEnc.inputProof,
    ]);
    const eventId = eventArg(issueReceipt, contracts.invoiceFactoring, factoringAbi, 'InvoiceIssued', 'invoiceId');
    if (eventId !== null && eventId !== invoiceId) {
      throw new Error(`InvoiceIssued event id ${eventId} does not match recorded next id ${invoiceId}. Another invoice landed in between.`);
    }
    await send('invoice', 'invoice:accept', payer, contracts.invoiceFactoring, factoringAbi, 'acceptInvoice', [invoiceId]);

    const rateBps = await baseline('advanceRateBps');
    const advance = bpsOf(AMOUNTS.invoiceFace, rateBps);
    const beforeAdvance = BigInt(await recorded('invoice', 'contractorBeforeAdvance', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    await send('invoice', 'invoice:advance', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'advanceAgainstInvoice', [invoiceId]);
    const afterAdvance = await tokenBalance(roleWallets.contractor);
    assertEq('contractor balance after invoice advance', afterAdvance, beforeAdvance + advance);
    const outstandingHandle = await read(contracts.invoiceFactoring, factoringAbi, 'advanceOutstandingHandle', [invoiceId]);
    assertEq(
      'invoice advance outstanding',
      await decrypt64(contracts.invoiceFactoring, String(outstandingHandle), roleWallets.contractor),
      advance,
    );
    let info: any = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceInfo', [invoiceId]);
    assertEq('invoice status after advance', BigInt(info[3]), 1n);

    const beforePay = BigInt(await recorded('invoice', 'contractorBeforePay', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const payEnc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.invoicePay);
    await send('invoice', 'invoice:pay', payer, contracts.payrollRouter, routerAbi, 'payInvoice', [
      invoiceId,
      payEnc.handle,
      payEnc.inputProof,
    ]);
    const afterPay = await tokenBalance(roleWallets.contractor);
    assertEq('contractor residual after invoice pay', afterPay, beforePay + (AMOUNTS.invoicePay - advance));
    assertEq(
      'invoice outstanding after settle',
      await decrypt64(contracts.invoiceFactoring, String(await read(contracts.invoiceFactoring, factoringAbi, 'advanceOutstandingHandle', [invoiceId])), roleWallets.contractor),
      0n,
    );
    const flags: any = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceFlags', [invoiceId]);
    assertTrue('invoice payerAccepted flag', Boolean(flags[0]));
    assertTrue('invoice settlementStarted flag', Boolean(flags[1]));

    await send('invoice', 'invoice:close-contractor', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'closeInvoice', [invoiceId]);
    await send('invoice', 'invoice:close-payer', payer, contracts.invoiceFactoring, factoringAbi, 'closeInvoice', [invoiceId]);
    info = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceInfo', [invoiceId]);
    assertEq('invoice status after both close', BigInt(info[3]), 2n);
    if (!sameAddress(String(info[0]), addr('contractor')) || !sameAddress(String(info[1]), payerAddress)) {
      throw new Error(`Invoice parties read ${info[0]} and ${info[1]}, expected contractor and payer.`);
    }
    return {
      detail:
        `Invoice ${invoiceId} face 1,000: advance ${advance} micro units at ${rateBps} bps landed, payer paid 1,000 through the router, ` +
        `residual ${AMOUNTS.invoicePay - advance} reached the contractor, outstanding decrypted to zero, both parties closed, status Settled.`,
      data: {
        invoiceId: String(invoiceId),
        invoiceAdvance: String(advance),
        contractorAfterAdvance: String(afterAdvance),
        contractorAfterPay: String(afterPay),
        invoiceStatus: String(info[3]),
      },
    };
  });

  // 10. Scheduled payment. The payer to router operator grant from
  // step 2 is what lets the keeper move payer funds at execution;
  // no separate schedule grant exists in the contract, and expiry of
  // that grant is how a keeper is stopped. A short grant here would
  // break every later payer payment, so the existing 7 day grant is
  // asserted instead. executeScheduled accepts only the payer or the
  // router keeper and reverts ScheduleNotDue before firstDue, so
  // firstDue is set about 20 seconds out and the keeper execution
  // waits for the chain clock. The stranger check runs by simulation
  // only, nothing sent, and the authorization check fires before the
  // due check in the contract, so it reverts NotPayerOrKeeper at any
  // time.
  await step('scheduled-payment', async () => {
    await ensureGas('scheduled-payment', 'keeper', keeper);
    await ensureGas('scheduled-payment', 'auditor', roleWallets.auditor);
    assertTrue(
      'payer to router operator grant live for scheduled execution',
      Boolean(await read(contracts.token, tokenAbi, 'isOperator', [payerAddress, contracts.payrollRouter])),
    );
    const scheduleId = BigInt(await recorded('scheduled-payment', 'scheduleId', async () =>
      String(await read(contracts.payrollRouter, routerAbi, 'nextScheduleId')),
    ));
    const firstDue = BigInt(await recorded('scheduled-payment', 'firstDue', async () => {
      const block = await pc.getBlock();
      return String(Number(block.timestamp) + 20);
    }));
    const before = BigInt(await recorded('scheduled-payment', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const enc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.scheduledPay);
    const createReceipt = await send('scheduled-payment', 'schedule:create', payer, contracts.payrollRouter, routerAbi, 'schedule', [
      addr('contractor'),
      enc.handle,
      enc.inputProof,
      3600n,
      firstDue,
      1,
    ]);
    const eventId = eventArg(createReceipt, contracts.payrollRouter, routerAbi, 'ScheduleCreated', 'scheduleId');
    if (eventId !== null && eventId !== scheduleId) {
      throw new Error(`ScheduleCreated event id ${eventId} does not match recorded next id ${scheduleId}. Another schedule landed in between.`);
    }
    let info: any = await read(contracts.payrollRouter, routerAbi, 'scheduleInfo', [scheduleId]);
    if (!sameAddress(String(info[0]), payerAddress) || !sameAddress(String(info[1]), addr('contractor'))) {
      throw new Error(`Schedule parties read ${info[0]} and ${info[1]}, expected payer and contractor.`);
    }
    assertEq('schedule firstDue', BigInt(info[3]), firstDue);
    assertEq('schedule executionsLeft before execute', BigInt(info[4]), 1n);
    assertTrue('schedule exists', Boolean(info[6]));

    // Recorded once: after the keeper executes, the schedule is
    // inactive and the contract checks that before authorization,
    // so re-simulating on a rerun would revert ScheduleNotActive
    // instead and mask the proven NotPayerOrKeeper.
    const strangerRevert = await recorded('scheduled-payment', 'strangerExecuteRevert', async () =>
      expectRevert({
        label: 'stranger executeScheduled',
        from: addr('auditor'),
        address: contracts.payrollRouter,
        abi: routerAbi,
        functionName: 'executeScheduled',
        callArgs: [scheduleId],
        errorName: 'NotPayerOrKeeper',
      }),
    );

    // Wait for the chain clock to reach firstDue, then keeper fires.
    for (let waited = 0; ; waited += 3) {
      const block = await pc.getBlock();
      if (BigInt(block.timestamp) >= firstDue) break;
      if (waited > 180) throw new Error(`Chain timestamp ${block.timestamp} never reached schedule firstDue ${firstDue}.`);
      await sleep(3_000);
    }
    const executeReceipt = await send('scheduled-payment', 'schedule:keeper-execute', keeper, contracts.payrollRouter, routerAbi, 'executeScheduled', [
      scheduleId,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    assertEq('contractor balance after scheduled pay', after, before + AMOUNTS.scheduledPay);
    info = await read(contracts.payrollRouter, routerAbi, 'scheduleInfo', [scheduleId]);
    assertEq('schedule executionsLeft after execute', BigInt(info[4]), 0n);
    const totalHandle = await read(contracts.payrollRouter, routerAbi, 'runningTotalHandle', [payerAddress, addr('contractor')]);
    const runningTotal = await decrypt64(contracts.payrollRouter, String(totalHandle), payer);
    return {
      detail:
        `Scheduled 300 to contractor, due ${firstDue}. Stranger executeScheduled reverted NotPayerOrKeeper (simulation only). ` +
        `Keeper executed at or after due, contractor balance decrypted ${before} to ${after}, running total ${runningTotal} micro units, executions left zero.`,
      data: {
        scheduleId: String(scheduleId),
        firstDue: String(firstDue),
        contractorBefore: String(before),
        contractorAfter: String(after),
        runningTotal: String(runningTotal),
        strangerExecuteRevert: strangerRevert,
        executeHash: String(executeReceipt.transactionHash),
      },
    };
  });

  // 11. Blocked pay over the per payment cap, before the period
  // closes so the open period total can be decrypted either side.
  // Payer balance covers 6,000, window and reserve caps are large,
  // credential is valid, so the per payment cap is the binding
  // constraint. Contract design: select clamps the whole payment to
  // zero, it does not pay the cap, and the transaction succeeds with
  // a normal looking receipt. If it reverts instead, send() throws
  // at simulation or receipt and this step fails plainly.
  await step('blocked-pay', async () => {
    const periodId = BigInt(await read(contracts.periodTotals, periodAbi, 'currentPeriodOf', [payerAddress]));
    const before = BigInt(await recorded('blocked-pay', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const payerBefore = BigInt(await recorded('blocked-pay', 'payerBefore', async () =>
      String(await tokenBalance(payer)),
    ));
    const periodBefore = BigInt(await recorded('blocked-pay', 'periodTotalBefore', async () => {
      const handle = await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, periodId]);
      return String(await decrypt64(contracts.periodTotals, String(handle), payer));
    }));
    if (payerBefore < AMOUNTS.blockedPay) {
      throw new Error(`Payer balance ${payerBefore} micro units cannot cover the 6,000 blocked pay, so balance would bind instead of policy. Refusing to record a misleading blocked case.`);
    }
    const enc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.blockedPay);
    const receipt = await send('blocked-pay', 'pay:blocked-over-cap', payer, contracts.payrollRouter, routerAbi, 'pay', [
      addr('contractor'),
      enc.handle,
      enc.inputProof,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    const payerAfter = await tokenBalance(payer);
    const periodHandle = await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, periodId]);
    const periodAfter = await decrypt64(contracts.periodTotals, String(periodHandle), payer);
    const lastHandle = await read(contracts.payrollRouter, routerAbi, 'lastPaymentHandle', [payerAddress, addr('contractor')]);
    const lastPayment = await decrypt64(contracts.payrollRouter, String(lastHandle), payer);
    assertEq('blocked pay contractor balance unchanged', after, before);
    assertEq('blocked pay payer balance unchanged', payerAfter, payerBefore);
    assertEq('blocked pay period total unchanged', periodAfter, periodBefore);
    assertEq('blocked pay last payment handle', lastPayment, 0n);
    return {
      detail:
        `Paid 6,000 against the 5,000 per payment cap with payer balance ${payerBefore} micro units covering it. Transaction ${receipt.transactionHash} succeeded. ` +
        `Contractor balance decrypted unchanged at ${after}, payer unchanged at ${payerAfter}, open period ${periodId} total unchanged at ${periodAfter}, ` +
        `last payment ${lastPayment}: the payment clamped to zero, not to the cap, with a normal looking transaction.`,
      data: {
        contractorBefore: String(before),
        contractorAfter: String(after),
        contractorDelta: String(after - before),
        payerBefore: String(payerBefore),
        payerAfter: String(payerAfter),
        periodId: String(periodId),
        periodTotalBefore: String(periodBefore),
        periodTotalAfter: String(periodAfter),
        lastPayment: String(lastPayment),
        hash: String(receipt.transactionHash),
        behavior: 'clamp-to-zero-tx-succeeds',
      },
    };
  });

  // 12. Period close and finalize. Keeper closes because the demo
  // payer opted in at deploy; payer closes if that opt-in is off.
  await step('period-close-finalize', async () => {
    const periodId = BigInt(await recorded('period-close-finalize', 'periodId', async () =>
      String(await read(contracts.periodTotals, periodAbi, 'currentPeriodOf', [payerAddress])),
    ));
    if (periodId !== (await baseline('baselinePeriodId'))) {
      throw new Error(
        `Current period is ${periodId}, baseline period was ${await baseline('baselinePeriodId')}. Something closed the period mid-run, likely a live keeper. Totals would be split, so this run cannot assert honestly.`,
      );
    }
    const optIn = record.steps['preflight-and-gas'].data.keeperCloseAllowed === 'true';
    const closer = optIn ? keeper : payer;
    if (optIn) await ensureGas('period-close-finalize', 'keeper', keeper);
    const closeReceipt = await send('period-close-finalize', 'period:close', closer, contracts.periodTotals, periodAbi, 'closePeriod', [payerAddress]);
    const eventId = eventArg(closeReceipt, contracts.periodTotals, periodAbi, 'PeriodClosed', 'periodId');
    if (eventId !== null && eventId !== periodId) {
      throw new Error(`PeriodClosed event id ${eventId} does not match recorded period ${periodId}.`);
    }
    const handle = String(await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, periodId]));
    const decrypted = await publicDecryptWithProof([handle]);
    const clearTotal = BigInt(decrypted.clearValues[0] as bigint);
    assertEq('period public total', clearTotal, (await baseline('baselinePeriodTotal')) + PERIOD_TOTAL_DELTA);
    await send('period-close-finalize', 'period:finalize', payer, contracts.periodTotals, periodAbi, 'finalizePeriod', [
      payerAddress,
      periodId,
      decrypted.abiEncodedCleartexts,
      decrypted.decryptionProof,
    ]);
    const info: any = await read(contracts.periodTotals, periodAbi, 'periodInfo', [payerAddress, periodId]);
    assertTrue('period closed flag', Boolean(info[0]));
    assertTrue('period finalized flag', Boolean(info[1]));
    assertEq('periodInfo publicTotal', BigInt(info[2]), clearTotal);
    setData('period-close-finalize', 'periodTotalHandle', handle);
    return {
      detail:
        `Period ${periodId} closed by the ${optIn ? 'keeper under payer opt-in' : 'payer'}, public decrypted total ${clearTotal} micro units ` +
        `(baseline plus ${PERIOD_TOTAL_DELTA} of router payments), finalized with KMS proof, periodInfo read back.`,
      data: { periodId: String(periodId), publicTotal: String(clearTotal), closedBy: optIn ? 'keeper' : 'payer' },
    };
  });

  // 13. Factoring ceiling. Runs after the period close on purpose:
  // payInvoice passes the spend policy and records into the period
  // total, so paying a 2,000,000 invoice here lands in the next
  // period and needs the per payment cap raised first, while the
  // blocked step already proved the 5,000 cap. The ceiling is all
  // or nothing in the contract, not a partial clamp: an advance
  // that does not fit under the per-contractor ceiling clamps to
  // zero, marks the invoice Advanced, and stays retryable because
  // the retry gate is outstanding still being zero. That is the
  // documented behavior asserted here, decrypted at each leg. If
  // Shay expected a partial advance up to the ceiling, this step
  // passing is the evidence that a redeploy would be needed.
  await step('factoring-ceiling', async () => {
    await ensureGas('factoring-ceiling', 'lender', roleWallets.lender);
    await ensureGas('factoring-ceiling', 'contractor', roleWallets.contractor);
    const ceiling = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'ceilingHandle')),
      payer,
    );
    assertEq('factoring per-contractor ceiling decrypted by owner', ceiling, AMOUNTS.factoringCeiling);
    const rateBps = await baseline('advanceRateBps');
    const expectedAdvance = bpsOf(AMOUNTS.ceilingInvoiceFace, rateBps);
    if (expectedAdvance <= ceiling) {
      throw new Error(
        `Advance ${expectedAdvance} micro units at ${rateBps} bps does not exceed the ceiling ${ceiling}, so this step would not test the ceiling. Refusing.`,
      );
    }
    assertTrue(
      'lender to factoring operator grant live',
      Boolean(await read(contracts.token, tokenAbi, 'isOperator', [addr('lender'), contracts.invoiceFactoring])),
    );
    assertTrue(
      'payer to router operator grant live',
      Boolean(await read(contracts.token, tokenAbi, 'isOperator', [payerAddress, contracts.payrollRouter])),
    );
    // Lender funds 2,000,000 of factoring liquidity, test money.
    for (const [label, wallet, amount] of [
      ['lender', roleWallets.lender, AMOUNTS.ceilingLiquidity],
    ] as const) {
      // USDCMock mint reverts above 1,000,000 test USDT per call, so mint in halves.
      await send('factoring-ceiling', `ceiling:${label}-mint-1`, wallet, underlying, underlyingAbi, 'mint', [wallet.account.address, amount / 2n]);
      await send('factoring-ceiling', `ceiling:${label}-mint-2`, wallet, underlying, underlyingAbi, 'mint', [wallet.account.address, amount - amount / 2n]);
      await send('factoring-ceiling', `ceiling:${label}-approve`, wallet, underlying, underlyingAbi, 'approve', [contracts.token, amount]);
      await send('factoring-ceiling', `ceiling:${label}-wrap`, wallet, contracts.token, tokenAbi, 'wrap', [wallet.account.address, amount]);
    }
    const depositEnc = await encrypt64(contracts.invoiceFactoring, addr('lender'), AMOUNTS.ceilingLiquidity);
    await send('factoring-ceiling', 'ceiling:lender-deposit', roleWallets.lender, contracts.invoiceFactoring, factoringAbi, 'deposit', [
      depositEnc.handle,
      depositEnc.inputProof,
    ]);
    const position = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'positionHandle', [addr('lender')])),
      roleWallets.lender,
    );
    assertEq('lender factoring position after ceiling deposit', position, AMOUNTS.factoringDeposit + AMOUNTS.ceilingLiquidity);
    const liquidity = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'liquidityHandle')),
      payer,
    );
    if (liquidity < expectedAdvance) {
      throw new Error(`Factoring liquidity ${liquidity} micro units is under the ${expectedAdvance} advance, so liquidity would bind instead of the ceiling. Refusing a misleading ceiling case.`);
    }

    const invoiceId = BigInt(await recorded('factoring-ceiling', 'invoiceId', async () =>
      String(await read(contracts.invoiceFactoring, factoringAbi, 'nextInvoiceId')),
    ));
    const dueDate = BigInt(await recorded('factoring-ceiling', 'dueDate', async () => {
      const block = await pc.getBlock();
      return String(Number(block.timestamp) + 7 * 24 * 3600);
    }));
    const issueEnc = await encrypt64(contracts.invoiceFactoring, addr('contractor'), AMOUNTS.ceilingInvoiceFace);
    const issueReceipt = await send('factoring-ceiling', 'ceiling:invoice-issue', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'issueInvoice', [
      payerAddress,
      issueEnc.handle,
      dueDate,
      issueEnc.inputProof,
    ]);
    const eventId = eventArg(issueReceipt, contracts.invoiceFactoring, factoringAbi, 'InvoiceIssued', 'invoiceId');
    if (eventId !== null && eventId !== invoiceId) {
      throw new Error(`InvoiceIssued event id ${eventId} does not match recorded next id ${invoiceId}. Another invoice landed in between.`);
    }
    await send('factoring-ceiling', 'ceiling:invoice-accept', payer, contracts.invoiceFactoring, factoringAbi, 'acceptInvoice', [invoiceId]);

    const beforeAdvance = BigInt(await recorded('factoring-ceiling', 'contractorBeforeAdvance', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const advanceReceipt = await send('factoring-ceiling', 'ceiling:advance-over-ceiling', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'advanceAgainstInvoice', [invoiceId]);
    const afterAdvance = BigInt(await recorded('factoring-ceiling', 'contractorAfterAdvance', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    assertEq('contractor balance after over-ceiling advance attempt', afterAdvance, beforeAdvance);
    let outstanding = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'advanceOutstandingHandle', [invoiceId])),
      roleWallets.contractor,
    );
    assertEq('ceiling invoice outstanding after advance attempt', outstanding, 0n);
    const contractorOutstanding = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'outstandingByContractorHandle', [addr('contractor')])),
      roleWallets.contractor,
    );
    assertEq('contractor aggregate factoring outstanding', contractorOutstanding, 0n);
    let info: any = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceInfo', [invoiceId]);
    assertEq('ceiling invoice status after advance attempt', BigInt(info[3]), 1n);
    let flags: any = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceFlags', [invoiceId]);
    assertTrue('ceiling invoice payerAccepted flag', Boolean(flags[0]));
    if (Boolean(flags[1])) throw new Error('Ceiling invoice settlementStarted is true before any settlement payment.');

    // Retry gate: the same call again. Documented behavior is zero
    // again while the advance still does not fit, invoice still
    // Advanced and unsettled, so still retryable later.
    const retryReceipt = await send('factoring-ceiling', 'ceiling:advance-retry', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'advanceAgainstInvoice', [invoiceId]);
    const afterRetry = BigInt(await recorded('factoring-ceiling', 'contractorAfterRetry', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    assertEq('contractor balance after advance retry', afterRetry, beforeAdvance);
    outstanding = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'advanceOutstandingHandle', [invoiceId])),
      roleWallets.contractor,
    );
    assertEq('ceiling invoice outstanding after retry', outstanding, 0n);
    info = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceInfo', [invoiceId]);
    assertEq('ceiling invoice status after retry, still retryable', BigInt(info[3]), 1n);
    flags = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceFlags', [invoiceId]);
    if (Boolean(flags[1])) throw new Error('Ceiling invoice settlementStarted is true after retry, so it would no longer be retryable.');

    // Raise the policy so the 2,000,000 payInvoice passes: per
    // payment cap, window cap and treasury snapshot all have to
    // cover spent-in-window plus 2,000,000.
    async function setPayerPolicy(label: string, perPaymentCap: bigint): Promise<bigint> {
      const enc = await encrypt(contracts.spendPolicy, payerAddress, [
        { type: 'euint64', value: perPaymentCap },
        { type: 'euint64', value: AMOUNTS.raisedWindowCap },
        { type: 'euint64', value: 0n },
        { type: 'euint64', value: AMOUNTS.raisedWindowCap },
        { type: 'ebool', value: true },
        { type: 'euint8', value: 1 },
      ]);
      await send('factoring-ceiling', label, payer, contracts.spendPolicy, policyAbi, 'setPolicy', [
        ...enc.encryptedValues,
        30n * 24n * 3600n,
        enc.inputProof,
      ]);
      const handles: any = await read(contracts.spendPolicy, policyAbi, 'policyHandles', [payerAddress]);
      const cap = await decrypt64(contracts.spendPolicy, String(handles[0]), payer);
      assertEq(`per payment cap after ${label}`, cap, perPaymentCap);
      return cap;
    }
    const raisedCap = await setPayerPolicy('ceiling:policy-raise', AMOUNTS.raisedPerPaymentCap);

    // Payer funds and pays the invoice in full. Outstanding is
    // zero, so the whole 2,000,000 is residual to the contractor.
    await send('factoring-ceiling', 'ceiling:payer-mint-1', payer, underlying, underlyingAbi, 'mint', [payerAddress, AMOUNTS.ceilingInvoiceFace / 2n]);
    await send('factoring-ceiling', 'ceiling:payer-mint-2', payer, underlying, underlyingAbi, 'mint', [payerAddress, AMOUNTS.ceilingInvoiceFace - AMOUNTS.ceilingInvoiceFace / 2n]);
    await send('factoring-ceiling', 'ceiling:payer-approve', payer, underlying, underlyingAbi, 'approve', [contracts.token, AMOUNTS.ceilingInvoiceFace]);
    await send('factoring-ceiling', 'ceiling:payer-wrap', payer, contracts.token, tokenAbi, 'wrap', [payerAddress, AMOUNTS.ceilingInvoiceFace]);
    const beforePay = BigInt(await recorded('factoring-ceiling', 'contractorBeforePay', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const payEnc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.ceilingInvoiceFace);
    await send('factoring-ceiling', 'ceiling:invoice-pay', payer, contracts.payrollRouter, routerAbi, 'payInvoice', [
      invoiceId,
      payEnc.handle,
      payEnc.inputProof,
    ]);
    const afterPay = await tokenBalance(roleWallets.contractor);
    assertEq('contractor residual after ceiling invoice pay', afterPay, beforePay + AMOUNTS.ceilingInvoiceFace);
    outstanding = await decrypt64(
      contracts.invoiceFactoring,
      String(await read(contracts.invoiceFactoring, factoringAbi, 'advanceOutstandingHandle', [invoiceId])),
      roleWallets.contractor,
    );
    assertEq('ceiling invoice outstanding after settle', outstanding, 0n);
    flags = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceFlags', [invoiceId]);
    assertTrue('ceiling invoice settlementStarted after pay', Boolean(flags[1]));

    await send('factoring-ceiling', 'ceiling:close-contractor', roleWallets.contractor, contracts.invoiceFactoring, factoringAbi, 'closeInvoice', [invoiceId]);
    await send('factoring-ceiling', 'ceiling:close-payer', payer, contracts.invoiceFactoring, factoringAbi, 'closeInvoice', [invoiceId]);
    info = await read(contracts.invoiceFactoring, factoringAbi, 'invoiceInfo', [invoiceId]);
    assertEq('ceiling invoice status after both close', BigInt(info[3]), 2n);

    // Restore the 5,000 per payment cap. Window cap and snapshot
    // stay at 10,000,000: spent-in-window is preserved across
    // policy edits and is now about 2,006,800, so restoring the
    // 1,000,000 window would clamp the fresh wallet payment.
    const restoredCap = await setPayerPolicy('ceiling:policy-restore', AMOUNTS.perPaymentCap);
    return {
      detail:
        `Ceiling decrypted ${ceiling} micro units. Invoice ${invoiceId} face 2,000,000, advance at ${rateBps} bps would be ${expectedAdvance}, above the ceiling: ` +
        `advance transaction ${advanceReceipt.transactionHash} succeeded and paid zero, outstanding decrypted zero, retry ${retryReceipt.transactionHash} also paid zero with the invoice still Advanced and unsettled, so still retryable. ` +
        `All or nothing, no partial clamp to the ceiling. Policy cap raised to ${raisedCap}, payer paid 2,000,000 through the router, full residual landed, outstanding zero, both closed Settled, policy cap restored to ${restoredCap} with window left raised.`,
      data: {
        ceiling: String(ceiling),
        invoiceId: String(invoiceId),
        expectedAdvance: String(expectedAdvance),
        lenderPosition: String(position),
        factoringLiquidity: String(liquidity),
        contractorBeforeAdvance: String(beforeAdvance),
        contractorAfterAdvance: String(afterAdvance),
        contractorAfterRetry: String(afterRetry),
        contractorAfterPay: String(afterPay),
        outstandingAfterSettle: String(outstanding),
        raisedPerPaymentCap: String(raisedCap),
        restoredPerPaymentCap: String(restoredCap),
        behavior: 'all-or-nothing-clamp-to-zero-retryable',
      },
    };
  });

  // 14. Epoch window: close, withdraw before finalize, deposit in
  // the window reverts, finalize, claim, withdraw.
  await step('epoch-close-finalize-claim-withdraw', async () => {
    await ensureGas('epoch-close-finalize-claim-withdraw', 'keeper', keeper);
    await ensureGas('epoch-close-finalize-claim-withdraw', 'lender', roleWallets.lender);
    const epochId = BigInt(await recorded('epoch-close-finalize-claim-withdraw', 'epochId', async () =>
      String(await read(contracts.advancePool, poolAbi, 'currentEpoch')),
    ));
    const closeReceipt = await send('epoch-close-finalize-claim-withdraw', 'epoch:close', keeper, contracts.advancePool, poolAbi, 'closeEpoch', []);
    const eventId = eventArg(closeReceipt, contracts.advancePool, poolAbi, 'EpochClosed', 'epochId');
    if (eventId !== null && eventId !== epochId) {
      throw new Error(`EpochClosed event id ${eventId} does not match recorded epoch ${epochId}. A live keeper may have closed first.`);
    }
    // Window between close and finalize: withdraw stays open,
    // deposit reverts EpochFinalizationPending. The snapshot handles
    // were fixed at close, so the withdraw does not change the
    // epoch totals asserted below, but it does shrink the position
    // the fee claim settles on, forfeiting that share of this
    // epoch fees by design. On a rerun after finalize already
    // landed, the window is gone, so the recorded window evidence
    // is required instead of re-simulating a deposit that would
    // now succeed.
    const epochData = record.steps['epoch-close-finalize-claim-withdraw'].data;
    const infoAtWindow: any = await read(contracts.advancePool, poolAbi, 'epochInfo', [epochId]);
    let depositRevert = epochData.depositInWindowRevert ?? '';
    if (!Boolean(infoAtWindow[1])) {
      const lenderBeforeWindow = BigInt(await recorded('epoch-close-finalize-claim-withdraw', 'lenderBeforeWindowWithdraw', async () =>
        String(await tokenBalance(roleWallets.lender)),
      ));
      const windowWithdrawEnc = await encrypt64(contracts.advancePool, addr('lender'), AMOUNTS.epochWithdrawBeforeFinalize);
      await send('epoch-close-finalize-claim-withdraw', 'pool:withdraw-before-finalize', roleWallets.lender, contracts.advancePool, poolAbi, 'withdraw', [
        windowWithdrawEnc.handle,
        windowWithdrawEnc.inputProof,
      ]);
      const lenderAfterWindow = BigInt(await recorded('epoch-close-finalize-claim-withdraw', 'lenderAfterWindowWithdraw', async () =>
        String(await tokenBalance(roleWallets.lender)),
      ));
      assertEq('lender withdraw before finalize delta', lenderAfterWindow, lenderBeforeWindow + AMOUNTS.epochWithdrawBeforeFinalize);
      const positionInWindow = await decrypt64(
        contracts.advancePool,
        String(await read(contracts.advancePool, poolAbi, 'positionHandle', [addr('lender')])),
        roleWallets.lender,
      );
      assertEq('lender position in epoch window', positionInWindow, AMOUNTS.poolDeposit - AMOUNTS.epochWithdrawBeforeFinalize);
      setData('epoch-close-finalize-claim-withdraw', 'lenderPositionInWindow', String(positionInWindow));
      // Deposit would otherwise succeed: operator grant live and
      // lender balance covers the 100 attempt.
      assertTrue(
        'lender to pool operator grant live for deposit attempt',
        Boolean(await read(contracts.token, tokenAbi, 'isOperator', [addr('lender'), contracts.advancePool])),
      );
      if (lenderAfterWindow < AMOUNTS.epochDepositAttempt) {
        throw new Error(`Lender balance ${lenderAfterWindow} micro units cannot cover the 100 deposit attempt, so balance would bind instead of the epoch window. Refusing a misleading case.`);
      }
      const depositEnc = await encrypt64(contracts.advancePool, addr('lender'), AMOUNTS.epochDepositAttempt);
      depositRevert = await expectRevert({
        label: 'lender deposit in epoch window',
        from: addr('lender'),
        address: contracts.advancePool,
        abi: poolAbi,
        functionName: 'deposit',
        callArgs: [depositEnc.handle, depositEnc.inputProof],
        errorName: 'EpochFinalizationPending',
      });
      setData('epoch-close-finalize-claim-withdraw', 'depositInWindowRevert', depositRevert);
    } else if (!depositRevert || !epochData.lenderPositionInWindow) {
      throw new Error(
        `Epoch ${epochId} is already finalized but no window withdraw and deposit revert were recorded. The window checks cannot be proven after the fact. Refusing to fake them.`,
      );
    }
    const handles: any = await read(contracts.advancePool, poolAbi, 'epochHandles', [epochId]);
    const decrypted = await publicDecryptWithProof(handles.map((handle: unknown) => String(handle)));
    const [outstanding, deposited, liquidity, accruedFees] = decrypted.clearValues.map((value) => BigInt(value as bigint));
    const fee = bpsOf(AMOUNTS.advanceGross, await baseline('feeBps'));
    assertEq('epoch outstanding', outstanding, await baseline('baselinePoolOutstanding'));
    assertEq('epoch deposited', deposited, (await baseline('baselinePoolDeposited')) + AMOUNTS.poolDeposit);
    assertEq(
      'epoch liquidity',
      liquidity,
      (await baseline('baselinePoolLiquidity')) + AMOUNTS.poolDeposit - (AMOUNTS.advanceGross - fee) + AMOUNTS.advanceGross,
    );
    assertEq('epoch accrued fees', accruedFees, (await baseline('baselinePoolAccruedFees')) + fee);
    await send('epoch-close-finalize-claim-withdraw', 'epoch:finalize', keeper, contracts.advancePool, poolAbi, 'finalizeEpoch', [
      epochId,
      decrypted.abiEncodedCleartexts,
      decrypted.decryptionProof,
    ]);
    const info: any = await read(contracts.advancePool, poolAbi, 'epochInfo', [epochId]);
    assertTrue('epoch closed flag', Boolean(info[0]));
    assertTrue('epoch finalized flag', Boolean(info[1]));
    assertTrue('epoch lentWithinDeposits', Boolean(info[2]) === (outstanding <= deposited));
    assertEq('epochInfo outstanding', BigInt(info[3]), outstanding);
    assertEq('epochInfo deposited', BigInt(info[4]), deposited);
    assertEq('epochInfo liquidity', BigInt(info[5]), liquidity);
    assertEq('epochInfo accruedFees', BigInt(info[6]), accruedFees);

    const pendingBeforeHandle = await read(contracts.advancePool, poolAbi, 'pendingFeesHandle', [addr('lender')]);
    const pendingBefore = await decrypt64(contracts.advancePool, String(pendingBeforeHandle), roleWallets.lender);
    const beforeClaim = BigInt(await recorded('epoch-close-finalize-claim-withdraw', 'lenderBeforeClaim', async () =>
      String(await tokenBalance(roleWallets.lender)),
    ));
    await send('epoch-close-finalize-claim-withdraw', 'pool:claim-fees', roleWallets.lender, contracts.advancePool, poolAbi, 'claimFees', []);
    const afterClaim = await tokenBalance(roleWallets.lender);
    const claimed = afterClaim - beforeClaim;
    if (claimed <= 0n) throw new Error(`Fee claim paid ${claimed} micro units, expected a positive share of the ${fee} fee.`);
    // Exact share only when this lender was the whole pool and no
    // earlier fees were waiting. The claim settles on the position
    // after the 500 window withdraw, 4,500 of the 5,000 deposited
    // at close, so the sole lender earns that share of the fee
    // through the fee index and the rest stays in the reserve.
    // Otherwise the pro-rata share is recorded as observed, with
    // pending fees decrypted either way.
    const soleLender =
      (await baseline('baselinePoolDeposited')) === 0n && (await baseline('baselinePoolAccruedFees')) === 0n;
    const positionAtClaim = AMOUNTS.poolDeposit - AMOUNTS.epochWithdrawBeforeFinalize;
    const feeIndexIncrement = deposited > 0n ? (fee * 1_000_000_000_000n) / deposited : 0n;
    const expectedEarned = (positionAtClaim * feeIndexIncrement) / 1_000_000_000_000n;
    if (soleLender) assertEq('fee claim as sole lender on reduced position', claimed, expectedEarned);
    const pendingAfterHandle = await read(contracts.advancePool, poolAbi, 'pendingFeesHandle', [addr('lender')]);
    const pendingAfter = await decrypt64(contracts.advancePool, String(pendingAfterHandle), roleWallets.lender);

    const beforeWithdraw = BigInt(await recorded('epoch-close-finalize-claim-withdraw', 'lenderBeforeWithdraw', async () =>
      String(await tokenBalance(roleWallets.lender)),
    ));
    const withdrawEnc = await encrypt64(contracts.advancePool, addr('lender'), AMOUNTS.lenderWithdraw);
    await send('epoch-close-finalize-claim-withdraw', 'pool:withdraw', roleWallets.lender, contracts.advancePool, poolAbi, 'withdraw', [
      withdrawEnc.handle,
      withdrawEnc.inputProof,
    ]);
    const afterWithdraw = await tokenBalance(roleWallets.lender);
    assertEq('lender withdraw delta', afterWithdraw, beforeWithdraw + AMOUNTS.lenderWithdraw);
    const positionHandle = await read(contracts.advancePool, poolAbi, 'positionHandle', [addr('lender')]);
    const position = await decrypt64(contracts.advancePool, String(positionHandle), roleWallets.lender);
    assertEq(
      'lender position after withdraw',
      position,
      AMOUNTS.poolDeposit - AMOUNTS.epochWithdrawBeforeFinalize - AMOUNTS.lenderWithdraw,
    );
    return {
      detail:
        `Epoch ${epochId} closed by keeper. Lender withdrew 500 before finalize and it succeeded, position decrypted ${positionAtClaim}, ` +
        `a 100 deposit in the window reverted EpochFinalizationPending (simulation only). Finalized snapshot: outstanding ${outstanding}, deposited ${deposited}, liquidity ${liquidity}, ` +
        `accrued fees ${accruedFees} micro units. Lender claimed ${claimed} in fees on the reduced position (pending decrypted ${pendingBefore} before, ${pendingAfter} after), ` +
        `withdrew 1,000 more, position decrypted ${position}.`,
      data: {
        epochId: String(epochId),
        epochOutstanding: String(outstanding),
        epochDeposited: String(deposited),
        epochLiquidity: String(liquidity),
        epochAccruedFees: String(accruedFees),
        withdrawBeforeFinalize: String(AMOUNTS.epochWithdrawBeforeFinalize),
        depositInWindowRevert: depositRevert,
        claimedFees: String(claimed),
        expectedEarnedSoleLender: String(expectedEarned),
        pendingFeesBeforeClaim: String(pendingBefore),
        pendingFeesAfterClaim: String(pendingAfter),
        lenderAfterWithdraw: String(afterWithdraw),
        lenderPositionAfterWithdraw: String(position),
      },
    };
  });

  // 15. Auditor delegation on the deployed demo AuditorAccess, which
  // the deploy stage registered for the demo payer on router, policy
  // and period totals. Registration is checked and repaired if needed.
  // The delegator is the AuditorAccess contract, the delegate is the
  // auditor wallet, the context contract is PeriodTotals.
  // Two grants are proven. First a short expiry, 90 seconds, long
  // enough for one delegated decrypt and short enough to wait out:
  // the auditor reads the period total, the chain clock passes the
  // expiry, expiryOf reads zero or a past timestamp, and a fresh
  // transport keypair and permit read must fail. AuditorAccess
  // documents that expiry and revocation are enforced by the ACL
  // including for handles already seen, so a successful read after
  // expiry would be a redeploy-deciding finding and fails the step
  // plainly rather than being recorded as a pass. Then a 24 hour
  // grant, read succeeds, revoke early, expiryOf zero, fresh read
  // fails. The ACL allows one delegate or revoke per block per
  // tuple, so each grant change waits for the next block.
  await step('auditor-delegate-read-revoke', async () => {
    for (const [label, address, abi] of [
      ['router', contracts.payrollRouter, routerAbi],
      ['policy', contracts.spendPolicy, policyAbi],
      ['period', contracts.periodTotals, periodAbi],
    ] as const) {
      const registered = String(await read(address, abi, 'auditorAccessOf', [payerAddress]));
      if (!sameAddress(registered, contracts.auditorAccess)) {
        await send('auditor-delegate-read-revoke', `auditor:register-${label}`, payer, address, abi, 'setAuditorAccess', [
          contracts.auditorAccess,
        ]);
      }
      const after = String(await read(address, abi, 'auditorAccessOf', [payerAddress]));
      if (!sameAddress(after, contracts.auditorAccess)) {
        throw new Error(`AuditorAccess registration on ${label} reads ${after}, expected ${contracts.auditorAccess}.`);
      }
    }
    const periodId = BigInt(record.steps['period-close-finalize'].data.periodId);
    const publicTotal = BigInt(record.steps['period-close-finalize'].data.publicTotal);
    const handle = String(await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, periodId]));
    const data = record.steps['auditor-delegate-read-revoke'].data;

    async function delegateAuditor(label: string, expiry: bigint): Promise<void> {
      const currentExpiry = BigInt(
        await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals]),
      );
      if (currentExpiry !== expiry) {
        const receipt = await send('auditor-delegate-read-revoke', label, payer, contracts.auditorAccess, auditorAbi, 'delegate', [
          addr('auditor'),
          contracts.periodTotals,
          expiry,
        ]);
        await waitNextBlock(BigInt(receipt.blockNumber));
      }
      assertEq(
        `auditor expiry after ${label}`,
        BigInt(await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals])),
        expiry,
      );
    }
    async function auditorReadTotal(attempts: number): Promise<bigint> {
      const [value] = await userDecrypt({
        contractAddress: contracts.periodTotals,
        handles: [handle],
        signer: roleWallets.auditor,
        delegatorAddress: contracts.auditorAccess,
        attempts,
        retryDelayMs: 5_000,
      });
      return BigInt(value as bigint);
    }

    // Short grant. On a rerun after the short read was recorded,
    // the recorded expiry may already be past: skip straight to
    // the expiry wait and failure read. If the expiry passed
    // before the read landed, grant a fresh short expiry instead
    // of delegating to a past timestamp, which would revert.
    let shortExpiry = data.shortDelegateExpiry ? BigInt(data.shortDelegateExpiry) : 0n;
    if (!data.shortReadPeriodTotal) {
      const block = await pc.getBlock();
      if (shortExpiry <= BigInt(block.timestamp) + 30n) {
        shortExpiry = BigInt(block.timestamp) + 90n;
        setData('auditor-delegate-read-revoke', 'shortDelegateExpiry', String(shortExpiry));
      }
      await delegateAuditor(`auditor:delegate-short:${shortExpiry}`, shortExpiry);
      const shortRead = await auditorReadTotal(3);
      assertEq('auditor short grant period total', shortRead, publicTotal);
      setData('auditor-delegate-read-revoke', 'shortReadPeriodTotal', String(shortRead));
    }
    // Wait for the chain clock to pass the short expiry.
    for (let waited = 0; ; waited += 5) {
      const block = await pc.getBlock();
      if (BigInt(block.timestamp) > shortExpiry) break;
      if (waited > 300) throw new Error(`Chain timestamp ${block.timestamp} never passed auditor short expiry ${shortExpiry}.`);
      console.log(`  waiting for auditor short expiry ${shortExpiry}, chain timestamp ${block.timestamp}`);
      await sleep(5_000);
    }
    const expiryAfterShort = BigInt(
      await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals]),
    );
    const nowBlock = await pc.getBlock();
    if (expiryAfterShort !== 0n && expiryAfterShort > BigInt(nowBlock.timestamp)) {
      throw new Error(`Auditor expiryOf reads ${expiryAfterShort} after the short grant expired at ${shortExpiry}, chain timestamp ${nowBlock.timestamp}.`);
    }
    let expiredReadError = data.expiredReadError ?? '';
    if (!expiredReadError) {
      expiredReadError = await expectDecryptFails({
        label: 'auditor read after short expiry',
        contractAddress: contracts.periodTotals,
        handle,
        signer: roleWallets.auditor,
        delegatorAddress: contracts.auditorAccess,
      });
      setData('auditor-delegate-read-revoke', 'expiredReadError', expiredReadError);
    }

    // Longer grant, read, revoke early, read must fail.
    let longExpiry = data.longDelegateExpiry ? BigInt(data.longDelegateExpiry) : 0n;
    if (!data.longReadPeriodTotal) {
      const block = await pc.getBlock();
      if (longExpiry <= BigInt(block.timestamp) + 3600n) {
        longExpiry = BigInt(block.timestamp) + 24n * 3600n;
        setData('auditor-delegate-read-revoke', 'longDelegateExpiry', String(longExpiry));
      }
      await delegateAuditor(`auditor:delegate-long:${longExpiry}`, longExpiry);
      const longRead = await auditorReadTotal(3);
      assertEq('auditor long grant period total', longRead, publicTotal);
      setData('auditor-delegate-read-revoke', 'longReadPeriodTotal', String(longRead));
    }
    const revokeReceipt = await send('auditor-delegate-read-revoke', 'auditor:revoke-period', payer, contracts.auditorAccess, auditorAbi, 'revoke', [
      addr('auditor'),
      contracts.periodTotals,
    ]);
    await waitNextBlock(BigInt(revokeReceipt.blockNumber));
    assertEq(
      'auditor expiry after revoke',
      BigInt(await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals])),
      0n,
    );
    let revokedReadError = data.revokedReadError ?? '';
    if (!revokedReadError) {
      revokedReadError = await expectDecryptFails({
        label: 'auditor read after revoke',
        contractAddress: contracts.periodTotals,
        handle,
        signer: roleWallets.auditor,
        delegatorAddress: contracts.auditorAccess,
      });
      setData('auditor-delegate-read-revoke', 'revokedReadError', revokedReadError);
    }
    return {
      detail:
        `Demo AuditorAccess registered on router, policy and period totals. Short grant until ${shortExpiry}: auditor decrypted period total ${data.shortReadPeriodTotal} micro units, ` +
        `expiry passed, expiryOf read ${expiryAfterShort}, fresh permit read failed. Long grant until ${longExpiry}: auditor decrypted ${data.longReadPeriodTotal}, ` +
        `revoked early, expiryOf zero, fresh permit read failed. Expiry and revocation both enforced on a fresh permit.`,
      data: {
        shortDelegateExpiry: String(shortExpiry),
        shortReadPeriodTotal: data.shortReadPeriodTotal,
        expiryOfAfterShortExpiry: String(expiryAfterShort),
        expiredReadError,
        longDelegateExpiry: String(longExpiry),
        longReadPeriodTotal: data.longReadPeriodTotal,
        revokedReadError,
        expiryEnforced: 'true',
        revokeEnforced: 'true',
      },
    };
  });

  // 16. Income proof against the running total, now 6,300 gross
  // (single, batch, waterfall, invoice and scheduled payments; the
  // ceiling invoice pay added 2,000,000 more after the period close,
  // so the threshold holds either way).
  await step('income-proof', async () => {
    await ensureGas('income-proof', 'contractor', roleWallets.contractor);
    const proofId = BigInt(await recorded('income-proof', 'proofId', async () =>
      String(await read(contracts.incomeProof, incomeAbi, 'nextProofId')),
    ));
    const expiry = BigInt(await recorded('income-proof', 'proofExpiry', async () => {
      const block = await pc.getBlock();
      return String(Number(block.timestamp) + 7 * 24 * 3600);
    }));
    const enc = await encrypt64(contracts.incomeProof, addr('contractor'), AMOUNTS.incomeThreshold);
    const receipt = await send('income-proof', 'income:prove', roleWallets.contractor, contracts.incomeProof, incomeAbi, 'prove', [
      payerAddress,
      addr('verifier'),
      enc.handle,
      expiry,
      'Lo e2e income proof',
      enc.inputProof,
    ]);
    const eventId = eventArg(receipt, contracts.incomeProof, incomeAbi, 'ProofCreated', 'proofId');
    if (eventId !== null && eventId !== proofId) {
      throw new Error(`ProofCreated event id ${eventId} does not match recorded next id ${proofId}.`);
    }
    const info: any = await read(contracts.incomeProof, incomeAbi, 'proofInfo', [proofId]);
    if (!sameAddress(String(info[0]), addr('contractor')) || !sameAddress(String(info[1]), payerAddress) || !sameAddress(String(info[2]), addr('verifier'))) {
      throw new Error(`Proof parties read ${info[0]}, ${info[1]}, ${info[2]}. Expected contractor, payer, verifier.`);
    }
    assertTrue('income proof isValid', Boolean(await read(contracts.incomeProof, incomeAbi, 'isValid', [proofId])));
    const resultHandle = await read(contracts.incomeProof, incomeAbi, 'resultHandle', [proofId]);
    const [result] = await userDecrypt({
      contractAddress: contracts.incomeProof,
      handles: [String(resultHandle)],
      signer: roleWallets.verifier,
    });
    if (result !== true) throw new Error(`Verifier decrypted income proof result ${String(result)}, expected true.`);
    return {
      detail: `Income proof ${proofId} created for a 1,000 threshold, valid, verifier decrypted the result to true. Amount and threshold stayed encrypted.`,
      data: { proofId: String(proofId), verifierResult: String(result) },
    };
  });

  // 17. Fresh wallet. A brand new role wallet, generated into the
  // same keys file, funded with exactly 0.0002 tBNB from the faucet
  // wallet when FAUCET_PRIVATE_KEY or LO_FAUCET_PRIVATE_KEY is in
  // env and that wallet can cover it, else from the deployer. The
  // source is recorded by env name and address, never the key.
  // Shay Privy wallet is not touched.
  // Drip: the app drip route needs a verified Privy session,
  // DATABASE_URL and its secret, none of which this script has, so
  // the route is honestly not tested here. What is tested is the
  // refill threshold decision from app/lib/drip.ts at script level
  // against live balances: below 0.002 tBNB a signed in account may
  // drip again, at or above it is refused. A fresh wallet at zero
  // and after a 0.0002 funding and a dust spend must stay eligible
  // and must actually be able to pay gas, or the drip amount is
  // dust that locks a new account out and this step fails plainly.
  await step('fresh-wallet', async () => {
    const fresh = roleWallets.freshWallet;
    const freshAddress = addr('freshWallet');
    const balanceBeforeFunding = BigInt(await recorded('fresh-wallet', 'balanceBeforeFundingWei', async () =>
      String(await pc.getBalance({ address: freshAddress })),
    ));
    const dripEligibleBefore = balanceBeforeFunding < DRIP_REFILL_THRESHOLD_WEI;
    if (!dripEligibleBefore) {
      throw new Error(
        `Fresh wallet ${freshAddress} already holds ${balanceBeforeFunding} wei, at or above the 0.002 tBNB drip refill threshold. It is not a fresh wallet, so this step cannot prove the new account path.`,
      );
    }
    // Funding source, decided once and recorded before sending.
    const fundingSource = await recorded('fresh-wallet', 'fundingSource', async () => {
      for (const envName of ['FAUCET_PRIVATE_KEY', 'LO_FAUCET_PRIVATE_KEY']) {
        const key = process.env[envName]?.trim();
        if (!key) continue;
        const faucet = walletFromKey(key.startsWith('0x') ? key : `0x${key}`);
        const faucetBalance: bigint = await pc.getBalance({ address: faucet.account.address });
        const gasPrice: bigint = await pc.getGasPrice();
        if (faucetBalance > FRESH_WALLET_GAS_WEI + gasPrice * 21_000n) {
          return `${envName}:${faucet.account.address}`;
        }
        console.log(
          `  ${envName} wallet ${faucet.account.address} holds ${faucetBalance} wei, cannot cover 0.0002 tBNB plus gas. Falling back to the deployer.`,
        );
      }
      return `deployer:${payerAddress}`;
    });
    const [sourceName, sourceAddress] = fundingSource.split(':');
    const sourceWallet =
      sourceName === 'deployer'
        ? payer
        : walletFromKey(
            (process.env[sourceName]?.trim() ?? '').startsWith('0x')
              ? (process.env[sourceName]?.trim() as string)
              : `0x${process.env[sourceName]?.trim()}`,
          );
    if (!sameAddress(sourceWallet.account.address, sourceAddress)) {
      throw new Error(`Recorded funding source ${fundingSource} does not match the ${sourceName} wallet now in env. Refusing to mix sources.`);
    }
    await sendNative('fresh-wallet', 'fresh:gas-funding', freshAddress, FRESH_WALLET_GAS_WEI, sourceWallet);
    const balanceAfterFunding: bigint = await pc.getBalance({ address: freshAddress });
    if (balanceAfterFunding === 0n) {
      throw new Error(`Fresh wallet balance is still zero after the 0.0002 tBNB funding from ${sourceName}. That is a dust lockout, recorded as a failure.`);
    }
    const dripEligibleAfterFunding = balanceAfterFunding < DRIP_REFILL_THRESHOLD_WEI;
    // Dust spend: 1 wei to the payer, proving the funded balance
    // can pay gas and stays drip eligible afterwards.
    await sendNative('fresh-wallet', 'fresh:dust-spend', payerAddress, 1n, fresh);
    const balanceAfterDust: bigint = await pc.getBalance({ address: freshAddress });
    const dripEligibleAfterDust = balanceAfterDust < DRIP_REFILL_THRESHOLD_WEI;
    if (!dripEligibleAfterFunding || !dripEligibleAfterDust) {
      throw new Error(
        `Drip threshold check failed: balance after funding ${balanceAfterFunding} wei, after dust spend ${balanceAfterDust} wei, threshold ${DRIP_REFILL_THRESHOLD_WEI} wei. A near-zero account must stay eligible to refill.`,
      );
    }
    setData('fresh-wallet', 'balanceAfterFundingWei', String(balanceAfterFunding));
    setData('fresh-wallet', 'balanceAfterDustSpendWei', String(balanceAfterDust));

    const tokenBefore = BigInt(await recorded('fresh-wallet', 'tokenBefore', async () =>
      String(await tokenBalance(fresh)),
    ));
    await send('fresh-wallet', 'fresh:mint', fresh, underlying, underlyingAbi, 'mint', [freshAddress, AMOUNTS.freshWrap]);
    await send('fresh-wallet', 'fresh:approve', fresh, underlying, underlyingAbi, 'approve', [contracts.token, AMOUNTS.freshWrap]);
    await send('fresh-wallet', 'fresh:wrap', fresh, contracts.token, tokenAbi, 'wrap', [freshAddress, AMOUNTS.freshWrap]);
    const afterWrap = BigInt(await recorded('fresh-wallet', 'tokenAfterWrap', async () =>
      String(await tokenBalance(fresh)),
    ));
    assertEq('fresh wallet balance after wrap', afterWrap, tokenBefore + AMOUNTS.freshWrap);
    // Payer pays 50 under the restored 5,000 cap. FreshWallet was
    // credentialed in step 4, so the credential check passes.
    const payEnc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.freshPay);
    await send('fresh-wallet', 'fresh:payer-pay', payer, contracts.payrollRouter, routerAbi, 'pay', [
      freshAddress,
      payEnc.handle,
      payEnc.inputProof,
    ]);
    const afterPay = await tokenBalance(fresh);
    assertEq('fresh wallet balance after payer pay', afterPay, tokenBefore + AMOUNTS.freshWrap + AMOUNTS.freshPay);
    const finalGasBalance: bigint = await pc.getBalance({ address: freshAddress });
    return {
      detail:
        `Fresh wallet ${freshAddress} funded 0.0002 tBNB from ${sourceName} ${sourceAddress}. Balance ${balanceBeforeFunding} wei before, ` +
        `${balanceAfterFunding} after funding, ${balanceAfterDust} after a 1 wei dust spend, all below the 0.002 tBNB drip refill threshold, so drip eligible throughout. ` +
        `App drip route not tested here: it needs a Privy session, DATABASE_URL and its secret. Wrapped 100 test USDT, payer paid 50, balance decrypted ${afterPay} micro units, ` +
        `gas balance left ${finalGasBalance} wei.`,
      data: {
        freshWallet: freshAddress,
        fundingSource,
        balanceBeforeFundingWei: String(balanceBeforeFunding),
        balanceAfterFundingWei: String(balanceAfterFunding),
        balanceAfterDustSpendWei: String(balanceAfterDust),
        dripRefillThresholdWei: String(DRIP_REFILL_THRESHOLD_WEI),
        dripEligibleBefore: String(dripEligibleBefore),
        dripEligibleAfterFunding: String(dripEligibleAfterFunding),
        dripEligibleAfterDustSpend: String(dripEligibleAfterDust),
        dripRouteTested: 'false, needs Privy session, DATABASE_URL and secret; threshold logic checked at script level',
        tokenBefore: String(tokenBefore),
        tokenAfterWrap: String(afterWrap),
        tokenAfterPay: String(afterPay),
        finalGasBalanceWei: String(finalGasBalance),
      },
    };
  });

  const passed = STEPS.filter((entry) => record.steps[entry.id].status === 'passed').length;
  console.log(`Lo e2e complete: ${passed} of ${STEPS.length} steps passed and recorded in ${recordPath}.`);
  console.log('Next steps: regenerate evidence from the recorded hashes, then the required renounce stage with Shay approval flags.');
}

await exitAfterMain(main);
