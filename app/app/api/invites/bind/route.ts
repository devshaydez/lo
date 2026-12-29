import { NextResponse } from "next/server";
import { bindInvite, publicInviteView } from "../../../../lib/invites";
import { PrivyAuthError, verifyPrivySession } from "../../../../lib/privy-server";
import { RATE_LIMITS, getStores, rateLimit } from "../../../../lib/server";

// Binds a one-time invite token to the embedded wallet from the verified
// Privy session. The email is taken from the session profile, never from
// the request body: a client supplied email that disagrees is rejected,
// and a wallet address outside the session wallets is rejected. Returns
// the on chain step that follows binding.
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
  if (!session.email) {
    return NextResponse.json(
      { error: "Your sign-in session has no verified email, so the invite cannot be bound." },
      { status: 400 },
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
  if (!(await rateLimit(stores, RATE_LIMITS.bind, session.userId))) {
    return NextResponse.json({ error: "Too many binding attempts. Try again later." }, { status: 429 });
  }
  try {
    const body = await request.json();
    const clientEmail = String(body.email ?? "").trim().toLowerCase();
    if (clientEmail && clientEmail !== session.email) {
      return NextResponse.json(
        { error: "The email in the request does not match your verified sign-in email. Nothing was bound." },
        { status: 400 },
      );
    }
    const walletAddress = String(body.walletAddress ?? "").trim();
    const sessionWallets = session.walletAddresses.map((w) => w.toLowerCase());
    if (sessionWallets.length && !sessionWallets.includes(walletAddress.toLowerCase())) {
      return NextResponse.json(
        { error: "That wallet is not part of your verified sign-in session. Nothing was bound." },
        { status: 400 },
      );
    }
    const { invite, onChainStep } = await bindInvite(stores.invites, {
      token: String(body.token ?? ""),
      email: session.email,
      walletAddress,
    });
    return NextResponse.json({ invite: publicInviteView(invite), onChainStep });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Binding failed." },
      { status: 400 },
    );
  }
}
