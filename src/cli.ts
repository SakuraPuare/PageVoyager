#!/usr/bin/env node

import path from "node:path";

import { runExplorer } from "./explorer.js";
import type { ExplorerOptions } from "./types.js";
import { buildDefaultOutputDir } from "./utils.js";

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const report = await runExplorer(options);

  console.log("");
  console.log("Run completed.");
  console.log(`Output: ${report.outputDir}`);
  console.log(`Visited: ${report.summary.visited}`);
  console.log(`Captured: ${report.summary.captured}`);
  console.log(`Failed: ${report.summary.failed}`);
  console.log(`Queued remaining: ${report.summary.queuedRemaining}`);
}

function parseArguments(argv: string[]): ExplorerOptions {
  const values: Partial<ExplorerOptions> = {
    headless: false,
    loginWait: true,
    navigationTimeoutMs: 30_000,
    stableWaitMs: 1_200
  };

  for (let index = 0; index < argv.length; index += 1) {
    const rawArgument = argv[index];
    const [flag, inlineValue] = rawArgument.includes("=") ? rawArgument.split(/=(.*)/s, 2) : [rawArgument, undefined];
    const nextValue = (): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }

      const candidate = argv[index + 1];

      if (!candidate || candidate.startsWith("-")) {
        throw new Error(`Missing value for ${flag}`);
      }

      index += 1;
      return candidate;
    };

    switch (flag) {
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      case "--url":
      case "-u":
        values.startUrl = nextValue();
        break;
      case "--output":
      case "-o":
        values.outputDir = path.resolve(nextValue());
        break;
      case "--max-pages":
        values.maxPages = parsePositiveInteger("--max-pages", nextValue());
        break;
      case "--max-depth":
        values.maxDepth = parseNonNegativeInteger("--max-depth", nextValue());
        break;
      case "--allowed-hosts":
        values.allowedHosts = nextValue()
          .split(",")
          .map((host) => host.trim())
          .filter(Boolean);
        break;
      case "--headless":
        values.headless = true;
        break;
      case "--headed":
        values.headless = false;
        break;
      case "--login-wait":
        values.loginWait = true;
        break;
      case "--no-login-wait":
        values.loginWait = false;
        break;
      case "--navigation-timeout":
        values.navigationTimeoutMs = parsePositiveInteger("--navigation-timeout", nextValue());
        break;
      case "--stable-wait":
        values.stableWaitMs = parseNonNegativeInteger("--stable-wait", nextValue());
        break;
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }

  if (!values.startUrl) {
    printHelp();
    throw new Error("Missing required argument: --url");
  }

  const normalized = new URL(values.startUrl);

  if (!["http:", "https:"].includes(normalized.protocol)) {
    throw new Error("The start URL must use http or https.");
  }

  values.outputDir ??= buildDefaultOutputDir(normalized.toString());
  values.allowedHosts ??= [normalized.hostname.toLowerCase()];

  return values as ExplorerOptions;
}

function parsePositiveInteger(flag: string, rawValue: string): number {
  const parsed = Number(rawValue);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer.`);
  }

  return parsed;
}

function parseNonNegativeInteger(flag: string, rawValue: string): number {
  const parsed = Number(rawValue);

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${flag} must be a non-negative integer.`);
  }

  return parsed;
}

function printHelp(): void {
  console.log(`Usage:
  npm run dev -- --url https://example.com
  npm run build && node dist/cli.js --url https://example.com

Options:
  --url, -u                 Start URL to explore (required)
  --output, -o              Output directory
  --max-pages               Stop after capturing this many pages
  --max-depth               Stop after exploring this depth
  --allowed-hosts           Comma-separated host whitelist
  --headless                Run browser in headless mode
  --headed                  Force visible browser mode (default)
  --login-wait              Pause for manual login when a login page is detected
  --no-login-wait           Do not pause for login
  --navigation-timeout      Navigation timeout in milliseconds
  --stable-wait             Extra wait after each navigation in milliseconds
  --help, -h                Show this help
`);
}

main().catch((error) => {
  console.error(`Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
