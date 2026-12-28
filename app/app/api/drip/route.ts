import { NextResponse } from "next/server";
import { dripGlobalLimiter, dripLimiter } from "../../../lib/server";

// tBNB drip fallback, the primary gas path. Refuses unless every guard is
// set in server env: LO_DRIP_ALLOW_TESTNET=shay-approved (same approval
// style as the deploy guard), LO_FAUCET_PRIVATE_KEY (server env only,
// never in chat or repo), and BSC_TESTNET_RPC_URL. Rate limited per
// address and globally by the in memory limiter. The faucet wallet holds
// only testnet gas money.
export async function POST(request: Request) {
  const approved = process.env.LO_DRIP_ALLOW_TESTNET === "shay-approved";
  const key = process.env.LO_FAUCET_PRIVATE_KEY;
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL;
  if (!approved || !key || !rpcUrl) {
    return NextResponse.json(
      { error: "Drip not configured. No testnet transaction was sent." },
      { status: 503 },
    );
  }
  const body = await request.json().catch(() => ({}));
  const address = String(body.address ?? "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/i.test(address)) {
    return NextResponse.json({ error: "A valid address is required." }, { status: 400 });
  }
  if (!dripLimiter.allow(address.toLowerCase()) || !dripGlobalLimiter.allow("global")) {
    return NextResponse.json({ error: "Drip rate limit reached. Try again later." }, { status: 429 });
  }
  try {
    const [{ createWalletClient, http, parseEther }, { bscTestnet }, { privateKeyToAccount }] =
      await Promise.all([
        import("viem"),
        import("viem/chains"),
        import("viem/accounts"),
      ]);
    const account = privateKeyToAccount(key as `0x${string}`);
    const client = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
    const amount = parseEther(process.env.LO_DRIP_AMOUNT_TBNB ?? "0.005");
    if (amount <= 0n || amount > parseEther("0.01")) {
      return NextResponse.json({ error: "Drip amount is capped at 0.01 tBNB." }, { status: 503 });
    }
    const hash = await client.sendTransaction({ to: address as `0x${string}`, value: amount });
    return NextResponse.json({ hash });
  } catch {
    return NextResponse.json({ error: "Drip failed. No amount is promised." }, { status: 502 });
  }
}
