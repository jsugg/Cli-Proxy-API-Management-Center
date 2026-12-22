import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { QuotaReadFailure } from '@/types';
import { Button } from '@/components/ui/Button';
import { formatInstantShort, formatRelativeFreshness, formatRelativeInstant } from '@/utils/quota';
import styles from './QuotaReadNotice.module.scss';

const retryText = (t: TFunction, retryAt: number, now: number, language?: string) =>
  t('quota_failure.retry_at', {
    relative: formatRelativeInstant(retryAt, now, language),
    time: formatInstantShort(retryAt),
  });

/** A reset was spent and its effect has not been read yet; never an error. */
export function QuotaResetPending({ retryAt, now }: { retryAt?: number | null; now: number }) {
  const { t, i18n } = useTranslation();
  return (
    <div className={styles.notice} data-tone="success" role="status">
      <p>
        {t('quota_failure.reset_done')}
        {typeof retryAt === 'number' &&
          retryAt > now &&
          ` ${retryText(t, retryAt, now, i18n.resolvedLanguage)}`}
      </p>
    </div>
  );
}

export interface QuotaReadNoticeProps {
  failure: QuotaReadFailure;
  now: number;
  /** Epoch ms when the sign-in stopped working, if known. */
  since?: number | null;
  /** Time of the reading still shown below the notice, if any. */
  observedAt?: string | null;
  /** Offered only for an expired sign-in; absent when the panel cannot start one. */
  onSignIn?: () => void;
  signInDisabled?: boolean;
}

/** Why the last quota read failed, what to do about it, and how old the shown reading is. */
export function QuotaReadNotice({
  failure,
  now,
  since,
  observedAt,
  onSignIn,
  signInDisabled = false,
}: QuotaReadNoticeProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const { kind, status, retryAt } = failure;
  const expired = kind === 'sign_in_required';
  const cause =
    expired && since
      ? t('quota_failure.sign_in_required_since', {
          relative: formatRelativeInstant(Math.min(since, now), now, language),
        })
      : kind === 'provider_error' && status !== undefined
        ? t('quota_failure.provider_error_status', { status })
        : t(`quota_failure.${kind}`);
  const action =
    retryAt !== null && retryAt > now
      ? retryText(t, retryAt, now, language)
      : kind === 'rate_limited' || kind === 'provider_error'
        ? t('quota_failure.retry_later')
        : null;
  const observedMs = Date.parse(observedAt ?? '');

  return (
    <div className={styles.notice} data-tone={expired ? 'error' : 'warning'} role="alert">
      <p>
        {cause}
        {action && ` ${action}`}
      </p>
      {Number.isFinite(observedMs) && (
        <p className={styles.age}>
          {t('quota_failure.last_reading', {
            relative: formatRelativeFreshness(Math.min(observedMs, now), now, language),
          })}
        </p>
      )}
      {expired && onSignIn && (
        <Button
          type="button"
          size="sm"
          className={styles.signIn}
          onClick={onSignIn}
          disabled={signInDisabled}
          aria-haspopup="dialog"
        >
          {t('quota_failure.sign_in')}
        </Button>
      )}
    </div>
  );
}
