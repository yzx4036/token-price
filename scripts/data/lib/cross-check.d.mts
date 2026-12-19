export interface CrossCheckRecord {
  sourceModelId: string;
  names: string[];
  input: number;
  output: number;
  cacheRead: number | null;
  contextTokens: number | null;
}

export interface CrossCheckDiff {
  id: string;
  provider: string;
  model: string;
  field: 'input' | 'output' | 'cacheRead';
  local: number;
  localCurrency: string;
  localRaw: number | null;
  remote: number;
  diffPercent: number;
  sourceModelId: string;
}

export interface CrossCheckSourceResult {
  id: string;
  label: string;
  url: string;
  cacheFile: string;
  fetched: boolean;
  records: number;
  matched: number;
  unmatched: Array<{ id: string; provider: string; model: string }>;
  ambiguous: Array<{ id: string; model: string; sourceModelId: string[] }>;
  diffs: CrossCheckDiff[];
}

export interface CrossCheckResult {
  ok: true;
  readOnly: true;
  entriesFile: string;
  officialEntries: number;
  multiTier: Array<{ id: string; model: string }>;
  fxRate: number | null;
  thresholdPercent: number;
  sources: CrossCheckSourceResult[];
}

export const CROSS_CHECK_SOURCES: ReadonlyArray<{ id: string; label: string; url: string; cacheFile: string }>;
export const CROSS_CHECK_THRESHOLD: number;
export const DEFAULT_CROSS_CHECK_TIMEOUT_MS: number;

export function parseOpenRouterModels(payload: unknown): CrossCheckRecord[];
export function parseLitellmPrices(payload: unknown): CrossCheckRecord[];
export function indexRecords(records: CrossCheckRecord[]): Map<string, CrossCheckRecord[]>;

export function runCrossCheckCommand(options?: {
  entriesFile?: string;
  entries?: unknown[] | null;
  fetchSources?: boolean;
  sourceFiles?: Record<string, string>;
  timeoutMs?: number;
  fx?: { rate: number } | null;
  fetchJsonFn?: (url: string, options?: { timeoutMs?: number }) => Promise<unknown>;
}): Promise<CrossCheckResult>;

export function formatCrossCheckReport(result: CrossCheckResult): string;
