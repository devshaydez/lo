// Keeper configuration. Hard gate: the keeper refuses chain 97 unless
// LO_KEEPER_ALLOW_TESTNET is exactly shay-approved. That flag is for Shay
// to set after audit and deployment approval. Default is off.
export type KeeperConfig = {
  chainId: number;
  rpcUrl: string | null;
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
  closePeriodsDue: boolean;
  stateFile: string | null;
};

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
    if (!id || !expiry || !Number.isInteger(Number(expiry))) {
      throw new Error("LO_KEEPER_OPERATOR_EXPIRY entries must look like scheduleId:unixExpiry.");
    }
    operatorExpiryBySchedule[id] = Number(expiry);
  }
  return {
    chainId,
    rpcUrl: env.BSC_TESTNET_RPC_URL ?? null,
    allowTestnet: env.LO_KEEPER_ALLOW_TESTNET === "shay-approved",
    killSwitchEnv: env.LO_KEEPER_KILL === "1" || env.LO_KEEPER_KILL === "true",
    killSwitchFile: env.LO_KEEPER_KILL_FILE ?? null,
    pollSeconds: Number(env.LO_KEEPER_POLL_SECONDS ?? "60"),
    maxRetries: Number(env.LO_KEEPER_MAX_RETRIES ?? "3"),
    contracts: {
      payrollRouter: env.LO_PAYROLL_ROUTER ?? null,
      periodTotals: env.LO_PERIOD_TOTALS ?? null,
      advancePool: env.LO_ADVANCE_POOL ?? null,
      token: env.LO_TOKEN ?? null,
    },
    scheduleIds: list(env.LO_KEEPER_SCHEDULE_IDS).map((s) => BigInt(s)),
    operatorExpiryBySchedule,
    periodPayers: list(env.LO_KEEPER_PERIOD_PAYERS),
    epochIds: list(env.LO_KEEPER_EPOCH_IDS).map((s) => BigInt(s)),
    closeEpochDue: env.LO_KEEPER_CLOSE_EPOCH === "1",
    closePeriodsDue: env.LO_KEEPER_CLOSE_PERIODS === "1",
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
