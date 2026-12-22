/**
 * Antigravity 额度数据层：分组配额 + 订阅信息 + 服务器时钟偏移。
 * React-free / SCSS-free。
 */

import type { TFunction } from 'i18next';
import type {
  AntigravityQuotaGroup,
  AntigravityQuotaSubscription,
  AntigravityQuotaSummaryPayload,
  AntigravityQuotaState,
  AuthFileItem,
} from '@/types';
import { parseAntigravitySubscriptionSummary } from '@/services/api/antigravitySubscription';
import { readSubscriptionQuota, SubscriptionQuotaError } from '@/services/api/subscriptionQuota';
import { isRecord } from '@/utils/helpers';
import {
  buildAntigravityQuotaGroups,
  compareAntigravityQuotaBuckets,
  createStatusError,
  getQuotaFailure,
  isAntigravityFile,
  isDisabledAuthFile,
} from '@/utils/quota';
import { normalizeAuthIndex } from '@/utils/authIndex';
import type { QuotaFetchOptions, QuotaProviderData, QuotaReadOutcome } from '../types';

export type AntigravityQuotaData = QuotaReadOutcome & {
  groups: AntigravityQuotaGroup[];
  subscription: AntigravityQuotaSubscription | null;
  serverTimeOffsetMs: number | null;
  observedAt: string;
};

const fetchAntigravityQuota = async (
  file: AuthFileItem,
  t: TFunction,
  options: QuotaFetchOptions = {}
): Promise<AntigravityQuotaData> => {
  const authIndex = normalizeAuthIndex(file.authIndex ?? file.auth_index);
  if (!authIndex) throw new Error(t('antigravity_quota.missing_auth_index'));

  let observation: Awaited<ReturnType<typeof readSubscriptionQuota>>;
  try {
    observation = await readSubscriptionQuota('antigravity', authIndex, file.name, options);
  } catch (error: unknown) {
    const verificationRequired =
      error instanceof SubscriptionQuotaError && error.kind === 'verification_required';
    throw createStatusError(
      t(
        verificationRequired
          ? 'antigravity_quota.verification_required'
          : 'antigravity_quota.request_failed'
      ),
      error instanceof SubscriptionQuotaError ? error.status : undefined,
      getQuotaFailure(error)
    );
  }
  const quota = observation.quota;
  if (!isRecord(quota) || !Array.isArray(quota.summaries)) {
    throw new Error(t('antigravity_quota.request_failed'));
  }

  const groups = new Map<string, AntigravityQuotaGroup>();
  for (const summary of quota.summaries) {
    if (!isRecord(summary) || !Array.isArray(summary.groups)) continue;
    for (const group of buildAntigravityQuotaGroups(summary as AntigravityQuotaSummaryPayload)) {
      const existing = groups.get(group.id);
      if (!existing) {
        groups.set(group.id, group);
        continue;
      }
      const bucketIds = new Set(existing.buckets.map((bucket) => bucket.id));
      existing.buckets.push(...group.buckets.filter((bucket) => !bucketIds.has(bucket.id)));
      existing.buckets.sort(compareAntigravityQuotaBuckets);
    }
  }

  const serverTime = typeof quota.server_time === 'string' ? Date.parse(quota.server_time) : NaN;
  return {
    groups: Array.from(groups.values()),
    subscription: parseAntigravitySubscriptionSummary(quota.subscription),
    observedAt: observation.observedAt,
    failure: observation.failure,
    serverTimeOffsetMs: groups.size && Number.isFinite(serverTime) ? serverTime - Date.now() : null,
  };
};

export const ANTIGRAVITY_CONFIG: QuotaProviderData<AntigravityQuotaState, AntigravityQuotaData> = {
  type: 'antigravity',
  i18nPrefix: 'antigravity_quota',
  filterFn: (file) => isAntigravityFile(file) && !isDisabledAuthFile(file),
  fetchQuota: fetchAntigravityQuota,
  storeSelector: (state) => state.antigravityQuota,
  storeSetter: 'setAntigravityQuota',
  buildLoadingState: () => ({
    status: 'loading',
    groups: [],
    subscription: null,
    serverTimeOffsetMs: null,
  }),
  buildSuccessState: (data) => ({
    status: 'success',
    groups: data.groups,
    subscription: data.subscription,
    serverTimeOffsetMs: data.serverTimeOffsetMs,
    observedAt: data.observedAt,
  }),
  buildErrorState: (message, status) => ({
    status: 'error',
    groups: [],
    subscription: null,
    serverTimeOffsetMs: null,
    error: message,
    errorStatus: status,
  }),
};
