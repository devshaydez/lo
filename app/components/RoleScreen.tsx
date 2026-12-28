import { actionsFor } from "../lib/contracts";
import type { AppConfig } from "../lib/config";
import type { ActionId } from "../lib/visibility";
import { ActionCard } from "./ActionCard";
import { VisibilityPanel } from "./VisibilityPanel";

export type ReadPanel = {
  title: string;
  description: string;
  action: ActionId;
  unavailableText: string;
};

export function RoleScreen({
  title,
  intro,
  config,
  actionIds,
  readPanels = [],
  extra,
}: {
  title: string;
  intro: string;
  config: AppConfig;
  actionIds: string[];
  readPanels?: ReadPanel[];
  extra?: React.ReactNode;
}) {
  return (
    <>
      <h1>{title}</h1>
      <p>{intro}</p>
      {extra}
      <div className="grid">
        {readPanels.map((panel) => (
          <article className="card" key={panel.title}>
            <h3>{panel.title}</h3>
            <p>{panel.description}</p>
            <p className="state state-unavailable" role="status">
              {config.deployed
                ? "Sign in to decrypt your own figures. Nothing is shown before that."
                : panel.unavailableText}
            </p>
            <VisibilityPanel action={panel.action} />
          </article>
        ))}
        {actionsFor(actionIds).map((action) => (
          <ActionCard key={action.id} action={action} config={config} />
        ))}
      </div>
    </>
  );
}
