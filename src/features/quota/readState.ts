/**
 * How the outcome of one quota read becomes card state. A failed read never erases a reading
 * the panel already has: the cause travels in `failure` and the reading keeps its own time.
 */

import type { TFunction } from 'i18next';
import type { AuthFileItem, ClaudeQuotaState, QuotaReadFailure } from '@/types';
import { resolveSignIn } from '@/features/authFiles/availability';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { getQuotaFailure, getStatusFromError } from '@/utils/quota';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type { QuotaAdapter, QuotaCardState, QuotaMapUpdater } from './providers';

/** A stale hub answer is still a usable reading; it carries why the newer read failed. */
export function settledQuotaState(adapter: QuotaAdapter, data: unknown): QuotaCardState {
  const failure = (data as { failure?: QuotaReadFailure } | null)?.failure;
  const state = adapter.buildSuccessState(data);
  return failure ? { ...state, failure } : state;
}

export function failedQuotaState(
  adapter: QuotaAdapter,
  error: unknown,
  t: TFunction
): QuotaCardState {
  const message = error instanceof Error ? error.message : t('common.unknown_error');
  const failure = getQuotaFailure(error);
  const state = adapter.buildErrorState(message, getStatusFromError(error));
  return failure ? { ...state, failure } : state;
}

/** An automatic read that fails leaves the reading in place and says what went wrong. */
export const withBackgroundFailure = (
  previous: QuotaCardState,
  failed: QuotaCardState
): QuotaCardState => (failed.failure ? { ...previous, failure: failed.failure } : previous);

export const isRetryBlocked = (state: QuotaCardState | undefined, nowMs: number): boolean =>
  (state?.failure?.retryAt ?? 0) > nowMs;

/**
 * A reset was spent: forget the reading it made obsolete, and any read already in flight, until
 * a newer one arrives (see `retainReadings`).
 */
export function markResetPending(adapter: QuotaAdapter, file: AuthFileItem): void {
  const store = useQuotaStore.getState();
  const cacheKey = getQuotaCacheKey(file);
  const previous = adapter.storeSelector(store)[cacheKey] as
    (QuotaCardState & Pick<ClaudeQuotaState, 'resetGrants'>) | undefined;
  store.clearQuotaCache([file.name]);
  const setQuota = store[adapter.storeSetter] as unknown as QuotaMapUpdater;
  setQuota((prev) => ({
    ...prev,
    [cacheKey]: {
      ...adapter.buildLoadingState(),
      status: 'idle',
      resetPending: previous?.resetPending ?? { after: previous?.observedAt ?? null },
      ...(previous?.resetGrants === undefined ? {} : { resetGrants: null }),
    },
  }));
}

export interface QuotaView {
  /** The one problem to report; undefined while there is none, or while a reset settles. */
  failure?: QuotaReadFailure;
  signInSince: number | null;
  resetPending: boolean;
  /** A reading to show, current or earlier. */
  hasReading: boolean;
}

/** What an account card has to say, the same on every page that shows one. */
export function quotaView(file: AuthFileItem, quota: QuotaCardState | undefined): QuotaView {
  const signIn = resolveSignIn(file);
  const resetPending = Boolean(quota?.resetPending) && !signIn.required;
  return {
    failure: signIn.required
      ? { kind: 'sign_in_required', retryAt: null }
      : resetPending
        ? undefined
        : quota?.failure,
    signInSince: signIn.since,
    resetPending,
    hasReading: quota?.status === 'success' || Boolean(quota?.observedAt),
  };
}
