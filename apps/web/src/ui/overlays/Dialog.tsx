import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import "./Dialog.css";

const TAB_STOPS = "button, input, select, textarea, a[href], [tabindex], [contenteditable]";

function tabStops(dialog: HTMLDialogElement) {
  return [...dialog.querySelectorAll<HTMLElement>(TAB_STOPS)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled, input[type=hidden]") &&
      !element.closest("[hidden], [inert]") &&
      getComputedStyle(element).visibility !== "hidden" &&
      getComputedStyle(element).display !== "none",
  );
}

export function Dialog({
  title,
  description,
  children,
  footer,
  className,
  hideHeading,
  onDismiss,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  hideHeading?: boolean;
  onDismiss(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const descriptionId = description ? id + "-description" : undefined;

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    const previous = document.activeElement;
    dialog.showModal();
    (tabStops(dialog)[0] ?? dialog).focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onDismiss();
    }
    if (event.key !== "Tab") return;

    const stops = tabStops(event.currentTarget);
    const index = stops.indexOf(document.activeElement as HTMLElement);
    const next = index + (event.shiftKey ? -1 : 1);
    if (index === -1 || next < 0 || next >= stops.length) {
      event.preventDefault();
      const target = event.shiftKey ? stops.at(-1) : stops[0];
      (target ?? event.currentTarget).focus();
    }
  }

  return createPortal(
    <dialog
      ref={ref}
      className={"modal " + (className ?? "dialog")}
      aria-labelledby={id}
      aria-describedby={descriptionId}
      aria-modal="true"
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <header className={hideHeading ? "sr-only" : "dialog__head"}>
        <h2 className="dialog__title" id={id}>
          {title}
        </h2>
        {description && (
          <p className="dialog__desc" id={descriptionId}>
            {description}
          </p>
        )}
      </header>
      {children && (hideHeading ? children : <div className="dialog__body">{children}</div>)}
      {footer && <footer className="dialog__foot">{footer}</footer>}
    </dialog>,
    document.body,
  );
}
