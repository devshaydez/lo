// App configuration parsing. Pure functions so they can be unit tested.
// Honest states rule: missing configuration means unavailable, never a
// placeholder value and never a fake login or fake balance.

export const BSC_TESTNET_CHAIN_ID = 97;
export const BSC_TESTNET_EXPLORER = "https://testnet.bscscan.com";
export const MAX_BATCH = 2; // measured safe maximum after audit fixes, see docs/GAS.md

export type Deployments = {
  network?: string;
  chainId?: number;
  loContracts?: Record<string, string>;
  zamaInfrastructure?: Record<string, string>;
  transactions?: Array<Record<string, unknown>>;
  codeHashes?: Record<string, string>;
  // Creation bytecode for per-payer AuditorAccess deployment from the app.
  // Recorded by the deploy script; public data, not a secret.
  auditorAccessBytecode?: string;
  note?: string;
};

export type AppConfig = {
  privyAppId: string | null;
  signInConfigured: boolean;
  sponsorGas: boolean;
  rpcUrl: string | null;
  deployed: boolean;
  contracts: Record<string, string>;
  zamaInfrastructure: Record<string, string>;
  codeHashes: Record<string, string>;
  transactions: Array<Record<string, unknown>>;
  auditorAccessBytecode: string | null;
  unavailableReason: string | null;
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function isAddress(value: unknown): value is string {
  return typeof value === "string" && ADDRESS_RE.test(value);
}

export function parseBoolFlag(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export function parseDeployments(raw: unknown): Deployments {
  if (!raw || typeof raw !== "object") return {};
  const d = raw as Deployments;
  const contracts: Record<string, string> = {};
  if (d.loContracts && typeof d.loContracts === "object") {
    for (const [name, addr] of Object.entries(d.loContracts)) {
      if (isAddress(addr)) contracts[name] = addr;
    }
  }
  const infra: Record<string, string> = {};
  if (d.zamaInfrastructure && typeof d.zamaInfrastructure === "object") {
    for (const [name, addr] of Object.entries(d.zamaInfrastructure)) {
      if (isAddress(addr)) infra[name] = addr;
    }
  }
  return {
    network: typeof d.network === "string" ? d.network : undefined,
    chainId: typeof d.chainId === "number" ? d.chainId : undefined,
    loContracts: contracts,
    zamaInfrastructure: infra,
    transactions: Array.isArray(d.transactions) ? d.transactions : [],
    codeHashes:
      d.codeHashes && typeof d.codeHashes === "object" ? d.codeHashes : {},
    auditorAccessBytecode:
      typeof d.auditorAccessBytecode === "string" &&
      /^0x[0-9a-fA-F]+$/.test(d.auditorAccessBytecode)
        ? d.auditorAccessBytecode
        : undefined,
    note: typeof d.note === "string" ? d.note : undefined,
  };
}

export function buildConfig(
  env: Record<string, string | undefined>,
  deploymentsRaw: unknown,
): AppConfig {
  const privyAppId = (env.NEXT_PUBLIC_PRIVY_APP_ID ?? "").trim() || null;
  const deployments = parseDeployments(deploymentsRaw);
  const contracts = deployments.loContracts ?? {};
  const deployed = Object.keys(contracts).length > 0;
  const reasons: string[] = [];
  if (!privyAppId) reasons.push("sign-in not configured yet");
  if (!deployed) reasons.push("Lo contracts are not deployed yet");
  return {
    privyAppId,
    signInConfigured: privyAppId !== null,
    // Gas sponsorship is opt in only. The tBNB drip route is the primary
    // gas path because testnet sponsorship cost is unproven (phase 0).
    sponsorGas: parseBoolFlag(env.NEXT_PUBLIC_LO_SPONSOR_GAS),
    rpcUrl: (env.NEXT_PUBLIC_BSC_TESTNET_RPC_URL ?? "").trim() || null,
    deployed,
    contracts,
    zamaInfrastructure: deployments.zamaInfrastructure ?? {},
    codeHashes: deployments.codeHashes ?? {},
    transactions: deployments.transactions ?? [],
    // Recorded by the deploy script in deployments.json, so auditor
    // setup works post-deploy with no extra env. The env value, when
    // set, overrides the recorded bytecode.
    auditorAccessBytecode:
      (env.NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE ?? "").trim() ||
      deployments.auditorAccessBytecode ||
      null,
    unavailableReason: reasons.length ? reasons.join("; ") : null,
  };
}

export function explorerTxUrl(txHash: string | null | undefined): string | null {
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
  return `${BSC_TESTNET_EXPLORER}/tx/${txHash}`;
}

export function explorerAddressUrl(address: string | null | undefined): string | null {
  if (!isAddress(address)) return null;
  return `${BSC_TESTNET_EXPLORER}/address/${address}`;
}
