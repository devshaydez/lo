import { describe, expect, it } from "vitest";
import {
  MemoryInviteStore,
  bindInvite,
  createInvite,
  hashToken,
  publicInviteView,
} from "../lib/invites";

const WALLET = "0x1111111111111111111111111111111111111111";

describe("invite tokens", () => {
  it("stores only the token hash", async () => {
    const store = new MemoryInviteStore();
    const { invite, token, magicLinkPath } = await createInvite(store, {
      email: "Contractor@Example.com",
      role: "contractor",
      invitedBy: "payer",
      nowSeconds: 1000,
    });
    expect(invite.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(await store.list())).not.toContain(token);
    expect(magicLinkPath).toContain("/invite?token=");
    expect(publicInviteView(invite)).not.toHaveProperty("tokenHash");
  });
  it("binds once, checks email, returns on chain step", async () => {
    const store = new MemoryInviteStore();
    const { token } = await createInvite(store, {
      email: "a@example.com", role: "contractor", invitedBy: "payer", nowSeconds: 1000,
    });
    await expect(
      bindInvite(store, { token, email: "b@example.com", walletAddress: WALLET, nowSeconds: 1001 }),
    ).rejects.toThrow("does not match");
    const bound = await bindInvite(store, {
      token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1002,
    });
    expect(bound.invite.status).toBe("bound");
    expect(bound.invite.boundWallet).toBe(WALLET);
    expect(bound.onChainStep.kind).toBe("register-contractor");
    await expect(
      bindInvite(store, { token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1003 }),
    ).rejects.toThrow("already used");
  });
  it("accountant expiry is required and carried", async () => {
    const store = new MemoryInviteStore();
    await expect(
      createInvite(store, { email: "acc@example.com", role: "accountant", invitedBy: "payer", nowSeconds: 1000 }),
    ).rejects.toThrow("expiry");
    const { token, invite } = await createInvite(store, {
      email: "acc@example.com", role: "accountant", invitedBy: "payer",
      accountantExpiry: 5000, nowSeconds: 1000,
    });
    expect(invite.accountantExpiry).toBe(5000);
    const bound = await bindInvite(store, {
      token, email: "acc@example.com", walletAddress: WALLET, nowSeconds: 1001,
    });
    expect(bound.onChainStep.kind).toBe("create-delegation");
    expect(bound.onChainStep.accountantExpiry).toBe(5000);
  });
  it("expired tokens refuse and mark expired", async () => {
    const store = new MemoryInviteStore();
    const { token } = await createInvite(store, {
      email: "a@example.com", role: "verifier", invitedBy: "payer",
      ttlSeconds: 10, nowSeconds: 1000,
    });
    await expect(
      bindInvite(store, { token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1010 }),
    ).rejects.toThrow("expired");
  });
  it("rejects amounts", async () => {
    const store = new MemoryInviteStore();
    await expect(
      createInvite(store, {
        email: "a@example.com", role: "contractor", invitedBy: "payer", amount: 5,
      } as never),
    ).rejects.toThrow("never store amounts");
  });

  it("caps invite ttl and accountant expiry", async () => {
    const store = new MemoryInviteStore();
    await expect(createInvite(store, {
      email: "a@example.com", role: "contractor", invitedBy: "payer",
      ttlSeconds: 31 * 24 * 3600, nowSeconds: 1000,
    })).rejects.toThrow("30 days");
    await expect(createInvite(store, {
      email: "acc@example.com", role: "accountant", invitedBy: "payer",
      accountantExpiry: 1000 + 400 * 24 * 3600, nowSeconds: 1000,
    })).rejects.toThrow("within one year");
  });
  it("concurrent binds of one token succeed exactly once", async () => {
    const store = new MemoryInviteStore();
    const { token } = await createInvite(store, {
      email: "a@example.com", role: "contractor", invitedBy: "payer", nowSeconds: 1000,
    });
    const results = await Promise.allSettled([
      bindInvite(store, { token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1001 }),
      bindInvite(store, { token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1001 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
});
