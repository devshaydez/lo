import { AUDIENCES, visibilityFor, type ActionId } from "../lib/visibility";

const LABELS: Record<string, string> = {
  issuer: "Issuer",
  counterparty: "Counterparty",
  auditor: "Auditor",
  lender: "Lender",
  public: "Public",
};

export function VisibilityPanel({ action }: { action: ActionId }) {
  const row = visibilityFor(action);
  return (
    <section className="visibility" aria-label={`Who can see what: ${row.title}`}>
      <h4>Who can see what</h4>
      <p className="you-see">
        <strong>You:</strong> {row.you}
      </p>
      <dl>
        {AUDIENCES.map((audience) => {
          const cell = row.cells[audience];
          return (
            <div key={audience} className={`vis-row vis-${cell.level}`}>
              <dt>{LABELS[audience]}</dt>
              <dd>
                <span className="vis-level">
                  {cell.level === "sees"
                    ? "Sees"
                    : cell.level === "cannot-see"
                      ? "Cannot see"
                      : "Public by design"}
                </span>{" "}
                {cell.text}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
