import { describe, expect, it } from "vitest";
import { decodeFunctionData, keccak256, toHex } from "viem";
import { CONTRACT_ACTIONS, type ContractAction } from "../lib/contracts";
import { buildConfig, type AppConfig } from "../lib/config";
import {
  ExecutionError,
  executeContractAction,
  type ExecuteDeps,
} from "../lib/execute";
import * as abis from "../lib/abis";
import { usdcMockAbi } from "../lib/abi-names";
import type { LoWallet } from "../components/wallet-context";

const SENDER = "0x1111111111111111111111111111111111111111";
const COUNTERPARTY = "0x2222222222222222222222222222222222222222";
const AUDITOR = "0x3333333333333333333333333333333333333333";
const NOW = 1_800_000_000; // fixed clock for date fields

const CONTRACT_ADDRESSES: Record<string, string> = {
  token: "0x1000000000000000000000000000000000000001",
  credentialRegistry: "0x1000000000000000000000000000000000000002",
  spendPolicy: "0x1000000000000000000000000000000000000003",
  payrollRouter: "0x1000000000000000000000000000000000000004",
  advancePool: "0x1000000000000000000000000000000000000005",
  invoiceFactoring: "0x1000000000000000000000000000000000000006",
  sealedBidJobs: "0x1000000000000000000000000000000000000007",
  auditorAccess: AUDITOR,
  incomeProof: "0x1000000000000000000000000000000000000009",
  periodTotals: "0x1000000000000000000000000000000000000010",
};

function testConfig(): AppConfig {
  return buildConfig(
    { NEXT_PUBLIC_PRIVY_APP_ID: "test-app" },
    {
      loContracts: CONTRACT_ADDRESSES,
      zamaInfrastructure: {
        USDCMock: "0x2000000000000000000000000000000000000001",
      },
      auditorAccessBytecode: "0x60006000",
    },
  );
}

type Sent = { to: string | null; data: string };

const UNWRAP_REQUEST_ID = "0x" + "ef".repeat(32);

function topicAddress(address: string): string {
  return "0x" + "0".repeat(24) + address.slice(2).toLowerCase();
}

function unwrapReceiptLog() {
  return {
    address: CONTRACT_ADDRESSES.token,
    topics: [
      keccak256(toHex("UnwrapRequested(address,bytes32)")),
      topicAddress(SENDER),
    ],
    data: UNWRAP_REQUEST_ID,
  };
}

function periodClosedReceiptLog(periodId: bigint) {
  return {
    address: CONTRACT_ADDRESSES.periodTotals,
    topics: [
      keccak256(toHex("PeriodClosed(address,uint256)")),
      topicAddress(SENDER),
      "0x" + periodId.toString(16).padStart(64, "0"),
    ],
    data: "0x",
  };
}

function harness(overrides: Partial<ExecuteDeps> = {}) {
  const sent: Sent[] = [];
  let counter = 0;
  const wallet: LoWallet = {
    ready: true,
    authenticated: true,
    senderAddress: SENDER,
    email: "payer@example.com",
    signIn: null,
    signOut: null,
    sendTransaction: async ({ to, data }) => {
      sent.push({ to, data });
      counter += 1;
      return "0x" + counter.toString(16).padStart(64, "0");
    },
    getSigner: null,
    getAccessToken: async () => "test-token",
  };
  const deps: Partial<ExecuteDeps> = {
    encrypt: async ({ values }) => ({
      encryptedValues: values.map(
        (_, i) => "0x" + (i + 1).toString(16).padStart(64, "0"),
      ),
      inputProof: "0x1234",
    }),
    resolveEmail: async (email) => {
      if (email.endsWith("@example.com")) return COUNTERPARTY;
      throw new Error(`No bound account for ${email}. Nothing was sent.`);
    },
    waitReceipt: async () => ({
      status: "success" as const,
      contractAddress: AUDITOR,
      logs: [unwrapReceiptLog(), periodClosedReceiptLog(3n)],
    }),
    readContract: async ({ functionName }) => {
      if (functionName === "expiryOf") return 0n;
      if (functionName === "currentPeriodOf") return 4n;
      if (functionName === "periodInfo") return [true, false, 0n];
      if (functionName === "currentEpoch") return 2n;
      if (functionName === "epochInfo") return [true, false, true, 0n, 0n, 0n, 0n];
      if (functionName === "epochHandles")
        return [1, 2, 3, 4].map((i) => "0x" + i.toString(16).padStart(64, "0"));
      return "0x" + "ab".repeat(32);
    },
    simulate: async () => "0x" + "cd".repeat(32),
    publicDecrypt: async () => ({
      clearValues: [1000000n],
      abiEncodedCleartexts: "0x" + "00".repeat(32),
      decryptionProof: "0x5678",
    }),
    nowSeconds: () => NOW,
    ...overrides,
  };
  return { sent, wallet, deps };
}

function fieldsFor(action: ContractAction): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const field of action.plainInputs) {
    if (field.includes("email")) fields[field] = "person@example.com";
    else if (/date|deadline/i.test(field)) fields[field] = "2027-06-01";
    else if (field === "amount") fields[field] = "25";
    else if (field.includes("operator expiry")) fields[field] = "30";
    else if (field.includes("interval")) fields[field] = "86400";
    else if (field.includes("executions")) fields[field] = "3";
    else if (field.includes("window length")) fields[field] = "604800";
    else if (field.includes("auditor access address")) fields[field] = AUDITOR;
    else if (field.includes("contracts in scope")) fields[field] = "";
    else if (field === "label") fields[field] = "rent check";
    else fields[field] = "1";
  }
  for (const field of action.encryptedInputs) {
    if (field.includes("true or false")) fields[`enc:${field}`] = "true";
    else if (field.includes("tier")) fields[`enc:${field}`] = "1";
    else fields[`enc:${field}`] = "10";
  }
  if (action.id === "pay-batch") {
    fields["csv"] = "a@example.com,10\nb@example.com,20";
  }
  return fields;
}

const ALL_ABIS: unknown[] = [
  ...Object.values(abis),
  usdcMockAbi,
];

function functionNames(sent: Sent[]): string[] {
  return sent.map((tx) => {
    if (tx.to === null) return "deploy";
    for (const abi of ALL_ABIS) {
      try {
        const decoded = decodeFunctionData({
          abi: abi as never,
          data: tx.data as `0x${string}`,
        });
        return decoded.functionName;
      } catch {
        // try the next ABI
      }
    }
    return "unknown";
  });
}

describe("every contract action has an execution path", () => {
  for (const action of CONTRACT_ACTIONS) {
    it(`${action.id} executes and confirms`, async () => {
      const { sent, wallet, deps } = harness();
      const result = await executeContractAction({
        action,
        config: testConfig(),
        wallet,
        fields: fieldsFor(action),
        deps,
      });
      expect(sent.length).toBeGreaterThan(0);
      expect(result.txHashes).toHaveLength(sent.length);
      expect(result.summary.length).toBeGreaterThan(10);
      const names = functionNames(sent);
      expect(names).not.toContain("unknown");
      if (action.id === "fund") {
        expect(names).toEqual(["mint", "approve", "wrap"]);
      } else if (action.id === "auditor-setup") {
        expect(names).toEqual([
          "deploy",
          "setAuditorAccess",
          "setAuditorAccess",
          "setAuditorAccess",
        ]);
        expect(result.deployedAddress).toBe(AUDITOR);
      } else if (action.id === "auditor-delegate") {
        expect(names).toEqual(["delegate", "delegate", "delegate"]);
      } else if (action.id === "auditor-revoke") {
        expect(names).toEqual(["revoke", "revoke", "revoke"]);
      } else {
        expect(names).toContain(action.functionName);
      }
    });
  }

  it("no action falls into a needs-the-bound-account default", async () => {
    for (const action of CONTRACT_ACTIONS) {
      const { wallet, deps } = harness();
      await expect(
        executeContractAction({
          action,
          config: testConfig(),
          wallet,
          fields: fieldsFor(action),
          deps,
        }),
      ).resolves.toBeDefined();
    }
  });

  it("operator actions carry the no-amount-cap warning", () => {
    for (const id of ["operator-router", "operator-pool", "operator-factoring"]) {
      const action = CONTRACT_ACTIONS.find((a) => a.id === id);
      expect(action?.note).toContain("no amount cap");
      expect(action?.note).toContain("expiry");
    }
  });

  it("pay-one sends to the resolved bound wallet, never a guessed address", async () => {
    const { sent, wallet, deps } = harness();
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-one")!;
    await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    });
    const decoded = decodeFunctionData({
      abi: abis.payrollRouterAbi as never,
      data: sent[0].data as `0x${string}`,
    }) as { args: unknown[] };
    expect(decoded.args[0]).toBe(COUNTERPARTY);
  });

  it("unknown counterparty email stops before any send", async () => {
    const { sent, wallet, deps } = harness();
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-one")!;
    const fields = fieldsFor(action);
    fields["contractor email"] = "ghost@nowhere.test";
    await expect(
      executeContractAction({ action, config: testConfig(), wallet, fields, deps }),
    ).rejects.toThrow("No bound account");
    expect(sent).toHaveLength(0);
  });

  it("a reverted receipt is an error with the real hash, not success", async () => {
    const { wallet, deps } = harness({
      waitReceipt: async () => ({ status: "reverted" as const }),
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-one")!;
    const error = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ExecutionError);
    expect(error.message).toContain("reverted");
    expect(error.txHashes).toHaveLength(1);
  });

  it("unavailable when contracts are not deployed", async () => {
    const { wallet, deps } = harness();
    const config = buildConfig({ NEXT_PUBLIC_PRIVY_APP_ID: "x" }, { loContracts: {} });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-one")!;
    await expect(
      executeContractAction({ action, config, wallet, fields: fieldsFor(action), deps }),
    ).rejects.toThrow("not deployed");
  });
});

describe("lender fee claim", () => {
  it("reads pending fees for the sender, then sends claimFees", async () => {
    const reads: Array<{ functionName: string; args: unknown[] }> = [];
    const { sent, wallet, deps } = harness({
      readContract: async ({ functionName, args }) => {
        reads.push({ functionName, args });
        return "0x" + "ab".repeat(32);
      },
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "lender-claim-fees")!;
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: {},
      deps,
    });
    expect(reads).toEqual([{ functionName: "pendingFeesHandle", args: [SENDER] }]);
    expect(functionNames(sent)).toEqual(["claimFees"]);
    expect(result.summary).toContain("stays pending");
  });
});

describe("CSV payroll splitting", () => {
  it("50 rows run as 25 transactions behind one progress bar", async () => {
    const { sent, wallet, deps } = harness();
    const progress: Array<{ done: number; total: number }> = [];
    const rows = Array.from({ length: 50 }, (_, i) => `c${i}@example.com,10`).join("\n");
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-batch")!;
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: { csv: rows },
      deps,
      onProgress: (p) => progress.push({ done: p.done, total: p.total }),
    });
    expect(sent).toHaveLength(25);
    expect(result.batches).toHaveLength(25);
    expect(result.batches?.every((b) => b.error === null && b.rows === 2)).toBe(true);
    expect(progress[progress.length - 1]).toEqual({ done: 25, total: 25 });
  });

  it("partial failure reports per batch and claims no fake success", async () => {
    let receipts = 0;
    const { wallet, deps } = harness({
      waitReceipt: async () => {
        receipts += 1;
        return { status: receipts === 2 ? ("reverted" as const) : ("success" as const) };
      },
    });
    const rows = Array.from({ length: 6 }, (_, i) => `c${i}@example.com,10`).join("\n");
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-batch")!;
    const error = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: { csv: rows },
      deps,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ExecutionError);
    expect(error.message).toContain("2 of 3 batches confirmed");
    expect(error.batches).toHaveLength(3);
    expect(error.batches[1].error).toContain("reverted");
    expect(error.batches[0].error).toBeNull();
    expect(error.batches[2].error).toBeNull();
  });

  it("one unknown row stops the whole payroll with nothing sent", async () => {
    const { sent, wallet, deps } = harness();
    const action = CONTRACT_ACTIONS.find((a) => a.id === "pay-batch")!;
    await expect(
      executeContractAction({
        action,
        config: testConfig(),
        wallet,
        fields: { csv: "a@example.com,10\nghost@nowhere.test,10" },
        deps,
      }),
    ).rejects.toThrow("No bound account");
    expect(sent).toHaveLength(0);
  });
});

describe("auditor delegate same-expiry handling", () => {
  it("already-set expiry sends nothing for that scope and says so", async () => {
    const expiry = Math.floor(Date.parse("2027-06-01") / 1000);
    const { sent, wallet, deps } = harness({
      readContract: async ({ functionName }) =>
        functionName === "expiryOf" ? BigInt(expiry) : 0n,
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "auditor-delegate")!;
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    });
    expect(sent).toHaveLength(0);
    expect(result.alreadySet).toEqual(["payrollRouter", "spendPolicy", "periodTotals"]);
    expect(result.summary).toContain("Already set");
  });

  it("ExpirationDateAlreadySetToSameValue revert is treated as already set", async () => {
    const { wallet, deps } = harness();
    wallet.sendTransaction = async () => {
      throw new Error("execution reverted: ExpirationDateAlreadySetToSameValue");
    };
    const action = CONTRACT_ACTIONS.find((a) => a.id === "auditor-delegate")!;
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    });
    expect(result.alreadySet).toHaveLength(3);
    expect(result.txHashes).toHaveLength(0);
  });
});

describe("receipt event finalisation", () => {
  it("unwrap finalises the request id from the receipt event, not a simulation", async () => {
    let simulated = false;
    const { sent, wallet, deps } = harness({
      simulate: async () => {
        simulated = true;
        return "0x" + "cd".repeat(32);
      },
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "unwrap")!;
    await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    });
    expect(simulated).toBe(false);
    expect(functionNames(sent)).toEqual(["unwrap", "finalizeUnwrap"]);
    const decoded = decodeFunctionData({
      abi: abis.confidentialTokenAbi as never,
      data: sent[1].data as `0x${string}`,
    }) as { args: unknown[] };
    expect(decoded.args[0]).toBe(UNWRAP_REQUEST_ID);
  });

  it("unwrap without the receipt event does not attempt finalisation", async () => {
    const { sent, wallet, deps } = harness({
      waitReceipt: async () => ({ status: "success" as const, logs: [] }),
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "unwrap")!;
    const error = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ExecutionError);
    expect(error.message).toContain("no UnwrapRequested event");
    expect(functionNames(sent)).toEqual(["unwrap"]);
  });

  it("period close finalises the period id from the receipt event", async () => {
    const reads: Array<{ functionName: string; args: unknown[] }> = [];
    const { sent, wallet, deps } = harness({
      waitReceipt: async () => ({
        status: "success" as const,
        logs: [periodClosedReceiptLog(7n)],
      }),
      readContract: async ({ functionName, args }) => {
        reads.push({ functionName, args });
        return "0x" + "ab".repeat(32);
      },
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "period-close")!;
    await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: {},
      deps,
    });
    // No currentPeriodOf pre-read, and the handle read uses period 7
    // from the event even though chain current period moved on.
    expect(reads.map((r) => r.functionName)).toEqual(["totalHandle"]);
    expect(reads[0].args).toEqual([SENDER, 7n]);
    const decoded = decodeFunctionData({
      abi: abis.periodTotalsAbi as never,
      data: sent[1].data as `0x${string}`,
    }) as { args: unknown[] };
    expect(decoded.args[1]).toBe(7n);
  });

  it("period close falls back to a verified re-read only when the event is absent", async () => {
    const { sent, wallet, deps } = harness({
      waitReceipt: async () => ({ status: "success" as const, logs: [] }),
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "period-close")!;
    await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: {},
      deps,
    });
    const decoded = decodeFunctionData({
      abi: abis.periodTotalsAbi as never,
      data: sent[1].data as `0x${string}`,
    }) as { args: unknown[] };
    // Harness currentPeriodOf is 4 and periodInfo verifies closed and
    // unfinalized, so the fallback finalises period 3.
    expect(decoded.args[1]).toBe(3n);
  });
});

describe("form caps", () => {
  it("operator expiry allows 3650 days and refuses beyond with the protection reason", async () => {
    const action = CONTRACT_ACTIONS.find((a) => a.id === "operator-router")!;
    const ok = harness();
    const fields = fieldsFor(action);
    fields["operator expiry days"] = "3650";
    await executeContractAction({
      action,
      config: testConfig(),
      wallet: ok.wallet,
      fields,
      deps: ok.deps,
    });
    expect(ok.sent).toHaveLength(1);

    const over = harness();
    fields["operator expiry days"] = "3651";
    await expect(
      executeContractAction({
        action,
        config: testConfig(),
        wallet: over.wallet,
        fields,
        deps: over.deps,
      }),
    ).rejects.toThrow("no amount cap while live");
    expect(over.sent).toHaveLength(0);
  });

  it("schedule executions have no form cap below the contract uint32 bound", async () => {
    const action = CONTRACT_ACTIONS.find((a) => a.id === "schedule")!;
    const { sent, wallet, deps } = harness();
    const fields = fieldsFor(action);
    fields["executions"] = "100000";
    await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields,
      deps,
    });
    const decoded = decodeFunctionData({
      abi: abis.payrollRouterAbi as never,
      data: sent[0].data as `0x${string}`,
    }) as { args: unknown[] };
    expect(decoded.args).toContain(100000);

    const over = harness();
    fields["executions"] = "4294967296";
    await expect(
      executeContractAction({
        action,
        config: testConfig(),
        wallet: over.wallet,
        fields,
        deps: over.deps,
      }),
    ).rejects.toThrow("uint32");
    expect(over.sent).toHaveLength(0);
  });
});

describe("manual epoch finalisation", () => {
  it("finalises the waiting epoch with the four snapshot handles proof", async () => {
    const decryptedFor: string[][] = [];
    const { sent, wallet, deps } = harness({
      publicDecrypt: async (handles: string[]) => {
        decryptedFor.push(handles);
        return {
          clearValues: [0n, 0n, 0n, 0n],
          abiEncodedCleartexts: "0x" + "00".repeat(128),
          decryptionProof: "0x5678",
        };
      },
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "lender-finalize-epoch")!;
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: {},
      deps,
    });
    expect(functionNames(sent)).toEqual(["finalizeEpoch"]);
    expect(decryptedFor[0]).toHaveLength(4);
    const decoded = decodeFunctionData({
      abi: abis.advancePoolAbi as never,
      data: sent[0].data as `0x${string}`,
    }) as { args: unknown[] };
    expect(decoded.args[0]).toBe(1n);
    expect(result.summary).toContain("Epoch 1 finalised");
  });

  it("refuses plainly when no epoch is waiting", async () => {
    const { sent, wallet, deps } = harness({
      readContract: async ({ functionName }) =>
        functionName === "currentEpoch" ? 0n : "0x" + "ab".repeat(32),
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "lender-finalize-epoch")!;
    await expect(
      executeContractAction({
        action,
        config: testConfig(),
        wallet,
        fields: {},
        deps,
      }),
    ).rejects.toThrow("nothing to finalise");
    expect(sent).toHaveLength(0);
  });
});

describe("supplied frontend wiring hooks", () => {
  it("reports each confirmed hash through onTxHash in order", async () => {
    const { wallet, deps } = harness();
    const action = CONTRACT_ACTIONS.find((a) => a.id === "fund")!;
    const seen: string[] = [];
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields: fieldsFor(action),
      deps,
      onTxHash: (hash) => seen.push(hash),
    });
    expect(seen).toEqual(result.txHashes);
    expect(seen).toHaveLength(3);
  });

  it("income proof accepts a derived payer address without email lookup", async () => {
    const { sent, wallet, deps } = harness({
      resolveEmail: async (email) => {
        if (email === "verifier@example.com") return COUNTERPARTY;
        throw new Error(`No bound account for ${email}. Nothing was sent.`);
      },
    });
    const action = CONTRACT_ACTIONS.find((a) => a.id === "income-proof")!;
    const fields = fieldsFor(action);
    delete fields["payer email"];
    fields["verifier email"] = "verifier@example.com";
    fields["payer address"] = "0x4444444444444444444444444444444444444444";
    const result = await executeContractAction({
      action,
      config: testConfig(),
      wallet,
      fields,
      deps,
    });
    expect(sent).toHaveLength(1);
    expect(result.txHashes).toHaveLength(1);
  });
});
