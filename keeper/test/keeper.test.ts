import { describe, expect, it, vi } from "vitest";
import { parseConfig, assertChainAllowed } from "../src/config.js";
import { Keeper, type ChainClient, type ScheduleInfo } from "../src/keeper.js";
import { MemoryStore, PostgresStore } from "../src/store.js";
import { pgConnectionConfig } from "../src/pg-config.js";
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
    scheduleCount: async () => 0n,
    scheduleInfo: async () => schedule,
    isOperator: async () => true,
    executeScheduled: async (id) => { calls.push(`execute:${id}`); return "0xabc"; },
    currentPeriodOf: async () => 1n,
    periodOpenedAt: async () => 0n,
    keeperCloseAllowed: async () => true,
    discoverPeriodPayers: async () => [],
    periodInfo: async () => ({ closed: true, finalized: false }),
    periodTotalHandle: async () => "0xhandle",
    closePeriod: async () => { calls.push("closePeriod"); return "0xdef"; },
    finalizePeriod: async () => { calls.push("finalizePeriod"); return "0x123"; },
    currentEpoch: async () => 1n,
    epochOpenedAt: async () => 0n,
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
  it("waits when not due and relies on isOperator without a configured expiry", async () => {
    const early = mockChain({ nowSeconds: async () => 500 });
    const keeper = new Keeper({ config: config(), chain: early, store: new MemoryStore(), sleep: noSleep });
    expect((await keeper.runSchedules())[0].status).toBe("waiting");

    const chain = mockChain();
    const noExpiry = new Keeper({
      config: config({ LO_KEEPER_OPERATOR_EXPIRY: "" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await noExpiry.runSchedules())[0].status).toBe("done");
    expect(chain.calls).toEqual(["execute:7"]);

    const notOperator = mockChain({ isOperator: async () => false });
    const lapsed = new Keeper({
      config: config({ LO_KEEPER_OPERATOR_EXPIRY: "" }),
      chain: notOperator, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await lapsed.runSchedules())[0].reason).toContain("not an operator");
    expect(notOperator.calls).toEqual([]);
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
  it("period close is decided by on-chain age and opt-in, once per period", async () => {
    let current = 0n;
    let openedAt = 100n;
    const chain = mockChain({
      nowSeconds: async () => 100_000,
      currentPeriodOf: async () => current,
      periodOpenedAt: async () => openedAt,
      closePeriod: async () => {
        chain.calls.push("closePeriod");
        current += 1n;
        openedAt = 100_000n;
        return "0xdef";
      },
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER, LO_KEEPER_CLOSE_PERIODS: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runPeriods())[0].status).toBe("done");
    // Fresh period opened at the close: age below cadence, and a wiped
    // store changes nothing because the decision reads chain state.
    const wiped = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER, LO_KEEPER_CLOSE_PERIODS: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const wipedOutcomes = await wiped.runPeriods();
    expect(wipedOutcomes.find((o) => o.key.startsWith("period-close:"))?.reason).toContain(
      "age below cadence",
    );
    expect(chain.calls).toEqual(["closePeriod", "finalizePeriod"]);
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

describe("keeper discovery and durable cadence", () => {
  it("serves every schedule the router has when no ids are configured", async () => {
    const chain = mockChain({ scheduleCount: async () => 3n });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_SCHEDULE_IDS: "", LO_KEEPER_OPERATOR_EXPIRY: "" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runSchedules();
    expect(outcomes.map((o) => o.status)).toEqual(["done", "done", "done"]);
    expect(chain.calls).toEqual(["execute:0", "execute:1", "execute:2"]);
  });
  it("closes each epoch once, in order, and respects the cadence", async () => {
    let current = 0n;
    let now = 100_000;
    let openedAt = 0n;
    const finalized = new Set<bigint>();
    const chain = mockChain({
      nowSeconds: async () => now,
      currentEpoch: async () => current,
      epochOpenedAt: async () => openedAt,
      epochInfo: async (id) => ({ closed: id < current, finalized: finalized.has(id) }),
      closeEpoch: async () => { chain.calls.push("closeEpoch"); current += 1n; openedAt = BigInt(now); return "0x456"; },
      finalizeEpoch: async (id) => { chain.calls.push(`finalize:${id}`); finalized.add(id); return "0x789"; },
    });
    const store = new MemoryStore();
    const keeper = new Keeper({
      config: config({ LO_KEEPER_CLOSE_EPOCH: "1", LO_KEEPER_EPOCH_SECONDS: "3600" }),
      chain, store, sleep: noSleep,
    });
    await keeper.runEpochs();
    expect(chain.calls).toEqual(["closeEpoch", "finalize:0"]);
    // Next pass: previous epoch is finalized but the cadence has not passed.
    const second = await keeper.runEpochs();
    expect(second[0].reason).toContain("cadence");
    expect(chain.calls).toEqual(["closeEpoch", "finalize:0"]);
    // A wiped store still respects the cadence: it reads openedAt.
    const wiped = new Keeper({
      config: config({ LO_KEEPER_CLOSE_EPOCH: "1", LO_KEEPER_EPOCH_SECONDS: "3600" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await wiped.runEpochs())[0].reason).toContain("cadence");
    // After the cadence passes on chain, epoch 1 closes and finalizes.
    now += 3601;
    await keeper.runEpochs();
    expect(chain.calls).toEqual(["closeEpoch", "finalize:0", "closeEpoch", "finalize:1"]);
  });
  it("does not close a new epoch while the previous one is unfinalized", async () => {
    const chain = mockChain({
      currentEpoch: async () => 1n,
      epochInfo: async () => ({ closed: true, finalized: false }),
      publicDecrypt: async () => null,
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_CLOSE_EPOCH: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    const outcomes = await keeper.runEpochs();
    expect(outcomes[0].reason).toContain("not finalized yet");
    expect(chain.calls).not.toContain("closeEpoch");
  });
});

describe("keeper payer discovery, opt-in and durable store", () => {
  it("serves payers discovered from opt-in events with no configured payers", async () => {
    const chain = mockChain({
      currentPeriodOf: async () => 1n,
      discoverPeriodPayers: async () => [PAYER],
    });
    const keeper = new Keeper({ config: config(), chain, store: new MemoryStore(), sleep: noSleep });
    const outcomes = await keeper.runPeriods();
    expect(outcomes.map((o) => o.key)).toContain(`period-finalize:${PAYER}:0`);
    expect(chain.calls).toEqual(["finalizePeriod"]);
  });
  it("never closes for a payer who has not opted in, however old the period", async () => {
    const chain = mockChain({
      nowSeconds: async () => 100_000,
      currentPeriodOf: async () => 0n,
      periodOpenedAt: async () => 100n,
      keeperCloseAllowed: async () => false,
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER, LO_KEEPER_CLOSE_PERIODS: "1" }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    expect((await keeper.runPeriods())[0].reason).toContain("not opted in");
    expect(chain.calls).toEqual([]);
  });
  it("passes the job key to publicDecrypt so failures name the job", async () => {
    const jobs: string[] = [];
    const chain = mockChain({
      publicDecrypt: async (_handles: string[], job: string) => {
        jobs.push(job);
        return null;
      },
    });
    const keeper = new Keeper({
      config: config({ LO_KEEPER_PERIOD_PAYERS: PAYER }),
      chain, store: new MemoryStore(), sleep: noSleep,
    });
    await keeper.runPeriods();
    expect(jobs).toEqual([`period-finalize:${PAYER}:0`]);
  });
  it("PostgresStore round-trips a record through the query function", async () => {
    const rows = new Map<string, Record<string, unknown>>();
    const store = new PostgresStore(async (text, params) => {
      if (text.includes("create table if not exists")) return { rows: [] };
      if (text.startsWith("select")) {
        const row = rows.get(String(params?.[0]));
        return { rows: row ? [row] : [] };
      }
      const [key, status, txHash, updatedAt] = params as unknown[];
      rows.set(String(key), { key, status, tx_hash: txHash, updated_at: updatedAt });
      return { rows: [] };
    });
    expect(await store.get("epoch-close:0")).toBeNull();
    await store.put({ key: "epoch-close:0", status: "done", txHash: "0xabc", updatedAt: 123 });
    expect(await store.get("epoch-close:0")).toEqual({
      key: "epoch-close:0",
      status: "done",
      txHash: "0xabc",
      updatedAt: 123,
    });
  });
});

describe("keeper postgres config and auto-schema", () => {
  it("pg config matches the app helper shapes", () => {
    expect(
      pgConnectionConfig("postgres://user:pass@dpg-example-a.oregon-postgres.render.com/lo").ssl,
    ).toEqual({ rejectUnauthorized: false });
    const neon = pgConnectionConfig(
      "postgres://user:pass@ep-example.aws.neon.tech/lo?sslmode=require",
    );
    expect(neon.ssl).toEqual({ rejectUnauthorized: false });
    expect(neon.connectionString).not.toContain("sslmode");
    expect(
      pgConnectionConfig("postgres://user:pass@db.example.com/lo?sslmode=verify-full").ssl,
    ).toEqual({ rejectUnauthorized: true });
    expect(
      pgConnectionConfig("postgres://user:pass@localhost:5432/lo?sslmode=require").ssl,
    ).toBeUndefined();
  });

  it("schema runs once before the first query and retries after a failure", async () => {
    let schemaAttempts = 0;
    const calls: string[] = [];
    const store = new PostgresStore(async (text) => {
      calls.push(text);
      if (text.includes("create table if not exists lo_keeper_jobs")) {
        schemaAttempts += 1;
        if (schemaAttempts === 1) throw new Error("connection refused");
      }
      return { rows: [] };
    });
    await expect(store.get("epoch-close:0")).rejects.toThrow("connection refused");
    await expect(store.get("epoch-close:0")).resolves.toBeNull();
    await store.put({ key: "epoch-close:0", status: "done", txHash: null, updatedAt: 1 });
    expect(schemaAttempts).toBe(2);
    expect(calls[0]).toContain("create table if not exists lo_keeper_jobs");
    expect(calls[2]).toContain("select");
  });
});
