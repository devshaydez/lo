// Server only helpers for invite, lookup, bind and drip routes.
// Stores come from lib/server-store.ts: Postgres via DATABASE_URL, or an
// explicit local development fallback that production refuses.
import { timingSafeEqual } from "node:crypto";
import { getServerStores, type ServerStores } from "./server-store";

export async function getStores(): Promise<ServerStores> {
  return getServerStores();
}

export function adminAuthorized(request: Request): boolean {
  const expected = process.env.LO_SERVER_ADMIN_TOKEN;
  if (!expected) return false;
  const given = request.headers.get("x-lo-admin-token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function adminConfigured(): boolean {
  return Boolean(process.env.LO_SERVER_ADMIN_TOKEN);
}

// Rate limit buckets. Limits live in the same durable store as invites,
// so restarts and extra instances do not reset them.
export const RATE_LIMITS = {
  dripPerAddress: { bucket: "drip-address", limit: 3, windowMs: 24 * 3600 * 1000 },
  dripGlobal: { bucket: "drip-global", limit: 50, windowMs: 24 * 3600 * 1000 },
  invites: { bucket: "invites", limit: 30, windowMs: 3600 * 1000 },
  bind: { bucket: "bind", limit: 60, windowMs: 3600 * 1000 },
  lookup: { bucket: "lookup", limit: 120, windowMs: 3600 * 1000 },
} as const;

export async function rateLimit(
  stores: ServerStores,
  rule: { bucket: string; limit: number; windowMs: number },
  key: string,
): Promise<boolean> {
  return stores.rateLimits.allow(rule.bucket, key, rule.limit, rule.windowMs);
}

export function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}
