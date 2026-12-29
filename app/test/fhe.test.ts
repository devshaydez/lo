import { describe, expect, it, vi } from "vitest";

// The live probe found that @fhevm/sdk refuses to build a client until
// setFhevmRuntimeConfig has been called. This test pins the app factory
// to set the empty runtime config once, before creating the client,
// and to pass Sepolia key verification (AUDIT finding 47).
const sdk = vi.hoisted(() => ({
  configured: false,
  calls: [] as string[],
  createArgs: [] as any[],
}));

vi.mock("@fhevm/sdk/viem", () => ({
  hasFhevmRuntimeConfig: () => sdk.configured,
  setFhevmRuntimeConfig: (config: unknown) => {
    sdk.calls.push(`set:${JSON.stringify(config)}`);
    sdk.configured = true;
  },
  createFhevmClient: (args: any) => {
    sdk.calls.push("create");
    sdk.createArgs.push(args);
    if (!sdk.configured) {
      throw new Error("Call setFhevmRuntimeConfig first.");
    }
    return {
      encryptValues: async () => ({
        encryptedValues: ["0x01"],
        inputProof: "0x02",
      }),
    };
  },
}));

vi.mock("@fhevm/sdk/chains", () => ({ bscTestnet: { id: 97 }, sepolia: { id: 11155111 } }));

import { encryptValuesFor } from "../lib/fhe";

describe("fhe client factory", () => {
  it("sets the empty SDK runtime config once before creating the client", async () => {
    const args = {
      contractAddress: "0x0000000000000000000000000000000000000001",
      userAddress: "0x0000000000000000000000000000000000000002",
      values: [{ type: "uint64", value: 1n }],
    };
    await encryptValuesFor(args);
    await encryptValuesFor(args);
    expect(sdk.calls).toEqual(["set:{}", "create", "create"]);
  });

  it("passes Sepolia key verification, since chain 97 has no KMSGeneration", async () => {
    const args = {
      contractAddress: "0x0000000000000000000000000000000000000001",
      userAddress: "0x0000000000000000000000000000000000000002",
      values: [{ type: "uint64", value: 1n }],
    };
    await encryptValuesFor(args);
    const created = sdk.createArgs[sdk.createArgs.length - 1];
    expect(created.chain.id).toBe(97);
    expect(created.options.keyVerification.chain.id).toBe(11155111);
    expect(created.options.keyVerification.client.chain.id).toBe(11155111);
  });
});
