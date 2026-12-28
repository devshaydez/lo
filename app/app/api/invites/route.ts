import { NextResponse } from "next/server";
import { createInvite, publicInviteView } from "../../../lib/invites";
import { adminAuthorized, getInviteStore, inviteLimiter, serverConfigured } from "../../../lib/server";

// Invite creation is an inviter action. Until Privy server session checks
// are wired after deployment, it requires the server admin token header.
// Without server configuration it refuses plainly instead of storing
// invites in an unguarded endpoint. Email sending is not configured, so
// the magic link is returned to the inviter to send. No amount is stored.
export async function POST(request: Request) {
  if (!serverConfigured()) {
    return NextResponse.json(
      { error: "Invite server not configured yet. Set LO_SERVER_ADMIN_TOKEN in host settings." },
      { status: 503 },
    );
  }
  if (!adminAuthorized(request)) {
    return NextResponse.json({ error: "Not authorised to create invites." }, { status: 401 });
  }
  if (!inviteLimiter.allow("invites")) {
    return NextResponse.json({ error: "Too many invites. Try again later." }, { status: 429 });
  }
  try {
    const body = await request.json();
    const store = getInviteStore();
    const { invite, magicLinkPath } = await createInvite(store, body);
    return NextResponse.json({
      invite: publicInviteView(invite),
      magicLinkPath,
      store: store.label,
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
  if (!serverConfigured() || !adminAuthorized(request)) {
    return NextResponse.json({ error: "Not authorised." }, { status: 401 });
  }
  const store = getInviteStore();
  const invites = await store.list();
  return NextResponse.json({ invites: invites.map(publicInviteView), store: store.label });
}
