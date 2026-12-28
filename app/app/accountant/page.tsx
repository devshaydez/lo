import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";
import { AccountantPanel } from "../../components/AccountantPanel";

export default function AccountantPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Accountant"
      intro="Read only books the owner delegated to you, until the expiry date they chose. You cannot move funds."
      config={config}
      actionIds={[]}
      readPanels={[
        { title: "Books (read only)", description: "Delegated figures decrypted for you while access is live. Export view is generated from the same delegated reads.", action: "accountant-books", unavailableText: "Unavailable: contracts are not deployed yet and no delegation exists, so there are no books to read." },
      ]}
      extra={<AccountantPanel config={config} />}
    />
  );
}
