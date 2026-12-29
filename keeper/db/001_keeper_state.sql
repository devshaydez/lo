-- Lo keeper durable job state. index.ts also creates this table on start,
-- so applying it by hand is optional.
create table if not exists lo_keeper_jobs (
  key text primary key,
  status text not null check (status in ('claimed', 'done', 'failed')),
  tx_hash text,
  updated_at bigint not null
);
