import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { useThemeStore } from '@/stores';
import { useNow } from '@/hooks/useNow';
import { formatRelativeInstant } from '@/utils/quota';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  isThemeSurfaceIconProvider,
} from '@/features/authFiles/constants';
import { resolveSignIn } from '@/features/authFiles/availability';
import { quotaView } from '../readState';
import type { QuotaFileEntry } from '../logic';
import type { QuotaCardState } from '../providers';
import {
  buildQuotaPools,
  QUOTA_POOL_MAX_AGE_MS,
  type QuotaPool,
  type QuotaPoolWindowMemory,
} from '../pool';
import { QUOTA_TAB_ORDER } from '../constants';
import { QUOTA_PROGRESS_HIGH_THRESHOLD, QUOTA_PROGRESS_MEDIUM_THRESHOLD } from './QuotaMeter';
import { formatQuotaPeriod } from './quotaPeriod';
import styles from './QuotaPoolSummary.module.scss';

const POOL_TITLES: Record<QuotaPool['provider'], string> = {
  claude: 'Claude',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  antigravity: 'Antigravity',
};

// These labels already name their window ("5-hour limit", "Weekly limit"), so a period suffix repeats it.
const PERIOD_NAMED_LABEL = /^(claude_quota\.(five_hour|seven_day)|codex_quota\.[a-z_]*window)/;

const toneFor = (percent: number) =>
  percent >= QUOTA_PROGRESS_HIGH_THRESHOLD
    ? styles.toneHigh
    : percent >= QUOTA_PROGRESS_MEDIUM_THRESHOLD
      ? styles.toneMedium
      : styles.toneLow;

interface QuotaPoolSummaryProps {
  entries: readonly QuotaFileEntry[];
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  now?: number;
  /** Phones: skip past the summary to the account cards. */
  onJumpToAccounts?: () => void;
}

export function QuotaPoolSummary({
  entries,
  quotaFor,
  now: fixedNow,
  onJumpToAccounts,
}: QuotaPoolSummaryProps) {
  const { t, i18n } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const titleId = useId();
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
  // Same provider order as the tabs and account cards below.
  const pools = useMemo(
    () =>
      buildQuotaPools(
        entries,
        quotaFor,
        now,
        remembered.session === session ? remembered.windows : {}
      ).sort(
        (left, right) =>
          QUOTA_TAB_ORDER.indexOf(left.provider) - QUOTA_TAB_ORDER.indexOf(right.provider)
      ),
    [entries, quotaFor, now, remembered, session]
  );
  // Why coverage is thin: failed reads and readings too old to pool, per provider.
  const gaps = useMemo(() => {
    const result = new Map<string, { failed: number; stale: number; signIn: number }>();
    for (const entry of entries) {
      if (entry.file.disabled) continue;
      const state = quotaFor(entry) as (QuotaCardState & { observedAt?: string }) | undefined;
      const tally = result.get(entry.type) ?? { failed: 0, stale: 0, signIn: 0 };
      if (quotaView(entry.file, state).failure?.kind === 'sign_in_required') tally.signIn += 1;
      else if (state?.status === 'error' && !state.resetPending) tally.failed += 1;
      else if (state?.status === 'success') {
        const observedAt = Date.parse(state.observedAt ?? '');
        if (Number.isFinite(observedAt) && now - observedAt > QUOTA_POOL_MAX_AGE_MS)
          tally.stale += 1;
      }
      result.set(entry.type, tally);
    }
    return result;
  }, [entries, quotaFor, now]);
  // A provider is still being checked while any of its reads is in flight, or while reads are
  // running elsewhere and none of its own has started (the automatic reader works in batches).
  const checking = useMemo(() => {
    const providers = new Set<QuotaPool['provider']>();
    const active = entries.filter(
      (entry) => !entry.file.disabled && !resolveSignIn(entry.file).required
    );
    const anyLoading = active.some((entry) => quotaFor(entry)?.status === 'loading');
    if (!anyLoading) return providers;
    const byProvider = new Map<string, { loading: boolean; untouched: boolean }>();
    for (const entry of active) {
      const state = quotaFor(entry);
      const tally = byProvider.get(entry.type) ?? { loading: false, untouched: true };
      if (state?.status === 'loading') tally.loading = true;
      if (state && state.status !== 'idle') tally.untouched = false;
      byProvider.set(entry.type, tally);
    }
    for (const [provider, { loading, untouched }] of byProvider) {
      if (loading || untouched) providers.add(provider as QuotaPool['provider']);
    }
    return providers;
  }, [entries, quotaFor]);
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
    <section className={styles.section} aria-labelledby={titleId}>
      <div className={styles.sectionHead}>
        <h2 id={titleId} className={styles.sectionTitle}>
          {t('quota_pool.title')}
        </h2>
        {onJumpToAccounts && (
          <button type="button" className={styles.jumpLink} onClick={onJumpToAccounts}>
            {t('quota_pool.jump_to_accounts')}
          </button>
        )}
        <details className={styles.explainer}>
          <summary>{t('quota_pool.how_calculated')}</summary>
          <p className={styles.note}>{t('quota_pool.explanation')}</p>
        </details>
      </div>
      <div className={styles.grid}>
        {pools.map((pool) => {
          const iconSrc = getAuthFileIcon(pool.provider, resolvedTheme);
          const poolChecking = checking.has(pool.provider);
          return (
            <article className={styles.card} key={pool.provider}>
              <header className={styles.cardHead}>
                <span
                  className={styles.iconWrap}
                  aria-hidden="true"
                  style={
                    isThemeSurfaceIconProvider(pool.provider)
                      ? { background: getThemeSurfaceIconBackground(resolvedTheme) }
                      : undefined
                  }
                >
                  {iconSrc && <img src={iconSrc} alt="" />}
                </span>
                <div className={styles.cardTitle}>
                  <h3>{POOL_TITLES[pool.provider]}</h3>
                  <span className={styles.count}>
                    <span className={styles.countTotal}>
                      {t('quota_pool.accounts', { count: pool.total })}
                    </span>
                    {!!gaps.get(pool.provider)?.signIn && (
                      <>
                        {' · '}
                        <span className={styles.countFail}>
                          {t('quota_management.meta_sign_in', {
                            count: gaps.get(pool.provider)?.signIn,
                          })}
                        </span>
                      </>
                    )}
                    {!!pool.unavailable && (
                      <>
                        {' · '}
                        <span className={styles.countWarn}>
                          {t('quota_pool.unavailable_count', { count: pool.unavailable })}
                        </span>
                      </>
                    )}
                    {!!gaps.get(pool.provider)?.failed && (
                      <>
                        {' · '}
                        <span className={styles.countFail}>
                          {t('quota_pool.failed_count', { count: gaps.get(pool.provider)?.failed })}
                        </span>
                      </>
                    )}
                    {!!gaps.get(pool.provider)?.stale && (
                      <>
                        {' · '}
                        <span className={styles.countWarn}>
                          {t('quota_pool.stale_count', { count: gaps.get(pool.provider)?.stale })}
                        </span>
                      </>
                    )}
                  </span>
                </div>
              </header>
              {pool.windows.map((window) => {
                const unlimited = window.unlimited ?? 0;
                const exhausted = window.exhausted ?? 0;
                const blocked = window.blocked ?? 0;
                const anyUnlimited = unlimited > 0;
                const limitedKnown = window.known - unlimited;
                const percent = anyUnlimited ? 100 : window.remainingPercent;
                const showPeriod = !(window.labelKey && PERIOD_NAMED_LABEL.test(window.labelKey));
                const pending = percent === null && poolChecking;
                // Fewer than half the accounts reported: show the figure, but muted.
                const thin = percent !== null && !anyUnlimited && window.known * 2 < pool.total;
                return (
                  <div
                    className={styles.limit}
                    key={JSON.stringify([window.id, window.periodHours])}
                    data-pool-window={window.id}
                    data-thin={thin ? '' : undefined}
                  >
                    <div className={styles.limitHead}>
                      <span className={styles.limitLabel}>
                        {/* Translate at render time so a language switch relabels loaded rows. */}
                        {window.labelKey
                          ? t(window.labelKey, window.labelParams)
                          : window.label || window.id}
                        {showPeriod && window.periodHours !== null && (
                          <span className={styles.period}>
                            {` · ${formatQuotaPeriod(t, window.periodHours)}`}
                          </span>
                        )}
                        {showPeriod && window.periodHours === null && window.periodKey && (
                          <span className={styles.period}>{` · ${t(window.periodKey)}`}</span>
                        )}
                      </span>
                      {pending ? (
                        <span className={styles.pending}>{t('quota_pool.checking')}</span>
                      ) : (
                        <strong className={percent === null ? styles.unknown : undefined}>
                          {anyUnlimited
                            ? t('quota_pool.unlimited')
                            : window.remainingPercent === null
                              ? t('quota_pool.unknown')
                              : `${Math.round(window.remainingPercent)}%`}
                        </strong>
                      )}
                    </div>
                    <div
                      className={pending ? `${styles.track} ${styles.trackPending}` : styles.track}
                      aria-hidden="true"
                    >
                      {percent !== null && (
                        <span
                          className={anyUnlimited ? styles.toneHigh : toneFor(percent)}
                          style={{ width: `${percent}%` }}
                        />
                      )}
                    </div>
                    {!pending && (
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
                        <span className={styles.reset}>
                          {pending
                            ? null
                            : window.nextResetAtMs === null
                              ? t('quota_pool.reset_unknown')
                              : t('quota_pool.next_reset', {
                                  time: formatRelativeInstant(
                                    window.nextResetAtMs,
                                    now,
                                    i18n.language
                                  ),
                                })}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>
    </section>
  );
}
