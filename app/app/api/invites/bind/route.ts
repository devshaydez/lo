import { NextResponse } from "next/server";
import { bindInvite, publicInviteView } from "../../../../lib/invites";
import { bindLimiter, getInviteStore } from "../../../../lib/server";

// Binds a one-time invite token to the embedded wallet created at first
// sign-in, after checking the signed in email matches the invited email.
// Returns the on chain step that follows binding. The on chain step itself
// is sent by the owner or issuer account, not by this server, and only
// after deployment.
export async function POST(request: Request) {
  if (!bindLimiter.allow("bind")) {
    return NextResponse.json({ error: "Too many binding attempts. Try again later." }, { status: 429 });
  }
  try {
    const body = await request.json();
    const store = getInviteStore();
    const { invite, onChainStep } = await bindInvite(store, {
      token: String(body.token ?? ""),
      email: String(body.email ?? ""),
      walletAddress: String(body.walletAddress ?? ""),
    });
    return NextResponse.json({ invite: publicInviteView(invite), onChainStep });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Binding failed." },
      { status: 400 },
    );
  }
}
