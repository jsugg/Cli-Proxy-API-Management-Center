import type { ClaudeQuotaWindow } from '@/types';

type UsageWindow = Pick<ClaudeQuotaWindow, 'id' | 'usedPercent' | 'resetAtMs'>;

const MODEL_SCOPED_WINDOW_IDS: ReadonlySet<string> = new Set([
  'seven-day-opus',
  'seven-day-sonnet',
  'seven-day-fable',
]);
const SHARED_WINDOW_IDS: ReadonlySet<string> = new Set(['five-hour', 'seven-day']);

const isPercent = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

/**
 * The provider blocks every model once an account's shared windows run out, so a
 * model-scoped window has no more room than they do: its effective usage is the
 * highest of its own and theirs. Shared windows past their reset no longer gate.
 */
export function effectiveClaudeUsedPercent(
  window: UsageWindow,
  accountWindows: readonly UsageWindow[],
  now: number
): number | null {
  const used = window.usedPercent;
  if (!MODEL_SCOPED_WINDOW_IDS.has(window.id) || !isPercent(used)) return used;
  return accountWindows.reduce((highest, shared) => {
    if (!SHARED_WINDOW_IDS.has(shared.id) || !isPercent(shared.usedPercent)) return highest;
    if (typeof shared.resetAtMs === 'number' && shared.resetAtMs <= now) return highest;
    return Math.max(highest, shared.usedPercent);
  }, used);
}
