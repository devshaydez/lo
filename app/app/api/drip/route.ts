import { NextResponse } from "next/server";
import { dripConfigured, runDrip } from "../../../lib/drip";
import { PrivyAuthError, verifyPrivySession } from "../../../lib/privy-server";
import { getStores } from "../../../lib/server";

// tBNB drip fallback, the primary gas path. Refuses unless the approval
// flag, faucet key and RPC are set, the caller holds a JWKS verified
// Privy session, the recipient wallet signed the ownership proof (and,
// when the app secret is set, is a profile wallet of that session),
// its balance is below the refill threshold, and the durable rate
// limits allow it. No app secret is needed for this route. See
// lib/drip.ts and lib/privy-server.ts.
export async function POST(request: Request) {
  if (!dripConfigured(process.env)) {
    return NextResponse.json(
      { error: "Drip not configured. No testnet transaction was sent." },
      { status: 503 },
    );
  }
  let session;
  try {
    session = await verifyPrivySession(request, process.env, {
      profile: "if-configured",
    });
  } catch (error) {
    const status = error instanceof PrivyAuthError ? error.status : 401;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "A verified Privy session is required." },
      { status },
    );
  }
  const body = await request.json().catch(() => ({}));
  let stores;
  try {
    stores = await getStores();
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Server store not configured." },
      { status: 503 },
    );
  }
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL as string;
  const key = process.env.LO_FAUCET_PRIVATE_KEY as string;
  const [{ createPublicClient, createWalletClient, http }, { bscTestnet }, { privateKeyToAccount }] =
    await Promise.all([import("viem"), import("viem/chains"), import("viem/accounts")]);
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const account = privateKeyToAccount(key as `0x${string}`);
  const walletClient = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
  const result = await runDrip({
    env: process.env,
    session,
    address: String(body.address ?? ""),
    proofIssuedAt: body.proofIssuedAt,
    proofSignature: body.proofSignature,
    stores,
    deps: {
      getBalance: (address) => publicClient.getBalance({ address: address as `0x${string}` }),
      sendDrip: (address, amountWei) =>
        walletClient.sendTransaction({ to: address as `0x${string}`, value: amountWei }),
      waitReceipt: async (hash) => {
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: hash as `0x${string}`,
        });
        return { status: receipt.status };
      },
    },
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ hash: result.hash });
}
