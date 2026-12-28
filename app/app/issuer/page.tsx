import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function IssuerPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Issuer"
      intro="Approve or revoke payers and vendors with encrypted flags and tiers. The public sees that a credential changed, never whether a vendor is approved."
      config={config}
      actionIds={["issuer-issue", "issuer-revoke"]}
      readPanels={[
        { title: "Credentials you issued", description: "Your issued credentials, as encrypted flags you can decrypt.", action: "issuer-approve", unavailableText: "Unavailable: contracts are not deployed yet, so no credentials exist." },
      ]}
    />
  );
}
