import type { CSSProperties, ReactNode } from "react";

import "./Meter.css";

export function Meter({
  label,
  leading,
  value,
  windowLabel,
  reset,
  thick,
}: {
  label: string;
  leading?: ReactNode;
  value: number;
  windowLabel?: string;
  reset?: string;
  thick?: boolean;
}) {
  const percent = Math.min(100, Math.max(0, value));
  const level = percent >= 90 ? "high" : percent >= 75 ? "warn" : undefined;
  return (
    <div
      className={thick ? "meter meter--thick" : "meter"}
      style={{ "--v": percent } as CSSProperties}
      data-level={level}
    >
      <div className="meter__head">
        {leading ?? label}
        <span className="meter__value">{Math.round(percent)}%</span>
      </div>
      <div
        className="meter__track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      />
      {(windowLabel || reset) && (
        <div className="meter__foot">
          <span>{windowLabel}</span>
          <span>{reset}</span>
        </div>
      )}
    </div>
  );
}
