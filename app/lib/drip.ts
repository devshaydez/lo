// tBNB drip logic, the primary gas path. Guards, in order:
// - LO_DRIP_ALLOW_TESTNET=shay-approved (Shay approval flag, default off)
// - faucet key and RPC configured in server env (names only in repo)
// - a verified Privy session; the recipient must be one of the session
//   wallet addresses, so the faucet cannot be aimed at arbitrary wallets
// - recipient balance read over RPC; refill only below 0.002 tBNB, so
//   an account that spent most of a drip can top up again while a
//   funded account is refused. The per-address rate limit is the
//   anti-abuse bound
// - durable rate limits per address and globally
// The send is awaited to a receipt and its status asserted. Balance
// check, rate limits and the send run one at a time through a queue in
// this process, so concurrent drips from the one faucet key cannot
// collide on nonce, and a second drip to the same address re-reads the
// balance only after the first drip has landed.
import { parseEther } from "viem";
import type { PrivySession } from "./privy-server";
import { RATE_LIMITS, rateLimit } from "./server";
import type { ServerStores } from "./store";

export type DripDeps = {
  getBalance: (address: string) => Promise<bigint>;
  sendDrip: (address: string, amountWei: bigint) => Promise<string>;
  waitReceipt: (txHash: string) => Promise<{ status: "success" | "reverted" }>;
};

export type DripResult =
  | { ok: true; hash: string }
  | { ok: false; status: number; error: string };

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

// Refill threshold: below this balance a signed in account can drip
// again, subject to the per-address rate limit. One 0.005 tBNB drip
// may not cover a full demo, so a near-empty account is not locked out.
export const DRIP_REFILL_THRESHOLD_WEI = parseEther("0.002");

export function dripConfigured(env: Record<string, string | undefined>): boolean {
  return (
    env.LO_DRIP_ALLOW_TESTNET === "shay-approved" &&
    Boolean(env.LO_FAUCET_PRIVATE_KEY) &&
    Boolean(env.BSC_TESTNET_RPC_URL)
  );
}

export async function runDrip(args: {
  env: Record<string, string | undefined>;
  session: PrivySession;
  address: string;
  stores: ServerStores;
  deps: DripDeps;
}): Promise<DripResult> {
  const { env, session, stores, deps } = args;
  if (!dripConfigured(env)) {
    return {
      ok: false,
      status: 503,
      error: "Drip not configured. No testnet transaction was sent.",
    };
  }
  const address = String(args.address ?? "").trim();
  if (!ADDRESS_RE.test(address) || /^0x0{40}$/i.test(address)) {
    return { ok: false, status: 400, error: "A valid address is required." };
  }
  const sessionWallets = session.walletAddresses.map((w) => w.toLowerCase());
  if (!sessionWallets.includes(address.toLowerCase())) {
    return {
      ok: false,
      status: 403,
      error:
        "The drip only funds the wallet from your verified sign-in session. No testnet transaction was sent.",
    };
  }
  // Cheap pure guards above stay outside the queue so a refused drip
  // never waits behind a send. Everything from the balance read to the
  // receipt is queued: the balance check must be inside, or two
  // concurrent drips to one empty address would both read zero and
  // both send. The rate limits are inside too, so a duplicate drip
  // refused by the balance check does not consume a rate limit slot.
  return enqueueDrip(() => runDripQueued({ env, address, stores, deps }));
}

// Serialises drips in this process in arrival order. One faucet key
// means one nonce sequence; overlapping sends can fetch the same nonce
// and one of them fails or replaces the other. A failed drip must not
// poison the queue, so the chain continues past a rejection. This
// queue is per process: it assumes one server instance holds the
// faucet key. Running a second instance with the same key would need
// nonce coordination in the store instead.
let dripQueue: Promise<unknown> = Promise.resolve();

function enqueueDrip(task: () => Promise<DripResult>): Promise<DripResult> {
  const run = dripQueue.then(task);
  dripQueue = run.catch(() => undefined);
  return run;
}

async function runDripQueued(args: {
  env: Record<string, string | undefined>;
  address: string;
  stores: ServerStores;
  deps: DripDeps;
}): Promise<DripResult> {
  const { env, address, stores, deps } = args;
  let balance: bigint;
  try {
    balance = await deps.getBalance(address);
  } catch {
    return {
      ok: false,
      status: 502,
      error: "Could not read the account balance, so no drip was sent.",
    };
  }
  if (balance >= DRIP_REFILL_THRESHOLD_WEI) {
    return {
      ok: false,
      status: 409,
      error:
        "This account already holds at least 0.002 tBNB, so no drip is needed. No testnet transaction was sent.",
    };
  }
  const perAddress = await rateLimit(stores, RATE_LIMITS.dripPerAddress, address.toLowerCase());
  const global = perAddress
    ? await rateLimit(stores, RATE_LIMITS.dripGlobal, "global")
    : false;
  if (!perAddress || !global) {
    return { ok: false, status: 429, error: "Drip rate limit reached. Try again later." };
  }
  let amount: bigint;
  try {
    amount = parseEther(env.LO_DRIP_AMOUNT_TBNB ?? "0.005");
  } catch {
    return { ok: false, status: 503, error: "Drip amount is misconfigured." };
  }
  if (amount <= 0n || amount > parseEther("0.01")) {
    return { ok: false, status: 503, error: "Drip amount is capped at 0.01 tBNB." };
  }
  try {
    const hash = await deps.sendDrip(address, amount);
    const receipt = await deps.waitReceipt(hash);
    if (receipt.status !== "success") {
      return {
        ok: false,
        status: 502,
        error: `Drip transaction reverted. Transaction ${hash}. No amount is promised.`,
      };
    }
    return { ok: true, hash };
  } catch {
    return { ok: false, status: 502, error: "Drip failed. No amount is promised." };
  }
}
