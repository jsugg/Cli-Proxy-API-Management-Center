import { normalizeStringValue, parseAntigravityPayload } from '@/utils/quota';

export type AntigravitySubscriptionPlan = 'free' | 'pro' | 'ultra' | 'ultra-lite' | 'unknown';

export type AntigravitySubscriptionSummary = {
  plan: AntigravitySubscriptionPlan;
  tierId: string | null;
  tierName: string | null;
};

type SubscriptionTier = {
  id: string | null;
  name: string | null;
};

type RawTierPayload = {
  id?: unknown;
  name?: unknown;
};

const PLAN_BY_TIER_ID = new Map<string, AntigravitySubscriptionPlan>([
  ['free-tier', 'free'],
  ['g1-pro-tier', 'pro'],
  ['g1-ultra-tier', 'ultra'],
  ['g1-ultra-lite-tier', 'ultra-lite'],
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeTier = (value: unknown): SubscriptionTier | null => {
  if (!isRecord(value)) return null;
  const rawTier = value as RawTierPayload;
  return {
    id: normalizeStringValue(rawTier.id),
    name: normalizeStringValue(rawTier.name),
  };
};

const resolvePlan = (tierId: string | null): AntigravitySubscriptionPlan => {
  if (!tierId) return 'unknown';
  return PLAN_BY_TIER_ID.get(tierId) ?? 'unknown';
};

export const parseAntigravitySubscriptionSummary = (
  payload: unknown
): AntigravitySubscriptionSummary | null => {
  const parsed = parseAntigravityPayload(payload);
  if (!parsed) return null;

  const currentTier = normalizeTier(parsed.currentTier ?? parsed.current_tier);
  const paidTier = normalizeTier(parsed.paidTier ?? parsed.paid_tier);
  const effectiveTier = paidTier?.id ? paidTier : currentTier;
  if (!effectiveTier?.id && !effectiveTier?.name) return null;

  return {
    plan: resolvePlan(effectiveTier.id),
    tierId: effectiveTier.id,
    tierName: effectiveTier.name,
  };
};
