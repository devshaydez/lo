import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64, expectDecryptFails,
  fund, setOperator, balanceOf, setupPaying, pay, runningTotal, now, increaseTime, receipt, eventsNamed,
} from '../support.ts';

async function depositFactoring(ctx: any, amount: bigint): Promise<void> {
  await fund(ctx, ctx.lender, amount);
  await setOperator(ctx, ctx.lender, ctx.factoring.address);
  const enc = await enc64(ctx, ctx.factoring.address, ctx.lender, amount);
  await ctx.factoring.write.deposit([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
}

async function issueInvoice(ctx: any, face: bigint): Promise<bigint> {
  const enc = await enc64(ctx, ctx.factoring.address, ctx.contractor, face);
  const due = (await now(ctx)) + 30n * 24n * 3600n;
  const sim = await ctx.pc.simulateContract({
    address: ctx.factoring.address, abi: ctx.factoring.abi, functionName: 'issueInvoice',
    args: [ctx.payer.account.address, enc.externalEuint64, due, enc.inputProof],
    account: ctx.contractor.account,
  });
  await ctx.factoring.write.issueInvoice(
    [ctx.payer.account.address, enc.externalEuint64, due, enc.inputProof],
    { account: ctx.contractor.account },
  );
  await ctx.factoring.write.acceptInvoice([sim.result], { account: ctx.payer.account });
  return sim.result;
}

void describe('C6 InvoiceFactoring', async function () {
  const connection = await connect();

  void it('advance at 80 percent, settlement keeps advance and forwards residual', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, 2_000_000n);
    const invoiceId = await issueInvoice(ctx, 500_000n);
    const face = await ctx.factoring.read.faceValueHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, face, ctx.contractor), 500_000n);
    assert.equal(await dec64(ctx, ctx.factoring, face, ctx.payer), 500_000n);
    await expectDecryptFails(dec64(ctx, ctx.factoring, face, ctx.lender));
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    const outstanding = await ctx.factoring.read.advanceOutstandingHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, outstanding, ctx.contractor), 400_000n);
    // Payer settles the full face through the router.
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 500_000n);
    const hash = await ctx.router.write.payInvoice(
      [invoiceId, enc.externalEuint64, enc.inputProof], { account: ctx.payer.account },
    );
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.router, 'InvoicePayment').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 500_000n);
    const outstanding2 = await ctx.factoring.read.advanceOutstandingHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, outstanding2, ctx.contractor), 0n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 500_000n);
    await ctx.factoring.write.closeInvoice([invoiceId], { account: ctx.contractor.account });
    await ctx.factoring.write.closeInvoice([invoiceId], { account: ctx.payer.account });
    const info = await ctx.factoring.read.invoiceInfo([invoiceId]);
    assert.equal(info[3], 2);
  });

  void it('partial settlement keeps what arrived and forwards the rest', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, 2_000_000n);
    const invoiceId = await issueInvoice(ctx, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 450_000n);
    await ctx.router.write.payInvoice([invoiceId, enc.externalEuint64, enc.inputProof], { account: ctx.payer.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n + 50_000n);
    const outstanding = await ctx.factoring.read.advanceOutstandingHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, outstanding, ctx.contractor), 0n);
  });

  void it('advance above liquidity clamps to zero, marks advanced and stays retryable', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, 100_000n);
    const invoiceId = await issueInvoice(ctx, 500_000n);
    const hash = await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.factoring, 'InvoiceAdvanced').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
    const info = await ctx.factoring.read.invoiceInfo([invoiceId]);
    assert.equal(info[3], 1);
    // Retryable, not consumed: a second attempt while still underfunded
    // clamps to zero again with the same shape instead of reverting.
    const retryHash = await ctx.factoring.write.advanceAgainstInvoice(
      [invoiceId], { account: ctx.contractor.account },
    );
    assert.equal(eventsNamed(await receipt(ctx, retryHash), ctx.factoring, 'InvoiceAdvanced').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
  });

  void it('only the contractor can advance and only the named payer can settle', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, 2_000_000n);
    const invoiceId = await issueInvoice(ctx, 500_000n);
    await assert.rejects(ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.stranger.account }));
    const enc = await enc64(ctx, ctx.router.address, ctx.stranger, 500_000n);
    await assert.rejects(ctx.router.write.payInvoice(
      [invoiceId, enc.externalEuint64, enc.inputProof], { account: ctx.stranger.account },
    ));
  });

  void it('lender withdraw clamps while invoice money is out', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, 1_000_000n);
    const invoiceId = await issueInvoice(ctx, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    const withdraw = async (amount: bigint) => {
      const enc = await enc64(ctx, ctx.factoring.address, ctx.lender, amount);
      return ctx.factoring.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
    };
    await withdraw(700_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 0n);
    await withdraw(600_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 600_000n);
  });
});

void describe('C7 SealedBidJobs', async function () {
  const connection = await connect();

  async function postJob(ctx: any, ceiling: bigint, seconds: bigint): Promise<bigint> {
    const enc = await enc64(ctx, ctx.bids.address, ctx.payer, ceiling);
    const deadline = (await now(ctx)) + seconds;
    const sim = await ctx.pc.simulateContract({
      address: ctx.bids.address, abi: ctx.bids.abi, functionName: 'postJob',
      args: [enc.externalEuint64, deadline, enc.inputProof], account: ctx.payer.account,
    });
    await ctx.bids.write.postJob([enc.externalEuint64, deadline, enc.inputProof], { account: ctx.payer.account });
    return sim.result;
  }

  async function bid(ctx: any, jobId: bigint, bidder: any, quote: bigint): Promise<void> {
    const enc = await enc64(ctx, ctx.bids.address, bidder, quote);
    await ctx.bids.write.submitBid([jobId, enc.externalEuint64, enc.inputProof], { account: bidder.account });
  }

  void it('lowest quote under ceiling wins, losers stay encrypted, winner quote to payer and winner', async function () {
    const ctx = await deployLo(connection);
    const jobId = await postJob(ctx, 500_000n, 3600n);
    await bid(ctx, jobId, ctx.contractor, 450_000n);
    await bid(ctx, jobId, ctx.contractor2, 400_000n);
    await bid(ctx, jobId, ctx.stranger, 600_000n);
    // Payer cannot decrypt any bid or the ceiling is theirs only.
    const losingBid = await ctx.bids.read.bidHandle([jobId, ctx.contractor.account.address]);
    await expectDecryptFails(dec64(ctx, ctx.bids, losingBid, ctx.payer));
    assert.equal(await dec64(ctx, ctx.bids, losingBid, ctx.contractor), 450_000n);
    const ceiling = await ctx.bids.read.ceilingHandle([jobId]);
    assert.equal(await dec64(ctx, ctx.bids, ceiling, ctx.payer), 500_000n);
    await expectDecryptFails(dec64(ctx, ctx.bids, ceiling, ctx.contractor));

    await assert.rejects(ctx.bids.write.evaluate([jobId], { account: ctx.keeper.account }));
    await increaseTime(ctx, 3601);
    await ctx.bids.write.evaluate([jobId], { account: ctx.keeper.account });
    const bestQuote = await ctx.bids.read.bestQuoteHandle([jobId]);
    assert.equal(await dec64(ctx, ctx.bids, bestQuote, ctx.payer), 400_000n);
    await expectDecryptFails(dec64(ctx, ctx.bids, bestQuote, ctx.contractor));
    await expectDecryptFails(dec64(ctx, ctx.bids, bestQuote, ctx.stranger));

    await ctx.bids.write.award([jobId], { account: ctx.keeper.account });
    const bestBidder = await ctx.bids.read.bestBidderHandle([jobId]);
    const pub = await ctx.fhevm.helpers.decryptPublicAddressWithSignatures({ eaddress: bestBidder });
    assert.equal(pub.clearValue.toLowerCase(), ctx.contractor2.account.address.toLowerCase());
    await ctx.bids.write.finalizeAward(
      [jobId, pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
      { account: ctx.keeper.account },
    );
    const info = await ctx.bids.read.jobInfo([jobId]);
    assert.equal(info[4].toLowerCase(), ctx.contractor2.account.address.toLowerCase());
    // Winner can now decrypt the winning quote. Loser still cannot.
    assert.equal(await dec64(ctx, ctx.bids, bestQuote, ctx.contractor2), 400_000n);
    await expectDecryptFails(dec64(ctx, ctx.bids, bestQuote, ctx.contractor));
  });

  void it('no bid under ceiling awards the zero address', async function () {
    const ctx = await deployLo(connection);
    const jobId = await postJob(ctx, 100_000n, 60n);
    await bid(ctx, jobId, ctx.contractor, 100_000n);
    await bid(ctx, jobId, ctx.contractor2, 150_000n);
    await increaseTime(ctx, 61);
    await ctx.bids.write.evaluate([jobId], { account: ctx.keeper.account });
    await ctx.bids.write.award([jobId], { account: ctx.keeper.account });
    const bestBidder = await ctx.bids.read.bestBidderHandle([jobId]);
    const pub = await ctx.fhevm.helpers.decryptPublicAddressWithSignatures({ eaddress: bestBidder });
    assert.equal(pub.clearValue, '0x0000000000000000000000000000000000000000');
    await ctx.bids.write.finalizeAward(
      [jobId, pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
      { account: ctx.keeper.account },
    );
    const info = await ctx.bids.read.jobInfo([jobId]);
    assert.equal(info[4], '0x0000000000000000000000000000000000000000');
  });

  void it('bids after the deadline are rejected and a bidder can replace a quote', async function () {
    const ctx = await deployLo(connection);
    const jobId = await postJob(ctx, 500_000n, 60n);
    await bid(ctx, jobId, ctx.contractor, 450_000n);
    await bid(ctx, jobId, ctx.contractor, 300_000n);
    const handle = await ctx.bids.read.bidHandle([jobId, ctx.contractor.account.address]);
    assert.equal(await dec64(ctx, ctx.bids, handle, ctx.contractor), 300_000n);
    const info = await ctx.bids.read.jobInfo([jobId]);
    assert.equal(info[3], 1n);
    await increaseTime(ctx, 61);
    await assert.rejects(bid(ctx, jobId, ctx.contractor2, 200_000n));
  });
});
