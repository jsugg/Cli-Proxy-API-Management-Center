import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores/useQuotaStore';
import { isRecord } from '@/utils/helpers';
import { apiClient } from './client';

type SubscriptionQuotaProvider = 'claude' | 'codex' | 'copilot' | 'antigravity';

export class SubscriptionQuotaError extends Error {
  constructor(
    readonly kind: 'stale' | 'verification_required' | 'lookup_failed',
    readonly status?: number
  ) {
    super(kind);
  }
}

export async function readSubscriptionQuota(
  provider: SubscriptionQuotaProvider,
  authIndex: string,
  fileName: string
): Promise<{ observedAt: string; quota: unknown }> {
  const revision = apiClient.getConnectionRevision();
  const generation = captureQuotaCacheGeneration(fileName);
  const isCurrent = () =>
    revision === apiClient.getConnectionRevision() &&
    commitIfQuotaCacheCurrent(generation, () => {});
  const client = apiClient.captureConnection(isCurrent);

  let response: unknown;
  try {
    response = await client.post('/credentials/quota', { auth_index: authIndex });
  } catch (error: unknown) {
    if (!isCurrent()) throw new SubscriptionQuotaError('stale');
    if (isRecord(error)) {
      const { apiCode, status, data } = error;
      if (provider === 'antigravity' && status === 403 && apiCode === 'verification_required') {
        throw new SubscriptionQuotaError('verification_required');
      }
      if (status === 409) throw new SubscriptionQuotaError('stale');
      const upstreamStatus = isRecord(data) ? data.upstream_status : undefined;
      throw new SubscriptionQuotaError(
        'lookup_failed',
        status === 502 && apiCode === 'quota_read_failed' && typeof upstreamStatus === 'number'
          ? upstreamStatus
          : typeof status === 'number'
            ? status
            : undefined
      );
    }
    throw new SubscriptionQuotaError('lookup_failed');
  }

  if (!isCurrent()) throw new SubscriptionQuotaError('stale');
  if (
    !isRecord(response) ||
    response.provider !== provider ||
    response.auth_index !== authIndex ||
    typeof response.observed_at !== 'string' ||
    !Number.isFinite(Date.parse(response.observed_at))
  ) {
    throw new SubscriptionQuotaError('lookup_failed');
  }

  return { observedAt: response.observed_at, quota: response.quota };
}
