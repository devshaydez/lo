// Explicit pg connection config from a DATABASE_URL.
//
// Why explicit: pg parses sslmode out of the connection string itself,
// and current pg versions treat sslmode=require as verify-full. Render
// external Postgres presents a certificate chain that Node default CA
// store cannot verify, so a plain sslmode=require connection string is
// refused with a certificate error even though the server is the right
// one. Neon connections hit the same class of hosted-provider chain
// problem from some hosts. So for sslmode=require and for Render and
// Neon hosts, TLS stays on but chain verification is off:
// ssl { rejectUnauthorized: false }. That encrypts the connection
// without proving the server identity, which is the stated tradeoff
// for these hosted testnet stores. Anyone who needs identity
// verification sets sslmode=verify-full (or verify-ca), which keeps
// rejectUnauthorized true. Localhost gets no TLS, matching a local
// Postgres with no certificate. sslmode=disable also gets no TLS.
//
// sslmode (and any ssl parameter) is stripped from the connection
// string handed to pg, so the explicit ssl option here is the only
// TLS instruction pg sees and cannot be overridden by string parsing.
//
// This helper is duplicated in app/lib/pg-config.ts because the
// app is a separate package that the keeper does not import from. Keep
// the two copies in step.

export type PgConnectionConfig = {
  connectionString: string;
  ssl?: { rejectUnauthorized: boolean };
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isHostedProviderHost(host: string): boolean {
  return (
    host === "render.com" ||
    host.endsWith(".render.com") ||
    host === "neon.tech" ||
    host.endsWith(".neon.tech")
  );
}

export function pgConnectionConfig(databaseUrl: string): PgConnectionConfig {
  const raw = databaseUrl.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not a URL pg can use either. Hand it back untouched so pg raises
    // its own plain connection error instead of a parser error here.
    return { connectionString: raw };
  }
  const sslmode = (url.searchParams.get("sslmode") ?? "").trim().toLowerCase();
  url.searchParams.delete("sslmode");
  url.searchParams.delete("ssl");
  const connectionString = url.toString();
  const host = url.hostname.toLowerCase();

  if (sslmode === "verify-full" || sslmode === "verify-ca") {
    return { connectionString, ssl: { rejectUnauthorized: true } };
  }
  if (sslmode === "disable" || LOCAL_HOSTS.has(host)) {
    return { connectionString };
  }
  if (sslmode === "require" || isHostedProviderHost(host)) {
    return { connectionString, ssl: { rejectUnauthorized: false } };
  }
  return { connectionString };
}
