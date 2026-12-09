import type { ReactNode } from "react";

/**
 * One Settings page section: a labelled landmark with a heading and a short description, and
 * optionally actions on the right of that text (the prototype's section head).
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
      <header className="set-sechead">
        <div className="set-sechead__text">
          <h2 className="set-section__head" id={headingId}>
            {title}
          </h2>
          <p>{description}</p>
        </div>
        {action && <div className="set-sechead__actions">{action}</div>}
      </header>
      {children}
    </section>
  );
}
