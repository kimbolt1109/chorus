export type WorkflowsTab = "queue" | "workflows" | "schedules";

export type Route =
  | { name: "home" }
  | { name: "thread"; threadId: string }
  | { name: "team"; runId: string }
  | { name: "workflows"; tab?: WorkflowsTab }
  | { name: "usage" }
  | { name: "council" }
  | { name: "councilRoom"; councilId: string }
  | { name: "layers" }
  | { name: "playbook" }
  | { name: "timers" }
  | { name: "widget" }
  | { name: "settings"; section?: string }
  | { name: "pair"; code?: string }
  | { name: "components" }
  | { name: "notFound" };

export function parseRoute(pathname: string, search = ""): Route {
  if (pathname === "/") return { name: "home" };
  const parts = pathname.replace(/\/$/, "").split("/").slice(1);
  const [page, rawId] = parts;
  if (parts.length > 2) return { name: "notFound" };
  let id: string | undefined;
  try {
    id = rawId === undefined ? undefined : decodeURIComponent(rawId);
  } catch {
    return { name: "notFound" };
  }
  if (page === "t" && id) return { name: "thread", threadId: id };
  if (page === "team" && id) return { name: "team", runId: id };
  if (page === "workflows") {
    if (id === undefined) return { name: "workflows" };
    return id === "queue" || id === "workflows" || id === "schedules"
      ? { name: "workflows", tab: id }
      : { name: "notFound" };
  }
  if (page === "usage" && id === undefined) return { name: "usage" };
  if (page === "council") {
    if (id === undefined) return { name: "council" };
    return id === "" ? { name: "notFound" } : { name: "councilRoom", councilId: id };
  }
  if (page === "layers" && id === undefined) return { name: "layers" };
  if (page === "playbook" && id === undefined) return { name: "playbook" };
  if (page === "timers" && id === undefined) return { name: "timers" };
  if (page === "widget" && id === undefined) return { name: "widget" };
  if (page === "settings" && id !== "") return { name: "settings", section: id };
  if (page === "pair" && rawId === undefined) {
    const code = new URLSearchParams(search).get("code")?.trim() || undefined;
    return code === undefined ? { name: "pair" } : { name: "pair", code };
  }
  if (page === "dev" && id === "components") return { name: "components" };
  return { name: "notFound" };
}

const ROUTE_CHANGE = "chorus:routechange";

export function routeHref(path: string): string {
  const url = new URL(path, location.href);
  if (url.origin !== location.origin) return url.href;
  if (new URLSearchParams(location.search).has("demo") && !url.searchParams.has("demo")) {
    url.searchParams.set("demo", "");
  }
  return url.pathname + url.search + url.hash;
}

export function navigate(path: string) {
  const next = routeHref(path);
  if (next === location.pathname + location.search + location.hash) return;
  history.pushState(null, "", next);
  window.dispatchEvent(new Event(ROUTE_CHANGE));
}

export function subscribeToRoute(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(ROUTE_CHANGE, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(ROUTE_CHANGE, listener);
  };
}
