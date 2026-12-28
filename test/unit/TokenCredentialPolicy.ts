import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, encValues, dec64, decBool, dec8, expectDecryptFails,
  fund, setOperator, balanceOf, issueCredential, setPolicy, pay, runningTotal, lastPayment,
  setupPaying, now, increaseTime, receipt, eventsNamed,
} from '../support.ts';

void describe('C1 mock wrapper usage', async function () {
  const connection = await connect();

  void it('wraps, transfers confidentially and unwraps with public proof', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 1_000_000n);
    assert.equal(await balanceOf(ctx, ctx.payer), 1_000_000n);
    const enc = await enc64(ctx, ctx.token.address, ctx.payer, 250_000n);
    await ctx.token.write.confidentialTransfer(
      [ctx.contractor.account.address, enc.externalEuint64, enc.inputProof],
      { account: ctx.payer.account },
    );
    assert.equal(await balanceOf(ctx, ctx.contractor), 250_000n);
    assert.equal(await balanceOf(ctx, ctx.payer), 750_000n);
    // Over-balance transfer clamps to zero at the token.
    const enc2 = await enc64(ctx, ctx.token.address, ctx.payer, 900_000n);
    await ctx.token.write.confidentialTransfer(
      [ctx.contractor.account.address, enc2.externalEuint64, enc2.inputProof],
      { account: ctx.payer.account },
    );
    assert.equal(await balanceOf(ctx, ctx.contractor), 250_000n);
    // Unwrap two-step: request, public decrypt with signatures, finalize.
    const enc3 = await enc64(ctx, ctx.token.address, ctx.contractor, 100_000n);
    const sim = await ctx.pc.simulateContract({
      address: ctx.token.address, abi: ctx.token.abi, functionName: 'unwrap',
      args: [ctx.contractor.account.address, ctx.contractor.account.address, enc3.externalEuint64, enc3.inputProof],
      account: ctx.contractor.account,
    });
    const requestId = sim.result;
    const hash = await ctx.token.write.unwrap(
      [ctx.contractor.account.address, ctx.contractor.account.address, enc3.externalEuint64, enc3.inputProof],
      { account: ctx.contractor.account },
    );
    const unwrapReceipt = await receipt(ctx, hash);
    assert.equal(await balanceOf(ctx, ctx.contractor), 150_000n);
    const transferEvents = eventsNamed(unwrapReceipt, ctx.token, 'ConfidentialTransfer');
    const burnedHandle = transferEvents[transferEvents.length - 1].amount;
    const pub = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: burnedHandle });
    assert.equal(pub.clearValue, 100_000n);
    const usdBefore = await ctx.usd.read.balanceOf([ctx.contractor.account.address]);
    await ctx.token.write.finalizeUnwrap(
      [requestId, pub.clearValue, pub.checkSignaturesArgs.decryptionProof],
      { account: ctx.stranger.account },
    );
    const usdAfter = await ctx.usd.read.balanceOf([ctx.contractor.account.address]);
    assert.equal(usdAfter - usdBefore, 100_000n);
  });

  void it('operator is valid at the expiry second in the mock and invalid after', async function () {
    const ctx = await deployLo(connection);
    const t = await now(ctx);
    const until = t + 1000n;
    await setOperator(ctx, ctx.payer, ctx.router.address, until);
    // Boundary: mock follows OpenZeppelin source, valid at timestamp == until.
    // Lo code does not rely on this boundary on the deployed wrapper.
    await ctx.connection.provider.request({ method: 'evm_setNextBlockTimestamp', params: [Number(until)] });
    await ctx.connection.provider.request({ method: 'evm_mine', params: [] });
    assert.equal(await ctx.token.read.isOperator([ctx.payer.account.address, ctx.router.address]), true);
    await ctx.connection.provider.request({ method: 'evm_setNextBlockTimestamp', params: [Number(until) + 1] });
    await ctx.connection.provider.request({ method: 'evm_mine', params: [] });
    assert.equal(await ctx.token.read.isOperator([ctx.payer.account.address, ctx.router.address]), false);
  });

  void it('unauthorised reader cannot decrypt a balance', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 500_000n);
    const handle = await ctx.token.read.confidentialBalanceOf([ctx.payer.account.address]);
    await expectDecryptFails(dec64(ctx, ctx.token, handle, ctx.stranger));
  });
});

void describe('C2 CredentialRegistry', async function () {
  const connection = await connect();

  void it('issues approved flag and tier readable by subject and issuer only', async function () {
    const ctx = await deployLo(connection);
    await issueCredential(ctx, ctx.contractor, true, 3);
    const approved = await ctx.registry.read.approvedHandle([ctx.contractor.account.address]);
    const tier = await ctx.registry.read.tierHandle([ctx.contractor.account.address]);
    assert.equal(await decBool(ctx, ctx.registry, approved, ctx.contractor), true);
    assert.equal(await decBool(ctx, ctx.registry, approved, ctx.issuer), true);
    assert.equal(await dec8(ctx, ctx.registry, tier, ctx.contractor), 3);
    await expectDecryptFails(decBool(ctx, ctx.registry, approved, ctx.stranger));
    await expectDecryptFails(dec8(ctx, ctx.registry, tier, ctx.payer));
  });

  void it('non-issuer cannot issue and revoke replaces the handle with false', async function () {
    const ctx = await deployLo(connection);
    const enc = await encValues(ctx, ctx.registry.address, ctx.stranger, [
      { type: 'ebool', value: true }, { type: 'euint8', value: 1 },
    ]);
    await assert.rejects(ctx.registry.write.issue(
      [ctx.contractor.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
      { account: ctx.stranger.account },
    ));
    await issueCredential(ctx, ctx.contractor, true, 2);
    await ctx.registry.write.revoke([ctx.contractor.account.address], { account: ctx.issuer.account });
    const approved = await ctx.registry.read.approvedHandle([ctx.contractor.account.address]);
    assert.equal(await decBool(ctx, ctx.registry, approved, ctx.contractor), false);
  });

  void it('revoked credential clamps the next payment to zero with the same event', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const okHash = await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    const okEvents = eventsNamed(await receipt(ctx, okHash), ctx.router, 'Payment');
    await ctx.registry.write.revoke([ctx.contractor.account.address], { account: ctx.issuer.account });
    const clampedHash = await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    const clampedEvents = eventsNamed(await receipt(ctx, clampedHash), ctx.router, 'Payment');
    assert.equal(okEvents.length, 1);
    assert.equal(clampedEvents.length, 1);
    assert.equal(clampedEvents[0].payer, okEvents[0].payer);
    assert.equal(clampedEvents[0].contractor, okEvents[0].contractor);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 100_000n);
  });
});

void describe('C4 SpendPolicy through the router', async function () {
  const connection = await connect();

  void it('per-payment cap clamps over-limit payment to zero, identical event', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, { perPaymentCap: 200_000n });
    const okHash = await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    const overHash = await pay(ctx, ctx.payer, ctx.contractor, 200_001n);
    assert.equal(eventsNamed(await receipt(ctx, okHash), ctx.router, 'Payment').length, 1);
    assert.equal(eventsNamed(await receipt(ctx, overHash), ctx.router, 'Payment').length, 1);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    assert.equal(await balanceOf(ctx, ctx.contractor), 200_000n);
  });

  void it('window cap clamps after the window budget is spent, then resets after the window', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, { perPaymentCap: 1_000_000n, windowCap: 300_000n, windowLength: 3600n });
    await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    await increaseTime(ctx, 3601);
    await pay(ctx, ctx.payer, ctx.contractor, 200_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 200_000n);
  });

  void it('reserve floor clamps a payment that would breach the floor', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, {
      perPaymentCap: 1_000_000n, windowCap: 5_000_000n,
      treasurySnapshot: 1_000_000n, reserveFloor: 900_000n,
    });
    await pay(ctx, ctx.payer, ctx.contractor, 100_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 100_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 1n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
  });

  void it('credential tier below the required tier clamps, at tier passes', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 20_000_000n);
    await setPolicy(ctx, ctx.payer, { requiredTier: 3 });
    await issueCredential(ctx, ctx.contractor, true, 2);
    await setOperator(ctx, ctx.payer, ctx.router.address);
    await pay(ctx, ctx.payer, ctx.contractor, 50_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    await issueCredential(ctx, ctx.contractor, true, 3);
    await pay(ctx, ctx.payer, ctx.contractor, 50_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 50_000n);
  });

  void it('wraparound attempt near 2^64 clamps instead of wrapping spent', async function () {
    const ctx = await deployLo(connection);
    const max = (1n << 64n) - 1n;
    await setupPaying(ctx, {
      perPaymentCap: max, windowCap: max, treasurySnapshot: max, reserveFloor: 0n,
    });
    await pay(ctx, ctx.payer, ctx.contractor, max - 10n);
    // Payer balance is far below this, so the token clamps the transfer and
    // spent stays zero. The policy candidate itself must not wrap either:
    // a second huge payment still clamps at the token and pays nothing.
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    await pay(ctx, ctx.payer, ctx.contractor, 100n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 100n);
    assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), 100n);
  });

  void it('agent sub-account is bounded by per-transaction and daily caps', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    const enc = await encValues(ctx, ctx.policy.address, ctx.payer, [
      { type: 'euint64', value: 150_000n }, { type: 'euint64', value: 100_000n },
    ]);
    await ctx.policy.write.registerAgent(
      [ctx.agent.account.address, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof],
      { account: ctx.payer.account },
    );
    const payAsAgent = async (amount: bigint) => {
      const e = await enc64(ctx, ctx.router.address, ctx.agent, amount);
      return ctx.router.write.payFrom(
        [ctx.payer.account.address, ctx.contractor.account.address, e.externalEuint64, e.inputProof],
        { account: ctx.agent.account },
      );
    };
    await payAsAgent(100_001n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    await payAsAgent(100_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 100_000n);
    await payAsAgent(60_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
    // Revoked agent cannot spend at all.
    await ctx.policy.write.revokeAgent([ctx.agent.account.address], { account: ctx.payer.account });
    await assert.rejects(payAsAgent(1n));
  });

  void it('policy handles are readable by the payer only', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, { perPaymentCap: 123_456n });
    const handles = await ctx.policy.read.policyHandles([ctx.payer.account.address]);
    assert.equal(await dec64(ctx, ctx.policy, handles[0], ctx.payer), 123_456n);
    await expectDecryptFails(dec64(ctx, ctx.policy, handles[0], ctx.contractor));
    await expectDecryptFails(dec64(ctx, ctx.policy, handles[0], ctx.stranger));
  });

  void it('payer with no policy clamps every positive payment', async function () {
    const ctx = await deployLo(connection);
    await fund(ctx, ctx.payer, 1_000_000n);
    await issueCredential(ctx, ctx.contractor, true, 2);
    await setOperator(ctx, ctx.payer, ctx.router.address);
    await pay(ctx, ctx.payer, ctx.contractor, 10_000n);
    assert.equal(await lastPayment(ctx, ctx.payer, ctx.contractor), 0n);
  });
});
