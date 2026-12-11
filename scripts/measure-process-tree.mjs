// Prints one JSON line with the memory of a process and all its descendants:
//   node scripts/measure-process-tree.mjs <pid>
// PrivatePageCount is the committed private memory (what the process adds to RAM use);
// WorkingSetSize is what is currently resident. A pid that is not running exits 1.
import { execFileSync } from "node:child_process";

const pid = Number(process.argv[2]);
if (!Number.isInteger(pid) || pid <= 0) {
  console.error("Usage: node scripts/measure-process-tree.mjs <pid>");
  process.exit(1);
}

const script =
  "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,PrivatePageCount,WorkingSetSize) | ConvertTo-Json -Compress";
let raw;
try {
  raw = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
} catch (error) {
  console.error(`Could not read the process list: ${error.message}`);
  process.exit(1);
}

const rows = JSON.parse(raw);
const byId = new Map(rows.map((row) => [row.ProcessId, row]));
if (!byId.has(pid)) {
  console.error(`No process with pid ${pid} is running.`);
  process.exit(1);
}

const childrenByParent = new Map();
for (const row of rows) {
  const siblings = childrenByParent.get(row.ParentProcessId) ?? [];
  siblings.push(row.ProcessId);
  childrenByParent.set(row.ParentProcessId, siblings);
}

const tree = [];
const queue = [pid];
while (queue.length > 0) {
  const current = queue.shift();
  const row = byId.get(current);
  if (row === undefined) continue;
  tree.push(row);
  queue.push(...(childrenByParent.get(current) ?? []));
}

const MB = 1024 * 1024;
const byName = {};
let privateBytes = 0;
let workingSetBytes = 0;
for (const row of tree) {
  privateBytes += row.PrivatePageCount ?? 0;
  workingSetBytes += row.WorkingSetSize ?? 0;
  const entry = byName[row.Name] ?? { count: 0, privateMb: 0 };
  entry.count += 1;
  entry.privateMb += (row.PrivatePageCount ?? 0) / MB;
  byName[row.Name] = entry;
}
for (const entry of Object.values(byName)) entry.privateMb = Math.round(entry.privateMb);

console.log(
  JSON.stringify({
    pid,
    processes: tree.length,
    privateMb: Math.round(privateBytes / MB),
    workingSetMb: Math.round(workingSetBytes / MB),
    byName,
  }),
);
