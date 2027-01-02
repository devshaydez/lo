import { describe, expect, it } from "vitest";
import { isWalletOnlyLogin, pickActiveWallet } from "../lib/wallet-identity";

const embedded = { address: "0xembedded", walletClientType: "privy" };
const external = { address: "0xexternal", walletClientType: "metamask" };

describe("wallet sign-in identity", () => {
  it("wallet-only login keeps the external address, funds and history", () => {
    expect(pickActiveWallet([embedded, external], true)).toBe(external);
    expect(pickActiveWallet([external], true)).toBe(external);
  });
  it("email/Google login uses the embedded wallet", () => {
    expect(pickActiveWallet([external, embedded], false)).toBe(embedded);
  });
  it("detects wallet-only login from linked accounts", () => {
    expect(isWalletOnlyLogin({ linkedAccounts: [{ type: "wallet" }] })).toBe(true);
    expect(
      isWalletOnlyLogin({ email: {}, linkedAccounts: [{ type: "wallet" }] }),
    ).toBe(false);
    expect(isWalletOnlyLogin(null)).toBe(false);
  });
});
