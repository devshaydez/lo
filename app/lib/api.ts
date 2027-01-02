/** Real LoApi implementation for the supplied frontend. The design files
 * (components, lib/data.ts, lib/store.ts, globals.css) are Shay's supplied
 * frontend, unchanged. This file wires them to Privy, the deployed BSC
 * testnet contracts through lib/execute.ts, and the invite server routes.
 * No mock figures: every number is read or decrypted from chain, or the
 * figure is absent and the supplied UI shows its encrypted state. */
import { getApiBridge } from "./api-bridge";
import { getAppConfig } from "./deployments";
import { isAddress, type AppConfig } from "./config";
import { CONTRACT_ACTIONS } from "./contracts";
import { executeContractAction } from "./execute";
import { publicClient, userDecryptHandles, type ClearPlainValue } from "./fhe";
import * as abis from "./abis";

export type Data = {
  available: boolean; address?: string;
  figures: Record<string, string>; books: [string, string][];
  access: { state: 'none' | 'live' | 'ended'; expiresAt?: number };
  proof?: { label: string; expiry: string; valid: boolean; result: boolean };
  invoices: { id: string; due: string; status: string; amount?: string }[];
  credentials: { subject: string; approved: boolean; tier: string }[];
  pool?: { epochWaiting: boolean; stats: [string, string][] };
  totals: { period: string; total: string }[];
  codeHashes: Record<string, string>; txs: { label: string; hash: string }[]; zama: [string, string][];
};
export type LoApi = {
  /** No email means Google. Resolve once signed in; throw to show the message in the popup. */
  signIn(email?: string, method?: 'wallet'): Promise<void>;
  load(): Promise<Data>;
  /** Call onTx once per confirmed transaction. Throw to show the error state. */
  send(action: string, values: Record<string, unknown>, count: number, onTx: (hash: string) => void): Promise<void>;
  invite(values: Record<string, unknown>): Promise<string>;
  bind(): Promise<void>;
};
export const empty: Data = { available: false, figures: {}, books: [], access: { state: 'none' }, invoices: [], credentials: [], totals: [], codeHashes: {}, txs: [], zama: [['cUSDCMock wrapper', '0xbD875FBC6048461f703691793049Da082CeF9e78']] };

/* ------------------------------------------------------------------ */
/* Pure translation: supplied action names and field names to the      */
/* contract action ids and field names lib/execute.ts expects.         */
/* ------------------------------------------------------------------ */

// Every supplied action (lib/data.ts A) mapped to a CONTRACT_ACTIONS id.
export const ACTION_MAP: Record<string, string> = {
  'payer:Fund treasury': 'fund',
  'payer:Unwrap': 'unwrap',
  'payer:Allow payments': 'operator-router',
  'payer:Pay one contractor': 'pay-one',
  'payer:Pay batch': 'pay-batch',
  'payer:Pay an invoice': 'pay-invoice',
  'payer:Schedule a payment': 'schedule',
  'payer:Run due schedule': 'execute-schedule',
  'payer:Cancel a schedule': 'cancel-schedule',
  'payer:Policy editor': 'policy',
  'payer:Refresh snapshot': 'treasury-snapshot',
  'payer:Register agent': 'agent',
  'payer:Revoke agent': 'agent-revoke',
  'payer:Post sealed-bid job': 'sealed-bid-job',
  'payer:Evaluate bids': 'evaluate-bid',
  'payer:Award job': 'award-bid',
  'payer:Set up accountant': 'auditor-setup',
  'payer:Delegate access': 'auditor-delegate',
  'payer:Revoke access': 'auditor-revoke',
  'payer:Accept invoice': 'invoice-accept',
  'payer:Close invoice': 'invoice-close',
  'payer:Close period': 'period-close',
  'contractor:Take an advance': 'advance',
  'contractor:Advance on invoice': 'invoice-advance',
  'contractor:Issue invoice': 'invoice-issue',
  'contractor:Close invoice': 'invoice-close',
  'contractor:Cancel invoice': 'invoice-cancel',
  'contractor:Create income proof': 'income-proof',
  'contractor:Revoke income proof': 'income-proof-revoke',
  'contractor:Submit a bid': 'submit-bid',
  'contractor:Unwrap': 'unwrap',
  'lender:Fund': 'fund',
  'lender:Allow pool deposits': 'operator-pool',
  'lender:Deposit': 'lender-deposit',
  'lender:Withdraw': 'lender-withdraw',
  'lender:Claim fee share': 'lender-claim-fees',
  'lender:Finalise closed epoch': 'lender-finalize-epoch',
  'lender:Allow invoice deposits': 'operator-factoring',
  'lender:Deposit to invoice pool': 'invoice-lender-deposit',
  'lender:Withdraw from invoice pool': 'invoice-lender-withdraw',
  'lender:Unwrap': 'unwrap',
  'issuer:Approve payer or vendor': 'issuer-issue',
  'issuer:Revoke credential': 'issuer-revoke',
};

// Field gaps the supplied form does not collect, derived in send() from
// chain state the signed-in account can decrypt or read. Never invented.
export type Derive = 'snapshot' | 'auditorAccess' | 'invoiceAmount' | 'incomePayer';
export type Translated = { id: string; fields: Record<string, string>; derive?: Derive };

const text = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();

// Operator grant expiry: the supplied form takes a date, execute.ts takes
// whole days from now. Ceil so the grant covers the chosen date.
export function expiryDays(dateText: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(dateText);
  if (!dateText || Number.isNaN(ms)) throw new Error('Enter an expiry date.');
  if (ms <= nowMs) throw new Error('The expiry date must be in the future.');
  return String(Math.max(1, Math.ceil((ms - nowMs) / 86400000)));
}

// Supplied boolean fields are plain text inputs (Approved, Credential
// required). Accept the obvious spellings, reject anything else plainly.
export function normalizeBoolText(value: unknown, field: string): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const t = text(value).toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(t)) return 'true';
  if (['false', 'no', '0', 'off'].includes(t)) return 'false';
  throw new Error(`Enter ${field} as true or false.`);
}

export function translateSuppliedAction(
  action: string,
  values: Record<string, unknown>,
  nowMs: number = Date.now(),
): Translated {
  const id = ACTION_MAP[action];
  if (!id) throw new Error(`Unknown action ${action}. Nothing was sent.`);
  const v = (name: string) => text(values[name]);
  const fields: Record<string, string> = {};
  let derive: Derive | undefined;
  switch (id) {
    case 'fund':
      fields['amount'] = v('Amount');
      break;
    case 'unwrap':
    case 'lender-deposit':
    case 'lender-withdraw':
    case 'invoice-lender-deposit':
    case 'invoice-lender-withdraw':
      fields['enc:amount'] = v('Amount');
      break;
    case 'operator-router':
    case 'operator-pool':
    case 'operator-factoring':
      fields['operator expiry days'] = expiryDays(v('Expiry date'), nowMs);
      break;
    case 'pay-one':
      fields['contractor email'] = v('Contractor email');
      fields['enc:amount'] = v('Amount');
      break;
    case 'pay-batch':
      // send() reads the File into this string before translating.
      fields['csv'] = typeof values['CSV file'] === 'string' ? (values['CSV file'] as string) : v('csv');
      break;
    case 'pay-invoice':
      fields['invoice'] = v('Invoice ID');
      derive = 'invoiceAmount'; // face value, decrypted by the payer
      break;
    case 'schedule':
      fields['contractor email'] = v('Contractor email');
      fields['enc:amount'] = v('Amount');
      fields['first due date'] = v('First date');
      // Supplied form has no interval or count: monthly, twelve runs.
      fields['interval seconds'] = String(30 * 86400);
      fields['executions'] = '12';
      break;
    case 'execute-schedule':
    case 'cancel-schedule':
      fields['schedule'] = v('Schedule ID');
      break;
    case 'policy':
      fields['enc:per payment cap'] = v('Per-payment cap');
      fields['enc:window cap'] = v('Window cap');
      fields['enc:reserve floor'] = v('Reserve floor');
      fields['enc:require credential (true or false)'] =
        normalizeBoolText(values['Credential required'], 'credential required');
      // Supplied form has no window or tier: 30 day window, tier 0.
      fields['window length seconds'] = String(30 * 86400);
      fields['enc:required tier'] = '0';
      derive = 'snapshot'; // own decrypted treasury balance
      break;
    case 'treasury-snapshot':
      derive = 'snapshot';
      break;
    case 'agent':
      fields['agent email'] = v('Agent email');
      // Supplied caps are per-payment and window; the contract caps are
      // per transaction and daily. Window cap maps to the daily cap.
      fields['enc:per transaction cap'] = v('Per-payment cap');
      fields['enc:daily cap'] = v('Window cap');
      break;
    case 'agent-revoke':
      fields['agent email'] = v('Agent email');
      break;
    case 'sealed-bid-job':
      fields['enc:reserve ceiling'] = v('Reserve ceiling');
      fields['deadline date'] = v('Deadline');
      break;
    case 'submit-bid':
      fields['job'] = v('Job ID');
      fields['enc:quote'] = v('Quote');
      break;
    case 'evaluate-bid':
    case 'award-bid':
      fields['job'] = v('Job ID');
      break;
    case 'auditor-delegate':
      fields['accountant email'] = v('Accountant email');
      fields['expiry date'] = v('Expiry date');
      fields['contracts in scope (comma list, blank for all)'] = '';
      derive = 'auditorAccess'; // router.auditorAccessOf(self)
      break;
    case 'auditor-revoke':
      fields['accountant email'] = v('Accountant email');
      fields['contracts in scope (comma list, blank for all)'] = '';
      derive = 'auditorAccess';
      break;
    case 'advance':
      fields['payer email'] = v('Payer email');
      fields['enc:amount'] = v('Amount');
      break;
    case 'invoice-issue':
      fields['payer email'] = v('Payer email');
      fields['enc:face value'] = v('Face value');
      fields['due date'] = v('Due date');
      break;
    case 'invoice-accept':
    case 'invoice-advance':
    case 'invoice-close':
    case 'invoice-cancel':
      fields['invoice'] = v('Invoice ID');
      break;
    case 'income-proof':
      fields['verifier email'] = v('Verifier email');
      fields['enc:threshold'] = v('Threshold');
      fields['label'] = v('Label');
      fields['expiry date'] = v('Expiry date');
      // Supplied form has no payer: derived from Payment events naming
      // this contractor, and only when exactly one payer exists.
      derive = 'incomePayer';
      break;
    case 'income-proof-revoke':
      fields['proof'] = v('Proof ID');
      break;
    case 'issuer-issue':
      fields['subject email'] = v('Subject email');
      fields['enc:approved flag (true or false)'] =
        normalizeBoolText(values['Approved'], 'approved');
      fields['enc:tier'] = v('Tier');
      break;
    case 'issuer-revoke':
      fields['subject email'] = v('Subject email');
      break;
    case 'auditor-setup':
    case 'period-close':
    case 'lender-claim-fees':
    case 'lender-finalize-epoch':
      break;
    default:
      throw new Error(`Action ${action} has no execution path. Nothing was sent.`);
  }
  return { id, fields, derive };
}

// Server invite roles are contractor, accountant, verifier, issuer and
// lender (lib/invites.ts). The supplied form also offers Payer and Agent,
// which the server cannot invite: say so plainly instead of guessing.
export function inviteRole(value: unknown): string {
  const role = text(value).toLowerCase();
  if (['contractor', 'accountant', 'verifier'].includes(role)) return role;
  throw new Error(
    `Invites for the ${text(value) || 'chosen'} role are not supported yet. Invite a contractor, accountant or verifier.`,
  );
}

export function parseInviteToken(search: string, hash: string): string | null {
  const fromSearch = new URLSearchParams(search).get('token');
  if (fromSearch) return fromSearch;
  const q = hash.indexOf('?');
  if (q >= 0) return new URLSearchParams(hash.slice(q + 1)).get('token');
  return null;
}

// Micro units (6 decimals) to a display string with commas, and to the
// plain decimal string execute.ts amount fields accept.
export function formatMicro(micro: bigint): string {
  const sign = micro < 0n ? '-' : '';
  const abs = micro < 0n ? -micro : micro;
  const whole = (abs / 1000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return sign + whole + (frac ? `.${frac}` : '');
}
export function microToPlain(micro: bigint): string {
  return formatMicro(micro).replace(/,/g, '');
}

/* ------------------------------------------------------------------ */
/* Chain reads                                                         */
/* ------------------------------------------------------------------ */

const ABI_BY_KEY: Record<string, unknown> = {
  token: abis.confidentialTokenAbi,
  credentialRegistry: abis.credentialRegistryAbi,
  spendPolicy: abis.spendPolicyAbi,
  payrollRouter: abis.payrollRouterAbi,
  advancePool: abis.advancePoolAbi,
  invoiceFactoring: abis.invoiceFactoringAbi,
  sealedBidJobs: abis.sealedBidJobsAbi,
  auditorAccess: abis.auditorAccessAbi,
  incomeProof: abis.incomeProofAbi,
  periodTotals: abis.periodTotalsAbi,
};
const ZERO_HANDLE = '0x' + '0'.repeat(64);
const ZERO_ADDRESS = '0x' + '0'.repeat(40);
const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Client = ReturnType<typeof publicClient>;

async function read(
  client: Client,
  config: AppConfig,
  contract: string,
  functionName: string,
  args: unknown[] = [],
  address?: string,
): Promise<unknown> {
  const to = address ?? config.contracts[contract];
  if (!isAddress(to)) throw new Error(`${contract} address not recorded.`);
  return client.readContract({
    address: to as `0x${string}`,
    abi: ABI_BY_KEY[contract] as never,
    functionName,
    args,
  } as never);
}

// Bounded event scan. Deployments.json records no block numbers, so the
// scan starts at the first recorded deployment transaction's block when
// the RPC can fetch it, else a capped recent range. Chunks shrink on RPC
// range errors; a chunk that still fails is skipped, never fabricated.
const scanCache = new Map<string, { at: number; logs: any[] }>();
let deployBlockPromise: Promise<bigint | null> | null = null;

async function scanFromBlock(client: Client, config: AppConfig): Promise<bigint> {
  const latest = await client.getBlockNumber();
  if (!deployBlockPromise) {
    deployBlockPromise = (async () => {
      const first = config.transactions.find(
        (t) => typeof t.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(t.hash as string),
      );
      if (!first) return null;
      try {
        const receipt = await client.getTransactionReceipt({
          hash: first.hash as `0x${string}`,
        });
        return receipt.blockNumber;
      } catch {
        return null;
      }
    })();
  }
  const deployed = await deployBlockPromise;
  const cap = latest > 300000n ? latest - 300000n : 0n;
  if (deployed !== null && deployed > cap) return deployed;
  return cap;
}

async function scanEvents(
  client: Client,
  config: AppConfig,
  contract: string,
  eventName: string,
  args?: Record<string, unknown>,
): Promise<any[]> {
  const address = config.contracts[contract];
  if (!isAddress(address)) return [];
  const key = `${contract}:${eventName}:${JSON.stringify(args ?? {})}`;
  const cached = scanCache.get(key);
  if (cached && Date.now() - cached.at < 30000) return cached.logs;
  const abi = ABI_BY_KEY[contract] as any[];
  const event = abi.find((e) => e.type === 'event' && e.name === eventName);
  if (!event) return [];
  const latest = await client.getBlockNumber();
  let from = await scanFromBlock(client, config);
  const logs: any[] = [];
  let chunk = 5000n;
  while (from <= latest) {
    const to = from + chunk - 1n > latest ? latest : from + chunk - 1n;
    try {
      const part = await client.getLogs({
        address: address as `0x${string}`,
        event,
        args,
        fromBlock: from,
        toBlock: to,
      } as never);
      logs.push(...(part as any[]));
      from = to + 1n;
    } catch {
      if (chunk <= 1000n) {
        from = to + 1n; // skip an unreadable chunk, keep the rest honest
      } else {
        chunk = chunk / 2n;
      }
    }
  }
  scanCache.set(key, { at: Date.now(), logs });
  return logs;
}

// Decrypt handles the signed-in account is granted on. Zero handles are
// uninitialised and come back null; a failed decrypt also comes back
// null so the figure stays absent instead of showing a wrong number.
async function decryptHandles(
  config: AppConfig,
  contract: string,
  handles: string[],
  delegatorAddress?: string,
): Promise<(ClearPlainValue | null)[]> {
  const out: (ClearPlainValue | null)[] = handles.map(() => null);
  const live = handles
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h && h.toLowerCase() !== ZERO_HANDLE);
  if (!live.length) return out;
  const bridge = getApiBridge();
  const wallet = bridge?.wallet;
  if (!wallet?.senderAddress || !wallet.getSigner) return out;
  try {
    const signer = await wallet.getSigner();
    const values = await userDecryptHandles({
      contractAddress: config.contracts[contract],
      handles: live.map(({ h }) => h),
      signerAddress: wallet.senderAddress,
      signer,
      delegatorAddress,
      rpcUrl: config.rpcUrl,
    });
    live.forEach(({ i }, j) => {
      out[i] = values[j] ?? null;
    });
  } catch {
    // Not granted, expired delegation, or relayer down: absent figures.
  }
  return out;
}

const asMicro = (v: ClearPlainValue | null): bigint | null =>
  typeof v === 'bigint' ? v : null;

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

// After sign-out the Privy session may take a moment to clear; do not
// let a refresh racing it restore the signed-in view.
let sessionSuppressed = false;

async function waitForBridgeReady(config: AppConfig, timeoutMs: number) {
  if (!config.signInConfigured) return getApiBridge();
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const bridge = getApiBridge();
    if (bridge?.ready) return bridge;
    await sleep(200);
  }
  return getApiBridge();
}

export function signOut(): void {
  sessionSuppressed = true;
  getApiBridge()?.logout();
}

async function signIn(email?: string, method?: 'wallet'): Promise<void> {
  const config = getAppConfig();
  if (!config.signInConfigured) {
    throw new Error('Sign-in is not configured yet.');
  }
  sessionSuppressed = false;
  const bridge = await waitForBridgeReady(config, 10000);
  if (!bridge) throw new Error('Sign-in is not ready yet. Try again in a moment.');
  if (bridge.authenticated && bridge.wallet.ready) return;
  bridge.login(email || undefined, method);
  const start = Date.now();
  while (Date.now() - start < 5 * 60 * 1000) {
    const current = getApiBridge();
    if (current?.authenticated && current.wallet.ready && current.wallet.senderAddress) {
      return;
    }
    await sleep(300);
  }
  throw new Error('Sign-in did not finish. Try again.');
}

function requireWallet() {
  const bridge = getApiBridge();
  const wallet = bridge?.wallet;
  if (!bridge?.authenticated || !wallet?.ready || !wallet.senderAddress) {
    throw new Error('Sign in with email, Google, or wallet first.');
  }
  return wallet;
}

async function accessToken(): Promise<string> {
  const wallet = requireWallet();
  const token = wallet.getAccessToken ? await wallet.getAccessToken() : null;
  if (!token) throw new Error('Sign in again so the server can verify your session.');
  return token;
}

/* ------------------------------------------------------------------ */
/* Send                                                                */
/* ------------------------------------------------------------------ */

async function deriveFields(
  config: AppConfig,
  translated: Translated,
  self: string,
): Promise<void> {
  if (!translated.derive) return;
  const client = publicClient(config.rpcUrl);
  if (translated.derive === 'snapshot') {
    const handle = String(
      await read(client, config, 'token', 'confidentialBalanceOf', [self]),
    );
    const [balance] = await decryptHandles(config, 'token', [handle]);
    const micro = asMicro(balance);
    if (micro === null) {
      throw new Error('Your treasury balance could not be decrypted, so no snapshot was sent.');
    }
    if (micro <= 0n) {
      throw new Error('Fund the treasury first. A snapshot of a zero balance cannot be set.');
    }
    translated.fields['enc:treasury snapshot'] = microToPlain(micro);
  } else if (translated.derive === 'auditorAccess') {
    const registered = String(
      await read(client, config, 'payrollRouter', 'auditorAccessOf', [self]),
    );
    if (!isAddress(registered) || registered.toLowerCase() === ZERO_ADDRESS) {
      throw new Error('Set up accountant access first. No AuditorAccess contract is registered for your account yet.');
    }
    translated.fields['your auditor access address'] = registered;
  } else if (translated.derive === 'invoiceAmount') {
    const invoiceId = translated.fields['invoice'];
    if (!/^\d+$/.test(invoiceId)) throw new Error('Enter the invoice id as a whole number.');
    const info = (await read(client, config, 'invoiceFactoring', 'invoiceInfo', [
      BigInt(invoiceId),
    ])) as unknown[];
    const payer = String(info[1] ?? '');
    if (payer.toLowerCase() !== self.toLowerCase()) {
      throw new Error('That invoice is not addressed to your account, so it was not paid.');
    }
    const handle = String(
      await read(client, config, 'invoiceFactoring', 'faceValueHandle', [BigInt(invoiceId)]),
    );
    const [face] = await decryptHandles(config, 'invoiceFactoring', [handle]);
    const micro = asMicro(face);
    if (micro === null || micro <= 0n) {
      throw new Error('The invoice amount could not be decrypted for your account, so nothing was sent.');
    }
    translated.fields['enc:amount'] = microToPlain(micro);
  } else if (translated.derive === 'incomePayer') {
    const logs = await scanEvents(client, config, 'payrollRouter', 'Payment', {
      contractor: self,
    });
    const payers = [
      ...new Set(logs.map((l) => String(l.args?.payer ?? '')).filter(isAddress)),
    ];
    if (payers.length === 0) {
      throw new Error('No payments to your account were found on chain yet, so there is no income to prove.');
    }
    if (payers.length > 1) {
      throw new Error(
        'Payments from more than one payer were found, and this form cannot choose which payer to prove income from. Nothing was sent.',
      );
    }
    translated.fields['payer address'] = payers[0];
  }
}

async function send(
  action: string,
  values: Record<string, unknown>,
  _count: number,
  onTx: (hash: string) => void,
): Promise<void> {
  const config = getAppConfig();
  if (!config.deployed) throw new Error('Lo contracts are not deployed yet.');
  const wallet = requireWallet();
  const merged: Record<string, unknown> = { ...values };
  const file = merged['CSV file'] as { text?: () => Promise<string> } | undefined;
  if (file && typeof file.text === 'function') {
    merged['CSV file'] = await file.text();
  }
  const translated = translateSuppliedAction(action, merged);
  await deriveFields(config, translated, wallet.senderAddress!);
  const contractAction = CONTRACT_ACTIONS.find((a) => a.id === translated.id);
  if (!contractAction) {
    throw new Error(`Action ${action} has no execution path. Nothing was sent.`);
  }
  await executeContractAction({
    action: contractAction,
    config,
    wallet,
    fields: translated.fields,
    onTxHash: onTx,
  });
}

/* ------------------------------------------------------------------ */
/* Invites                                                             */
/* ------------------------------------------------------------------ */

async function invite(values: Record<string, unknown>): Promise<string> {
  const role = inviteRole(values['role']);
  const email = text(values['email']).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid email.');
  }
  const body: Record<string, unknown> = { email, role };
  if (role === 'accountant') {
    const ms = Date.parse(text(values['expiry']));
    if (Number.isNaN(ms)) throw new Error('Enter an access expiry date.');
    body['accountantExpiry'] = Math.floor(ms / 1000);
  }
  const response = await fetch('/api/invites', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await accessToken()}`,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.magicLinkPath !== 'string') {
    throw new Error(data.error ?? 'Invite failed.');
  }
  return new URL(data.magicLinkPath, window.location.origin).href;
}

async function bind(): Promise<void> {
  const wallet = requireWallet();
  const token = parseInviteToken(window.location.search, window.location.hash);
  if (!token) throw new Error('No invite token in this link. Open the invite link you were sent.');
  const response = await fetch('/api/invites/bind', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await accessToken()}`,
    },
    body: JSON.stringify({ token, walletAddress: wallet.senderAddress }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'Binding failed.');
}

/* ------------------------------------------------------------------ */
/* Load                                                                */
/* ------------------------------------------------------------------ */

const CODE_HASH_NAMES: Record<string, string> = {
  payrollRouter: 'PayrollRouter',
  advancePool: 'AdvancePool',
  invoiceFactoring: 'InvoiceFactoring',
  credentialRegistry: 'CredentialRegistry',
  spendPolicy: 'SpendPolicy',
  periodTotals: 'PeriodTotals',
  incomeProof: 'IncomeProof',
  sealedBidJobs: 'SealedBidJobs',
  auditorAccess: 'AuditorAccess',
};
const ZAMA_NAMES: Record<string, string> = {
  cUSDCMock: 'cUSDCMock wrapper',
  USDCMock: 'USDCMock underlying',
  acl: 'ACL',
  coprocessor: 'Coprocessor',
  kmsVerifier: 'KMS verifier',
  inputVerifier: 'Input verifier',
  confidentialTokenRegistry: 'Confidential token registry',
};
const INVOICE_STATUS = ['Issued', 'Advanced', 'Settled', 'Cancelled'];
const isoDate = (unixSeconds: bigint | number) =>
  new Date(Number(unixSeconds) * 1000).toISOString().slice(0, 10);

async function loadPublic(config: AppConfig, data: Data): Promise<void> {
  const client = publicClient(config.rpcUrl);
  // Pool health from the latest finalised epoch snapshot (public values).
  try {
    const current = BigInt(String(await read(client, config, 'advancePool', 'currentEpoch')));
    let epochWaiting = false;
    let stats: [string, string][] | undefined;
    for (let id = current - 1n; id >= 0n && current - id <= 50n; id--) {
      const info = (await read(client, config, 'advancePool', 'epochInfo', [id])) as unknown[];
      const [closed, finalized, lentWithin, outstanding, deposited, liquidity, fees] = info;
      if (id === current - 1n) epochWaiting = closed === true && finalized !== true;
      if (finalized === true) {
        const out = BigInt(String(outstanding ?? 0));
        const dep = BigInt(String(deposited ?? 0));
        stats = [
          ['Outstanding', formatMicro(out)],
          ['Deposited', formatMicro(dep)],
          ['Liquidity', formatMicro(BigInt(String(liquidity ?? 0)))],
          ['Accrued fees', formatMicro(BigInt(String(fees ?? 0)))],
          ['Lent within deposits', lentWithin === true ? 'Yes' : 'No'],
          ['Utilisation', dep > 0n ? `${Number((out * 10000n) / dep) / 100}%` : '0%'],
        ];
        break;
      }
    }
    if (epochWaiting || stats) data.pool = { epochWaiting, stats: stats ?? [] };
  } catch {
    // RPC unavailable: pool section stays in its supplied empty state.
  }
  // Public period totals from PeriodFinalized events.
  try {
    const logs = await scanEvents(client, config, 'periodTotals', 'PeriodFinalized');
    const seen = new Map<string, { payer: string; periodId: bigint }>();
    for (const log of logs) {
      const payer = String(log.args?.payer ?? '');
      const periodId = log.args?.periodId;
      if (isAddress(payer) && periodId !== undefined) {
        seen.set(`${payer.toLowerCase()}:${periodId}`, { payer, periodId: BigInt(periodId) });
      }
    }
    const rows = [...seen.values()].slice(-20).reverse();
    const totals: Data['totals'] = [];
    for (const row of rows) {
      const info = (await read(client, config, 'periodTotals', 'periodInfo', [
        row.payer,
        row.periodId,
      ])) as unknown[];
      if (info[1] === true) {
        totals.push({
          period: `${short(row.payer)} period ${row.periodId}`,
          total: formatMicro(BigInt(String(info[2] ?? 0))),
        });
      }
    }
    data.totals = totals;
  } catch {
    // Totals stay empty rather than guessed.
  }
}

async function loadFigures(config: AppConfig, data: Data, self: string): Promise<void> {
  const client = publicClient(config.rpcUrl);
  const figures = data.figures;
  const section = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      // One failed read leaves that figure absent, never invented.
    }
  };

  await Promise.all([
    section(async () => {
      const handle = String(await read(client, config, 'token', 'confidentialBalanceOf', [self]));
      if (handle.toLowerCase() === ZERO_HANDLE) {
        figures['Balance'] = '0';
        figures['Treasury balance'] = '0';
        return;
      }
      const [balance] = await decryptHandles(config, 'token', [handle]);
      const micro = asMicro(balance);
      if (micro !== null) {
        figures['Balance'] = formatMicro(micro);
        figures['Treasury balance'] = formatMicro(micro);
      }
    }),
    section(async () => {
      const [positionH, feesH, owedH] = await Promise.all([
        read(client, config, 'advancePool', 'positionHandle', [self]).then(String),
        read(client, config, 'advancePool', 'pendingFeesHandle', [self]).then(String),
        read(client, config, 'advancePool', 'outstandingByContractorHandle', [self]).then(String),
      ]);
      const [position, fees, owed] = await decryptHandles(config, 'advancePool', [
        positionH,
        feesH,
        owedH,
      ]);
      const pos = asMicro(position) ?? (positionH.toLowerCase() === ZERO_HANDLE ? 0n : null);
      const fee = asMicro(fees) ?? (feesH.toLowerCase() === ZERO_HANDLE ? 0n : null);
      let stillOwed = asMicro(owed) ?? (owedH.toLowerCase() === ZERO_HANDLE ? 0n : null);
      try {
        const invH = String(
          await read(client, config, 'invoiceFactoring', 'outstandingByContractorHandle', [self]),
        );
        const [invOwed] = await decryptHandles(config, 'invoiceFactoring', [invH]);
        const invMicro = asMicro(invOwed) ?? (invH.toLowerCase() === ZERO_HANDLE ? 0n : null);
        if (stillOwed !== null && invMicro !== null) stillOwed += invMicro;
      } catch {
        // Advance-pool owed alone is still a real figure.
      }
      if (pos !== null) figures['Your position'] = formatMicro(pos);
      if (fee !== null) figures['Pending fees'] = formatMicro(fee);
      if (stillOwed !== null) figures['Still owed'] = formatMicro(stillOwed);
    }),
    section(async () => {
      const current = BigInt(
        String(await read(client, config, 'periodTotals', 'currentPeriodOf', [self])),
      );
      const handle = String(
        await read(client, config, 'periodTotals', 'totalHandle', [self, current]),
      );
      if (handle.toLowerCase() === ZERO_HANDLE) {
        figures['Period total'] = '0';
        return;
      }
      const [total] = await decryptHandles(config, 'periodTotals', [handle]);
      const micro = asMicro(total);
      if (micro !== null) figures['Period total'] = formatMicro(micro);
    }),
    // Contractor running total and limit, aggregated over every payer who
    // has paid this account (Payment events). Limit per payer is
    // 2 x running total less outstanding to that payer, floored at zero.
    section(async () => {
      const logs = await scanEvents(client, config, 'payrollRouter', 'Payment', {
        contractor: self,
      });
      const payers = [...new Set(logs.map((l) => String(l.args?.payer ?? '')).filter(isAddress))];
      if (!payers.length) return;
      const rtHandles = await Promise.all(
        payers.map((p) =>
          read(client, config, 'payrollRouter', 'runningTotalHandle', [p, self]).then(String),
        ),
      );
      const outHandles = await Promise.all(
        payers.map((p) =>
          read(client, config, 'advancePool', 'outstandingHandle', [p, self]).then(String),
        ),
      );
      const rts = await decryptHandles(config, 'payrollRouter', rtHandles);
      const outs = await decryptHandles(config, 'advancePool', outHandles);
      let total = 0n;
      let limit = 0n;
      let any = false;
      payers.forEach((_, i) => {
        const rt = asMicro(rts[i]) ?? (rtHandles[i].toLowerCase() === ZERO_HANDLE ? 0n : null);
        const out = asMicro(outs[i]) ?? (outHandles[i].toLowerCase() === ZERO_HANDLE ? 0n : null);
        if (rt === null || out === null) return;
        any = true;
        total += rt;
        const headroom = rt * 2n - out;
        if (headroom > 0n) limit += headroom;
      });
      if (any) {
        figures['Running total and limit'] = `${formatMicro(total)} / ${formatMicro(limit)}`;
      }
    }),
    // Payer pool exposure: outstanding advances to every contractor this
    // account has paid. The payer is granted on each outstanding handle.
    section(async () => {
      const logs = await scanEvents(client, config, 'payrollRouter', 'Payment', {
        payer: self,
      });
      const contractors = [
        ...new Set(logs.map((l) => String(l.args?.contractor ?? '')).filter(isAddress)),
      ];
      if (!contractors.length) return;
      const handles = await Promise.all(
        contractors.map((c) =>
          read(client, config, 'advancePool', 'outstandingHandle', [self, c]).then(String),
        ),
      );
      const values = await decryptHandles(config, 'advancePool', handles);
      let exposure = 0n;
      let any = false;
      values.forEach((value, i) => {
        const micro = asMicro(value) ?? (handles[i].toLowerCase() === ZERO_HANDLE ? 0n : null);
        if (micro !== null) {
          any = true;
          exposure += micro;
        }
      });
      if (any) figures['Pool exposure to your contractors'] = formatMicro(exposure);
    }),
  ]);
}

async function loadLists(config: AppConfig, data: Data, self: string): Promise<void> {
  const client = publicClient(config.rpcUrl);
  const section = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      // Lists stay honestly empty on a failed read.
    }
  };
  await Promise.all([
    section(async () => {
      const next = BigInt(
        String(await read(client, config, 'invoiceFactoring', 'nextInvoiceId')),
      );
      const start = next > 200n ? next - 200n : 0n;
      const ids: bigint[] = [];
      for (let id = start; id < next; id++) ids.push(id);
      const infos = await Promise.all(
        ids.map(async (id) => {
          const info = (await read(client, config, 'invoiceFactoring', 'invoiceInfo', [
            id,
          ])) as unknown[];
          return { id, info };
        }),
      );
      const mine = infos.filter(
        ({ info }) =>
          String(info[0]).toLowerCase() === self.toLowerCase() ||
          String(info[1]).toLowerCase() === self.toLowerCase(),
      );
      const handles = await Promise.all(
        mine.map(({ id }) =>
          read(client, config, 'invoiceFactoring', 'faceValueHandle', [id]).then(String),
        ),
      );
      const amounts = await decryptHandles(config, 'invoiceFactoring', handles);
      const rows: Data['invoices'] = [];
      for (let i = 0; i < mine.length; i++) {
        const { id, info } = mine[i];
        const status = Number(info[3] ?? 0);
        let statusText = INVOICE_STATUS[status] ?? `Status ${status}`;
        if (status === 0) {
          const flags = (await read(client, config, 'invoiceFactoring', 'invoiceFlags', [
            id,
          ])) as unknown[];
          if (flags[0] === true) statusText = 'Accepted';
        }
        const micro = asMicro(amounts[i]);
        rows.push({
          id: `Invoice ${id}`,
          due: isoDate(BigInt(String(info[2] ?? 0))),
          status: statusText,
          amount: micro !== null ? formatMicro(micro) : undefined,
        });
      }
      data.invoices = rows.reverse();
    }),
    section(async () => {
      const logs = await scanEvents(client, config, 'credentialRegistry', 'CredentialIssued', {
        issuer: self,
      });
      const subjects = [
        ...new Set(logs.map((l) => String(l.args?.subject ?? '')).filter(isAddress)),
      ];
      if (!subjects.length) return;
      const handles: string[] = [];
      for (const subject of subjects) {
        handles.push(
          String(await read(client, config, 'credentialRegistry', 'approvedHandle', [subject])),
          String(await read(client, config, 'credentialRegistry', 'tierHandle', [subject])),
        );
      }
      const values = await decryptHandles(config, 'credentialRegistry', handles);
      data.credentials = subjects.map((subject, i) => ({
        subject,
        approved: values[i * 2] === true,
        tier: typeof values[i * 2 + 1] === 'bigint' ? String(values[i * 2 + 1]) : '0',
      }));
      data.figures['Credentials you issued'] = String(data.credentials.length);
    }),
    section(async () => {
      const logs = await scanEvents(client, config, 'incomeProof', 'ProofCreated', {
        verifier: self,
      });
      if (!logs.length) return;
      const proofId = BigInt(logs[logs.length - 1].args.proofId);
      const info = (await read(client, config, 'incomeProof', 'proofInfo', [
        proofId,
      ])) as unknown[];
      // Supplied verifier view derives Expired from the date itself, so
      // valid here means not revoked (proofInfo field 5).
      const valid = info[5] !== true;
      const handle = String(
        await read(client, config, 'incomeProof', 'resultHandle', [proofId]),
      );
      const [result] = await decryptHandles(config, 'incomeProof', [handle]);
      data.proof = {
        label: String(info[4] ?? ''),
        expiry: isoDate(BigInt(String(info[3] ?? 0))),
        valid,
        result: result === true,
      };
      if (typeof result === 'boolean') {
        data.figures['Your proof result'] = result ? 'Yes' : 'No';
      }
    }),
  ]);
}

async function loadBooks(config: AppConfig, data: Data, self: string): Promise<void> {
  const client = publicClient(config.rpcUrl);
  try {
    const logs = await scanEvents(client, config, 'payrollRouter', 'AuditorAccessSet');
    const instances = new Map<string, string>(); // access address -> payer
    for (const log of logs) {
      const payer = String(log.args?.payer ?? '');
      const access = String(log.args?.auditorAccess ?? '');
      if (isAddress(payer) && isAddress(access) && access.toLowerCase() !== ZERO_ADDRESS) {
        instances.set(access.toLowerCase(), payer);
      }
    }
    const scope = ['payrollRouter', 'spendPolicy', 'periodTotals']
      .map((k) => config.contracts[k])
      .filter(isAddress);
    const nowSeconds = Math.floor(Date.now() / 1000);
    let best: { access: string; payer: string; expiry: number } | null = null;
    let anyEnded = false;
    for (const [access, payer] of instances) {
      for (const contractAddress of scope) {
        try {
          const expiry = Number(
            BigInt(
              String(
                await read(client, config, 'auditorAccess', 'expiryOf', [self, contractAddress], access),
              ),
            ),
          );
          if (expiry > nowSeconds && (!best || expiry > best.expiry)) {
            best = { access, payer, expiry };
          } else if (expiry > 0 && expiry <= nowSeconds) {
            anyEnded = true;
          }
        } catch {
          // Instance may not answer; other instances still count.
        }
      }
    }
    if (!best) {
      data.access = { state: anyEnded ? 'ended' : 'none' };
      return;
    }
    data.access = { state: 'live', expiresAt: best.expiry * 1000 };
    const { access, payer } = best;
    const rows: [string, string][] = [];
    // Policy books: handles are granted to the payer's AuditorAccess
    // contract, and the accountant decrypts as its delegate.
    try {
      const handles = (await read(client, config, 'spendPolicy', 'policyHandles', [
        payer,
      ])) as unknown[];
      const labels = [
        'Per-payment cap',
        'Window cap',
        'Spent in window',
        'Reserve floor',
        'Treasury snapshot',
      ];
      const values = await decryptHandles(
        config,
        'spendPolicy',
        handles.slice(0, 5).map(String),
        access,
      );
      values.forEach((value, i) => {
        const micro = asMicro(value);
        if (micro !== null) rows.push([labels[i], formatMicro(micro)]);
      });
    } catch {
      // Policy may not exist for this payer.
    }
    try {
      const current = BigInt(
        String(await read(client, config, 'periodTotals', 'currentPeriodOf', [payer])),
      );
      const handle = String(
        await read(client, config, 'periodTotals', 'totalHandle', [payer, current]),
      );
      const [total] = await decryptHandles(config, 'periodTotals', [handle], access);
      const micro = asMicro(total);
      if (micro !== null) rows.push([`Period ${current} total`, formatMicro(micro)]);
    } catch {
      // No period total readable.
    }
    try {
      const payments = await scanEvents(client, config, 'payrollRouter', 'Payment', {
        payer,
      });
      const contractors = [
        ...new Set(payments.map((l) => String(l.args?.contractor ?? '')).filter(isAddress)),
      ];
      const handles = await Promise.all(
        contractors.map((c) =>
          read(client, config, 'payrollRouter', 'runningTotalHandle', [payer, c]).then(String),
        ),
      );
      const values = await decryptHandles(config, 'payrollRouter', handles, access);
      values.forEach((value, i) => {
        const micro = asMicro(value);
        if (micro !== null) {
          rows.push([`Running total ${short(contractors[i])}`, formatMicro(micro)]);
        }
      });
    } catch {
      // Running totals unreadable under this delegation.
    }
    data.books = rows;
    if (rows.length) data.figures['Delegated books'] = `${rows.length} rows`;
  } catch {
    data.access = { state: 'none' };
  }
}

async function load(): Promise<Data> {
  const config = getAppConfig();
  const data: Data = {
    available: config.deployed && config.signInConfigured,
    figures: {},
    books: [],
    access: { state: 'none' },
    invoices: [],
    credentials: [],
    totals: [],
    codeHashes: Object.fromEntries(
      Object.entries(config.codeHashes).map(([k, v]) => [CODE_HASH_NAMES[k] ?? k, v]),
    ),
    txs: config.transactions
      .filter((t) => typeof t.label === 'string' && typeof t.hash === 'string')
      .map((t) => ({ label: t.label as string, hash: t.hash as string })),
    zama: Object.entries(config.zamaInfrastructure).map(([k, v]) => [
      ZAMA_NAMES[k] ?? k,
      v,
    ]) as [string, string][],
  };
  if (!config.deployed) return data;
  const bridge = await waitForBridgeReady(config, 8000);
  if (bridge && !bridge.authenticated) sessionSuppressed = false;
  const signedIn =
    !sessionSuppressed &&
    bridge?.authenticated &&
    bridge.wallet.ready &&
    bridge.wallet.senderAddress;
  if (signedIn) data.address = bridge.wallet.senderAddress!;
  await loadPublic(config, data);
  if (signedIn) {
    const self = bridge.wallet.senderAddress!;
    await Promise.all([
      loadFigures(config, data, self),
      loadLists(config, data, self),
      loadBooks(config, data, self),
    ]);
  }
  return data;
}

export const api: LoApi = { signIn, load, send, invite, bind };
