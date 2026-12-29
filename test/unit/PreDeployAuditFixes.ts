// Regression tests for the pre-deploy audit fixes at commit 8b5ab6f.
// Local FHE mock only, no testnet transaction.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64, fund, setOperator, balanceOf,
  setupPaying, depositPool, pay, now, receipt, eventsNamed,
} from '../support.ts';

async function depositFactoring(ctx: any, lender: any, amount: bigint): Promise<void> {
  await fund(ctx, lender, amount);
  await setOperator(ctx, lender, ctx.factoring.address);
  const enc = await enc64(ctx, ctx.factoring.address, lender, amount);
  await ctx.factoring.write.deposit([enc.externalEuint64, enc.inputProof], { account: lender.account });
}

async function setFactoringCeiling(ctx: any, amount: bigint): Promise<void> {
  const enc = await enc64(ctx, ctx.factoring.address, ctx.owner, amount);
  await ctx.factoring.write.setCeiling([enc.externalEuint64, enc.inputProof]);
}

async function issueAcceptedInvoice(ctx: any, contractor: any, payer: any, face: bigint): Promise<bigint> {
  const enc = await enc64(ctx, ctx.factoring.address, contractor, face);
  const due = (await now(ctx)) + 30n * 24n * 3600n;
  const sim = await ctx.pc.simulateContract({
    address: ctx.factoring.address, abi: ctx.factoring.abi, functionName: 'issueInvoice',
    args: [payer.account.address, enc.externalEuint64, due, enc.inputProof],
    account: contractor.account,
  });
  await ctx.factoring.write.issueInvoice(
    [payer.account.address, enc.externalEuint64, due, enc.inputProof],
    { account: contractor.account },
  );
  await ctx.factoring.write.acceptInvoice([sim.result], { account: payer.account });
  return sim.result as bigint;
}

async function factoringAggregate(ctx: any, contractor: any): Promise<bigint> {
  const handle = await ctx.factoring.read.outstandingByContractorHandle([contractor.account.address]);
  return dec64(ctx, ctx.factoring, handle, contractor);
}

void describe('Finding 5: InvoiceFactoring per-contractor ceiling', async function () {
  const connection = await connect();

  void it('advance above the ceiling clamps to zero with the same event shape', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 2_000_000n);
    await setFactoringCeiling(ctx, 300_000n);
    // Face 500k at 80 percent is a 400k advance, above the 300k ceiling
    // and well inside liquidity, so only the ceiling can clamp it.
    const invoiceId = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    const hash = await ctx.factoring.write.advanceAgainstInvoice(
      [invoiceId], { account: ctx.contractor.account },
    );
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.factoring, 'InvoiceAdvanced').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
    const outstanding = await ctx.factoring.read.advanceOutstandingHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, outstanding, ctx.contractor), 0n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 0n);
  });

  void it('ceiling is aggregate outstanding across two invoices, not per invoice', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 2_000_000n);
    await setFactoringCeiling(ctx, 500_000n);
    const first = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    const second = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([first], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 400_000n);
    // Each advance alone fits the ceiling. Together they do not.
    await ctx.factoring.write.advanceAgainstInvoice([second], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 400_000n);
    const secondOutstanding = await ctx.factoring.read.advanceOutstandingHandle([second]);
    assert.equal(await dec64(ctx, ctx.factoring, secondOutstanding, ctx.contractor), 0n);
  });

  void it('colluding contractor and payer pair cannot extract past the ceiling', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 5_000_000n);
    await setFactoringCeiling(ctx, 250_000n);
    // No real payment ever moves. The payer the contractor controls
    // accepts every invented invoice and both approve closing.
    const first = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 312_500n);
    await ctx.factoring.write.advanceAgainstInvoice([first], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 250_000n);
    await ctx.factoring.write.closeInvoice([first], { account: ctx.contractor.account });
    await ctx.factoring.write.closeInvoice([first], { account: ctx.payer.account });
    // Closing without settlement does not reset the aggregate, so the
    // next invented invoice still cannot draw.
    const second = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 4_000_000n);
    await ctx.factoring.write.advanceAgainstInvoice([second], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 250_000n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 250_000n);
  });
});

async function closeAndFinalizeEpoch(ctx: any): Promise<any> {
  const sim = await ctx.pc.simulateContract({
    address: ctx.pool.address, abi: ctx.pool.abi, functionName: 'closeEpoch', args: [],
    account: ctx.keeper.account,
  });
  const epochId = sim.result;
  await ctx.pool.write.closeEpoch({ account: ctx.keeper.account });
  const handles = await ctx.pool.read.epochHandles([epochId]);
  const decrypted = await ctx.fhevm.client.decryptPublicValuesWithSignatures({
    encryptedValues: [...handles],
  });
  await ctx.pool.write.finalizeEpoch(
    [epochId,
     decrypted.abiEncodedCleartexts ?? decrypted.checkSignaturesArgs.abiEncodedCleartexts,
     decrypted.decryptionProof ?? decrypted.checkSignaturesArgs.decryptionProof],
    { account: ctx.stranger.account },
  );
  return ctx.pool.read.epochInfo([epochId]);
}

async function requestPoolAdvance(ctx: any, contractor: any, payer: any, amount: bigint): Promise<void> {
  const enc = await enc64(ctx, ctx.pool.address, contractor, amount);
  await ctx.pool.write.requestAdvance(
    [payer.account.address, enc.externalEuint64, enc.inputProof],
    { account: contractor.account },
  );
}

void describe('Finding 6: AdvancePool epoch flag and liquidity', async function () {
  const connection = await connect();

  void it('lentWithinDeposits is false and liquidity zero when gross lent passes deposits', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 600_000n);
    // Gross 1,052,631 with a 5 percent fee nets exactly the 1,000,000
    // liquidity. Gross outstanding then passes net deposits, which is
    // all the renamed flag claims to measure.
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 1_052_631n);
    const info = await closeAndFinalizeEpoch(ctx);
    assert.equal(info[1], true);
    assert.equal(info[2], false);
    assert.equal(info[3], 1_052_631n);
    assert.equal(info[4], 1_000_000n);
    assert.equal(info[5], 0n);
  });
});
