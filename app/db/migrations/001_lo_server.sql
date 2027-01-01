-- Lo server durable store, migration 001.
-- The app creates this schema automatically on first use (see
-- LO_SERVER_SCHEMA_SQL in app/lib/store.ts, kept in step with this
-- file by a test), so applying it by hand is optional:
--   psql "$DATABASE_URL" -f app/db/migrations/001_lo_server.sql
-- No amounts are stored here. Invite tokens are stored as sha256 hashes
-- only, exactly as in the dev stores.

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

-- Fixed window rate limits, shared across restarts and instances.
-- window_start is epoch milliseconds, aligned by the application.
create table if not exists lo_rate_limits (
  bucket text not null,
  key text not null,
  window_start bigint not null,
  count integer not null,
  primary key (bucket, key, window_start)
);

create index if not exists lo_rate_limits_window_idx
  on lo_rate_limits (window_start);
