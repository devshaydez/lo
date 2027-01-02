// tBNB drip logic, the primary gas path. Guards, in order:
// - LO_DRIP_ALLOW_TESTNET=shay-approved (Shay approval flag, default off)
// - faucet key and RPC configured in server env (names only in repo)
// - a verified Privy session (JWKS token check, no app secret needed)
//   plus an EIP-191 signature proof that the caller controls the
//   recipient wallet, bound to the session user id and a fresh
//   timestamp, so the faucet cannot be aimed at arbitrary wallets.
//   When PRIVY_APP_SECRET is set the recipient must also be one of
//   the profile wallet addresses from Privy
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
import { parseEther, recoverMessageAddress } from "viem";
import type { PrivySession } from "./privy-server";
import { RATE_LIMITS, rateLimit } from "./server";
import type { ServerStores } from "./server-store";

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

// Wallet ownership proof for the drip. The signed message is exactly:
//
//   Lo drip proof
//   user:<Privy token subject>
//   address:<lowercase recipient address>
//   issued:<unix seconds>
//
// Binding the user id stops a proof signed for one signed in account
// being replayed under another session. Binding the address stops it
// being aimed at a different wallet. The issued time must be within
// five minutes either way, which bounds replay of a captured proof to
// that window; inside it the balance threshold and the per-address
// rate limit are the bound, and the proof only ever funds the wallet
// that signed it. EIP-191 personal sign, recovered with viem.
export const DRIP_PROOF_MAX_AGE_SECONDS = 300;

export function dripProofMessage(
  userId: string,
  address: string,
  issuedAt: number,
): string {
  return `Lo drip proof\nuser:${userId}\naddress:${address.toLowerCase()}\nissued:${issuedAt}`;
}

export type DripProofResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

export async function verifyDripProof(args: {
  session: PrivySession;
  address: string;
  proofIssuedAt: unknown;
  proofSignature: unknown;
  nowSeconds?: number;
}): Promise<DripProofResult> {
  const { session, address } = args;
  // Local dev identity header only, refused in production by
  // verifyPrivySession. The header wallet check in runDrip still
  // applies to dev sessions.
  if (session.devFallback) return { ok: true };
  const issuedAt = args.proofIssuedAt;
  const signature = args.proofSignature;
  if (
    typeof issuedAt !== "number" ||
    !Number.isInteger(issuedAt) ||
    typeof signature !== "string" ||
    !/^0x[0-9a-fA-F]{130}$/.test(signature)
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "A wallet ownership proof is required. Sign in again so the app can request one. No testnet transaction was sent.",
    };
  }
  const nowSeconds = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - issuedAt) > DRIP_PROOF_MAX_AGE_SECONDS) {
    return {
      ok: false,
      status: 401,
      error:
        "The wallet ownership proof is stale. Sign in again so the app can request a fresh one. No testnet transaction was sent.",
    };
  }
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message: dripProofMessage(session.userId, address, issuedAt),
      signature: signature as `0x${string}`,
    });
  } catch {
    return {
      ok: false,
      status: 401,
      error:
        "The wallet ownership proof signature is invalid. No testnet transaction was sent.",
    };
  }
  if (signer.toLowerCase() !== address.toLowerCase()) {
    return {
      ok: false,
      status: 403,
      error:
        "The wallet ownership proof was not signed by the recipient wallet. No testnet transaction was sent.",
    };
  }
  return { ok: true };
}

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
  proofIssuedAt?: unknown;
  proofSignature?: unknown;
  nowSeconds?: number;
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
  const proof = await verifyDripProof({
    session,
    address,
    proofIssuedAt: args.proofIssuedAt,
    proofSignature: args.proofSignature,
    nowSeconds: args.nowSeconds,
  });
  if (!proof.ok) return proof;
  // With the app secret set, the profile wallet check stays on top of
  // the proof. Without it there is no profile to check and the proof
  // plus the verified token subject are the ownership evidence. A
  // dev fallback session keeps its header wallet check.
  if (session.profileVerified || session.devFallback) {
    const sessionWallets = session.walletAddresses.map((w) => w.toLowerCase());
    if (!sessionWallets.includes(address.toLowerCase())) {
      return {
        ok: false,
        status: 403,
        error:
          "The drip only funds the wallet from your verified sign-in session. No testnet transaction was sent.",
      };
    }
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
