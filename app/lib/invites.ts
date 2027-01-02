// Invite logic (brief section 7). Server state is minimal: pending invite,
// one-time token hashed at rest, role, optional accountant expiry, and the
// bound embedded wallet address after first sign-in. Amounts are never
// stored here and are rejected if a caller tries to attach them.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

export const INVITE_ROLES = [
  "contractor",
  "accountant",
  "verifier",
  "issuer",
  "lender",
] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export type Invite = {
  id: string;
  email: string;
  role: InviteRole;
  invitedBy: string; // inviter label or address, never an amount
  tokenHash: string; // sha256 hex, the raw token is never stored
  createdAt: number;
  expiresAt: number;
  accountantExpiry: number | null; // unix seconds, carried for accountant role
  status: "pending" | "bound" | "expired" | "revoked";
  boundWallet: string | null;
  boundAt: number | null;
};

export type OnChainStep = {
  kind: "issue-credential" | "create-delegation" | "register-contractor" | "register-verifier" | "register-lender";
  description: string;
  accountantExpiry: number | null;
};

export interface InviteStore {
  readonly label: string;
  put(invite: Invite): Promise<void>;
  // Atomic conditional bind: move the invite with this token hash from
  // pending to bound, recording the wallet and bind time, and return the
  // bound invite. Returns null when no pending invite matches, because
  // it is already bound, revoked, expired or unknown. This transition
  // must be atomic in the store itself (one conditional update in
  // Postgres, check-and-set with no await in between in process), so
  // two server instances binding one token cannot both succeed. The
  // caller must not rely on any in-process lock for this.
  bindIfPending(
    tokenHash: string,
    walletAddress: string,
    boundAt: number,
  ): Promise<Invite | null>;
  // Atomic conditional expire: move a still-pending invite to expired
  // and return it, or return null when it is no longer pending. Same
  // guard shape as bindIfPending, so an expiry write on one instance
  // can never overwrite a bind that landed on another instance.
  expireIfPending(tokenHash: string): Promise<Invite | null>;
  getByTokenHash(tokenHash: string): Promise<Invite | null>;
  getById(id: string): Promise<Invite | null>;
  // Most recent invite for an email, any status. Lookup callers must
  // check status and boundWallet themselves; pending is not an account.
  getByEmail(email: string): Promise<Invite | null>;
  list(): Promise<Invite[]>;
}

export class MemoryInviteStore implements InviteStore {
  readonly label = "in-memory dev store (not durable, development only)";
  private map = new Map<string, Invite>();
  async put(invite: Invite): Promise<void> {
    this.map.set(invite.id, { ...invite });
  }
  async bindIfPending(
    tokenHash: string,
    walletAddress: string,
    boundAt: number,
  ): Promise<Invite | null> {
    // No await between the status check and the set, so this runs to
    // completion before any other bind in this process can interleave.
    for (const invite of this.map.values()) {
      if (!safeEqualHex(invite.tokenHash, tokenHash)) continue;
      if (invite.status !== "pending") return null;
      invite.status = "bound";
      invite.boundWallet = walletAddress;
      invite.boundAt = boundAt;
      return { ...invite };
    }
    return null;
  }
  async expireIfPending(tokenHash: string): Promise<Invite | null> {
    for (const invite of this.map.values()) {
      if (!safeEqualHex(invite.tokenHash, tokenHash)) continue;
      if (invite.status !== "pending") return null;
      invite.status = "expired";
      return { ...invite };
    }
    return null;
  }
  async getByTokenHash(tokenHash: string): Promise<Invite | null> {
    for (const invite of this.map.values()) {
      if (safeEqualHex(invite.tokenHash, tokenHash)) return { ...invite };
    }
    return null;
  }
  async getById(id: string): Promise<Invite | null> {
    const found = this.map.get(id);
    return found ? { ...found } : null;
  }
  async getByEmail(email: string): Promise<Invite | null> {
    const wanted = email.trim().toLowerCase();
    const matches = [...this.map.values()]
      .filter((i) => i.email === wanted)
      .sort((a, b) => b.createdAt - a.createdAt);
    return matches.length ? { ...matches[0] } : null;
  }
  async list(): Promise<Invite[]> {
    return [...this.map.values()].map((i) => ({ ...i }));
  }
}

// File backed dev store. Labeled as such everywhere it surfaces. The
// durable store is Postgres (lib/server-store.ts); this file store is an
// explicit local development fallback only and is refused in production.
// The file holds token hashes only, never raw tokens or amounts.
export class FileInviteStore implements InviteStore {
  readonly label = "file dev store (single server, development only)";
  constructor(private path: string) {}
  private readAll(): Invite[] {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  private writeAll(invites: Invite[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(invites, null, 2), "utf8");
    renameSync(tmp, this.path);
  }
  async put(invite: Invite): Promise<void> {
    const all = this.readAll().filter((i) => i.id !== invite.id);
    all.push(invite);
    this.writeAll(all);
  }
  async bindIfPending(
    tokenHash: string,
    walletAddress: string,
    boundAt: number,
  ): Promise<Invite | null> {
    // Synchronous read-modify-write with no await in between, so binds
    // in this process cannot interleave. This dev store is single
    // server only; it does not guard against a second process sharing
    // the file. Postgres is the multi-instance store.
    const all = this.readAll();
    const invite = all.find((i) => safeEqualHex(i.tokenHash, tokenHash));
    if (!invite || invite.status !== "pending") return null;
    invite.status = "bound";
    invite.boundWallet = walletAddress;
    invite.boundAt = boundAt;
    this.writeAll(all);
    return { ...invite };
  }
  async expireIfPending(tokenHash: string): Promise<Invite | null> {
    const all = this.readAll();
    const invite = all.find((i) => safeEqualHex(i.tokenHash, tokenHash));
    if (!invite || invite.status !== "pending") return null;
    invite.status = "expired";
    this.writeAll(all);
    return { ...invite };
  }
  async getByTokenHash(tokenHash: string): Promise<Invite | null> {
    return this.readAll().find((i) => safeEqualHex(i.tokenHash, tokenHash)) ?? null;
  }
  async getById(id: string): Promise<Invite | null> {
    return this.readAll().find((i) => i.id === id) ?? null;
  }
  async getByEmail(email: string): Promise<Invite | null> {
    const wanted = email.trim().toLowerCase();
    const matches = this.readAll()
      .filter((i) => i.email === wanted)
      .sort((a, b) => b.createdAt - a.createdAt);
    return matches[0] ?? null;
  }
  async list(): Promise<Invite[]> {
    return this.readAll();
  }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export type CreateInviteInput = {
  email: string;
  role: InviteRole;
  invitedBy: string;
  accountantExpiry?: number | null;
  ttlSeconds?: number;
  nowSeconds?: number;
};

export function onChainStepFor(invite: Invite): OnChainStep {
  switch (invite.role) {
    case "accountant":
      return {
        kind: "create-delegation",
        description:
          "Owner calls AuditorAccess.delegate with the bound address and the expiry chosen at invite time, once per Lo contract in scope.",
        accountantExpiry: invite.accountantExpiry,
      };
    case "contractor":
      return {
        kind: "register-contractor",
        description:
          "Issuer issues the encrypted credential for the bound address so policy checks can read it.",
        accountantExpiry: null,
      };
    case "issuer":
      return {
        kind: "issue-credential",
        description:
          "Registry owner calls CredentialRegistry.setIssuer for the bound address.",
        accountantExpiry: null,
      };
    case "verifier":
      return {
        kind: "register-verifier",
        description:
          "No standing registration. The contractor names this bound address when creating an income proof.",
        accountantExpiry: null,
      };
    case "lender":
      return {
        kind: "register-lender",
        description:
          "No standing registration. The bound address can deposit to the advance pool.",
        accountantExpiry: null,
      };
  }
}

export async function createInvite(
  store: InviteStore,
  input: CreateInviteInput & Record<string, unknown>,
): Promise<{ invite: Invite; token: string; magicLinkPath: string }> {
  if ("amount" in input || "amounts" in input) {
    throw new Error("Invites never store amounts.");
  }
  const email = String(input.email ?? "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new Error("A valid email is required.");
  if (String(input.invitedBy ?? "").length > 200) throw new Error("Inviter label is too long.");
  if (!INVITE_ROLES.includes(input.role)) throw new Error("Unknown invite role.");
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = input.ttlSeconds ?? 7 * 24 * 3600;
  if (ttl <= 0 || ttl > 30 * 24 * 3600) throw new Error("Invite ttl must be within 30 days.");
  let accountantExpiry: number | null = null;
  if (input.role === "accountant") {
    if (!input.accountantExpiry || input.accountantExpiry <= now || input.accountantExpiry > now + 366 * 24 * 3600) {
      throw new Error("Accountant invites must carry a future expiry date within one year.");
    }
    accountantExpiry = input.accountantExpiry;
  }
  const token = generateToken();
  const invite: Invite = {
    id: randomBytes(12).toString("hex"),
    email,
    role: input.role,
    invitedBy: String(input.invitedBy ?? "payer"),
    tokenHash: hashToken(token),
    createdAt: now,
    expiresAt: now + ttl,
    accountantExpiry,
    status: "pending",
    boundWallet: null,
    boundAt: null,
  };
  await store.put(invite);
  return { invite, token, magicLinkPath: `/invite?token=${encodeURIComponent(token)}` };
}

// One-time bind. The checks below read the invite first for plain
// error messages, but they are not the guard: two instances can both
// pass them for one token. The guard is the store's atomic conditional
// bind (bindIfPending), which only moves a still-pending invite to
// bound; the loser gets null and the already-used error. No in-process
// lock is needed or relied on. The email checked here must come from a
// verified Privy server session, never from the request body; the bind
// route enforces that and rejects a client supplied email that
// disagrees.
export async function bindInvite(
  store: InviteStore,
  input: { token: string; email: string; walletAddress: string; nowSeconds?: number },
): Promise<{ invite: Invite; onChainStep: OnChainStep }> {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!ADDRESS_RE.test(input.walletAddress ?? "")) {
    throw new Error("A valid embedded wallet address is required to bind.");
  }
  const tokenHash = hashToken(String(input.token ?? ""));
  const invite = await store.getByTokenHash(tokenHash);
  if (!invite) throw new Error("Invite token not recognised.");
  if (invite.status === "bound") throw new Error("Invite token already used. Tokens are one time.");
  if (invite.status === "revoked") throw new Error("Invite was revoked.");
  if (now >= invite.expiresAt) {
    // Conditional expire, so this write cannot overwrite a bind that
    // landed on another instance after the read above.
    await store.expireIfPending(tokenHash);
    throw new Error("Invite token expired.");
  }
  if (invite.email !== email) {
    throw new Error("Signed in email does not match the invited email.");
  }
  const bound = await store.bindIfPending(tokenHash, input.walletAddress, now);
  if (!bound) {
    throw new Error("Invite token already used. Tokens are one time.");
  }
  return { invite: bound, onChainStep: onChainStepFor(bound) };
}

export function publicInviteView(invite: Invite): Omit<Invite, "tokenHash"> {
  const { tokenHash: _omit, ...rest } = invite;
  return rest;
}

// Email to bound wallet lookup for counterparty actions. Only a bound
// invite counts as an account. A pending, expired or revoked invite, or
// no invite at all, is a plain error. The address is never guessed.
export async function lookupBoundWallet(
  store: InviteStore,
  email: string,
): Promise<string> {
  const wanted = String(email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(wanted)) throw new Error("Enter a valid email.");
  const invite = await store.getByEmail(wanted);
  if (!invite || invite.status !== "bound" || !invite.boundWallet) {
    throw new Error(
      `No bound account for ${wanted}. Invite them and wait for them to sign in and bind first. Nothing was sent.`,
    );
  }
  return invite.boundWallet;
}
