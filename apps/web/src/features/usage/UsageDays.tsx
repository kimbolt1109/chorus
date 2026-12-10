import type { UsageSummary } from "@chorus/core";

import { chartGap, chartLabels, dayColumns, legendSources, periodLabel } from "./usageModel";

/** Tokens per day, stacked by tool. Hidden when no day has tokens. */
export function UsageDays({ summary, todayKey }: { summary: UsageSummary; todayKey: string }) {
  const columns = dayColumns(summary.byDay);
  if (!columns.some((column) => column.segments.length > 0)) return null;
  const legend = legendSources(summary.byDay);
  const labels = chartLabels(
    columns.map((column) => column.date),
    todayKey,
  );
  const gap = chartGap(columns.length);
  const template = {
    gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
    ...(gap === null ? {} : { columnGap: gap }),
  };
  return (
    <section className="usage-card usage-block" aria-labelledby="usage-by-day">
      <h2 className="usage-block__head" id="usage-by-day">
        By day
        <span className="usage-legend">
          {legend.map((meta) => (
            <span key={meta.label}>
              <span className="usage-legend__dot" style={{ background: `var(${meta.solidVar})` }} />
              {meta.label}
            </span>
          ))}
        </span>
      </h2>
      <div
        className="usage-chart"
        role="img"
        aria-label={`Tokens per day for ${periodLabel(summary.range)}, by tool`}
        style={template}
      >
        {columns.map((column) => (
          <div className="usage-chart__day" key={column.date} title={column.title}>
            {column.segments.map((segment) => (
              <div
                key={segment.source}
                className="usage-chart__seg"
                style={{ height: `${segment.height}%`, background: `var(${segment.solidVar})` }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="usage-chart__labels" style={template}>
        {columns.map((column, index) => (
          <span key={column.date}>{labels[index]}</span>
        ))}
      </div>
    </section>
  );
}
