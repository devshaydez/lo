import { NextResponse } from "next/server";
import { createInvite, publicInviteView } from "../../../lib/invites";
import { PrivyAuthError, verifyPrivySession } from "../../../lib/privy-server";
import { RATE_LIMITS, adminAuthorized, getStores, rateLimit } from "../../../lib/server";

// Invite creation is an inviter action: a verified Privy session, or the
// server admin token for operations. The inviter identity comes from the
// session, not the request body. Email sending is not configured, so the
// magic link is returned to the inviter to send. No amount is stored.
export async function POST(request: Request) {
  let invitedBy: string;
  if (adminAuthorized(request)) {
    invitedBy = "admin";
  } else {
    try {
      const session = await verifyPrivySession(request);
      invitedBy = session.email ?? session.userId;
    } catch (error) {
      const status = error instanceof PrivyAuthError ? error.status : 401;
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Sign in to create invites." },
        { status },
      );
    }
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
  if (!(await rateLimit(stores, RATE_LIMITS.invites, invitedBy))) {
    return NextResponse.json({ error: "Too many invites. Try again later." }, { status: 429 });
  }
  try {
    const body = await request.json();
    const { invite, magicLinkPath } = await createInvite(stores.invites, {
      ...body,
      invitedBy,
    });
    return NextResponse.json({
      invite: publicInviteView(invite),
      magicLinkPath,
      store: stores.invites.label,
      durable: stores.durable,
      emailSending: "not configured; inviter sends the magic link",
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invite failed." },
      { status: 400 },
    );
  }
}

export async function GET(request: Request) {
  if (!adminAuthorized(request)) {
    return NextResponse.json({ error: "Not authorised." }, { status: 401 });
  }
  try {
    const stores = await getStores();
    const invites = await stores.invites.list();
    return NextResponse.json({
      invites: invites.map(publicInviteView),
      store: stores.invites.label,
      durable: stores.durable,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Server store not configured." },
      { status: 503 },
    );
  }
}
