export interface ExplorerOptions {
  startUrl: string;
  outputDir?: string;
  maxPages?: number;
  maxDepth?: number;
  headless: boolean;
  loginWait: boolean;
  allowedHosts?: string[];
  navigationTimeoutMs: number;
  stableWaitMs: number;
}

export interface QueueItem {
  url: string;
  depth: number;
  sourceUrl?: string;
}

export interface InteractionSummary {
  clickedLabels: string[];
  openedDetails: number;
}

export interface LoginHandlingResult {
  detected: boolean;
  waited: boolean;
}

export interface ReportEntry {
  id: number;
  requestedUrl: string;
  finalUrl?: string;
  normalizedFinalUrl?: string;
  title?: string;
  depth: number;
  sourceUrl?: string;
  status: "captured" | "failed" | "skipped";
  httpStatus?: number | null;
  screenshotPath?: string;
  discoveredLinks: number;
  enqueuedLinks: number;
  loginDetected: boolean;
  loginWaited: boolean;
  interactionLabels: string[];
  openedDetails: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  error?: string;
}

export interface RunReport {
  startUrl: string;
  startedAt: string;
  finishedAt?: string;
  outputDir: string;
  allowedHosts: string[];
  options: {
    maxPages?: number;
    maxDepth?: number;
    headless: boolean;
    loginWait: boolean;
    navigationTimeoutMs: number;
    stableWaitMs: number;
  };
  summary: {
    visited: number;
    captured: number;
    failed: number;
    skipped: number;
    queuedRemaining: number;
  };
  entries: ReportEntry[];
}
