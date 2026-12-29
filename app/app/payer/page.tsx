import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";
import { InviteCard } from "../../components/InviteCard";

export default function PayerPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Payer"
      intro="Fund the treasury, pay contractors, set encrypted policy, invite people by email, post sealed bid jobs, manage agent sub-accounts and close periods. Every action shows who can see what."
      config={config}
      actionIds={["fund", "operator-router", "pay-one", "pay-batch", "pay-invoice", "schedule", "execute-schedule", "cancel-schedule", "policy", "treasury-snapshot", "sealed-bid-job", "evaluate-bid", "award-bid", "agent", "agent-revoke", "auditor-setup", "auditor-delegate", "auditor-revoke", "invoice-accept", "invoice-close", "period-close", "unwrap"]}
      readPanels={[
        { title: "Treasury balance", description: "Decrypted for the owner only after sign in.", action: "fund-treasury", unavailableText: "Unavailable: contracts are not deployed yet, so there is no treasury balance to decrypt." },
        { title: "Pool exposure to your contractors", description: "Advances linked to your contractors, decrypted for you. Lenders never see per contractor figures.", action: "pool-exposure", unavailableText: "Unavailable: contracts are not deployed yet, so there is no pool exposure to show." },
        { title: "Period total", description: "After close and finalisation the period total becomes public. No line items.", action: "period-close", unavailableText: "Unavailable: no period has been closed because contracts are not deployed yet." },
      ]}
      extra={<InviteCard config={config} />}
    />
  );
}
