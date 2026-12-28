import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function LenderPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Lender"
      intro="Deposit to the advance pool and withdraw, seeing only your own position. Pool health is the public solvency flag after an epoch is finalised."
      config={config}
      actionIds={["lender-deposit", "lender-withdraw"]}
      readPanels={[
        { title: "Your position", description: "Principal claim, decrypted for you. Pro-rata fee distribution is not implemented.", action: "lender-deposit", unavailableText: "Unavailable: contracts are not deployed yet, so there is no position." },
        { title: "Pool health", description: "Total outstanding versus total deposited once an epoch is finalised.", action: "public-verify", unavailableText: "Unavailable: no epoch has been finalised because contracts are not deployed yet." },
      ]}
    />
  );
}
