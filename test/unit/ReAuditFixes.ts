// Regression tests for the Shay re-audit contract fixes: a stalled
// epoch finalization must not freeze lender principal or finalized
// fees, closeEpoch cannot pile up ahead of finalization, and the
// FHE.mulDiv fee settlement shape is probed before deployment.
// Local FHE mock only, no testnet transaction.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64, expectDecryptFails, fund, setOperator, balanceOf,
  setupPaying, depositPool, pay,
} from '../support.ts';
import {
  PROBE_MULDIV_CHUNK,
  PROBE_MULDIV_DIVISOR,
  PROBE_MULDIV_POSITION,
  probeMulDivExpected,
} from '../../script/probe-lib.ts';

async function closeEpochOnly(ctx: any): Promise<bigint> {
  const sim = await ctx.pc.simulateContract({
    address: ctx.pool.address, abi: ctx.pool.abi, functionName: 'closeEpoch', args: [],
    account: ctx.keeper.account,
  });
  await ctx.pool.write.closeEpoch({ account: ctx.keeper.account });
  return sim.result as bigint;
}

async function finalizeEpochById(ctx: any, epochId: bigint): Promise<any> {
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

async function closeAndFinalizeEpoch(ctx: any): Promise<any> {
  return finalizeEpochById(ctx, await closeEpochOnly(ctx));
}

async function claimFees(ctx: any, lender: any): Promise<string> {
  return ctx.pool.write.claimFees({ account: lender.account });
}

async function pendingFees(ctx: any, lender: any): Promise<bigint> {
  const handle = await ctx.pool.read.pendingFeesHandle([lender.account.address]);
  return dec64(ctx, ctx.pool, handle, lender);
}

async function feeReserve(ctx: any): Promise<bigint> {
  const handle = await ctx.pool.read.feeReserveHandle();
  return dec64(ctx, ctx.pool, handle, ctx.owner);
}

async function requestPoolAdvance(ctx: any, contractor: any, payer: any, amount: bigint): Promise<void> {
  const enc = await enc64(ctx, ctx.pool.address, contractor, amount);
  await ctx.pool.write.requestAdvance(
    [payer.account.address, enc.externalEuint64, enc.inputProof],
    { account: contractor.account },
  );
}

async function withdrawPool(ctx: any, lender: any, amount: bigint): Promise<void> {
  const enc = await enc64(ctx, ctx.pool.address, lender, amount);
  await ctx.pool.write.withdraw(
    [enc.externalEuint64, enc.inputProof], { account: lender.account },
  );
}

// One lender, 2,000,000 deposited, one 400,000 advance at a 5 percent
// fee, so 20,000 of fees accrue. Epoch 0 closes and finalizes with the
// fees still unclaimed, so the lender holds finalized but unsettled
// fee entitlement going into each test.
async function setupFinalizedFees(ctx: any): Promise<void> {
  await setupPaying(ctx);
  await depositPool(ctx, ctx.lender, 2_000_000n);
  await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
  await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
  const info = await closeAndFinalizeEpoch(ctx);
  assert.equal(info[6], 20_000n);
}

void describe('Re-audit: AdvancePool lender freeze', async function () {
  const connection = await connect();

  void it('stalled finalization still lets the lender withdraw principal and claim finalized fees, deposit blocked until finalize', async function () {
    const ctx = await deployLo(connection);
    await setupFinalizedFees(ctx);
    // Keeper closes epoch 1 and finalization then stalls: nobody
    // finalizes it during the window below.
    const pendingEpoch = await closeEpochOnly(ctx);
    assert.equal(pendingEpoch, 1n);
    // Deposit is the one blocked action in the window. That block is
    // the fee share sniping bound after close: no new position can be
    // created between the snapshot and the index update.
    await fund(ctx, ctx.accountant, 100_000n);
    await setOperator(ctx, ctx.accountant, ctx.pool.address);
    const encDeposit = await enc64(ctx, ctx.pool.address, ctx.accountant, 100_000n);
    await assert.rejects(ctx.pool.write.deposit(
      [encDeposit.externalEuint64, encDeposit.inputProof], { account: ctx.accountant.account },
    ));
    assert.equal(await balanceOf(ctx, ctx.accountant), 100_000n);
    // Withdraw works in the window and settles the finalized epoch 0
    // fees on the full position first.
    await withdrawPool(ctx, ctx.lender, 500_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 500_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 20_000n);
    // Claim works in the window and pays those finalized fees.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 520_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    // After finalization the same deposit goes through.
    await finalizeEpochById(ctx, pendingEpoch);
    const encDepositAfter = await enc64(ctx, ctx.pool.address, ctx.accountant, 100_000n);
    await ctx.pool.write.deposit(
      [encDepositAfter.externalEuint64, encDepositAfter.inputProof],
      { account: ctx.accountant.account },
    );
    assert.equal(await balanceOf(ctx, ctx.accountant), 0n);
    const position = await ctx.pool.read.positionHandle([ctx.accountant.account.address]);
    assert.equal(await dec64(ctx, ctx.pool, position, ctx.accountant), 100_000n);
    // Epoch 1 had no new fees, so nothing more is claimable.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 520_000n);
  });

  void it('closeEpoch reverts while a closed epoch is unfinalized and works after finalize', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    const first = await closeEpochOnly(ctx);
    assert.equal(first, 0n);
    assert.equal(await ctx.pool.read.currentEpoch(), 1n);
    // Neither the keeper nor the owner can close again while epoch 0
    // is waiting, so closes cannot be spammed ahead of finalization.
    await assert.rejects(closeEpochOnly(ctx));
    await assert.rejects(ctx.pool.write.closeEpoch());
    assert.equal(await ctx.pool.read.currentEpoch(), 1n);
    await finalizeEpochById(ctx, first);
    const second = await closeEpochOnly(ctx);
    assert.equal(second, 1n);
    assert.equal(await ctx.pool.read.currentEpoch(), 2n);
    const info = await finalizeEpochById(ctx, second);
    assert.equal(info[1], true);
  });

  void it('withdraw during pending forfeits the unfinalized share, remaining lender claims, total claimed stays within epoch fees', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await depositPool(ctx, ctx.accountant, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    // Epoch closes with 2,000,000 deposited and 20,000 of fees. The
    // first lender then withdraws everything while finalization is
    // still pending.
    const epoch = await closeEpochOnly(ctx);
    await withdrawPool(ctx, ctx.lender, 1_000_000n);
    assert.equal(await balanceOf(ctx, ctx.lender), 1_000_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    await finalizeEpochById(ctx, epoch);
    // The withdrawn lender settles on a zero position and claims zero
    // for this epoch. The remaining lender claims their half, 10,000.
    // Total claimed is 10,000, within the 20,000 epoch fees, and the
    // forfeited half stays in the fee reserve.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 1_000_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.accountant), 10_000n);
    assert.ok(10_000n <= 20_000n);
    assert.equal(await feeReserve(ctx), 10_000n);
  });

  void it('claim during pending pays finalized pending fees exactly once and cannot touch the pending epoch', async function () {
    const ctx = await deployLo(connection);
    await setupFinalizedFees(ctx);
    // A second advance accrues another 20,000 of fees, then epoch 1
    // closes and stays unfinalized.
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    const pendingEpoch = await closeEpochOnly(ctx);
    // Claim in the window pays the finalized epoch 0 fees only.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    // A second claim in the same window pays nothing again.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    // Only after epoch 1 finalizes does its 20,000 become claimable,
    // and that also pays exactly once.
    await finalizeEpochById(ctx, pendingEpoch);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 40_000n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 40_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    assert.equal(await feeReserve(ctx), 0n);
  });
});

void describe('Re-audit: FHE.mulDiv probe', async function () {
  const connection = await connect();

  void it('LoProbe mulDivProbe computes the AdvancePool settlement shape in the mock and grants the result to the owner only', async function () {
    const { fhevm, viem } = connection;
    const [owner, stranger] = await viem.getWalletClients();
    const probe = await viem.deployContract('LoProbe');
    assert.equal((await probe.read.owner()).toLowerCase(), owner.account.address.toLowerCase());
    assert.equal(await probe.read.FEE_INDEX_SCALE(), PROBE_MULDIV_DIVISOR);

    const encrypted = await fhevm.helpers.encryptUint64({
      value: PROBE_MULDIV_POSITION,
      contractAddress: probe.address,
      userAddress: owner.account.address,
    });
    await probe.write.mulDivProbe(
      [encrypted.externalEuint64, encrypted.inputProof, PROBE_MULDIV_CHUNK],
    );
    const resultHandle = await probe.read.mulDivResultHandle();
    const clear = await fhevm.helpers.decryptUint64({
      euint64: resultHandle,
      contractAddress: probe.address,
      userAddress: owner.account.address,
    });
    // 2,000,000 times 10,000,000,000 over 1e12 is exactly 20,000.
    assert.equal(clear, 20_000n);
    assert.equal(clear, probeMulDivExpected());

    // Only the owner can run it, and only the owner can decrypt the
    // stored result handle.
    const strangerEncrypted = await fhevm.helpers.encryptUint64({
      value: PROBE_MULDIV_POSITION,
      contractAddress: probe.address,
      userAddress: stranger.account.address,
    });
    await assert.rejects(probe.write.mulDivProbe(
      [strangerEncrypted.externalEuint64, strangerEncrypted.inputProof, PROBE_MULDIV_CHUNK],
      { account: stranger.account },
    ));
    const ctx: any = { fhevm };
    await expectDecryptFails(dec64(ctx, probe, resultHandle, stranger));
  });
});
