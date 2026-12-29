"use client";
import { createContext, useContext, type ReactNode } from "react";

// The embedded wallet is an internal detail. Screens never show a connect
// wallet button and never use an address as primary UI. This context only
// carries what execution needs: readiness, the sender address for proof
// binding, a signer for decryption permits, and a send function.
export type LoWallet = {
  ready: boolean;
  authenticated: boolean;
  senderAddress: string | null;
  email: string | null;
  signIn: (() => void) | null;
  signOut: (() => void) | null;
  // to is null only for a contract deployment transaction.
  sendTransaction: ((args: {
    to: string | null;
    data: string;
    sponsor: boolean;
  }) => Promise<string>) | null;
  getSigner: (() => Promise<unknown>) | null;
  // Privy access token for server routes that verify the session.
  getAccessToken: (() => Promise<string | null>) | null;
};

const unavailableWallet: LoWallet = {
  ready: false,
  authenticated: false,
  senderAddress: null,
  email: null,
  signIn: null,
  signOut: null,
  sendTransaction: null,
  getSigner: null,
  getAccessToken: null,
};

const Ctx = createContext<LoWallet>(unavailableWallet);

export function LoWalletProvider({
  value,
  children,
}: {
  value: LoWallet;
  children: ReactNode;
}) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLoWallet(): LoWallet {
  return useContext(Ctx);
}
