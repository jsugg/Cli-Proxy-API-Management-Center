import { classifyAuthFileAvailability } from '@/features/authFiles/availability';
import { readSubscriptionQuota, SubscriptionQuotaError } from '@/services/api/subscriptionQuota';
import type {
  AuthFileItem,
  CopilotQuotaBucket,
  CopilotQuotaBucketId,
  CopilotQuotaData,
  CopilotQuotaState,
  QuotaReadFailure,
} from '@/types';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { isRecord } from '@/utils/helpers';
import {
  createStatusError,
  getQuotaFailure,
  isDisabledAuthFile,
  isPluginQuotaFile,
  normalizeNumberValue,
  resolveAuthProvider,
} from '@/utils/quota';
import type { QuotaProviderData, QuotaReadOutcome } from '../types';

function parseAmount(value: unknown): number | null {
  const amount = normalizeNumberValue(value);
  return amount !== null && amount >= 0 ? amount : null;
}

const COPILOT_BUCKET_IDS: readonly CopilotQuotaBucketId[] = [
  'premium_interactions',
  'chat',
  'completions',
];
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98}[A-Za-z0-9])?$/;
const PLAN = /^[a-z0-9_-]{1,40}$/i;

function parseBucket(id: CopilotQuotaBucketId, raw: unknown): CopilotQuotaBucket | null {
  if (!isRecord(raw)) return null;
  if (raw.unlimited === true)
    return { id, unlimited: true, percentRemaining: null, remaining: null, entitlement: null };
  const percentRemaining = parseAmount(raw.percent_remaining);
  if (percentRemaining === null || percentRemaining > 100) return null;
  return {
    id,
    unlimited: false,
    percentRemaining,
    remaining: parseAmount(raw.quota_remaining ?? raw.remaining),
    entitlement: parseAmount(raw.entitlement),
  };
}

function parseResetAt(body: Record<string, unknown>): number | null {
  for (const value of [body.quota_reset_date_utc, body.quota_reset_date]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const text = value.trim();
    const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** Keep only quota/display fields from GitHub's `copilot_internal/user` response. */
export function parseCopilotQuota(body: unknown): CopilotQuotaData | null {
  if (!isRecord(body)) return null;
  const chatEnabled = typeof body.chat_enabled === 'boolean' ? body.chat_enabled : null;
  const snapshots = isRecord(body.quota_snapshots) ? body.quota_snapshots : {};
  const buckets = COPILOT_BUCKET_IDS.map((id) => parseBucket(id, snapshots[id])).filter(
    (bucket): bucket is CopilotQuotaBucket => bucket !== null
  );
  if (!buckets.length && chatEnabled !== false) return null;
  const premium = snapshots.premium_interactions;
  const login = typeof body.login === 'string' ? body.login.trim() : '';
  const plan = typeof body.copilot_plan === 'string' ? body.copilot_plan.trim() : '';
  return {
    buckets,
    chatEnabled,
    resetAtMs: parseResetAt(body),
    plan: PLAN.test(plan) ? plan : null,
    login: GITHUB_LOGIN.test(login) ? login : null,
    creditsUsed: isRecord(premium) ? parseAmount(premium.credits_used) : null,
  };
}

export function copilotUnavailableReason(
  file: AuthFileItem | undefined,
  chatEnabled: boolean | null | undefined,
  now: number
): 'chat_disabled' | 'seat_unavailable' | null {
  if (chatEnabled === false || file?.chatEnabled === false) return 'chat_disabled';
  if (file && classifyAuthFileAvailability(file, now).state === 'attention') {
    return 'seat_unavailable';
  }
  return null;
}

type CopilotQuotaObservation = QuotaReadOutcome & { observedAt: string; data: CopilotQuotaData };

export const COPILOT_CONFIG: QuotaProviderData<CopilotQuotaState, CopilotQuotaObservation> = {
  type: 'copilot',
  i18nPrefix: 'copilot_quota',
  filterFn: (file) =>
    resolveAuthProvider(file) === 'copilot' &&
    !isDisabledAuthFile(file) &&
    !isPluginQuotaFile(file),
  fetchQuota: async (file, t, options) => {
    const fail = (key: string, params?: Record<string, unknown>, failure?: QuotaReadFailure) =>
      createStatusError(t(`copilot_quota.${key}`, params), undefined, failure);
    const authIndex = normalizeAuthIndex(file.authIndex ?? file.auth_index);
    if (
      isPluginQuotaFile(file) ||
      !authIndex ||
      !file.name?.trim() ||
      String(file.runtimeOnly ?? file.runtime_only) === 'true'
    ) {
      throw fail('unavailable');
    }
    let observation: Awaited<ReturnType<typeof readSubscriptionQuota>>;
    try {
      observation = await readSubscriptionQuota('copilot', authIndex, file.name, options);
    } catch (error: unknown) {
      const status = error instanceof SubscriptionQuotaError ? error.status : undefined;
      if (error instanceof SubscriptionQuotaError && error.kind === 'stale')
        throw fail('unavailable');
      const failure = getQuotaFailure(error);
      // GitHub answers a revoked seat token with either status.
      if (status === 401 || status === 403)
        throw fail(
          'token_rejected',
          { status },
          failure && { ...failure, kind: 'sign_in_required' }
        );
      if (status !== undefined) throw fail('http_error', { status }, failure);
      throw fail('request_failed', undefined, failure);
    }
    const data = parseCopilotQuota(observation.quota);
    if (!data) throw fail('no_data');
    return { observedAt: observation.observedAt, failure: observation.failure, data };
  },
  storeSelector: (state) => state.copilotQuota,
  storeSetter: 'setCopilotQuota',
  buildLoadingState: () => ({ status: 'loading' }),
  buildSuccessState: ({ data, observedAt }) => ({ status: 'success', data, observedAt }),
  buildErrorState: (error, errorStatus) => ({ status: 'error', error, errorStatus }),
};
