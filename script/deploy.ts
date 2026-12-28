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
// Local dry run:  npm run deploy:local
// Future testnet: LO_ALLOW_TESTNET_DEPLOY=shay-approved npx hardhat run script/deploy.ts --network bscTestnet
import { writeFileSync } from 'node:fs';
import { network } from 'hardhat';

const C_USDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';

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

  console.log(`Lo deploy dry run: chain ${chainId}, deployer ${deployer.account.address}, local=${isLocal}`);

  let tokenAddress: string;
  const addresses: Record<string, string> = {};
  if (isLocal) {
    const usd = await viem.deployContract('MockUSD');
    const token = await viem.deployContract('MockConfidentialToken', [usd.address]);
    tokenAddress = token.address;
    addresses.mockUSD = usd.address;
    addresses.mockConfidentialToken = token.address;
    console.log('Local mock token deployed for dry run only. Testnet uses cUSDCMock, never the mock.');
  } else {
    tokenAddress = C_USDC_MOCK;
  }
  addresses.token = tokenAddress;

  const multiplier = BigInt(process.env.LO_MULTIPLIER ?? '2');
  const feeBps = BigInt(process.env.LO_FEE_BPS ?? '500');
  const advanceRateBps = BigInt(process.env.LO_ADVANCE_RATE_BPS ?? '8000');
  const ceiling = BigInt(process.env.LO_CEILING ?? '5000000');

  const registry = await viem.deployContract('CredentialRegistry');
  const policy = await viem.deployContract('SpendPolicy');
  const router = await viem.deployContract('PayrollRouter', [tokenAddress, registry.address, policy.address]);
  const pool = await viem.deployContract('AdvancePool', [tokenAddress, multiplier, feeBps]);
  const factoring = await viem.deployContract('InvoiceFactoring', [tokenAddress, advanceRateBps]);
  const periodTotals = await viem.deployContract('PeriodTotals');
  const incomeProof = await viem.deployContract('IncomeProof', [router.address]);
  const bids = await viem.deployContract('SealedBidJobs');
  // One AuditorAccess per payer. This instance belongs to the deployer as
  // the demo payer. Real payers each get their own instance.
  const auditor = await viem.deployContract('AuditorAccess', [deployer.account.address]);

  addresses.credentialRegistry = registry.address;
  addresses.spendPolicy = policy.address;
  addresses.payrollRouter = router.address;
  addresses.advancePool = pool.address;
  addresses.invoiceFactoring = factoring.address;
  addresses.periodTotals = periodTotals.address;
  addresses.incomeProof = incomeProof.address;
  addresses.sealedBidJobs = bids.address;
  addresses.auditorAccessDemoPayer = auditor.address;

  await policy.write.setRouter([router.address]);
  await pool.write.setRouter([router.address]);
  await factoring.write.setRouter([router.address]);
  await periodTotals.write.setRouter([router.address]);
  await router.write.setAdvancePool([pool.address]);
  await router.write.setInvoiceFactoring([factoring.address]);
  await router.write.setPeriodTotals([periodTotals.address]);
  await router.write.setIncomeProof([incomeProof.address]);

  const keeper = process.env.LO_KEEPER_ADDRESS;
  if (keeper) {
    await pool.write.setKeeper([keeper]);
    await periodTotals.write.setKeeper([keeper]);
    addresses.keeper = keeper;
  }

  try {
    const enc = await fhevm.helpers.encryptUint64({
      value: ceiling,
      contractAddress: pool.address,
      userAddress: deployer.account.address,
    });
    await pool.write.setCeiling([enc.externalEuint64, enc.inputProof]);
    console.log(`Advance ceiling set to ${ceiling} micro units (encrypted on chain).`);
  } catch (error) {
    console.log('Ceiling not set by script. Owner must call AdvancePool.setCeiling before advances can pass.');
    console.log(String(error).slice(0, 300));
  }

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
    addresses,
    note: isLocal
      ? 'Local dry run only. Nothing deployed to any live network.'
      : 'BSC testnet deployment. Record transaction hashes in deployments.json evidence.',
  };
  console.log(JSON.stringify(output, null, 2));
  if (isLocal) {
    writeFileSync('deployments.local.json', `${JSON.stringify(output, null, 2)}\n`);
    console.log('Wrote deployments.local.json (gitignored). deployments.json untouched.');
  }
}

await main();
