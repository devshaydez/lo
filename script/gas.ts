// Local gas and HCU measurement for Lo. Runs only on the Hardhat FHE mock
// (chain 31337) with the mock token. Numbers are local mock estimates for
// sizing and batch limits, not BSC testnet measurements. Raw output is
// written to docs/gas-local.json.
import { writeFileSync } from 'node:fs';
import {
  connect, deployLo, enc64, encValues, fund, setOperator, issueCredential,
  setPolicy, pay, depositPool, now, increaseTime, receipt,
} from '../test/support.ts';

const connection = await connect();
const ctx = await deployLo(connection);
const entries: any[] = [];

async function measure(name: string, hashPromise: Promise<string>): Promise<string> {
  const hash = await hashPromise;
  const r = await receipt(ctx, hash);
  const hcu = await ctx.fhevm.computeTransactionHCU(hash);
  entries.push({
    function: name,
    gasUsed: Number(r.gasUsed),
    globalHCU: hcu.globalHCU,
    maxHCUDepth: hcu.maxHCUDepth,
  });
  console.log(name, 'gas', r.gasUsed.toString(), 'globalHCU', hcu.globalHCU, 'maxDepth', hcu.maxHCUDepth);
  return hash;
}

// Setup with measurements where the call itself is the product function.
await fund(ctx, ctx.payer, 50_000_000n);
await measure('SpendPolicy.setPolicy', (async () => {
  const enc = await encValues(ctx, ctx.policy.address, ctx.payer, [
    { type: 'euint64', value: 2_000_000n }, { type: 'euint64', value: 50_000_000n },
    { type: 'euint64', value: 0n }, { type: 'euint64', value: 100_000_000n },
    { type: 'ebool', value: true }, { type: 'euint8', value: 1 },
  ]);
  return ctx.policy.write.setPolicy(
    [enc.encryptedValues[0], enc.encryptedValues[1], enc.encryptedValues[2],
     enc.encryptedValues[3], enc.encryptedValues[4], enc.encryptedValues[5],
     30n * 24n * 3600n, enc.inputProof],
    { account: ctx.payer.account },
  );
})());
await measure('CredentialRegistry.issue', (async () => {
  const enc = await encValues(ctx, ctx.registry.address, ctx.issuer, [
    { type: 'ebool', value: true }, { type: 'euint8', value: 2 },
  ]);
  return ctx.registry.write.issue(
    [ctx.contractor.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
    { account: ctx.issuer.account },
  );
})());
await issueCredential(ctx, ctx.contractor2, true, 2);
await measure('Token.setOperator', (async () => {
  const expiry = (await now(ctx)) + 30n * 24n * 3600n;
  return ctx.token.write.setOperator([ctx.router.address, expiry], { account: ctx.payer.account });
})());

await measure('PayrollRouter.pay', pay(ctx, ctx.payer, ctx.contractor, 500_000n));
for (const n of [1, 2]) {
  const targets = Array.from({ length: n }, () => ctx.contractor.account.address);
  const enc = await encValues(ctx, ctx.router.address, ctx.payer,
    targets.map(() => ({ type: 'euint64', value: 10_000n })));
  await measure(`PayrollRouter.payBatch(${n})`, ctx.router.write.payBatch(
    [targets, enc.encryptedValues, enc.inputProof], { account: ctx.payer.account },
  ));
}

await fund(ctx, ctx.lender, 5_000_000n);
await setOperator(ctx, ctx.lender, ctx.pool.address);
await measure('AdvancePool.deposit', (async () => {
  const enc = await enc64(ctx, ctx.pool.address, ctx.lender, 5_000_000n);
  return ctx.pool.write.deposit([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
})());
await measure('AdvancePool.requestAdvance', (async () => {
  const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, 400_000n);
  return ctx.pool.write.requestAdvance(
    [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
    { account: ctx.contractor.account },
  );
})());
await measure('PayrollRouter.pay (waterfall repayment)', pay(ctx, ctx.payer, ctx.contractor, 300_000n));
await measure('AdvancePool.withdraw', (async () => {
  const enc = await enc64(ctx, ctx.pool.address, ctx.lender, 100_000n);
  return ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
})());

// Schedule and execute.
const t = await now(ctx);
const schedEnc = await enc64(ctx, ctx.router.address, ctx.payer, 50_000n);
const schedSim = await ctx.pc.simulateContract({
  address: ctx.router.address, abi: ctx.router.abi, functionName: 'schedule',
  args: [ctx.contractor.account.address, schedEnc.externalEuint64, schedEnc.inputProof, 3600n, t, 1],
  account: ctx.payer.account,
});
await measure('PayrollRouter.schedule', ctx.router.write.schedule(
  [ctx.contractor.account.address, schedEnc.externalEuint64, schedEnc.inputProof, 3600n, t, 1],
  { account: ctx.payer.account },
));
await measure('PayrollRouter.executeScheduled',
  ctx.router.write.executeScheduled([schedSim.result], { account: ctx.keeper.account }));

// Invoice factoring.
await fund(ctx, ctx.lender, 2_000_000n);
await setOperator(ctx, ctx.lender, ctx.factoring.address);
{
  const enc = await enc64(ctx, ctx.factoring.address, ctx.lender, 2_000_000n);
  await ctx.factoring.write.deposit([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
}
const invEnc = await enc64(ctx, ctx.factoring.address, ctx.contractor, 500_000n);
const due = (await now(ctx)) + 30n * 24n * 3600n;
const invSim = await ctx.pc.simulateContract({
  address: ctx.factoring.address, abi: ctx.factoring.abi, functionName: 'issueInvoice',
  args: [ctx.payer.account.address, invEnc.externalEuint64, due, invEnc.inputProof],
  account: ctx.contractor.account,
});
await measure('InvoiceFactoring.issueInvoice', ctx.factoring.write.issueInvoice(
  [ctx.payer.account.address, invEnc.externalEuint64, due, invEnc.inputProof],
  { account: ctx.contractor.account },
));
await measure('InvoiceFactoring.acceptInvoice',
  ctx.factoring.write.acceptInvoice([invSim.result], { account: ctx.payer.account }));
await measure('InvoiceFactoring.advanceAgainstInvoice',
  ctx.factoring.write.advanceAgainstInvoice([invSim.result], { account: ctx.contractor.account }));
await measure('PayrollRouter.payInvoice', (async () => {
  const enc = await enc64(ctx, ctx.router.address, ctx.payer, 500_000n);
  return ctx.router.write.payInvoice([invSim.result, enc.externalEuint64, enc.inputProof], { account: ctx.payer.account });
})());

// Sealed bids with 3 bids.
const jobEnc = await enc64(ctx, ctx.bids.address, ctx.payer, 500_000n);
const deadline = (await now(ctx)) + 60n;
const jobSim = await ctx.pc.simulateContract({
  address: ctx.bids.address, abi: ctx.bids.abi, functionName: 'postJob',
  args: [jobEnc.externalEuint64, deadline, jobEnc.inputProof], account: ctx.payer.account,
});
await measure('SealedBidJobs.postJob', ctx.bids.write.postJob(
  [jobEnc.externalEuint64, deadline, jobEnc.inputProof], { account: ctx.payer.account },
));
for (const [bidder, quote] of [[ctx.contractor, 450_000n], [ctx.contractor2, 400_000n], [ctx.stranger, 600_000n]] as any[]) {
  const enc = await enc64(ctx, ctx.bids.address, bidder, quote);
  await measure('SealedBidJobs.submitBid', ctx.bids.write.submitBid(
    [jobSim.result, enc.externalEuint64, enc.inputProof], { account: bidder.account },
  ));
}
await increaseTime(ctx, 61);
await measure('SealedBidJobs.evaluate(3 bids)',
  ctx.bids.write.evaluate([jobSim.result], { account: ctx.keeper.account }));
await measure('SealedBidJobs.award', ctx.bids.write.award([jobSim.result], { account: ctx.keeper.account }));
{
  const bestBidder = await ctx.bids.read.bestBidderHandle([jobSim.result]);
  const pub = await ctx.fhevm.helpers.decryptPublicAddressWithSignatures({ eaddress: bestBidder });
  await measure('SealedBidJobs.finalizeAward', ctx.bids.write.finalizeAward(
    [jobSim.result, pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
    { account: ctx.keeper.account },
  ));
}

// Auditor delegation and income proof.
await ctx.router.write.setAuditorAccess([ctx.auditor.address], { account: ctx.payer.account });
const expiry = (await now(ctx)) + 86400n;
await measure('AuditorAccess.delegate', ctx.auditor.write.delegate(
  [ctx.accountant.account.address, ctx.router.address, expiry], { account: ctx.payer.account },
));
await measure('AuditorAccess.revoke', ctx.auditor.write.revoke(
  [ctx.accountant.account.address, ctx.router.address], { account: ctx.payer.account },
));
await measure('IncomeProof.prove', (async () => {
  const enc = await enc64(ctx, ctx.incomeProof.address, ctx.contractor, 100_000n);
  return ctx.incomeProof.write.prove(
    [ctx.payer.account.address, ctx.verifier.account.address, enc.externalEuint64, expiry, 'gas check', enc.inputProof],
    { account: ctx.contractor.account },
  );
})());

// Period and epoch public totals.
const periodSim = await ctx.pc.simulateContract({
  address: ctx.periodTotals.address, abi: ctx.periodTotals.abi, functionName: 'closePeriod',
  args: [ctx.payer.account.address], account: ctx.keeper.account,
});
await measure('PeriodTotals.closePeriod',
  ctx.periodTotals.write.closePeriod([ctx.payer.account.address], { account: ctx.keeper.account }));
{
  const handle = await ctx.periodTotals.read.totalHandle([ctx.payer.account.address, periodSim.result]);
  const pub = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handle });
  await measure('PeriodTotals.finalizePeriod', ctx.periodTotals.write.finalizePeriod(
    [ctx.payer.account.address, periodSim.result,
     pub.checkSignaturesArgs.abiEncodedCleartexts, pub.checkSignaturesArgs.decryptionProof],
    { account: ctx.stranger.account },
  ));
}
const epochSim = await ctx.pc.simulateContract({
  address: ctx.pool.address, abi: ctx.pool.abi, functionName: 'closeEpoch', args: [],
  account: ctx.keeper.account,
});
await measure('AdvancePool.closeEpoch', ctx.pool.write.closeEpoch({ account: ctx.keeper.account }));
{
  // Four snapshot handles in contract order: outstanding, deposited,
  // liquidity, cumulative accrued fees. The proof must cover all four.
  const handles = await ctx.pool.read.epochHandles([epochSim.result]);
  const decrypted = await ctx.fhevm.client.decryptPublicValuesWithSignatures({
    encryptedValues: [handles[0], handles[1], handles[2], handles[3]],
  });
  await measure('AdvancePool.finalizeEpoch', ctx.pool.write.finalizeEpoch(
    [epochSim.result,
     decrypted.abiEncodedCleartexts ?? decrypted.checkSignaturesArgs.abiEncodedCleartexts,
     decrypted.decryptionProof ?? decrypted.checkSignaturesArgs.decryptionProof],
    { account: ctx.stranger.account },
  ));
}
// Fee claim after the epoch finalize moved the fee index. The lender
// held the record position at epoch close, so this settles and pays
// their pro-rata share of the advance fee accrued above.
await measure('AdvancePool.claimFees',
  ctx.pool.write.claimFees({ account: ctx.lender.account }));

const output = {
  label: 'Local FHE mock estimates only. Chain 31337, mock confidential token. Not BSC testnet measurements.',
  measuredAt: new Date().toISOString(),
  maxBatch: Number(await ctx.router.read.MAX_BATCH()),
  maxBatchNote: 'Batch of 2 is the measured safe maximum after audit fixes. Batch of 3 estimates above the mock transaction gas cap.',
  entries,
};
writeFileSync('docs/gas-local.json', `${JSON.stringify(output, null, 2)}\n`);
console.log('Wrote docs/gas-local.json with', entries.length, 'entries');
