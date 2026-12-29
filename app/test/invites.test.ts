import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FileInviteStore,
  MemoryInviteStore,
  bindInvite,
  createInvite,
  hashToken,
  publicInviteView,
} from "../lib/invites";

const WALLET = "0x1111111111111111111111111111111111111111";
const OTHER_WALLET = "0x2222222222222222222222222222222222222222";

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
    // A sequential second bind to a different wallet also fails and
    // leaves the first binding untouched.
    await expect(
      bindInvite(store, { token, email: "a@example.com", walletAddress: OTHER_WALLET, nowSeconds: 1004 }),
    ).rejects.toThrow("already used");
    const stored = await store.getByTokenHash(hashToken(token));
    expect(stored?.status).toBe("bound");
    expect(stored?.boundWallet).toBe(WALLET);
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
  it("concurrent binds of one token succeed exactly once and store the winner", async () => {
    const store = new MemoryInviteStore();
    const { token } = await createInvite(store, {
      email: "a@example.com", role: "contractor", invitedBy: "payer", nowSeconds: 1000,
    });
    // Different wallets, no in-process bind lock: the store conditional
    // bind is the only guard, as it is across server instances.
    const results = await Promise.allSettled([
      bindInvite(store, { token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1001 }),
      bindInvite(store, { token, email: "a@example.com", walletAddress: OTHER_WALLET, nowSeconds: 1001 }),
    ]);
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof bindInvite>>> =>
        r.status === "fulfilled",
    );
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason)).toContain("already used");
    const winner = fulfilled[0].value.invite.boundWallet;
    expect([WALLET, OTHER_WALLET]).toContain(winner);
    const stored = await store.getByTokenHash(hashToken(token));
    expect(stored?.status).toBe("bound");
    expect(stored?.boundWallet).toBe(winner);
  });

  it("conditional expire never overwrites a bound invite", async () => {
    const store = new MemoryInviteStore();
    const { token } = await createInvite(store, {
      email: "a@example.com", role: "contractor", invitedBy: "payer", nowSeconds: 1000,
    });
    await bindInvite(store, {
      token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1001,
    });
    // The cross-instance race: another instance read the invite as
    // pending, then its clock passed expiry after this bind landed.
    // The conditional expire must match no row and leave bound intact.
    expect(await store.expireIfPending(hashToken(token))).toBeNull();
    const stored = await store.getByTokenHash(hashToken(token));
    expect(stored?.status).toBe("bound");
    expect(stored?.boundWallet).toBe(WALLET);
  });

  it("file store conditional bind binds once, then returns null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lo-invites-"));
    try {
      const store = new FileInviteStore(join(dir, "invites.json"));
      const { token } = await createInvite(store, {
        email: "a@example.com", role: "contractor", invitedBy: "payer", nowSeconds: 1000,
      });
      const bound = await bindInvite(store, {
        token, email: "a@example.com", walletAddress: WALLET, nowSeconds: 1001,
      });
      expect(bound.invite.boundWallet).toBe(WALLET);
      expect(await store.bindIfPending(hashToken(token), OTHER_WALLET, 1002)).toBeNull();
      const stored = await store.getByTokenHash(hashToken(token));
      expect(stored?.boundWallet).toBe(WALLET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
