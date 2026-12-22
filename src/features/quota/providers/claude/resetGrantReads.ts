import { apiClient } from '@/services/api/client';
import { readClaudeResetGrants } from '@/services/api/claudeResetGrants';
import type { ClaudeQuotaState } from '@/types';

export const RESET_GRANT_READ_DELAY_MS = 2000;

/** The separate read is only for hubs that do not supply grants, and only while it can succeed. */
export function shouldReadResetGrants(
  quota: ClaudeQuotaState | undefined,
  hasGrants: boolean,
  nowMs: number
): boolean {
  if (!quota || quota.resetGrants !== undefined) return false;
  const failure = quota.failure;
  if (!failure) return true;
  if (failure.kind === 'sign_in_required' || failure.kind === 'hub_unreachable') return false;
  return !hasGrants && (failure.retryAt ?? 0) <= nowMs;
}

/** One delayed attempt per effect activation, never an automatic retry. */
export function scheduleResetGrantRead(start: () => void, current: () => boolean) {
  const timeout = setTimeout(() => {
    if (current()) start();
  }, RESET_GRANT_READ_DELAY_MS);
  return () => clearTimeout(timeout);
}

/** Only card reads are shared. Spending still performs its own fresh preflight reads. */
export function createResetGrantReader(
  deps = {
    revision: () => apiClient.getConnectionRevision(),
    read: readClaudeResetGrants,
  }
) {
  let session = deps.revision();
  const inFlight = new Map<string, ReturnType<typeof readClaudeResetGrants>>();
  return (authIndex: string) => {
    const revision = deps.revision();
    if (revision !== session) {
      session = revision;
      inFlight.clear();
    }
    const existing = inFlight.get(authIndex);
    if (existing) return existing;
    const request = deps
      .read(authIndex)
      .then((result) => {
        if (deps.revision() !== revision) throw new Error('session');
        return result;
      })
      .finally(() => {
        if (inFlight.get(authIndex) === request) inFlight.delete(authIndex);
      });
    inFlight.set(authIndex, request);
    return request;
  };
}

export const readResetGrantsForCard = createResetGrantReader();
