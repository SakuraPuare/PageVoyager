import { mkdir } from "node:fs/promises";
import path from "node:path";

const BLOCKED_EXTENSIONS = new Set([
  ".7z",
  ".avi",
  ".bmp",
  ".csv",
  ".doc",
  ".docx",
  ".epub",
  ".exe",
  ".gif",
  ".gz",
  ".ico",
  ".iso",
  ".jpeg",
  ".jpg",
  ".js",
  ".json",
  ".m4a",
  ".mov",
  ".mp3",
  ".mp4",
  ".pdf",
  ".pkg",
  ".png",
  ".ppt",
  ".pptx",
  ".rar",
  ".rss",
  ".svg",
  ".tar",
  ".tgz",
  ".txt",
  ".wav",
  ".webm",
  ".webp",
  ".xls",
  ".xlsx",
  ".xml",
  ".zip"
]);

const BLOCKED_PATH_FRAGMENTS = [
  "/logout",
  "/signout",
  "/sign-out",
  "/log-out"
];

export function normalizeUrl(rawUrl: string, baseUrl?: string): string | null {
  try {
    const url = new URL(rawUrl, baseUrl);

    if (!["http:", "https:"].includes(url.protocol)) {
      return null;
    }

    url.hash = "";

    if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) {
      url.port = "";
    }

    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }

    return url.toString();
  } catch {
    return null;
  }
}

export function sanitizeName(value: string, fallback = "page", maxLength = 64): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength);

  return normalized || fallback;
}

export function buildDefaultOutputDir(startUrl: string): string {
  const url = new URL(startUrl);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.resolve(process.cwd(), "runs", `${sanitizeName(url.hostname, "site", 80)}-${timestamp}`);
}

export function makeScreenshotFileName(index: number, title: string | undefined, finalUrl: string): string {
  const url = new URL(finalUrl);
  const titlePart = sanitizeName(title || url.pathname || url.hostname, "page", 72);
  return `${String(index).padStart(4, "0")}-${titlePart}.png`;
}

export function shouldCrawlUrl(candidateUrl: string, allowedHosts: Set<string>): boolean {
  const normalized = normalizeUrl(candidateUrl);

  if (!normalized) {
    return false;
  }

  const url = new URL(normalized);

  if (!allowedHosts.has(url.hostname.toLowerCase())) {
    return false;
  }

  if (BLOCKED_PATH_FRAGMENTS.some((fragment) => url.pathname.toLowerCase().includes(fragment))) {
    return false;
  }

  const extension = path.extname(url.pathname).toLowerCase();

  if (BLOCKED_EXTENSIONS.has(extension)) {
    return false;
  }

  return true;
}

export function summarizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

export async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

export function uniqueHosts(hosts: string[]): string[] {
  return Array.from(new Set(hosts.map((host) => host.trim().toLowerCase()).filter(Boolean)));
}

export function toRelativeOutputPath(outputDir: string, absolutePath: string): string {
  return path.relative(outputDir, absolutePath) || ".";
}
