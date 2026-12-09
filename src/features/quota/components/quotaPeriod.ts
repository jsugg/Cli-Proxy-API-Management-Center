import type { TFunction } from 'i18next';

/** Whole-week and longer periods read better in days ("7d") than hours ("168h"). */
export const formatQuotaPeriod = (t: TFunction, hours: number): string =>
  hours >= 48 && hours % 24 === 0
    ? t('quota_pool.period_days', { days: hours / 24 })
    : t('quota_pool.period', { hours });
