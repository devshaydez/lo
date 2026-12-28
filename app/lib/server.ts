// Server only helpers for invite and drip routes.
import { timingSafeEqual } from "node:crypto";
import { FileInviteStore, MemoryInviteStore, type InviteStore } from "./invites";

let store: InviteStore | null = null;

export function getInviteStore(): InviteStore {
  if (store) return store;
  const path = process.env.LO_INVITE_STORE_PATH;
  store = path ? new FileInviteStore(path) : new MemoryInviteStore();
  return store;
}

export function adminAuthorized(request: Request): boolean {
  const expected = process.env.LO_SERVER_ADMIN_TOKEN;
  if (!expected) return false;
  const given = request.headers.get("x-lo-admin-token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function serverConfigured(): boolean {
  return Boolean(process.env.LO_SERVER_ADMIN_TOKEN);
}

// Small fixed window rate limiter. In memory and per server instance,
// labeled as such. Enough to stop a drip route being drained by a loop.
export class RateLimiter {
  private hits = new Map<string, { count: number; windowStart: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}
  allow(key: string, nowMs = Date.now()): boolean {
    if (this.hits.size > 10000) {
      for (const [k, v] of this.hits) {
        if (nowMs - v.windowStart >= this.windowMs) this.hits.delete(k);
      }
    }
    const entry = this.hits.get(key);
    if (!entry || nowMs - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStart: nowMs });
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count += 1;
    return true;
  }
}

export const dripLimiter = new RateLimiter(3, 24 * 3600 * 1000);
export const dripGlobalLimiter = new RateLimiter(50, 24 * 3600 * 1000);
export const inviteLimiter = new RateLimiter(30, 3600 * 1000);
export const bindLimiter = new RateLimiter(60, 3600 * 1000);
