"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { PrivyProvider, usePrivy, useSendTransaction, useWallets } from "@privy-io/react-auth";
import { bscTestnet } from "viem/chains";
import { createWalletClient, custom } from "viem";
import { LoWalletProvider, type LoWallet } from "./wallet-context";
import { BSC_TESTNET_CHAIN_ID } from "../lib/config";
import { requestDrip } from "../lib/drip-client";
import { registerApiBridge } from "../lib/api-bridge";
import { isWalletOnlyLogin, pickActiveWallet } from "../lib/wallet-identity";

function Inner({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { sendTransaction } = useSendTransaction();
  const embeddedWallet = wallets.find((w) => w.walletClientType === "privy");
  // Identity per lib/wallet-identity: wallet sign-in keeps its own
  // address, funds and history; email/Google uses the embedded one.
  const embedded = pickActiveWallet(wallets, isWalletOnlyLogin(user as any));
  const isExternal = Boolean(embedded && embedded.walletClientType !== "privy");

  // Auto-drip once per embedded wallet address after sign-in, so a
  // fresh wallet holds tBNB gas before the first action. Silent on
  // every outcome, including 409 already funded: no UI, no wallet
  // prompt copy, nothing to tap. The ref guards repeats across
  // re-renders for the life of this mount; a later sign-in mounts
  // again and the server balance threshold decides.
  const dripAttemptedFor = useRef<Set<string>>(new Set());
  const embeddedAddress = embeddedWallet?.address ?? null;
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!ready || !authenticated || !embeddedWallet || !embeddedAddress || !userId) {
      return;
    }
    const key = embeddedAddress.toLowerCase();
    if (dripAttemptedFor.current.has(key)) return;
    dripAttemptedFor.current.add(key);
    void (async () => {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        // Session not fully ready yet. Allow a retry when the effect
        // next runs instead of burning the one attempt.
        dripAttemptedFor.current.delete(key);
        return;
      }
      const provider = await embeddedWallet.getEthereumProvider();
      const signer = createWalletClient({
        account: embeddedAddress as `0x${string}`,
        chain: bscTestnet,
        transport: custom(provider),
      });
      await requestDrip({
        address: embeddedAddress,
        userId,
        accessToken,
        signMessage: (message) =>
          signer.signMessage({
            account: embeddedAddress as `0x${string}`,
            message,
          }),
      });
    })().catch(() => undefined);
    // embeddedWallet identity can change across renders; the address
    // and user id are the attempt identity, guarded by the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authenticated, embeddedAddress, userId]);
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
    signIn: () => login({ loginMethods: ["email", "google", "wallet"] }),
    signOut: () => void logout(),
    sendTransaction: async ({ to, data, sponsor }) => {
      const result = await sendTransaction(
        {
          to: (to ?? undefined) as `0x${string}` | undefined,
          data: data as `0x${string}`,
          chainId: BSC_TESTNET_CHAIN_ID,
        },
        // Sponsor only when the env flag is on. Drip is the primary path.
        { sponsor: sponsor && !isExternal, address: embedded?.address },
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

  // Register the live session for lib/api.ts, the supplied frontend's
  // module singleton. Every render, so closures stay current; cleared
  // only on unmount.
  useEffect(() => {
    registerApiBridge({
      ready: Boolean(ready),
      authenticated: Boolean(authenticated),
      wallet,
      login: (email?: string, method?: "wallet") =>
        method === "wallet"
          ? login({ loginMethods: ["wallet"] })
          : email
            ? login({
                loginMethods: ["email"],
                prefill: { type: "email", value: email },
              })
            : login({ loginMethods: ["google"] }),
      logout: () => void logout(),
    });
  });
  useEffect(() => () => registerApiBridge(null), []);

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
        loginMethods: ["email", "google", "wallet"],
        appearance: { theme: "light", accentColor: "#14532d" },
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
          // No wallet UI anywhere: embedded signing and transactions are
          // silent. The supplied action modal is a native dialog in the
          // top layer, so a Privy wallet prompt would also be hidden
          // behind it.
          showWalletUIs: false,
        },
        defaultChain: bscTestnet,
        supportedChains: [bscTestnet],
      }}
    >
      <Inner>{children}</Inner>
    </PrivyProvider>
  );
}
