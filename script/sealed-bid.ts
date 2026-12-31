// Lo sealed bid live proof on BSC testnet.
//
// Shay approved this run 2026-12-31: prove SealedBidJobs live before
// renounce. Gate: refuses chain 97 without
// LO_ALLOW_TESTNET_SEALED_BID=shay-approved, same pattern as probe,
// deploy and e2e. Without the flag it prints the checklist only.
//
// Flow against deployed SealedBidJobs in deployments.json:
// payer (deployer) posts a job with encrypted reserve ceiling 5,000
// test USDT, winner bidder (e2e contractor) bids 3,200, loser bidder
// (e2e contractor2) bids 6,500 over the ceiling. After the deadline
// anyone evaluates, award makes only the winning bidder handle
// publicly decryptable, finalizeAward verifies the KMS proof.
// Evidence: payer cannot decrypt either bid handle, loser cannot
// decrypt the best quote, payer decrypts best quote 3,200, winner
// decrypts best quote after finalize, winner address public,
// losing quote never decrypts for anyone but the loser.
//
// Resumable: sealed-bid-record.json (gitignored) records each step
// and transaction hash before receipt wait. Passed steps skip.
// Role keys come from ~/.lo-keys.env and ~/.lo-e2e-keys.env, mode
// 600, outside the repo. Addresses only in the record.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, decodeEventLog, http, parseAbi } from 'viem';
import { bscTestnet as viemBscTestnet, sepolia as viemSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { assertReceiptSuccess, hasApproval, requireApproval } from './deploy-lib.ts';
import { normalizeClearValues } from './probe-lib.ts';
import { exitAfterMain, preferIpv4FirstDns } from './node-runtime.ts';

preferIpv4FirstDns();

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BSC_RPC = 'https://bsc-testnet-rpc.publicnode.com';
const DEFAULT_SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const U = (whole: number): bigint => BigInt(whole) * 1_000_000n;
const CEILING = U(5_000);
const WINNER_BID = U(3_200);
const LOSER_BID = U(6_500);
const DEADLINE_SECONDS = 420;

const abi = parseAbi([
  'function postJob(bytes32 reserveCeilingInput, uint64 deadline, bytes inputProof) returns (uint256)',
  'function submitBid(uint256 jobId, bytes32 quoteInput, bytes inputProof)',
  'function evaluate(uint256 jobId)',
  'function award(uint256 jobId)',
  'function finalizeAward(uint256 jobId, bytes abiEncodedCleartexts, bytes decryptionProof)',
  'function jobInfo(uint256 jobId) view returns (address payer, uint64 deadline, uint8 status, uint256 bidCount, address winner)',
  'function nextJobId() view returns (uint256)',
  'function ceilingHandle(uint256 jobId) view returns (bytes32)',
  'function bidHandle(uint256 jobId, address bidder) view returns (bytes32)',
  'function bestQuoteHandle(uint256 jobId) view returns (bytes32)',
  'function bestBidderHandle(uint256 jobId) view returns (bytes32)',
  'event JobPosted(uint256 indexed jobId, address indexed payer)',
  'event BidSubmitted(uint256 indexed jobId, address indexed bidder)',
  'event JobEvaluated(uint256 indexed jobId)',
  'event JobAwarding(uint256 indexed jobId)',
  'event JobAwarded(uint256 indexed jobId, address indexed winner)',
]);

const STEPS = [
  'preflight-and-gas',
  'post-job',
  'submit-bids',
  'bid-privacy-before-evaluate',
  'evaluate',
  'award',
  'finalize-award',
  'winner-loser-decrypt-evidence',
] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').slice(0, 1000);
}

async function main(): Promise<void> {
  if (!hasApproval(process.env, 'LO_ALLOW_TESTNET_SEALED_BID')) {
    console.log('Lo sealed bid live proof checklist. Nothing was sent.');
    for (const step of STEPS) console.log(`- ${step}`);
    console.log('Gate: set LO_ALLOW_TESTNET_SEALED_BID=shay-approved to run on BSC testnet.');
    return;
  }
  requireApproval(process.env, 'LO_ALLOW_TESTNET_SEALED_BID', 'run the sealed bid proof on BSC testnet');

  const deployments = JSON.parse(readFileSync(join(REPO_ROOT, 'deployments.json'), 'utf8'));
  const contract: string = deployments.loContracts?.sealedBidJobs ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(contract) || deployments.chainId !== 97) {
    throw new Error('deployments.json sealedBidJobs missing or chainId not 97. Refusing.');
  }
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL ?? DEFAULT_BSC_RPC;
  const pc: any = createPublicClient({ chain: viemBscTestnet, transport: http(rpcUrl) });
  if ((await pc.getChainId()) !== 97) throw new Error('RPC is not BSC testnet 97. Refusing.');

  function envKey(names: string[]): string {
    for (const name of names) {
      const value = process.env[name]?.trim();
      if (value) return value.startsWith('0x') ? value : `0x${value}`;
    }
    throw new Error(`None of ${names.join(', ')} set. Source the keys files first.`);
  }
  function e2eKey(role: string): string {
    const path = join(homedir(), '.lo-e2e-keys.env');
    const parsed: Record<string, string> = {};
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const match = line.match(/^([A-Z0-9_]+)=(.+)$/);
      if (match) parsed[match[1]] = match[2].trim();
    }
    const key = parsed[`LO_E2E_${role}_PRIVATE_KEY`];
    if (!key) throw new Error(`No LO_E2E_${role}_PRIVATE_KEY in ~/.lo-e2e-keys.env.`);
    return key.startsWith('0x') ? key : `0x${key}`;
  }
  function walletFromKey(key: string): any {
    return createWalletClient({
      account: privateKeyToAccount(key as `0x${string}`),
      chain: viemBscTestnet,
      transport: http(rpcUrl),
    });
  }
  const payer = walletFromKey(envKey(['DEPLOYER_PRIVATE_KEY']));
  const winner = walletFromKey(e2eKey('CONTRACTOR'));
  const loser = walletFromKey(e2eKey('CONTRACTOR2'));
  const keeper = walletFromKey(envKey(['KEEPER_PRIVATE_KEY', 'LO_KEEPER_PRIVATE_KEY']));
  const faucet = process.env.FAUCET_PRIVATE_KEY ? walletFromKey(envKey(['FAUCET_PRIVATE_KEY'])) : null;
  if (!sameAddress(payer.account.address, deployments.deployer ?? '')) {
    throw new Error('DEPLOYER_PRIVATE_KEY does not match deployments.json deployer. Refusing.');
  }

  const recordPath = process.env.LO_SEALED_BID_RECORD_PATH ?? join(REPO_ROOT, 'sealed-bid-record.json');
  const record: any = existsSync(recordPath)
    ? JSON.parse(readFileSync(recordPath, 'utf8'))
    : {
        network: 'bscTestnet',
        chainId: 97,
        contract,
        roles: {
          payer: payer.account.address,
          winnerBidder: winner.account.address,
          loserBidder: loser.account.address,
        },
        amountsMicroUnits: {
          ceiling: String(CEILING),
          winnerBid: String(WINNER_BID),
          loserBid: String(LOSER_BID),
        },
        steps: {},
        note: 'Lo sealed bid live proof record. Addresses only, no keys.',
        updatedAt: new Date().toISOString(),
      };
  for (const step of STEPS) {
    record.steps[step] ??= { status: 'pending', detail: 'Not run yet.', transactions: [], data: {} };
  }
  function save(): void {
    record.updatedAt = new Date().toISOString();
    mkdirSync(dirname(recordPath), { recursive: true });
    const tmp = `${recordPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(tmp, recordPath);
  }
  save();
  console.log(`Lo sealed bid proof: contract ${contract}, record ${recordPath}`);
  console.log(`  payer ${payer.account.address}`);
  console.log(`  winnerBidder ${winner.account.address} bid 3200`);
  console.log(`  loserBidder ${loser.account.address} bid 6500 over ceiling 5000`);

  async function waitSuccess(stepId: string, label: string, hash: string): Promise<any> {
    const receipt = await pc.waitForTransactionReceipt({ hash });
    assertReceiptSuccess(label, receipt);
    const tx = record.steps[stepId].transactions.find((entry: any) => entry.label === label);
    if (tx && tx.gasUsed === undefined) {
      tx.gasUsed = String(receipt.gasUsed);
      save();
    }
    return receipt;
  }
  async function send(stepId: string, label: string, wallet: any, functionName: string, args: unknown[]): Promise<any> {
    const existing = record.steps[stepId].transactions.find((entry: any) => entry.label === label);
    if (existing) {
      console.log(`  ${label}: already sent ${existing.hash}, rechecking receipt.`);
      return waitSuccess(stepId, label, existing.hash);
    }
    let request: any = { address: contract, abi, functionName, args, account: wallet.account.address };
    try {
      request = (await pc.simulateContract(request)).request;
    } catch (error) {
      if (/gas|out of gas|exceeds/i.test(shortError(error))) {
        console.log(`  ${label}: simulation hit an RPC gas limit, sending and letting the receipt decide.`);
      } else {
        throw error;
      }
    }
    request.account = wallet.account;
    const hash: string = await wallet.writeContract(request);
    record.steps[stepId].transactions.push({ label, hash, from: wallet.account.address, to: contract });
    save();
    const receipt = await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} gasUsed ${receipt.gasUsed}`);
    return receipt;
  }
  async function sendNative(stepId: string, label: string, from: any, to: string, value: bigint): Promise<void> {
    const existing = record.steps[stepId].transactions.find((entry: any) => entry.label === label);
    if (existing) {
      await waitSuccess(stepId, label, existing.hash);
      return;
    }
    const hash: string = await from.sendTransaction({ to, value, chain: viemBscTestnet });
    record.steps[stepId].transactions.push({ label, hash, from: from.account.address, to });
    save();
    await waitSuccess(stepId, label, hash);
    console.log(`  ${label}: ${hash} value ${value} wei`);
  }
  const read = (functionName: string, args: unknown[] = []): Promise<any> =>
    pc.readContract({ address: contract, abi, functionName, args });

  let fheClient: any = null;
  async function fhe(): Promise<any> {
    if (fheClient) return fheClient;
    const [{ createFhevmClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig }, { bscTestnet, sepolia }] =
      await Promise.all([import('@fhevm/sdk/viem'), import('@fhevm/sdk/chains')]);
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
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
  async function encrypt64(userAddress: string, value: bigint) {
    const client = await fhe();
    const result = await client.encryptValues({
      values: [{ type: 'euint64', value }],
      contractAddress: contract,
      userAddress,
    });
    if (!result.encryptedValues?.length || !result.inputProof) {
      throw new Error('encryptValues returned nothing. Refusing to send.');
    }
    return { handle: result.encryptedValues[0], inputProof: result.inputProof };
  }
  async function userDecrypt(handle: string, signer: any, attempts = 5): Promise<bigint | boolean | string> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const client = await fhe();
        const transportKeyPair = await client.generateTransportKeyPair();
        const signedPermit = await client.signDecryptionPermit({
          contractAddresses: [contract],
          startTimestamp: Math.floor(Date.now() / 1000),
          durationSeconds: 24 * 3600,
          signerAddress: signer.account.address,
          signer: signer.account,
          transportKeyPair,
        });
        const values = await client.decryptValues({
          encryptedValues: [handle],
          contractAddress: contract,
          transportKeyPair,
          signedPermit,
        });
        return normalizeClearValues(values as unknown[])[0];
      } catch (error) {
        lastError = error;
        if (attempt < attempts - 1) await sleep(10_000);
      }
    }
    throw lastError;
  }
  async function expectDecryptFails(label: string, handle: string, signer: any): Promise<string> {
    try {
      const value = await userDecrypt(handle, signer, 1);
      throw new Error(`${label}: decrypt succeeded and returned ${String(value)}, expected failure.`);
    } catch (error) {
      const message = shortError(error);
      if (message.includes('expected failure')) throw error;
      console.log(`  ${label}: decrypt failed as expected.`);
      return message;
    }
  }
  async function publicDecryptWithProof(handles: string[]): Promise<any> {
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

  async function step(id: string, run: () => Promise<{ detail: string; data?: Record<string, string> }>): Promise<void> {
    const entry = record.steps[id];
    if (entry.status === 'passed') {
      console.log(`Step ${id}: already passed, skipped.`);
      return;
    }
    console.log(`Step ${id}`);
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
      throw error;
    }
  }
  const jobId = (): bigint => BigInt(record.steps['post-job'].data.jobId);

  await step('preflight-and-gas', async () => {
    const code = await pc.getCode({ address: contract });
    if (!code || code === '0x') throw new Error('No code at SealedBidJobs address.');
    const targets: Array<[string, any, bigint]> = [
      ['payer', payer, 900_000_000_000_000n],
      ['winnerBidder', winner, 500_000_000_000_000n],
      ['loserBidder', loser, 500_000_000_000_000n],
    ];
    const balances: Record<string, string> = {};
    for (const [role, wallet, target] of targets) {
      let balance: bigint = await pc.getBalance({ address: wallet.account.address });
      if (balance < target) {
        const amount = target - balance;
        // Top up from whichever house wallet can cover it, largest first.
        const sources = [keeper, faucet, payer].filter(Boolean);
        let sent = false;
        for (const source of sources) {
          if (sameAddress(source.account.address, wallet.account.address)) continue;
          const sourceBalance: bigint = await pc.getBalance({ address: source.account.address });
          if (sourceBalance > amount + 50_000_000_000_000n) {
            await sendNative('preflight-and-gas', `gas-topup:${role}`, source, wallet.account.address, amount);
            sent = true;
            break;
          }
        }
        if (!sent) throw new Error(`No house wallet can top up ${role} by ${amount} wei. Fund tBNB and rerun.`);
        balance = await pc.getBalance({ address: wallet.account.address });
      }
      balances[`${role}Wei`] = String(balance);
      console.log(`  ${role} balance ${balance} wei`);
    }
    return { detail: 'Code present, role wallets funded for post, bids, evaluate, award, finalize.', data: balances };
  });

  await step('post-job', async () => {
    const existing = record.steps['post-job'].data.jobId;
    if (existing !== undefined) {
      return { detail: `Job ${existing} already recorded.`, data: {} };
    }
    const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SECONDS);
    record.steps['post-job'].data.deadline = String(deadline);
    save();
    const enc = await encrypt64(payer.account.address, CEILING);
    const receipt = await send('post-job', 'post-job', payer, 'postJob', [enc.handle, deadline, enc.inputProof]);
    let postedJobId: bigint | null = null;
    for (const log of receipt.logs ?? []) {
      try {
        const decoded: any = decodeEventLog({ abi: abi as never, topics: log.topics, data: log.data });
        if (decoded.eventName === 'JobPosted') postedJobId = BigInt(decoded.args.jobId);
      } catch {
        // other event
      }
    }
    if (postedJobId === null) throw new Error('JobPosted event not found in receipt.');
    const ceiling = await userDecrypt(String(await read('ceilingHandle', [postedJobId])), payer);
    if (BigInt(ceiling as bigint) !== CEILING) throw new Error(`Ceiling decrypted ${ceiling}, expected ${CEILING}.`);
    return {
      detail: `Job ${postedJobId} posted, encrypted ceiling 5000 decrypted back by payer, deadline ${deadline}.`,
      data: { jobId: String(postedJobId), deadline: String(deadline), ceilingDecryptedMicroUnits: String(ceiling) },
    };
  });

  await step('submit-bids', async () => {
    const id = jobId();
    const winnerEnc = await encrypt64(winner.account.address, WINNER_BID);
    await send('submit-bids', 'bid:winner-3200', winner, 'submitBid', [id, winnerEnc.handle, winnerEnc.inputProof]);
    const loserEnc = await encrypt64(loser.account.address, LOSER_BID);
    await send('submit-bids', 'bid:loser-6500', loser, 'submitBid', [id, loserEnc.handle, loserEnc.inputProof]);
    const info = await read('jobInfo', [id]);
    if (BigInt(info[3]) !== 2n) throw new Error(`Bid count ${info[3]}, expected 2.`);
    const winnerOwn = await userDecrypt(String(await read('bidHandle', [id, winner.account.address])), winner);
    const loserOwn = await userDecrypt(String(await read('bidHandle', [id, loser.account.address])), loser);
    if (BigInt(winnerOwn as bigint) !== WINNER_BID) throw new Error(`Winner own bid decrypted ${winnerOwn}.`);
    if (BigInt(loserOwn as bigint) !== LOSER_BID) throw new Error(`Loser own bid decrypted ${loserOwn}.`);
    return {
      detail: 'Two bids submitted, each bidder decrypts only their own quote back.',
      data: { winnerOwnBidMicroUnits: String(winnerOwn), loserOwnBidMicroUnits: String(loserOwn) },
    };
  });

  await step('bid-privacy-before-evaluate', async () => {
    const id = jobId();
    const winnerHandle = String(await read('bidHandle', [id, winner.account.address]));
    const loserHandle = String(await read('bidHandle', [id, loser.account.address]));
    const payerWinnerError = await expectDecryptFails('payer decrypt winner bid', winnerHandle, payer);
    const payerLoserError = await expectDecryptFails('payer decrypt loser bid', loserHandle, payer);
    const loserWinnerError = await expectDecryptFails('loser decrypt winner bid', winnerHandle, loser);
    return {
      detail: 'Payer cannot decrypt either bid, loser cannot decrypt winner bid.',
      data: { payerWinnerBidError: payerWinnerError, payerLoserBidError: payerLoserError, loserWinnerBidError: loserWinnerError },
    };
  });

  await step('evaluate', async () => {
    const id = jobId();
    const info = await read('jobInfo', [id]);
    const deadline = BigInt(info[1]);
    while (BigInt(Math.floor(Date.now() / 1000)) < deadline) {
      const waitSeconds = Number(deadline) - Math.floor(Date.now() / 1000);
      console.log(`  waiting ${waitSeconds}s for bidding deadline.`);
      await sleep(Math.min(waitSeconds, 30) * 1000);
    }
    await send('evaluate', 'evaluate', keeper, 'evaluate', [id]);
    const after = await read('jobInfo', [id]);
    if (Number(after[2]) !== 1) throw new Error(`Status ${after[2]}, expected 1 Evaluated.`);
    const bestQuote = await userDecrypt(String(await read('bestQuoteHandle', [id])), payer);
    if (BigInt(bestQuote as bigint) !== WINNER_BID) {
      throw new Error(`Best quote decrypted by payer ${bestQuote}, expected ${WINNER_BID}.`);
    }
    return {
      detail: 'Evaluated after deadline by keeper, payer decrypts best quote 3200, loser bid over ceiling not picked.',
      data: { bestQuoteDecryptedByPayerMicroUnits: String(bestQuote) },
    };
  });

  await step('award', async () => {
    const id = jobId();
    await send('award', 'award', payer, 'award', [id]);
    const info = await read('jobInfo', [id]);
    if (Number(info[2]) !== 2) throw new Error(`Status ${info[2]}, expected 2 Awarding.`);
    return { detail: 'Award started, only winning bidder handle made publicly decryptable.' };
  });

  await step('finalize-award', async () => {
    const id = jobId();
    const handle = String(await read('bestBidderHandle', [id]));
    const proof = await publicDecryptWithProof([handle]);
    const revealed = String(proof.clearValues[0]);
    if (!sameAddress(revealed, winner.account.address)) {
      throw new Error(`Public decrypt revealed ${revealed}, expected winner ${winner.account.address}.`);
    }
    await send('finalize-award', 'finalize-award', keeper, 'finalizeAward', [
      id,
      proof.abiEncodedCleartexts,
      proof.decryptionProof,
    ]);
    const info = await read('jobInfo', [id]);
    if (Number(info[2]) !== 3) throw new Error(`Status ${info[2]}, expected 3 Awarded.`);
    if (!sameAddress(String(info[4]), winner.account.address)) {
      throw new Error(`Stored winner ${info[4]}, expected ${winner.account.address}.`);
    }
    return {
      detail: 'Finalize verified KMS proof, winner address public and stored, status Awarded.',
      data: { winner: String(info[4]), publicDecryptedWinner: revealed },
    };
  });

  await step('winner-loser-decrypt-evidence', async () => {
    const id = jobId();
    const bestQuoteHandle = String(await read('bestQuoteHandle', [id]));
    const loserHandle = String(await read('bidHandle', [id, loser.account.address]));
    const winnerQuote = await userDecrypt(bestQuoteHandle, winner);
    if (BigInt(winnerQuote as bigint) !== WINNER_BID) {
      throw new Error(`Winner best quote decrypted ${winnerQuote}, expected ${WINNER_BID}.`);
    }
    const loserBestError = await expectDecryptFails('loser decrypt best quote', bestQuoteHandle, loser);
    const payerLoserError = await expectDecryptFails('payer decrypt loser bid after award', loserHandle, payer);
    const winnerLoserError = await expectDecryptFails('winner decrypt loser bid', loserHandle, winner);
    const balances: Record<string, string> = {};
    for (const [role, wallet] of [['payer', payer], ['winnerBidder', winner], ['loserBidder', loser], ['keeper', keeper]] as const) {
      balances[`${role}WeiAfter`] = String(await pc.getBalance({ address: wallet.account.address }));
    }
    return {
      detail: 'Winner decrypts winning quote 3200, losing quote never decrypts for payer, winner or as best quote for loser.',
      data: {
        winnerBestQuoteMicroUnits: String(winnerQuote),
        loserBestQuoteError: loserBestError,
        payerLoserBidAfterAwardError: payerLoserError,
        winnerLoserBidError: winnerLoserError,
        ...balances,
      },
    };
  });

  console.log('Sealed bid live proof complete. Every step passed.');
}

await exitAfterMain(main);
