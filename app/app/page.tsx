import Link from "next/link";
import { getAppConfig } from "../lib/deployments";

export default function HomePage() {
  const config = getAppConfig();
  return (
    <>
      <h1>Private contractor payments and credit</h1>
      <p>
        Lo pays contractors with amounts, balances, vendor lists and spending
        limits encrypted on BNB Smart Chain testnet using Zama FHE. Sign in
        with email or Google. There is no wallet UI anywhere.
      </p>
      <p>
        Contractors can take an advance against their pay from a lender pool
        that never sees a single amount. Accountants get read only books that
        expire on a date the owner chose. Anyone can verify period totals and
        whether pool lending stays within deposits, and pool liquidity, without seeing any individual payment.
      </p>
      {!config.signInConfigured ? (
        <p className="state state-unavailable" role="status">
          Sign-in not configured yet. No fake login is offered.
        </p>
      ) : null}
      {!config.deployed ? (
        <p className="state state-unavailable" role="status">
          Lo contracts are not deployed yet, so balances and transactions are
          unavailable rather than shown as placeholder numbers.
        </p>
      ) : null}
      <div className="grid">
        {[
          ["/payer", "Payer", "Treasury, payments, policy, invites, jobs and period totals."],
          ["/contractor", "Contractor", "Balance, advances, invoices, income proof and bids."],
          ["/issuer", "Issuer", "Approve or revoke payers and vendors."],
          ["/lender", "Lender", "Deposit, withdraw, own position and pool health."],
          ["/accountant", "Accountant", "Read only books until expiry, with countdown."],
          ["/verifier", "Verifier", "The single proof sent to you, its label and expiry."],
          ["/verify", "Public verify", "Period totals, pool lent-within-deposits flag and liquidity, addresses, code hashes and the leak table."],
          ["/demo", "Demo walkthrough", "A labeled walkthrough of each role. No fake balances or transactions."],
        ].map(([href, title, text]) => (
          <article className="card" key={href}>
            <h3><Link href={href}>{title}</Link></h3>
            <p>{text}</p>
          </article>
        ))}
      </div>
    </>
  );
}
