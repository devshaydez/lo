import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connect, deployLo, enc64, dec64,
  fund, setOperator, balanceOf, setupPaying, pay, runningTotal, depositPool,
} from '../support.ts';

// Invariant and property tests in the local FHE mock. cleartextDb reads
// bypass the ACL and are used here only to assert conservation across
// contract-held balances that no user is granted. They prove nothing
// about who can decrypt in production; the unit suites cover that.

async function clear64(ctx: any, handle: string): Promise<bigint> {
  if (!handle || /^0x0+$/.test(handle)) return 0n;
  return ctx.fhevm.cleartextDb.readUint64({ euint64: handle });
}

async function tokenBalanceClear(ctx: any, address: string): Promise<bigint> {
  return clear64(ctx, await ctx.token.read.confidentialBalanceOf([address]));
}

void describe('Invariants', async function () {
  const connection = await connect();

  void it('conservation: confidential balances sum to wrapped supply through pay, advance and repay', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 3_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 600_000n);
    const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, 500_000n);
    await ctx.pool.write.requestAdvance(
      [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
      { account: ctx.contractor.account },
    );
    await pay(ctx, ctx.payer, ctx.contractor, 700_000n);
    const accounts = [
      ctx.payer.account.address, ctx.contractor.account.address, ctx.lender.account.address,
      ctx.pool.address, ctx.router.address, ctx.factoring.address,
    ];
    let sum = 0n;
    for (const account of accounts) sum += await tokenBalanceClear(ctx, account);
    const supply = await clear64(ctx, await ctx.token.read.confidentialTotalSupply());
    assert.equal(sum, supply);
    assert.equal(supply, 23_000_000n);
    // Pool liquidity accounting equals the pool token balance.
    const liquidity = await clear64(ctx, await ctx.pool.read.liquidityHandle());
    assert.equal(liquidity, await tokenBalanceClear(ctx, ctx.pool.address));
  });

  void it('outstanding never exceeds the limit at grant and pool never pays more than it holds', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx);
    await depositPool(ctx, ctx.lender, 1_000_000n);
    await pay(ctx, ctx.payer, ctx.contractor, 400_000n);
    const running = await runningTotal(ctx, ctx.payer, ctx.contractor);
    for (const amount of [900_000n, 800_000n, 100_000n, 50_000n]) {
      const liquidityBefore = await clear64(ctx, await ctx.pool.read.liquidityHandle());
      const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, amount);
      await ctx.pool.write.requestAdvance(
        [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
        { account: ctx.contractor.account },
      );
      const outstanding = await clear64(
        ctx,
        await ctx.pool.read.outstandingHandle([ctx.payer.account.address, ctx.contractor.account.address]),
      );
      const liquidityAfter = await clear64(ctx, await ctx.pool.read.liquidityHandle());
      assert.ok(outstanding <= 2n * running, 'outstanding above limit');
      assert.ok(liquidityAfter <= liquidityBefore, 'liquidity grew on advance');
      assert.equal(liquidityAfter, await tokenBalanceClear(ctx, ctx.pool.address));
    }
  });

  void it('seeded property run: JS model matches chain across pay, advance, deposit and withdraw', async function () {
    const ctx = await deployLo(connection);
    await setupPaying(ctx, {
      perPaymentCap: 2_000_000n, windowCap: 100_000_000n, treasurySnapshot: 100_000_000n,
    });
    await depositPool(ctx, ctx.lender, 2_000_000n);

    // Deterministic LCG so failures reproduce exactly.
    let seed = 123456789;
    const rand = (max: number): bigint => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return BigInt(seed % max);
    };

    const model = {
      payer: 20_000_000n,
      contractor: 0n,
      lender: 0n,
      liquidity: 2_000_000n,
      position: 2_000_000n,
      outstanding: 0n,
      running: 0n,
    };

    for (let step = 0; step < 36; step++) {
      const action = Number(rand(4));
      const amount = (rand(90) + 1n) * 10_000n;
      if (action === 0) {
        // Pay with waterfall. Token transfers are all or nothing per leg.
        await pay(ctx, ctx.payer, ctx.contractor, amount);
        const repay = amount < model.outstanding ? amount : model.outstanding;
        const net = amount - repay;
        let repayActual = 0n;
        let netActual = 0n;
        if (model.payer >= repay) { repayActual = repay; model.payer -= repay; }
        if (model.payer >= net) { netActual = net; model.payer -= net; }
        model.contractor += netActual;
        model.liquidity += repayActual;
        model.outstanding -= repayActual < model.outstanding ? repayActual : model.outstanding;
        model.running += repayActual + netActual;
      } else if (action === 1) {
        const enc = await enc64(ctx, ctx.pool.address, ctx.contractor, amount);
        await ctx.pool.write.requestAdvance(
          [ctx.payer.account.address, enc.externalEuint64, enc.inputProof],
          { account: ctx.contractor.account },
        );
        const fee = (amount * 500n) / 10000n;
        const net = amount - fee;
        const headroom = 2n * model.running > model.outstanding
          ? 2n * model.running - model.outstanding : 0n;
        if (amount <= headroom && amount <= 5_000_000n && net <= model.liquidity) {
          model.contractor += net;
          model.liquidity -= net;
          model.outstanding += amount;
        }
      } else if (action === 2) {
        await fund(ctx, ctx.lender, amount);
        await setOperator(ctx, ctx.lender, ctx.pool.address);
        const enc = await enc64(ctx, ctx.pool.address, ctx.lender, amount);
        await ctx.pool.write.deposit([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
        model.liquidity += amount;
        model.position += amount;
      } else {
        const enc = await enc64(ctx, ctx.pool.address, ctx.lender, amount);
        await ctx.pool.write.withdraw([enc.externalEuint64, enc.inputProof], { account: ctx.lender.account });
        if (amount <= model.position && amount <= model.liquidity) {
          model.lender += amount;
          model.liquidity -= amount;
          model.position -= amount;
        }
      }
      const outstandingHandle = await ctx.pool.read.outstandingHandle(
        [ctx.payer.account.address, ctx.contractor.account.address],
      );
      const outstanding = outstandingHandle && !/^0x0+$/.test(outstandingHandle)
        ? await dec64(ctx, ctx.pool, outstandingHandle, ctx.contractor) : 0n;
      assert.equal(outstanding, model.outstanding, `outstanding mismatch at step ${step}`);
      assert.equal(await runningTotal(ctx, ctx.payer, ctx.contractor), model.running, `running mismatch at step ${step}`);
      assert.equal(
        await clear64(ctx, await ctx.pool.read.liquidityHandle()),
        model.liquidity,
        `liquidity mismatch at step ${step}`,
      );
      assert.ok(model.outstanding <= 2n * model.running || model.running === 0n);
    }
    assert.equal(await balanceOf(ctx, ctx.contractor), model.contractor);
    assert.equal(await balanceOf(ctx, ctx.payer), model.payer);
  });
});
