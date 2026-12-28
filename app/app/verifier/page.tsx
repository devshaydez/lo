import { getAppConfig } from "../../lib/deployments";
import { RoleScreen } from "../../components/RoleScreen";

export default function VerifierPage() {
  const config = getAppConfig();
  return (
    <RoleScreen
      title="Verifier"
      intro="The single income proof sent to you: one yes or no, its label and expiry. The amount is never revealed. Validity must be checked at view time because a saved result handle can still decrypt later."
      config={config}
      actionIds={[]}
      readPanels={[
        { title: "Your proof", description: "Label, expiry, validity and the yes or no result for the named verifier only.", action: "verifier-proof", unavailableText: "Unavailable: contracts are not deployed yet, so no proof has been sent to you." },
      ]}
    />
  );
}
