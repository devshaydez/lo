// Keeper entry point. Refuses chain 97 unless
// LO_KEEPER_ALLOW_TESTNET=shay-approved, set by Shay after audit and
// deployment approval. The keeper private key comes from server env only
// and the wallet holds only gas money.
import { assertChainAllowed, parseConfig } from "./config.js";
import { Keeper } from "./keeper.js";
import { ViemChainClient } from "./chain.js";
import { FileStore, MemoryStore } from "./store.js";
import { log } from "./logger.js";
import { preferIpv4FirstDns } from "./node-runtime.js";

// Relayer calls from Node need IPv4-first DNS on this host class.
// See AUDIT finding 48.
preferIpv4FirstDns();

async function main(): Promise<void> {
  const config = parseConfig(process.env);
  assertChainAllowed(config);
  const privateKey = process.env.LO_KEEPER_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error("LO_KEEPER_PRIVATE_KEY is not set in server env. Refusing to start.");
  }
  const chain = new ViemChainClient(config, privateKey);
  const store = config.stateFile ? new FileStore(config.stateFile) : new MemoryStore();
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
