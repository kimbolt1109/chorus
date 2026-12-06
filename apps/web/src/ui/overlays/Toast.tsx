import { useEffect, type ReactNode } from "react";

import { IconButton } from "@/ui/controls/IconButton";
import { Icon, type IconName } from "@/ui/icons/Icon";

import "./Toast.css";

export interface ToastMessage {
  kind?: "info" | "success" | "warning" | "danger";
  title: string;
  message?: string;
  actions?: ReactNode;
}

const icons: Record<NonNullable<ToastMessage["kind"]>, IconName> = {
  info: "info",
  success: "circle-check",
  warning: "alert-circle",
  danger: "circle-x",
};

export function Toast({
  kind = "info",
  title,
  message,
  actions,
  dismiss,
  autoDismiss = true,
}: ToastMessage & { dismiss(): void; autoDismiss?: boolean }) {
  useEffect(() => {
    if (!autoDismiss || kind === "warning" || kind === "danger") return;
    const timeout = setTimeout(dismiss, 5_000);
    return () => clearTimeout(timeout);
  }, [autoDismiss, kind, dismiss]);

  return (
    <article className="toast" data-kind={kind}>
      <Icon name={icons[kind]} className="toast__icon" />
      <div className="toast__body">
        <div className="toast__title">{title}</div>
        {message && <p className="toast__text">{message}</p>}
        {actions && <div className="toast__actions">{actions}</div>}
      </div>
      <IconButton icon="x" label={"Dismiss " + title} onClick={dismiss} />
    </article>
  );
}
