import type { CheckCacheKey } from '../cache/CheckCacheKey';
import type { CheckResult } from './CheckResult';
import type { RiskTier } from './enums';

/**
 * Every duration carries a `Seconds` suffix. JavaScript has no `Duration` type, so a bare
 * `highTtl: number` is ambiguous between seconds and milliseconds and a 1000x TTL bug is both
 * silent and expensive. The suffix is worth breaking literal name parity with the other SDKs.
 */
export interface CachePolicy {
  readonly enabled: boolean;
  readonly highTtlSeconds: number;
  readonly elevatedTtlSeconds: number;
  readonly cautionTtlSeconds: number;
  readonly noneTtlSeconds: number;
  /**
   * The cap on stored entries, enforced on every write and by `prune()`.
   *
   * It defaults to 5000, the same number the Flutter SDK uses. It used to be absent by default,
   * which meant unbounded: an encrypted database on a user's phone gaining a row for every
   * identifier ever checked and never losing one, for as long as the app stayed installed. A
   * thirty-day HIGH TTL means expiry alone does not bound it either.
   *
   * Eviction drops the entries CLOSEST TO EXPIRY first, because those have the least value left:
   * a one-hour NONE verdict goes before a thirty-day HIGH one, which is also the more expensive
   * of the two to have to buy again. It is deliberately not least-recently-used — LRU needs a
   * write on every cache hit, which turns the cheap path into the expensive one.
   *
   * `undefined` still means unbounded, but `create()` cannot get you there: an override of
   * `undefined` is treated as "not overridden". Writing the policy object out by hand and
   * omitting the field is the only way to ask for an unbounded cache, which is intentional.
   */
  readonly maxEntries?: number;
  /**
   * How long a transaction record — the answer that was shown for one of your transactions — is
   * kept. Zero or less stores none at all.
   *
   * A separate knob from the TTLs above because it answers a different question. A TTL asks "is this
   * verdict still worth trusting?", and an hour is right for a clean one. A retention asks "can the
   * user still see what they were told before they sent the money?", and that does not decay: the
   * record is a fact about the past, so the only thing that should end it is the host's own
   * data-minimisation policy.
   *
   * 90 days matches how far back a transaction list is usually browsed. Raise it if your history
   * screen goes back further — and raise `maxEntries` with it, since records are counted by the same
   * cap as cache entries.
   *
   */
  readonly transactionCheckRetentionSeconds: number;
  /**
   * The longest a QRIS result is kept, whatever its tier. Anything above 24 hours, and `undefined`,
   * counts as 24 hours: a host may shorten this, never lengthen it.
   *
   * Tracive's partner terms keep a QRIS result on a device for at most a day, so that a report
   * withdrawn after the merchant's appeal, or a new reply from the owner, reaches the app within
   * that day. Without the cap a HIGH QRIS would be served for `highTtlSeconds`, thirty days by
   * default.
   */
  readonly qrisMaxTtlSeconds?: number;
}

const QRIS_TTL_LIMIT_SECONDS = 86_400;

const DEFAULT_POLICY: CachePolicy = {
  enabled: true,
  highTtlSeconds: 2_592_000,
  elevatedTtlSeconds: 604_800,
  cautionTtlSeconds: 86_400,
  noneTtlSeconds: 3_600,
  maxEntries: 5_000,
  transactionCheckRetentionSeconds: 7_776_000,
  qrisMaxTtlSeconds: QRIS_TTL_LIMIT_SECONDS,
};

const DISABLED_POLICY: CachePolicy = { ...DEFAULT_POLICY, enabled: false };

function ttlSecondsFor(policy: CachePolicy, tier: RiskTier): number {
  switch (tier) {
    case 'HIGH':
      return policy.highTtlSeconds;
    case 'ELEVATED':
      return policy.elevatedTtlSeconds;
    case 'CAUTION':
      return policy.cautionTtlSeconds;
    case 'NONE':
      return policy.noneTtlSeconds;
  }
}

/**
 * The tier ladder, capped at `qrisMaxTtlSeconds` (never above 24 hours) when `key` came from a
 * QRIS — a response cannot override it. Without `key` a QRIS result is not capped, so a store
 * passes the key it reads or writes. A negative configured TTL clamps to zero: "immediately stale"
 * is the only safe reading of a nonsense value, and the alternative arithmetic would make the entry
 * eternally fresh.
 */
function effectiveTtlSeconds(
  policy: CachePolicy,
  result: CheckResult,
  key?: CheckCacheKey,
): number {
  const tierTtl = ttlSecondsFor(policy, result.riskTier);
  if (key?.isQris !== true) return Math.max(0, tierTtl);
  const cap = Math.min(policy.qrisMaxTtlSeconds ?? QRIS_TTL_LIMIT_SECONDS, QRIS_TTL_LIMIT_SECONDS);
  return Math.max(0, Math.min(tierTtl, cap));
}

function isFresh(
  policy: CachePolicy,
  result: CheckResult,
  nowMs: number,
  key?: CheckCacheKey,
): boolean {
  const ttlSeconds = effectiveTtlSeconds(policy, result, key);
  if (ttlSeconds <= 0) return false;
  return nowMs < result.fetchedAt.getTime() + ttlSeconds * 1000;
}

function create(overrides?: Partial<CachePolicy>): CachePolicy {
  if (overrides === undefined) return DEFAULT_POLICY;
  const merged: Record<string, unknown> = { ...DEFAULT_POLICY };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as unknown as CachePolicy;
}

export const CachePolicy: {
  readonly default: CachePolicy;
  readonly disabled: CachePolicy;
  create(overrides?: Partial<CachePolicy>): CachePolicy;
  ttlSecondsFor(policy: CachePolicy, tier: RiskTier): number;
  effectiveTtlSeconds(policy: CachePolicy, result: CheckResult, key?: CheckCacheKey): number;
  isFresh(policy: CachePolicy, result: CheckResult, nowMs: number, key?: CheckCacheKey): boolean;
} = {
  default: DEFAULT_POLICY,
  disabled: DISABLED_POLICY,
  create,
  ttlSecondsFor,
  effectiveTtlSeconds,
  isFresh,
};
