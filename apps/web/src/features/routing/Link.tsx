import type { ComponentPropsWithoutRef } from "react";

import { navigate, routeHref } from "./routes";

export function Link({
  href,
  onClick,
  ...props
}: ComponentPropsWithoutRef<"a"> & { href: string }) {
  const address = routeHref(href);
  return (
    <a
      {...props}
      href={address}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          (props.target && props.target !== "_self") ||
          props.download !== undefined ||
          event.currentTarget.origin !== location.origin
        )
          return;
        event.preventDefault();
        navigate(address);
      }}
    />
  );
}
