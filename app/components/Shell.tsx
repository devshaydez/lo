"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import type { AppConfig } from "../lib/config";
import { useLoWallet } from "./wallet-context";

const NAV = [
  ["/", "Home"],
  ["/payer", "Payer"],
  ["/contractor", "Contractor"],
  ["/issuer", "Issuer"],
  ["/lender", "Lender"],
  ["/accountant", "Accountant"],
  ["/verifier", "Verifier"],
  ["/verify", "Public verify"],
  ["/demo", "Demo walkthrough"],
] as const;

export function Shell({
  config,
  children,
}: {
  config: AppConfig;
  children: ReactNode;
}) {
  const wallet = useLoWallet();
  return (
    <div className="shell">
      <header>
        <Link href="/" className="brand">
          Lo
        </Link>
        <span className="tagline">Private contractor payments and credit</span>
        <nav aria-label="Roles">
          {NAV.map(([href, label]) => (
            <Link key={href} href={href}>
              {label}
            </Link>
          ))}
        </nav>
        <div className="signin">
          {!config.signInConfigured ? (
            <span role="status">Sign-in not configured yet</span>
          ) : wallet.authenticated ? (
            <>
              <span>{wallet.email ?? "Signed in"}</span>
              {wallet.senderAddress ? (
                <code className="wallet-address" title="Your Lo account address. Tap to select and copy.">
                  {wallet.senderAddress}
                </code>
              ) : (
                <span role="status">Setting up your account</span>
              )}
              <button type="button" onClick={() => wallet.signOut?.()}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" onClick={() => wallet.signIn?.()}>
              Sign in with email or Google
            </button>
          )}
        </div>
      </header>
      {!config.deployed ? (
        <p className="banner" role="status">
          Lo contracts are not deployed yet. Screens show honest unavailable
          states and no placeholder numbers. Deployment waits for Shay audit
          and approval.
        </p>
      ) : null}
      <main>{children}</main>
      <footer>
        <p>
          Testnet only. Mock tokens only. The advance is only safe if the
          payer actually keeps paying through Lo. Addresses, timing and
          payment existence are public; amounts stay encrypted.
        </p>
      </footer>
    </div>
  );
}
