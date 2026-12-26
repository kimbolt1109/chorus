import { useLayoutEffect, useRef, useState } from "react";

type Handlers<T> = { [K in keyof T]: (...args: never[]) => void };

/**
 * The same functions on every render, each calling the newest version of itself, so a memoised
 * child can take them without being drawn again. For event handlers only: during a render they
 * would still call the version of the render before.
 */
export function useStableHandlers<T extends Handlers<T>>(handlers: T): T {
  const newest = useRef(handlers);
  useLayoutEffect(() => {
    newest.current = handlers;
  });
  const [stable] = useState(() => {
    const names = Object.keys(handlers) as (keyof T)[];
    return Object.fromEntries(
      names.map((name) => [name, (...args: never[]) => newest.current[name](...args)]),
    ) as T;
  });
  return stable;
}
