import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores/useQuotaStore';
import type { QuotaReadFailure } from '@/types/quota';
import { isRecord } from '@/utils/helpers';
import { apiClient } from './client';

type SubscriptionQuotaProvider = 'claude' | 'codex' | 'copilot' | 'antigravity';

export class SubscriptionQuotaError extends Error {
  constructor(
    readonly kind: 'stale' | 'verification_required' | 'lookup_failed',
    readonly status?: number,
    readonly failure?: QuotaReadFailure
  ) {
    super(kind);
  }
}

export interface SubscriptionQuotaReading {
  observedAt: string;
  quota: unknown;
  /** Set when the hub answered with its last reading because a new one failed. */
  failure?: QuotaReadFailure;
  /** Raw reset-grant block; undefined when the hub does not supply it. */
  resetGrants?: unknown;
}

const upstreamFailure = (data: unknown): QuotaReadFailure => {
  const record = isRecord(data) ? data : {};
  const status = typeof record.upstream_status === 'number' ? record.upstream_status : undefined;
  const retryAt = typeof record.retry_at === 'string' ? Date.parse(record.retry_at) : NaN;
  return {
    kind: status === 401 ? 'sign_in_required' : status === 429 ? 'rate_limited' : 'provider_error',
    status,
    retryAt: Number.isFinite(retryAt) ? retryAt : null,
  };
};

const GATEWAY_STATUSES = new Set([502, 503, 504]);

/** Hub answers that are none of these keep their own status and message. */
function classifyFailure(
  status: number | undefined,
  apiCode: unknown,
  data: unknown
): QuotaReadFailure | undefined {
  if (apiCode === 'quota_read_failed') return upstreamFailure(data);
  if (apiCode === 'sign_in_required')
    return { kind: 'sign_in_required', status: undefined, retryAt: null };
  if (status === undefined || (GATEWAY_STATUSES.has(status) && !apiCode)) {
    return { kind: 'hub_unreachable', status, retryAt: null };
  }
  return undefined;
}

export async function readSubscriptionQuota(
  provider: SubscriptionQuotaProvider,
  authIndex: string,
  fileName: string,
  options: { refresh?: boolean } = {}
): Promise<SubscriptionQuotaReading> {
  const revision = apiClient.getConnectionRevision();
  const generation = captureQuotaCacheGeneration(fileName);
  const isCurrent = () =>
    revision === apiClient.getConnectionRevision() &&
    commitIfQuotaCacheCurrent(generation, () => {});
  const client = apiClient.captureConnection(isCurrent);

  let response: unknown;
  try {
    response = await client.post('/credentials/quota', {
      auth_index: authIndex,
      ...(options.refresh ? { refresh: true } : {}),
    });
  } catch (error: unknown) {
    if (!isCurrent()) throw new SubscriptionQuotaError('stale');
    if (isRecord(error)) {
      const { apiCode, status, data } = error;
      if (provider === 'antigravity' && status === 403 && apiCode === 'verification_required') {
        throw new SubscriptionQuotaError('verification_required');
      }
      if (status === 409) throw new SubscriptionQuotaError('stale');
      const httpStatus = typeof status === 'number' ? status : undefined;
      const failure = classifyFailure(httpStatus, apiCode, data);
      throw new SubscriptionQuotaError('lookup_failed', failure?.status ?? httpStatus, failure);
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

  return {
    observedAt: response.observed_at,
    quota: response.quota,
    ...(response.stale === true ? { failure: upstreamFailure(response) } : {}),
    ...('reset_grants' in response ? { resetGrants: response.reset_grants } : {}),
  };
}
