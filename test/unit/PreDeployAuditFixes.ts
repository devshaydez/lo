// Regression tests for the pre-deploy audit fixes at commit 8b5ab6f.
// Local FHE mock only, no testnet transaction.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64, expectDecryptFails, fund, setOperator, balanceOf,
  setupPaying, depositPool, pay, setPolicy, issueCredential, lastPayment, increaseTime, now, receipt, eventsNamed,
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

void describe('Pro-rata fee shares for AdvancePool lenders', async function () {
  const connection = await connect();

  void it('two lenders split epoch fees pro-rata to deposits, total never passes fees accrued', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 3_000_000n);
    await depositPool(ctx, ctx.accountant, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    const info = await closeAndFinalizeEpoch(ctx);
    assert.equal(info[6], 20_000n);
    const hashA = await claimFees(ctx, ctx.lender);
    assert.equal(eventsNamed(await receipt(ctx, hashA), ctx.pool, 'FeesClaimed').length, 1);
    await claimFees(ctx, ctx.accountant);
    // 3 to 1 deposits split the 20,000 fee 15,000 and 5,000.
    assert.equal(await balanceOf(ctx, ctx.lender), 15_000n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 5_000n);
    assert.equal(await feeReserve(ctx), 0n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    const pendingHandle = await ctx.pool.read.pendingFeesHandle([ctx.lender.account.address]);
    await expectDecryptFails(dec64(ctx, ctx.pool, pendingHandle, ctx.stranger));
    // A second claim pays nothing. Fees are claimed exactly once.
    await claimFees(ctx, ctx.lender);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.lender), 15_000n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 5_000n);
  });

  void it('rounding dust stays in the fee reserve', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 300_000n);
    await depositPool(ctx, ctx.accountant, 100_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    // Fee is 6,173. Exact shares are 4,629.75 and 1,543.25, so floored
    // claims pay 4,629 and 1,543 and 1 unit of dust stays in reserve.
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 123_460n);
    await closeAndFinalizeEpoch(ctx);
    await claimFees(ctx, ctx.lender);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.lender), 4_629n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 1_543n);
    assert.equal(await feeReserve(ctx), 1n);
  });

  void it('deposit after an epoch is finalized does not steal prior fees', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 2_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    await closeAndFinalizeEpoch(ctx);
    await depositPool(ctx, ctx.accountant, 2_000_000n);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.accountant), 0n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    // A later epoch with no new fees pays nobody again.
    await closeAndFinalizeEpoch(ctx);
    await claimFees(ctx, ctx.lender);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 0n);
  });

  void it('withdraw settles pending fees and cannot double claim them', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 2_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    await closeAndFinalizeEpoch(ctx);
    const enc = await enc64(ctx, ctx.pool.address, ctx.lender, 1_000_000n);
    await ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
    assert.equal(await balanceOf(ctx, ctx.lender), 1_000_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 20_000n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 1_020_000n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 1_020_000n);
    const position = await ctx.pool.read.positionHandle([ctx.lender.account.address]);
    assert.equal(await dec64(ctx, ctx.pool, position, ctx.lender), 1_000_000n);
  });

  void it('claim pays partly while fee cash is lent out and the rest after repayment', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 400_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 600_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    await closeAndFinalizeEpoch(ctx);
    // Liquidity is the 20,000 fee cash. Withdrawing 10,000 principal
    // leaves 10,000 cash, so the 20,000 fee claim pays half now.
    const enc = await enc64(ctx, ctx.pool.address, ctx.lender, 10_000n);
    await ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 10_000n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 20_000n);
    // Repayment through the waterfall refills liquidity.
    await pay(ctx, ctx.payer, ctx.contractor, 400_000n);
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 30_000n);
    assert.equal(await pendingFees(ctx, ctx.lender), 0n);
    assert.equal(await feeReserve(ctx), 0n);
  });

  void it('only deposit and the next close wait while a closed epoch is unfinalized, withdraw and claim stay open', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 2_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    const first = await closeEpochOnly(ctx);
    // A second close cannot pile up while the first epoch is waiting.
    await assert.rejects(closeEpochOnly(ctx));
    // Deposit is blocked in the window, so no new position can settle
    // against an epoch snapshot taken without it.
    const encDeposit = await enc64(ctx, ctx.pool.address, ctx.accountant, 100_000n);
    await assert.rejects(ctx.pool.write.deposit(
      [encDeposit.externalEuint64, encDeposit.inputProof], { account: ctx.accountant.account },
    ));
    // Claim stays open but pays nothing yet: settlement credits
    // finalized epochs only and this epoch has not finalized.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 0n);
    // Withdraw stays open too. Withdrawing 100,000 in the window
    // forfeits the pending epoch share on that part.
    const encWithdraw = await enc64(ctx, ctx.pool.address, ctx.lender, 100_000n);
    await ctx.pool.write.withdraw(
      [encWithdraw.externalEuint64, encWithdraw.inputProof], { account: ctx.lender.account },
    );
    assert.equal(await balanceOf(ctx, ctx.lender), 100_000n);
    await finalizeEpochById(ctx, first);
    // Remaining position 1,900,000 earns 19,000 of the 20,000 epoch
    // fees. The forfeited 1,000 stays in the fee reserve as dust.
    await claimFees(ctx, ctx.lender);
    assert.equal(await balanceOf(ctx, ctx.lender), 119_000n);
    assert.equal(await feeReserve(ctx), 1_000n);
    // Deposit and the next close work again after finalization, and a
    // later epoch with no new fees pays nobody again.
    await depositPool(ctx, ctx.accountant, 100_000n);
    await closeAndFinalizeEpoch(ctx);
    await claimFees(ctx, ctx.lender);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.lender), 119_000n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 0n);
  });

  void it('record position at epoch close governs that epoch fees', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await depositPool(ctx, ctx.accountant, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 500_000n);
    await requestPoolAdvance(ctx, ctx.contractor, ctx.payer, 400_000n);
    // The lender withdraws all principal before epoch close, forfeiting
    // the unfinalized epoch share to the lender who stayed.
    const enc = await enc64(ctx, ctx.pool.address, ctx.lender, 1_000_000n);
    await ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
    await closeAndFinalizeEpoch(ctx);
    await claimFees(ctx, ctx.lender);
    await claimFees(ctx, ctx.accountant);
    assert.equal(await balanceOf(ctx, ctx.lender), 1_000_000n);
    assert.equal(await balanceOf(ctx, ctx.accountant), 20_000n);
    assert.equal(await feeReserve(ctx), 0n);
  });
});

void describe('Invoice advance retry after a clamp', async function () {
  const connection = await connect();

  void it('clamped attempt then funding the pool then retry succeeds exactly once', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 100_000n);
    const invoiceId = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
    const info = await ctx.factoring.read.invoiceInfo([invoiceId]);
    assert.equal(info[3], 1);
    await depositFactoring(ctx, ctx.lender, 500_000n);
    const hash = await ctx.factoring.write.advanceAgainstInvoice(
      [invoiceId], { account: ctx.contractor.account },
    );
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.factoring, 'InvoiceAdvanced').length, 1);
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    const outstanding = await ctx.factoring.read.advanceOutstandingHandle([invoiceId]);
    assert.equal(await dec64(ctx, ctx.factoring, outstanding, ctx.contractor), 400_000n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 400_000n);
    // Landed now: a further attempt clamps to zero, never a second draw.
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    assert.equal(await factoringAggregate(ctx, ctx.contractor), 400_000n);
  });

  void it('ceiling clamped attempt retries after the ceiling is raised, landed advance cannot redraw', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 2_000_000n);
    await setFactoringCeiling(ctx, 300_000n);
    const invoiceId = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
    await setFactoringCeiling(ctx, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 400_000n);
    const totalOutstanding = await ctx.factoring.read.totalOutstandingHandle();
    assert.equal(await dec64(ctx, ctx.factoring, totalOutstanding, ctx.owner), 400_000n);
  });

  void it('settlement after a clamped attempt consumes the retry right', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositFactoring(ctx, ctx.lender, 100_000n);
    const invoiceId = await issueAcceptedInvoice(ctx, ctx.contractor, ctx.payer, 500_000n);
    await ctx.factoring.write.advanceAgainstInvoice([invoiceId], { account: ctx.contractor.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 0n);
    const enc = await enc64(ctx, ctx.router.address, ctx.payer, 500_000n);
    await ctx.router.write.payInvoice(
      [invoiceId, enc.externalEuint64, enc.inputProof], { account: ctx.payer.account },
    );
    await depositFactoring(ctx, ctx.lender, 1_000_000n);
    await assert.rejects(ctx.factoring.write.advanceAgainstInvoice(
      [invoiceId], { account: ctx.contractor.account },
    ));
  });
});

async function createSchedule(ctx: any, amount: bigint, executions: number): Promise<bigint> {
  const t = await now(ctx);
  const enc = await enc64(ctx, ctx.router.address, ctx.payer, amount);
  const sim = await ctx.pc.simulateContract({
    address: ctx.router.address, abi: ctx.router.abi, functionName: 'schedule',
    args: [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t, executions],
    account: ctx.payer.account,
  });
  await ctx.router.write.schedule(
    [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof, 3600n, t, executions],
    { account: ctx.payer.account },
  );
  return sim.result as bigint;
}

void describe('Scheduled execution griefing', async function () {
  const connection = await connect();

  void it('stranger is refused without burning a period, payer and keeper can execute', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const scheduleId = await createSchedule(ctx, 100_000n, 3);
    const before = await ctx.router.read.scheduleInfo([scheduleId]);
    await assert.rejects(ctx.router.write.executeScheduled(
      [scheduleId], { account: ctx.stranger.account },
    ));
    await assert.rejects(ctx.router.write.executeScheduled(
      [scheduleId], { account: ctx.contractor.account },
    ));
    const afterRefusal = await ctx.router.read.scheduleInfo([scheduleId]);
    assert.equal(afterRefusal[3], before[3]);
    assert.equal(afterRefusal[4], before[4]);
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.payer.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
    await increaseTime(ctx, 3600);
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 200_000n);
    const info = await ctx.router.read.scheduleInfo([scheduleId]);
    assert.equal(info[4], 1);
  });

  void it('clamped run by the keeper still consumes one execution as before', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 20_000_000n);
    await setPolicy(ctx, ctx.payer);
    await issueCredential(ctx, ctx.contractor, true, 2);
    // No operator grant, so the due execution clamps to zero.
    const scheduleId = await createSchedule(ctx, 100_000n, 2);
    const hash = await ctx.router.write.executeScheduled(
      [scheduleId], { account: ctx.keeper.account },
    );
    assert.equal(eventsNamed(await receipt(ctx, hash), ctx.router, 'Payment').length, 1);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    const info = await ctx.router.read.scheduleInfo([scheduleId]);
    assert.equal(info[4], 1);
    // The next period still executes once the payer grants the operator.
    await setOperator(ctx, ctx.payer, ctx.router.address);
    await increaseTime(ctx, 3600);
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
  });
});

void describe('Finding 4 contract side: renounce ownership', async function () {
  const connection = await connect();

  void it('AuditorAccess renounce is blocked and delegation still works after the attempt', async function () {
    const ctx = await deployLo(connection);
    await assert.rejects(ctx.auditor.write.renounceOwnership({ account: ctx.payer.account }));
    assert.equal(
      (await ctx.auditor.read.owner()).toLowerCase(),
      ctx.payer.account.address.toLowerCase(),
    );
    const expiry = (await now(ctx)) + 3600n;
    await ctx.auditor.write.delegate(
      [ctx.accountant.account.address, ctx.router.address, expiry],
      { account: ctx.payer.account },
    );
    assert.equal(await ctx.auditor.read.grantCount(), 1n);
  });

  void it('every system contract renounces and its owner setters freeze', async function () {
    const ctx = await deployLo(connection);
    const system = [
      ctx.registry, ctx.policy, ctx.router, ctx.pool,
      ctx.factoring, ctx.periodTotals, ctx.incomeProof, ctx.bids,
    ];
    for (const contract of system) {
      await contract.write.renounceOwnership();
      assert.equal(
        await contract.read.owner(),
        '0x0000000000000000000000000000000000000000',
      );
    }
    await assert.rejects(ctx.registry.write.setIssuer([ctx.stranger.account.address, true]));
    await assert.rejects(ctx.router.write.setKeeper([ctx.stranger.account.address]));
    await assert.rejects(ctx.pool.write.setKeeper([ctx.stranger.account.address]));
    await assert.rejects(ctx.factoring.write.setAdvanceRateBps([5000n]));
    await assert.rejects(ctx.periodTotals.write.setKeeper([ctx.stranger.account.address]));
    await assert.rejects(ctx.incomeProof.write.setRouter([ctx.stranger.account.address]));
  });

  void it('keeper set before renounce still executes schedules and closes epochs after renounce', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const scheduleId = await createSchedule(ctx, 100_000n, 2);
    await ctx.router.write.renounceOwnership();
    await ctx.pool.write.renounceOwnership();
    await assert.rejects(ctx.router.write.executeScheduled(
      [scheduleId], { account: ctx.stranger.account },
    ));
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.keeper.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 100_000n);
    await increaseTime(ctx, 3600);
    await ctx.router.write.executeScheduled([scheduleId], { account: ctx.payer.account });
    assert.equal(await balanceOf(ctx, ctx.contractor), 200_000n);
    await ctx.pool.write.closeEpoch({ account: ctx.keeper.account });
    const info = await ctx.pool.read.epochInfo([0n]);
    assert.equal(info[0], true);
  });
});

void describe('ceilingSet flag for deploy read-back', async function () {
  const connection = await connect();

  void it('AdvancePool and InvoiceFactoring report false before setCeiling and true after', async function () {
    const ctx = await deployLo(connection);
    const { viem } = connection;
    // Fresh instances, because deployLo already set both ceilings.
    const pool = await viem.deployContract('AdvancePool', [ctx.token.address, 2n, 500n]);
    const factoring = await viem.deployContract('InvoiceFactoring', [ctx.token.address, 8000n]);
    assert.equal(await pool.read.ceilingSet(), false);
    assert.equal(await factoring.read.ceilingSet(), false);

    const poolCeiling = await enc64(ctx, pool.address, ctx.owner, 1_000_000n);
    await pool.write.setCeiling([poolCeiling.externalEuint64, poolCeiling.inputProof]);
    const factoringCeiling = await enc64(ctx, factoring.address, ctx.owner, 1_000_000n);
    await factoring.write.setCeiling([factoringCeiling.externalEuint64, factoringCeiling.inputProof]);
    assert.equal(await pool.read.ceilingSet(), true);
    assert.equal(await factoring.read.ceilingSet(), true);

    // Replacing the ceiling keeps the flag true.
    const raised = await enc64(ctx, pool.address, ctx.owner, 2_000_000n);
    await pool.write.setCeiling([raised.externalEuint64, raised.inputProof]);
    assert.equal(await pool.read.ceilingSet(), true);
    // The wired instances from deployLo report true as well.
    assert.equal(await ctx.pool.read.ceilingSet(), true);
    assert.equal(await ctx.factoring.read.ceilingSet(), true);
  });
});
