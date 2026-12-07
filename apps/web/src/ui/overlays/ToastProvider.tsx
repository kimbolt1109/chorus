import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { DIALOG_LAYER_CHANGE } from "./Dialog";
import { Toast, type ToastMessage } from "./Toast";
import { ToastContext } from "./useToast";

interface Entry {
  id: number;
  message: ToastMessage;
  dismiss(): void;
}

export function ToastProvider({
  children,
  announcements,
}: {
  children: ReactNode;
  announcements?: ReactNode;
}) {
  const nextId = useRef(0);
  const [queue, setQueue] = useState<Entry[]>([]);
  const [layer] = useState(() => {
    const host = document.createElement("div");
    host.className = "notification-layer";
    host.setAttribute("popover", "manual");
    return host;
  });
  useLayoutEffect(() => {
    function show() {
      const modal = Array.from(document.querySelectorAll("dialog[open]")).at(-1);
      const parent = modal ?? document.body;
      if (layer.isConnected) layer.hidePopover?.();
      // Native modal dialogs leave only their descendants interactive.
      if (layer.parentElement !== parent) parent.append(layer);
      layer.showPopover?.();
    }
    show();
    document.addEventListener(DIALOG_LAYER_CHANGE, show);
    return () => {
      document.removeEventListener(DIALOG_LAYER_CHANGE, show);
      if (layer.isConnected) layer.hidePopover?.();
      layer.remove();
    };
  }, [layer]);
  const notify = useCallback((message: ToastMessage) => {
    const id = nextId.current++;
    const dismiss = () => setQueue((entries) => entries.filter((entry) => entry.id !== id));
    setQueue((entries) => [...entries, { id, message, dismiss }]);
    return dismiss;
  }, []);
  const visible = queue.slice(0, 3);

  return (
    <ToastContext value={notify}>
      {children}
      {createPortal(
        <>
          {announcements}
          <div className="sr-only" role="status" aria-live="polite" aria-atomic="false">
            {visible
              .filter(({ message }) => message.kind !== "danger")
              .map(({ id, message }) => (
                <p key={id}>
                  {message.title} {message.message}
                </p>
              ))}
          </div>
          <div className="sr-only" aria-live="assertive" aria-atomic="false">
            {visible
              .filter(({ message }) => message.kind === "danger")
              .map(({ id, message }) => (
                <p key={id}>
                  {message.title} {message.message}
                </p>
              ))}
          </div>
          <div className="toasts" role="region" aria-label="Notifications">
            {visible.map(({ id, message, dismiss }) => (
              <Toast {...message} key={id} dismiss={dismiss} />
            ))}
          </div>
        </>,
        layer,
      )}
    </ToastContext>
  );
}
