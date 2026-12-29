// Leak audit (M14). Reads only public data: logs, receipts, gas, handles
// and timing. No keys, no decryption. Ground truth labels and amounts in a
// recorded run are used only to score whether an observer could infer
// them; they are never observer features.
//
// Usage:
//   node audit/leak-audit.ts                 local mock fixture, writes docs/LEAK_AUDIT.md
//   node audit/leak-audit.ts --fixture audit/fixtures/local-mock-run.json --out docs/LEAK_AUDIT.md
//   node audit/leak-audit.ts --deployments deployments.json --rpc <url> --out docs/LEAK_AUDIT.md
// The deployments mode is for after the approved deployment: it fetches
// receipts for the recorded transaction list over read only JSON-RPC.
import { readFileSync, writeFileSync } from 'node:fs';

export const TOPICS = {
  payment: '0x42e1fbfebb31cadb3401ac5c9f279249ca48070371b2b584bb7e0d92d88b5734',
  credentialIssued: '0x2a7c612cba1efbe8533f0e5fd0aca85926df07647fe25e558f6145ced3b8d045',
  advanceRequested: '0xc145dc1fc6b9b95819af0d5fec863f0f8f00e5d6ef21550f5da80823dbe02e92',
  repaymentConfirmed: '0xea07f373c16fb9df63d45571829e1b9207169a7c8fa560b2a7df9ded047c2158',
  periodClosed: '0xa27943413dcb70c05a0082de0fde18c4b0644426b9dd01023651a4fa97788cb1',
  epochClosed: '0x994f44cc2cff87a53744bdd989739fbb7526a024471963da0cdcfbb8984d4dd6',
} as const;

export type RecordedTx = {
  label: string;
  hash: string;
  from?: string;
  to?: string | null;
  selector?: string | null;
  gasUsed: string;
  timestamp?: number;
  logs: Array<{ address: string; topics: string[]; data: string }>;
  handlesAfter?: Record<string, string | null>;
  groundTruthAmountMicro?: string | null;
};

export type RecordedRun = {
  kind: string;
  label: string;
  chainId: number;
  transactions: RecordedTx[];
};

export type LeakRow = {
  question: string;
  verdict: 'PASS' | 'LEAKS' | 'PUBLIC BY DESIGN' | 'UNTESTED';
  evidence: string;
};

function hasTopic(tx: RecordedTx, topic: string): boolean {
  return tx.logs.some((l) => l.topics[0]?.toLowerCase() === topic);
}

function topicAddress(topic: string | undefined): string | null {
  if (!topic || topic.length !== 66) return null;
  return '0x' + topic.slice(26).toLowerCase();
}

function byLabel(run: RecordedRun, label: string): RecordedTx | undefined {
  return run.transactions.find((t) => t.label === label);
}

function gas(tx: RecordedTx): number {
  return Number(BigInt(tx.gasUsed));
}

function pct(a: number, b: number): string {
  return ((Math.abs(a - b) / b) * 100).toFixed(1) + '%';
}

export function analyze(run: RecordedRun): LeakRow[] {
  const rows: LeakRow[] = [];
  const payments = run.transactions.filter((t) => hasTopic(t, TOPICS.payment));

  // Who was paid and when: Payment event indexes payer and contractor.
  const firstPayment = payments[0];
  const paymentLog = firstPayment?.logs.find(
    (l) => l.topics[0]?.toLowerCase() === TOPICS.payment,
  );
  rows.push({
    question: 'Can I tell who was paid and when?',
    verdict: 'PUBLIC BY DESIGN',
    evidence: firstPayment
      ? `Payment event indexes payer ${topicAddress(paymentLog?.topics[2])} and contractor ${topicAddress(paymentLog?.topics[3])} with block timestamp ${firstPayment.timestamp}. Addresses, timing and payment existence are public. The amount is not in the event.`
      : 'No Payment events in this run.',
  });

  // Rank payment sizes from gas or handles.
  const sized = run.transactions.filter(
    (t) => t.groundTruthAmountMicro !== null && t.groundTruthAmountMicro !== undefined && hasTopic(t, TOPICS.payment),
  );
  const gasOrder = [...sized].sort((a, b) => gas(b) - gas(a)).map((t) => t.label);
  const amountOrder = [...sized]
    .sort((a, b) => {
      const x = BigInt(a.groundTruthAmountMicro as string);
      const y = BigInt(b.groundTruthAmountMicro as string);
      return x === y ? 0 : x > y ? -1 : 1;
    })
    .map((t) => t.label);
  const rankingWorks = sized.length >= 2 && gasOrder.join(',') === amountOrder.join(',');
  const handles = sized.map((t) => t.handlesAfter?.runningTotalHandle ?? null);
  const handlesOpaque = handles.every((h) => h === null || /^0x[0-9a-fA-F]{64}$/.test(h));
  rows.push({
    question: 'Can I rank payment sizes from gas or handle changes?',
    verdict: sized.length < 2 ? 'UNTESTED' : rankingWorks ? 'LEAKS' : 'PASS',
    evidence:
      sized.length < 2
        ? 'Fewer than two sized payment samples in this run, so this question is untested here.'
        : `Gas order (${gasOrder.join(' > ')}) ${rankingWorks ? 'matches' : 'does not match'} amount order (${amountOrder.join(' > ')}). Running total handles are opaque 32 byte values (${handlesOpaque ? 'yes' : 'no'}), with no size ordering in the handle values themselves.`,
  });

  // Clamped versus normal.
  const clamped = byLabel(run, 'pay-clamped');
  const normals = ['pay-small', 'pay-large', 'pay-repaying', 'pay-normal-after']
    .map((l) => byLabel(run, l))
    .filter((t): t is RecordedTx => Boolean(t));
  if (clamped && normals.length) {
    const normalGas = normals.map(gas);
    const minNormal = Math.min(...normalGas);
    const sameShape = normals.some((t) => t.logs.length === clamped.logs.length);
    const belowRange = gas(clamped) < minNormal * 0.98;
    rows.push({
      question: 'Can I tell a clamped call from a normal one?',
      verdict: belowRange ? 'LEAKS' : 'PASS',
      evidence: `Clamped sample has ${clamped.logs.length} logs, Payment event present: ${hasTopic(clamped, TOPICS.payment)}, log count matches a normal payment: ${sameShape}. Gas in this run: clamped ${gas(clamped)} versus normal range ${minNormal} to ${Math.max(...normalGas)}. ${belowRange ? `That is ${pct(gas(clamped), minNormal)} below the normal minimum, a potential clamped signal that stays flagged until repeated testnet samples prove otherwise. Local mock gas includes cleartext FHE host execution, so testnet shape may differ.` : 'Gas sits inside the normal range.'}`,
    });
  } else {
    rows.push({
      question: 'Can I tell a clamped call from a normal one?',
      verdict: 'UNTESTED',
      evidence: 'No clamped sample in this run, so this question is untested here.',
    });
  }

  // Approved vendors.
  const approved = byLabel(run, 'credential-approved');
  const notApproved = byLabel(run, 'credential-not-approved');
  if (approved && notApproved) {
    const diff = Math.abs(gas(approved) - gas(notApproved)) / gas(notApproved);
    rows.push({
      question: 'Can I tell which vendors are approved?',
      verdict: diff > 0.02 ? 'LEAKS' : 'PASS',
      evidence: `CredentialIssued log counts: approved ${approved.logs.length}, not approved ${notApproved.logs.length}. The approved flag is not in the event. Gas differs: approved ${gas(approved)} versus not approved ${gas(notApproved)}, a ${pct(gas(approved), gas(notApproved))} gap. ${diff > 0.02 ? 'One pair cannot separate approval from first write order effects, so this stays flagged as a potential leak until repeated samples in both orders are recorded after deployment.' : 'Gas gap is within noise for this run.'}`,
    });
  } else {
    rows.push({
      question: 'Can I tell which vendors are approved?',
      verdict: 'UNTESTED',
      evidence: 'No credential pair in this run, so this question is untested here.',
    });
  }

  // Pool balance estimate.
  const epochClose = byLabel(run, 'epoch-close');
  const liquidityHandles = run.transactions
    .map((t) => t.handlesAfter?.liquidityHandle)
    .filter(Boolean);
  rows.push({
    question: 'Can I estimate the pool balance?',
    verdict: 'PUBLIC BY DESIGN',
    evidence: `Before epoch finalisation the liquidity handle is an opaque 32 byte value (${liquidityHandles.length} samples, no plaintext amount in logs). Epoch close ${epochClose ? 'is present in this run' : 'is not in this run'} and makes the epoch snapshot publicly decryptable by design once finalised: total outstanding, total deposited, liquidity and cumulative accrued fees, with the lentWithinDeposits flag and utilisation derived from them. That aggregate publication is intentional. The flag measures lent out within deposits only and cannot detect a default. Per lender and per borrower figures stay encrypted.`,
  });

  // Advance repaid timing.
  const advance = byLabel(run, 'advance');
  const repayments = payments.filter((t) => hasTopic(t, TOPICS.repaymentConfirmed));
  rows.push({
    question: 'Can I tell when an advance was repaid?',
    verdict: payments.length === 0 ? 'UNTESTED' : repayments.length === payments.length ? 'PASS' : 'LEAKS',
    evidence: `AdvanceRequested is public when an advance is requested (${advance ? 'present in this run, with payer and contractor indexed' : 'not in this run'}), so borrowing existence and timing are visible. RepaymentConfirmed appears in ${repayments.length} of ${payments.length} payments, including payments before any advance, so it does not mark which payment repaid. The repayment amount and split stay encrypted.`,
  });

  return rows;
}

export function renderMarkdown(run: RecordedRun, rows: LeakRow[]): string {
  const lines = [
    '# Leak audit',
    '',
    `Run: ${run.label}`,
    '',
    `Chain: ${run.chainId}. Transactions analysed: ${run.transactions.length}.`,
    '',
    'Method: public data only. Logs, receipts, gas used, storage handles and timing. No keys and no decryption. Ground truth labels and amounts from the recorded run score the answers and are never used as observer features. Honest failures stay in the table.',
    '',
    '| Question | Verdict | Evidence |',
    '|---|---|---|',
    ...rows.map((r) => `| ${r.question} | ${r.verdict} | ${r.evidence.replace(/\|/g, '/')} |`),
    '',
    '## Recorded transactions (public shape)',
    '',
    '| Label | Gas used | Logs | Payment event | RepaymentConfirmed |',
    '|---|---:|---:|---|---|',
    ...run.transactions.map(
      (t) =>
        `| ${t.label} | ${t.gasUsed} | ${t.logs.length} | ${hasTopic(t, TOPICS.payment) ? 'yes' : 'no'} | ${hasTopic(t, TOPICS.repaymentConfirmed) ? 'yes' : 'no'} |`,
    ),
    '',
    run.chainId === 31337
      ? 'This table is from a local mock run and must be regenerated after the approved deployment from recorded testnet transactions. Local mock gas includes cleartext FHE host execution and will differ on BSC testnet.'
      : 'This table is from recorded testnet transactions listed in deployments.json.',
    '',
  ];
  return lines.join('\n');
}

async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const data: any = await response.json();
  if (data.error) throw new Error(`${method} failed: ${JSON.stringify(data.error)}`);
  return data.result;
}

// Read only fetch of a recorded testnet run from deployments.json.
export async function fetchDeploymentsRun(
  deployments: any,
  rpcUrl: string,
): Promise<RecordedRun> {
  const recorded: any[] = Array.isArray(deployments.transactions) ? deployments.transactions : [];
  if (!recorded.length) {
    throw new Error('deployments.json has no recorded transactions yet. Nothing to audit.');
  }
  const transactions: RecordedTx[] = [];
  for (const entry of recorded) {
    const hash = entry.hash;
    const receipt = await rpc(rpcUrl, 'eth_getTransactionReceipt', [hash]);
    if (!receipt) throw new Error(`No receipt for recorded transaction ${hash}.`);
    const tx = await rpc(rpcUrl, 'eth_getTransactionByHash', [hash]);
    if (!tx) throw new Error(`No transaction found for ${hash}.`);
    const block = await rpc(rpcUrl, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    transactions.push({
      label: String(entry.label ?? 'transaction'),
      hash,
      from: tx.from,
      to: tx.to,
      selector: typeof tx.input === 'string' ? tx.input.slice(0, 10) : null,
      gasUsed: BigInt(receipt.gasUsed).toString(),
      timestamp: Number(BigInt(block.timestamp)),
      logs: receipt.logs.map((l: any) => ({ address: l.address, topics: l.topics, data: l.data })),
      groundTruthAmountMicro: entry.groundTruthAmountMicro ?? null,
    });
  }
  return {
    kind: 'testnet-recorded-run',
    label: 'Recorded BSC testnet run from deployments.json.',
    chainId: Number(deployments.chainId ?? 97),
    transactions,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const get = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const out = get('--out') ?? 'docs/LEAK_AUDIT.md';
  let run: RecordedRun;
  const deploymentsPath = get('--deployments');
  if (deploymentsPath) {
    const rpcUrl = get('--rpc') ?? process.env.BSC_TESTNET_RPC_URL;
    if (!rpcUrl) throw new Error('Pass --rpc or set BSC_TESTNET_RPC_URL for the deployments mode.');
    run = await fetchDeploymentsRun(JSON.parse(readFileSync(deploymentsPath, 'utf8')), rpcUrl);
  } else {
    const fixture = get('--fixture') ?? 'audit/fixtures/local-mock-run.json';
    run = JSON.parse(readFileSync(fixture, 'utf8'));
  }
  const rows = analyze(run);
  writeFileSync(out, renderMarkdown(run, rows));
  for (const row of rows) console.log(`${row.verdict}: ${row.question}`);
  console.log(`wrote ${out}`);
}

const isMain = process.argv[1]?.endsWith('leak-audit.ts');
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
