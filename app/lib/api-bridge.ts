// Bridge between PrivyShell (React, owns the Privy session and embedded
// wallet) and lib/api.ts (the supplied frontend's module singleton).
// PrivyShell registers the live session here on every render; api.ts
// reads it. Nothing visual lives here.
import type { LoWallet } from "../components/wallet-context";

export type ApiBridge = {
  // Privy itself has finished initialising (session restore decided).
  ready: boolean;
  authenticated: boolean;
  wallet: LoWallet;
  // No email means Google, matching the supplied sign-in popup.
  // method 'wallet' opens Privy external wallet login; that wallet
  // address becomes the identity, funds and history included.
  login: (email?: string, method?: 'wallet') => void;
  logout: () => void;
};

let bridge: ApiBridge | null = null;

export function registerApiBridge(next: ApiBridge | null): void {
  bridge = next;
}

export function getApiBridge(): ApiBridge | null {
  return bridge;
}
