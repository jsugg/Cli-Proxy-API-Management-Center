import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import { useAuthStore } from '@/stores/useAuthStore';
import { useNotificationStore } from '@/stores';
import { apiClient } from '@/services/api/client';
import {
  AnthropicResetGrantError,
  type AnthropicResetGrant,
  type AnthropicResetGrantStatus,
} from '@/services/api/claudeResetGrants';
import type { AuthFileItem, ClaudeQuotaState } from '@/types';
import { normalizeAuthIndex } from '@/utils/quota';
import {
  resetGrantOperations,
  RETRY_WINDOW_MS,
  ResetGrantPreflightError,
  resetGrantFailureMessageKey,
} from './resetGrantOperations';
import { canChooseResetGrant, resetGrantUnavailableReason } from './resetGrantChoice';
import {
  readResetGrantsForCard,
  scheduleResetGrantRead,
  shouldReadResetGrants,
} from './resetGrantReads';

/** Card-owned reads; the session-scoped journal owns spending and ambiguous retries. */
export function useClaudeResetGrants(
  file: AuthFileItem,
  enabled: boolean,
  disabled: boolean,
  quota: ClaudeQuotaState | undefined,
  onRefresh: () => void,
  onClaimed: (cooldownCleared: boolean) => void
) {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const [session] = useState(() => apiClient.getConnectionRevision());
  const sessionActive =
    connectionStatus === 'connected' && session === apiClient.getConnectionRevision();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const now = useNow();
  const authIndex = normalizeAuthIndex(file.auth_index ?? file.authIndex);
  const key = JSON.stringify([file.name, authIndex]);
  // Only an older hub needs this separate read; it survives a failed quota refresh.
  const [read, setRead] = useState<{ key: string; status: AnthropicResetGrantStatus } | null>(null);
  const supplied = quota?.resetGrants;
  const status = supplied !== undefined ? supplied : read?.key === key ? read.status : null;
  const hasGrants = Boolean(status);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [dialog, setDialog] = useState<{ key: string; selected: string | null } | null>(null);
  const lock = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    if (!enabled || disabled || !sessionActive || !authIndex) return;
    if (!shouldReadResetGrants(quota, hasGrants, Date.now())) return;
    let cancelled = false;
    const current = () =>
      !cancelled && version === generation.current && session === apiClient.getConnectionRevision();
    const cancelRead = scheduleResetGrantRead(() => {
      void readResetGrantsForCard(authIndex).then(
        (result) => {
          if (current()) {
            setRead({ key, status: result });
            setMessage('');
          }
        },
        (error: unknown) => {
          if (current()) {
            setMessage(
              error instanceof AnthropicResetGrantError && error.code === 'rate_limited'
                ? 'rate_limited'
                : 'read_error'
            );
          }
        }
      );
    }, current);
    return () => {
      cancelled = true;
      cancelRead();
      generation.current += 1;
    };
    // `hasGrants` only gates the start: finishing this read must not start another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authIndex, key, enabled, disabled, sessionActive, session, quota, reload]);
  const keyRef = useRef(key);
  useEffect(() => {
    keyRef.current = key;
  }, [key]);

  const operation = resetGrantOperations.inspect(key);
  const pending = operation && !operation.code ? operation : undefined;
  const grants = [...(status?.grants ?? [])];
  if (pending && !grants.some((grant) => grant.id === pending.grantId)) grants.push(pending.grant);
  const expired = Boolean(pending && now - pending.createdAt >= RETRY_WINDOW_MS);
  const blocked = !enabled || disabled || !sessionActive || !authIndex || busy || expired;
  const canRedeemGrant = (grantId: unknown) =>
    !blocked && canChooseResetGrant(status, pending?.grantId, grantId, now);
  const open = Boolean(dialog && dialog.key === key && sessionActive && enabled);
  const selected = open ? (dialog?.selected ?? null) : null;
  const confirm = async () => {
    if (!open || !selected || !canRedeemGrant(selected) || lock.current || !authIndex) return;
    // A background refresh may finish during the claim; only another account or hub voids it.
    const current = () => session === apiClient.getConnectionRevision() && keyRef.current === key;
    if (!current() || useAuthStore.getState().connectionStatus !== 'connected') return;
    lock.current = true;
    setBusy(true);
    let claimed = false;
    try {
      const answer = await resetGrantOperations.run(key, authIndex, selected);
      if (!current()) return;
      if (
        !answer.unresolved &&
        (answer.code === 'reset' ||
          answer.code === 'already_used' ||
          answer.code === 'cooldown_clear_failed')
      ) {
        // The card itself says the reset is done; a toast would only repeat it.
        claimed = true;
        setDialog(null);
        setRead(null);
        onClaimed(answer.code !== 'cooldown_clear_failed');
        return;
      }
      showNotification(t(`claude_reset.${answer.unresolved ? 'unknown' : answer.code}`), 'error');
    } catch (error: unknown) {
      if (!current()) return;
      const unresolved = resetGrantOperations.inspect(key);
      showNotification(
        t(
          unresolved && !unresolved.code
            ? 'claude_reset.unknown'
            : resetGrantFailureMessageKey(error),
          {
            code: error instanceof ResetGrantPreflightError ? error.reason : '',
          }
        ),
        'error'
      );
    } finally {
      lock.current = false;
      // A concurrent page-wide refresh can invalidate this read generation.
      // Release the local lock regardless, but never refresh a replacement account.
      setBusy(false);
      setReload((value) => value + 1);
      if (!claimed && current()) onRefresh();
    }
  };
  return {
    count: status?.grants.reduce((sum, grant) => sum + grant.resetsLeft, 0) ?? null,
    grants,
    loading: supplied === undefined && !status && !message && !pending && !quota?.failure,
    open,
    selected,
    openDialog: (grantId?: string) => {
      if (!blocked && !lock.current) {
        if (grantId && !canRedeemGrant(grantId)) return;
        setDialog({ key, selected: grantId ?? null });
      }
    },
    closeDialog: () => {
      if (!lock.current) setDialog(null);
    },
    selectGrant: (grantId: string) => {
      if (open && canRedeemGrant(grantId) && !lock.current) setDialog({ key, selected: grantId });
    },
    blocked,
    buttonLabel: pending ? 'retry' : 'choose',
    pendingGrantId: pending?.grantId,
    canRedeemGrant,
    unavailableReason: (grant: AnthropicResetGrant) =>
      pending
        ? pending.grantId === grant.id
          ? null
          : 'pending_other'
        : resetGrantUnavailableReason(status, grant, now),
    busy,
    confirm,
    // The quota notice already explains a failed read; do not add a second box for it.
    message: pending ? (expired ? 'expired' : 'unknown') : quota?.failure ? '' : message,
  };
}
