import { useCallback, useRef, useState, type ReactNode } from "react";

import { Toast, type ToastMessage } from "./Toast";
import { ToastContext } from "./useToast";

interface Entry {
  id: number;
  message: ToastMessage;
  dismiss(): void;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const [queue, setQueue] = useState<Entry[]>([]);
  const notify = useCallback((message: ToastMessage) => {
    const id = nextId.current++;
    const dismiss = () => setQueue((entries) => entries.filter((entry) => entry.id !== id));
    setQueue((entries) => [...entries, { id, message, dismiss }]);
  }, []);
  const visible = queue.slice(0, 3);

  return (
    <ToastContext value={notify}>
      {children}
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
    </ToastContext>
  );
}
