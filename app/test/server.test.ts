import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MemoryInviteStore,
  bindInvite,
  createInvite,
  hashToken,
  lookupBoundWallet,
} from "../lib/invites";
import { readFileSync } from "node:fs";
import { pgConnectionConfig } from "../lib/pg-config";
import {
  LO_SERVER_SCHEMA_SQL,
  MemoryRateLimitStore,
  PostgresInviteStore,
  PostgresRateLimitStore,
  resetServerStoresForTests,
  selectStores,
  type QueryFn,
} from "../lib/server-store";
import {
  PrivyAuthError,
  resetPrivyJwksCacheForTests,
  verifyPrivySession,
  type FetchFn,
} from "../lib/privy-server";
import { dripProofMessage, runDrip, verifyDripProof } from "../lib/drip";
import { privateKeyToAccount } from "viem/accounts";

const WALLET = "0x1111111111111111111111111111111111111111";

describe("durable store fallback rules", () => {
  it("production without DATABASE_URL refuses process memory", () => {
    expect(() => selectStores({ NODE_ENV: "production" })).toThrow("DATABASE_URL");
    expect(() =>
      selectStores({ NODE_ENV: "production", LO_ALLOW_LOCAL_DEV_STORE: "1" }),
    ).toThrow("DATABASE_URL");
  });

  it("development without the explicit flag refuses", () => {
    expect(() => selectStores({ NODE_ENV: "development" })).toThrow(
      "LO_ALLOW_LOCAL_DEV_STORE=1",
    );
  });

  it("explicit local dev store warns loudly and is not durable", () => {
    const warnings: string[] = [];
    const stores = selectStores(
      { NODE_ENV: "development", LO_ALLOW_LOCAL_DEV_STORE: "1" },
      { warn: (m) => warnings.push(m) },
    );
    expect(stores.durable).toBe(false);
    expect(stores.invites.label).toContain("development only");
    expect(warnings.join(" ")).toContain("local development store only");
  });

  it("DATABASE_URL selects Postgres stores", () => {
    const query: QueryFn = async () => ({ rows: [] });
    const stores = selectStores(
      { NODE_ENV: "production", DATABASE_URL: "postgres://example.invalid/lo" },
      { query },
    );
    expect(stores.durable).toBe(true);
    expect(stores.invites).toBeInstanceOf(PostgresInviteStore);
    expect(stores.rateLimits).toBeInstanceOf(PostgresRateLimitStore);
  });
});

describe("postgres invite and rate limit stores", () => {
  it("invite put and getByEmail round trip through SQL parameters", async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const row = {
      id: "abc",
      email: "a@example.com",
      role: "contractor",
      invited_by: "payer@example.com",
      token_hash: "ff".repeat(32),
      created_at: 1000,
      expires_at: 2000,
      accountant_expiry: null,
      status: "bound",
      bound_wallet: WALLET,
      bound_at: 1500,
    };
    const query: QueryFn = async (text, params) => {
      calls.push({ text, params });
      return { rows: text.startsWith("select") ? [row] : [] };
    };
    const store = new PostgresInviteStore(query);
    const found = await store.getByEmail("A@Example.com");
    expect(found?.boundWallet).toBe(WALLET);
    // First call through a query function creates the schema.
    expect(calls[0].text).toContain("create table if not exists lo_invites");
    expect(calls[1].params).toEqual(["a@example.com"]);
    await store.put(found!);
    expect(calls[2].text).toContain("insert into lo_invites");
    expect(calls[2].params).toContain(WALLET);
  });

  it("conditional bind is one update guarded on pending, returning the row", async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const tokenHash = "ab".repeat(32);
    const boundRow = {
      id: "abc",
      email: "a@example.com",
      role: "contractor",
      invited_by: "payer@example.com",
      token_hash: tokenHash,
      created_at: 1000,
      expires_at: 2000,
      accountant_expiry: null,
      status: "bound",
      bound_wallet: WALLET,
      bound_at: 1500,
    };
    let updateMatches = true;
    const query: QueryFn = async (text, params) => {
      calls.push({ text, params });
      return { rows: updateMatches ? [boundRow] : [] };
    };
    const store = new PostgresInviteStore(query);
    const bound = await store.bindIfPending(tokenHash, WALLET, 1500);
    expect(bound?.status).toBe("bound");
    expect(bound?.boundWallet).toBe(WALLET);
    expect(bound?.boundAt).toBe(1500);
    // Schema creation, then the one conditional update.
    expect(calls).toHaveLength(2);
    expect(calls[0].text).toContain("create table if not exists lo_invites");
    const sql = calls[1].text.replace(/\s+/g, " ");
    expect(sql).toContain("update lo_invites");
    expect(sql).toContain("status = 'bound'");
    expect(sql).toContain("bound_wallet = $2");
    expect(sql).toContain("bound_at = $3");
    expect(sql).toContain("where token_hash = $1 and status = 'pending'");
    expect(sql).toContain("returning");
    expect(calls[1].params).toEqual([tokenHash, WALLET, 1500]);
    // Zero rows back means another bind won the pending row first, or
    // the invite is not pending. The bind fails, nothing is rebound.
    updateMatches = false;
    expect(await store.bindIfPending(tokenHash, WALLET, 1501)).toBeNull();
  });

  it("bindInvite fails as already used when the conditional bind matches no row", async () => {
    // The read sees a pending invite, so every caller check passes,
    // but the conditional update matches no row: a bind on another
    // instance won between the read and the update.
    const pendingRow = {
      id: "abc",
      email: "a@example.com",
      role: "contractor",
      invited_by: "payer@example.com",
      token_hash: hashToken("raw-token"),
      created_at: 1000,
      expires_at: 2000,
      accountant_expiry: null,
      status: "pending",
      bound_wallet: null,
      bound_at: null,
    };
    const query: QueryFn = async (text) => ({
      rows: text.startsWith("select") ? [pendingRow] : [],
    });
    const store = new PostgresInviteStore(query);
    await expect(
      bindInvite(store, {
        token: "raw-token",
        email: "a@example.com",
        walletAddress: WALLET,
        nowSeconds: 1500,
      }),
    ).rejects.toThrow("already used");
  });

  it("rate limit upsert count decides, per bucket and window", async () => {
    let count = 0;
    const query: QueryFn = async (text) => {
      if (text.includes("create table if not exists")) return { rows: [] };
      count += 1;
      return { rows: [{ count }] };
    };
    const limits = new PostgresRateLimitStore(query);
    expect(await limits.allow("drip-address", WALLET, 2, 1000, 5000)).toBe(true);
    expect(await limits.allow("drip-address", WALLET, 2, 1000, 5000)).toBe(true);
    expect(await limits.allow("drip-address", WALLET, 2, 1000, 5000)).toBe(false);
  });

  it("memory rate limiter enforces its window", async () => {
    const limits = new MemoryRateLimitStore();
    expect(await limits.allow("b", "k", 1, 1000, 0)).toBe(true);
    expect(await limits.allow("b", "k", 1, 1000, 10)).toBe(false);
    expect(await limits.allow("b", "k", 1, 1000, 2000)).toBe(true);
  });
});

describe("pg connection config", () => {
  it("Render and Neon hosts and sslmode=require get TLS without chain verification, sslmode stripped", () => {
    const render = pgConnectionConfig(
      "postgres://user:pass@dpg-example-a.oregon-postgres.render.com:5432/lo",
    );
    expect(render.ssl).toEqual({ rejectUnauthorized: false });
    expect(render.connectionString).toContain("dpg-example-a.oregon-postgres.render.com");
    const neon = pgConnectionConfig(
      "postgres://user:pass@ep-example.eu-central-1.aws.neon.tech/lo?sslmode=require",
    );
    expect(neon.ssl).toEqual({ rejectUnauthorized: false });
    expect(neon.connectionString).not.toContain("sslmode");
    const generic = pgConnectionConfig(
      "postgres://user:pass@db.example.com/lo?sslmode=require&application_name=lo",
    );
    expect(generic.ssl).toEqual({ rejectUnauthorized: false });
    expect(generic.connectionString).not.toContain("sslmode");
    expect(generic.connectionString).toContain("application_name=lo");
  });

  it("verify-full keeps verification, localhost and disable get no TLS, plain hosts get no ssl option", () => {
    const verified = pgConnectionConfig(
      "postgres://user:pass@dpg-example-a.oregon-postgres.render.com/lo?sslmode=verify-full",
    );
    expect(verified.ssl).toEqual({ rejectUnauthorized: true });
    expect(verified.connectionString).not.toContain("sslmode");
    expect(
      pgConnectionConfig("postgres://user:pass@localhost:5432/lo?sslmode=require").ssl,
    ).toBeUndefined();
    expect(
      pgConnectionConfig("postgres://user:pass@127.0.0.1:5432/lo").ssl,
    ).toBeUndefined();
    expect(
      pgConnectionConfig(
        "postgres://user:pass@dpg-example-a.oregon-postgres.render.com/lo?sslmode=disable",
      ).ssl,
    ).toBeUndefined();
    expect(
      pgConnectionConfig("postgres://user:pass@db.example.com/lo").ssl,
    ).toBeUndefined();
    expect(pgConnectionConfig("not a url")).toEqual({ connectionString: "not a url" });
  });
});

describe("postgres auto-schema", () => {
  it("schema runs once before the first query, shared across stores on one query function", async () => {
    const calls: string[] = [];
    const query: QueryFn = async (text) => {
      calls.push(text);
      return { rows: text.includes("lo_rate_limits") && text.startsWith("insert") ? [{ count: 1 }] : [] };
    };
    const invites = new PostgresInviteStore(query);
    const limits = new PostgresRateLimitStore(query);
    await invites.list();
    expect(await limits.allow("drip-address", WALLET, 3, 1000, 5000)).toBe(true);
    await invites.getById("abc");
    const schemaCalls = calls.filter((t) => t.includes("create table if not exists"));
    expect(schemaCalls).toHaveLength(1);
    expect(calls[0]).toContain("create table if not exists lo_invites");
    expect(calls[0]).toContain("create table if not exists lo_rate_limits");
    expect(calls[0]).toContain("create index if not exists lo_invites_email_idx");
    expect(calls[0]).toContain("create index if not exists lo_rate_limits_window_idx");
    expect(calls[1]).toContain("select");
  });

  it("a failed schema attempt is retried on the next use, then runs no more", async () => {
    let schemaAttempts = 0;
    const query: QueryFn = async (text) => {
      if (text.includes("create table if not exists")) {
        schemaAttempts += 1;
        if (schemaAttempts === 1) throw new Error("connection refused");
        return { rows: [] };
      }
      return { rows: [] };
    };
    const store = new PostgresInviteStore(query);
    await expect(store.list()).rejects.toThrow("connection refused");
    await expect(store.list()).resolves.toEqual([]);
    await expect(store.list()).resolves.toEqual([]);
    expect(schemaAttempts).toBe(2);
  });

  it("embedded schema matches the migration file statements", () => {
    const migration = readFileSync(
      new URL("../db/migrations/001_lo_server.sql", import.meta.url),
      "utf8",
    );
    const normalize = (sql: string) =>
      sql
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    expect(normalize(LO_SERVER_SCHEMA_SQL)).toBe(normalize(migration));
  });
});

describe("email lookup from invite records", () => {
  it("only a bound invite resolves", async () => {
    const store = new MemoryInviteStore();
    await expect(lookupBoundWallet(store, "a@example.com")).rejects.toThrow(
      "No bound account",
    );
    const { token } = await createInvite(store, {
      email: "a@example.com",
      role: "contractor",
      invitedBy: "payer",
      nowSeconds: 1000,
    });
    await expect(lookupBoundWallet(store, "a@example.com")).rejects.toThrow(
      "No bound account",
    );
    const { bindInvite } = await import("../lib/invites");
    await bindInvite(store, {
      token,
      email: "a@example.com",
      walletAddress: WALLET,
      nowSeconds: 1001,
    });
    await expect(lookupBoundWallet(store, "A@example.com")).resolves.toBe(WALLET);
  });
});

describe("privy session verification", () => {
  beforeEach(() => resetPrivyJwksCacheForTests());

  async function signedToken(payload: Record<string, unknown>) {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const signingInput = `${encode({ alg: "ES256", kid: "test-key", typ: "JWT" })}.${encode(payload)}`;
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      new TextEncoder().encode(signingInput),
    );
    const token = `${signingInput}.${Buffer.from(signature).toString("base64url")}`;
    const fetchFn: FetchFn = async (url) => {
      if (url.endsWith("/jwks.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ keys: [{ ...jwk, kid: "test-key" }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          linked_accounts: [
            { type: "email", address: "Person@Example.com" },
            { type: "wallet", address: WALLET },
          ],
        }),
      };
    };
    return { token, fetchFn };
  }

  it("verifies signature and takes email and wallet from the profile", async () => {
    const now = 1_800_000_000;
    const { token, fetchFn } = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "did:privy:user1",
      exp: now + 3600,
    });
    const session = await verifyPrivySession(
      new Request("http://localhost/api", {
        headers: { authorization: `Bearer ${token}` },
      }),
      { NODE_ENV: "production", PRIVY_APP_ID: "app-1", PRIVY_APP_SECRET: "secret" },
      { fetchFn, nowSeconds: now },
    );
    expect(session.email).toBe("person@example.com");
    expect(session.walletAddresses).toEqual([WALLET]);
    expect(session.devFallback).toBe(false);
    expect(session.profileVerified).toBe(true);
  });

  it("rejects expired, wrong audience and missing tokens", async () => {
    const now = 1_800_000_000;
    const env = { NODE_ENV: "production", PRIVY_APP_ID: "app-1", PRIVY_APP_SECRET: "s" };
    const expired = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "u",
      exp: now - 1,
    });
    await expect(
      verifyPrivySession(
        new Request("http://localhost", {
          headers: { authorization: `Bearer ${expired.token}` },
        }),
        env,
        { fetchFn: expired.fetchFn, nowSeconds: now },
      ),
    ).rejects.toThrow("expired");
    await expect(
      verifyPrivySession(new Request("http://localhost"), env, { nowSeconds: now }),
    ).rejects.toThrow("verified Privy session is required");
  });

  it("refetches JWKS once on unknown kid so key rotation does not lock out valid tokens", async () => {
    const now = 1_800_000_000;
    const { token, fetchFn: freshFetch } = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "did:privy:user1",
      exp: now + 3600,
    });
    // First JWKS response is the pre-rotation set without the token kid,
    // which also primes the one hour cache. The refetch returns the
    // rotated set from signedToken.
    let jwksCalls = 0;
    const fetchFn: FetchFn = async (url, init) => {
      if (url.endsWith("/jwks.json")) {
        jwksCalls += 1;
        if (jwksCalls === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ keys: [{ kid: "old-key", kty: "EC" }] }),
          };
        }
      }
      return freshFetch(url, init);
    };
    const session = await verifyPrivySession(
      new Request("http://localhost/api", {
        headers: { authorization: `Bearer ${token}` },
      }),
      { NODE_ENV: "production", PRIVY_APP_ID: "app-1", PRIVY_APP_SECRET: "secret" },
      { fetchFn, nowSeconds: now },
    );
    expect(session.email).toBe("person@example.com");
    expect(jwksCalls).toBe(2);
  });

  it("never falls back to another key for an unknown kid after refetch", async () => {
    const now = 1_800_000_000;
    const { token } = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "did:privy:user1",
      exp: now + 3600,
    });
    let jwksCalls = 0;
    const fetchFn: FetchFn = async (url) => {
      if (url.endsWith("/jwks.json")) {
        jwksCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ keys: [{ kid: "some-other-key", kty: "EC" }] }),
        };
      }
      throw new Error("profile must not be fetched for an unverified token");
    };
    await expect(
      verifyPrivySession(
        new Request("http://localhost/api", {
          headers: { authorization: `Bearer ${token}` },
        }),
        { NODE_ENV: "production", PRIVY_APP_ID: "app-1", PRIVY_APP_SECRET: "secret" },
        { fetchFn, nowSeconds: now },
      ),
    ).rejects.toThrow("Invalid Privy token signature");
    expect(jwksCalls).toBe(2);
  });

  it("fails closed in production when the app secret is unset", async () => {
    const error = await verifyPrivySession(new Request("http://localhost"), {
      NODE_ENV: "production",
      PRIVY_APP_ID: "app-1",
      LO_ALLOW_LOCAL_DEV_AUTH: "1",
    }).catch((e) => e);
    expect(error).toBeInstanceOf(PrivyAuthError);
    expect(error.status).toBe(503);
  });

  it("drip session without the secret: unauthenticated is 401, not 503", async () => {
    const error = await verifyPrivySession(
      new Request("http://localhost/api/drip", { method: "POST" }),
      { NODE_ENV: "production", PRIVY_APP_ID: "app-1" },
      { profile: "if-configured" },
    ).catch((e) => e);
    expect(error).toBeInstanceOf(PrivyAuthError);
    expect(error.status).toBe(401);
  });

  it("drip session without the secret verifies the token by JWKS only, no profile read", async () => {
    const now = 1_800_000_000;
    const { token, fetchFn: baseFetch } = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "did:privy:user1",
      exp: now + 3600,
    });
    let profileCalls = 0;
    const fetchFn: FetchFn = async (url, init) => {
      if (!url.endsWith("/jwks.json")) profileCalls += 1;
      return baseFetch(url, init);
    };
    const session = await verifyPrivySession(
      new Request("http://localhost/api/drip", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
      { NODE_ENV: "production", PRIVY_APP_ID: "app-1" },
      { fetchFn, nowSeconds: now, profile: "if-configured" },
    );
    expect(session.userId).toBe("did:privy:user1");
    expect(session.email).toBeNull();
    expect(session.walletAddresses).toEqual([]);
    expect(session.profileVerified).toBe(false);
    expect(profileCalls).toBe(0);
  });

  it("email routes still fail closed without the secret, even with a valid token", async () => {
    const now = 1_800_000_000;
    const { token, fetchFn } = await signedToken({
      iss: "privy.io",
      aud: "app-1",
      sub: "did:privy:user1",
      exp: now + 3600,
    });
    const error = await verifyPrivySession(
      new Request("http://localhost/api/invites/bind", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
      { NODE_ENV: "production", PRIVY_APP_ID: "app-1" },
      { fetchFn, nowSeconds: now },
    ).catch((e) => e);
    expect(error).toBeInstanceOf(PrivyAuthError);
    expect(error.status).toBe(503);
  });

  it("local dev auth works only outside production with the explicit flag", async () => {
    const session = await verifyPrivySession(
      new Request("http://localhost", {
        headers: { "x-lo-dev-email": "dev@example.com", "x-lo-dev-wallet": WALLET },
      }),
      { NODE_ENV: "development", LO_ALLOW_LOCAL_DEV_AUTH: "1" },
    );
    expect(session.email).toBe("dev@example.com");
    expect(session.devFallback).toBe(true);
  });
});

describe("drip guards", () => {
  const env = {
    LO_DRIP_ALLOW_TESTNET: "shay-approved",
    LO_FAUCET_PRIVATE_KEY: "test-key-not-real",
    BSC_TESTNET_RPC_URL: "http://localhost:8545",
  };
  // Real signer accounts: the drip proof must recover to the
  // recipient, so the session wallet is a key this test controls.
  // Test keys only, never funded anywhere.
  const accounts = [1, 2, 3].map((n) =>
    privateKeyToAccount(`0x${n.toString(16).padStart(64, "0")}` as `0x${string}`),
  );
  const NOW = 1_800_000_000;
  async function proofFor(
    account: (typeof accounts)[number],
    userId = "u1",
    issuedAt = NOW,
    address = account.address,
  ) {
    return {
      proofIssuedAt: issuedAt,
      proofSignature: await account.signMessage({
        message: dripProofMessage(userId, address, issuedAt),
      }),
      nowSeconds: NOW,
    };
  }
  const session = {
    userId: "u1",
    email: "a@example.com",
    walletAddresses: [accounts[0].address],
    devFallback: false,
    profileVerified: true,
  };

  function stores() {
    return selectStores(
      { NODE_ENV: "development", LO_ALLOW_LOCAL_DEV_STORE: "1" },
      { warn: () => undefined },
    );
  }

  it("refuses a recipient at or above the 0.002 tBNB refill threshold", async () => {
    let sent = false;
    const result = await runDrip({
      env,
      session,
      address: accounts[0].address,
      ...(await proofFor(accounts[0])),
      stores: stores(),
      deps: {
        getBalance: async () => 2_000_000_000_000_000n,
        sendDrip: async () => {
          sent = true;
          return "0x" + "a".repeat(64);
        },
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(sent).toBe(false);
  });

  it("refills a near-empty recipient below the threshold", async () => {
    const result = await runDrip({
      env,
      session,
      address: accounts[0].address,
      ...(await proofFor(accounts[0])),
      stores: stores(),
      deps: {
        // Spent most of a 0.005 drip: 0.001 tBNB left.
        getBalance: async () => 1_000_000_000_000_000n,
        sendDrip: async () => "0x" + "e".repeat(64),
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toEqual({ ok: true, hash: "0x" + "e".repeat(64) });
  });

  it("refuses a recipient outside the verified session wallets, even with a valid proof", async () => {
    const result = await runDrip({
      env,
      session,
      address: accounts[1].address,
      ...(await proofFor(accounts[1])),
      stores: stores(),
      deps: {
        getBalance: async () => 0n,
        sendDrip: async () => "0x" + "a".repeat(64),
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses when the approval flag is off", async () => {
    const result = await runDrip({
      env: { ...env, LO_DRIP_ALLOW_TESTNET: "" },
      session,
      address: accounts[0].address,
      ...(await proofFor(accounts[0])),
      stores: stores(),
      deps: {
        getBalance: async () => 0n,
        sendDrip: async () => "0x" + "a".repeat(64),
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it("sends once to an empty session wallet and asserts the receipt", async () => {
    const result = await runDrip({
      env,
      session,
      address: accounts[0].address,
      ...(await proofFor(accounts[0])),
      stores: stores(),
      deps: {
        getBalance: async () => 0n,
        sendDrip: async () => "0x" + "b".repeat(64),
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toEqual({ ok: true, hash: "0x" + "b".repeat(64) });
  });

  it("serialises concurrent drips so sends never overlap on the faucet key", async () => {
    const wallets = accounts.map((a) => a.address);
    const multiSession = { ...session, walletAddresses: wallets };
    const sharedStores = stores();
    let activeSends = 0;
    let maxActiveSends = 0;
    const sendOrder: string[] = [];
    const deps = {
      getBalance: async () => 0n,
      sendDrip: async (address: string) => {
        activeSends += 1;
        maxActiveSends = Math.max(maxActiveSends, activeSends);
        sendOrder.push(address);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeSends -= 1;
        return "0x" + address[2].repeat(64);
      },
      waitReceipt: async () => ({ status: "success" as const }),
    };
    const proofs = await Promise.all(accounts.map((a) => proofFor(a)));
    const results = await Promise.all(
      wallets.map((address, i) =>
        runDrip({
          env,
          session: multiSession,
          address,
          ...proofs[i],
          stores: sharedStores,
          deps,
        }),
      ),
    );
    expect(maxActiveSends).toBe(1);
    expect(sendOrder).toEqual(wallets);
    expect(results.every((r) => r.ok)).toBe(true);
    const hashes = results.map((r) => (r.ok ? r.hash : ""));
    expect(new Set(hashes).size).toBe(wallets.length);
  });

  it("a failing send does not block the next drip in the queue", async () => {
    const wallets = [accounts[0].address, accounts[1].address];
    const multiSession = { ...session, walletAddresses: wallets };
    const sharedStores = stores();
    const deps = {
      getBalance: async () => 0n,
      sendDrip: async (address: string) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (address === accounts[0].address) throw new Error("nonce too low");
        return "0x" + "c".repeat(64);
      },
      waitReceipt: async () => ({ status: "success" as const }),
    };
    const proofs = await Promise.all(
      [accounts[0], accounts[1]].map((a) => proofFor(a)),
    );
    const [failed, next] = await Promise.all(
      wallets.map((address, i) =>
        runDrip({
          env,
          session: multiSession,
          address,
          ...proofs[i],
          stores: sharedStores,
          deps,
        }),
      ),
    );
    expect(failed).toMatchObject({ ok: false, status: 502 });
    expect(next).toEqual({ ok: true, hash: "0x" + "c".repeat(64) });
  });

  it("concurrent drips to one near-empty address send only once", async () => {
    const sharedStores = stores();
    let balance = 0n;
    let sends = 0;
    const deps = {
      getBalance: async () => balance,
      sendDrip: async () => {
        sends += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        balance = 5_000_000_000_000_000n;
        return "0x" + "d".repeat(64);
      },
      waitReceipt: async () => ({ status: "success" as const }),
    };
    // The balance check runs inside the queue, so the second drip
    // re-reads the balance after the first has landed and is refused
    // instead of double dripping the same address.
    const proof = await proofFor(accounts[0]);
    const results = await Promise.all([
      runDrip({
        env,
        session,
        address: accounts[0].address,
        ...proof,
        stores: sharedStores,
        deps,
      }),
      runDrip({
        env,
        session,
        address: accounts[0].address,
        ...proof,
        stores: sharedStores,
        deps,
      }),
    ]);
    expect(sends).toBe(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      expect.objectContaining({ ok: false, status: 409 }),
    ]);
  });

  it("proof message format is exact and a valid proof drips with no app secret profile", async () => {
    expect(dripProofMessage("did:privy:user1", accounts[0].address, NOW)).toBe(
      `Lo drip proof\nuser:did:privy:user1\naddress:${accounts[0].address.toLowerCase()}\nissued:${NOW}`,
    );
    // JWKS-only session as verifyPrivySession returns it when
    // PRIVY_APP_SECRET is unset: no email, no profile wallets.
    const noSecretSession = {
      userId: "u1",
      email: null,
      walletAddresses: [],
      devFallback: false,
      profileVerified: false,
    };
    const result = await runDrip({
      env,
      session: noSecretSession,
      address: accounts[0].address,
      ...(await proofFor(accounts[0])),
      stores: stores(),
      deps: {
        getBalance: async () => 0n,
        sendDrip: async () => "0x" + "f".repeat(64),
        waitReceipt: async () => ({ status: "success" }),
      },
    });
    expect(result).toEqual({ ok: true, hash: "0x" + "f".repeat(64) });
  });

  it("proof signed by a different wallet than the recipient is refused", async () => {
    const proof = await proofFor(accounts[1], "u1", NOW, accounts[0].address);
    const result = await verifyDripProof({
      session,
      address: accounts[0].address,
      ...proof,
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("proof issued more than five minutes either way is stale", async () => {
    for (const issuedAt of [NOW - 301, NOW + 301]) {
      const proof = await proofFor(accounts[0], "u1", issuedAt);
      const result = await verifyDripProof({
        session,
        address: accounts[0].address,
        ...proof,
      });
      expect(result).toMatchObject({ ok: false, status: 401 });
    }
    const fresh = await proofFor(accounts[0], "u1", NOW - 300);
    await expect(
      verifyDripProof({ session, address: accounts[0].address, ...fresh }),
    ).resolves.toEqual({ ok: true });
  });

  it("proof signed for a different user cannot be replayed under this session", async () => {
    const proof = await proofFor(accounts[0], "did:privy:someone-else");
    const result = await verifyDripProof({
      session,
      address: accounts[0].address,
      ...proof,
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });
});

describe("invite bind takes email from the verified session", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetServerStoresForTests();
    process.env.NODE_ENV = "development";
    process.env.LO_ALLOW_LOCAL_DEV_STORE = "1";
    process.env.LO_ALLOW_LOCAL_DEV_AUTH = "1";
    delete process.env.DATABASE_URL;
    delete process.env.PRIVY_APP_ID;
    delete process.env.PRIVY_APP_SECRET;
    delete process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    resetServerStoresForTests();
  });

  async function seedInvite() {
    const { getStores } = await import("../lib/server");
    const stores = await getStores();
    const { token } = await createInvite(stores.invites, {
      email: "invitee@example.com",
      role: "contractor",
      invitedBy: "payer@example.com",
    });
    return token;
  }

  it("rejects a client supplied email that disagrees with the session", async () => {
    const token = await seedInvite();
    const { POST } = await import("../app/api/invites/bind/route");
    const response = await POST(
      new Request("http://localhost/api/invites/bind", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lo-dev-email": "invitee@example.com",
          "x-lo-dev-wallet": WALLET,
        },
        body: JSON.stringify({ token, email: "attacker@example.com", walletAddress: WALLET }),
      }),
    );
    expect(response.status).toBe(400);
    const data = await response.json();
    expect(data.error).toContain("does not match your verified sign-in email");
  });

  it("binds with the session email when the client sends none", async () => {
    const token = await seedInvite();
    const { POST } = await import("../app/api/invites/bind/route");
    const response = await POST(
      new Request("http://localhost/api/invites/bind", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lo-dev-email": "invitee@example.com",
          "x-lo-dev-wallet": WALLET,
        },
        body: JSON.stringify({ token, walletAddress: WALLET }),
      }),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.invite.status).toBe("bound");
    expect(data.invite.email).toBe("invitee@example.com");
    expect(data.invite.boundWallet).toBe(WALLET);
  });

  it("lookup route resolves bound emails and plainly refuses unknown ones", async () => {
    const token = await seedInvite();
    const { POST: bind } = await import("../app/api/invites/bind/route");
    await bind(
      new Request("http://localhost/api/invites/bind", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lo-dev-email": "invitee@example.com",
          "x-lo-dev-wallet": WALLET,
        },
        body: JSON.stringify({ token, walletAddress: WALLET }),
      }),
    );
    const { POST: lookup } = await import("../app/api/invites/lookup/route");
    const headers = {
      "content-type": "application/json",
      "x-lo-dev-email": "payer@example.com",
      "x-lo-dev-wallet": WALLET,
    };
    const found = await lookup(
      new Request("http://localhost/api/invites/lookup", {
        method: "POST",
        headers,
        body: JSON.stringify({ email: "invitee@example.com" }),
      }),
    );
    expect(found.status).toBe(200);
    expect((await found.json()).walletAddress).toBe(WALLET);
    const missing = await lookup(
      new Request("http://localhost/api/invites/lookup", {
        method: "POST",
        headers,
        body: JSON.stringify({ email: "ghost@example.com" }),
      }),
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("No bound account");
  });
});
