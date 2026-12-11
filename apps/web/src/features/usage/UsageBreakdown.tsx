import type { UsageSummary } from "@chorus/core";

import { modelLines, projectLines } from "./usageModel";

/** By model and by project, side by side. An unpriced model offers a "Set a price" action. */
export function UsageBreakdown({
  summary,
  projects,
  onSetPrice,
}: {
  summary: UsageSummary;
  projects: readonly { id: string; name: string }[];
  onSetPrice(model: string): void;
}) {
  const models = modelLines(summary.byModel, summary.unpricedModels);
  const folders = projectLines(summary.byProject, projects);
  if (models.length === 0 && folders.length === 0) return null;
  return (
    <div className="usage-cols">
      {models.length > 0 && (
        <section className="usage-card usage-block" aria-labelledby="usage-by-model">
          <h2 className="usage-block__head" id="usage-by-model">
            By model
          </h2>
          {models.map((line) => (
            <div className="usage-kv" key={line.key}>
              <code>{line.model}</code>
              <span className="usage-num">{line.tokens}</span>
              {line.unpriced ? (
                <button
                  type="button"
                  className="usage-price-action"
                  aria-label={`Set a price for ${line.model}`}
                  onClick={() => onSetPrice(line.model)}
                >
                  Set a price
                </button>
              ) : (
                <span className="usage-num usage-num--soft">
                  {line.value ?? ""}
                  {line.valueNote !== null && (
                    <span className="usage-num__note">{line.valueNote}</span>
                  )}
                </span>
              )}
            </div>
          ))}
        </section>
      )}
      {folders.length > 0 && (
        <section className="usage-card usage-block" aria-labelledby="usage-by-project">
          <h2 className="usage-block__head" id="usage-by-project">
            By project
          </h2>
          {folders.map((line) => (
            <div className="usage-kv" key={line.key}>
              <span>{line.label}</span>
              <span className="usage-num">{line.tokens}</span>
              <span className="usage-num usage-num--soft">
                {line.value ?? ""}
                {line.valueNote !== null && (
                  <span className="usage-num__note">{line.valueNote}</span>
                )}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
