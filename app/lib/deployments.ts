import deploymentsJson from "../../deployments.json";
import { buildConfig, type AppConfig } from "./config";

// Single source of truth is the repo root deployments.json. Before the one
// approved deployment its loContracts object is empty, so every screen
// renders an unavailable state instead of placeholder numbers.
export function getAppConfig(): AppConfig {
  return buildConfig(
    {
      NEXT_PUBLIC_PRIVY_APP_ID: process.env.NEXT_PUBLIC_PRIVY_APP_ID,
      NEXT_PUBLIC_LO_SPONSOR_GAS: process.env.NEXT_PUBLIC_LO_SPONSOR_GAS,
      NEXT_PUBLIC_BSC_TESTNET_RPC_URL:
        process.env.NEXT_PUBLIC_BSC_TESTNET_RPC_URL,
      NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE:
        process.env.NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE,
    },
    deploymentsJson,
  );
}

export const rawDeployments = deploymentsJson;
