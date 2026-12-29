// Shared local FHE mock fixture for Lo tests. Test only: deploys the mock
// confidential token, never the deployed cUSDCMock, and sends no testnet
// transaction.
import assert from 'node:assert/strict';
import { network } from 'hardhat';
import { decodeEventLog } from 'viem';

export async function connect(): Promise<any> {
  const connection: any = await network.create();
  return connection;
}

export async function deployLo(connection: any): Promise<any> {
  const { fhevm, viem } = connection;
  const wallets = await viem.getWalletClients();
  const [owner, payer, contractor, contractor2, issuer, lender, accountant, verifier, keeper, agent, stranger] = wallets;
  const pc = await viem.getPublicClient();

  const usd = await viem.deployContract('MockUSD');
  const token = await viem.deployContract('MockConfidentialToken', [usd.address]);
  const registry = await viem.deployContract('CredentialRegistry');
  const policy = await viem.deployContract('SpendPolicy');
  const router = await viem.deployContract('PayrollRouter', [token.address, registry.address, policy.address]);
  const pool = await viem.deployContract('AdvancePool', [token.address, 2n, 500n]);
  const factoring = await viem.deployContract('InvoiceFactoring', [token.address, 8000n]);
  const periodTotals = await viem.deployContract('PeriodTotals');
  const incomeProof = await viem.deployContract('IncomeProof', [router.address]);
  const bids = await viem.deployContract('SealedBidJobs');
  const auditor = await viem.deployContract('AuditorAccess', [payer.account.address]);

  await registry.write.setIssuer([issuer.account.address, true]);
  await registry.write.setRouter([router.address]);
  await policy.write.setRouter([router.address]);
  await pool.write.setRouter([router.address]);
  await pool.write.setKeeper([keeper.account.address]);
  await factoring.write.setRouter([router.address]);
  await periodTotals.write.setRouter([router.address]);
  await periodTotals.write.setKeeper([keeper.account.address]);
  await router.write.setAdvancePool([pool.address]);
  await router.write.setInvoiceFactoring([factoring.address]);
  await router.write.setPeriodTotals([periodTotals.address]);
  await router.write.setIncomeProof([incomeProof.address]);
  await router.write.setKeeper([keeper.account.address]);
  // Demo payer opts in to keeper period close, as a real payer must.
  await periodTotals.write.setKeeperCloseAllowed([true], { account: payer.account });

  const ctx: any = {
    connection, fhevm, viem, pc, wallets,
    owner, payer, contractor, contractor2, issuer, lender, accountant, verifier, keeper, agent, stranger,
    usd, token, registry, policy, router, pool, factoring, periodTotals, incomeProof, bids, auditor,
  };

  // Encrypted per-contractor advance ceilings: 5,000,000 micro units.
  const ceiling = await enc64(ctx, pool.address, owner, 5_000_000n);
  await pool.write.setCeiling([ceiling.externalEuint64, ceiling.inputProof]);
  const factoringCeiling = await enc64(ctx, factoring.address, owner, 5_000_000n);
  await factoring.write.setCeiling([factoringCeiling.externalEuint64, factoringCeiling.inputProof]);

  return ctx;
}

export async function now(ctx: any): Promise<bigint> {
  const block = await ctx.pc.getBlock();
  return block.timestamp;
}

export async function increaseTime(ctx: any, seconds: number): Promise<void> {
  await ctx.connection.provider.request({ method: 'evm_increaseTime', params: [seconds] });
  await ctx.connection.provider.request({ method: 'evm_mine', params: [] });
}

export async function enc64(ctx: any, contractAddress: string, user: any, value: bigint): Promise<any> {
  return ctx.fhevm.helpers.encryptUint64({ value, contractAddress, userAddress: user.account.address });
}

export async function encValues(ctx: any, contractAddress: string, user: any, values: any[]): Promise<any> {
  return ctx.fhevm.client.encryptValues({ values, contractAddress, userAddress: user.account.address });
}

export async function dec64(ctx: any, contract: any, handle: string, user: any, options?: any): Promise<bigint> {
  return ctx.fhevm.helpers.decryptUint64({
    euint64: handle, contractAddress: contract.address, userAddress: user.account.address, options,
  });
}

export async function decBool(ctx: any, contract: any, handle: string, user: any, options?: any): Promise<boolean> {
  return ctx.fhevm.helpers.decryptBool({
    ebool: handle, contractAddress: contract.address, userAddress: user.account.address, options,
  });
}

export async function dec8(ctx: any, contract: any, handle: string, user: any): Promise<number> {
  return ctx.fhevm.helpers.decryptUint8({
    euint8: handle, contractAddress: contract.address, userAddress: user.account.address,
  });
}

export async function expectDecryptFails(promise: Promise<any>): Promise<void> {
  let failed = false;
  try {
    await promise;
  } catch {
    failed = true;
  }
  assert.equal(failed, true, 'decrypt should have failed for an unauthorised reader');
}

export async function receipt(ctx: any, hash: string): Promise<any> {
  return ctx.pc.waitForTransactionReceipt({ hash });
}

export function eventsNamed(receiptObj: any, contract: any, eventName: string): any[] {
  const out: any[] = [];
  for (const log of receiptObj.logs) {
    if (log.address.toLowerCase() !== contract.address.toLowerCase()) continue;
    try {
      const decoded: any = decodeEventLog({ abi: contract.abi, data: log.data, topics: log.topics });
      if (decoded.eventName === eventName) out.push(decoded.args);
    } catch {
      // Log from a different contract interface at the same address.
    }
  }
  return out;
}

export async function fund(ctx: any, user: any, amount: bigint): Promise<void> {
  await ctx.usd.write.mint([user.account.address, amount]);
  await ctx.usd.write.approve([ctx.token.address, amount], { account: user.account });
  await ctx.token.write.wrap([user.account.address, amount], { account: user.account });
}

export async function setOperator(ctx: any, user: any, operatorAddress: string, until?: bigint): Promise<void> {
  const expiry = until ?? (await now(ctx)) + 30n * 24n * 3600n;
  await ctx.token.write.setOperator([operatorAddress, expiry], { account: user.account });
}

export async function balanceOf(ctx: any, user: any): Promise<bigint> {
  const handle = await ctx.token.read.confidentialBalanceOf([user.account.address]);
  return dec64(ctx, ctx.token, handle, user);
}

export async function issueCredential(ctx: any, subject: any, approved: boolean, tier: number): Promise<void> {
  const enc = await encValues(ctx, ctx.registry.address, ctx.issuer, [
    { type: 'ebool', value: approved },
    { type: 'euint8', value: tier },
  ]);
  await ctx.registry.write.issue(
    [subject.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
    { account: ctx.issuer.account },
  );
}

export type PolicyOpts = {
  perPaymentCap?: bigint;
  windowCap?: bigint;
  reserveFloor?: bigint;
  treasurySnapshot?: bigint;
  requireCredential?: boolean;
  requiredTier?: number;
  windowLength?: bigint;
};

export async function setPolicy(ctx: any, payer: any, opts: PolicyOpts = {}): Promise<void> {
  const enc = await encValues(ctx, ctx.policy.address, payer, [
    { type: 'euint64', value: opts.perPaymentCap ?? 1_000_000n },
    { type: 'euint64', value: opts.windowCap ?? 5_000_000n },
    { type: 'euint64', value: opts.reserveFloor ?? 0n },
    { type: 'euint64', value: opts.treasurySnapshot ?? 100_000_000n },
    { type: 'ebool', value: opts.requireCredential ?? true },
    { type: 'euint8', value: opts.requiredTier ?? 1 },
  ]);
  await ctx.policy.write.setPolicy(
    [
      enc.encryptedValues[0], enc.encryptedValues[1], enc.encryptedValues[2],
      enc.encryptedValues[3], enc.encryptedValues[4], enc.encryptedValues[5],
      opts.windowLength ?? 30n * 24n * 3600n, enc.inputProof,
    ],
    { account: payer.account },
  );
}

export async function pay(ctx: any, payer: any, contractor: any, amount: bigint): Promise<string> {
  const enc = await enc64(ctx, ctx.router.address, payer, amount);
  return ctx.router.write.pay([contractor.account.address, enc.externalEuint64, enc.inputProof], {
    account: payer.account,
  });
}

export async function runningTotal(ctx: any, payer: any, contractor: any, reader?: any): Promise<bigint> {
  const handle = await ctx.router.read.runningTotalHandle([payer.account.address, contractor.account.address]);
  return dec64(ctx, ctx.router, handle, reader ?? payer);
}

export async function lastPayment(ctx: any, payer: any, contractor: any, reader?: any): Promise<bigint> {
  const handle = await ctx.router.read.lastPaymentHandle([payer.account.address, contractor.account.address]);
  return dec64(ctx, ctx.router, handle, reader ?? payer);
}

/// Standard funded payer with policy, credential and operator grant.
export async function setupPaying(ctx: any, opts: PolicyOpts = {}): Promise<void> {
  await fund(ctx, ctx.payer, 20_000_000n);
  await setPolicy(ctx, ctx.payer, opts);
  await issueCredential(ctx, ctx.contractor, true, 2);
  await setOperator(ctx, ctx.payer, ctx.router.address);
}

export async function depositPool(ctx: any, lender: any, amount: bigint): Promise<void> {
  await fund(ctx, lender, amount);
  await setOperator(ctx, lender, ctx.pool.address);
  const enc = await enc64(ctx, ctx.pool.address, lender, amount);
  await ctx.pool.write.deposit([enc.externalEuint64, enc.inputProof], { account: lender.account });
}
