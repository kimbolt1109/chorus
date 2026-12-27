import type { RuntimeRequest } from "./adapterEvents.js";

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

/** `path` read from `folder`: with `/` between its parts, and without `.` and `..`. */
export function pathFrom(folder: string, path: string): string {
  const isFull = /^(?:[A-Za-z]:)?[\\/]/.test(path);
  const whole = (isFull ? path : `${folder}/${path}`).replace(/\\/g, "/");
  const start = /^(?:[A-Za-z]:)?\/{0,2}/.exec(whole)?.[0] ?? "";
  const parts: string[] = [];
  for (const part of whole.slice(start.length).split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (start === "") parts.push(part);
  }
  return start + parts.join("/");
}

/** True for `root` itself and for what lies under it. Windows paths ignore the case. */
export function isUnder(path: string, root: string): boolean {
  const isWindows = /^[A-Za-z]:/.test(root) || root.startsWith("\\\\");
  const key = (value: string) => {
    const full = pathFrom("", value).replace(/\/$/, "");
    return isWindows ? full.toLowerCase() : full;
  };
  const base = key(root);
  return key(path) === base || key(path).startsWith(`${base}/`);
}

/** True when the request names a folder outside `root` to run in; an unknown root says nothing. */
export function runsOutside(request: Pick<Approval, "cwd">, root: string | null): boolean {
  return request.cwd !== undefined && root !== null && !isUnder(request.cwd, root);
}

/** True when no single key may allow the request, whatever its command looks like. */
export function needsDeliberateApproval(
  request: Pick<Approval, "cwd" | "leavesSandbox">,
  root: string | null,
): boolean {
  return request.leavesSandbox === true || runsOutside(request, root);
}
