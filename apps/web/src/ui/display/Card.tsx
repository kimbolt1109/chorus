import type { ReactNode } from "react";

import "./Card.css";

export function Card({
  title,
  actions,
  variant,
  children,
}: {
  title?: string;
  actions?: ReactNode;
  variant?: "flat" | "inset" | "dashed";
  children: ReactNode;
}) {
  return (
    <section className={variant ? "card card--" + variant : "card"}>
      {(title || actions) && (
        <header className="card__head">
          {title && <h3 className="card__title">{title}</h3>}
          {actions && (
            <>
              <span className="spacer" />
              {actions}
            </>
          )}
        </header>
      )}
      <div className="card__body">{children}</div>
    </section>
  );
}
