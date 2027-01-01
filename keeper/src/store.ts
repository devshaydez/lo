// Idempotency store. A job key is claimed before sending. If the keeper
// dies after claiming, the next run sees the claim and skips instead of
// double executing. On chain state (nextDue, finalized flags) is the
// second guard.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type JobRecord = {
  key: string;
  status: "claimed" | "done" | "failed";
  txHash: string | null;
  updatedAt: number;
};

export interface IdempotencyStore {
  get(key: string): Promise<JobRecord | null>;
  put(record: JobRecord): Promise<void>;
}

export class MemoryStore implements IdempotencyStore {
  private map = new Map<string, JobRecord>();
  async get(key: string): Promise<JobRecord | null> {
    const found = this.map.get(key);
    return found ? { ...found } : null;
  }
  async put(record: JobRecord): Promise<void> {
    this.map.set(record.key, { ...record });
  }
}

export class FileStore implements IdempotencyStore {
  constructor(private path: string) {}
  private readAll(): JobRecord[] {
    if (!existsSync(this.path)) return [];
    // Fail closed on a corrupt state file. Returning an empty list would
    // forget every claim and could double execute jobs.
    const parsed = JSON.parse(readFileSync(this.path, "utf8"));
    if (!Array.isArray(parsed)) throw new Error(`Keeper state file ${this.path} is corrupt. Refusing.`);
    return parsed;
  }
  async get(key: string): Promise<JobRecord | null> {
    return this.readAll().find((r) => r.key === key) ?? null;
  }
  async put(record: JobRecord): Promise<void> {
    const all = this.readAll().filter((r) => r.key !== record.key);
    all.push(record);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8");
    renameSync(tmp, this.path);
  }
}

export type QueryFn = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

// Durable store in Postgres, so a redeploy or restart on a host with an
// ephemeral disk keeps every claim and the epoch cadence. The table is
// created automatically on first use (create table if not exists,
// mirroring keeper/db/001_keeper_state.sql), so a fresh hosted
// database needs no manual migration step. Creation runs once per
// query function and a failed attempt is retried on the next use
// instead of poisoning the store for the life of the process. Run one
// keeper instance only; index.ts holds an advisory lock to enforce
// that.
export const KEEPER_SCHEMA_SQL = `
create table if not exists lo_keeper_jobs (
  key text primary key,
  status text not null check (status in ('claimed', 'done', 'failed')),
  tx_hash text,
  updated_at bigint not null
);
`;

const schemaReadyByQuery = new WeakMap<QueryFn, Promise<void>>();

export function ensureKeeperSchema(query: QueryFn): Promise<void> {
  let ready = schemaReadyByQuery.get(query);
  if (!ready) {
    ready = query(KEEPER_SCHEMA_SQL).then(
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
  await ensureKeeperSchema(query);
  return query(text, params);
}

export class PostgresStore implements IdempotencyStore {
  constructor(private query: QueryFn) {}
  async get(key: string): Promise<JobRecord | null> {
    const { rows } = await runQuery(this.query, 
      "select key, status, tx_hash, updated_at from lo_keeper_jobs where key = $1",
      [key],
    );
    if (!rows.length) return null;
    const row = rows[0];
    return {
      key: String(row.key),
      status: row.status as JobRecord["status"],
      txHash: row.tx_hash ? String(row.tx_hash) : null,
      updatedAt: Number(row.updated_at),
    };
  }
  async put(record: JobRecord): Promise<void> {
    await runQuery(this.query, 
      `insert into lo_keeper_jobs (key, status, tx_hash, updated_at)
       values ($1, $2, $3, $4)
       on conflict (key) do update set
         status = excluded.status,
         tx_hash = excluded.tx_hash,
         updated_at = excluded.updated_at`,
      [record.key, record.status, record.txHash, record.updatedAt],
    );
  }
}
