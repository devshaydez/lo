// Script logic tests for the audit deploy and probe work: resume state
// machine, receipt assertion, approval refusal flags, renounce never
// AuditorAccess, read-back wiring check, ceiling encryption call shape
// and the probe checklist. Mocks only, plus one local FHE mock run of
// the operator probe contract. No testnet transaction anywhere here.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CONTRACT_SETTERS,
  STAGED_SEQUENCE,
  SYSTEM_CONTRACT_KEYS,
  ZERO_ADDRESS,
  assertReceiptSuccess,
  assertRenounceAllowed,
  auditorAccessBytecodeRecord,
  classifyExisting,
  emptyDeployState,
  evaluateGasPreflight,
  encryptUint64WithSdk,
  evaluateReadback,
  functionAbi,
  missingRequiredFunctions,
  parseDeployParameters,
  planRenounce,
  recordStep,
  recordTransaction,
  remainingSteps,
  requireApproval,
  validateResumeParameters,
} from '../../script/deploy-lib.ts';
import {
  CHAIN_ONLY_PENDING_STEP_IDS,
  PROBE_FUND_AMOUNT,
  PROBE_MULDIV_CHUNK,
  PROBE_MULDIV_DIVISOR,
  PROBE_MULDIV_POSITION,
  PROBE_STEPS,
  probeMulDivExpected,
  emptyProbeRecord,
  evaluateExpiryBoundary,
  evaluateHolderGasPreflight,
  holderFundingNeeded,
  markChainOnlyPending,
  probeChainOnly,
  nextProbeStep,
  normalizeClearValue,
  normalizeClearValues,
  probeComplete,
  probeGate,
  recordProbeStep,
} from '../../script/probe-lib.ts';
import { connect, dec64, enc64, fund, setOperator } from '../support.ts';

const DEPLOYER = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x2222222222222222222222222222222222222222';

function existingWithStage(stage: string): any {
  const state = emptyDeployState();
  state.stage = stage;
  return {
    loContracts: { payrollRouter: ROUTER, auditorAccess: '0x3333333333333333333333333333333333333333' },
    deployState: state,
    deployer: DEPLOYER,
    parameters: { keeper: '0x4444444444444444444444444444444444444444' },
    transactions: [],
  };
}

void describe('deploy script logic (audit findings 1, 2 and 4)', function () {
  void it('refuses without the exact Shay approval flag', function () {
    assert.throws(() => requireApproval({}, 'LO_ALLOW_TESTNET_DEPLOY', 'deploy'), /Refusing/);
    assert.throws(
      () => requireApproval({ LO_ALLOW_TESTNET_DEPLOY: 'yes' }, 'LO_ALLOW_TESTNET_DEPLOY', 'deploy'),
      /Refusing/,
    );
    requireApproval({ LO_ALLOW_TESTNET_DEPLOY: 'shay-approved' }, 'LO_ALLOW_TESTNET_DEPLOY', 'deploy');
    requireApproval({ LO_ALLOW_TESTNET_RENOUNCE: 'shay-approved' }, 'LO_ALLOW_TESTNET_RENOUNCE', 'renounce');
    assert.throws(
      () => requireApproval({ LO_ALLOW_TESTNET_DEPLOY: 'shay-approved' }, 'LO_ALLOW_TESTNET_RENOUNCE', 'renounce'),
      /Refusing/,
    );
  });

  void it('deploy parameter defaults are the values Shay approved on 2026-12-29', function () {
    const params = parseDeployParameters({});
    assert.equal(params.multiplier, 2n);
    assert.equal(params.feeBps, 500n);
    assert.equal(params.advanceRateBps, 8000n);
    assert.equal(params.ceiling, 1_000_000_000_000n);
    assert.equal(params.invoiceCeiling, 1_000_000_000_000n);
  });

  void it('invoice ceiling default is explicit and never inherits the pool ceiling', function () {
    const poolOnly = parseDeployParameters({ LO_CEILING: '7000000' });
    assert.equal(poolOnly.ceiling, 7_000_000n);
    assert.equal(poolOnly.invoiceCeiling, 1_000_000_000_000n);
    const invoiceOnly = parseDeployParameters({ LO_INVOICE_CEILING: '9000000' });
    assert.equal(invoiceOnly.ceiling, 1_000_000_000_000n);
    assert.equal(invoiceOnly.invoiceCeiling, 9_000_000n);
    assert.throws(() => parseDeployParameters({ LO_CEILING: '1000000000000001' }), /LO_CEILING/);
    assert.throws(() => parseDeployParameters({ LO_INVOICE_CEILING: '0' }), /LO_INVOICE_CEILING/);
  });

  void it('gas preflight refuses zero tBNB on keeper, issuer or deployer', function () {
    const funded = [
      { role: 'deployer' as const, address: DEPLOYER, balanceWei: 1n },
      { role: 'keeper' as const, address: ROUTER, balanceWei: 1n },
      { role: 'issuer' as const, address: '0x3333333333333333333333333333333333333333', balanceWei: 1n },
    ];
    assert.deepEqual(evaluateGasPreflight(funded), []);
    const keeperEmpty = evaluateGasPreflight(
      funded.map((w) => (w.role === 'keeper' ? { ...w, balanceWei: 0n } : w)),
    );
    assert.equal(keeperEmpty.length, 1);
    assert.match(keeperEmpty[0], /Keeper .* holds 0 tBNB.*renounce freezes/);
    const issuerEmpty = evaluateGasPreflight(
      funded.map((w) => (w.role === 'issuer' ? { ...w, balanceWei: 0n } : w)),
    );
    assert.equal(issuerEmpty.length, 1);
    assert.match(issuerEmpty[0], /Issuer .* holds 0 tBNB.*renounce freezes/);
    const allEmpty = evaluateGasPreflight(funded.map((w) => ({ ...w, balanceWei: 0n })));
    assert.equal(allEmpty.length, 3);
  });

  void it('encrypts the ceiling with the SDK encryptValues shape from app/lib/fhe.ts', async function () {
    const calls: any[] = [];
    const client = {
      encryptValues: async (input: any) => {
        calls.push(input);
        return { encryptedValues: ['0xabc'], inputProof: '0xproof' };
      },
    };
    const enc = await encryptUint64WithSdk({
      client,
      contractAddress: ROUTER,
      userAddress: DEPLOYER,
      value: 5_000_000n,
    });
    assert.deepEqual(calls, [
      {
        values: [{ type: 'euint64', value: 5_000_000n }],
        contractAddress: ROUTER,
        userAddress: DEPLOYER,
      },
    ]);
    assert.deepEqual(enc, { externalEuint64: '0xabc', inputProof: '0xproof' });
    await assert.rejects(
      encryptUint64WithSdk({
        client: { encryptValues: async () => ({ encryptedValues: [], inputProof: '' }) },
        contractAddress: ROUTER,
        userAddress: DEPLOYER,
        value: 1n,
      }),
      /Refusing to send setCeiling/,
    );
  });

  void it('asserts receipt success and names the failed step', function () {
    assertReceiptSuccess('wire:pool-router', { status: 'success' });
    assert.throws(() => assertReceiptSuccess('wire:pool-router', { status: 'reverted' }), /wire:pool-router.*reverted/);
    assert.throws(() => assertReceiptSuccess('wire:pool-router', null), /no transaction receipt/);
  });

  void it('resume state machine: fresh, resume, refuse second deploy, renounce stages', function () {
    assert.equal(classifyExisting({}, 'deploy').action, 'fresh');
    assert.equal(classifyExisting({ loContracts: {} }, 'deploy').action, 'fresh');
    assert.equal(classifyExisting({}, 'renounce').action, 'refuse');
    assert.equal(classifyExisting(existingWithStage('deploying'), 'deploy').action, 'resume');
    assert.equal(classifyExisting(existingWithStage('deploying'), 'renounce').action, 'refuse');
    const done = existingWithStage('deploy-complete-awaiting-e2e-and-renounce');
    assert.equal(classifyExisting(done, 'deploy').action, 'refuse');
    assert.match(classifyExisting(done, 'deploy').reason, /second full deploy/);
    assert.equal(classifyExisting(done, 'renounce').action, 'renounce');
    assert.equal(classifyExisting(existingWithStage('renouncing'), 'renounce').action, 'resume-renounce');
    assert.equal(classifyExisting(existingWithStage('renouncing'), 'deploy').action, 'refuse');
    assert.equal(classifyExisting(existingWithStage('complete'), 'deploy').action, 'refuse');
    assert.equal(classifyExisting(existingWithStage('complete'), 'renounce').action, 'refuse');
    assert.equal(
      classifyExisting({ loContracts: { payrollRouter: ROUTER } }, 'deploy').action,
      'refuse',
    );
  });

  void it('resume skips completed steps and refuses changed parameters', function () {
    const state = emptyDeployState();
    recordStep(state, 'deploy:payrollRouter');
    recordStep(state, 'wire:pool-router');
    recordStep(state, 'wire:pool-router');
    assert.deepEqual(state.completedSteps, ['deploy:payrollRouter', 'wire:pool-router']);
    assert.deepEqual(
      remainingSteps(state, ['deploy:payrollRouter', 'wire:pool-router', 'wire:issuer']),
      ['wire:issuer'],
    );
    const transactions: Array<{ label: string; hash: string }> = [];
    recordTransaction(transactions, 'wire:issuer', '0x1');
    recordTransaction(transactions, 'wire:issuer', '0x2');
    assert.deepEqual(transactions, [{ label: 'wire:issuer', hash: '0x2' }]);
    assert.deepEqual(validateResumeParameters({ keeper: '0xa' }, { keeper: '0xa' }), []);
    assert.equal(validateResumeParameters({ keeper: '0xa' }, { keeper: '0xb' }).length, 1);
  });

  void it('read-back check lists plain failures and failed steps, unreadable ceilingSet fails', function () {
    const result = evaluateReadback([
      { label: 'advancePool.router', step: 'wire:pool-router', expected: ROUTER, actual: ROUTER.toLowerCase(), kind: 'address' },
      { label: 'payrollRouter.advancePool', step: 'wire:router-pool', expected: ROUTER, actual: ZERO_ADDRESS, kind: 'address' },
      { label: 'credentialRegistry.isIssuer(issuer)', step: 'wire:issuer', expected: 'true', actual: 'false', kind: 'bool' },
      { label: 'advancePool ceiling handle set', step: 'wire:pool-ceiling', expected: 'nonzero handle', actual: '0x' + '0'.repeat(64), kind: 'nonzero-handle' },
      { label: 'invoiceFactoring ceiling ceilingSet flag', step: 'wire:invoice-ceiling', expected: 'true', actual: undefined, kind: 'bool' },
      { label: 'periodTotals.keeper', step: 'wire:period-keeper', expected: ROUTER, actual: undefined, kind: 'address' },
    ]);
    assert.equal(result.failures.length, 5);
    assert.match(result.failures[0], /payrollRouter\.advancePool: expected/);
    assert.match(result.failures[3], /ceilingSet flag: expected true, read back unreadable/);
    assert.deepEqual(result.failedSteps, ['wire:router-pool', 'wire:issuer', 'wire:pool-ceiling', 'wire:invoice-ceiling', 'wire:period-keeper']);
    assert.deepEqual(result.warnings, []);
    const clean = evaluateReadback([
      { label: 'advancePool.router', expected: ROUTER, actual: ROUTER, kind: 'address' },
    ]);
    assert.deepEqual(clean, { failures: [], warnings: [], failedSteps: [] });
  });

  void it('renounce plan never includes AuditorAccess and hard refuses it', function () {
    assert.throws(() => assertRenounceAllowed('auditorAccess'), /Refusing to renounce.*AuditorAccess/);
    assert.throws(() => assertRenounceAllowed('token'), /unknown contract key/);
    for (const key of SYSTEM_CONTRACT_KEYS) assertRenounceAllowed(key);
    assert.equal((SYSTEM_CONTRACT_KEYS as readonly string[]).includes('auditorAccess'), false);
    const addresses: Record<string, string> = {};
    const owners: Record<string, string> = {};
    SYSTEM_CONTRACT_KEYS.forEach((key, index) => {
      addresses[key] = `0x${String(index + 1).repeat(40)}`;
      owners[key] = DEPLOYER;
    });
    addresses.auditorAccess = '0x3333333333333333333333333333333333333333';
    owners.auditorAccess = DEPLOYER;
    const plan = planRenounce(addresses, owners, DEPLOYER);
    assert.deepEqual(plan.toRenounce, [...SYSTEM_CONTRACT_KEYS]);
    assert.deepEqual(plan.failures, []);
    // Resume: already renounced contracts are skipped, foreign owners fail.
    owners.advancePool = ZERO_ADDRESS;
    owners.payrollRouter = '0x9999999999999999999999999999999999999999';
    const resumed = planRenounce(addresses, owners, DEPLOYER);
    assert.deepEqual(resumed.alreadyRenounced, ['advancePool']);
    assert.equal(resumed.toRenounce.includes('advancePool'), false);
    assert.equal(resumed.failures.length, 1);
    assert.match(resumed.failures[0], /payrollRouter.*not the deployer/);
  });

  void it('staged sequence sets keeper and issuer, verifies, runs end to end, then renounces', function () {
    const order = [...STAGED_SEQUENCE];
    assert.ok(order.indexOf('set-keeper-and-issuer') < order.indexOf('verify-wiring-readback'));
    assert.ok(order.indexOf('verify-wiring-readback') < order.indexOf('end-to-end-run'));
    assert.ok(order.indexOf('end-to-end-run') < order.indexOf('renounce-system-contracts'));
    assert.equal(order[order.length - 1], 'renounce-system-contracts');
  });

  void it('central registry carries the ceiling, ceilingSet and keeper names', function () {
    assert.equal(CONTRACT_SETTERS.advancePool.setCeiling, 'setCeiling');
    assert.equal(CONTRACT_SETTERS.invoiceFactoring.setCeiling, 'setCeiling');
    assert.equal(CONTRACT_SETTERS.payrollRouter.setKeeper, 'setKeeper');
    const ceilingAbi: any = functionAbi('setCeiling');
    assert.deepEqual(ceilingAbi[0].inputs.map((input: any) => input.type), ['bytes32', 'bytes']);
    const ceilingSetAbi: any = functionAbi('ceilingSet');
    assert.deepEqual(ceilingSetAbi[0].outputs.map((output: any) => output.type), ['bool']);
    assert.throws(() => functionAbi('setSomethingElse'), /No ABI fragment/);
  });

  void it('preflight requires both ceilings, both ceilingSet flags and the router keeper', function () {
    assert.deepEqual(missingRequiredFunctions(() => true), []);
    const missing = missingRequiredFunctions(
      (key, functionName) => !(key === 'invoiceFactoring' && functionName === 'ceilingSet'),
    );
    assert.equal(missing.length, 1);
    assert.equal(missing[0].label, 'InvoiceFactoring ceilingSet flag');
    const all = missingRequiredFunctions(() => false).map((entry) => `${entry.key}.${entry.functionName}`);
    assert.ok(all.includes('advancePool.ceilingSet'));
    assert.ok(all.includes('invoiceFactoring.setCeiling'));
    assert.ok(all.includes('payrollRouter.setKeeper'));
    assert.ok(all.includes('payrollRouter.keeper'));
  });

  void it('records AuditorAccess creation bytecode for app auditor setup', function () {
    assert.deepEqual(auditorAccessBytecodeRecord('0x60006000'), {
      auditorAccessBytecode: '0x60006000',
    });
    assert.throws(() => auditorAccessBytecodeRecord(''), /creation bytecode/);
    assert.throws(() => auditorAccessBytecodeRecord('0x'), /creation bytecode/);
    assert.throws(() => auditorAccessBytecodeRecord('not-hex'), /creation bytecode/);
  });
});

void describe('ClearValue normalization (audit finding 49)', function () {
  // Fixtures mirror the SDK ClearValue class: value, type without the e
  // prefix, handle, typedValue, and a value-hiding toString.
  function clearValue(type: string, value: unknown) {
    return {
      get value() { return value; },
      get type() { return type; },
      get handle() { return { fheType: `e${type}` }; },
      get typedValue() { return { type, value }; },
      toString() { return `ClearValue<e${type}>`; },
    };
  }

  void it('normalizes euint64, ebool and eaddress ClearValues to plain values', function () {
    assert.equal(normalizeClearValue(clearValue('uint64', 20000n)), 20000n);
    assert.equal(normalizeClearValue(clearValue('bool', true)), true);
    assert.equal(
      normalizeClearValue(clearValue('address', '0x1111111111111111111111111111111111111111')),
      '0x1111111111111111111111111111111111111111',
    );
    // SDK returns number for euint8/16/32; consumers get bigint.
    assert.equal(normalizeClearValue(clearValue('uint32', 7)), 7n);
    assert.deepEqual(
      normalizeClearValues([clearValue('uint64', 1n), clearValue('bool', false)]),
      [1n, false],
    );
    // The exact live failure: BigInt over the normalized value works.
    assert.equal(BigInt(String(normalizeClearValue(clearValue('uint64', 20000n)))), 20000n);
  });

  void it('passes plain values through and refuses unreadable ones', function () {
    assert.equal(normalizeClearValue(5n), 5n);
    assert.equal(normalizeClearValue(false), false);
    assert.equal(normalizeClearValue('0xabc'), '0xabc');
    assert.equal(normalizeClearValue(9), 9n);
    assert.throws(() => normalizeClearValue(null), /cannot read/);
    assert.throws(() => normalizeClearValue(undefined), /cannot read/);
  });
});

void describe('probe script logic (audit finding 3)', function () {
  void it('refuses BSC testnet without the Shay approval flag, dry-runs locally', function () {
    assert.equal(probeGate({ wantsBscTestnet: true, env: {} }).action, 'refuse');
    assert.equal(
      probeGate({ wantsBscTestnet: true, env: { LO_ALLOW_TESTNET_PROBE: 'yes' } }).action,
      'refuse',
    );
    assert.equal(
      probeGate({ wantsBscTestnet: false, chainId: 97, env: {} }).action,
      'refuse',
    );
    assert.equal(
      probeGate({ wantsBscTestnet: true, chainId: 97, env: { LO_ALLOW_TESTNET_PROBE: 'shay-approved' } }).action,
      'run',
    );
    assert.equal(probeGate({ wantsBscTestnet: false, chainId: 31337, env: {} }).action, 'dry-run');
    assert.equal(probeGate({ wantsBscTestnet: false, chainId: 1, env: {} }).action, 'refuse');
  });

  void it('checklist order, recording, resume and completion', function () {
    assert.deepEqual(
      PROBE_STEPS.map((step) => step.id),
      [
        'privy-sign-in-wallet',
        'drip',
        'encrypt-values-accepted',
        'operator-handle-usable',
        'fhe-muldiv',
        'operator-expiry-boundary',
        'user-decrypt',
        'delegate-and-revoke',
      ],
    );
    const record = emptyProbeRecord(97);
    assert.equal(nextProbeStep(record)?.id, 'privy-sign-in-wallet');
    assert.equal(probeComplete(record), false);
    recordProbeStep(record, 'privy-sign-in-wallet', { status: 'passed', detail: 'wallet created' });
    recordProbeStep(record, 'drip', { status: 'failed', detail: 'zero balance' });
    assert.equal(nextProbeStep(record)?.id, 'drip');
    assert.match(record.steps.drip.nextStep ?? '', /drip/);
    recordProbeStep(record, 'drip', { status: 'passed', detail: 'funded' });
    assert.equal(record.steps.drip.nextStep, undefined);
    for (const step of PROBE_STEPS.slice(2)) {
      recordProbeStep(record, step.id, { status: 'passed', detail: 'ok' });
    }
    assert.equal(nextProbeStep(record), null);
    assert.equal(probeComplete(record), true);
    assert.throws(
      () => recordProbeStep(record, 'nope', { status: 'passed', detail: 'x' }),
      /Unknown probe step/,
    );
  });

  void it('chain-only mode records Privy steps pending and runs chain steps first', function () {
    assert.equal(probeChainOnly({}), false);
    assert.equal(probeChainOnly({ LO_PROBE_CHAIN_ONLY: 'yes' }), false);
    assert.equal(probeChainOnly({ LO_PROBE_CHAIN_ONLY: 'shay-approved' }), true);
    const record = emptyProbeRecord(97);
    assert.deepEqual(markChainOnlyPending(record), CHAIN_ONLY_PENDING_STEP_IDS);
    for (const stepId of CHAIN_ONLY_PENDING_STEP_IDS) {
      assert.equal(record.steps[stepId].status, 'pending');
      assert.match(record.steps[stepId].detail, /Privy app is not created yet/);
    }
    // Pending is not passed: completion still requires the Privy steps,
    // and a plain rerun starts at step 1 again.
    assert.equal(probeComplete(record), false);
    assert.equal(nextProbeStep(record)?.id, 'privy-sign-in-wallet');
    assert.equal(
      nextProbeStep(record, { skipStepIds: CHAIN_ONLY_PENDING_STEP_IDS })?.id,
      'encrypt-values-accepted',
    );
    for (const step of PROBE_STEPS.slice(2)) {
      recordProbeStep(record, step.id, { status: 'passed', detail: 'ok' });
    }
    assert.equal(nextProbeStep(record, { skipStepIds: CHAIN_ONLY_PENDING_STEP_IDS }), null);
    assert.equal(probeComplete(record), false);
    // Later Privy rerun passes steps 1 and 2 normally.
    recordProbeStep(record, 'privy-sign-in-wallet', { status: 'passed', detail: 'wallet created' });
    recordProbeStep(record, 'drip', { status: 'passed', detail: 'funded' });
    assert.equal(probeComplete(record), true);
    // Already passed Privy steps are never marked back to pending.
    assert.deepEqual(markChainOnlyPending(record), []);
    assert.equal(record.steps.drip.status, 'passed');
  });

  void it('holder funding runs only without a balance handle', function () {
    assert.equal(holderFundingNeeded(null), true);
    assert.equal(holderFundingNeeded(undefined), true);
    assert.equal(holderFundingNeeded(''), true);
    assert.equal(
      holderFundingNeeded('0x0000000000000000000000000000000000000000000000000000000000000000'),
      true,
    );
    assert.equal(
      holderFundingNeeded('0x1111111111111111111111111111111111111111111111111111111111111111'),
      false,
    );
    assert.equal(PROBE_FUND_AMOUNT, 100_000n);
  });

  void it('chain-only gas preflight refuses a zero tBNB holder by address', function () {
    const holder = '0x1111111111111111111111111111111111111111';
    const refused = evaluateHolderGasPreflight({ holderAddress: holder, balanceWei: 0n });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, new RegExp(holder));
    assert.match(refused.reason, /zero tBNB/);
    assert.equal(evaluateHolderGasPreflight({ holderAddress: holder, balanceWei: 1n }).ok, true);
  });

  void it('mulDiv probe values give an exact nonzero expected result', function () {
    // Position 2,000,000 times chunk 10,000,000,000 over divisor 1e12
    // is exactly 20,000, with no remainder, so the staged probe step
    // cannot pass on a floored or zero result by accident.
    assert.equal((PROBE_MULDIV_POSITION * PROBE_MULDIV_CHUNK) % PROBE_MULDIV_DIVISOR, 0n);
    assert.equal(probeMulDivExpected(), 20_000n);
    assert.equal(PROBE_MULDIV_DIVISOR, 1_000_000_000_000n);
  });

  void it('expiry boundary only passes on the exact second', function () {
    assert.equal(
      evaluateExpiryBoundary({ until: 100, observedBlockTimestamp: 100, isOperator: true }).status,
      'passed',
    );
    assert.equal(
      evaluateExpiryBoundary({ until: 100, observedBlockTimestamp: 100, isOperator: false }).status,
      'passed',
    );
    assert.equal(
      evaluateExpiryBoundary({ until: 100, observedBlockTimestamp: 103, isOperator: false }).status,
      'inconclusive',
    );
    assert.equal(
      evaluateExpiryBoundary({ until: 100, observedBlockTimestamp: 103, isOperator: true }).status,
      'failed',
    );
    assert.equal(
      evaluateExpiryBoundary({ until: 100, observedBlockTimestamp: 99, isOperator: true }).status,
      'inconclusive',
    );
  });
});

void describe('LoOperatorProbe (local FHE mock)', async function () {
  const connection = await connect();

  void it('as operator, transfers and FHE.adds the returned handle, deployer decrypts the total', async function () {
    const { viem } = connection;
    const [holder, recipient, stranger] = await viem.getWalletClients();
    const usd = await viem.deployContract('MockUSD');
    const token = await viem.deployContract('MockConfidentialToken', [usd.address]);
    const probe = await viem.deployContract('LoOperatorProbe', [token.address]);
    const ctx: any = { connection, fhevm: connection.fhevm, viem, pc: await viem.getPublicClient(), usd, token };

    await fund(ctx, holder, 10_000n);
    await setOperator(ctx, holder, probe.address);
    assert.equal(
      await token.read.isOperator([holder.account.address, probe.address]),
      true,
    );

    const enc = await enc64(ctx, probe.address, holder, 1_000n);
    await probe.write.run(
      [holder.account.address, recipient.account.address, enc.externalEuint64, enc.inputProof],
      { account: holder.account },
    );
    assert.equal(await probe.read.hasResult(), true);
    const totalHandle = await probe.read.probeTotalHandle();
    assert.equal(await dec64(ctx, probe, totalHandle, holder), 1_000n);
    const transferredHandle = await probe.read.lastTransferredHandle();
    assert.equal(await dec64(ctx, probe, transferredHandle, holder), 1_000n);

    // Only the deployer may run the probe.
    const enc2 = await enc64(ctx, probe.address, stranger, 1n);
    await assert.rejects(
      probe.write.run(
        [holder.account.address, recipient.account.address, enc2.externalEuint64, enc2.inputProof],
        { account: stranger.account },
      ),
    );
  });
});

describe('preferIpv4FirstDns (AUDIT finding 48)', () => {
  it('sets ipv4first on the dns module', async () => {
    const { preferIpv4FirstDns } = await import('../../script/node-runtime.ts');
    const orders: string[] = [];
    const ok = preferIpv4FirstDns({
      setDefaultResultOrder: (order: string) => orders.push(order),
    });
    assert.equal(ok, true);
    assert.deepEqual(orders, ['ipv4first']);
  });

  it('is guarded when the runtime lacks or rejects the setter', async () => {
    const { preferIpv4FirstDns } = await import('../../script/node-runtime.ts');
    assert.equal(preferIpv4FirstDns({}), false);
    assert.equal(
      preferIpv4FirstDns({
        setDefaultResultOrder: () => {
          throw new Error('unsupported');
        },
      }),
      false,
    );
  });
});

describe('exitAfterMain (AUDIT finding 50)', () => {
  it('exits 0 after a successful main and 1 after a failing one, error unmasked', async () => {
    const { exitAfterMain } = await import('../../script/node-runtime.ts');
    const codes: number[] = [];
    const logged: unknown[] = [];
    const deps = {
      exit: (code: number) => codes.push(code),
      logError: (error: unknown) => logged.push(error),
      flush: async () => {},
    };
    await exitAfterMain(async () => {}, deps);
    const boom = new Error('probe step failed');
    await exitAfterMain(async () => {
      throw boom;
    }, deps);
    assert.deepEqual(codes, [0, 1]);
    assert.deepEqual(logged, [boom]);
  });
});
