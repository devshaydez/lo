// Regression tests for the Phase 7 self-audit fixes. Each test names the
// finding it locks in. Local FHE mock only, no testnet transaction.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, encValues, dec64, fund, setOperator, balanceOf,
  setupPaying, setPolicy, issueCredential, pay, runningTotal, lastPayment,
  depositPool, now, increaseTime,
} from '../support.ts';

void describe('Phase 7 audit fixes', async function () {
  const connection = await connect();

  void it('credential transient handles are router only and issuers cannot overwrite each other', async function () {
    const ctx = await deployLo(connection);
    await issueCredential(ctx, ctx.contractor, true, 2);
    await assert.rejects(
      ctx.registry.write.approvedHandleFor(
        [ctx.contractor.account.address, ctx.stranger.account.address],
        { account: ctx.stranger.account },
      ),
    );
    await assert.rejects(
      ctx.registry.write.tierHandleFor(
        [ctx.contractor.account.address, ctx.stranger.account.address],
        { account: ctx.stranger.account },
      ),
    );
    // A second issuer cannot replace the first issuer credential.
    await ctx.registry.write.setIssuer([ctx.stranger.account.address, true]);
    const enc = await encValues(ctx, ctx.registry.address, ctx.stranger, [
      { type: 'ebool', value: false },
      { type: 'euint8', value: 0 },
    ]);
    await assert.rejects(ctx.registry.write.issue(
      [ctx.contractor.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
      { account: ctx.stranger.account },
    ));
  });

  void it('self payment, self schedule, self advance, self invoice and payer self bid revert', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await assert.rejects(pay(ctx, ctx.payer, ctx.payer, 10_000n));
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 10_000n);
    await assert.rejects(ctx.router.write.schedule(
      [ctx.payer.account.address, enc.externalEuint64, enc.inputProof, 3600n, await now(ctx), 1],
      { account: ctx.payer.account },
    ));
    const encAdvance = await enc64(ctx, ctx.pool.address, ctx.contractor, 10_000n);
    await assert.rejects(ctx.pool.write.requestAdvance(
      [ctx.contractor.account.address, encAdvance.externalEuint64, encAdvance.inputProof],
      { account: ctx.contractor.account },
    ));
    const encFace = await enc64(ctx, ctx.factoring.address, ctx.contractor, 10_000n);
    await assert.rejects(ctx.factoring.write.issueInvoice(
      [ctx.contractor.account.address, encFace.externalEuint64, (await now(ctx)) + 86400n, encFace.inputProof],
      { account: ctx.contractor.account },
    ));
    const encCeiling = await enc64(ctx, ctx.bids.address, ctx.payer, 100_000n);
    await ctx.bids.write.postJob(
      [encCeiling.externalEuint64, (await now(ctx)) + 3600n, encCeiling.inputProof],
      { account: ctx.payer.account },
    );
    const encQuote = await enc64(ctx, ctx.bids.address, ctx.payer, 50_000n);
    await assert.rejects(ctx.bids.write.submitBid(
      [0n, encQuote.externalEuint64, encQuote.inputProof],
      { account: ctx.payer.account },
    ));
  });

  void it('waterfall net leg cannot land when the repayment leg fails for low balance', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 600_000n);
    await setPolicy(ctx, ctx.payer, {
      perPaymentCap: 10_000_000n, windowCap: 100_000_000n, treasurySnapshot: 100_000_000n,
    });
    await issueCredential(ctx, ctx.contractor, true, 2);
    await setOperator(ctx, ctx.payer, ctx.router.address);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    const encAdvance = await enc64(ctx, ctx.pool.address, ctx.contractor, 200_000n);
    await ctx.pool.write.requestAdvance(
      [ctx.payer.account.address, encAdvance.externalEuint64, encAdvance.inputProof],
      { account: ctx.contractor.account },
    );
    const contractorBefore = await balanceOf(ctx, ctx.contractor);
    // Payer balance is 100k. Gross 300k splits repay 200k and net 100k.
    // The repay leg cannot land, so the net leg must not land either.
    await pay(ctx, ctx.payer, ctx.contractor, 300_000n);
    assert.equal(await balanceOf(ctx, ctx.contractor), contractorBefore);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    const outstanding = await ctx.pool.read.outstandingHandle([
      ctx.payer.account.address, ctx.contractor.account.address,
    ]);
    assert.equal(await dec64(ctx, ctx.pool, outstanding, ctx.contractor), 200_000n);
  });

  void it('advance ceiling is aggregate across payers, not per request', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const payer2 = ctx.stranger;
    await fund(ctx, payer2, 5_000_000n);
    await setPolicy(ctx, payer2);
    await setOperator(ctx, payer2, ctx.router.address);
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    await pay(ctx, payer2, ctx.contractor, 100_000n);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    const ceiling = await enc64(ctx, ctx.pool.address, ctx.owner, 150_000n);
    await ctx.pool.write.setCeiling([ceiling.externalEuint64, ceiling.inputProof]);
    const advance = async (payer: any) => {
      const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, 100_000n);
      await ctx.pool.write.requestAdvance(
        [payer.account.address, enc.externalEuint64, enc.inputProof],
        { account: ctx.contractor.account },
      );
      const handle = await ctx.pool.read.lastAdvanceNetHandle([ctx.contractor.account.address]);
      return dec64(ctx, ctx.pool, handle, ctx.contractor);
    };
    assert.equal(await advance(ctx.payer), 95_000n);
    // Second payer headroom is fine, aggregate ceiling is not.
    assert.equal(await advance(payer2), 0n);
  });

  void it('invoice advance needs payer acceptance and settlement consumes the advance right', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await fund(ctx, ctx.lender, 2_000_000n);
    await setOperator(ctx, ctx.lender, ctx.factoring.address);
    const encDeposit = await enc64(ctx, ctx.factoring.address, ctx.lender, 2_000_000n);
    await ctx.factoring.write.deposit(
      [encDeposit.externalEuint64, encDeposit.inputProof], { account: ctx.lender.account },
    );
    const issue = async () => {
      const enc = await enc64(ctx, ctx.factoring.address, ctx.contractor, 500_000n);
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
      return sim.result as bigint;
    };
    const unaccepted = await issue();
    await assert.rejects(ctx.factoring.write.advanceAgainstInvoice(
      [unaccepted], { account: ctx.contractor.account },
    ));
    const settledFirst = await issue();
    await ctx.factoring.write.acceptInvoice([settledFirst], { account: ctx.payer.account });
    const encPay = await enc64(ctx, ctx.router.address, ctx.payer, 500_000n);
    await ctx.router.write.payInvoice(
      [settledFirst, encPay.externalEuint64, encPay.inputProof], { account: ctx.payer.account },
    );
    await assert.rejects(ctx.factoring.write.advanceAgainstInvoice(
      [settledFirst], { account: ctx.contractor.account },
    ));
    // One party close approval alone does not settle the invoice.
    await ctx.factoring.write.closeInvoice([settledFirst], { account: ctx.contractor.account });
    const info = await ctx.factoring.read.invoiceInfo([settledFirst]);
    assert.notEqual(info[3], 2);
  });

  void it('keeper cannot close a period for a payer who did not opt in', async function () {
    const ctx = await deployLo(connection);
    await assert.rejects(ctx.periodTotals.write.closePeriod(
      [ctx.stranger.account.address], { account: ctx.keeper.account },
    ));
    await ctx.periodTotals.write.closePeriod(
      [ctx.stranger.account.address], { account: ctx.stranger.account },
    );
  });

  void it('auditor grant view reports inactive after expiry', async function () {
    const ctx = await deployLo(connection);
    const expiry = (await now(ctx)) + 3600n;
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, expiry],
      { account: ctx.payer.account },
    );
    const before = await ctx.auditor.read.grantAt([0n]);
    assert.equal(before[3], true);
    await increaseTime(ctx, 3601);
    const after = await ctx.auditor.read.grantAt([0n]);
    assert.equal(after[3], false);
  });

  void it('renounced ownership freezes owner setters', async function () {
    const ctx = await deployLo(connection);
    await ctx.registry.write.renounceOwnership();
    assert.equal(
      await ctx.registry.read.owner(),
      '0x0000000000000000000000000000000000000000',
    );
    await assert.rejects(ctx.registry.write.setIssuer([ctx.stranger.account.address, true]));
  });

  void it('advance fee floors exactly and running total is untouched by advance', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, 123_456n);
    await ctx.pool.write.requestAdvance(
      [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
      { account: ctx.contractor.account },
    );
    const handle = await ctx.pool.read.lastAdvanceNetHandle([ctx.contractor.account.address]);
    // Fee 5 percent of 123456 floors to 6172, net 117284.
    assert.equal(await dec64(ctx, ctx.pool, handle, ctx.contractor), 117_284n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 500_000n);
  });
});
