import type { ProviderEntry, UsageSummary } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { limitChips, toolRows } from "./usageModel";

/** Each tool with its tokens, dollars, share through Uriel, and the limits of its providers. */
export function UsageTools({
  summary,
  providers,
  now,
}: {
  summary: UsageSummary;
  providers: readonly ProviderEntry[];
  now: number;
}) {
  const rows = toolRows(summary.bySource);
  return (
    <section className="usage-card usage-block" aria-labelledby="usage-by-tool">
      <h2 className="usage-block__head" id="usage-by-tool">
        By tool
      </h2>
      {rows.length === 0 ? (
        <p className="usage-empty">No tool has records in this range.</p>
      ) : (
        rows.map((row) => (
          <div className="usage-tool" key={row.source}>
            <DotCharacter sprite={row.sprite} size="lg" decorative />
            <div>
              <div className="usage-tool__name">{row.label}</div>
              <div className={row.share !== null ? "usage-share" : undefined}>
                {row.sub !== null && <div className="usage-tool__sub">{row.sub}</div>}
                {row.share !== null && (
                  <div className="usage-share__track">
                    <div
                      className="usage-share__fill"
                      style={{ width: `${Math.round(row.share * 100)}%` }}
                    />
                  </div>
                )}
              </div>
              {row.note !== null && <div className="usage-tool__sub">{row.note}</div>}
            </div>
            <div className="usage-num">{row.tokens}</div>
            <div className="usage-num usage-num--soft">
              {row.value ?? ""}
              {row.valueNote !== null && <span className="usage-num__note">{row.valueNote}</span>}
            </div>
            <div className="usage-tool__limits">
              {limitChips(providers, row.sprite, now).map((chip) => (
                <span
                  key={chip.id}
                  className={chip.warn ? "usage-chip usage-chip--warn" : "usage-chip"}
                >
                  {chip.text}
                </span>
              ))}
            </div>
          </div>
        ))
      )}
    </section>
  );
}
