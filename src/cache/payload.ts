import type { Billing } from '../model/Billing';
import { CachePolicy } from '../model/CachePolicy';
import type { CheckResult } from '../model/CheckResult';
import { isRiskTier } from '../model/enums';
import { decodeQrisDetails, type QrisDetails } from '../model/QrisDetails';
import { decodeRightOfReply, type RightOfReply } from '../model/RightOfReply';
import { toYearMonth } from '../model/yearMonth';
import { CheckCacheError } from './CheckCacheError';
import type { CheckCacheKey } from './CheckCacheKey';

/**
 * The persisted projection of a result. Instants become epoch milliseconds, because a JSON date
 * string reintroduces a parsing question that a number does not have. Report months are already
 * plain `"YYYY-MM"` strings and are stored as such.
 */
interface StoredResult {
  found: boolean;
  riskTier: string;
  reportTotal: number;
  credibleReports: number;
  ambiguousReports: number;
  firstReportOn?: string;
  lastReportOn?: string;
  /** Written by builds that modelled report months as instants; read, never written. */
  firstReportOnMs?: number;
  lastReportOnMs?: number;
  fraudAmount: Record<string, number>;
  tags: string[];
  relatedScammerCount: number;
  /** Absent from rows written before 0.3.0, which still decode. */
  qris?: QrisDetails;
  rightOfReply?: RightOfReply;
  disclaimer?: string;
  fetchedAtMs: number;
}

export function encodeCacheableResult(result: CheckResult): string {
  const stored: StoredResult = {
    found: result.found,
    riskTier: result.riskTier,
    reportTotal: result.reportTotal,
    credibleReports: result.credibleReports,
    ambiguousReports: result.ambiguousReports,
    ...(result.firstReportOn !== undefined ? { firstReportOn: result.firstReportOn } : {}),
    ...(result.lastReportOn !== undefined ? { lastReportOn: result.lastReportOn } : {}),
    fraudAmount: { ...result.fraudAmount },
    tags: [...result.tags],
    relatedScammerCount: result.relatedScammerCount,
    ...(result.qris !== undefined ? { qris: { ...result.qris } } : {}),
    ...(result.rightOfReply !== undefined ? { rightOfReply: { ...result.rightOfReply } } : {}),
    ...(result.disclaimer !== undefined ? { disclaimer: result.disclaimer } : {}),
    fetchedAtMs: result.fetchedAt.getTime(),
  };
  return JSON.stringify(stored);
}

function optionalMonth<K extends 'firstReportOn' | 'lastReportOn'>(
  key: K,
  month: unknown,
  legacyMs: unknown,
): Partial<Record<K, string>> {
  // The server's legacy instant was the 15th at 12:00 UTC, so the UTC month is the right one.
  const legacy = typeof legacyMs === 'number' ? new Date(legacyMs) : undefined;
  const value =
    toYearMonth(month) ??
    (legacy !== undefined && !Number.isNaN(legacy.getTime())
      ? toYearMonth(legacy.toISOString())
      : undefined);
  return value !== undefined ? ({ [key]: value } as Partial<Record<K, string>>) : {};
}

export function decodeCacheableResult(json: string): CheckResult {
  let parsed: StoredResult;
  try {
    parsed = JSON.parse(json) as StoredResult;
  } catch (cause) {
    throw new CheckCacheError('payloadUnreadable', 'The cache record is not valid JSON.', cause);
  }
  if (typeof parsed?.found !== 'boolean' || !isRiskTier(parsed.riskTier)) {
    throw new CheckCacheError(
      'payloadUnreadable',
      'The cache record is missing a field this SDK version requires.',
    );
  }
  const qris = decodeQrisDetails(parsed.qris);
  const rightOfReply = decodeRightOfReply(parsed.rightOfReply);
  return {
    found: parsed.found,
    riskTier: parsed.riskTier,
    reportTotal: parsed.reportTotal ?? 0,
    credibleReports: parsed.credibleReports ?? 0,
    ambiguousReports: parsed.ambiguousReports ?? 0,
    ...optionalMonth('firstReportOn', parsed.firstReportOn, parsed.firstReportOnMs),
    ...optionalMonth('lastReportOn', parsed.lastReportOn, parsed.lastReportOnMs),
    fraudAmount: parsed.fraudAmount ?? {},
    tags: parsed.tags ?? [],
    relatedScammerCount: parsed.relatedScammerCount ?? 0,
    ...(qris !== undefined ? { qris } : {}),
    ...(rightOfReply !== undefined ? { rightOfReply } : {}),
    ...(parsed.disclaimer !== undefined ? { disclaimer: parsed.disclaimer } : {}),
    // A replay is always labelled as one, whatever the stored bytes claim.
    origin: 'CACHE',
    fetchedAt: new Date(parsed.fetchedAtMs ?? 0),
  };
}

/** [StoredResult] plus the three fields a record keeps and a cache entry does not. */
interface StoredRecord extends StoredResult {
  checkId?: string;
  billing?: Billing;
  origin?: string;
}

/**
 * A transaction record on its way to disk.
 *
 * Separate from {@link encodeCacheableResult} rather than a flag on it, because the two projections
 * differ in the direction that matters: this one keeps `checkId`, `billing` and the original
 * `origin`, and a single function with a boolean would make the wrong one a typo away.
 */
export function encodeTransactionRecord(result: CheckResult): string {
  const stored: StoredRecord = {
    ...(JSON.parse(encodeCacheableResult(result)) as StoredResult),
    ...(result.checkId !== undefined ? { checkId: result.checkId } : {}),
    ...(result.billing !== undefined ? { billing: result.billing } : {}),
    origin: result.origin,
  };
  return JSON.stringify(stored);
}

/**
 * A transaction record on the way back.
 *
 * The stored `origin` is kept rather than replaced with `'CACHE'`. That is the one difference from
 * {@link decodeCacheableResult} and it is load-bearing: a record made from a live check says a
 * credit was spent on that transfer, and one made from a cache hit says none was.
 */
export function decodeTransactionRecord(json: string): CheckResult {
  const base = decodeCacheableResult(json);
  const parsed = JSON.parse(json) as StoredRecord;
  return {
    ...base,
    ...(typeof parsed.checkId === 'string' ? { checkId: parsed.checkId } : {}),
    ...(parsed.billing !== undefined ? { billing: parsed.billing } : {}),
    origin: parsed.origin === 'SERVER' ? 'SERVER' : 'CACHE',
  };
}

/**
 * The absolute expiry a result should be stored with, in epoch milliseconds.
 *
 * A value already in the past is returned as-is rather than clamped forward: an entry that was
 * born stale must read as stale, not enjoy a moment of validity.
 */
export function expiresAtMsFor(
  policy: CachePolicy,
  result: CheckResult,
  key?: CheckCacheKey,
): number {
  return result.fetchedAt.getTime() + CachePolicy.effectiveTtlSeconds(policy, result, key) * 1000;
}
