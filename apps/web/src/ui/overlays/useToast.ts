import { createContext, useContext } from "react";

import type { ToastMessage } from "./Toast";

export const ToastContext = createContext<((message: ToastMessage) => () => void) | null>(null);

export function useToast() {
  const notify = useContext(ToastContext);
  if (notify === null) throw new Error("A ToastProvider is required");
  return notify;
}
