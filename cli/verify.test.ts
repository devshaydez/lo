import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keccak256 } from 'viem';
import { verifyDeployments, type ChainReader } from './verify.ts';

const ADDRESS = '0x1111111111111111111111111111111111111111';
const CODE = '0x6001600055';
const HASH = keccak256(CODE as `0x${string}`);

function reader(overrides: Partial<ChainReader> = {}): ChainReader {
  return {
    getCode: async () => CODE,
    getReceipt: async () => ({
      status: '0x1',
      to: ADDRESS,
      logs: [{ topics: ['0x' + 'a'.repeat(64)] }],
    }),
    ...overrides,
  };
}

void describe('verify CLI', () => {
  void it('pre-deployment reports nothing deployed, no fake pass', async () => {
    const { deployed, results } = await verifyDeployments({ loContracts: {} }, null);
    assert.equal(deployed, false);
    assert.equal(results[0].status, 'skipped');
    assert.match(results[0].detail, /Nothing deployed yet/);
  });
  void it('deployed fixture passes code hash and tx effects', async () => {
    const { deployed, results } = await verifyDeployments(
      {
        loContracts: { payrollRouter: ADDRESS },
        codeHashes: { payrollRouter: HASH },
        transactions: [
          { label: 'pay', hash: '0x' + 'b'.repeat(64), to: ADDRESS, expectedTopic: '0x' + 'a'.repeat(64) },
        ],
      },
      reader(),
      () => null,
    );
    assert.equal(deployed, true);
    assert.deepEqual(results.map((r) => r.status), ['pass', 'pass']);
  });
  void it('hash mismatch fails, never hardcodes ok', async () => {
    const { results } = await verifyDeployments(
      { loContracts: { payrollRouter: ADDRESS }, codeHashes: { payrollRouter: '0x' + '0'.repeat(64) } },
      reader(),
      () => null,
    );
    assert.equal(results[0].status, 'fail');
  });
  void it('missing code and missing receipt fail', async () => {
    const { results } = await verifyDeployments(
      {
        loContracts: { payrollRouter: ADDRESS },
        transactions: [{ label: 'pay', hash: '0x' + 'b'.repeat(64) }],
      },
      reader({ getCode: async () => '0x', getReceipt: async () => null }),
      () => HASH,
    );
    assert.deepEqual(results.map((r) => r.status), ['fail', 'fail']);
  });
  void it('invalid recorded address fails, never reads as undeployed', async () => {
    const { deployed, results } = await verifyDeployments(
      { loContracts: { payrollRouter: 'not-an-address' } },
      reader(),
      () => null,
    );
    assert.equal(deployed, true);
    assert.equal(results[0].status, 'fail');
  });
  void it('deployed without recorded transactions fails evidence check', async () => {
    const { results } = await verifyDeployments(
      { loContracts: { payrollRouter: ADDRESS }, codeHashes: { payrollRouter: HASH } },
      reader(),
      () => null,
    );
    assert.equal(results.at(-1)?.status, 'fail');
    assert.match(results.at(-1)?.detail ?? '', /no transactions/);
  });
  void it('deployed without RPC fails plainly', async () => {
    const { results } = await verifyDeployments(
      { loContracts: { payrollRouter: ADDRESS } },
      null,
    );
    assert.equal(results[0].status, 'fail');
  });
});
