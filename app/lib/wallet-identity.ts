// Which connected wallet is the account. A wallet sign-in carries its
// own funds and history, so the external address is the identity and
// no fresh embedded wallet is forced. Email/Google sign-in uses the
// embedded wallet. Auto-drip stays embedded-only in PrivyShell.
export type WalletLike = { address: string; walletClientType: string };

export function isWalletOnlyLogin(user: {
  email?: unknown;
  google?: unknown;
  linkedAccounts?: { type: string }[];
} | null | undefined): boolean {
  return Boolean(
    user &&
      !user.email &&
      !user.google &&
      user.linkedAccounts?.some((a) => a.type === "wallet"),
  );
}

export function pickActiveWallet<T extends WalletLike>(
  wallets: T[],
  walletOnlyLogin: boolean,
): T | undefined {
  const embedded = wallets.find((w) => w.walletClientType === "privy");
  const external = wallets.find((w) => w.walletClientType !== "privy");
  return walletOnlyLogin ? (external ?? embedded) : (embedded ?? external);
}
