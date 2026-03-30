import { writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { chromium, type BrowserContext, type Page } from "playwright";

import { Logger } from "./logger.js";
import type {
  ExplorerOptions,
  InteractionSummary,
  LoginHandlingResult,
  QueueItem,
  ReportEntry,
  RunReport
} from "./types.js";
import {
  buildDefaultOutputDir,
  ensureDir,
  makeScreenshotFileName,
  normalizeUrl,
  shouldCrawlUrl,
  summarizeError,
  toRelativeOutputPath,
  uniqueHosts
} from "./utils.js";

const LOGIN_TEXT_PATTERN =
  /\b(log in|login|sign in|signin|authenticate|authentication|账户登录|登录|登入|sign on|single sign-on|sso)\b/i;

interface VisitPageResult {
  entry: ReportEntry;
  discoveredUrls: string[];
}

export async function runExplorer(options: ExplorerOptions): Promise<RunReport> {
  const normalizedStartUrl = normalizeUrl(options.startUrl);

  if (!normalizedStartUrl) {
    throw new Error("The provided URL is not a valid HTTP or HTTPS address.");
  }

  const startHost = new URL(normalizedStartUrl).hostname.toLowerCase();
  const allowedHosts = uniqueHosts(options.allowedHosts?.length ? options.allowedHosts : [startHost]);
  const outputDir = path.resolve(options.outputDir ?? buildDefaultOutputDir(normalizedStartUrl));
  const screenshotsDir = path.join(outputDir, "screenshots");
  const reportPath = path.join(outputDir, "report.json");
  const logPath = path.join(outputDir, "run.log");

  await ensureDir(screenshotsDir);

  const logger = new Logger(logPath);
  const allowedHostSet = new Set(allowedHosts);
  const report: RunReport = {
    startUrl: normalizedStartUrl,
    startedAt: new Date().toISOString(),
    outputDir,
    allowedHosts,
    options: {
      maxPages: options.maxPages,
      maxDepth: options.maxDepth,
      headless: options.headless,
      loginWait: options.loginWait,
      navigationTimeoutMs: options.navigationTimeoutMs,
      stableWaitMs: options.stableWaitMs
    },
    summary: {
      visited: 0,
      captured: 0,
      failed: 0,
      skipped: 0,
      queuedRemaining: 0
    },
    entries: []
  };

  const queue: QueueItem[] = [{ url: normalizedStartUrl, depth: 0 }];
  const seen = new Set<string>([normalizedStartUrl]);
  let visitId = 1;
  let screenshotIndex = 1;
  let shuttingDown = false;

  const persistReport = async (): Promise<void> => {
    report.summary.queuedRemaining = queue.length;
    await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  };

  const browser = await chromium.launch({
    headless: options.headless,
    slowMo: options.headless ? 0 : 50
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true
  });

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    logger.warn(`Received ${reason}. Writing partial report and closing browser.`);
    report.finishedAt = new Date().toISOString();
    await persistReport();
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await logger.close();
  };

  const handleSignal = (signal: NodeJS.Signals): void => {
    void shutdown(signal).finally(() => {
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  };

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  try {
    logger.info(`Starting crawl from ${normalizedStartUrl}`);
    logger.info(`Output directory: ${outputDir}`);
    logger.info(`Allowed hosts: ${allowedHosts.join(", ")}`);

    while (queue.length > 0) {
      if (options.maxPages !== undefined && report.summary.visited >= options.maxPages) {
        logger.warn(`Reached max page limit (${options.maxPages}).`);
        break;
      }

      const item = queue.shift();

      if (!item) {
        break;
      }

      if (options.maxDepth !== undefined && item.depth > options.maxDepth) {
        report.summary.skipped += 1;
        continue;
      }

      report.summary.visited += 1;
      logger.info(`Visiting [depth=${item.depth}] ${item.url}`);

      const { entry, discoveredUrls } = await visitPage({
        context,
        item,
        screenshotsDir,
        outputDir,
        logger,
        options,
        visitId,
        screenshotIndex
      });

      report.entries.push(entry);
      visitId += 1;

      if (entry.status === "captured") {
        report.summary.captured += 1;
        screenshotIndex += 1;
      } else if (entry.status === "failed") {
        report.summary.failed += 1;
      } else {
        report.summary.skipped += 1;
      }

      if (entry.normalizedFinalUrl) {
        seen.add(entry.normalizedFinalUrl);
      }

      const nextDepth = item.depth + 1;

      if (
        entry.status === "captured" &&
        (options.maxDepth === undefined || nextDepth <= options.maxDepth) &&
        entry.finalUrl
      ) {
        let enqueuedCount = 0;

        for (const discoveredUrl of discoveredUrls) {
          const normalized = normalizeUrl(discoveredUrl);

          if (!normalized || seen.has(normalized) || !shouldCrawlUrl(normalized, allowedHostSet)) {
            continue;
          }

          seen.add(normalized);
          queue.push({
            url: normalized,
            depth: nextDepth,
            sourceUrl: entry.finalUrl
          });
          enqueuedCount += 1;
        }

        entry.enqueuedLinks = enqueuedCount;
      }

      await persistReport();
    }

    report.finishedAt = new Date().toISOString();
    await persistReport();
    logger.info(
      `Finished. Visited=${report.summary.visited}, captured=${report.summary.captured}, failed=${report.summary.failed}, skipped=${report.summary.skipped}`
    );

    return report;
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await logger.close();
  }
}

async function visitPage({
  context,
  item,
  screenshotsDir,
  outputDir,
  logger,
  options,
  visitId,
  screenshotIndex
}: {
  context: BrowserContext;
  item: QueueItem;
  screenshotsDir: string;
  outputDir: string;
  logger: Logger;
  options: ExplorerOptions;
  visitId: number;
  screenshotIndex: number;
}): Promise<VisitPageResult> {
  const page = await context.newPage();
  const startedAt = new Date();
  let discoveredUrls: string[] = [];

  const entry: ReportEntry = {
    id: visitId,
    requestedUrl: item.url,
    depth: item.depth,
    sourceUrl: item.sourceUrl,
    status: "failed",
    discoveredLinks: 0,
    enqueuedLinks: 0,
    loginDetected: false,
    loginWaited: false,
    interactionLabels: [],
    openedDetails: 0,
    startedAt: startedAt.toISOString(),
    finishedAt: startedAt.toISOString(),
    durationMs: 0
  };

  try {
    page.setDefaultNavigationTimeout(options.navigationTimeoutMs);
    page.setDefaultTimeout(options.navigationTimeoutMs);

    const response = await page.goto(item.url, {
      waitUntil: "domcontentloaded",
      timeout: options.navigationTimeoutMs
    });

    entry.httpStatus = response?.status() ?? null;

    await waitForPageStable(page, options.stableWaitMs);

    const loginResult = await maybePauseForLogin(page, options, logger);
    entry.loginDetected = loginResult.detected;
    entry.loginWaited = loginResult.waited;

    if (loginResult.waited) {
      await waitForPageStable(page, options.stableWaitMs);
    }

    const interactionSummary = await runAutoInteractions(page);
    entry.interactionLabels = interactionSummary.clickedLabels;
    entry.openedDetails = interactionSummary.openedDetails;

    if (interactionSummary.clickedLabels.length > 0 || interactionSummary.openedDetails > 0) {
      logger.info(
        `Applied interactions on ${item.url}: clicked=${interactionSummary.clickedLabels.length}, details=${interactionSummary.openedDetails}`
      );
      await page.waitForTimeout(500);
    }

    await autoScroll(page);
    await waitForPageStable(page, Math.min(options.stableWaitMs, 750));

    entry.finalUrl = page.url();
    entry.normalizedFinalUrl = normalizeUrl(entry.finalUrl) ?? entry.finalUrl;
    entry.title = await page.title();

    const screenshotPath = path.join(
      screenshotsDir,
      makeScreenshotFileName(screenshotIndex, entry.title, entry.finalUrl)
    );

    await page.screenshot({
      path: screenshotPath,
      fullPage: true,
      animations: "disabled"
    });

    entry.screenshotPath = toRelativeOutputPath(outputDir, screenshotPath);

    discoveredUrls = await collectLinks(page, entry.finalUrl);
    entry.discoveredLinks = discoveredUrls.length;
    entry.status = "captured";

    return { entry, discoveredUrls };
  } catch (error) {
    entry.error = summarizeError(error);
    logger.error(`Failed visiting ${item.url}: ${entry.error}`);
    return { entry, discoveredUrls };
  } finally {
    entry.finishedAt = new Date().toISOString();
    entry.durationMs = new Date(entry.finishedAt).getTime() - startedAt.getTime();
    await page.close().catch(() => undefined);
  }
}

async function waitForPageStable(page: Page, extraWaitMs: number): Promise<void> {
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);

  if (extraWaitMs > 0) {
    await page.waitForTimeout(extraWaitMs);
  }
}

async function maybePauseForLogin(page: Page, options: ExplorerOptions, logger: Logger): Promise<LoginHandlingResult> {
  const detection = await page.evaluate((loginPatternSource) => {
    const loginPattern = new RegExp(loginPatternSource, "i");
    const bodyText = document.body?.innerText?.replace(/\s+/g, " ").trim().slice(0, 2000) ?? "";
    const urlText = window.location.href;
    const hasVisiblePasswordField = Array.from(document.querySelectorAll("input[type='password']")).some((input) => {
      if (!(input instanceof HTMLElement)) {
        return false;
      }

      const style = window.getComputedStyle(input);
      const rect = input.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
    });

    return {
      hasVisiblePasswordField,
      matchesLoginText: loginPattern.test(bodyText) || loginPattern.test(urlText)
    };
  }, LOGIN_TEXT_PATTERN.source);

  const detected = detection.hasVisiblePasswordField && detection.matchesLoginText;

  if (!detected) {
    return { detected: false, waited: false };
  }

  logger.warn(`Possible login screen detected on ${page.url()}`);

  if (!options.loginWait || !input.isTTY || options.headless) {
    logger.warn("Login wait is disabled, the terminal is not interactive, or the browser is headless. Continuing without waiting.");
    return { detected: true, waited: false };
  }

  const rl = readline.createInterface({ input, output });

  try {
    const answer = await rl.question(
      "Detected a login page. Complete login in the opened browser, then press Enter to continue. Type 'skip' to continue without waiting: "
    );

    if (answer.trim().toLowerCase() === "skip") {
      logger.warn("Login wait skipped by user input.");
      return { detected: true, waited: false };
    }

    logger.info("Continuing after manual login.");
    return { detected: true, waited: true };
  } finally {
    rl.close();
  }
}

async function runAutoInteractions(page: Page): Promise<InteractionSummary> {
  const result = await page.evaluate(() => {
    const clickedLabels: string[] = [];
    const clickedKeys = new Set<string>();
    const acceptWords = [
      "accept",
      "accept all",
      "agree",
      "allow all",
      "allow cookies",
      "i agree",
      "同意",
      "接受",
      "允许",
      "接受全部",
      "允许全部"
    ];
    const expandWords = [
      "show more",
      "read more",
      "view more",
      "see more",
      "expand",
      "展开",
      "更多",
      "显示更多",
      "查看全部"
    ];
    const menuWords = ["menu", "navigation", "nav", "菜单", "目录"];
    const dangerWords = [
      "delete",
      "remove",
      "buy",
      "purchase",
      "checkout",
      "pay",
      "submit",
      "send",
      "logout",
      "sign out",
      "log out",
      "unsubscribe"
    ];

    const isVisible = (element: Element): boolean => {
      if (!(element instanceof HTMLElement)) {
        return false;
      }

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };

    const getElementText = (element: Element): string => {
      if (element instanceof HTMLInputElement) {
        return [element.value, element.getAttribute("aria-label"), element.getAttribute("title")]
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      }

      if (element instanceof HTMLElement) {
        return [
          element.innerText,
          element.getAttribute("aria-label"),
          element.getAttribute("title")
        ]
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      }

      return "";
    };

    const canClick = (element: Element): element is HTMLElement => {
      return (
        element instanceof HTMLElement &&
        !element.hasAttribute("disabled") &&
        element.getAttribute("aria-disabled") !== "true" &&
        isVisible(element)
      );
    };

    const clickMatching = (matcher: (text: string, element: HTMLElement) => boolean, limit: number): void => {
      const elements = Array.from(
        document.querySelectorAll("button, [role='button'], summary, input[type='button'], input[type='submit'], [aria-expanded]")
      );

      for (const element of elements) {
        if (clickedLabels.length >= limit) {
          return;
        }

        if (!canClick(element)) {
          continue;
        }

        const text = getElementText(element).toLowerCase();

        if (!text) {
          continue;
        }

        if (dangerWords.some((word) => text.includes(word))) {
          continue;
        }

        const dedupeKey = `${element.tagName}:${text}`;

        if (clickedKeys.has(dedupeKey) || !matcher(text, element)) {
          continue;
        }

        clickedKeys.add(dedupeKey);
        element.click();
        clickedLabels.push(text.slice(0, 80));
      }
    };

    let openedDetails = 0;

    for (const detail of Array.from(document.querySelectorAll("details"))) {
      if (detail instanceof HTMLDetailsElement && !detail.open && openedDetails < 10) {
        detail.open = true;
        openedDetails += 1;
      }
    }

    clickMatching((text) => acceptWords.some((word) => text.includes(word)), 3);
    clickMatching((text, element) => {
      const ariaExpanded = element.getAttribute("aria-expanded");
      return ariaExpanded === "false" || expandWords.some((word) => text.includes(word));
    }, 8);
    clickMatching((text) => menuWords.some((word) => text.includes(word)), 12);

    return { clickedLabels, openedDetails };
  });

  return {
    clickedLabels: result.clickedLabels,
    openedDetails: result.openedDetails
  };
}

async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const root = document.scrollingElement || document.documentElement;
    const maxScroll = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
    const step = Math.max(window.innerHeight * 0.9, 500);
    let current = 0;

    while (current + window.innerHeight < maxScroll) {
      current = Math.min(current + step, maxScroll);
      window.scrollTo(0, current);
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }

    window.scrollTo(0, 0);
    await new Promise((resolve) => window.setTimeout(resolve, 200));
  });
}

async function collectLinks(page: Page, baseUrl: string): Promise<string[]> {
  return page.evaluate((resolvedBaseUrl) => {
    const urls = new Set<string>();
    const anchors = Array.from(document.querySelectorAll("a[href]"));

    for (const anchor of anchors) {
      const rawHref = anchor.getAttribute("href");

      if (!rawHref) {
        continue;
      }

      try {
        const url = new URL(rawHref, resolvedBaseUrl);

        if (!["http:", "https:"].includes(url.protocol)) {
          continue;
        }

        urls.add(url.toString());
      } catch {
        continue;
      }
    }

    return Array.from(urls);
  }, baseUrl);
}
