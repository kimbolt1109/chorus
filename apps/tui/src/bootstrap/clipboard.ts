import { execFile } from "node:child_process";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { systemProgram } from "./systemPrograms.js";

/** What the system clipboard held when the paste key was pressed. */
export type ClipboardContent =
  | { readonly kind: "image"; readonly path: string }
  | { readonly kind: "text"; readonly text: string }
  | null;

export interface CommandResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<CommandResult>;

/** Runs a helper binary and resolves its exit code and stdout bytes; missing binaries resolve 127. */
export function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs = 4_000,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: timeoutMs, windowsHide: true, encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err === null) {
          resolve({ code: 0, stdout: toBuffer(stdout), stderr: "" });
          return;
        }
        const raw =
          typeof err.code === "number" ? err.code : /ENOENT/.test(String(err.code)) ? 127 : 1;
        resolve({ code: raw, stdout: toBuffer(stdout), stderr: String(stderr ?? err.message) });
      },
    );
  });
}

function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value, "utf8");
  return Buffer.alloc(0);
}

export interface ClipboardDeps {
  readonly platform?: NodeJS.Platform;
  readonly run?: CommandRunner;
  /** Where a pasted clipboard image is saved; a fresh temp directory by default. */
  readonly scratchDir?: () => string;
  readonly env?: NodeJS.ProcessEnv;
}

const WINDOWS_SCRIPT = (path: string): string =>
  [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$img = [System.Windows.Forms.Clipboard]::GetImage()",
    "if ($img -ne $null) {",
    `  $img.Save('${path.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    `  Write-Output 'IMAGE'`,
    "} else {",
    "  $text = [System.Windows.Forms.Clipboard]::GetText()",
    "  if ($text -ne '') {",
    "    $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)",
    "    Write-Output ('TEXT ' + [Convert]::ToBase64String($bytes))",
    "  }",
    "}",
  ].join("; ");

function readWindows(
  run: CommandRunner,
  scratchDir: () => string,
  env: NodeJS.ProcessEnv,
): Promise<ClipboardContent> {
  const path = join(scratchDir(), "uriel-clipboard.png");
  return run(
    systemProgram("powershell", env),
    ["-Sta", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT(path)],
    5_000,
  ).then((result) => decodeWindows(result, path));
}

function decodeWindows(result: CommandResult, imagePath: string): ClipboardContent {
  if (result.code !== 0) return null;
  const text = result.stdout.toString("utf8").trim();
  if (text === "IMAGE") return { kind: "image", path: imagePath };
  if (text.startsWith("TEXT ")) {
    try {
      return { kind: "text", text: Buffer.from(text.slice(5).trim(), "base64").toString("utf8") };
    } catch {
      return null;
    }
  }
  return null;
}

async function readMac(run: CommandRunner, scratchDir: () => string): Promise<ClipboardContent> {
  const path = join(scratchDir(), "uriel-clipboard.png");
  const png = await run("pngpaste", [path], 3_000);
  if (png.code === 0 && fileNonEmpty(path)) return { kind: "image", path };
  const text = await run("osascript", ["-e", "the clipboard as text"], 3_000);
  if (text.code === 0) {
    const value = text.stdout.toString("utf8");
    if (value.trim() !== "") return { kind: "text", text: value.replace(/\n$/, "") };
  }
  return null;
}

function fileNonEmpty(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

async function readLinux(run: CommandRunner, scratchDir: () => string): Promise<ClipboardContent> {
  const path = join(scratchDir(), "uriel-clipboard.png");
  for (const [command, args] of [
    ["wl-paste", ["--type", "image/png"]],
    ["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]],
  ] as const) {
    const image = await run(command, args, 3_000);
    if (image.code === 0 && image.stdout.byteLength > 0) {
      try {
        writeFileSync(path, image.stdout);
        return { kind: "image", path };
      } catch {
        return null;
      }
    }
  }
  for (const [command, args] of [
    ["wl-paste", ["--no-newline"]],
    ["xclip", ["-selection", "clipboard", "-o"]],
  ] as const) {
    const text = await run(command, args, 3_000);
    if (text.code === 0 && text.stdout.byteLength > 0) {
      return { kind: "text", text: text.stdout.toString("utf8") };
    }
  }
  return null;
}

/** Reads whatever image or text the system clipboard holds, or null when unavailable. */
export async function readClipboard(deps: ClipboardDeps = {}): Promise<ClipboardContent> {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? runCommand;
  const scratchDir = deps.scratchDir ?? (() => mkdtempSync(join(tmpdir(), "uriel-paste-")));
  try {
    if (platform === "win32") return await readWindows(run, scratchDir, deps.env ?? {});
    if (platform === "darwin") return await readMac(run, scratchDir);
    return await readLinux(run, scratchDir);
  } catch {
    return null;
  }
}
