// Keeper entry point. Refuses chain 97 unless
// LO_KEEPER_ALLOW_TESTNET=shay-approved, set by Shay after audit and
// deployment approval. The keeper private key comes from server env only
// and the wallet holds only gas money.
import { assertChainAllowed, parseConfig } from "./config.js";
import { Keeper } from "./keeper.js";
import { ViemChainClient } from "./chain.js";
import { FileStore, MemoryStore, PostgresStore, type IdempotencyStore } from "./store.js";
import { pgConnectionConfig } from "./pg-config.js";
import { log } from "./logger.js";
import { preferIpv4FirstDns } from "./node-runtime.js";

// Relayer calls from Node need IPv4-first DNS on this host class.
// See AUDIT finding 48.
preferIpv4FirstDns();

// DATABASE_URL gives a durable store that survives redeploys and holds an
// advisory lock so a second keeper instance exits instead of double
// sending. Otherwise the state file, otherwise memory (local only).
async function selectStore(
  stateFile: string | null,
  databaseUrl: string | undefined,
): Promise<IdempotencyStore> {
  if (databaseUrl && databaseUrl.trim()) {
    const { Client } = await import("pg");
    // One long-lived connection holds the lock and runs the queries.
    // Explicit TLS config: see pg-config.ts. Render and Neon hosts and
    // sslmode=require get TLS without chain verification, verify-full
    // keeps verification, localhost gets no TLS.
    const client = new Client(pgConnectionConfig(databaseUrl));
    await client.connect();
    const lock = await client.query("select pg_try_advisory_lock(727001) as locked");
    if (!lock.rows[0]?.locked) {
      throw new Error("Another Lo keeper instance holds the lock. Run one keeper only. Exiting.");
    }
    // The lo_keeper_jobs table is created by PostgresStore on first
    // use, so a fresh hosted database needs no manual migration step.
    return new PostgresStore(async (text, params) => {
      const result = await client.query(text, params as never[]);
      return { rows: result.rows as Array<Record<string, unknown>> };
    });
  }
  if (process.env.NODE_ENV === "production" && !stateFile) {
    throw new Error(
      "Set DATABASE_URL or LO_KEEPER_STATE_FILE in production: memory state is lost on redeploy and close jobs would repeat.",
    );
  }
  return stateFile ? new FileStore(stateFile) : new MemoryStore();
}

async function main(): Promise<void> {
  const config = parseConfig(process.env);
  assertChainAllowed(config);
  const privateKey = process.env.LO_KEEPER_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error("LO_KEEPER_PRIVATE_KEY is not set in server env. Refusing to start.");
  }
  const chain = new ViemChainClient(config, privateKey);
  const store = await selectStore(config.stateFile, process.env.DATABASE_URL);
  const keeper = new Keeper({ config, chain, store });
  const once = process.argv.includes("--once");
  do {
    const outcomes = await keeper.runOnce();
    log("info", "keeper.outcomes", { count: outcomes.length });
    if (!once) {
      await new Promise((r) => setTimeout(r, config.pollSeconds * 1000));
    }
  } while (!once);
}

main().catch((error) => {
  log("error", "keeper.fatal", {
    reason: error instanceof Error ? error.message : "unknown error",
  });
  process.exit(1);
});
