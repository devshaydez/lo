// Lo deploy script, staged.
//
// Safety gates: this script refuses BSC testnet (chain 97) unless Shay
// sets the exact approval flag himself. The deploy stage needs
// LO_ALLOW_TESTNET_DEPLOY=shay-approved. The renounce stage needs its
// own flag, LO_ALLOW_TESTNET_RENOUNCE=shay-approved, plus
// LO_E2E_PASSED=shay-approved after the end to end run. The default run
// is a local dry run on the Hardhat network with the mock token, and it
// writes deployments.local.json only. It never touches deployments.json
// on a local chain and never sends a testnet transaction by default.
//
// Staged sequence, in order, no step skipped:
//   probe (script/probe.ts) -> deploy -> wire hooks -> set keeper and
//   issuer -> set encrypted ceilings -> wiring read-back check -> end to
//   end run -> renounce ownership on the system contracts.
// Renounce is a required final stage, not an optional extra. Until it
// runs the owner is trusted: the owner can rewire hook contracts and
// thereby see later running totals. AuditorAccess is never renounced,
// the script hard refuses it with no override flag.
//
// Ceiling encryption on BSC testnet uses @fhevm/sdk encryptValues
// exactly as app/lib/fhe.ts does. The Hardhat plugin encryption helpers
// throw on chain 97 and are used only inside the local mock branch,
// behind a chain id check.
//
// Every transaction waits for its receipt and asserts success before
// the step is recorded. deployments.json is rewritten after every step
// on testnet, so a mid-run failure resumes from the recorded state and
// skips completed steps. A second full deploy after a completed deploy
// stage is refused. All setter and getter names live in
// script/deploy-lib.ts, including the assumed InvoiceFactoring ceiling
// setter and PayrollRouter keeper setter from the contracts workstream.
//
// Local dry run:  npm run deploy:local
// Future testnet deploy stage:
//   LO_ALLOW_TESTNET_DEPLOY=shay-approved npx hardhat run script/deploy.ts --network bscTestnet
// Future testnet renounce stage, after the end to end run:
//   LO_DEPLOY_STAGE=renounce LO_ALLOW_TESTNET_RENOUNCE=shay-approved LO_E2E_PASSED=shay-approved npx hardhat run script/deploy.ts --network bscTestnet
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { createPublicClient, getContractAddress, http, keccak256 } from 'viem';
import { bscTestnet as viemBscTestnet } from 'viem/chains';
import {
  CONTRACT_GETTERS,
  CONTRACT_SETTERS,
  SYSTEM_CONTRACT_KEYS,
  assertReceiptSuccess,
  assertRenounceAllowed,
  classifyExisting,
  emptyDeployState,
  encryptUint64WithSdk,
  evaluateReadback,
  functionAbi,
  hasApproval,
  isStepDone,
  planRenounce,
  recordStep,
  recordTransaction,
  requireApproval,
  validateResumeParameters,
  type DeployState,
  type ReadbackCheck,
} from './deploy-lib.ts';

const C_USDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

// Contract artifact names per recorded key. Assumed setters from the
// contracts workstream are checked against these artifacts before any
// testnet transaction: if the merged contracts do not carry them, the
// script refuses before deploying instead of failing mid-run.
const ARTIFACT_NAMES: Record<string, string> = {
  credentialRegistry: 'CredentialRegistry',
  spendPolicy: 'SpendPolicy',
  payrollRouter: 'PayrollRouter',
  advancePool: 'AdvancePool',
  invoiceFactoring: 'InvoiceFactoring',
  periodTotals: 'PeriodTotals',
  incomeProof: 'IncomeProof',
  sealedBidJobs: 'SealedBidJobs',
  auditorAccess: 'AuditorAccess',
  mockUSD: 'MockUSD',
  mockConfidentialToken: 'MockConfidentialToken',
};

function envBigInt(name: string, fallback: string, min: bigint, max: bigint): bigint {
  const raw = process.env[name] ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  const value = BigInt(raw);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return value;
}

function artifactFor(key: string): { abi: unknown[]; bytecode: string } {
  const name = ARTIFACT_NAMES[key];
  const path = `artifacts/contracts/${name}.sol/${name}.json`;
  const mockPath = `artifacts/contracts/mocks/${name}.sol/${name}.json`;
  const file = existsSync(path) ? path : mockPath;
  if (!existsSync(file)) {
    throw new Error(`Compiled artifact for ${name} not found. Run npm run compile first.`);
  }
  const artifact = JSON.parse(readFileSync(file, 'utf8'));
  return { abi: artifact.abi, bytecode: artifact.bytecode };
}

function artifactHasFunction(key: string, functionName: string): boolean {
  try {
    return artifactFor(key).abi.some(
      (entry: any) => entry.type === 'function' && entry.name === functionName,
    );
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const stage = process.env.LO_DEPLOY_STAGE ?? 'deploy';
  if (stage !== 'deploy' && stage !== 'renounce') {
    throw new Error(`LO_DEPLOY_STAGE must be deploy or renounce, got "${stage}".`);
  }
  const wantsBscTestnet = process.argv.includes('bscTestnet');
  // Refuse before touching any network configuration or credentials.
  if (wantsBscTestnet && stage === 'deploy') {
    requireApproval(process.env, 'LO_ALLOW_TESTNET_DEPLOY', 'deploy to BSC testnet');
  }
  if (wantsBscTestnet && stage === 'renounce') {
    requireApproval(process.env, 'LO_ALLOW_TESTNET_RENOUNCE', 'renounce ownership on BSC testnet');
    requireApproval(process.env, 'LO_E2E_PASSED', 'renounce before the end to end run is confirmed passed');
  }

  // Validate every parameter before deploying anything.
  const multiplier = envBigInt('LO_MULTIPLIER', '2', 1n, 10n);
  const feeBps = envBigInt('LO_FEE_BPS', '500', 0n, 5000n);
  const advanceRateBps = envBigInt('LO_ADVANCE_RATE_BPS', '8000', 1n, 10000n);
  const ceiling = envBigInt('LO_CEILING', '5000000', 1n, 10n ** 15n);
  const invoiceCeiling = envBigInt('LO_INVOICE_CEILING', ceiling.toString(), 1n, 10n ** 15n);
  const keeper = process.env.LO_KEEPER_ADDRESS;
  if (keeper && !ADDRESS_RE.test(keeper)) throw new Error('LO_KEEPER_ADDRESS must be an address.');
  const issuer = process.env.LO_ISSUER_ADDRESS;
  if (issuer && !ADDRESS_RE.test(issuer)) throw new Error('LO_ISSUER_ADDRESS must be an address.');
  // Keeper and issuer are set before renounce and frozen by it, so the
  // testnet deploy stage refuses to start without both.
  if (wantsBscTestnet && stage === 'deploy' && (!keeper || !issuer)) {
    throw new Error(
      'Refusing to deploy to BSC testnet without LO_KEEPER_ADDRESS and LO_ISSUER_ADDRESS. ' +
        'Both are set during wiring and frozen by the renounce stage, so they must be decided before the single deploy.',
    );
  }

  // Assumed ABI preflight, before any transaction. On testnet a missing
  // assumed setter refuses the run. Locally it is recorded as skipped so
  // the dry run stays honest about what the current contracts carry.
  const assumedSetters: Array<{ key: string; functionName: string; label: string }> = [
    {
      key: 'invoiceFactoring',
      functionName: CONTRACT_SETTERS.invoiceFactoring.setCeiling,
      label: 'InvoiceFactoring encrypted ceiling setter',
    },
    {
      key: 'payrollRouter',
      functionName: CONTRACT_SETTERS.payrollRouter.setKeeper,
      label: 'PayrollRouter keeper registration setter',
    },
  ];
  const missingAssumed = assumedSetters.filter(
    (entry) => !artifactHasFunction(entry.key, entry.functionName),
  );
  if (wantsBscTestnet && missingAssumed.length > 0) {
    throw new Error(
      'Refusing to deploy: the compiled contracts are missing assumed setters from the contracts workstream: ' +
        missingAssumed.map((entry) => `${entry.label} (${entry.functionName})`).join(', ') +
        '. Merge the contracts workstream, recompile, then run the deploy stage.',
    );
  }

  const connection: any = await network.create();
  const { fhevm, viem } = connection;
  const pc = await viem.getPublicClient();
  const chainId = await pc.getChainId();
  const [deployer] = await viem.getWalletClients();
  const deployerAddress: string = deployer.account.address;

  const isLocal = chainId === 31337;
  const isBscTestnet = chainId === 97;
  if (isBscTestnet && stage === 'deploy') {
    requireApproval(process.env, 'LO_ALLOW_TESTNET_DEPLOY', 'deploy to BSC testnet');
  }
  if (isBscTestnet && stage === 'renounce') {
    requireApproval(process.env, 'LO_ALLOW_TESTNET_RENOUNCE', 'renounce ownership on BSC testnet');
    requireApproval(process.env, 'LO_E2E_PASSED', 'renounce before the end to end run is confirmed passed');
  }
  if (!isLocal && !isBscTestnet) {
    throw new Error(`Refusing to deploy to unsupported chain ${chainId}. Lo is BSC testnet only.`);
  }
  if (isLocal && stage === 'renounce') {
    throw new Error(
      'The local dry run rehearses the full staged sequence including renounce in one run. ' +
        'Run npm run deploy:local without LO_DEPLOY_STAGE.',
    );
  }

  const existing = isBscTestnet && existsSync('deployments.json')
    ? JSON.parse(readFileSync('deployments.json', 'utf8'))
    : {};
  let loContracts: Record<string, string> = {};
  let codeHashes: Record<string, string> = {};
  let transactions: Array<{ label: string; hash: string }> = [];
  let state: DeployState = emptyDeployState();

  if (isBscTestnet) {
    const classified = classifyExisting(existing, stage);
    console.log(`Deploy state: ${classified.action}. ${classified.reason}`);
    if (classified.action === 'refuse') throw new Error(classified.reason);
    if (classified.action !== 'fresh') {
      loContracts = { ...(existing.loContracts ?? {}) };
      codeHashes = { ...(existing.codeHashes ?? {}) };
      transactions = [...(existing.transactions ?? [])];
      state = existing.deployState;
      if (existing.deployer && existing.deployer.toLowerCase() !== deployerAddress.toLowerCase()) {
        throw new Error(
          `deployments.json was recorded by deployer ${existing.deployer} but this run uses ${deployerAddress}. ` +
            'Refusing to resume with a different wallet.',
        );
      }
      const parameterFailures = validateResumeParameters(existing.parameters, {
        multiplier: multiplier.toString(),
        feeBps: feeBps.toString(),
        advanceRateBps: advanceRateBps.toString(),
        ceilingMicroUnits: ceiling.toString(),
        invoiceCeilingMicroUnits: invoiceCeiling.toString(),
        ...(keeper ? { keeper } : {}),
        ...(issuer ? { issuer } : {}),
      });
      if (parameterFailures.length > 0) {
        throw new Error(`Refusing to resume with changed parameters:\n- ${parameterFailures.join('\n- ')}`);
      }
    }
  }

  console.log(
    `Lo deploy ${isLocal ? 'dry run' : 'BSC TESTNET'} stage ${stage}: chain ${chainId}, deployer ${deployerAddress}`,
  );
  if (isLocal && missingAssumed.length > 0) {
    console.log(
      'Local dry run note: compiled contracts do not yet carry ' +
        missingAssumed.map((entry) => `${entry.label} (${entry.functionName})`).join(', ') +
        '. Those steps are recorded as skipped locally and are required on testnet.',
    );
  }

  function record(step: string): void {
    const output = {
      ...(isBscTestnet ? existing : {}),
      network: isBscTestnet ? 'bscTestnet' : 'hardhat-local',
      chainId,
      deployer: deployerAddress,
      parameters: {
        ...(isBscTestnet ? (existing.parameters ?? {}) : {}),
        multiplier: multiplier.toString(),
        feeBps: feeBps.toString(),
        advanceRateBps: advanceRateBps.toString(),
        ceilingMicroUnits: ceiling.toString(),
        invoiceCeilingMicroUnits: invoiceCeiling.toString(),
        ...(keeper ? { keeper } : {}),
        ...(issuer ? { issuer } : {}),
      },
      loContracts,
      codeHashes,
      transactions,
      deployState: state,
      note: isLocal
        ? 'Local dry run only. Nothing deployed to any live network.'
        : `Recorded by script/deploy.ts after step: ${step}.`,
    };
    if (isBscTestnet) {
      writeFileSync('deployments.json', `${JSON.stringify(output, null, 2)}\n`);
      console.log(`Recorded deployments.json after ${step}.`);
    } else {
      writeFileSync('deployments.local.json', `${JSON.stringify(output, null, 2)}\n`);
    }
  }

  async function waitSuccess(label: string, hash: string): Promise<any> {
    const receipt = await pc.waitForTransactionReceipt({ hash });
    assertReceiptSuccess(label, receipt);
    return receipt;
  }

  // Deploy with the address predicted and recorded before sending, so a
  // crash between send and receipt still resumes onto the same contract
  // instead of deploying a second copy.
  async function deploy(key: string, args: unknown[] = []): Promise<string> {
    const label = `deploy:${key}`;
    if (isStepDone(state, label) && loContracts[key]) {
      const code = await pc.getCode({ address: loContracts[key] });
      if (!code || code === '0x') {
        throw new Error(`${label} was recorded complete at ${loContracts[key]} but no code exists there. Refusing to resume blind.`);
      }
      console.log(`${key}: ${loContracts[key]} (already deployed, skipped)`);
      return loContracts[key];
    }
    if (state.pendingDeploy?.key === key) {
      const pending = state.pendingDeploy;
      const code = await pc.getCode({ address: pending.address });
      if (code && code !== '0x') {
        loContracts[key] = pending.address;
        codeHashes[key] = keccak256(code);
        if (pending.hash) recordTransaction(transactions, label, pending.hash);
        recordStep(state, label);
        state.pendingDeploy = null;
        record(`${label} adopted after resume`);
        console.log(`${key}: ${pending.address} (adopted from pending deploy record)`);
        return pending.address;
      }
      if (pending.hash) {
        const receipt = await waitSuccess(label, pending.hash);
        const address = receipt.contractAddress ?? pending.address;
        loContracts[key] = address;
        const deployedCode = await pc.getCode({ address });
        if (deployedCode && deployedCode !== '0x') codeHashes[key] = keccak256(deployedCode);
        recordTransaction(transactions, label, pending.hash);
        recordStep(state, label);
        state.pendingDeploy = null;
        record(`${label} confirmed after resume`);
        console.log(`${key}: ${address} (confirmed from pending deploy record)`);
        return address;
      }
      // Pending record with no hash and no code: the send never landed.
      // Fall through and deploy fresh with a new prediction.
      state.pendingDeploy = null;
    }
    const artifact = artifactFor(key);
    const nonce = await pc.getTransactionCount({ address: deployerAddress, blockTag: 'pending' });
    const predicted = getContractAddress({ from: deployerAddress as `0x${string}`, nonce: BigInt(nonce) });
    state.pendingDeploy = { key, address: predicted, nonce };
    record(`pending ${label}`);
    const hash = await deployer.deployContract({
      abi: artifact.abi,
      bytecode: artifact.bytecode,
      args,
      account: deployer.account,
      chain: pc.chain,
    });
    state.pendingDeploy = { key, address: predicted, nonce, hash };
    record(`sent ${label}`);
    const receipt = await waitSuccess(label, hash);
    const address: string = receipt.contractAddress ?? predicted;
    if (address.toLowerCase() !== predicted.toLowerCase()) {
      throw new Error(`${label}: receipt contract address ${address} does not match predicted ${predicted}. Refusing to record a mismatch.`);
    }
    const code = await pc.getCode({ address });
    if (!code || code === '0x') throw new Error(`${label}: no code at ${address} after a successful receipt.`);
    loContracts[key] = address;
    codeHashes[key] = keccak256(code);
    recordTransaction(transactions, label, hash);
    recordStep(state, label);
    state.pendingDeploy = null;
    record(label);
    console.log(`${key}: ${address}`);
    return address;
  }

  // One wiring transaction: simulate, send, wait for the receipt, assert
  // success, then record. Completed steps are skipped on resume.
  async function wire(
    label: string,
    key: string,
    functionName: string,
    args: unknown[],
    options: { assumed?: boolean } = {},
  ): Promise<void> {
    if (isStepDone(state, label)) {
      console.log(`${label}: already done, skipped`);
      return;
    }
    if (options.assumed && !artifactHasFunction(key, functionName)) {
      if (!isLocal) {
        throw new Error(
          `${label}: ${ARTIFACT_NAMES[key]} does not carry ${functionName}. ` +
            'Merge the contracts workstream and recompile before deploying.',
        );
      }
      state.skippedLocalAbi = [...(state.skippedLocalAbi ?? []), label];
      recordStep(state, label);
      record(`${label} skipped locally, setter not in compiled contracts yet`);
      console.log(`${label}: skipped locally, ${functionName} not in compiled contracts yet`);
      return;
    }
    const address = loContracts[key];
    if (!address) throw new Error(`${label}: no recorded address for ${key}.`);
    const { request } = await pc.simulateContract({
      address,
      abi: functionAbi(functionName),
      functionName,
      args,
      account: deployerAddress,
    });
    const hash = await deployer.writeContract(request);
    await waitSuccess(label, hash);
    recordTransaction(transactions, label, hash);
    recordStep(state, label);
    record(label);
    console.log(`${label}: confirmed ${hash}`);
  }

  async function readValue(
    key: string,
    functionName: string,
    args: unknown[] = [],
  ): Promise<string | undefined> {
    const address = loContracts[key];
    if (!address) return undefined;
    try {
      const value = await pc.readContract({
        address,
        abi: functionAbi(functionName),
        functionName,
        args,
      });
      return String(value);
    } catch {
      return undefined;
    }
  }

  // Ceiling encryption. Testnet uses @fhevm/sdk encryptValues exactly as
  // app/lib/fhe.ts. The Hardhat plugin helpers throw on chain 97 and run
  // only in the local mock branch behind this chain id check.
  async function encryptCeiling(contractAddress: string, value: bigint) {
    if (isLocal) {
      if (chainId !== 31337) throw new Error('Local encryption helpers refused on a non-local chain.');
      const enc = await fhevm.helpers.encryptUint64({
        value,
        contractAddress,
        userAddress: deployerAddress,
      });
      return { externalEuint64: enc.externalEuint64, inputProof: enc.inputProof };
    }
    const [{ createFhevmClient }, { bscTestnet }] = await Promise.all([
      import('@fhevm/sdk/viem'),
      import('@fhevm/sdk/chains'),
    ]);
    const client: any = createFhevmClient({
      publicClient: createPublicClient({
        chain: viemBscTestnet,
        transport: http(process.env.BSC_TESTNET_RPC_URL ?? undefined),
      }) as any,
      chain: bscTestnet,
    });
    return encryptUint64WithSdk({ client, contractAddress, userAddress: deployerAddress, value });
  }

  async function setCeilingStep(label: string, key: string, value: bigint): Promise<void> {
    if (isStepDone(state, label)) {
      console.log(`${label}: already done, skipped`);
      return;
    }
    const functionName =
      key === 'advancePool'
        ? CONTRACT_SETTERS.advancePool.setCeiling
        : CONTRACT_SETTERS.invoiceFactoring.setCeiling;
    if (!artifactHasFunction(key, functionName)) {
      // Reuse the wire path so the local skip and testnet refusal match.
      await wire(label, key, functionName, ['0x', '0x'], { assumed: true });
      return;
    }
    const enc = await encryptCeiling(loContracts[key], value);
    await wire(label, key, functionName, [enc.externalEuint64, enc.inputProof]);
    console.log(`${label}: ceiling set to ${value} micro units, encrypted on chain.`);
  }

  // Final read-back wiring check. Every hook setter, keeper, issuer and
  // ceiling flag that is readable is checked before anything else runs.
  // Returns the plain failure list; empty means the wiring is verified.
  async function readbackWiring(): Promise<{ failures: string[]; warnings: string[] }> {
    const addr = (key: string) => loContracts[key] ?? '';
    const checks: ReadbackCheck[] = [];
    const addressCheck = async (
      label: string,
      key: string,
      getter: string,
      expected: string,
      step?: string,
      args: unknown[] = [],
    ) => {
      checks.push({
        label,
        step,
        expected,
        actual: await readValue(key, getter, args),
        kind: 'address',
      });
    };
    await addressCheck('credentialRegistry.router', 'credentialRegistry', CONTRACT_GETTERS.router, addr('payrollRouter'), 'wire:registry-router');
    await addressCheck('spendPolicy.router', 'spendPolicy', CONTRACT_GETTERS.router, addr('payrollRouter'), 'wire:policy-router');
    await addressCheck('advancePool.router', 'advancePool', CONTRACT_GETTERS.router, addr('payrollRouter'), 'wire:pool-router');
    await addressCheck('invoiceFactoring.router', 'invoiceFactoring', CONTRACT_GETTERS.router, addr('payrollRouter'), 'wire:factoring-router');
    await addressCheck('periodTotals.router', 'periodTotals', CONTRACT_GETTERS.router, addr('payrollRouter'), 'wire:period-router');
    await addressCheck('incomeProof.router', 'incomeProof', CONTRACT_GETTERS.router, addr('payrollRouter'));
    await addressCheck('payrollRouter.registry', 'payrollRouter', CONTRACT_GETTERS.registry, addr('credentialRegistry'));
    await addressCheck('payrollRouter.policy', 'payrollRouter', CONTRACT_GETTERS.policy, addr('spendPolicy'));
    await addressCheck('payrollRouter.advancePool', 'payrollRouter', CONTRACT_GETTERS.advancePool, addr('advancePool'), 'wire:router-pool');
    await addressCheck('payrollRouter.invoiceFactoring', 'payrollRouter', CONTRACT_GETTERS.invoiceFactoring, addr('invoiceFactoring'), 'wire:router-factoring');
    await addressCheck('payrollRouter.periodTotals', 'payrollRouter', CONTRACT_GETTERS.periodTotals, addr('periodTotals'), 'wire:router-period');
    await addressCheck('payrollRouter.incomeProof', 'payrollRouter', CONTRACT_GETTERS.incomeProof, addr('incomeProof'), 'wire:router-income-proof');
    await addressCheck('payrollRouter.token', 'payrollRouter', CONTRACT_GETTERS.token, addr('token'));
    await addressCheck('advancePool.token', 'advancePool', CONTRACT_GETTERS.token, addr('token'));
    await addressCheck('invoiceFactoring.token', 'invoiceFactoring', CONTRACT_GETTERS.token, addr('token'));
    await addressCheck('payrollRouter.auditorAccessOf(deployer)', 'payrollRouter', CONTRACT_GETTERS.auditorAccessOf, addr('auditorAccess'), 'wire:router-auditor', [deployerAddress]);
    await addressCheck('spendPolicy.auditorAccessOf(deployer)', 'spendPolicy', CONTRACT_GETTERS.auditorAccessOf, addr('auditorAccess'), 'wire:policy-auditor', [deployerAddress]);
    await addressCheck('periodTotals.auditorAccessOf(deployer)', 'periodTotals', CONTRACT_GETTERS.auditorAccessOf, addr('auditorAccess'), 'wire:period-auditor', [deployerAddress]);
    checks.push({
      label: 'periodTotals.keeperCloseAllowed(deployer)',
      step: 'wire:period-keeper-opt-in',
      expected: 'true',
      actual: await readValue('periodTotals', CONTRACT_GETTERS.keeperCloseAllowed, [deployerAddress]),
      kind: 'bool',
    });
    const effectiveKeeper = keeper ?? existing.parameters?.keeper ?? loContracts.keeper;
    const effectiveIssuer = issuer ?? existing.parameters?.issuer ?? loContracts.issuer;
    if (effectiveKeeper) {
      await addressCheck('advancePool.keeper', 'advancePool', CONTRACT_GETTERS.keeper, effectiveKeeper, 'wire:pool-keeper');
      await addressCheck('periodTotals.keeper', 'periodTotals', CONTRACT_GETTERS.keeper, effectiveKeeper, 'wire:period-keeper');
      if (artifactHasFunction('payrollRouter', CONTRACT_GETTERS.keeper)) {
        await addressCheck('payrollRouter.keeper', 'payrollRouter', CONTRACT_GETTERS.keeper, effectiveKeeper, 'wire:router-keeper');
      } else {
        checks.push({
          label: 'payrollRouter.keeper',
          expected: effectiveKeeper,
          actual: undefined,
          kind: 'optional-bool',
        });
      }
    }
    if (effectiveIssuer) {
      checks.push({
        label: 'credentialRegistry.isIssuer(issuer)',
        step: 'wire:issuer',
        expected: 'true',
        actual: await readValue('credentialRegistry', CONTRACT_GETTERS.isIssuer, [effectiveIssuer]),
        kind: 'bool',
      });
    }
    for (const [key, label] of [
      ['advancePool', 'advancePool ceiling'],
      ['invoiceFactoring', 'invoiceFactoring ceiling'],
    ] as const) {
      const step = key === 'advancePool' ? 'wire:pool-ceiling' : 'wire:invoice-ceiling';
      const locallySkipped = isLocal && (state.skippedLocalAbi ?? []).includes(step);
      checks.push({
        label: `${label} handle set`,
        step: locallySkipped ? undefined : step,
        expected: 'nonzero handle',
        actual: locallySkipped ? undefined : await readValue(key, CONTRACT_GETTERS.ceilingHandle),
        kind: locallySkipped ? 'optional-bool' : 'nonzero-handle',
      });
      // Ceiling set flag, checked when the compiled contracts carry it.
      // When it is absent the recorded setCeiling transaction is the
      // evidence and the check warns instead of failing.
      const flagReadable = artifactHasFunction(key, CONTRACT_GETTERS.ceilingSet);
      checks.push({
        label: `${label} ceilingSet flag`,
        step: flagReadable && !locallySkipped ? step : undefined,
        expected: 'true',
        actual: flagReadable && !locallySkipped
          ? await readValue(key, CONTRACT_GETTERS.ceilingSet)
          : undefined,
        kind: flagReadable && !locallySkipped ? 'bool' : 'optional-bool',
      });
    }
    const result = evaluateReadback(checks);
    state.readback = {
      status: result.failures.length === 0 ? 'passed' : 'failed',
      failures: result.failures,
      warnings: result.warnings,
    };
    if (result.failures.length > 0) {
      // Unmark the wire steps behind failed checks so a resumed run
      // re-sends those setters instead of skipping past bad wiring.
      state.completedSteps = state.completedSteps.filter(
        (step) => !result.failedSteps.includes(step),
      );
    }
    record('wiring read-back check');
    for (const warning of result.warnings) console.log(`Read-back warning: ${warning}`);
    return result;
  }

  async function renounceStage(): Promise<void> {
    // Verify the wiring again before anything is frozen.
    const wiring = await readbackWiring();
    if (wiring.failures.length > 0) {
      throw new Error(
        'Refusing to renounce: the wiring read-back failed:\n- ' +
          wiring.failures.join('\n- ') +
          '\nFix the wiring first. Nothing was renounced.',
      );
    }
    state.stage = 'renouncing';
    state.renounce = state.renounce ?? { status: 'in-progress', renounced: [], auditorAccess: 'never-renounce' };
    state.renounce.status = 'in-progress';
    record('renounce stage started');

    const owners: Record<string, string | undefined> = {};
    for (const key of SYSTEM_CONTRACT_KEYS) {
      owners[key] = await readValue(key, CONTRACT_GETTERS.owner);
    }
    const plan = planRenounce(loContracts, owners, deployerAddress);
    if (plan.failures.length > 0) {
      throw new Error(`Refusing to renounce:\n- ${plan.failures.join('\n- ')}`);
    }
    for (const key of plan.alreadyRenounced) {
      if (!state.renounce.renounced.includes(key)) state.renounce.renounced.push(key);
      recordStep(state, `renounce:${key}`);
      console.log(`renounce:${key}: owner already zero, skipped`);
    }
    record('renounce plan recorded');
    for (const key of plan.toRenounce) {
      assertRenounceAllowed(key);
      await wire(`renounce:${key}`, key, CONTRACT_SETTERS.renounceOwnership, []);
      const ownerAfter = await readValue(key, CONTRACT_GETTERS.owner);
      if (!ownerAfter || ownerAfter.toLowerCase() !== '0x0000000000000000000000000000000000000000') {
        throw new Error(`renounce:${key}: owner read back as ${ownerAfter ?? 'unreadable'} after renouncing. Stopping.`);
      }
      if (!state.renounce.renounced.includes(key)) state.renounce.renounced.push(key);
      record(`renounce:${key} verified`);
      console.log(`renounce:${key}: ownership renounced and verified`);
    }
    // AuditorAccess is never renounced and is never in the plan above:
    // planRenounce only walks SYSTEM_CONTRACT_KEYS, and
    // assertRenounceAllowed hard refuses the auditorAccess key. The
    // caller reads its owner back and proves it still belongs to its
    // payer.
  }

  if (stage === 'renounce') {
    // Keeper and issuer must already be recorded: renouncing freezes
    // them, and the read-back inside renounceStage checks the values.
    const recordedKeeper = existing.parameters?.keeper ?? loContracts.keeper;
    const recordedIssuer = existing.parameters?.issuer ?? loContracts.issuer;
    if (!recordedKeeper || !recordedIssuer) {
      throw new Error(
        'Refusing to renounce: no keeper or issuer is recorded in deployments.json. ' +
          'Set keeper and issuer during the deploy stage first, because renouncing freezes both.',
      );
    }
    await renounceStage();
    const auditorOwner = await readValue('auditorAccess', CONTRACT_GETTERS.owner);
    if (!auditorOwner || auditorOwner.toLowerCase() !== deployerAddress.toLowerCase()) {
      throw new Error(
        `AuditorAccess owner read back as ${auditorOwner ?? 'unreadable'}, expected the payer ${deployerAddress}. ` +
          'AuditorAccess must never be renounced. Stopping for a manual check.',
      );
    }
    state.stage = 'complete';
    state.e2e = { status: 'passed-confirmed-by-shay', note: 'LO_E2E_PASSED was set for the renounce stage.' };
    if (state.renounce) state.renounce.status = 'complete';
    record('complete');
    console.log('Renounce stage complete. System contract ownership is frozen. AuditorAccess ownership stays with its payer.');
    console.log(JSON.stringify({ loContracts, deployState: state }, null, 2));
    return;
  }

  // Deploy stage.
  let tokenAddress: string;
  if (isLocal) {
    const usd = await deploy('mockUSD');
    tokenAddress = await deploy('mockConfidentialToken', [usd]);
    console.log('Local mock token deployed for dry run only. Testnet uses cUSDCMock, never the mock.');
  } else {
    tokenAddress = C_USDC_MOCK;
  }
  loContracts.token = tokenAddress;
  record('token recorded');

  await deploy('credentialRegistry');
  await deploy('spendPolicy');
  await deploy('payrollRouter', [tokenAddress, loContracts.credentialRegistry, loContracts.spendPolicy]);
  await deploy('advancePool', [tokenAddress, multiplier, feeBps]);
  await deploy('invoiceFactoring', [tokenAddress, advanceRateBps]);
  await deploy('periodTotals');
  await deploy('incomeProof', [loContracts.payrollRouter]);
  await deploy('sealedBidJobs');
  // One AuditorAccess per payer. This instance belongs to the deployer as
  // the demo payer. Real payers each get their own instance.
  await deploy('auditorAccess', [deployerAddress]);

  // Wire hooks.
  await wire('wire:registry-router', 'credentialRegistry', CONTRACT_SETTERS.credentialRegistry.setRouter, [loContracts.payrollRouter]);
  await wire('wire:policy-router', 'spendPolicy', CONTRACT_SETTERS.spendPolicy.setRouter, [loContracts.payrollRouter]);
  await wire('wire:pool-router', 'advancePool', CONTRACT_SETTERS.advancePool.setRouter, [loContracts.payrollRouter]);
  await wire('wire:factoring-router', 'invoiceFactoring', CONTRACT_SETTERS.invoiceFactoring.setRouter, [loContracts.payrollRouter]);
  await wire('wire:period-router', 'periodTotals', CONTRACT_SETTERS.periodTotals.setRouter, [loContracts.payrollRouter]);
  await wire('wire:router-pool', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setAdvancePool, [loContracts.advancePool]);
  await wire('wire:router-factoring', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setInvoiceFactoring, [loContracts.invoiceFactoring]);
  await wire('wire:router-period', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setPeriodTotals, [loContracts.periodTotals]);
  await wire('wire:router-income-proof', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setIncomeProof, [loContracts.incomeProof]);
  // Demo payer (the deployer) registers their AuditorAccess on each book
  // contract and opts in to keeper period close. Real payers do this for
  // their own AuditorAccess instance.
  await wire('wire:router-auditor', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setAuditorAccess, [loContracts.auditorAccess]);
  await wire('wire:policy-auditor', 'spendPolicy', CONTRACT_SETTERS.spendPolicy.setAuditorAccess, [loContracts.auditorAccess]);
  await wire('wire:period-auditor', 'periodTotals', CONTRACT_SETTERS.periodTotals.setAuditorAccess, [loContracts.auditorAccess]);
  await wire('wire:period-keeper-opt-in', 'periodTotals', CONTRACT_SETTERS.periodTotals.setKeeperCloseAllowed, [true]);

  // Set keeper and issuer before the read-back and long before renounce.
  if (keeper) {
    await wire('wire:pool-keeper', 'advancePool', CONTRACT_SETTERS.advancePool.setKeeper, [keeper]);
    await wire('wire:period-keeper', 'periodTotals', CONTRACT_SETTERS.periodTotals.setKeeper, [keeper]);
    await wire('wire:router-keeper', 'payrollRouter', CONTRACT_SETTERS.payrollRouter.setKeeper, [keeper], { assumed: true });
    loContracts.keeper = keeper;
    record('keeper recorded');
  }
  if (issuer) {
    await wire('wire:issuer', 'credentialRegistry', CONTRACT_SETTERS.credentialRegistry.setIssuer, [issuer, true]);
    loContracts.issuer = issuer;
    record('issuer recorded');
  }

  // Encrypted ceilings, pool and invoice, each bound to its contract.
  await setCeilingStep('wire:pool-ceiling', 'advancePool', ceiling);
  await setCeilingStep('wire:invoice-ceiling', 'invoiceFactoring', invoiceCeiling);

  // Verify the wiring by reading it back before anything else runs.
  const wiring = await readbackWiring();
  if (wiring.failures.length > 0) {
    throw new Error(
      'Wiring read-back check failed:\n- ' +
        wiring.failures.join('\n- ') +
        '\nThe failed wire steps were unmarked, so rerunning the deploy stage re-sends those setters and rechecks.',
    );
  }
  console.log('Wiring read-back check passed.');

  if (isLocal) {
    // Local rehearsal of the remaining stages: end to end placeholder,
    // then the required renounce, so the renounce code path is exercised
    // locally before it ever runs on testnet.
    state.e2e = { status: 'local-placeholder', note: 'Local dry run only. No end to end run happened.' };
    record('local end to end placeholder');
    await renounceStage();
    const auditorOwner = await readValue('auditorAccess', CONTRACT_GETTERS.owner);
    if (!auditorOwner || auditorOwner.toLowerCase() !== deployerAddress.toLowerCase()) {
      throw new Error('Local rehearsal: AuditorAccess owner changed. It must never be renounced.');
    }
    state.stage = 'complete-local-rehearsal';
    if (state.renounce) state.renounce.status = 'complete-local-rehearsal';
    record('local rehearsal complete');
    console.log('Local dry run complete: deploy, wiring, read-back and renounce rehearsal passed.');
    console.log('Wrote deployments.local.json (gitignored). deployments.json untouched.');
    console.log(JSON.stringify({ loContracts, codeHashes, transactions, deployState: state }, null, 2));
    return;
  }

  // Testnet deploy stage ends here. The end to end run and the required
  // renounce stage follow, gated by Shay approval flags.
  state.stage = 'deploy-complete-awaiting-e2e-and-renounce';
  state.e2e = {
    status: 'pending',
    note:
      'Run the end to end checks next. Then Shay sets LO_E2E_PASSED=shay-approved and ' +
      'LO_ALLOW_TESTNET_RENOUNCE=shay-approved and runs LO_DEPLOY_STAGE=renounce. ' +
      'Until renounce runs the owner is trusted and can rewire hooks.',
  };
  record('deploy stage complete');
  console.log('Deploy stage complete and wiring verified.');
  console.log('Next steps, in order: commit deployments.json, run verify, run the end to end checks, then run the renounce stage with Shay approval. Renounce is required, not optional.');
  if (!hasApproval(process.env, 'LO_E2E_PASSED')) {
    console.log('End to end run is still pending, so ownership is not renounced yet.');
  }
  console.log(JSON.stringify({ loContracts, codeHashes, transactions, deployState: state }, null, 2));
}

await main();
