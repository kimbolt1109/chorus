import { cloneElement, useId, useState, type ReactElement, type ReactNode } from "react";

import "./Tooltip.css";

export function Tooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  return (
    <span
      className="tooltip"
      data-dismissed={dismissed || undefined}
      onMouseLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || dismissed) return;
        event.stopPropagation();
        setDismissed(true);
      }}
    >
      {cloneElement(children, {
        "aria-describedby": [children.props["aria-describedby"], id].filter(Boolean).join(" "),
      })}
      <span id={id} role="tooltip" className="tip">
        {content}
      </span>
    </span>
  );
}
