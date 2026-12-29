// Lo staged probe script. Run this before the full deployment, after
// the contracts are frozen, to test the token and SDK behaviour every
// Lo payment depends on, for a few transactions instead of a redeploy.
//
// Safety gate: refuses BSC testnet (chain 97) unless Shay sets
// LO_ALLOW_TESTNET_PROBE=shay-approved himself, same pattern as the
// deploy script. A local run is a dry run: it prints the checklist and
// sends nothing. This script never deploys the Lo product contracts.
//
// Checklist, in order, each step recorded to the probe record file
// (probe-record.json, or LO_PROBE_RECORD_PATH) before the next starts.
// The script stops on the first failure or inconclusive step with a
// plain next step. Rerunning skips passed steps and retries the rest,
// reusing the recorded probe contract addresses.
//   1. Privy email sign-in creates a wallet (Shay confirms, script
//      records the wallet address and reads its balance)
//   2. Drip funds that wallet with tBNB (receipt or balance evidence)
//   3. @fhevm/sdk encryptValues input accepted by LoProbe.add
//   4. LoOperatorProbe, as operator, calls confidentialTransferFrom on
//      cUSDCMock and FHE.adds the returned handle
//   5. FHE.mulDiv in the AdvancePool fee settlement shape, encrypted
//      position times plaintext chunk over divisor 1e12, user
//      decrypted and compared with the expected value
//   6. Operator expiry boundary second, read at the exact second
//   7. User decrypt of the probe totals back to the amounts sent
//   8. AuditorAccess delegate, read back, revoke, read back
//
// Chain-only mode (Shay approved 2026-12-29): with
// LO_PROBE_CHAIN_ONLY=shay-approved the chain steps 3 to 8 run before
// the Privy app exists, steps 1 and 2 are recorded pending and never
// passed, and the holder is auto-funded with test cUSDCMock when it
// has no balance handle. Rerun without the flag once Privy exists;
// steps 1 and 2 remain required before the full deploy.
//
// Local dry run:  npx hardhat run script/probe.ts
// Future testnet: LO_ALLOW_TESTNET_PROBE=shay-approved npx hardhat run script/probe.ts --network bscTestnet
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { createPublicClient, http } from 'viem';
import { bscTestnet as viemBscTestnet, sepolia as viemSepolia } from 'viem/chains';
import {
  CONTRACT_SETTERS,
  assertReceiptSuccess,
  encryptUint64WithSdk,
  functionAbi,
  requireApproval,
} from './deploy-lib.ts';
import {
  PROBE_MULDIV_CHUNK,
  PROBE_MULDIV_DIVISOR,
  PROBE_MULDIV_POSITION,
  CHAIN_ONLY_PENDING_STEP_IDS,
  PROBE_FUND_AMOUNT,
  PROBE_STEPS,
  evaluateHolderGasPreflight,
  holderFundingNeeded,
  markChainOnlyPending,
  probeChainOnly,
  probeMulDivExpected,
  emptyProbeRecord,
  evaluateExpiryBoundary,
  nextProbeStep,
  normalizeClearValues,
  probeComplete,
  probeGate,
  recordProbeStep,
  type ProbeRecord,
} from './probe-lib.ts';
import { exitAfterMain, preferIpv4FirstDns } from './node-runtime.ts';

// Relayer calls from Node need IPv4-first DNS on this host class:
// the IPv6 route closed the socket mid request. See AUDIT finding 48.
preferIpv4FirstDns();

const C_USDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const USDC_MOCK = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_HANDLE = '0x0000000000000000000000000000000000000000000000000000000000000000';
const PROBE_ADD_AMOUNT = 12345n;

const TOKEN_ABI = [
  { type: 'function', name: 'isOperator', stateMutability: 'view', inputs: [{ name: 'holder', type: 'address' }, { name: 'spender', type: 'address' }], outputs: [{ name: '', type: 'bool' }] },
  { type: 'function', name: 'setOperator', stateMutability: 'nonpayable', inputs: [{ name: 'operator', type: 'address' }, { name: 'until', type: 'uint48' }], outputs: [] },
  { type: 'function', name: 'confidentialBalanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ name: '', type: 'bytes32' }] },
  { type: 'function', name: 'wrap', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ name: '', type: 'bytes32' }] },
] as const;

const UNDERLYING_ABI = [
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }] },
] as const;

const LO_PROBE_ABI = [
  { type: 'function', name: 'add', stateMutability: 'nonpayable', inputs: [{ name: 'input', type: 'bytes32' }, { name: 'inputProof', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'total', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bytes32' }] },
  { type: 'function', name: 'mulDivProbe', stateMutability: 'nonpayable', inputs: [{ name: 'positionInput', type: 'bytes32' }, { name: 'inputProof', type: 'bytes' }, { name: 'chunk', type: 'uint64' }], outputs: [] },
  { type: 'function', name: 'mulDivResultHandle', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bytes32' }] },
] as const;

const OPERATOR_PROBE_ABI = [
  { type: 'function', name: 'run', stateMutability: 'nonpayable', inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'amountInput', type: 'bytes32' }, { name: 'inputProof', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'lastTransferredHandle', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bytes32' }] },
  { type: 'function', name: 'probeTotalHandle', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bytes32' }] },
  { type: 'function', name: 'hasResult', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bool' }] },
] as const;

const AUDITOR_ABI = [
  { type: 'function', name: 'expiryOf', stateMutability: 'view', inputs: [{ name: 'accountant', type: 'address' }, { name: 'contractAddress', type: 'address' }], outputs: [{ name: '', type: 'uint64' }] },
] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const wantsBscTestnet = process.argv.includes('bscTestnet');
  const gate = probeGate({ wantsBscTestnet, env: process.env });
  if (gate.action === 'refuse') throw new Error(gate.reason);
  if (!wantsBscTestnet) {
    // Local dry run. Print the checklist and the refusal rule, send
    // nothing, write nothing.
    console.log(gate.reason);
    console.log('Staged probe checklist, in order:');
    PROBE_STEPS.forEach((step, index) => {
      console.log(`${index + 1}. ${step.id}: ${step.title}`);
      console.log(`   On failure: ${step.nextStepOnFailure}`);
    });
    console.log('Real probe: LO_ALLOW_TESTNET_PROBE=shay-approved npx hardhat run script/probe.ts --network bscTestnet');
    console.log('Chain-only probe (steps 3 to 8, Privy steps pending): LO_ALLOW_TESTNET_PROBE=shay-approved LO_PROBE_CHAIN_ONLY=shay-approved npx hardhat run script/probe.ts --network bscTestnet');
    return;
  }
  requireApproval(process.env, 'LO_ALLOW_TESTNET_PROBE', 'run the probe against BSC testnet');

  // Validate every input before any transaction.
  const privyWallet = process.env.LO_PROBE_PRIVY_WALLET_ADDRESS;
  if (privyWallet && !ADDRESS_RE.test(privyWallet)) {
    throw new Error('LO_PROBE_PRIVY_WALLET_ADDRESS must be an address.');
  }
  let recipient = process.env.LO_PROBE_RECIPIENT_ADDRESS ?? privyWallet;
  if (recipient && !ADDRESS_RE.test(recipient)) {
    throw new Error('LO_PROBE_RECIPIENT_ADDRESS must be an address.');
  }
  let delegate = process.env.LO_PROBE_DELEGATE_ADDRESS;
  if (delegate && !ADDRESS_RE.test(delegate)) {
    throw new Error('LO_PROBE_DELEGATE_ADDRESS must be an address.');
  }
  const dripTxHash = process.env.LO_PROBE_DRIP_TX_HASH;
  if (dripTxHash && !/^0x[0-9a-fA-F]{64}$/.test(dripTxHash)) {
    throw new Error('LO_PROBE_DRIP_TX_HASH must be a transaction hash.');
  }
  const probeAmountRaw = process.env.LO_PROBE_AMOUNT ?? '1000';
  if (!/^\d+$/.test(probeAmountRaw) || BigInt(probeAmountRaw) === 0n) {
    throw new Error('LO_PROBE_AMOUNT must be a positive integer of micro units.');
  }
  const probeAmount = BigInt(probeAmountRaw);
  const recordPath = process.env.LO_PROBE_RECORD_PATH ?? 'probe-record.json';
  const chainOnly = probeChainOnly(process.env);

  const connection: any = await network.create();
  const { viem } = connection;
  const pc = await viem.getPublicClient();
  const chainId = await pc.getChainId();
  const chainGate = probeGate({ wantsBscTestnet, chainId, env: process.env });
  if (chainGate.action !== 'run') throw new Error(chainGate.reason);
  const [holder] = await viem.getWalletClients();
  const holderAddress: string = holder.account.address;
  if (chainOnly) {
    // No Privy wallet yet: the operator transfer recipient defaults to
    // the holder itself and the delegate to the recipient when that is
    // a distinct address. Env values always win.
    recipient = recipient ?? holderAddress;
    if (!delegate && recipient.toLowerCase() !== holderAddress.toLowerCase()) {
      delegate = recipient;
    }
    const holderBalance = await pc.getBalance({ address: holderAddress });
    const preflight = evaluateHolderGasPreflight({ holderAddress, balanceWei: holderBalance });
    if (!preflight.ok) throw new Error(preflight.reason);
    console.log(`Chain-only probe mode. ${preflight.reason}`);
  }

  const record: ProbeRecord = existsSync(recordPath)
    ? JSON.parse(readFileSync(recordPath, 'utf8'))
    : emptyProbeRecord(chainId);
  record.chainId = chainId;
  record.holder = holderAddress;
  function save(stepId: string): void {
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`Recorded ${recordPath} after ${stepId}: ${record.steps[stepId]?.status ?? 'updated'}.`);
  }
  function fail(stepId: string, detail: string, data?: Record<string, string>): never {
    recordProbeStep(record, stepId, { status: 'failed', detail, data });
    save(stepId);
    const step = PROBE_STEPS.find((entry) => entry.id === stepId);
    throw new Error(`Probe step ${stepId} failed: ${detail}\nNext step: ${step?.nextStepOnFailure}`);
  }
  function pass(stepId: string, detail: string, extra: { transactions?: string[]; data?: Record<string, string> } = {}): void {
    recordProbeStep(record, stepId, { status: 'passed', detail, ...extra });
    save(stepId);
    console.log(`Probe step ${stepId} passed: ${detail}`);
  }
  function alreadyPassed(stepId: string): boolean {
    if (record.steps[stepId]?.status === 'passed') {
      console.log(`Probe step ${stepId}: already passed, skipped.`);
      return true;
    }
    return false;
  }

  async function waitSuccess(label: string, hash: string): Promise<any> {
    const receipt = await pc.waitForTransactionReceipt({ hash });
    assertReceiptSuccess(label, receipt);
    return receipt;
  }
  async function send(label: string, request: unknown): Promise<string> {
    const hash = await holder.writeContract(request);
    await waitSuccess(label, hash);
    return hash;
  }
  async function deployProbe(key: string, name: string, args: unknown[] = []): Promise<string> {
    if (record.contracts[key]) {
      const code = await pc.getCode({ address: record.contracts[key] });
      if (code && code !== '0x') {
        console.log(`${key}: ${record.contracts[key]} (already deployed, reused)`);
        return record.contracts[key];
      }
      throw new Error(`${key} was recorded at ${record.contracts[key]} but no code exists there. Refusing to probe blind.`);
    }
    const contract = await viem.deployContract(name, args);
    const hash = contract.deploymentTransaction?.hash;
    if (hash) await waitSuccess(`deploy:${key}`, hash);
    const code = await pc.getCode({ address: contract.address });
    if (!code || code === '0x') throw new Error(`deploy:${key}: no code at ${contract.address} after deployment.`);
    record.contracts[key] = contract.address;
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`${key}: ${contract.address}`);
    return contract.address;
  }

  // SDK client exactly as app/lib/fhe.ts builds it.
  async function fhevmClient(): Promise<any> {
    const [{ createFhevmClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig }, { bscTestnet, sepolia }] =
      await Promise.all([import('@fhevm/sdk/viem'), import('@fhevm/sdk/chains')]);
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
    // Chain 97 has no KMSGeneration contract, so key verification runs
    // against Sepolia, same relayer and gateway. See AUDIT finding 47.
    return createFhevmClient({
      publicClient: createPublicClient({
        chain: viemBscTestnet,
        transport: http(process.env.BSC_TESTNET_RPC_URL ?? undefined),
      }) as any,
      chain: bscTestnet,
      options: {
        keyVerification: {
          chain: sepolia,
          client: createPublicClient({
            chain: viemSepolia,
            transport: http(
              process.env.SEPOLIA_RPC_URL ??
                'https://ethereum-sepolia-rpc.publicnode.com',
            ),
          }),
        },
      },
    });
  }
  async function encryptFor(contractAddress: string, value: bigint) {
    const client = await fhevmClient();
    return encryptUint64WithSdk({ client, contractAddress, userAddress: holderAddress, value });
  }
  // User decrypt exactly as app/lib/fhe.ts userDecryptHandles.
  async function userDecrypt(contractAddress: string, handles: string[]) {
    const client: any = await fhevmClient();
    const transportKeyPair = await client.generateTransportKeyPair();
    const signedPermit = await client.signDecryptionPermit({
      contractAddresses: [contractAddress],
      startTimestamp: Math.floor(Date.now() / 1000),
      durationSeconds: 24 * 3600,
      signerAddress: holderAddress,
      signer: holder,
      transportKeyPair,
    });
    const values = await client.decryptValues({
      encryptedValues: handles,
      contractAddress,
      transportKeyPair,
      signedPermit,
    });
    // ClearValue objects to plain values, AUDIT finding 49.
    return normalizeClearValues(values as unknown[]);
  }

  console.log(`Lo staged probe: BSC TESTNET chain ${chainId}, holder ${holderAddress}, record ${recordPath}`);
  const pending = nextProbeStep(record, {
    skipStepIds: chainOnly ? CHAIN_ONLY_PENDING_STEP_IDS : [],
  });
  console.log(pending ? `Starting at step ${pending.id}.` : 'All probe steps already passed.');

  // 1. Privy sign-in wallet. The script cannot sign in for Shay, so this
  // step records his confirmation and reads the wallet balance.
  if (chainOnly) {
    for (const stepId of markChainOnlyPending(record)) save(stepId);
    console.log('Chain-only mode: Privy steps recorded pending, running chain steps 3 to 8.');
  }
  if (!chainOnly && !alreadyPassed('privy-sign-in-wallet')) {
    if (!privyWallet) {
      fail('privy-sign-in-wallet', 'LO_PROBE_PRIVY_WALLET_ADDRESS is not set, so no Privy wallet is recorded.');
    }
    if (process.env.LO_PROBE_PRIVY_CONFIRMED !== 'shay-approved') {
      fail(
        'privy-sign-in-wallet',
        'LO_PROBE_PRIVY_CONFIRMED is not shay-approved, so Privy email sign-in creating a wallet is not confirmed by Shay.',
      );
    }
    const balance = await pc.getBalance({ address: privyWallet });
    record.contracts.privyWallet = privyWallet as string;
    pass('privy-sign-in-wallet', `Shay confirmed Privy sign-in created wallet ${privyWallet}.`, {
      data: { privyWallet: privyWallet as string, balanceWei: balance.toString() },
    });
  }

  // 2. Drip. Evidence is the drip transaction receipt when given, else a
  // tBNB balance above zero on the Privy wallet.
  if (!chainOnly && !alreadyPassed('drip')) {
    const wallet = record.contracts.privyWallet ?? privyWallet;
    if (!wallet) fail('drip', 'No Privy wallet recorded, so the drip cannot be checked.');
    if (dripTxHash) {
      const receipt = await pc.getTransactionReceipt({ hash: dripTxHash }).catch(() => null);
      if (!receipt) fail('drip', `Drip transaction ${dripTxHash} has no receipt on chain 97.`);
      assertReceiptSuccess('drip', receipt);
      const tx = await pc.getTransaction({ hash: dripTxHash });
      if (!tx.to || tx.to.toLowerCase() !== (wallet as string).toLowerCase()) {
        fail('drip', `Drip transaction went to ${tx.to ?? 'no address'}, not the Privy wallet ${wallet}.`);
      }
      pass('drip', `Drip transaction ${dripTxHash} confirmed to the Privy wallet.`, {
        transactions: [dripTxHash],
        data: { valueWei: tx.value.toString() },
      });
    } else {
      const balance = await pc.getBalance({ address: wallet });
      if (balance === 0n) {
        fail('drip', `Privy wallet ${wallet} has zero tBNB balance and no drip transaction hash was given.`);
      }
      pass('drip', `Privy wallet holds ${balance} wei of tBNB.`, {
        data: { balanceWei: balance.toString() },
      });
    }
  }

  // 3. encryptValues accepted by LoProbe.add.
  const loProbe = await deployProbe('loProbe', 'LoProbe');
  if (!alreadyPassed('encrypt-values-accepted')) {
    try {
      const enc = await encryptFor(loProbe, PROBE_ADD_AMOUNT);
      const { request } = await pc.simulateContract({
        address: loProbe,
        abi: LO_PROBE_ABI,
        functionName: 'add',
        args: [enc.externalEuint64, enc.inputProof],
        account: holderAddress,
      });
      const hash = await send('probe:lo-probe-add', request);
      const totalHandle = await pc.readContract({
        address: loProbe, abi: LO_PROBE_ABI, functionName: 'total',
      });
      if (!totalHandle || totalHandle === ZERO_HANDLE) {
        fail('encrypt-values-accepted', 'LoProbe total handle is still the zero handle after add.');
      }
      const previous = BigInt(record.steps['encrypt-values-accepted']?.data?.expectedTotal ?? '0');
      pass('encrypt-values-accepted', 'encryptValues input was accepted and LoProbe total handle is set.', {
        transactions: [hash],
        data: {
          amount: PROBE_ADD_AMOUNT.toString(),
          expectedTotal: (previous + PROBE_ADD_AMOUNT).toString(),
          totalHandle: String(totalHandle),
        },
      });
    } catch (error) {
      if (record.steps['encrypt-values-accepted']?.status === 'failed') throw error;
      fail('encrypt-values-accepted', error instanceof Error ? error.message : String(error));
    }
  }

  // 4. Operator handle usable. The holder grants the probe contract
  // operator rights, then the probe moves an encrypted amount and
  // FHE.adds the returned transferred handle.
  const operatorProbe = await deployProbe('loOperatorProbe', 'LoOperatorProbe', [C_USDC_MOCK]);
  if (!alreadyPassed('operator-handle-usable')) {
    if (!recipient) {
      fail('operator-handle-usable', 'No recipient address. Set LO_PROBE_RECIPIENT_ADDRESS or the Privy wallet address.');
    }
    const transactions: string[] = [];
    let balanceHandle = await pc.readContract({
      address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'confidentialBalanceOf', args: [holderAddress],
    });
    const fundedNow = holderFundingNeeded(balanceHandle ? String(balanceHandle) : null);
    if (fundedNow) {
      // Test money, no value: mint USDCMock (permissionless), approve
      // the wrapper and wrap the probe fund amount from the holder
      // wallet, each receipt confirmed and recorded below.
      console.log(`Holder has no cUSDCMock balance handle. Funding with ${PROBE_FUND_AMOUNT} micro units of test money.`);
      for (const [label, address, abi, functionName, args] of [
        ['probe:fund-mint', USDC_MOCK, UNDERLYING_ABI, 'mint', [holderAddress, PROBE_FUND_AMOUNT]],
        ['probe:fund-approve', USDC_MOCK, UNDERLYING_ABI, 'approve', [C_USDC_MOCK, PROBE_FUND_AMOUNT]],
        ['probe:fund-wrap', C_USDC_MOCK, TOKEN_ABI, 'wrap', [holderAddress, PROBE_FUND_AMOUNT]],
      ] as const) {
        const { request } = await pc.simulateContract({
          address, abi, functionName, args, account: holderAddress,
        });
        transactions.push(await send(label, request));
      }
      balanceHandle = await pc.readContract({
        address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'confidentialBalanceOf', args: [holderAddress],
      });
    }
    if (!balanceHandle || balanceHandle === ZERO_HANDLE) {
      fail(
        'operator-handle-usable',
        `Holder ${holderAddress} has no cUSDCMock balance handle even after test funding, so there is nothing to transfer.`,
      );
    }
    const block = await pc.getBlock();
    const until = Number(block.timestamp) + 3600;
    const isOperator = await pc.readContract({
      address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'isOperator', args: [holderAddress, operatorProbe],
    });
    if (!isOperator) {
      const { request } = await pc.simulateContract({
        address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'setOperator',
        args: [operatorProbe, until], account: holderAddress,
      });
      transactions.push(await send('probe:set-operator', request));
    }
    try {
      const enc = await encryptFor(operatorProbe, probeAmount);
      const { request } = await pc.simulateContract({
        address: operatorProbe, abi: OPERATOR_PROBE_ABI, functionName: 'run',
        args: [holderAddress, recipient, enc.externalEuint64, enc.inputProof],
        account: holderAddress,
      });
      transactions.push(await send('probe:operator-run', request));
    } catch (error) {
      fail(
        'operator-handle-usable',
        `Operator transfer or FHE.add on the returned handle failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const transferredHandle = await pc.readContract({
      address: operatorProbe, abi: OPERATOR_PROBE_ABI, functionName: 'lastTransferredHandle',
    });
    const totalHandle = await pc.readContract({
      address: operatorProbe, abi: OPERATOR_PROBE_ABI, functionName: 'probeTotalHandle',
    });
    if (!transferredHandle || transferredHandle === ZERO_HANDLE || !totalHandle || totalHandle === ZERO_HANDLE) {
      fail('operator-handle-usable', 'Operator probe handles are still zero after the transfer.');
    }
    const previous = BigInt(record.steps['operator-handle-usable']?.data?.expectedTotal ?? '0');
    pass(
      'operator-handle-usable',
      'confidentialTransferFrom returned a handle the operator could FHE.add in the same transaction.',
      {
        transactions,
        data: {
          amount: probeAmount.toString(),
          expectedTotal: (previous + probeAmount).toString(),
          transferredHandle: String(transferredHandle),
          probeTotalHandle: String(totalHandle),
          recipient: recipient as string,
          fundAmount: fundedNow ? PROBE_FUND_AMOUNT.toString() : '0',
        },
      },
    );
  }

  // 5. FHE.mulDiv in the AdvancePool fee settlement shape. Encrypt the
  // position, run mulDivProbe with the plaintext chunk and the divisor
  // 1e12 hardcoded in LoProbe, then user decrypt the stored result
  // handle and compare with the expected value computed here. This
  // step does its own decrypt check; the user-decrypt step below still
  // covers both probe totals.
  if (!alreadyPassed('fhe-muldiv')) {
    try {
      const expected = probeMulDivExpected();
      if (expected === 0n || (PROBE_MULDIV_POSITION * PROBE_MULDIV_CHUNK) % PROBE_MULDIV_DIVISOR !== 0n) {
        fail('fhe-muldiv', 'Probe mulDiv values do not give an exact nonzero expected result. Fix script/probe-lib.ts values.');
      }
      const enc = await encryptFor(loProbe, PROBE_MULDIV_POSITION);
      const { request } = await pc.simulateContract({
        address: loProbe,
        abi: LO_PROBE_ABI,
        functionName: 'mulDivProbe',
        args: [enc.externalEuint64, enc.inputProof, PROBE_MULDIV_CHUNK],
        account: holderAddress,
      });
      const hash = await send('probe:muldiv', request);
      const resultHandle = await pc.readContract({
        address: loProbe, abi: LO_PROBE_ABI, functionName: 'mulDivResultHandle',
      });
      if (!resultHandle || resultHandle === ZERO_HANDLE) {
        fail('fhe-muldiv', 'LoProbe mulDiv result handle is still the zero handle after mulDivProbe.');
      }
      const [decrypted] = await userDecrypt(loProbe, [String(resultHandle)]);
      if (BigInt(String(decrypted)) !== expected) {
        fail(
          'fhe-muldiv',
          `mulDiv result decrypted to ${String(decrypted)}, expected ${expected} ` +
            `from position ${PROBE_MULDIV_POSITION} times chunk ${PROBE_MULDIV_CHUNK} over divisor ${PROBE_MULDIV_DIVISOR}.`,
        );
      }
      pass(
        'fhe-muldiv',
        'FHE.mulDiv with encrypted position, plaintext chunk and divisor 1e12 user decrypted to the expected value.',
        {
          transactions: [hash],
          data: {
            position: PROBE_MULDIV_POSITION.toString(),
            chunk: PROBE_MULDIV_CHUNK.toString(),
            divisor: PROBE_MULDIV_DIVISOR.toString(),
            expected: expected.toString(),
            decrypted: String(decrypted),
            resultHandle: String(resultHandle),
          },
        },
      );
    } catch (error) {
      if (record.steps['fhe-muldiv']?.status === 'failed') throw error;
      fail('fhe-muldiv', error instanceof Error ? error.message : String(error));
    }
  }

  // 6. Operator expiry boundary second. Set a short expiry, then read
  // isOperator in the first block at or after it. Only a block landing
  // exactly on the expiry second proves the boundary; anything else is
  // recorded inconclusive and the script stops for a rerun.
  if (!alreadyPassed('operator-expiry-boundary')) {
    const block = await pc.getBlock();
    const until = Number(block.timestamp) + 75;
    const { request } = await pc.simulateContract({
      address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'setOperator',
      args: [operatorProbe, until], account: holderAddress,
    });
    const hash = await send('probe:set-operator-short-expiry', request);
    console.log(`Operator expiry set to ${until}. Waiting for a block at that second.`);
    let observed: { timestamp: number; isOperator: boolean } | null = null;
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const latest = await pc.getBlock();
      const timestamp = Number(latest.timestamp);
      if (timestamp >= until) {
        const isOperator = await pc.readContract({
          address: C_USDC_MOCK, abi: TOKEN_ABI, functionName: 'isOperator',
          args: [holderAddress, operatorProbe],
          blockNumber: latest.number,
        });
        observed = { timestamp, isOperator: Boolean(isOperator) };
        break;
      }
      await sleep(2000);
    }
    if (!observed) {
      recordProbeStep(record, 'operator-expiry-boundary', {
        status: 'inconclusive',
        detail: `No block at or after expiry ${until} was observed within the wait window.`,
        transactions: [hash],
        data: { until: String(until) },
      });
      save('operator-expiry-boundary');
      throw new Error('Probe step operator-expiry-boundary is inconclusive: the boundary block was not observed.\nNext step: rerun the probe to retry with a fresh short expiry.');
    }
    const evaluation = evaluateExpiryBoundary({
      until,
      observedBlockTimestamp: observed.timestamp,
      isOperator: observed.isOperator,
    });
    recordProbeStep(record, 'operator-expiry-boundary', {
      status: evaluation.status,
      detail: evaluation.detail,
      transactions: [hash],
      data: {
        until: String(until),
        observedBlockTimestamp: String(observed.timestamp),
        isOperatorAtObservedBlock: String(observed.isOperator),
      },
    });
    save('operator-expiry-boundary');
    if (evaluation.status !== 'passed') {
      const step = PROBE_STEPS.find((entry) => entry.id === 'operator-expiry-boundary');
      throw new Error(
        `Probe step operator-expiry-boundary ${evaluation.status}: ${evaluation.detail}\nNext step: ${step?.nextStepOnFailure}`,
      );
    }
    console.log(`Probe step operator-expiry-boundary passed: ${evaluation.detail}`);
  }

  // 7. User decrypt both probe totals back to the amounts sent.
  if (!alreadyPassed('user-decrypt')) {
    try {
      const loTotalHandle = await pc.readContract({
        address: loProbe, abi: LO_PROBE_ABI, functionName: 'total',
      });
      const [loTotal] = await userDecrypt(loProbe, [String(loTotalHandle)]);
      const expectedLo = record.steps['encrypt-values-accepted']?.data?.expectedTotal;
      if (expectedLo && BigInt(String(loTotal)) !== BigInt(expectedLo)) {
        fail('user-decrypt', `LoProbe total decrypted to ${String(loTotal)}, expected ${expectedLo}.`);
      }
      const operatorTotalHandle = await pc.readContract({
        address: operatorProbe, abi: OPERATOR_PROBE_ABI, functionName: 'probeTotalHandle',
      });
      const [operatorTotal] = await userDecrypt(operatorProbe, [String(operatorTotalHandle)]);
      const expectedOperator = record.steps['operator-handle-usable']?.data?.expectedTotal;
      if (expectedOperator && BigInt(String(operatorTotal)) !== BigInt(expectedOperator)) {
        fail(
          'user-decrypt',
          `Operator probe total decrypted to ${String(operatorTotal)}, expected ${expectedOperator}. ` +
            'A smaller value means the transfer clamped, most likely a holder balance below the probe amount.',
        );
      }
      pass('user-decrypt', 'Both probe totals user decrypted to the amounts sent.', {
        data: { loProbeTotal: String(loTotal), operatorProbeTotal: String(operatorTotal) },
      });
    } catch (error) {
      if (record.steps['user-decrypt']?.status === 'failed') throw error;
      fail('user-decrypt', error instanceof Error ? error.message : String(error));
    }
  }

  // 8. Delegate then revoke on a probe AuditorAccess owned by the
  // holder. This instance is a probe only and is never renounced.
  if (!alreadyPassed('delegate-and-revoke')) {
    if (!delegate) {
      fail('delegate-and-revoke', 'LO_PROBE_DELEGATE_ADDRESS is not set.');
    }
    if ((delegate as string).toLowerCase() === holderAddress.toLowerCase()) {
      fail('delegate-and-revoke', 'Delegate address must differ from the holder address.');
    }
    const auditor = await deployProbe('probeAuditorAccess', 'AuditorAccess', [holderAddress]);
    const block = await pc.getBlock();
    const expiry = Number(block.timestamp) + 3600;
    const transactions: string[] = [];
    const delegateCall = await pc.simulateContract({
      address: auditor,
      abi: functionAbi(CONTRACT_SETTERS.auditorAccess.delegate),
      functionName: CONTRACT_SETTERS.auditorAccess.delegate,
      args: [delegate, loProbe, BigInt(expiry)],
      account: holderAddress,
    });
    transactions.push(await send('probe:delegate', delegateCall.request));
    const expiryAfterDelegate = await pc.readContract({
      address: auditor, abi: AUDITOR_ABI, functionName: 'expiryOf', args: [delegate, loProbe],
    });
    if (BigInt(String(expiryAfterDelegate)) !== BigInt(expiry)) {
      fail('delegate-and-revoke', `expiryOf after delegate read ${String(expiryAfterDelegate)}, expected ${expiry}.`);
    }
    // The ACL allows one delegate or revoke per block per tuple, so wait
    // for a later block before revoking.
    const delegateBlock = (await pc.getBlock()).number;
    while ((await pc.getBlock()).number <= delegateBlock) await sleep(2000);
    const revokeCall = await pc.simulateContract({
      address: auditor,
      abi: functionAbi(CONTRACT_SETTERS.auditorAccess.revoke),
      functionName: CONTRACT_SETTERS.auditorAccess.revoke,
      args: [delegate, loProbe],
      account: holderAddress,
    });
    transactions.push(await send('probe:revoke', revokeCall.request));
    const expiryAfterRevoke = await pc.readContract({
      address: auditor, abi: AUDITOR_ABI, functionName: 'expiryOf', args: [delegate, loProbe],
    });
    if (BigInt(String(expiryAfterRevoke)) !== 0n) {
      fail('delegate-and-revoke', `expiryOf after revoke read ${String(expiryAfterRevoke)}, expected 0.`);
    }
    pass('delegate-and-revoke', 'Delegate set the expiry, revoke cleared it, both read back on chain.', {
      transactions,
      data: { delegate: delegate as string, contextContract: loProbe, expiry: String(expiry) },
    });
  }

  if (!probeComplete(record)) {
    const chainStep = nextProbeStep(record, {
      skipStepIds: chainOnly ? CHAIN_ONLY_PENDING_STEP_IDS : [],
    });
    if (chainOnly && chainStep === null) {
      console.log('Chain-only probe complete: chain steps 3 to 8 passed and are recorded.');
      console.log(
        'Privy steps 1 and 2 stay pending, never passed. Rerun without LO_PROBE_CHAIN_ONLY ' +
          'once the Privy app exists. They remain required before the full deploy.',
      );
      return;
    }
    const step = nextProbeStep(record);
    throw new Error(`Probe stopped before completion. Next step: ${step?.id}. ${step?.nextStepOnFailure}`);
  }
  console.log('Staged probe complete. Every checklist step passed and is recorded in the probe record file.');
  console.log('Next step: full deploy stage with Shay approval, then end to end run, then the required renounce stage.');
}

await exitAfterMain(main);
