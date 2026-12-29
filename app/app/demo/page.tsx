import Link from "next/link";
import { getAppConfig } from "../../lib/deployments";

const STEPS = [
  ["Payer signs in", "Email or Google through Privy. No wallet UI. Gas comes from the tBNB drip first, sponsorship only if the flag is on.", "/payer"],
  ["Issuer approves", "Encrypted approved flag and tier for the payer or vendor. Public sees a credential changed, not the flag.", "/issuer"],
  ["Payer sets policy and pays", "Encrypted caps and reserve floor. Over limit payments clamp to zero with the same looking transaction.", "/payer"],
  ["Contractor takes an advance", "Limit from encrypted running total inside the per-contractor ceiling. Lenders see no borrower and no amount, and earn a pro-rata fee share they claim from the lender screen.", "/contractor"],
  ["Next payment repays first", "Repayment waterfall, then the rest reaches the contractor.", "/contractor"],
  ["Accountant reads until expiry", "Delegated read only books with a countdown. Revocation ends access sooner.", "/accountant"],
  ["Verifier sees one proof", "Yes or no against a threshold, with label and expiry. Amount never revealed.", "/verifier"],
  ["Public verifies totals", "Period total, pool epoch snapshot with lent-within-deposits flag, liquidity, cumulative accrued fees and utilisation, addresses, code hashes, leak table and verify command.", "/verify"],
] as const;

export default function DemoPage() {
  const config = getAppConfig();
  return (
    <>
      <h1>Demo walkthrough</h1>
      <p className="banner" role="status">
        Walkthrough mode. This explains each step and links to the real
        screens. It does not fake balances, accounts or transactions.
        {config.deployed
          ? " Real testnet accounts sign in on each role screen."
          : " Real testnet accounts are used only after the approved deployment, which has not happened yet."}
      </p>
      <ol>
        {STEPS.map(([title, text, href]) => (
          <li key={title} className="card" style={{ marginBottom: 12 }}>
            <h3>{title}</h3>
            <p>{text}</p>
            <Link href={href}>Open screen</Link>
          </li>
        ))}
      </ol>
    </>
  );
}
