import { NextResponse } from "next/server";
import { lookupBoundWallet } from "../../../../lib/invites";
import { PrivyAuthError, verifyPrivySession } from "../../../../lib/privy-server";
import { RATE_LIMITS, getStores, rateLimit } from "../../../../lib/server";

// Email to bound wallet lookup for counterparty actions (pay, schedule,
// advance, issue credential, and the rest). Requires a verified Privy
// session so the invite directory cannot be enumerated anonymously. Only
// a bound invite resolves; anything else is a plain error.
export async function POST(request: Request) {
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
  let stores;
  try {
    stores = await getStores();
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Server store not configured." },
      { status: 503 },
    );
  }
  if (!(await rateLimit(stores, RATE_LIMITS.lookup, session.userId))) {
    return NextResponse.json({ error: "Too many lookups. Try again later." }, { status: 429 });
  }
  try {
    const body = await request.json();
    const walletAddress = await lookupBoundWallet(stores.invites, String(body.email ?? ""));
    return NextResponse.json({ walletAddress });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Lookup failed." },
      { status: 404 },
    );
  }
}
