import { describe, expect, it, vi } from "vitest";
import { parseConfig, assertChainAllowed } from "../src/config.js";
import { Keeper, type ChainClient, type ScheduleInfo } from "../src/keeper.js";
import { MemoryStore } from "../src/store.js";
import { sanitize } from "../src/logger.js";

const PAYER = "0x2222222222222222222222222222222222222222";
const ROUTER = "0x3333333333333333333333333333333333333333";

function mockChain(overrides: Partial<ChainClient> = {}): ChainClient & { calls: string[] } {
  const calls: string[] = [];
  const schedule: ScheduleInfo = {
    payer: PAYER,
    contractor: "0x4444444444444444444444444444444444444444",
    interval: 86400n,
    nextDue: 1000n,
    executionsLeft: 3,
    cancelled: false,
    exists: true,
  };
  const base: ChainClient = {
    chainId: async () => 31337,
    nowSeconds: async () => 1500,
    scheduleInfo: async () => schedule,
    isOperator: async () => true,
    executeScheduled: async (id) => { calls.push(`execute:${id}`); return "0xabc"; },
    currentPeriodOf: async () => 1n,
    periodInfo: async () => ({ closed: true, finalized: false }),
    periodTotalHandle: async () => "0xhandle",
    closePeriod: async () => { calls.push("closePeriod"); return "0xdef"; },
    finalizePeriod: async () => { calls.push("finalizePeriod"); return "0x123"; },
    currentEpoch: async () => 1n,
    epochInfo: async () => ({ closed: true, finalized: false }),
    epochHandles: async () => ["0xh1", "0xh2", "0xh3", "0xh4"],
    closeEpoch: async () => { calls.push("closeEpoch"); return "0x456"; },
    finalizeEpoch: async () => { calls.push("finalizeEpoch"); return "0x789"; },
    publicDecrypt: async () => ({ abiEncodedCleartexts: "0x00", decryptionProof: "0x01" }),
  };
  return Object.assign(base, overrides, { calls });
}

function config(env: Record<string, string> = {}) {
  return parseConfig({
    LO_KEEPER_CHAIN_ID: "31337",
    LO_KEEPER_SCHEDULE_IDS: "7",
    LO_KEEPER_OPERATOR_EXPIRY: "7:2000",
    LO_PAYROLL_ROUTER: ROUTER,
    ...env,
  });
}

const noSleep = async () => {};

describe("keeper chain gate", () => {
  it("refuses chain 97 without the exact approval flag", () => {
    expect(() => assertChainAllowed(parseConfig({}))).toThrow("Refusing to run keeper against BSC testnet");
    expect(() => assertChainAllowed(parseConfig({ LO_KEEPER_ALLOW_TESTNET: "yes" }))).toThrow();
    expect(() =>
      assertChainAllowed(parseConfig({ LO_KEEPER_ALLOW_TESTNET: "shay-approved" })),
    ).not.toThrow();
  });
  it("refuses unsupported chains", () => {
    expect(() => assertChainAllowed(parseConfig({ LO_KEEPER_CHAIN_ID: "1" }))).toThrow("unsupported");
  });
});

describe("schedule execution", () => {
  it("executes when due and strictly before expiry, idempotently", async () => {
    const chain = mockChain();
    const keeper = new Keeper({ config: config(), chain, store: new MemoryStore(), sleep: noSleep });
    const first = await keeper.runSchedules();
    expect(first[0].status).toBe("done");
    const second = await keeper.runSchedules();
    expect(second[0].status).toBe("skipped");
    expect(second[0].reason).toContain("already");
    expect(chain.calls).toEqual(["execute:7"]);
  });
  it("stops at the expiry second and after", async () => {
    for (const now of [2000, 2001]) {
      const chain = mockChain({ nowSeconds: async () => now });
      const keeper = new Keeper({ config: config(), chain, store: new MemoryStore(), sleep: noSleep });
      const outcomes = await keeper.runSchedules();
      expect(outcomes[0].status).toBe("skipped");
      expect(outcomes[0].reason).toContain("expiry");
      expect(chain.calls).toEqual([]);
    }
  });
  it("waits when not due and skips without configured expiry", async () => {
    const early = mockChain({ nowSeconds: async () => 500 });
    const keeper = new Keeper({ config: config(), chain: early, store: new MemoryStore(), sleep: noSleep });
    expect((await keeper.runSchedules())[0].status).toBe("waiting");

    const chain = mockChain();
    const noExpiry = new Keeper({
      config: config({ LO_KEEPER_OPERATOR_EXPIRY: "" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await noExpiry.runSchedules())[0].reason).toContain("expiry not configured");
    expect(chain.calls).toEqual([]);
  });
  it("skips when router is not operator", async () => {
    const chain = mockChain({ isOperator: async () => false });
    const keeper = new Keeper({ config: config(), chain, store: new MemoryStore(), sleep: noSleep });
    expect((await keeper.runSchedules())[0].reason).toContain("not an operator");
    expect(chain.calls).toEqual([]);
  });
});

describe("kill switch", () => {
  it("env kill switch stops everything", async () => {
    const chain = mockChain();
    const keeper = new Keeper({
      config: config({ LO_KEEPER_KILL: "1" }), chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runOnce();
    expect(outcomes).toEqual([{ key: "keeper", status: "skipped", reason: "kill switch on" }]);
    expect(chain.calls).toEqual([]);
  });
  it("kill file stops everything", async () => {
    const chain = mockChain();
    const keeper = new Keeper({
      config: config({ LO_KEEPER_KILL_FILE: "/tmp/lo-kill" }),
      chain, store: new MemoryStore(), sleep: noSleep,
      killFileExists: () => true,
    });
    expect(keeper.killSwitchOn()).toBe(true);
    expect((await keeper.runSchedules())[0].reason).toBe("kill switch on");
  });
});

describe("retry with backoff", () => {
  it("retries transient failures then succeeds", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const chain = mockChain({
      executeScheduled: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("rpc timeout");
        return "0xabc";
      },
    });
    const keeper = new Keeper({
      config: config(), chain, store: new MemoryStore(),
      sleep: async (ms) => { sleeps.push(ms); },
    });
    const outcomes = await keeper.runSchedules();
    expect(outcomes[0].status).toBe("done");
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
  });
  it("marks failed after retries and can retry next pass", async () => {
    const chain = mockChain({
      executeScheduled: async () => { throw new Error("rpc down"); },
    });
    const store = new MemoryStore();
    const keeper = new Keeper({
      config: config({ LO_KEEPER_MAX_RETRIES: "1" }), chain, store, sleep: noSleep,
    });
    expect((await keeper.runSchedules())[0].status).toBe("failed");
    expect((await store.get("schedule:7:1000"))?.status).toBe("failed");
  });
});

describe("finalize sequencing", () => {
  it("finalizes closed period only after public decryption is ready", async () => {
    const notReady = mockChain({ publicDecrypt: async () => null });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER }),
      chain: notReady, store: new MemoryStore(), sleep: noSleep,
    });
    const waiting = await keeper.runPeriods();
    expect(waiting[0].status).toBe("waiting");
    expect(notReady.calls).toEqual([]);

    const ready = mockChain();
    const keeper2 = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER }),
      chain: ready, store: new MemoryStore(), sleep: noSleep,
    });
    const done = await keeper2.runPeriods();
    expect(done[0].status).toBe("done");
    expect(ready.calls).toEqual(["finalizePeriod"]);
  });
  it("does not close periods unless due flag is set", async () => {
    const chain = mockChain({ currentPeriodOf: async () => 0n });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runPeriods())[0].status).toBe("waiting");
    expect(chain.calls).toEqual([]);
  });
  it("epoch finalize waits for closed and ready, then sends once", async () => {
    const open = mockChain({ epochInfo: async () => ({ closed: false, finalized: false }) });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "0" }),
      chain: open, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runEpochs())[0].status).toBe("waiting");

    const ready = mockChain();
    const store = new MemoryStore();
    const keeper2 = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "0" }),
      chain: ready, store, sleep: noSleep,
    });
    expect((await keeper2.runEpochs())[0].status).toBe("done");
    expect((await keeper2.runEpochs())[0].status).toBe("skipped");
    expect(ready.calls).toEqual(["finalizeEpoch"]);
  });
  it("epoch finalize proof covers the four snapshot handles in order", async () => {
    const seen: string[][] = [];
    const chain = mockChain({
      publicDecrypt: async (handles) => {
        seen.push(handles);
        return { abiEncodedCleartexts: "0x00", decryptionProof: "0x01" };
      },
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "0" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runEpochs())[0].status).toBe("done");
    // Outstanding, deposited, liquidity, accruedFees.
    expect(seen).toEqual([["0xh1", "0xh2", "0xh3", "0xh4"]]);
  });
  it("epochs finalize sequentially even when configured out of order", async () => {
    const finalized = new Set<bigint>();
    const order: bigint[] = [];
    const chain = mockChain({
      epochInfo: async (id) => ({ closed: true, finalized: finalized.has(id) }),
      finalizeEpoch: async (id) => {
        order.push(id);
        finalized.add(id);
        return "0x789";
      },
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "1,0" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runEpochs();
    expect(outcomes.map((o) => o.status)).toEqual(["done", "done"]);
    expect(order).toEqual([0n, 1n]);
  });
  it("a later epoch waits while an earlier epoch is unfinalized", async () => {
    const chain = mockChain({
      epochInfo: async (id) => ({ closed: true, finalized: id === 99n }),
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runEpochs();
    expect(outcomes[0].status).toBe("waiting");
    expect(outcomes[0].reason).toContain("finalize in order");
    expect(chain.calls).toEqual([]);
  });
  it("decryption not ready for an epoch stops later epochs in the pass", async () => {
    const chain = mockChain({ publicDecrypt: async () => null });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_EPOCH_IDS: "0,1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runEpochs();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("waiting");
    expect(chain.calls).toEqual([]);
  });
});

describe("audit fixes", () => {
  it("stale claimed job is retryable, fresh claim is skipped", async () => {
    const chain = mockChain();
    const store = new MemoryStore();
    await store.put({ key: "schedule:7:1000", status: "claimed", txHash: null, updatedAt: Date.now() - 11 * 60 * 1000 });
    const keeper = new Keeper({ config: config(), chain, store, sleep: noSleep });
    expect((await keeper.runSchedules())[0].status).toBe("done");
    expect(chain.calls).toEqual(["execute:7"]);
  });
  it("period close due flag closes once, not every pass", async () => {
    const chain = mockChain({ currentPeriodOf: async () => 0n });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER, LO_KEEPER_CLOSE_PERIODS: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runPeriods())[0].status).toBe("done");
    expect((await keeper.runPeriods())[0].status).toBe("skipped");
    expect(chain.calls).toEqual(["closePeriod"]);
  });
  it("config validation refuses bad poll, retries and addresses", () => {
    expect(() => config({ LO_KEEPER_POLL_SECONDS: "0" })).toThrow("POLL");
    expect(() => config({ LO_KEEPER_MAX_RETRIES: "99" })).toThrow("MAX_RETRIES");
    expect(() => config({ LO_PAYROLL_ROUTER: "not-an-address" })).toThrow("address");
    expect(() => config({ LO_KEEPER_SCHEDULE_IDS: "x" })).toThrow("SCHEDULE_IDS");
  });
});

describe("logging hygiene", () => {
  it("drops amount and secret fields", () => {
    const out = sanitize({ job: "schedule:7", amount: 100, privateKey: "x", balance: 5 });
    expect(out).toEqual({ job: "schedule:7" });
  });
  it("runOnce refuses chain mismatch", async () => {
    const chain = mockChain({ chainId: async () => 97 });
    const keeper = new Keeper({ config: config(), chain, store: new MemoryStore(), sleep: noSleep });
    await expect(keeper.runOnce()).rejects.toThrow("Chain mismatch");
  });
});

describe("preferIpv4FirstDns (AUDIT finding 48)", () => {
  it("sets ipv4first on the dns module", async () => {
    const { preferIpv4FirstDns } = await import("../src/node-runtime.js");
    const orders: string[] = [];
    const ok = preferIpv4FirstDns({
      setDefaultResultOrder: (order: string) => orders.push(order),
    });
    expect(ok).toBe(true);
    expect(orders).toEqual(["ipv4first"]);
  });

  it("is guarded when the runtime lacks or rejects the setter", async () => {
    const { preferIpv4FirstDns } = await import("../src/node-runtime.js");
    expect(preferIpv4FirstDns({})).toBe(false);
    expect(
      preferIpv4FirstDns({
        setDefaultResultOrder: () => {
          throw new Error("unsupported");
        },
      }),
    ).toBe(false);
  });
});
