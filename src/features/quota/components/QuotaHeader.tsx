import { useTranslation } from 'react-i18next';
import { IconRefreshCw } from '@/components/ui/icons';
import { useCountUp } from '@/hooks/motion';
import styles from './QuotaHeader.module.scss';

export type QuotaHeaderProps = {
  totalCount: number;
  loadedCount: number;
  /** Accounts whose last read failed; those needing sign-in are counted apart. */
  attentionCount: number;
  signInCount?: number;
  /** True while the grid shows only the accounts that need attention. */
  attentionActive?: boolean;
  onToggleAttention?: () => void;
  refreshing: boolean;
  disableControls: boolean;
  onRefreshAll: () => void;
};

/**
 * 额度页头部：标题领衔 + ▍mono 遥测 meta 行 + 墨色药丸「刷新全部」。
 * 与凭证库头部同语汇（无 eyebrow —— ▍游标挂在 meta 行开头）。
 *
 * 入场：三处 `data-reveal` 交给页面壳的 useRevealGroup 统一编排
 * （标题 0ms → meta 70ms → 动作 140ms → tabs 210ms）。
 */
export function QuotaHeader(props: QuotaHeaderProps) {
  const {
    totalCount,
    loadedCount,
    attentionCount,
    signInCount = 0,
    attentionActive = false,
    onToggleAttention,
    refreshing,
    disableControls,
    onRefreshAll,
  } = props;
  const { t } = useTranslation();
  // 批量结果陆续落地时，「已加载」是页面上唯一滚动的数字
  const displayLoadedCount = useCountUp(loadedCount);

  const renderAttention = (key: 'meta_sign_in' | 'meta_attention', count: number) =>
    count > 0 && (
      <span className={styles.metaItem}>
        <span className={styles.metaDot} aria-hidden="true">
          ·
        </span>
        {onToggleAttention ? (
          <button
            type="button"
            className={`${styles.metaAttention} ${styles.metaAttentionButton}`}
            aria-pressed={attentionActive}
            title={t('quota_management.attention_show')}
            onClick={onToggleAttention}
          >
            {t(`quota_management.${key}`, { count })}
          </button>
        ) : (
          <span className={styles.metaAttention}>{t(`quota_management.${key}`, { count })}</span>
        )}
      </span>
    );

  return (
    <header className={styles.header}>
      <div className={styles.copy}>
        <h1 className={styles.title} data-reveal>
          {t('quota_management.title')}
        </h1>
        <p className={styles.meta} data-reveal>
          <span className={styles.metaTotal}>
            {t('quota_management.meta_credentials', { count: totalCount })}
          </span>
          {renderAttention('meta_sign_in', signInCount)}
          {/* Each separator travels with the item after it, so a wrap never strands a dot. */}
          <span className={styles.metaItem}>
            <span className={styles.metaDot} aria-hidden="true">
              ·
            </span>
            <span className={loadedCount > 0 ? styles.metaLoaded : styles.metaMuted}>
              {t('quota_management.meta_loaded', { count: displayLoadedCount })}
            </span>
          </span>
          {renderAttention('meta_attention', attentionCount)}
        </p>
      </div>
      <div className={styles.actions} data-reveal>
        <button
          type="button"
          className={styles.primaryAction}
          onClick={onRefreshAll}
          disabled={disableControls || refreshing}
          aria-busy={refreshing}
        >
          <IconRefreshCw size={14} className={refreshing ? styles.spinning : undefined} />
          {t(
            refreshing
              ? 'quota_management.refreshing_all_credentials'
              : 'quota_management.refresh_all_credentials'
          )}
        </button>
      </div>
    </header>
  );
}
