import { useCallback } from 'react';
import { useNow } from '@/hooks/useNow';
import { useQuotaStore } from '@/stores/useQuotaStore';
import type { AuthFileItem } from '@/types';
import { readingFor, type AccountLimit } from '../accountLimit';

/** Limits shown by the quota readings this tab already holds; never starts a read. */
export function useAccountReadings(): (file: AuthFileItem) => AccountLimit | null {
  const now = useNow();
  const claudeQuota = useQuotaStore((state) => state.claudeQuota);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const antigravityQuota = useQuotaStore((state) => state.antigravityQuota);
  return useCallback(
    (file) => readingFor(file, { claudeQuota, codexQuota, antigravityQuota }, now),
    [antigravityQuota, claudeQuota, codexQuota, now]
  );
}
