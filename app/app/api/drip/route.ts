import { NextResponse } from "next/server";
import { dripConfigured, runDrip } from "../../../lib/drip";
import { PrivyAuthError, verifyPrivySession } from "../../../lib/privy-server";
import { getStores } from "../../../lib/server";

// tBNB drip fallback, the primary gas path. Refuses unless the approval
// flag, faucet key and RPC are set, the caller holds a verified Privy
// session, the recipient is that session wallet with a zero balance, and
// the durable rate limits allow it. See lib/drip.ts.
export async function POST(request: Request) {
  if (!dripConfigured(process.env)) {
    return NextResponse.json(
      { error: "Drip not configured. No testnet transaction was sent." },
      { status: 503 },
    );
  }
  let session;
  try {
    session = await verifyPrivySession(request);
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
