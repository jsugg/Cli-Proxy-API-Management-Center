import { describe, expect, test } from 'bun:test';
import {
  classifyAuthFileAvailability,
  resolveSignIn,
  summarizeAvailability,
} from '@/features/authFiles/availability';
import { hasAuthFileStatusWarning } from '@/features/authFiles/constants';
import { sortAuthFiles } from '@/features/authFiles/logic';
import { limitFromReading, readingFor } from '@/features/quota/accountLimit';
import { selectAutoRevalidateTargets } from '@/features/quota/autoRevalidate';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { partitionFirst } from '@/utils/helpers';
import type { AuthFileCooldown, AuthFileItem } from '@/types/authFile';
import type { AntigravityQuotaState, ClaudeQuotaState, CodexQuotaState } from '@/types';

const now = Date.parse('2026-12-21T12:00:00Z');
const hour = 3600_000;
const file = (patch: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name: 'account.json',
  type: 'antigravity',
  provider: 'antigravity',
  status: 'active',
  ...patch,
});
const cooldown = (patch: Partial<AuthFileCooldown>): AuthFileCooldown => ({
  scope: 'model',
  modelKey: 'gemini-high',
  reason: 'quota',
  retryAt: '',
  remainingSeconds: 7200,
  ...patch,
});
// As the hub reports a seat whose Gemini group alone is spent.
const oneGroupOut = file({
  status: 'error',
  unavailable: true,
  quota_blocked: true,
  statusMessage: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}',
  cooldownSnapshot: { receivedAtMs: now, records: [cooldown({})] },
});
const antigravity = (gemini: number, claude: number): AntigravityQuotaState => ({
  status: 'success',
  observedAt: new Date(now - 60_000).toISOString(),
  groups: [
    ['gemini-models', gemini, 5],
    ['claude-and-gpt-models', claude, 9],
  ].map(([id, remainingFraction, hours]) => ({
    id: String(id),
    label: String(id),
    buckets: [
      {
        id: 'w',
        label: 'Weekly',
        window: 'weekly',
        remainingFraction: Number(remainingFraction),
        resetAtMs: now + Number(hours) * hour,
      },
    ],
  })),
});
const window = (id: string, usedPercent: number, resetHours: number) => ({
  id,
  label: id,
  usedPercent,
  resetLabel: '',
  resetAtMs: now + resetHours * hour,
});
const claude = (windows: ClaudeQuotaState['windows']): ClaudeQuotaState => ({
  status: 'success',
  observedAt: new Date(now - 60_000).toISOString(),
  windows,
});

describe('limits seen in a quota reading', () => {
  test('a spent account window limits the whole account until every spent window renews', () => {
    expect(
      limitFromReading(
        'claude',
        claude([window('five-hour', 100, 2), window('seven-day', 100, 40)]),
        now
      )
    ).toEqual({ scope: 'account', availableAt: now + 40 * hour });
  });

  test('a spent model window leaves the account usable', () => {
    expect(
      limitFromReading(
        'claude',
        claude([window('seven-day', 40, 40), window('seven-day-fable', 100, 30)]),
        now
      )
    ).toEqual({ scope: 'some_models', availableAt: now + 30 * hour });
  });

  test('a window that already renewed, or enabled extra usage, is no limit', () => {
    expect(limitFromReading('claude', claude([window('seven-day', 100, -1)]), now)).toBeNull();
    expect(
      limitFromReading(
        'claude',
        {
          ...claude([window('seven-day', 100, 40)]),
          extraUsage: { isEnabled: true, spendLimitReached: false } as never,
        },
        now
      )
    ).toBeNull();
  });

  test('codex account windows count, its separate code-review windows do not', () => {
    const codex = (windows: CodexQuotaState['windows']) =>
      ({ ...claude(windows) }) as unknown as CodexQuotaState;
    expect(limitFromReading('codex', codex([window('weekly', 100, 40)]), now)?.scope).toBe(
      'account'
    );
    expect(
      limitFromReading(
        'codex',
        codex([window('weekly', 10, 40), window('code-review-weekly', 100, 40)]),
        now
      )?.scope
    ).toBe('some_models');
  });

  test('antigravity is out only when every model group is out', () => {
    expect(limitFromReading('antigravity', antigravity(0, 1), now)).toEqual({
      scope: 'some_models',
      availableAt: now + 5 * hour,
    });
    expect(limitFromReading('antigravity', antigravity(0, 0), now)).toEqual({
      scope: 'account',
      availableAt: now + 5 * hour,
    });
    expect(limitFromReading('antigravity', antigravity(0.4, 1), now)).toBeNull();
  });

  test('no reading means no claim', () => {
    expect(limitFromReading('claude', undefined, now)).toBeNull();
    expect(limitFromReading('claude', { status: 'error' }, now)).toBeNull();
    expect(readingFor(file({ type: 'unknown', provider: 'unknown' }), {} as never, now)).toBeNull();
  });
});

describe('account status', () => {
  test('one spent model group does not make the account unavailable', () => {
    const result = classifyAuthFileAvailability(oneGroupOut, now);
    expect(result).toEqual({ state: 'available', partial: true, availableAt: now + 2 * hour });
    expect(hasAuthFileStatusWarning(oneGroupOut)).toBe(false);
    const { available, limited } = summarizeAvailability([oneGroupOut], now);
    expect([available, limited]).toEqual([1, 0]);
  });

  test('the reading decides when every group turns out to be spent', () => {
    const limit = limitFromReading('antigravity', antigravity(0, 0), now);
    expect(classifyAuthFileAvailability(oneGroupOut, now, limit)).toEqual({
      state: 'limited',
      availableAt: now + 5 * hour,
    });
  });

  test('an account-wide limit body still limits the account, whatever the timers list', () => {
    const codex = file({
      ...oneGroupOut,
      type: 'codex',
      statusMessage: '{"error":{"type":"usage_limit_reached"}}',
    });
    expect(classifyAuthFileAvailability(codex, now).state).toBe('limited');
  });

  test('an active account whose reading is spent is limited, not available', () => {
    const limit = limitFromReading('claude', claude([window('seven-day', 100, 40)]), now);
    expect(classifyAuthFileAvailability(file({ type: 'claude' }), now, limit)).toEqual({
      state: 'limited',
      availableAt: now + 40 * hour,
    });
    expect(summarizeAvailability([file({ type: 'claude' })], now, () => limit)).toMatchObject({
      available: 0,
      limited: 1,
      nextAvailableAt: now + 40 * hour,
    });
  });

  test('a reading never hides a sign-in problem or a disabled account', () => {
    const limit = { scope: 'account', availableAt: null } as const;
    expect(classifyAuthFileAvailability(file({ requires_sign_in: true }), now, limit).state).toBe(
      'attention'
    );
    expect(classifyAuthFileAvailability(file({ disabled: true }), now, limit).state).toBe(
      'disabled'
    );
  });
});

describe('accounts that need sign-in', () => {
  const since = '2026-12-12T08:00:00Z';
  const expired = file({ name: 'z.json', requires_sign_in: true, sign_in_required_since: since });
  // An older hub kept retrying a dead grant and never set requires_sign_in.
  const deadGrant = file({
    name: 'y.json',
    status: 'error',
    unavailable: true,
    refresh_error: { code: 'invalid_grant', http_status: 400 },
  });

  test('are recognised with the time it began, on either hub', () => {
    expect(resolveSignIn(expired)).toEqual({ required: true, since: Date.parse(since) });
    expect(
      resolveSignIn(file({ requires_sign_in: true, renewal_event: { occurred_at: since } }))
    ).toEqual({ required: true, since: Date.parse(since) });
    expect(resolveSignIn(deadGrant)).toEqual({ required: true, since: null });
  });

  test('do not include disabled accounts or a grant whose access token still works', () => {
    expect(resolveSignIn({ ...expired, disabled: true }).required).toBe(false);
    expect(resolveSignIn({ ...deadGrant, unavailable: false }).required).toBe(false);
    expect(
      resolveSignIn(file({ refresh_error: { code: 'timeout' }, unavailable: true })).required
    ).toBe(false);
  });

  test('are counted apart and listed first in every order', () => {
    const files = [file({ name: 'a.json', priority: 9 }), expired, deadGrant];
    expect(summarizeAvailability(files, now)).toMatchObject({ signIn: 2, attention: 2 });
    for (const mode of ['default', 'az', 'priority'] as const) {
      expect(
        sortAuthFiles(files, mode)
          .map((item) => item.name)
          .slice(0, 2)
          .sort()
      ).toEqual(['y.json', 'z.json']);
    }
    const entries = files.map((item) => ({ file: item, type: 'antigravity' })) as QuotaFileEntry[];
    expect(
      partitionFirst(entries, (entry) => resolveSignIn(entry.file).required).map(
        (entry) => entry.file.name
      )
    ).toEqual(['z.json', 'y.json', 'a.json']);
  });

  test('cost no automatic provider read', () => {
    const entries = [{ file: expired, type: 'antigravity' }] as QuotaFileEntry[];
    expect(
      selectAutoRevalidateTargets(entries, {
        stateFor: () => undefined,
        session: 1,
        fileGenerations: {},
        nowMs: now,
        journal: new Map(),
      })
    ).toEqual([]);
  });
});
