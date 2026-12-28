// Verify CLI (M15). One command: npm run verify
// Checks deployed bytecode hashes against the repo build and the recorded
// transactions public effects in deployments.json. Read only, no keys.
// Before deployment it reports plainly that nothing is deployed yet and
// exits 0. It never hardcodes ok: every pass comes from a comparison.
import { existsSync, readFileSync } from 'node:fs';
import { keccak256 } from 'viem';

export type Deployments = {
  chainId?: number;
  loContracts?: Record<string, string>;
  codeHashes?: Record<string, string>;
  transactions?: Array<{
    label?: string;
    hash?: string;
    to?: string;
    expectedTopic?: string;
  }>;
};

export type ChainReader = {
  getCode(address: string): Promise<string>;
  getReceipt(hash: string): Promise<{
    status: string;
    to: string | null;
    logs: Array<{ topics: string[] }>;
  } | null>;
};

export type CheckResult = {
  name: string;
  status: 'pass' | 'fail' | 'skipped';
  detail: string;
};

const CONTRACT_FILES: Record<string, string> = {
  credentialRegistry: 'CredentialRegistry',
  spendPolicy: 'SpendPolicy',
  payrollRouter: 'PayrollRouter',
  advancePool: 'AdvancePool',
  invoiceFactoring: 'InvoiceFactoring',
  sealedBidJobs: 'SealedBidJobs',
  auditorAccess: 'AuditorAccess',
  incomeProof: 'IncomeProof',
  periodTotals: 'PeriodTotals',
};

export function repoBuildCodeHash(contractKey: string, readFile = readFileSync): string | null {
  const name = CONTRACT_FILES[contractKey];
  if (!name) return null;
  const path = `artifacts/contracts/${name}.sol/${name}.json`;
  if (!existsSync(path)) return null;
  const artifact = JSON.parse(readFile(path, 'utf8'));
  const deployed = artifact.deployedBytecode?.object;
  if (!deployed || deployed === '0x') return null;
  return keccak256(deployed as `0x${string}`);
}

export async function verifyDeployments(
  deployments: Deployments,
  reader: ChainReader | null,
  buildHash: (contractKey: string) => string | null = (k) => repoBuildCodeHash(k),
): Promise<{ deployed: boolean; results: CheckResult[] }> {
  const contracts = deployments.loContracts ?? {};
  const names = Object.keys(contracts).filter((n) =>
    /^0x[0-9a-fA-F]{40}$/.test(contracts[n]),
  );
  if (!names.length) {
    return {
      deployed: false,
      results: [
        {
          name: 'deployment',
          status: 'skipped',
          detail:
            'Nothing deployed yet. deployments.json loContracts is empty, so there is no bytecode or transaction to verify. This is expected before Shay audits and approves the single deployment.',
        },
      ],
    };
  }
  if (!reader) {
    return {
      deployed: true,
      results: [
        {
          name: 'rpc',
          status: 'fail',
          detail: 'Contracts are recorded but no RPC reader is configured. Set BSC_TESTNET_RPC_URL.',
        },
      ],
    };
  }
  const results: CheckResult[] = [];
  for (const name of names) {
    const address = contracts[name];
    const code = await reader.getCode(address);
    if (!code || code === '0x') {
      results.push({ name: `code:${name}`, status: 'fail', detail: `No code at ${address}.` });
      continue;
    }
    const liveHash = keccak256(code as `0x${string}`);
    const recorded = deployments.codeHashes?.[name];
    const built = buildHash(name);
    if (recorded && recorded.toLowerCase() !== liveHash.toLowerCase()) {
      results.push({
        name: `code:${name}`,
        status: 'fail',
        detail: `Live code hash ${liveHash} does not match recorded hash in deployments.json.`,
      });
    } else if (built && built.toLowerCase() !== liveHash.toLowerCase()) {
      results.push({
        name: `code:${name}`,
        status: 'fail',
        detail:
          `Live code hash ${liveHash} does not match repo build hash ${built}. ` +
          'Note: constructor immutables can change deployed bytecode; if that is the cause, record the live hash in deployments.json codeHashes at deploy time.',
      });
    } else if (!recorded && !built) {
      results.push({
        name: `code:${name}`,
        status: 'fail',
        detail: `Code exists at ${address} with hash ${liveHash}, but there is no recorded or repo build hash to compare against.`,
      });
    } else {
      results.push({
        name: `code:${name}`,
        status: 'pass',
        detail: `Code hash matches ${recorded ? 'deployments.json' : 'repo build'}: ${liveHash}`,
      });
    }
  }
  for (const tx of deployments.transactions ?? []) {
    const label = tx.label ?? 'transaction';
    if (!tx.hash) {
      results.push({ name: `tx:${label}`, status: 'fail', detail: 'Recorded transaction has no hash.' });
      continue;
    }
    const receipt = await reader.getReceipt(tx.hash);
    if (!receipt) {
      results.push({ name: `tx:${label}`, status: 'fail', detail: `No receipt found for ${tx.hash}.` });
      continue;
    }
    if (receipt.status !== '0x1' && receipt.status !== 'success') {
      results.push({ name: `tx:${label}`, status: 'fail', detail: `Receipt status is ${receipt.status}, not success.` });
      continue;
    }
    if (tx.to && receipt.to && tx.to.toLowerCase() !== receipt.to.toLowerCase()) {
      results.push({ name: `tx:${label}`, status: 'fail', detail: `Receipt target ${receipt.to} does not match recorded ${tx.to}.` });
      continue;
    }
    if (
      tx.expectedTopic &&
      !receipt.logs.some((l) => l.topics[0]?.toLowerCase() === tx.expectedTopic?.toLowerCase())
    ) {
      results.push({ name: `tx:${label}`, status: 'fail', detail: 'Expected event topic not found in receipt logs.' });
      continue;
    }
    results.push({
      name: `tx:${label}`,
      status: 'pass',
      detail: `Receipt success with ${receipt.logs.length} logs. Public effects match the record.`,
    });
  }
  return { deployed: true, results };
}

function rpcReader(rpcUrl: string): ChainReader {
  async function rpc(method: string, params: unknown[]): Promise<any> {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const data: any = await response.json();
    if (data.error) throw new Error(`${method} failed: ${JSON.stringify(data.error)}`);
    return data.result;
  }
  return {
    getCode: (address) => rpc('eth_getCode', [address, 'latest']),
    getReceipt: async (hash) => {
      const receipt = await rpc('eth_getTransactionReceipt', [hash]);
      if (!receipt) return null;
      return {
        status: receipt.status,
        to: receipt.to,
        logs: receipt.logs.map((l: any) => ({ topics: l.topics })),
      };
    },
  };
}

async function main(): Promise<void> {
  const path = process.argv[2] ?? 'deployments.json';
  const deployments: Deployments = JSON.parse(readFileSync(path, 'utf8'));
  const hasContracts = Object.keys(deployments.loContracts ?? {}).length > 0;
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL;
  const reader = hasContracts && rpcUrl ? rpcReader(rpcUrl) : null;
  const { deployed, results } = await verifyDeployments(deployments, reader);
  if (!deployed) {
    console.log('Lo verify: nothing deployed yet.');
  }
  for (const result of results) {
    console.log(`${result.status.toUpperCase()} ${result.name}: ${result.detail}`);
  }
  const failed = results.some((r) => r.status === 'fail');
  if (failed) process.exit(1);
  console.log(
    deployed
      ? 'Lo verify: all recorded checks passed.'
      : 'Lo verify: pre-deployment state confirmed. Re-run after the approved deployment.',
  );
}

const isMain = process.argv[1]?.endsWith('verify.ts');
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
