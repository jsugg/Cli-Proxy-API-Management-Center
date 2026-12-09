import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { useNow } from '@/hooks/useNow';
import { formatRelativeInstant } from '@/utils/quota';
import type { QuotaFileEntry } from '../logic';
import type { QuotaCardState } from '../providers';
import { buildQuotaPools, type QuotaPool, type QuotaPoolWindowMemory } from '../pool';
import styles from './QuotaPoolSummary.module.scss';

const POOL_TITLES: Record<QuotaPool['provider'], string> = {
  claude: 'Claude',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  antigravity: 'Antigravity',
};

interface QuotaPoolSummaryProps {
  entries: readonly QuotaFileEntry[];
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  now?: number;
}

export function QuotaPoolSummary({ entries, quotaFor, now: fixedNow }: QuotaPoolSummaryProps) {
  const { t, i18n } = useTranslation();
  const tick = useNow(fixedNow === undefined);
  const [receiptTime, setReceiptTime] = useState(0);
  // A response can arrive after the shared clock's last minute tick.
  useEffect(() => setReceiptTime(Date.now()), [entries, quotaFor]);
  const now = fixedNow ?? Math.max(tick, receiptTime);
  const session = useQuotaStore((state) => state.cacheGeneration);
  const [remembered, setRemembered] = useState<{
    session: number;
    windows: QuotaPoolWindowMemory;
  }>({ session, windows: {} });
  const pools = useMemo(
    () =>
      buildQuotaPools(
        entries,
        quotaFor,
        now,
        remembered.session === session ? remembered.windows : {}
      ),
    [entries, quotaFor, now, remembered, session]
  );
  useEffect(() => {
    setRemembered((previous) => {
      const windows = previous.session === session ? { ...previous.windows } : {};
      for (const pool of pools) {
        const hasSuccess = entries.some((entry) => {
          if (entry.type !== pool.provider || entry.file.disabled) return false;
          const state = quotaFor(entry);
          return state?.status === 'success';
        });
        if (hasSuccess) {
          windows[pool.provider] = pool.windows.map(
            ({ id, label, labelKey, labelParams, periodHours, periodKey }) => ({
              id,
              label,
              labelKey,
              labelParams,
              periodHours,
              ...(periodKey ? { periodKey } : {}),
            })
          );
        }
      }
      return previous.session === session &&
        JSON.stringify(previous.windows) === JSON.stringify(windows)
        ? previous
        : { session, windows };
    });
  }, [entries, quotaFor, pools, session]);
  if (!pools.length) return null;
  return (
    <section aria-label={t('quota_pool.title')}>
      <div className={styles.grid}>
        {pools.map((pool) => (
          <article className={styles.card} key={pool.provider}>
            <header className={styles.heading}>
              <h2>{POOL_TITLES[pool.provider]}</h2>
              <span>
                {t('quota_pool.accounts', { count: pool.total })}
                {!!pool.unavailable &&
                  ` · ${t('quota_pool.unavailable_count', { count: pool.unavailable })}`}
              </span>
            </header>
            {pool.windows.map((window) => {
              const unlimited = window.unlimited ?? 0;
              const exhausted = window.exhausted ?? 0;
              const blocked = window.blocked ?? 0;
              const anyUnlimited = unlimited > 0;
              const limitedKnown = window.known - unlimited;
              return (
                <div
                  className={styles.limit}
                  key={JSON.stringify([window.id, window.periodHours])}
                  data-pool-window={window.id}
                >
                  <div className={styles.heading}>
                    <span>
                      {/* Translate at render time so a language switch relabels loaded rows. */}
                      {window.labelKey
                        ? t(window.labelKey, window.labelParams)
                        : window.label || window.id}
                      {window.periodHours !== null &&
                        ` · ${t('quota_pool.period', { hours: window.periodHours })}`}
                      {window.periodHours === null &&
                        window.periodKey &&
                        ` · ${t(window.periodKey)}`}
                    </span>
                    <strong>
                      {anyUnlimited
                        ? t('quota_pool.unlimited')
                        : window.remainingPercent === null
                          ? t('quota_pool.unknown')
                          : pool.provider === 'copilot'
                            ? t('copilot_quota.remaining', {
                                percent: Math.round(window.remainingPercent),
                              })
                            : `${Math.round(window.remainingPercent)}%`}
                    </strong>
                  </div>
                  <div className={styles.track} aria-hidden="true">
                    {(anyUnlimited || window.remainingPercent !== null) && (
                      <span style={{ width: `${anyUnlimited ? 100 : window.remainingPercent}%` }} />
                    )}
                  </div>
                  <div className={styles.meta}>
                    <span>
                      {t('quota_pool.coverage', { known: window.known, total: pool.total })}
                      {unlimited > 0 &&
                        limitedKnown > 0 &&
                        ` · ${t('quota_pool.unlimited_count', { count: unlimited })}`}
                      {exhausted > 0 &&
                        ` · ${t('quota_pool.exhausted_count', { count: exhausted })}`}
                      {blocked > 0 && ` · ${t('quota_pool.blocked_count', { count: blocked })}`}
                      {(window.entitlement ?? 0) > 0 &&
                        ` · ${t('quota_pool.used_of', {
                          used: Math.round(window.used ?? 0).toLocaleString(i18n.language),
                          entitlement: Math.round(window.entitlement ?? 0).toLocaleString(
                            i18n.language
                          ),
                        })}`}
                    </span>
                    <span>
                      {window.nextResetAtMs === null
                        ? t('quota_pool.reset_unknown')
                        : t('quota_pool.next_reset', {
                            time: formatRelativeInstant(window.nextResetAtMs, now, i18n.language),
                          })}
                    </span>
                  </div>
                </div>
              );
            })}
          </article>
        ))}
      </div>
      <p className={styles.note}>{t('quota_pool.explanation')}</p>
    </section>
  );
}
