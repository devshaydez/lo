import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function ContractorPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Contractor"
      intro="Your balance, running total, advance limit and repayment state are decrypted for you only. The pool and your payer do not see your advance figure."
      config={config}
      actionIds={["advance", "invoice-issue", "invoice-advance", "invoice-close", "invoice-cancel", "income-proof", "income-proof-revoke", "submit-bid", "unwrap"]}
      readPanels={[
        { title: "Balance", description: "Your confidential balance, decrypted for you after sign in.", action: "contractor-balance", unavailableText: "Unavailable: contracts are not deployed yet, so there is no balance to decrypt." },
        { title: "Running total and advance limit", description: "Running total per payer and the advance limit derived from it, decrypted locally for you.", action: "contractor-balance", unavailableText: "Unavailable: contracts are not deployed yet, so there is no running total or limit." },
        { title: "Repayment status", description: "What you still owe. The next payment from the same payer repays first, then pays you.", action: "repayment-status", unavailableText: "Unavailable: contracts are not deployed yet, so there is no repayment state." },
        { title: "Invoices", description: "Invoice status is public, face value stays encrypted.", action: "invoice", unavailableText: "Unavailable: contracts are not deployed yet, so there are no invoices." },
      ]}
    />
  );
}
