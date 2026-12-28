// Lo deploy script.
//
// Safety gate: this script refuses BSC testnet (chain 97) unless the
// environment flag LO_ALLOW_TESTNET_DEPLOY is set to the exact value
// shay-approved. That flag is for Shay to set himself after auditing the
// contracts, for the single planned deployment. The default run is a
// local dry run on the Hardhat network with the mock token, and it
// writes deployments.local.json only. It never touches deployments.json
// on a local chain and never sends a testnet transaction by default.
//
// One deploy rule: on BSC testnet the script refuses to start if
// deployments.json already records Lo contracts, and it rewrites
// deployments.json after every deployment and wiring step, so a failure
// mid run still leaves the addresses, code hashes and transaction
// hashes recorded instead of forcing a blind redeploy. Only this script
// writes deployments.json loContracts, codeHashes and transactions.
//
// Local dry run:  npm run deploy:local
// Future testnet: LO_ALLOW_TESTNET_DEPLOY=shay-approved npx hardhat run script/deploy.ts --network bscTestnet
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { keccak256 } from 'viem';

const C_USDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function envBigInt(name: string, fallback: string, min: bigint, max: bigint): bigint {
  const raw = process.env[name] ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  const value = BigInt(raw);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

async function main(): Promise<void> {
  // Refuse before touching any network configuration or credentials.
  if (
    process.argv.includes('bscTestnet') &&
    process.env.LO_ALLOW_TESTNET_DEPLOY !== 'shay-approved'
  ) {
    throw new Error(
      'Refusing to deploy to BSC testnet. Set LO_ALLOW_TESTNET_DEPLOY=shay-approved only after Shay audits and approves the single deployment.',
    );
  }
  // Validate every parameter before deploying anything.
  const multiplier = envBigInt('LO_MULTIPLIER', '2', 1n, 10n);
  const feeBps = envBigInt('LO_FEE_BPS', '500', 0n, 5000n);
  const advanceRateBps = envBigInt('LO_ADVANCE_RATE_BPS', '8000', 1n, 10000n);
  const ceiling = envBigInt('LO_CEILING', '5000000', 1n, 10n ** 15n);
  const keeper = process.env.LO_KEEPER_ADDRESS;
  if (keeper && !ADDRESS_RE.test(keeper)) throw new Error('LO_KEEPER_ADDRESS must be an address.');
  const issuer = process.env.LO_ISSUER_ADDRESS;
  if (issuer && !ADDRESS_RE.test(issuer)) throw new Error('LO_ISSUER_ADDRESS must be an address.');

  const connection: any = await network.create();
  const { fhevm, viem } = connection;
  const pc = await viem.getPublicClient();
  const chainId = await pc.getChainId();
  const [deployer] = await viem.getWalletClients();

  const isLocal = chainId === 31337;
  const isBscTestnet = chainId === 97;
  if (isBscTestnet && process.env.LO_ALLOW_TESTNET_DEPLOY !== 'shay-approved') {
    throw new Error(
      'Refusing to deploy to BSC testnet. Set LO_ALLOW_TESTNET_DEPLOY=shay-approved only after Shay audits and approves the single deployment.',
    );
  }
  if (!isLocal && !isBscTestnet) {
    throw new Error(`Refusing to deploy to unsupported chain ${chainId}. Lo is BSC testnet only.`);
  }

  const existing = existsSync('deployments.json')
    ? JSON.parse(readFileSync('deployments.json', 'utf8'))
    : {};
  if (isBscTestnet && Object.keys(existing.loContracts ?? {}).length > 0) {
    throw new Error(
      'deployments.json already records Lo contracts. Refusing a second deployment. ' +
        'If the first run failed partway, finish wiring by hand from the recorded addresses.',
    );
  }

  console.log(`Lo deploy ${isLocal ? 'dry run' : 'BSC TESTNET'}: chain ${chainId}, deployer ${deployer.account.address}`);

  const loContracts: Record<string, string> = {};
  const codeHashes: Record<string, string> = {};
  const transactions: Array<Record<string, string>> = [];

  function record(step: string): void {
    if (!isBscTestnet) return;
    const output = {
      ...existing,
      network: 'bscTestnet',
      chainId: 97,
      deployer: deployer.account.address,
      parameters: {
        multiplier: multiplier.toString(),
        feeBps: feeBps.toString(),
        advanceRateBps: advanceRateBps.toString(),
        ceilingMicroUnits: ceiling.toString(),
      },
      loContracts,
      codeHashes,
      transactions,
      note: `Recorded by script/deploy.ts after step: ${step}.`,
    };
    writeFileSync('deployments.json', `${JSON.stringify(output, null, 2)}\n`);
    console.log(`Recorded deployments.json after ${step}.`);
  }

  async function deploy(key: string, name: string, args: unknown[] = []): Promise<any> {
    const contract = await viem.deployContract(name, args);
    loContracts[key] = contract.address;
    const code = await pc.getCode({ address: contract.address });
    if (code && code !== '0x') codeHashes[key] = keccak256(code);
    const hash = contract.deploymentTransaction?.hash;
    if (hash) transactions.push({ label: `deploy:${key}`, hash });
    record(`deploy ${key}`);
    console.log(`${key}: ${contract.address}`);
    return contract;
  }

  async function wire(label: string, hashPromise: Promise<string>): Promise<void> {
    const hash = await hashPromise;
    transactions.push({ label, hash });
    record(label);
  }

  let tokenAddress: string;
  if (isLocal) {
    const usd = await viem.deployContract('MockUSD');
    const token = await viem.deployContract('MockConfidentialToken', [usd.address]);
    tokenAddress = token.address;
    loContracts.mockUSD = usd.address;
    loContracts.mockConfidentialToken = token.address;
    console.log('Local mock token deployed for dry run only. Testnet uses cUSDCMock, never the mock.');
  } else {
    tokenAddress = C_USDC_MOCK;
    loContracts.token = tokenAddress;
  }

  const registry = await deploy('credentialRegistry', 'CredentialRegistry');
  const policy = await deploy('spendPolicy', 'SpendPolicy');
  const router = await deploy('payrollRouter', 'PayrollRouter', [tokenAddress, registry.address, policy.address]);
  const pool = await deploy('advancePool', 'AdvancePool', [tokenAddress, multiplier, feeBps]);
  const factoring = await deploy('invoiceFactoring', 'InvoiceFactoring', [tokenAddress, advanceRateBps]);
  const periodTotals = await deploy('periodTotals', 'PeriodTotals');
  const incomeProof = await deploy('incomeProof', 'IncomeProof', [router.address]);
  const bids = await deploy('sealedBidJobs', 'SealedBidJobs');
  // One AuditorAccess per payer. This instance belongs to the deployer as
  // the demo payer. Real payers each get their own instance.
  const auditor = await deploy('auditorAccess', 'AuditorAccess', [deployer.account.address]);

  await wire('wire:registry-router', registry.write.setRouter([router.address]));
  await wire('wire:policy-router', policy.write.setRouter([router.address]));
  await wire('wire:pool-router', pool.write.setRouter([router.address]));
  await wire('wire:factoring-router', factoring.write.setRouter([router.address]));
  await wire('wire:period-router', periodTotals.write.setRouter([router.address]));
  await wire('wire:router-pool', router.write.setAdvancePool([pool.address]));
  await wire('wire:router-factoring', router.write.setInvoiceFactoring([factoring.address]));
  await wire('wire:router-period', router.write.setPeriodTotals([periodTotals.address]));
  await wire('wire:router-income-proof', router.write.setIncomeProof([incomeProof.address]));
  // Demo payer (the deployer) registers their AuditorAccess on each book
  // contract and opts in to keeper period close. Real payers do this for
  // their own AuditorAccess instance.
  await wire('wire:router-auditor', router.write.setAuditorAccess([auditor.address]));
  await wire('wire:policy-auditor', policy.write.setAuditorAccess([auditor.address]));
  await wire('wire:period-auditor', periodTotals.write.setAuditorAccess([auditor.address]));
  await wire('wire:period-keeper-opt-in', periodTotals.write.setKeeperCloseAllowed([true]));

  if (keeper) {
    await wire('wire:pool-keeper', pool.write.setKeeper([keeper]));
    await wire('wire:period-keeper', periodTotals.write.setKeeper([keeper]));
    loContracts.keeper = keeper;
    record('keeper recorded');
  }
  if (issuer) {
    await wire('wire:issuer', registry.write.setIssuer([issuer, true]));
    loContracts.issuer = issuer;
    record('issuer recorded');
  }

  const enc = await fhevm.helpers.encryptUint64({
    value: ceiling,
    contractAddress: pool.address,
    userAddress: deployer.account.address,
  });
  await wire('wire:pool-ceiling', pool.write.setCeiling([enc.externalEuint64, enc.inputProof]));
  console.log(`Advance ceiling set to ${ceiling} micro units (encrypted on chain).`);

  const output = {
    chainId,
    localDryRun: isLocal,
    deployer: deployer.account.address,
    parameters: {
      multiplier: multiplier.toString(),
      feeBps: feeBps.toString(),
      advanceRateBps: advanceRateBps.toString(),
      ceilingMicroUnits: ceiling.toString(),
    },
    loContracts,
    codeHashes,
    transactions,
    note: isLocal
      ? 'Local dry run only. Nothing deployed to any live network.'
      : 'BSC testnet deployment recorded by script/deploy.ts.',
  };
  console.log(JSON.stringify(output, null, 2));
  if (isLocal) {
    writeFileSync('deployments.local.json', `${JSON.stringify(output, null, 2)}\n`);
    console.log('Wrote deployments.local.json (gitignored). deployments.json untouched.');
  } else {
    record('complete');
  }
}

await main();
