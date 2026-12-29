"use client";
import type { ReactNode } from "react";
import { PrivyProvider, usePrivy, useSendTransaction, useWallets } from "@privy-io/react-auth";
import { bscTestnet } from "viem/chains";
import { createWalletClient, custom } from "viem";
import { LoWalletProvider, type LoWallet } from "./wallet-context";
import { BSC_TESTNET_CHAIN_ID } from "../lib/config";

function Inner({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { sendTransaction } = useSendTransaction();
  const embedded = wallets.find((w) => w.walletClientType === "privy") ?? wallets[0];
  const email =
    user?.email?.address ??
    user?.google?.email ??
    (user?.linkedAccounts?.find((a: any) => a.type === "email") as any)?.address ??
    null;

  const wallet: LoWallet = {
    ready: Boolean(ready && authenticated && embedded?.address),
    authenticated: Boolean(authenticated),
    senderAddress: embedded?.address ?? null,
    email: typeof email === "string" ? email : null,
    signIn: () => login(),
    signOut: () => void logout(),
    sendTransaction: async ({ to, data, sponsor }) => {
      const result = await sendTransaction(
        {
          to: (to ?? undefined) as `0x${string}` | undefined,
          data: data as `0x${string}`,
          chainId: BSC_TESTNET_CHAIN_ID,
        },
        // Sponsor only when the env flag is on. Drip is the primary path.
        { sponsor, address: embedded?.address },
      );
      return result.hash;
    },
    getAccessToken: async () => getAccessToken(),
    getSigner: async () => {
      if (!embedded) throw new Error("Sign in first.");
      const provider = await embedded.getEthereumProvider();
      return createWalletClient({
        account: embedded.address as `0x${string}`,
        chain: bscTestnet,
        transport: custom(provider),
      });
    },
  };

  return <LoWalletProvider value={wallet}>{children}</LoWalletProvider>;
}

export function PrivyShell({
  appId,
  children,
}: {
  appId: string;
  children: ReactNode;
}) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ["email", "google"],
        appearance: { theme: "light", accentColor: "#14532d" },
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
        },
        defaultChain: bscTestnet,
        supportedChains: [bscTestnet],
      }}
    >
      <Inner>{children}</Inner>
    </PrivyProvider>
  );
}
