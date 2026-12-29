import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function LenderPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Lender"
      intro="Deposit to the advance pool and withdraw, seeing only your own position. Pool health is the public lent-within-deposits flag and liquidity after an epoch is finalised."
      config={config}
      actionIds={["fund", "operator-pool", "lender-deposit", "lender-withdraw", "operator-factoring", "invoice-lender-deposit", "invoice-lender-withdraw", "unwrap"]}
      readPanels={[
        { title: "Your position", description: "Principal claim plus your share of fees, decrypted for you.", action: "lender-deposit", unavailableText: "Unavailable: contracts are not deployed yet, so there is no position." },
        { title: "Pool health", description: "Lent within deposits flag and available liquidity once an epoch is finalised. It does not detect a defaulting payer.", action: "public-verify", unavailableText: "Unavailable: no epoch has been finalised because contracts are not deployed yet." },
      ]}
    />
  );
}
