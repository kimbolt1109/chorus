import { useState, type SyntheticEvent } from "react";

/**
 * Whether a row's body is in the page: while the row holds itself open, and from the first time the
 * reader opens it. A long thread has thousands of closed rows, and their texts are most of its size.
 */
export function useRowBody(holdsOpen: boolean) {
  const [opened, setOpened] = useState(false);
  function onToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget.open && !holdsOpen) setOpened(true);
  }
  return { hasBody: holdsOpen || opened, onToggle };
}
