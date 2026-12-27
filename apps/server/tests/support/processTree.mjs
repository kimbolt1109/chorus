/** Adds `StartedMs` (Unix milliseconds, or null) to a `Select-Object` on Win32_Process. */
export const STARTED_MS_PROPERTY =
  "@{n='StartedMs';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }}}";

/**
 * Every process that `rootPid` started, directly or through others; the root is not included.
 *
 * Windows keeps a dead parent's id on its children and gives ids out again. So a process that
 * started before its supposed parent is a stranger, and reused ids can even make a loop. A process
 * with no known start time is left out, because callers stop what this returns.
 */
export function descendantsOf(rows, rootPid) {
  const childrenByParent = new Map();
  for (const row of rows) {
    const siblings = childrenByParent.get(row.ParentProcessId) ?? [];
    siblings.push(row);
    childrenByParent.set(row.ParentProcessId, siblings);
  }
  const root = rows.find((row) => row.ProcessId === rootPid);
  if (root === undefined) return [];
  const visited = new Set([rootPid]);
  const found = [];
  const queue = [root];
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const child of childrenByParent.get(parent.ProcessId) ?? []) {
      if (visited.has(child.ProcessId) || !startedAtOrAfter(child, parent)) continue;
      visited.add(child.ProcessId);
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

function startedAtOrAfter(child, parent) {
  return (
    typeof child.StartedMs === "number" &&
    typeof parent.StartedMs === "number" &&
    child.StartedMs >= parent.StartedMs
  );
}
