/**
 * 单卡额度操作：刷新 + 手动重置（额度页与认证文件卡片共用）。
 * The card itself shows how a read went, so a read never raises a toast as well.
 */

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  captureQuotaCacheGeneration,
  commitIfQuotaCacheCurrent,
  useNotificationStore,
} from '@/stores';
import type { AuthFileItem } from '@/types';
import {
  getQuotaCacheKey,
  createQuotaLabelResolver,
  type QuotaLabelResolver,
} from '@/utils/quota/identity';
import { resetConfirmationMessage } from '../reset/confirmationMessage';
import { getQuotaMap, type QuotaAdapter, type QuotaCardState } from '../providers';
import { readQuota } from '../readQuota';
import { isRetryBlocked, markResetPending } from '../readState';

const getQuotaState = (adapter: QuotaAdapter, file: AuthFileItem): QuotaCardState | undefined =>
  getQuotaMap(adapter)[getQuotaCacheKey(file)];
const defaultLabelForFile = createQuotaLabelResolver([]);

export function useQuotaActions(
  disableControls: boolean,
  labelForFile: QuotaLabelResolver = defaultLabelForFile
) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const [resettingQuotaName, setResettingQuotaName] = useState<string | null>(null);

  const refreshQuota = useCallback(
    async (file: AuthFileItem, adapter: QuotaAdapter) => {
      if (disableControls || file.disabled) return;
      if (resettingQuotaName === getQuotaCacheKey(file)) return;
      const state = getQuotaState(adapter, file);
      if (state?.status === 'loading' || isRetryBlocked(state, Date.now())) return;
      await readQuota(adapter, file, t);
    },
    [disableControls, resettingQuotaName, t]
  );

  /** A reset was spent: drop the numbers it made obsolete, then read the new ones. */
  const settleReset = useCallback(
    (file: AuthFileItem, adapter: QuotaAdapter, cooldownCleared: boolean) => {
      markResetPending(adapter, file);
      if (!cooldownCleared) showNotification(t('codex_quota.reset_cooldown_failed'), 'warning');
      void readQuota(adapter, file, t);
    },
    [showNotification, t]
  );

  const resetQuota = useCallback(
    (file: AuthFileItem, adapter: QuotaAdapter, creditId?: string) => {
      const resetQuotaFn = adapter.resetQuota;
      if (!resetQuotaFn) return;
      if (disableControls || file.disabled) return;
      const cacheKey = getQuotaCacheKey(file);
      const currentQuota = getQuotaState(adapter, file);
      if (currentQuota?.status === 'loading') return;
      if (resettingQuotaName === cacheKey) return;

      showConfirmation({
        title: t('codex_quota.reset_confirm_title'),
        message: resetConfirmationMessage(t, currentQuota, labelForFile(file), creditId),
        confirmText: t('codex_quota.reset_confirm_button'),
        variant: 'primary',
        onConfirm: async () => {
          const cacheGeneration = captureQuotaCacheGeneration(file.name);
          setResettingQuotaName(cacheKey);
          try {
            const outcome = await resetQuotaFn(file, t, creditId ? { creditId } : undefined);
            commitIfQuotaCacheCurrent(cacheGeneration, () =>
              settleReset(file, adapter, outcome.cooldownCleared)
            );
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : t('common.unknown_error');
            commitIfQuotaCacheCurrent(cacheGeneration, () => {
              showNotification(
                t('codex_quota.reset_failed', { name: labelForFile.masked(file), message }),
                'error'
              );
            });
          } finally {
            setResettingQuotaName((current) => (current === cacheKey ? null : current));
          }
        },
      });
    },
    [
      disableControls,
      resettingQuotaName,
      settleReset,
      showConfirmation,
      showNotification,
      labelForFile,
      t,
    ]
  );

  return { resettingQuotaName, refreshQuota, resetQuota, settleReset };
}
