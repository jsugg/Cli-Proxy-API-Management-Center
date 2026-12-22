import type { TFunction } from 'i18next';
import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores/useQuotaStore';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { getQuotaSetter, type QuotaAdapter, type QuotaCardState } from './providers';
import { enrichQuotaInBackground } from './quotaEnrichment';
import { failedQuotaState, settledQuotaState } from './readState';

/** One read the owner asked for. Its outcome lands in the card state, never in a rejection. */
export async function readQuota(
  adapter: QuotaAdapter,
  file: AuthFileItem,
  t: TFunction
): Promise<void> {
  const cacheKey = getQuotaCacheKey(file);
  const setQuota = getQuotaSetter(adapter);
  const generation = captureQuotaCacheGeneration(file.name);
  const commit = (state: QuotaCardState) =>
    commitIfQuotaCacheCurrent(generation, () =>
      setQuota((prev) => ({ ...prev, [cacheKey]: state }))
    );

  commit(adapter.buildLoadingState());
  try {
    const data = await adapter.fetchQuota(file, t, { refresh: true });
    const state = settledQuotaState(adapter, data);
    if (commit(state)) void enrichQuotaInBackground(adapter, file, data, state, t);
  } catch (error: unknown) {
    commit(failedQuotaState(adapter, error, t));
  }
}
