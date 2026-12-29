import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, encValues, dec64, expectDecryptFails,
  fund, setOperator, balanceOf, issueCredential, setPolicy, pay, runningTotal, lastPayment,
  setupPaying, depositPool, now, increaseTime, receipt, eventsNamed,
} from '../support.ts';

async function requestAdvance(ctx: any, amount: bigint): Promise<string> {
  const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, amount);
  return ctx.pool.write.requestAdvance(
    [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
    { account: ctx.contractor.account },
  );
}

async function outstanding(ctx: any, reader?: any): Promise<bigint> {
  const handle = await ctx.pool.read.outstandingHandle([ctx.payer.account.address, ctx.contractor.account.address]);
  return dec64(ctx, ctx.pool, handle, reader ?? ctx.contractor);
}

void describe('C3 PayrollRouter', async function () {
  const connection = await connect();

  void it('happy path payment updates balance, running total and last payment', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const hash = await pay(ctx, ctx.payer, ctx.contractor, 300_000n);
    const events = eventsNamed(await receipt(ctx, hash), ctx.router, 'Payment');
    assert.equal(events.length, 1);
    assert.equal(events[0].payer.toLowerCase(), ctx.payer.account.address.toLowerCase());
    assert.equal(await balanceOf(ctx, ctx.contractor), 300_000n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 300_000n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor, ctx.contractor), 300_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 500_000n);
  });

  void it('unauthorised reader cannot decrypt running total or last payment', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    const total = await ctx.router.read.runningTotalHandle([ctx.payer.account.address, ctx.contractor.account.address]);
    const last = await ctx.router.read.lastPaymentHandle([ctx.payer.account.address, ctx.contractor.account.address]);
    await expectDecryptFails(dec64(ctx, ctx.router, total, ctx.stranger));
    await expectDecryptFails(dec64(ctx, ctx.router, total, ctx.lender));
    await expectDecryptFails(dec64(ctx, ctx.router, last, ctx.stranger));
  });

  void it('underfunded payer payment clamps at the token and does not inflate totals or spend', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 50_000n);
    await setPolicy(ctx, ctx.payer, { windowCap: 60_000n });
    await issueCredential(ctx, ctx.contractor, true, 2);
    await setOperator(ctx, ctx.payer, ctx.router.address);
    await pay(ctx, ctx.payer, ctx.contractor, 60_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 0n);
    // Window budget was not consumed by the failed transfer.
    await pay(ctx, ctx.payer, ctx.contractor, 50_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 50_000n);
  });

  void it('batch pays multiple contractors under one proof and rejects oversize batches', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await issueCredential(ctx, ctx.contractor2, true, 2);
    const amounts = [100_000n, 150_000n];
    const enc = await encValues(ctx, ctx.router.address, ctx.payer,
      amounts.map((value) => ({ type: 'euint64', value })));
    const hash = await ctx.router.write.payBatch(
      [
        [ctx.contractor.account.address, ctx.contractor2.account.address],
        enc.encryptedValues, enc.inputProof,
      ],
      { account: ctx.payer.account },
    );
    const events = eventsNamed(await receipt(ctx, hash), ctx.router, 'Payment');
    assert.equal(events.length, 2);
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
    assert.equal(await balanceOf(ctx, ctx.contractor2), 150_000n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 100_000n);
    const maxBatch = Number(await ctx.router.read.MAX_BATCH());
    const tooMany = Array.from({ length: maxBatch + 1 }, () => ctx.contractor.account.address);
    const enc2 = await encValues(ctx, ctx.router.address, ctx.payer,
      tooMany.map(() => ({ type: 'euint64', value: 1n })));
    await assert.rejects(ctx.router.write.payBatch(
      [tooMany, enc2.encryptedValues, enc2.inputProof], { account: ctx.payer.account },
    ));
  });

  void it('batch at the maximum size succeeds', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, { perPaymentCap: 1_000_000n, windowCap: 100_000_000n, treasurySnapshot: 100_000_000n });
    const maxBatch = Number(await ctx.router.read.MAX_BATCH());
    const targets = Array.from({ length: maxBatch }, () => ctx.contractor.account.address);
    const enc = await encValues(ctx, ctx.router.address, ctx.payer,
      targets.map(() => ({ type: 'euint64', value: 10_000n })));
    await ctx.router.write.payBatch([targets, enc.encryptedValues, enc.inputProof], { account: ctx.payer.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), BigInt(maxBatch) * 10_000n);
  });

  void it('scheduled payment executes when due and keeper cannot exceed operator expiry', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 20_000_000n);
    await setPolicy(ctx, ctx.payer);
    await issueCredential(ctx, ctx.contractor, true, 2);
    const t = await now(ctx);
    await setOperator(ctx, ctx.payer, ctx.router.address, t + 7200n);
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 100_000n);
    const sim = await ctx.pc.simulateContract({
      address: ctx.router.address, abi: ctx.router.abi, functionName: 'schedule',
      args: [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t + 60n, 3],
      account: ctx.payer.account,
    });
    const scheduleId = sim.result;
    await ctx.router.write.schedule(
      [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t + 60n, 3],
      { account: ctx.payer.account },
    );
    await assert.rejects(ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account }));
    await increaseTime(ctx, 120);
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
    // Move past operator expiry: execution still lands on chain but clamps.
    await increaseTime(ctx, 8000);
    const hash = await ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account });
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.router, 'Payment').length, 1);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
  });

  void it('cancelled schedule cannot execute', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const t = await now(ctx);
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 10_000n);
    const sim = await ctx.pc.simulateContract({
      address: ctx.router.address, abi: ctx.router.abi, functionName: 'schedule',
      args: [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t, 1],
      account: ctx.payer.account,
    });
    await ctx.router.write.schedule(
      [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t, 1],
      { account: ctx.payer.account },
    );
    await ctx.router.write.cancelSchedule([sim.result], { account: ctx.payer.account });
    await assert.rejects(ctx.router.write.executeScheduled([sim.result], { account: ctx.keeper.account }));
  });

  void it('payment without operator grant clamps to zero instead of reverting', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 1_000_000n);
    await setPolicy(ctx, ctx.payer);
    await issueCredential(ctx, ctx.contractor, true, 2);
    const hash = await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.router, 'Payment').length, 1);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
  });
});

void describe('C5 AdvancePool', async function () {
  const connection = await connect();

  void it('deposit, advance within limit, fee deducted upfront, waterfall repayment', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 5_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    // Limit is 2 x 500k = 1,000k gross. Fee 5 percent.
    const hash = await requestAdvance(ctx, 400_000n);
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.pool, 'AdvanceRequested').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 500_000n + 380_000n);
    assert.equal(await outstanding(ctx), 400_000n);
    assert.equal(await outstanding(ctx, ctx.payer), 400_000n);
    const fees = await ctx.pool.read.accruedFeesHandle();
    assert.equal(await dec64(ctx, ctx.pool, fees, ctx.owner), 20_000n);
    // Next payment repays first: 300k gross, all to pool, contractor gets 0.
    await pay(ctx, ctx.payer, ctx.contractor, 300_000n);
    assert.equal(await outstanding(ctx), 100_000n);
    assert.equal(await balanceOf(ctx, ctx.contractor), 880_000n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 800_000n);
    // Next payment clears the rest and the remainder reaches the contractor.
    await pay(ctx, ctx.payer, ctx.contractor, 250_000n);
    assert.equal(await outstanding(ctx), 0n);
    assert.equal(await balanceOf(ctx, ctx.contractor), 880_000n + 150_000n);
  });

  void it('advance above limit, ceiling or liquidity clamps to zero with the same event', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 300_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    // Above limit (1,000k).
    let hash = await requestAdvance(ctx, 1_000_001n);
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.pool, 'AdvanceRequested').length, 1);
    assert.equal(await outstanding(ctx), 0n);
    // Within limit but net above liquidity (300k): gross 400k net 380k.
    hash = await requestAdvance(ctx, 400_000n);
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.pool, 'AdvanceRequested').length, 1);
    assert.equal(await outstanding(ctx), 0n);
    // Fits liquidity.
    await requestAdvance(ctx, 300_000n);
    assert.equal(await outstanding(ctx), 300_000n);
    // Headroom now 700k, but a second advance above headroom clamps.
    await requestAdvance(ctx, 700_001n);
    assert.equal(await outstanding(ctx), 300_000n);
  });

  void it('withdraw clamps to position and liquidity while money is lent out', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestAdvance(ctx, 400_000n);
    const withdraw = async (amount: bigint) => {
      const enc = await enc64(ctx, ctx.pool.address, ctx.lender, amount);
      return ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
    };
    // Liquidity is 620k (1,000k deposit minus 380k net advance).
    await withdraw(700_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 0n);
    await withdraw(620_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 620_000n);
    const position = await ctx.pool.read.positionHandle([ctx.lender.account.address]);
    assert.equal(await dec64(ctx, ctx.pool, position, ctx.lender), 380_000n);
    await expectDecryptFails(dec64(ctx, ctx.pool, position, ctx.stranger));
  });

  void it('epoch close and finalize publish totals, liquidity and lentWithinDeposits, positions stay encrypted', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 2_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestAdvance(ctx, 400_000n);
    const sim = await ctx.pc.simulateContract({
      address: ctx.pool.address, abi: ctx.pool.abi, functionName: 'closeEpoch', args: [],
      account: ctx.keeper.account,
    });
    const epochId = sim.result;
    await ctx.pool.write.closeEpoch({ account: ctx.keeper.account });
    const handles = await ctx.pool.read.epochHandles([epochId]);
    const pubOut = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handles[0] });
    const pubDep = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handles[1] });
    const pubLiq = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handles[2] });
    const pubFees = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handles[3] });
    assert.equal(pubOut.clearValue, 400_000n);
    assert.equal(pubDep.clearValue, 2_000_000n);
    // Liquidity is deposits minus the 380k net advance, so utilisation
    // is visible next to the lentWithinDeposits flag.
    assert.equal(pubLiq.clearValue, 1_620_000n);
    assert.equal(pubFees.clearValue, 20_000n);
    // Finalize needs one proof over all four handles in order. The mock
    // helper signs per handle set through the client public decrypt path.
    const both = await ctx.fhevm.client.decryptPublicValuesWithSignatures({
      encryptedValues: [handles[0], handles[1], handles[2], handles[3]],
    }).catch(() => null);
    if (both) {
      await ctx.pool.write.finalizeEpoch(
        [epochId, both.abiEncodedCleartexts ?? both.checkSignaturesArgs.abiEncodedCleartexts,
         both.decryptionProof ?? both.checkSignaturesArgs.decryptionProof],
        { account: ctx.stranger.account },
      );
      const info = await ctx.pool.read.epochInfo([epochId]);
      assert.equal(info[1], true);
      assert.equal(info[2], true);
      assert.equal(info[3], 400_000n);
      assert.equal(info[4], 2_000_000n);
      assert.equal(info[5], 1_620_000n);
      assert.equal(info[6], 20_000n);
    } else {
      throw new Error('multi-handle public decrypt with signatures unavailable in mock client');
    }
    await assert.rejects(ctx.pool.write.finalizeEpoch(
      [epochId, both.abiEncodedCleartexts ?? both.checkSignaturesArgs.abiEncodedCleartexts,
       both.decryptionProof ?? both.checkSignaturesArgs.decryptionProof],
      { account: ctx.stranger.account },
    ));
  });

  void it('advance with no running total clamps to zero', async function () {
    const ctx = await deployLo(connection);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await requestAdvance(ctx, 100_000n);
    const last = await ctx.pool.read.lastAdvanceNetHandle([ctx.contractor.account.address]);
    assert.equal(await dec64(ctx, ctx.pool, last, ctx.contractor), 0n);
    assert.equal(await outstanding(ctx), 0n);
  });
});
