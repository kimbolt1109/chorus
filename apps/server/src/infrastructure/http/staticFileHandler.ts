import { readFile, realpath, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export type StaticFileServeFn = (
  pathname: string,
  res: ServerResponse,
  method?: "GET" | "HEAD",
) => Promise<boolean>;

export function createStaticFileHandler(staticDir: string): StaticFileServeFn {
  const rootDir = resolve(staticDir);

  return async (
    pathname: string,
    res: ServerResponse,
    method: "GET" | "HEAD" = "GET",
  ): Promise<boolean> => {
    const decoded = decodePathname(pathname);
    if (decoded === null || decoded.includes("\0")) return false;

    const rootReal = await safeRealpath(rootDir);
    if (rootReal === null) return false;

    const trimmed = decoded.replace(/^\/+/, "");
    if (trimmed.length > 0) {
      const candidate = resolveSafePath(rootDir, trimmed);
      if (candidate === null) return false;
      const served = await tryServeFile(candidate, rootReal, pathname, res, method);
      if (served) return true;
    }

    if (shouldFallbackToSpa(decoded)) {
      const indexFile = resolve(rootDir, "index.html");
      return tryServeFile(indexFile, rootReal, "/index.html", res, method);
    }

    return false;
  };
}

function decodePathname(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function resolveSafePath(rootDir: string, relativePath: string): string | null {
  const normalized = relativePath.replaceAll("\\", "/");
  const candidate = resolve(rootDir, normalized);
  const rel = relative(rootDir, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return candidate;
}

function shouldFallbackToSpa(decodedPathname: string): boolean {
  if (decodedPathname === "/") return true;
  if (
    decodedPathname.startsWith("/assets/") ||
    decodedPathname.startsWith("/api/") ||
    decodedPathname.startsWith("/mcp/") ||
    decodedPathname === "/ws"
  ) {
    return false;
  }
  return extname(decodedPathname) === "";
}

async function tryServeFile(
  candidate: string,
  rootReal: string,
  requestPath: string,
  res: ServerResponse,
  method: "GET" | "HEAD",
): Promise<boolean> {
  const targetReal = await safeRealpath(candidate);
  if (targetReal === null) return false;

  const rel = relative(rootReal, targetReal);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;

  let info;
  try {
    info = await stat(targetReal);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;

  const body = await readFile(targetReal);
  const ext = extname(targetReal).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const cacheControl =
    requestPath.startsWith("/assets/") && ext !== ".html"
      ? "public, max-age=31536000, immutable"
      : "no-cache";

  res.writeHead(200, {
    "content-type": contentType,
    "content-length": String(body.byteLength),
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  });
  if (method === "HEAD") {
    res.end();
  } else {
    res.end(body);
  }
  return true;
}

async function safeRealpath(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}
