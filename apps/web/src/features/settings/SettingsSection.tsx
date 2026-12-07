import type { ReactNode } from "react";

/**
 * One Settings page section: a labelled landmark with a heading and a short
 * description, optionally carrying a primary action in the heading row.
 */
export function SettingsSection({
  id,
  title,
  description,
  action,
  sectionRef,
  children,
}: {
  id: string;
  title: string;
  description: string;
  action?: ReactNode;
  sectionRef?(element: HTMLElement | null): void;
  children: ReactNode;
}) {
  const headingId = `settings-${id}-h`;
  return (
    <section className="set-section" id={id} aria-labelledby={headingId} ref={sectionRef}>
      <header className="section-head">
        {action ? (
          <div className="section-head__row">
            <h2 id={headingId}>{title}</h2>
            <span className="spacer" />
            {action}
          </div>
        ) : (
          <h2 id={headingId}>{title}</h2>
        )}
        <p className="muted">{description}</p>
      </header>
      {children}
    </section>
  );
}
