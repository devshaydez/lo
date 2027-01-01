// Privy server session verification.
//
// The client sends its Privy access token as a Bearer token. The server
// verifies the ES256 signature against the app JWKS, checks issuer,
// audience and expiry, then reads the user profile from the Privy API
// with the app secret to get the verified email and wallet addresses.
// Email and wallet therefore come from Privy, never from the request
// body.
//
// Env names only here: PRIVY_APP_ID (or NEXT_PUBLIC_PRIVY_APP_ID) and
// PRIVY_APP_SECRET. When either is unset the check fails closed in
// production. Outside production an explicit LO_ALLOW_LOCAL_DEV_AUTH=1
// allows a local dev identity header for development and tests; it is
// refused in production even if set.
export type PrivySession = {
  userId: string;
  email: string | null;
  walletAddresses: string[];
  devFallback: boolean;
  // True only when email and walletAddresses came from the Privy
  // profile read with the app secret. False for the JWKS-only drip
  // session and for the local dev fallback, where walletAddresses is
  // empty or header supplied and must not be treated as verified.
  profileVerified: boolean;
};

export class PrivyAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "PrivyAuthError";
    this.status = status;
  }
}

export type PrivyEnv = Record<string, string | undefined>;
export type FetchFn = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

function base64UrlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return new Uint8Array(Buffer.from(padded + pad, "base64"));
}

function parseJwt(token: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Uint8Array;
} {
  const parts = token.split(".");
  if (parts.length !== 3) throw new PrivyAuthError("Invalid Privy token.");
  try {
    return {
      header: JSON.parse(Buffer.from(base64UrlDecode(parts[0])).toString("utf8")),
      payload: JSON.parse(Buffer.from(base64UrlDecode(parts[1])).toString("utf8")),
      signingInput: `${parts[0]}.${parts[1]}`,
      signature: base64UrlDecode(parts[2]),
    };
  } catch {
    throw new PrivyAuthError("Invalid Privy token.");
  }
}

type Jwk = Record<string, unknown> & { kid?: string };
let jwksCache: { appId: string; keys: Jwk[]; fetchedAt: number } | null = null;

async function fetchJwks(
  appId: string,
  fetchFn: FetchFn,
  nowMs: number,
  forceRefresh = false,
): Promise<Jwk[]> {
  if (
    !forceRefresh &&
    jwksCache &&
    jwksCache.appId === appId &&
    nowMs - jwksCache.fetchedAt < 3600_000
  ) {
    return jwksCache.keys;
  }
  const response = await fetchFn(
    `https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`,
  );
  if (!response.ok) {
    throw new PrivyAuthError("Could not verify the Privy session right now.", 503);
  }
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (!keys.length) {
    throw new PrivyAuthError("Could not verify the Privy session right now.", 503);
  }
  jwksCache = { appId, keys, fetchedAt: nowMs };
  return keys;
}

export function resetPrivyJwksCacheForTests(): void {
  jwksCache = null;
}

async function verifyToken(
  token: string,
  appId: string,
  fetchFn: FetchFn,
  nowSeconds: number,
): Promise<{ userId: string }> {
  const { header, payload, signingInput, signature } = parseJwt(token);
  if (header.alg !== "ES256") throw new PrivyAuthError("Invalid Privy token.");
  let keys = await fetchJwks(appId, fetchFn, nowSeconds * 1000);
  let jwk = header.kid
    ? keys.find((k) => k.kid === header.kid)
    : keys[0];
  if (header.kid && !jwk) {
    // Key rotation: the cached set predates this kid. Refetch once,
    // bypassing the cache, before failing. Never fall back to another
    // key for an unknown kid.
    keys = await fetchJwks(appId, fetchFn, nowSeconds * 1000, true);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) throw new PrivyAuthError("Invalid Privy token signature.");
  }
  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature as BufferSource,
      new TextEncoder().encode(signingInput) as BufferSource,
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new PrivyAuthError("Invalid Privy token signature.");
  if (payload.iss !== "privy.io") throw new PrivyAuthError("Invalid Privy token issuer.");
  if (payload.aud !== appId) throw new PrivyAuthError("Privy token is for a different app.");
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) {
    throw new PrivyAuthError("Privy session expired. Sign in again.");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new PrivyAuthError("Invalid Privy token subject.");
  }
  return { userId: payload.sub };
}

async function fetchProfile(
  userId: string,
  appId: string,
  appSecret: string,
  fetchFn: FetchFn,
): Promise<{ email: string | null; walletAddresses: string[] }> {
  const basic = Buffer.from(`${appId}:${appSecret}`, "utf8").toString("base64");
  const response = await fetchFn(
    `https://auth.privy.io/api/v1/users/${encodeURIComponent(userId)}`,
    {
      headers: {
        authorization: `Basic ${basic}`,
        "privy-app-id": appId,
      },
    },
  );
  if (!response.ok) {
    throw new PrivyAuthError("Could not read the Privy session profile right now.", 503);
  }
  const body = (await response.json()) as {
    linked_accounts?: Array<Record<string, unknown>>;
  };
  let email: string | null = null;
  const walletAddresses: string[] = [];
  for (const account of body.linked_accounts ?? []) {
    if ((account.type === "email" || account.type === "google_oauth") && typeof account.address === "string" && !email) {
      email = account.address.trim().toLowerCase();
    }
    if (account.type === "google_oauth" && typeof account.email === "string" && !email) {
      email = account.email.trim().toLowerCase();
    }
    if (account.type === "wallet" && typeof account.address === "string") {
      walletAddresses.push(account.address);
    }
  }
  return { email, walletAddresses };
}

export async function verifyPrivySession(
  request: Request,
  env: PrivyEnv = process.env,
  deps: {
    fetchFn?: FetchFn;
    nowSeconds?: number;
    // "required" (default) is for routes that need the verified email
    // or profile wallets and fails closed without the app secret.
    // "if-configured" is the drip route: JWKS verification alone is
    // enough when no secret is set, and the profile is still read
    // when one is.
    profile?: "required" | "if-configured";
  } = {},
): Promise<PrivySession> {
  const appId = (env.PRIVY_APP_ID ?? env.NEXT_PUBLIC_PRIVY_APP_ID ?? "").trim();
  const appSecret = (env.PRIVY_APP_SECRET ?? "").trim();
  const production = env.NODE_ENV === "production";
  const profileRequired = deps.profile !== "if-configured";

  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";

  const devSession = (): PrivySession | null => {
    if (production || env.LO_ALLOW_LOCAL_DEV_AUTH !== "1") return null;
    const email = (request.headers.get("x-lo-dev-email") ?? "").trim().toLowerCase();
    const wallet = (request.headers.get("x-lo-dev-wallet") ?? "").trim();
    if (!email) return null;
    console.warn(
      "[lo] WARNING: LO_ALLOW_LOCAL_DEV_AUTH=1, accepting a local dev identity header. Never use this in production.",
    );
    return {
      userId: `dev:${email}`,
      email,
      walletAddresses: wallet ? [wallet] : [],
      devFallback: true,
      profileVerified: false,
    };
  };

  if (!appId || (profileRequired && !appSecret)) {
    const dev = devSession();
    if (dev) return dev;
    if (!production && env.LO_ALLOW_LOCAL_DEV_AUTH === "1" && !appId) {
      throw new PrivyAuthError(
        "Local dev auth is on but no x-lo-dev-email header was sent.",
      );
    }
    throw new PrivyAuthError(
      production
        ? "Privy server verification is not configured. Refusing without a verified session."
        : "Privy server verification is not configured. Set PRIVY_APP_ID and PRIVY_APP_SECRET, or LO_ALLOW_LOCAL_DEV_AUTH=1 for local development only.",
      503,
    );
  }

  if (!token) {
    // Local dev drip calls carry the dev identity header instead of a
    // token, only while no secret is configured. A real caller with
    // no token is simply unauthenticated.
    const dev = appSecret ? null : devSession();
    if (dev) return dev;
    throw new PrivyAuthError("A verified Privy session is required. Sign in first.");
  }
  const fetchFn: FetchFn =
    deps.fetchFn ?? ((url, init) => fetch(url, init) as ReturnType<FetchFn>);
  const nowSeconds = deps.nowSeconds ?? Math.floor(Date.now() / 1000);
  const { userId } = await verifyToken(token, appId, fetchFn, nowSeconds);
  if (!appSecret) {
    // Drip only, enforced by the profileRequired check above: the
    // token subject is verified, nothing else is claimed. Wallet
    // ownership comes from the signature proof in lib/drip.ts.
    return {
      userId,
      email: null,
      walletAddresses: [],
      devFallback: false,
      profileVerified: false,
    };
  }
  const profile = await fetchProfile(userId, appId, appSecret, fetchFn);
  return { userId, ...profile, devFallback: false, profileVerified: true };
}
