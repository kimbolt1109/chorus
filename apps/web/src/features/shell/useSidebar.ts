import { useLayoutEffect, useRef, useState } from "react";

export function useSidebar(compact: boolean, pathname: string) {
  const [open, setOpen] = useState(!compact);
  const previous = useRef(open);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (previous.current === open) return;
    previous.current = open;
    toggleRef.current?.focus();
  }, [open]);

  useLayoutEffect(() => {
    if (compact) setOpen(false);
  }, [compact, pathname]);

  return { open, setOpen, toggleRef };
}
