// Durable server store: invites and rate limits in Postgres via
// DATABASE_URL. The schema is created automatically on first use from
// LO_SERVER_SCHEMA_SQL below, which mirrors
// app/db/migrations/001_lo_server.sql (a test pins the two in step), so
// a fresh hosted database needs no manual migration step before the
// drip, invite or lookup routes can run. Every statement is
// create table or index if not exists, so running it against a
// database that already has the schema is a no-op.
//
// Fallback rules are explicit and fail closed:
// - DATABASE_URL set: Postgres, in every environment.
// - DATABASE_URL unset and NODE_ENV=production: refuse. Invites and rate
//   limits must never silently live in one process memory in production,
//   because a restart or a second instance would lose invites and reset
//   the drip limits.
// - DATABASE_URL unset outside production: in-memory or file store only
//   when LO_ALLOW_LOCAL_DEV_STORE=1, with a loud warning on every start.
//   Without that flag, refuse with instructions.
import { pgConnectionConfig } from "./pg-config";
import {
  FileInviteStore,
  MemoryInviteStore,
  type Invite,
  type InviteStore,
} from "./invites";

export type QueryFn = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

export interface RateLimitStore {
  readonly label: string;
  // Returns true when this hit is within the fixed window limit.
  allow(bucket: string, key: string, limit: number, windowMs: number, nowMs?: number): Promise<boolean>;
}

type InviteRow = Record<string, unknown>;

function rowToInvite(row: InviteRow): Invite {
  return {
    id: String(row.id),
    email: String(row.email),
    role: row.role as Invite["role"],
    invitedBy: String(row.invited_by),
    tokenHash: String(row.token_hash),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    accountantExpiry:
      row.accountant_expiry === null || row.accountant_expiry === undefined
        ? null
        : Number(row.accountant_expiry),
    status: row.status as Invite["status"],
    boundWallet: row.bound_wallet ? String(row.bound_wallet) : null,
    boundAt:
      row.bound_at === null || row.bound_at === undefined
        ? null
        : Number(row.bound_at),
  };
}

// Mirror of app/db/migrations/001_lo_server.sql, statements only.
// Keep the two in step: a test compares them.
export const LO_SERVER_SCHEMA_SQL = `
create table if not exists lo_invites (
  id text primary key,
  email text not null,
  role text not null check (role in ('contractor', 'accountant', 'verifier', 'issuer', 'lender')),
  invited_by text not null,
  token_hash text not null unique,
  created_at bigint not null,
  expires_at bigint not null,
  accountant_expiry bigint,
  status text not null check (status in ('pending', 'bound', 'expired', 'revoked')),
  bound_wallet text,
  bound_at bigint
);

create index if not exists lo_invites_email_idx
  on lo_invites (email, created_at desc);

create table if not exists lo_rate_limits (
  bucket text not null,
  key text not null,
  window_start bigint not null,
  count integer not null,
  primary key (bucket, key, window_start)
);

create index if not exists lo_rate_limits_window_idx
  on lo_rate_limits (window_start);
`;

// Schema creation runs once per query function, before the first real
// query through it, shared by every Postgres store built on that
// function. Concurrent first uses await the same promise. A failed
// attempt is forgotten, so the next use retries instead of the store
// being poisoned for the life of the process by one transient error.
const schemaReadyByQuery = new WeakMap<QueryFn, Promise<void>>();

export function ensureLoServerSchema(query: QueryFn): Promise<void> {
  let ready = schemaReadyByQuery.get(query);
  if (!ready) {
    ready = query(LO_SERVER_SCHEMA_SQL).then(
      () => undefined,
      (error) => {
        schemaReadyByQuery.delete(query);
        throw error;
      },
    );
    schemaReadyByQuery.set(query, ready);
  }
  return ready;
}

async function runQuery(
  query: QueryFn,
  text: string,
  params?: unknown[],
): Promise<{ rows: Array<Record<string, unknown>> }> {
  await ensureLoServerSchema(query);
  return query(text, params);
}

const INVITE_COLUMNS =
  "id, email, role, invited_by, token_hash, created_at, expires_at, accountant_expiry, status, bound_wallet, bound_at";

export class PostgresInviteStore implements InviteStore {
  readonly label = "postgres durable store (DATABASE_URL)";
  constructor(private query: QueryFn) {}

  async put(invite: Invite): Promise<void> {
    await runQuery(this.query, 
      `insert into lo_invites (${INVITE_COLUMNS})
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (id) do update set
         email = excluded.email,
         role = excluded.role,
         invited_by = excluded.invited_by,
         token_hash = excluded.token_hash,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at,
         accountant_expiry = excluded.accountant_expiry,
         status = excluded.status,
         bound_wallet = excluded.bound_wallet,
         bound_at = excluded.bound_at`,
      [
        invite.id,
        invite.email,
        invite.role,
        invite.invitedBy,
        invite.tokenHash,
        invite.createdAt,
        invite.expiresAt,
        invite.accountantExpiry,
        invite.status,
        invite.boundWallet,
        invite.boundAt,
      ],
    );
  }

  async bindIfPending(
    tokenHash: string,
    walletAddress: string,
    boundAt: number,
  ): Promise<Invite | null> {
    // One conditional update: the status = 'pending' predicate is the
    // guard, so concurrent binds of one token on different instances
    // cannot both succeed. Exactly one update matches the pending row
    // and returns it; every other bind matches no row and returns
    // null. An unconditional upsert here would let the last writer
    // win and silently rebind the invite to another wallet.
    const { rows } = await runQuery(this.query, 
      `update lo_invites set status = 'bound', bound_wallet = $2, bound_at = $3
       where token_hash = $1 and status = 'pending'
       returning ${INVITE_COLUMNS}`,
      [tokenHash, walletAddress, boundAt],
    );
    return rows.length ? rowToInvite(rows[0]) : null;
  }

  async expireIfPending(tokenHash: string): Promise<Invite | null> {
    // Same conditional shape as bindIfPending: only a still-pending
    // row moves to expired, so an expiry write can never overwrite a
    // bind that landed on another instance.
    const { rows } = await runQuery(this.query, 
      `update lo_invites set status = 'expired'
       where token_hash = $1 and status = 'pending'
       returning ${INVITE_COLUMNS}`,
      [tokenHash],
    );
    return rows.length ? rowToInvite(rows[0]) : null;
  }

  async getByTokenHash(tokenHash: string): Promise<Invite | null> {
    const { rows } = await runQuery(this.query, 
      `select ${INVITE_COLUMNS} from lo_invites where token_hash = $1`,
      [tokenHash],
    );
    return rows.length ? rowToInvite(rows[0]) : null;
  }

  async getById(id: string): Promise<Invite | null> {
    const { rows } = await runQuery(this.query, 
      `select ${INVITE_COLUMNS} from lo_invites where id = $1`,
      [id],
    );
    return rows.length ? rowToInvite(rows[0]) : null;
  }

  async getByEmail(email: string): Promise<Invite | null> {
    const { rows } = await runQuery(this.query, 
      `select ${INVITE_COLUMNS} from lo_invites where email = $1 order by created_at desc limit 1`,
      [email.trim().toLowerCase()],
    );
    return rows.length ? rowToInvite(rows[0]) : null;
  }

  async list(): Promise<Invite[]> {
    const { rows } = await runQuery(this.query, 
      `select ${INVITE_COLUMNS} from lo_invites order by created_at desc`,
    );
    return rows.map(rowToInvite);
  }
}

export class PostgresRateLimitStore implements RateLimitStore {
  readonly label = "postgres durable rate limits (DATABASE_URL)";
  constructor(private query: QueryFn) {}

  async allow(
    bucket: string,
    key: string,
    limit: number,
    windowMs: number,
    nowMs = Date.now(),
  ): Promise<boolean> {
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    // One atomic upsert: the count after this hit decides. Concurrent
    // instances cannot both slip under the limit.
    const { rows } = await runQuery(this.query, 
      `insert into lo_rate_limits (bucket, key, window_start, count)
       values ($1, $2, $3, 1)
       on conflict (bucket, key, window_start)
       do update set count = lo_rate_limits.count + 1
       returning count`,
      [bucket, key, windowStart],
    );
    const count = Number(rows[0]?.count ?? limit + 1);
    return count <= limit;
  }
}

export class MemoryRateLimitStore implements RateLimitStore {
  readonly label = "in-memory rate limits (local development only, not durable)";
  private hits = new Map<string, { count: number; windowStart: number }>();

  async allow(
    bucket: string,
    key: string,
    limit: number,
    windowMs: number,
    nowMs = Date.now(),
  ): Promise<boolean> {
    const mapKey = `${bucket}:${key}`;
    if (this.hits.size > 10000) {
      for (const [k, v] of this.hits) {
        if (nowMs - v.windowStart >= windowMs) this.hits.delete(k);
      }
    }
    const entry = this.hits.get(mapKey);
    if (!entry || nowMs - entry.windowStart >= windowMs) {
      this.hits.set(mapKey, { count: 1, windowStart: nowMs });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    return true;
  }
}

export type ServerStores = {
  invites: InviteStore;
  rateLimits: RateLimitStore;
  durable: boolean;
};

export type StoreEnv = Record<string, string | undefined>;

let cached: ServerStores | null = null;
let cachedQuery: QueryFn | null = null;

async function postgresQuery(databaseUrl: string): Promise<QueryFn> {
  if (cachedQuery) return cachedQuery;
  const { Pool } = await import("pg");
  // Explicit TLS config: see lib/pg-config.ts. Render and Neon hosts
  // and sslmode=require get TLS without chain verification,
  // verify-full keeps verification, localhost gets no TLS.
  const pool = new Pool({ ...pgConnectionConfig(databaseUrl), max: 5 });
  cachedQuery = async (text, params) => {
    const result = await pool.query(text, params as never[]);
    return { rows: result.rows as Array<Record<string, unknown>> };
  };
  return cachedQuery;
}

// Synchronous selection for tests and route guards. The Postgres query
// function is injected in tests; in the app it is built lazily from
// DATABASE_URL on first use.
export function selectStores(
  env: StoreEnv,
  deps: {
    query?: QueryFn;
    warn?: (message: string) => void;
  } = {},
): ServerStores {
  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  if (databaseUrl) {
    if (!deps.query) {
      throw new Error("Postgres store selected but no query function was provided.");
    }
    return {
      invites: new PostgresInviteStore(deps.query),
      rateLimits: new PostgresRateLimitStore(deps.query),
      durable: true,
    };
  }
  if (env.NODE_ENV === "production") {
    throw new Error(
      "DATABASE_URL is not set. Refusing to run invites and rate limits from process memory in production. Set DATABASE_URL; the schema is created automatically on first use.",
    );
  }
  if (env.LO_ALLOW_LOCAL_DEV_STORE !== "1") {
    throw new Error(
      "No durable store configured. Set DATABASE_URL for Postgres, or set LO_ALLOW_LOCAL_DEV_STORE=1 for an explicit local development store that loses data on restart.",
    );
  }
  const warn =
    deps.warn ??
    ((message: string) => console.warn(`[lo] WARNING: ${message}`));
  warn(
    "LO_ALLOW_LOCAL_DEV_STORE=1: invites and rate limits are in a local development store only. Data is lost on restart and limits reset. Never use this in production.",
  );
  const path = (env.LO_INVITE_STORE_PATH ?? "").trim();
  return {
    invites: path ? new FileInviteStore(path) : new MemoryInviteStore(),
    rateLimits: new MemoryRateLimitStore(),
    durable: false,
  };
}

export async function getServerStores(
  env: StoreEnv = process.env,
): Promise<ServerStores> {
  if (cached) return cached;
  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  if (databaseUrl) {
    const query = await postgresQuery(databaseUrl);
    cached = selectStores(env, { query });
  } else {
    cached = selectStores(env);
  }
  return cached;
}

// Test seam only.
export function resetServerStoresForTests(): void {
  cached = null;
  cachedQuery = null;
}
