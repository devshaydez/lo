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
// keeper and issuer keys, and five fresh role wallets (contractor,
// contractor2, lender, auditor, verifier):
//   0. Preflight and gas: wiring read-back, baselines decrypted by the
//      payer, role wallets topped up with tBNB from the deployer.
//   1. Fund: payer wraps 20,000 test USDT, lender wraps 10,000.
//   2. Operator grants with a 7 day expiry.
//   3. Spend policy: 5,000 per payment cap, credential required.
//   4. Credentials for both contractors, issued by the issuer.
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
//  10. Period close by the keeper (demo payer opted in at deploy),
//      public decrypt with proof, finalize, public total read back.
//  11. Epoch close by the keeper, public decrypt of the four snapshot
//      handles, finalize with the KMS proof, lender claims fees and
//      withdraws 1,000, balances decrypted back.
//  12. Auditor delegation on the deployed demo AuditorAccess:
//      register if needed, delegate, auditor decrypts the period
//      total through the delegation, revoke, expiry reads zero.
//  13. Income proof: contractor proves a 1,000 threshold to the
//      verifier, verifier decrypts the result to true.
//  14. Blocked pay: 6,000 against the 5,000 per payment cap. The
//      router select clamps to zero, not to the cap. The contractor
//      balance delta is decrypted and recorded as observed.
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
// ~/.lo-e2e-keys.env with mode 600, outside the repo. The record file
// holds addresses only. If the record names role addresses but the
// keys file is gone, the script refuses rather than orphaning them.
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
// LO_ISSUER_PRIVATE_KEY), BSC_TESTNET_RPC_URL, SEPOLIA_RPC_URL,
// LO_E2E_RECORD_PATH. Values never belong in the repo or chat.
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
};
// Router actual totals recorded into the period before it closes:
// single 2,000 + batch 1,500 + waterfall gross 2,000 + invoice 1,000.
const PERIOD_TOTAL_DELTA = U(6_500);

const ROLE_NAMES = ['contractor', 'contractor2', 'lender', 'auditor', 'verifier'] as const;
type RoleName = (typeof ROLE_NAMES)[number];
// Rough gas unit budgets per role across the whole run, from the local
// mock table in docs/GAS.md with headroom. The tBNB target is the
// larger of 0.0003 tBNB and budget times the live gas price, capped
// so a spiked gas price cannot drain the deployer in one top-up.
const ROLE_GAS_UNITS: Record<string, bigint> = {
  contractor: 14_000_000n,
  contractor2: 1_000_000n,
  lender: 12_000_000n,
  auditor: 1_000_000n,
  verifier: 1_000_000n,
  keeper: 3_000_000n,
  issuer: 3_000_000n,
};
const MIN_ROLE_WEI = 300_000_000_000_000n; // 0.0003 tBNB
const MAX_TOPUP_WEI = 20_000_000_000_000_000n; // 0.02 tBNB per role

const STEPS: Array<{ id: string; title: string }> = [
  { id: 'preflight-and-gas', title: 'Wiring read-back, decrypted baselines, role wallets funded with tBNB' },
  { id: 'fund', title: 'Payer wraps 20,000 test USDT, lender wraps 10,000, balances decrypted back' },
  { id: 'operator-grants', title: 'Operator grants with 7 day expiry: payer to router and factoring, lender to pool and factoring' },
  { id: 'spend-policy', title: 'Payer policy: 5,000 per payment cap, credential required tier 1, cap decrypted back' },
  { id: 'credentials', title: 'Issuer issues approved tier 2 credentials to both contractors, read back decrypted' },
  { id: 'single-pay', title: 'Pay 2,000 payer to contractor, contractor balance and running total decrypted' },
  { id: 'batch-pay', title: 'Batch pay 1,000 and 500, both contractor balances decrypted' },
  { id: 'advance', title: 'Lender deposits 5,000, contractor advances 1,500 gross, net and outstanding decrypted' },
  { id: 'repayment-waterfall', title: 'Payer pays 2,000, repayment leg to pool, net to contractor, outstanding to zero' },
  { id: 'invoice', title: 'Invoice 1,000 issued, accepted, 800 advanced, 1,000 paid, 200 residual, closed settled' },
  { id: 'period-close-finalize', title: 'Keeper closes payer period, public decrypt with proof, finalize, total read back' },
  { id: 'epoch-close-finalize-claim-withdraw', title: 'Keeper closes epoch, four handles public decrypted, finalize, lender claims fees and withdraws 1,000' },
  { id: 'auditor-delegate-read-revoke', title: 'Auditor delegated on period totals, decrypts the total, revoked, expiry zero' },
  { id: 'income-proof', title: 'Contractor proves 1,000 threshold, verifier decrypts true' },
  { id: 'blocked-pay', title: 'Pay 6,000 over the 5,000 cap, contractor delta decrypted and recorded honestly' },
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
  'event Payment(uint256 indexed paymentId, address indexed payer, address indexed contractor)',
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
  console.log('Env names: DEPLOYER_PRIVATE_KEY, KEEPER_PRIVATE_KEY, ISSUER_PRIVATE_KEY, BSC_TESTNET_RPC_URL, SEPOLIA_RPC_URL.');
  console.log('Role keys are generated once into ~/.lo-e2e-keys.env (mode 600, outside the repo).');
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
    for (const role of ROLE_NAMES) {
      const key = parsed[`LO_E2E_${role.toUpperCase()}_PRIVATE_KEY`];
      if (!key) throw new Error(`${keysPath} exists but has no LO_E2E_${role.toUpperCase()}_PRIVATE_KEY. Refusing to regenerate over it.`);
      roleWallets[role] = walletFromKey(key.startsWith('0x') ? key : `0x${key}`);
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
    const hash: string = await wallet.writeContract(request);
    record.steps[stepId].transactions.push({ label, hash, from: wallet.account.address, to: address });
    save();
    const receipt = await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} gasUsed ${receipt.gasUsed}`);
    return receipt;
  }

  async function sendNative(stepId: string, label: string, to: string, value: bigint): Promise<any> {
    const existing = record.steps[stepId].transactions.find((entry) => entry.label === label);
    if (existing) return waitSuccess(stepId, label, existing.hash);
    const hash: string = await payer.sendTransaction({ to, value, chain: viemBscTestnet });
    record.steps[stepId].transactions.push({ label, hash, from: payerAddress, to });
    save();
    const receipt = await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} value ${value} wei gasUsed ${receipt.gasUsed}`);
    return receipt;
  }

  async function read(address: string, abi: unknown, functionName: string, args: unknown[] = []): Promise<any> {
    return pc.readContract({ address, abi, functionName, args });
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
  async function userDecrypt(args: {
    contractAddress: string;
    handles: string[];
    signer: any;
    delegatorAddress?: string;
  }): Promise<Array<bigint | boolean | string>> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const client = await fhe();
        const transportKeyPair = await client.generateTransportKeyPair();
        const signedPermit = await client.signDecryptionPermit({
          contractAddresses: [args.contractAddress],
          startTimestamp: Math.floor(Date.now() / 1000),
          durationSeconds: 24 * 3600,
          signerAddress: args.signer.account.address,
          signer: args.signer,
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
        if (attempt < 4) await sleep(10_000);
      }
    }
    throw lastError;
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
    for (const role of ROLE_NAMES) await ensureGas('preflight-and-gas', role, roleWallets[role]);
    await ensureGas('preflight-and-gas', 'keeper', keeper);
    await ensureGas('preflight-and-gas', 'issuer', issuer);
    const afterTopups: bigint = await pc.getBalance({ address: payerAddress });
    const ownGasReserve = gasPrice * 30_000_000n;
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

  // 4. Credentials for both contractors. The batch item check needs
  // contractor2 credentialed too, or that item clamps to zero.
  await step('credentials', async () => {
    await ensureGas('credentials', 'issuer', issuer);
    for (const role of ['contractor', 'contractor2'] as const) {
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
      detail: 'Both contractors credentialed approved tier 2 by the issuer. Contractor decrypted own flag true and tier 2.',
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

  // 10. Period close and finalize. Keeper closes because the demo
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

  // 11. Epoch close, finalize, claim, withdraw.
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
    // earlier fees were waiting. Otherwise the pro-rata share is
    // recorded as observed, with pending fees decrypted either way.
    const soleLender =
      (await baseline('baselinePoolDeposited')) === 0n && (await baseline('baselinePoolAccruedFees')) === 0n;
    if (soleLender) assertEq('fee claim as sole lender', claimed, fee);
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
    assertEq('lender position after withdraw', position, AMOUNTS.poolDeposit - AMOUNTS.lenderWithdraw);
    return {
      detail:
        `Epoch ${epochId} closed by keeper and finalized: outstanding ${outstanding}, deposited ${deposited}, liquidity ${liquidity}, ` +
        `accrued fees ${accruedFees} micro units. Lender claimed ${claimed} in fees (pending decrypted ${pendingBefore} before, ${pendingAfter} after), ` +
        `withdrew 1,000, position decrypted ${position}.`,
      data: {
        epochId: String(epochId),
        epochOutstanding: String(outstanding),
        epochDeposited: String(deposited),
        epochLiquidity: String(liquidity),
        epochAccruedFees: String(accruedFees),
        claimedFees: String(claimed),
        pendingFeesBeforeClaim: String(pendingBefore),
        pendingFeesAfterClaim: String(pendingAfter),
        lenderAfterWithdraw: String(afterWithdraw),
        lenderPositionAfterWithdraw: String(position),
      },
    };
  });

  // 12. Auditor delegation on the deployed demo AuditorAccess, which
  // the deploy stage registered for the demo payer on router, policy
  // and period totals. Registration is checked and repaired if needed.
  // The delegator is the AuditorAccess contract, the delegate is the
  // auditor wallet, the context contract is PeriodTotals.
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
    const expiry = BigInt(await recorded('auditor-delegate-read-revoke', 'delegateExpiry', async () => {
      const block = await pc.getBlock();
      return String(Number(block.timestamp) + 24 * 3600);
    }));
    const currentExpiry = BigInt(
      await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals]),
    );
    let delegateReceipt: any = null;
    if (currentExpiry !== expiry) {
      delegateReceipt = await send('auditor-delegate-read-revoke', 'auditor:delegate-period', payer, contracts.auditorAccess, auditorAbi, 'delegate', [
        addr('auditor'),
        contracts.periodTotals,
        expiry,
      ]);
    }
    assertEq(
      'auditor expiry after delegate',
      BigInt(await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals])),
      expiry,
    );
    const periodId = BigInt(record.steps['period-close-finalize'].data.periodId);
    const handle = String(await read(contracts.periodTotals, periodAbi, 'totalHandle', [payerAddress, periodId]));
    const auditorRead = await decrypt64(contracts.periodTotals, handle, roleWallets.auditor, contracts.auditorAccess);
    assertEq('auditor delegated period total', auditorRead, BigInt(record.steps['period-close-finalize'].data.publicTotal));
    // The ACL allows one delegate or revoke per block per tuple.
    if (delegateReceipt) await waitNextBlock(BigInt(delegateReceipt.blockNumber));
    await send('auditor-delegate-read-revoke', 'auditor:revoke-period', payer, contracts.auditorAccess, auditorAbi, 'revoke', [
      addr('auditor'),
      contracts.periodTotals,
    ]);
    assertEq(
      'auditor expiry after revoke',
      BigInt(await read(contracts.auditorAccess, auditorAbi, 'expiryOf', [addr('auditor'), contracts.periodTotals])),
      0n,
    );
    return {
      detail:
        `Demo AuditorAccess registered on router, policy and period totals. Auditor delegated on period totals until ${expiry}, ` +
        `decrypted the period total ${auditorRead} micro units through the delegation, revoked, expiryOf reads zero.`,
      data: { delegateExpiry: String(expiry), auditorReadPeriodTotal: String(auditorRead) },
    };
  });

  // 13. Income proof against the running total, now 6,000 gross.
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

  // 14. Blocked pay over the per payment cap. Payer balance covers
  // 6,000, window and reserve caps are large, credential is valid, so
  // the per payment cap is the binding constraint. Contract design:
  // select clamps the whole payment to zero, it does not pay the cap.
  await step('blocked-pay', async () => {
    const before = BigInt(await recorded('blocked-pay', 'contractorBefore', async () =>
      String(await tokenBalance(roleWallets.contractor)),
    ));
    const payerBefore = await tokenBalance(payer);
    if (payerBefore < AMOUNTS.blockedPay) {
      throw new Error(`Payer balance ${payerBefore} micro units cannot cover the 6,000 blocked pay, so balance would bind instead of policy. Refusing to record a misleading blocked case.`);
    }
    const enc = await encrypt64(contracts.payrollRouter, payerAddress, AMOUNTS.blockedPay);
    await send('blocked-pay', 'pay:blocked-over-cap', payer, contracts.payrollRouter, routerAbi, 'pay', [
      addr('contractor'),
      enc.handle,
      enc.inputProof,
    ]);
    const after = await tokenBalance(roleWallets.contractor);
    const delta = after - before;
    const lastHandle = await read(contracts.payrollRouter, routerAbi, 'lastPaymentHandle', [payerAddress, addr('contractor')]);
    const lastPayment = await decrypt64(contracts.payrollRouter, String(lastHandle), payer);
    assertEq('blocked pay contractor delta', delta, 0n);
    assertEq('blocked pay last payment handle', lastPayment, 0n);
    return {
      detail:
        `Paid 6,000 against the 5,000 per payment cap with payer balance ${payerBefore} micro units covering it. ` +
        `Contractor delta decrypted ${delta} and last payment ${lastPayment}: the payment clamped to zero, not to the cap, with a normal looking transaction.`,
      data: {
        contractorBefore: String(before),
        contractorAfter: String(after),
        contractorDelta: String(delta),
        lastPayment: String(lastPayment),
        behavior: 'clamp-to-zero',
      },
    };
  });

  const passed = STEPS.filter((entry) => record.steps[entry.id].status === 'passed').length;
  console.log(`Lo e2e complete: ${passed} of ${STEPS.length} steps passed and recorded in ${recordPath}.`);
  console.log('Next steps: regenerate evidence from the recorded hashes, then the required renounce stage with Shay approval flags.');
}

await exitAfterMain(main);
