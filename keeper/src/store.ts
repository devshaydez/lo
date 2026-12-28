// Idempotency store. A job key is claimed before sending. If the keeper
// dies after claiming, the next run sees the claim and skips instead of
// double executing. On chain state (nextDue, finalized flags) is the
// second guard.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  async get(key: string): Promise<JobRecord | null> {
    return this.readAll().find((r) => r.key === key) ?? null;
  }
  async put(record: JobRecord): Promise<void> {
    const all = this.readAll().filter((r) => r.key !== record.key);
    all.push(record);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(all, null, 2), "utf8");
  }
}
