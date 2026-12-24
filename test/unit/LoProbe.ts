import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

void describe('LoProbe (Phase 0 scaffold)', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [alice] = await viem.getWalletClients();

  void it('adds an encrypted amount and decrypts the total in the FHE mock', async function () {
    const probe = await viem.deployContract('LoProbe');
    const encrypted = await fhevm.helpers.encryptUint64({
      value: 4200n,
      contractAddress: probe.address,
      userAddress: alice.account.address,
    });

    await probe.write.add([encrypted.externalEuint64, encrypted.inputProof]);

    const clear = await fhevm.helpers.decryptUint64({
      euint64: await probe.read.total(),
      contractAddress: probe.address,
      userAddress: alice.account.address,
    });
    assert.equal(clear, 4200n);
  });
});
