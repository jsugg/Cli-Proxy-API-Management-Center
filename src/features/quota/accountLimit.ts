/**
 * What a quota reading says about the whole account, for screens that show account status.
 * React-free. The hub's own state can lag: it forgets cooldowns on restart, and it reports a
 * seat as blocked when only one of its model groups is spent.
 */

import { resolveAuthProvider } from '@/utils/quota';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type {
  AntigravityQuotaState,
  AuthFileItem,
  ClaudeQuotaState,
  CodexQuotaState,
} from '@/types';

export interface AccountLimit {
  scope: 'account' | 'some_models';
  /** Epoch ms when it lifts, if the provider said so. */
  availableAt: number | null;
}

/** Limits that stop every model of the account; all others cover some models only. */
const ACCOUNT_WINDOWS = {
  claude: new Set(['five-hour', 'seven-day']),
  codex: new Set(['five-hour', 'weekly', 'monthly']),
} as const;

const latest = (times: readonly number[]) => Math.max(...times);

/** Null when the reading shows no spent limit, or there is no reading to go by. */
export function limitFromReading(
  provider: string,
  quota: unknown,
  nowMs: number
): AccountLimit | null {
  if (provider === 'claude' || provider === 'codex') {
    const state = quota as ClaudeQuotaState | CodexQuotaState | undefined;
    if (!state?.observedAt) return null;
    const spent = (state.windows ?? []).filter(
      (window) =>
        typeof window.usedPercent === 'number' &&
        window.usedPercent >= 100 &&
        typeof window.resetAtMs === 'number' &&
        window.resetAtMs > nowMs
    );
    const paidOverflow =
      provider === 'claude'
        ? (state as ClaudeQuotaState).extraUsage?.isEnabled === true &&
          (state as ClaudeQuotaState).extraUsage?.spendLimitReached !== true
        : (state as CodexQuotaState).creditsUnlimited === true;
    if (spent.length === 0 || paidOverflow) return null;
    const resets = (windows: typeof spent) => windows.map((window) => window.resetAtMs as number);
    const account = spent.filter((window) => ACCOUNT_WINDOWS[provider].has(window.id));
    return account.length > 0
      ? { scope: 'account', availableAt: latest(resets(account)) }
      : { scope: 'some_models', availableAt: Math.min(...resets(spent)) };
  }

  if (provider === 'antigravity') {
    const state = quota as AntigravityQuotaState | undefined;
    if (!state?.observedAt || !state.groups?.length) return null;
    // Each group renews once all of its spent windows have.
    const spent = state.groups.flatMap((group) => {
      const resets = group.buckets.flatMap((bucket) =>
        bucket.remainingFraction <= 0 &&
        typeof bucket.resetAtMs === 'number' &&
        bucket.resetAtMs > nowMs
          ? [bucket.resetAtMs]
          : []
      );
      return resets.length ? [latest(resets)] : [];
    });
    if (spent.length === 0) return null;
    return {
      scope: spent.length === state.groups.length ? 'account' : 'some_models',
      availableAt: Math.min(...spent),
    };
  }
  return null;
}

export interface QuotaReadings {
  claudeQuota: Record<string, ClaudeQuotaState>;
  codexQuota: Record<string, CodexQuotaState>;
  antigravityQuota: Record<string, AntigravityQuotaState>;
}

export function readingFor(
  file: AuthFileItem,
  readings: QuotaReadings,
  nowMs: number
): AccountLimit | null {
  const provider = resolveAuthProvider(file);
  const states =
    provider === 'claude'
      ? readings.claudeQuota
      : provider === 'codex'
        ? readings.codexQuota
        : provider === 'antigravity'
          ? readings.antigravityQuota
          : undefined;
  return states ? limitFromReading(provider, states[getQuotaCacheKey(file)], nowMs) : null;
}
