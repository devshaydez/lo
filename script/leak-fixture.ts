// Generates a recorded LOCAL mock run for the leak audit. Local Hardhat FHE
// mock only, chain 31337, mock token. No testnet transaction is sent.
// Output: audit/fixtures/local-mock-run.json
// Each transaction records public data only (hash, from, to, selector, gas,
// timestamp, logs, public handles after) plus a groundTruth label and
// amount used solely to score whether an observer could infer them. The
// audit analysis never uses groundTruth as an observer feature.
import { writeFileSync, mkdirSync } from 'node:fs';
import {
  connect, deployLo, enc64, fund, setOperator, issueCredential, setPolicy,
  pay, depositPool, receipt,
} from '../test/support.ts';

async function main(): Promise<void> {
  const connection = await connect();
  const ctx = await deployLo(connection);
  const txs: any[] = [];

  async function record(label: string, hash: string, groundTruthAmountMicro: bigint | null): Promise<void> {
    const rcpt: any = await receipt(ctx, hash);
    const tx: any = await ctx.pc.getTransaction({ hash });
    const block: any = await ctx.pc.getBlock({ blockNumber: rcpt.blockNumber });
    const runningTotalHandle = await ctx.router.read.runningTotalHandle([
      ctx.payer.account.address, ctx.contractor.account.address,
    ]).catch(() => null);
    const liquidityHandle = await ctx.pool.read.liquidityHandle().catch(() => null);
    txs.push({
      label,
      hash,
      from: tx.from,
      to: tx.to,
      selector: typeof tx.input === 'string' ? tx.input.slice(0, 10) : null,
      gasUsed: rcpt.gasUsed.toString(),
      blockNumber: rcpt.blockNumber.toString(),
      timestamp: Number(block.timestamp),
      status: rcpt.status,
      logs: rcpt.logs.map((l: any) => ({ address: l.address, topics: l.topics, data: l.data })),
      handlesAfter: { runningTotalHandle, liquidityHandle },
      groundTruthAmountMicro: groundTruthAmountMicro?.toString() ?? null,
    });
    console.log(`recorded ${label} gas=${rcpt.gasUsed}`);
  }

  // Setup with recorded credential issues: one approved, one not approved.
  await fund(ctx, ctx.payer, 20_000_000n);
  await setPolicy(ctx, ctx.payer, {});
  {
    const { encValues } = await import('../test/support.ts');
    const enc = await encValues(ctx, ctx.registry.address, ctx.issuer, [
      { type: 'ebool', value: true }, { type: 'euint8', value: 2 },
    ]);
    const hash = await ctx.registry.write.issue(
      [ctx.contractor.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
      { account: ctx.issuer.account },
    );
    await record('credential-approved', hash, null);
    const enc2 = await encValues(ctx, ctx.registry.address, ctx.issuer, [
      { type: 'ebool', value: false }, { type: 'euint8', value: 0 },
    ]);
    const hash2 = await ctx.registry.write.issue(
      [ctx.stranger.account.address, enc2.encryptedValues[0], enc2.encryptedValues[1], enc2.inputProof],
      { account: ctx.issuer.account },
    );
    await record('credential-not-approved', hash2, null);
  }
  await setOperator(ctx, ctx.payer, ctx.router.address);
  await setOperator(ctx, ctx.contractor, ctx.pool.address);

  await record('pay-small', await pay(ctx, ctx.payer, ctx.contractor, 100_000n), 100_000n);
  await record('pay-large', await pay(ctx, ctx.payer, ctx.contractor, 900_000n), 900_000n);
  // Over the 1,000,000 per payment cap: clamps to zero, same event shape.
  await record('pay-clamped', await pay(ctx, ctx.payer, ctx.contractor, 2_000_000n), 0n);

  await depositPool(ctx, ctx.lender, 5_000_000n);
  {
    const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, 400_000n);
    const hash = await ctx.pool.write.requestAdvance(
      [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
      { account: ctx.contractor.account },
    );
    await record('advance', hash, 400_000n);
  }
  // Next payment repays the advance first through the waterfall.
  await record('pay-repaying', await pay(ctx, ctx.payer, ctx.contractor, 500_000n), 500_000n);
  await record('pay-normal-after', await pay(ctx, ctx.payer, ctx.contractor, 500_000n), 500_000n);

  {
    const hash = await ctx.periodTotals.write.closePeriod(
      [ctx.payer.account.address], { account: ctx.payer.account },
    );
    await record('period-close', hash, null);
  }
  {
    const hash = await ctx.pool.write.closeEpoch([], { account: ctx.keeper.account });
    await record('epoch-close', hash, null);
  }

  const fixture = {
    kind: 'local-mock-run',
    label: 'Local mock run (Hardhat FHE mock, chain 31337, mock token). Not testnet. Regenerate after deployment from recorded testnet transactions.',
    chainId: 31337,
    generatedAt: new Date().toISOString(),
    contracts: {
      token: ctx.token.address,
      credentialRegistry: ctx.registry.address,
      spendPolicy: ctx.policy.address,
      payrollRouter: ctx.router.address,
      advancePool: ctx.pool.address,
      invoiceFactoring: ctx.factoring.address,
      periodTotals: ctx.periodTotals.address,
      incomeProof: ctx.incomeProof.address,
      sealedBidJobs: ctx.bids.address,
    },
    actors: {
      payer: ctx.payer.account.address,
      contractor: ctx.contractor.account.address,
      issuer: ctx.issuer.account.address,
      lender: ctx.lender.account.address,
      keeper: ctx.keeper.account.address,
    },
    transactions: txs,
  };
  mkdirSync('audit/fixtures', { recursive: true });
  writeFileSync('audit/fixtures/local-mock-run.json', JSON.stringify(fixture, null, 2));
  console.log(`wrote audit/fixtures/local-mock-run.json with ${txs.length} transactions`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
