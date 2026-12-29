// Verify CLI (M15). One command: npm run verify
// Checks deployed bytecode hashes against the repo build and the recorded
// transactions public effects in deployments.json. Read only, no keys.
// Before deployment it reports plainly that nothing is deployed yet and
// exits 0. It never hardcodes ok: every pass comes from a comparison.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    expectedLogAddress?: string;
  }>;
};

export type ChainReader = {
  getChainId?: () => Promise<number>;
  getCode(address: string): Promise<string>;
  getReceipt(hash: string): Promise<{
    status: string;
    to: string | null;
    logs: Array<{ topics: string[]; address?: string }>;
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
  auditorAccessDemoPayer: 'AuditorAccess',
  incomeProof: 'IncomeProof',
  periodTotals: 'PeriodTotals',
};

export function repoBuildCodeHash(contractKey: string, readFile = readFileSync): string | null {
  const name = CONTRACT_FILES[contractKey];
  if (!name) return null;
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const path = join(repoRoot, `artifacts/contracts/${name}.sol/${name}.json`);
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
  const names = Object.keys(contracts);
  const invalid = names.filter((n) => !/^0x[0-9a-fA-F]{40}$/.test(contracts[n]));
  if (invalid.length) {
    return {
      deployed: true,
      results: invalid.map((n) => ({
        name: `code:${n}`,
        status: 'fail' as const,
        detail: `Recorded address for ${n} is not a valid address: ${contracts[n]}. Not treating this as undeployed.`,
      })),
    };
  }
  if (!names.length) {
    return {
      deployed: false,
      results: [
        {
          name: 'deployment',
          status: 'skipped',
          detail:
            'Nothing deployed yet. deployments.json loContracts is empty, so there is no bytecode or transaction to verify. This is expected before Shay audits and approves the staged deployment: probe first, then full deploy with read-back, end to end, verify, required renounce.',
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
  if (deployments.chainId && reader.getChainId) {
    const liveChainId = await reader.getChainId();
    results.push({
      name: 'chain',
      status: liveChainId === deployments.chainId ? 'pass' : 'fail',
      detail: `RPC chain ${liveChainId}, deployments.json chain ${deployments.chainId}.`,
    });
  }
  for (const name of names) {
    const address = contracts[name];
    if (name === 'keeper' || name === 'issuer') {
      results.push({
        name: `role:${name}`,
        status: 'skipped',
        detail: `Recorded ${name} address ${address} is a role account, not a Lo contract.`,
      });
      continue;
    }
    const code = await reader.getCode(address);
    if (name === 'token') {
      results.push({
        name: 'code:token',
        status: code && code !== '0x' ? 'pass' : 'fail',
        detail:
          code && code !== '0x'
            ? `External confidential token at ${address} has code. It is Zama infrastructure, not a Lo deployment.`
            : `No code at external token address ${address}.`,
      });
      continue;
    }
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
  if (!(deployments.transactions ?? []).length) {
    results.push({
      name: 'transactions',
      status: 'fail',
      detail: 'Contracts are recorded but no transactions are recorded. Evidence is incomplete.',
    });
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
    if (tx.to && (!receipt.to || tx.to.toLowerCase() !== receipt.to.toLowerCase())) {
      results.push({ name: `tx:${label}`, status: 'fail', detail: `Receipt target ${receipt.to} does not match recorded ${tx.to}.` });
      continue;
    }
    if (
      tx.expectedTopic &&
      !receipt.logs.some(
        (l) =>
          l.topics[0]?.toLowerCase() === tx.expectedTopic?.toLowerCase() &&
          (!tx.expectedLogAddress ||
            (l as { address?: string }).address?.toLowerCase() === tx.expectedLogAddress.toLowerCase()),
      )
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
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`${method} failed with HTTP ${response.status}.`);
    const data: any = await response.json();
    if (data.error) throw new Error(`${method} failed: ${JSON.stringify(data.error)}`);
    return data.result;
  }
  return {
    getChainId: async () => Number(BigInt(await rpc('eth_chainId', []))),
    getCode: (address) => rpc('eth_getCode', [address, 'latest']),
    getReceipt: async (hash) => {
      const receipt = await rpc('eth_getTransactionReceipt', [hash]);
      if (!receipt) return null;
      return {
        status: receipt.status,
        to: receipt.to,
        logs: receipt.logs.map((l: any) => ({ topics: l.topics, address: l.address })),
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
