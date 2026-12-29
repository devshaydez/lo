import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64, decBool, expectDecryptFails,
  setupPaying, pay, now, increaseTime, receipt, eventsNamed,
} from '../support.ts';

void describe('C8 AuditorAccess delegation', async function () {
  const connection = await connect();

  async function setupAudited(ctx: any): Promise<void> {
    await setupPaying(ctx);
    await ctx.router.write.setAuditorAccess([ctx.auditor.address], { account: ctx.payer.account });
    await ctx.policy.write.setAuditorAccess([ctx.auditor.address], { account: ctx.payer.account });
    await ctx.periodTotals.write.setAuditorAccess([ctx.auditor.address], { account: ctx.payer.account });
    await pay(ctx, ctx.payer, ctx.contractor, 300_000n);
  }

  void it('accountant decrypts delegated books until expiry, then access stops', async function () {
    const ctx = await deployLo(connection);
    await setupAudited(ctx);
    const total = await ctx.router.read.runningTotalHandle([ctx.payer.account.address, ctx.contractor.account.address]);
    const expiry = (await now(ctx)) + 3600n;
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, expiry],
      { account: ctx.payer.account },
    );
    assert.equal(
      await ctx.auditor.read.expiryOf([ctx.accountant.account.address, ctx.router.address]),
      expiry,
    );
    const clear = await dec64(ctx, ctx.router, total, ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    });
    assert.equal(clear, 300_000n);
    // A stranger with the same delegator claim gets nothing.
    await expectDecryptFails(dec64(ctx, ctx.router, total, ctx.stranger, {
      delegatorAddress: ctx.auditor.address,
    }));
    await increaseTime(ctx, 3601);
    await expectDecryptFails(dec64(ctx, ctx.router, total, ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    }));
  });

  void it('revocation stops delegated access before expiry', async function () {
    const ctx = await deployLo(connection);
    await setupAudited(ctx);
    const total = await ctx.router.read.runningTotalHandle([ctx.payer.account.address, ctx.contractor.account.address]);
    const expiry = (await now(ctx)) + 86400n;
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, expiry],
      { account: ctx.payer.account },
    );
    assert.equal(await dec64(ctx, ctx.router, total, ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    }), 300_000n);
    await ctx.auditor.write.revoke(
      [ctx.accountant.account.address, ctx.router.address],
      { account: ctx.payer.account },
    );
    await expectDecryptFails(dec64(ctx, ctx.router, total, ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    }));
  });

  void it('delegation is scoped per contract: router grant does not open policy', async function () {
    const ctx = await deployLo(connection);
    await setupAudited(ctx);
    const expiry = (await now(ctx)) + 86400n;
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, expiry],
      { account: ctx.payer.account },
    );
    const handles = await ctx.policy.read.policyHandles([ctx.payer.account.address]);
    await expectDecryptFails(dec64(ctx, ctx.policy, handles[0], ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    }));
    // Grant policy scope separately and it opens.
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.policy.address, expiry + 1n],
      { account: ctx.payer.account },
    );
    await ctx.policy.write.refreshGrants([ctx.payer.account.address]);
    const handles2 = await ctx.policy.read.policyHandles([ctx.payer.account.address]);
    assert.equal(await dec64(ctx, ctx.policy, handles2[0], ctx.accountant, {
      delegatorAddress: ctx.auditor.address,
    }), 1_000_000n);
  });

  void it('only the payer owner can delegate, expiry must be future, addresses distinct', async function () {
    const ctx = await deployLo(connection);
    await setupAudited(ctx);
    const t = await now(ctx);
    await assert.rejects(ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, t + 3600n],
      { account: ctx.stranger.account },
    ));
    await assert.rejects(ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, t - 1n],
      { account: ctx.payer.account },
    ));
    await assert.rejects(ctx.auditor.write.delegate(
      [ctx.router.address, ctx.router.address, t + 3600n],
      { account: ctx.payer.account },
    ));
  });
});

void describe('C9 IncomeProof', async function () {
  const connection = await connect();

  async function prove(ctx: any, threshold: bigint, expiry: bigint): Promise<bigint> {
    const enc = await enc64(ctx, ctx.incomeProof.address, ctx.contractor, threshold);
    const sim = await ctx.pc.simulateContract({
      address: ctx.incomeProof.address, abi: ctx.incomeProof.abi, functionName: 'prove',
      args: [ctx.payer.account.address, ctx.verifier.account.address, enc.externalEuint64, expiry, 'rent check', enc.inputProof],
      account: ctx.contractor.account,
    });
    await ctx.incomeProof.write.prove(
      [ctx.payer.account.address, ctx.verifier.account.address, enc.externalEuint64, expiry, 'rent check', enc.inputProof],
      { account: ctx.contractor.account },
    );
    return sim.result;
  }

  void it('verifier alone sees yes or no, amount and threshold stay hidden', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    const expiry = (await now(ctx)) + 86400n;
    const yesId = await prove(ctx, 400_000n, expiry);
    const noId = await prove(ctx, 600_000n, expiry);
    const yesHandle = await ctx.incomeProof.read.resultHandle([yesId]);
    const noHandle = await ctx.incomeProof.read.resultHandle([noId]);
    assert.equal(await decBool(ctx, ctx.incomeProof, yesHandle, ctx.verifier), true);
    assert.equal(await decBool(ctx, ctx.incomeProof, noHandle, ctx.verifier), false);
    await expectDecryptFails(decBool(ctx, ctx.incomeProof, yesHandle, ctx.contractor));
    await expectDecryptFails(decBool(ctx, ctx.incomeProof, yesHandle, ctx.payer));
    await expectDecryptFails(decBool(ctx, ctx.incomeProof, yesHandle, ctx.stranger));
    const info = await ctx.incomeProof.read.proofInfo([yesId]);
    assert.equal(info[4], 'rent check');
    assert.equal(await ctx.incomeProof.read.isValid([yesId]), true);
  });

  void it('revoke and expiry flip validity state the verifier must check', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    const expiry = (await now(ctx)) + 3600n;
    const proofId = await prove(ctx, 100_000n, expiry);
    assert.equal(await ctx.incomeProof.read.isValid([proofId]), true);
    await assert.rejects(ctx.incomeProof.write.revoke([proofId], { account: ctx.stranger.account }));
    await ctx.incomeProof.write.revoke([proofId], { account: ctx.contractor.account });
    assert.equal(await ctx.incomeProof.read.isValid([proofId]), false);
    const proofId2 = await prove(ctx, 100_000n, expiry);
    await increaseTime(ctx, 3601);
    assert.equal(await ctx.incomeProof.read.isValid([proofId2]), false);
  });

  void it('proof with no income is false, not an error', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const expiry = (await now(ctx)) + 86400n;
    const proofId = await prove(ctx, 1n, expiry);
    const handle = await ctx.incomeProof.read.resultHandle([proofId]);
    assert.equal(await decBool(ctx, ctx.incomeProof, handle, ctx.verifier), false);
  });
});

void describe('C10 PeriodTotals', async function () {
  const connection = await connect();

  void it('close and finalize publish the period total, line items stay encrypted', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 300_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    const sim = await ctx.pc.simulateContract({
      address: ctx.periodTotals.address, abi: ctx.periodTotals.abi, functionName: 'closePeriod',
      args: [ctx.payer.account.address], account: ctx.keeper.account,
    });
    const periodId = sim.result;
    const hash = await ctx.periodTotals.write.closePeriod([ctx.payer.account.address], { account: ctx.keeper.account });
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.periodTotals, 'PeriodClosed').length, 1);
    const handle = await ctx.periodTotals.read.totalHandle([ctx.payer.account.address, periodId]);
    const pub = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handle });
    assert.equal(pub.clearValue, 500_000n);
    await ctx.periodTotals.write.finalizePeriod(
      [ctx.payer.account.address, periodId, pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
      { account: ctx.stranger.account },
    );
    const info = await ctx.periodTotals.read.periodInfo([ctx.payer.account.address, periodId]);
    assert.deepEqual([info[0], info[1], info[2]], [true, true, 500_000n]);
    // Next period starts fresh and is not public.
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    const nextId = await ctx.periodTotals.read.currentPeriodOf([ctx.payer.account.address]);
    const nextHandle = await ctx.periodTotals.read.totalHandle([ctx.payer.account.address, nextId]);
    assert.equal(await dec64(ctx, ctx.periodTotals, nextHandle, ctx.payer), 100_000n);
    await expectDecryptFails(dec64(ctx, ctx.periodTotals, nextHandle, ctx.stranger));
    await assert.rejects(ctx.periodTotals.write.finalizePeriod(
      [ctx.payer.account.address, periodId, pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
      { account: ctx.stranger.account },
    ));
  });

  void it('clamped payments add zero to the period total', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, { perPaymentCap: 100_000n });
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    const periodId = await ctx.periodTotals.read.currentPeriodOf([ctx.payer.account.address]);
    const handle = await ctx.periodTotals.read.totalHandle([ctx.payer.account.address, periodId]);
    assert.equal(await dec64(ctx, ctx.periodTotals, handle, ctx.payer), 100_000n);
  });


  void it('openedAt is on chain for keeper close decisions', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const payer = ctx.payer.account.address;
    // Nothing recorded yet: period 0 has no open time.
    assert.equal(await ctx.periodTotals.read.periodOpenedAt([payer, 0n]), 0n);
    const before = await now(ctx);
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    const opened = await ctx.periodTotals.read.periodOpenedAt([payer, 0n]);
    assert.ok(opened >= before && opened <= (await now(ctx)));
    await ctx.periodTotals.write.closePeriod([payer], { account: ctx.keeper.account });
    const nextOpened = await ctx.periodTotals.read.periodOpenedAt([payer, 1n]);
    assert.ok(nextOpened >= opened);
    // Epoch 0 opened at deployment and reads 0; closing it stamps
    // epoch 1 with the close time.
    assert.equal(await ctx.pool.read.epochOpenedAt([0n]), 0n);
    await ctx.pool.write.closeEpoch({ account: ctx.keeper.account });
    assert.ok((await ctx.pool.read.epochOpenedAt([1n])) >= before);
  });

  void it('only payer or keeper can close a period', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await assert.rejects(ctx.periodTotals.write.closePeriod(
      [ctx.payer.account.address], { account: ctx.stranger.account },
    ));
  });
});
