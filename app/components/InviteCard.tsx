"use client";
import { useState } from "react";
import type { AppConfig } from "../lib/config";
import { VisibilityPanel } from "./VisibilityPanel";
import { useLoWallet } from "./wallet-context";

export function InviteCard({ config }: { config: AppConfig }) {
  const wallet = useLoWallet();
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(formData: FormData) {
    setState(null);
    setError(null);
    const role = String(formData.get("role") ?? "contractor");
    const expiryText = String(formData.get("accountantExpiry") ?? "");
    const body: Record<string, unknown> = {
      email: String(formData.get("email") ?? ""),
      role,
    };
    if (role === "accountant" && expiryText) {
      body.accountantExpiry = Math.floor(new Date(expiryText).getTime() / 1000);
    }
    try {
      const token = wallet.getAccessToken ? await wallet.getAccessToken() : null;
      if (!token) throw new Error("Sign in with email or Google first, so the server can verify your session.");
      const response = await fetch("/api/invites", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Invite failed.");
      setState(
        `Invite created. Send this magic link to the invitee yourself, email sending is not configured: ${data.magicLinkPath}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invite failed.");
    }
  }

  return (
    <article className="card" style={{ marginBottom: 16 }}>
      <h3>Invites</h3>
      <p>
        Invite contractors, an accountant with an expiry date, or a verifier
        by email. The server stores a pending invite with a one-time token
        hashed at rest and never stores amounts. On first sign-in the invite
        binds to the new account and the on chain step follows.
      </p>
      {!config.signInConfigured ? (
        <p className="state state-unavailable" role="status">
          Sign-in not configured yet, so an invite cannot be bound yet. Invite
          creation also needs server configuration.
        </p>
      ) : null}
      <form action={submit}>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
        <label>
          Role
          <select name="role" defaultValue="contractor">
            <option value="contractor">Contractor</option>
            <option value="accountant">Accountant (with expiry)</option>
            <option value="verifier">Verifier</option>
            <option value="issuer">Issuer</option>
            <option value="lender">Lender</option>
          </select>
        </label>
        <label>
          Accountant access expiry date (accountant only)
          <input name="accountantExpiry" type="date" />
        </label>
        <button type="submit">Create invite</button>
      </form>
      {state ? <p className="state state-done" role="status">{state}</p> : null}
      {error ? <p className="state state-error" role="alert">{error}</p> : null}
      <VisibilityPanel action="invite" />
    </article>
  );
}
