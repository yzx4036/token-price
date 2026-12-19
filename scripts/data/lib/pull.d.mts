export interface PullStats {
  providers: number;
  models: number;
}

export interface PullPerProvider {
  providerId: string;
  aggregateProvider: string;
  selected: number;
  missing: boolean;
}

export interface PullResult {
  stats: PullStats;
  fetchedAt: string;
  source: 'network' | 'cache';
  aggregateCount: number;
  perProvider: PullPerProvider[];
  cachePath: string;
  aggregatePath: string;
}

export const AGGREGATE_SOURCE: string;
export const AGGREGATE_SOURCE_URL: string;
export const AGGREGATE_SOURCE_HOMEPAGE: string;
export const DEFAULT_PULL_TIMEOUT_MS: number;
export const AGGREGATE_LIMITS: Record<string, number>;

export function snapshotStats(payload: unknown): PullStats;

export function downloadModelsDev(options?: {
  timeoutMs?: number;
}): Promise<{ payload: unknown; stats: PullStats }>;

export function buildAggregateEntries(
  payload: unknown,
  providers: unknown[],
  fetchedAt: string,
): { entries: unknown[]; perProvider: PullPerProvider[] };

export function runPullCommand(options?: {
  now?: Date;
  timeoutMs?: number;
  cacheFile?: string | null;
  aggregateFile?: string;
}): Promise<PullResult>;
