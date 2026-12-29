"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { AppConfig } from "../lib/config";
import { useLoWallet } from "./wallet-context";

export function InviteBind({ config }: { config: AppConfig }) {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const wallet = useLoWallet();
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return (
      <p className="state state-error" role="alert">
        This invite link has no token. Ask the inviter for a fresh magic link.
      </p>
    );
  }
  if (!config.signInConfigured) {
    return (
      <p className="state state-unavailable" role="status">
        Sign-in not configured yet, so this invite cannot be bound yet. Keep
        the magic link and use it once sign-in is configured.
      </p>
    );
  }
  if (!wallet.authenticated) {
    return (
      <button type="button" onClick={() => wallet.signIn?.()}>
        Sign in with the invited email or Google
      </button>
    );
  }

  async function bind() {
    setError(null);
    try {
      const accessToken = wallet.getAccessToken ? await wallet.getAccessToken() : null;
      if (!accessToken) throw new Error("Sign in again so the server can verify your session.");
      const response = await fetch("/api/invites/bind", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        // No email in the body: the server takes it from the verified
        // Privy session.
        body: JSON.stringify({
          token,
          walletAddress: wallet.senderAddress,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Binding failed.");
      setState(
        `Invite bound for role ${data.invite.role}. Next on chain step: ${data.onChainStep.description}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Binding failed.");
    }
  }

  return (
    <div>
      <p>Signed in as {wallet.email ?? "your account"}.</p>
      <button type="button" onClick={bind} disabled={!wallet.ready}>
        Bind invite to my account
      </button>
      {state ? <p className="state state-done" role="status">{state}</p> : null}
      {error ? <p className="state state-error" role="alert">{error}</p> : null}
    </div>
  );
}
