// Keeper configuration. Hard gate: the keeper refuses chain 97 unless
// LO_KEEPER_ALLOW_TESTNET is exactly shay-approved. That flag is for Shay
// to set after audit and deployment approval. Default is off.
export type KeeperConfig = {
  chainId: number;
  rpcUrl: string | null;
  sepoliaRpcUrl: string | null;
  allowTestnet: boolean;
  killSwitchEnv: boolean;
  killSwitchFile: string | null;
  pollSeconds: number;
  maxRetries: number;
  contracts: {
    payrollRouter: string | null;
    periodTotals: string | null;
    advancePool: string | null;
    token: string | null;
  };
  scheduleIds: bigint[];
  // Operator grant expiry per schedule id, recorded when the payer granted
  // the router operator rights. The token interface exposes isOperator but
  // not the expiry timestamp, so the keeper must be told it and executes
  // strictly before it (docs/LIMITS.md).
  operatorExpiryBySchedule: Record<string, number>;
  periodPayers: string[];
  epochIds: bigint[];
  closeEpochDue: boolean;
  // Minimum seconds between epoch closes when closeEpochDue is on.
  epochSeconds: number;
  closePeriodsDue: boolean;
  // Minimum period age in seconds before the keeper closes it.
  periodSeconds: number;
  // First block scanned for keeperCloseAllowed opt-in events.
  fromBlock: bigint;
  stateFile: string | null;
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function parseConfig(env: Record<string, string | undefined>): KeeperConfig {
  const chainId = Number(env.LO_KEEPER_CHAIN_ID ?? "97");
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new Error("LO_KEEPER_CHAIN_ID must be a positive integer.");
  }
  const operatorExpiryBySchedule: Record<string, number> = {};
  for (const pair of list(env.LO_KEEPER_OPERATOR_EXPIRY)) {
    const [id, expiry] = pair.split(":");
    if (!id || !/^\d+$/.test(id) || !expiry || !Number.isInteger(Number(expiry)) || Number(expiry) <= 0) {
      throw new Error("LO_KEEPER_OPERATOR_EXPIRY entries must look like scheduleId:unixExpiry.");
    }
    operatorExpiryBySchedule[id] = Number(expiry);
  }
  const pollSeconds = Number(env.LO_KEEPER_POLL_SECONDS ?? "60");
  if (!Number.isFinite(pollSeconds) || pollSeconds < 5 || pollSeconds > 86400) {
    throw new Error("LO_KEEPER_POLL_SECONDS must be between 5 and 86400.");
  }
  const epochSeconds = Number(env.LO_KEEPER_EPOCH_SECONDS ?? "86400");
  if (!Number.isFinite(epochSeconds) || epochSeconds < 60) {
    throw new Error("LO_KEEPER_EPOCH_SECONDS must be at least 60.");
  }
  const periodSeconds = Number(env.LO_KEEPER_PERIOD_SECONDS ?? "86400");
  if (!Number.isFinite(periodSeconds) || periodSeconds < 60) {
    throw new Error("LO_KEEPER_PERIOD_SECONDS must be at least 60.");
  }
  const fromBlockRaw = env.LO_KEEPER_FROM_BLOCK ?? "0";
  if (!/^\d+$/.test(fromBlockRaw)) {
    throw new Error("LO_KEEPER_FROM_BLOCK must be a non-negative integer.");
  }
  const maxRetries = Number(env.LO_KEEPER_MAX_RETRIES ?? "3");
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) {
    throw new Error("LO_KEEPER_MAX_RETRIES must be an integer between 0 and 10.");
  }
  for (const [name, value] of [
    ["LO_PAYROLL_ROUTER", env.LO_PAYROLL_ROUTER],
    ["LO_PERIOD_TOTALS", env.LO_PERIOD_TOTALS],
    ["LO_ADVANCE_POOL", env.LO_ADVANCE_POOL],
    ["LO_TOKEN", env.LO_TOKEN],
  ] as const) {
    if (value && !ADDRESS_RE.test(value)) throw new Error(`${name} must be an address.`);
  }
  for (const payer of list(env.LO_KEEPER_PERIOD_PAYERS)) {
    if (!ADDRESS_RE.test(payer)) throw new Error("LO_KEEPER_PERIOD_PAYERS entries must be addresses.");
  }
  const parseIds = (value: string | undefined, name: string): bigint[] =>
    list(value).map((s) => {
      if (!/^\d+$/.test(s)) throw new Error(`${name} entries must be non-negative integers.`);
      return BigInt(s);
    });
  return {
    chainId,
    rpcUrl: env.BSC_TESTNET_RPC_URL ?? null,
    sepoliaRpcUrl: env.SEPOLIA_RPC_URL ?? null,
    allowTestnet: env.LO_KEEPER_ALLOW_TESTNET === "shay-approved",
    killSwitchEnv: env.LO_KEEPER_KILL === "1" || env.LO_KEEPER_KILL === "true",
    killSwitchFile: env.LO_KEEPER_KILL_FILE ?? null,
    pollSeconds,
    maxRetries,
    contracts: {
      payrollRouter: env.LO_PAYROLL_ROUTER ?? null,
      periodTotals: env.LO_PERIOD_TOTALS ?? null,
      advancePool: env.LO_ADVANCE_POOL ?? null,
      token: env.LO_TOKEN ?? null,
    },
    scheduleIds: parseIds(env.LO_KEEPER_SCHEDULE_IDS, "LO_KEEPER_SCHEDULE_IDS"),
    operatorExpiryBySchedule,
    periodPayers: list(env.LO_KEEPER_PERIOD_PAYERS),
    epochIds: parseIds(env.LO_KEEPER_EPOCH_IDS, "LO_KEEPER_EPOCH_IDS"),
    closeEpochDue: env.LO_KEEPER_CLOSE_EPOCH === "1",
    epochSeconds,
    closePeriodsDue: env.LO_KEEPER_CLOSE_PERIODS === "1",
    periodSeconds,
    fromBlock: BigInt(fromBlockRaw),
    stateFile: env.LO_KEEPER_STATE_FILE ?? null,
  };
}

export function assertChainAllowed(config: KeeperConfig): void {
  if (config.chainId === 97 && !config.allowTestnet) {
    throw new Error(
      "Refusing to run keeper against BSC testnet (chain 97). Set LO_KEEPER_ALLOW_TESTNET=shay-approved only after Shay audits and approves deployment.",
    );
  }
  if (config.chainId !== 97 && config.chainId !== 31337) {
    throw new Error(`Refusing unsupported chain ${config.chainId}. Lo keeper runs on BSC testnet or local 31337 only.`);
  }
}
