import { describe, expect, test } from 'bun:test';
import { buildQuotaPools, maskQuotaIdentity } from '../src/features/quota/pool';
import type { TFunction } from 'i18next';
import { buildClaudeQuotaWindows } from '../src/features/quota/providers/claude/data';
import { buildCodexQuotaWindows } from '../src/features/quota/providers/codex/data';
import type { AntigravityQuotaState, ClaudeQuotaState } from '../src/types';
import { buildAntigravityQuotaGroups } from '../src/utils/quota/builders';

const now = Date.parse('2026-11-16T12:00:00Z');
const entry = (name: string) => ({ type: 'claude' as const, file: { name, type: 'claude' } });
const quota = (
  usedPercent: number | null,
  extra: Partial<ClaudeQuotaState> = {}
): ClaudeQuotaState => ({
  status: 'success',
  observedAt: new Date(now).toISOString(),
  windows: [
    {
      id: 'seven-day',
      label: 'Weekly',
      usedPercent,
      periodHours: 168,
      resetLabel: '',
      resetAtMs: now + 1000,
    },
  ],
  ...extra,
});

describe('quota pool summaries', () => {
  test.each(['claude', 'codex'] as const)(
    '%s omits null provider slots after successful loads',
    (provider) => {
      const t = ((key: string) => key) as TFunction;
      const windows =
        provider === 'claude'
          ? buildClaudeQuotaWindows(
              {
                five_hour: null,
                seven_day: { utilization: 20, resets_at: new Date(now + 1000).toISOString() },
              },
              t
            )
          : buildCodexQuotaWindows(
              {
                rate_limit: {
                  primary_window: null,
                  secondary_window: {
                    used_percent: 20,
                    limit_window_seconds: 604800,
                    reset_at: (now + 1000) / 1000,
                  },
                },
              },
              t
            );
      const entries = ['a', 'b', 'c'].map((name) => ({
        type: provider,
        file: { name, type: provider },
      }));
      const pool = buildQuotaPools(entries, () => quota(20, { windows }), now)[0];
      expect(pool.total).toBe(3);
      expect(pool.windows.map((window) => window.id)).toEqual([
        provider === 'claude' ? 'seven-day' : 'weekly',
      ]);
    }
  );

  test.each(['claude', 'codex'] as const)(
    '%s retains only remembered reported limits as unknown during refresh',
    (provider) => {
      const entries = [{ type: provider, file: { name: 'a', type: provider } }];
      const windows = [{ ...quota(20).windows[0], id: 'weekly-only' }];
      const previous = buildQuotaPools(entries, () => quota(20, { windows }), now)[0];
      const remembered = { [provider]: previous.windows };
      const snapshot = JSON.stringify(remembered);
      const loading = () => quota(null, { status: 'loading', windows: [] });
      const pool = buildQuotaPools(entries, loading, now, remembered)[0];
      expect(pool.total).toBe(1);
      expect(pool.windows).toEqual([
        { ...previous.windows[0], known: 0, remainingPercent: null, nextResetAtMs: null },
      ]);
      expect(JSON.stringify(remembered)).toBe(snapshot);
      expect(buildQuotaPools(entries, loading, now, { [provider]: [] })[0].windows).toEqual([]);
      expect(buildQuotaPools(entries, loading, now)[0].windows).toHaveLength(2);
      expect(
        buildQuotaPools(entries, () => quota(20, { windows: [] }), now, remembered)[0].windows
      ).toEqual([]);
    }
  );

  test('one reported short window retains coverage of all three enabled credentials', () => {
    const short = { ...quota(20).windows[0], id: 'five-hour', periodHours: 5 };
    const pool = buildQuotaPools(
      [entry('a'), entry('b'), entry('c')],
      (item) => quota(20, item.file.name === 'a' ? { windows: [short] } : {}),
      now
    )[0];
    expect(pool.total).toBe(3);
    expect(pool.windows.find((window) => window.id === 'five-hour')).toMatchObject({
      known: 1,
      remainingPercent: 80,
    });
  });

  test('a reported stale short window remains unknown', () => {
    const short = { ...quota(20).windows[0], id: 'five-hour', periodHours: 5 };
    const pool = buildQuotaPools(
      [entry('a'), entry('b'), entry('c')],
      (item) => quota(20, item.file.name === 'a' ? { windows: [short], stale: true } : {}),
      now
    )[0];
    expect(pool.total).toBe(3);
    expect(pool.windows.find((window) => window.id === 'five-hour')).toMatchObject({
      known: 0,
      remainingPercent: null,
      nextResetAtMs: null,
    });
  });

  test.each(['claude', 'codex'] as const)(
    '%s keeps unknown placeholders until any account succeeds',
    (provider) => {
      const entries = ['a', 'b', 'c'].map((name) => ({
        type: provider,
        file: { name, type: provider },
      }));
      const pool = buildQuotaPools(
        entries,
        (item) =>
          item.file.name === 'a' ? undefined : quota(20, { status: 'loading', windows: [] }),
        now
      )[0];
      expect(pool.total).toBe(3);
      expect(pool.windows.map((window) => window.id)).toEqual([
        'five-hour',
        provider === 'claude' ? 'seven-day' : 'weekly',
      ]);
      expect(
        pool.windows.every((window) => window.known === 0 && window.remainingPercent === null)
      ).toBeTrue();
    }
  );

  test('successful empty windows remove placeholders and failed states cannot add limits', () => {
    const pool = buildQuotaPools(
      [entry('a'), entry('b')],
      (item) =>
        item.file.name === 'a' ? quota(20, { windows: [] }) : quota(20, { status: 'error' }),
      now
    )[0];
    expect(pool.total).toBe(2);
    expect(pool.windows).toEqual([]);
  });

  test.each([0, 100])('keeps a measured endpoint distinct from unknown: %s used', (used) => {
    const weekly = buildQuotaPools([entry('a')], () => quota(used), now)[0].windows.find(
      (window) => window.id === 'seven-day'
    );
    expect(weekly?.known).toBe(1);
    expect(weekly?.remainingPercent).toBe(100 - used);
  });

  test('invalid durations are unknown rather than displayed as real window lengths', () => {
    const state = quota(20, { windows: [{ ...quota(20).windows[0], periodHours: Infinity }] });
    const pool = buildQuotaPools([entry('a')], () => state, now)[0];
    expect(
      pool.windows.every(
        (window) => window.periodHours === null || Number.isFinite(window.periodHours)
      )
    ).toBeTrue();
    expect(pool.windows.every((window) => window.remainingPercent === null)).toBeTrue();
  });
  test('an untouched window without a reset time is a full one, not an unknown one', () => {
    const untouched = { ...quota(0).windows[0], resetAtMs: null };
    const read = (used: number) =>
      buildQuotaPools(
        [entry('a')],
        () => quota(0, { windows: [{ ...untouched, usedPercent: used }] }),
        now
      )[0].windows[0];
    expect(read(0)).toMatchObject({ known: 1, remainingPercent: 100, nextResetAtMs: null });
    expect(read(40)).toMatchObject({ known: 0, remainingPercent: null });
  });

  test('reports an unweighted mean, coverage and nearest reset without summing capacity', () => {
    const entries = [entry('a'), entry('b'), entry('unloaded')];
    const states = { a: quota(20), b: quota(60) };
    const pool = buildQuotaPools(
      entries,
      (item) => states[item.file.name as keyof typeof states],
      now
    )[0];
    const weekly = pool.windows.find((window) => window.id === 'seven-day');
    expect(pool.total).toBe(3);
    expect(weekly?.known).toBe(2);
    expect(weekly?.remainingPercent).toBe(60);
    expect(weekly?.nextResetAtMs).toBe(now + 1000);
  });

  test.each([
    quota(null),
    quota(Number.NaN),
    quota(-1),
    quota(101),
    quota(30, { stale: true }),
    quota(30, { status: 'loading' }),
    quota(30, { status: 'error' }),
    quota(30, { observedAt: null }),
    quota(30, { observedAt: new Date(now - 16 * 60_000).toISOString() }),
    quota(30, { observedAt: new Date(now + 1000).toISOString() }),
    quota(30, { windows: [{ ...quota(30).windows[0], resetAtMs: now }] }),
  ])('never treats invalid, stale, failed or expired observations as full/zero', (state) => {
    const weekly = buildQuotaPools([entry('a')], () => state, now)[0].windows.find(
      (window) => window.id === 'seven-day'
    );
    expect(weekly?.known).toBe(0);
    expect(weekly?.remainingPercent).toBeNull();
    expect(weekly?.nextResetAtMs).toBeNull();
  });

  test('keeps model limits and unequal periods separate, deduplicates credentials', () => {
    const model = { ...quota(20).windows[0], id: 'seven-day-opus', label: 'Opus' };
    const pools = buildQuotaPools(
      [entry('a'), entry('a'), entry('b')],
      (item) =>
        item.file.name === 'a'
          ? quota(20, { windows: [...quota(20).windows, model] })
          : quota(40, { windows: [{ ...quota(40).windows[0], periodHours: 24 }] }),
      now
    );
    expect(pools[0].total).toBe(2);
    expect(pools[0].windows.filter((window) => window.known > 0)).toHaveLength(3);
  });

  test("Fable averages each account's own usage, independent of the weekly window", () => {
    const t = ((key: string) => key) as TFunction;
    const reset = new Date(now + 3 * 86_400_000).toISOString();
    const account = (weeklyUsed: number, fableUsed: number): ClaudeQuotaState =>
      quota(null, {
        windows: buildClaudeQuotaWindows(
          {
            seven_day: { utilization: weeklyUsed, resets_at: reset },
            limits: [
              {
                kind: 'weekly_scoped',
                percent: fableUsed,
                resets_at: reset,
                is_active: true,
                scope: { model: { id: null, display_name: 'Fable' } },
              },
            ],
          },
          t
        ),
      });
    const accounts: Record<string, ClaudeQuotaState> = {
      a: account(88, 100),
      c: account(100, 81),
      d: account(100, 56),
    };
    const pool = buildQuotaPools(
      Object.keys(accounts).map(entry),
      (item) => accounts[item.file.name],
      now
    )[0];
    const find = (id: string) => pool.windows.find((window) => window.id === id);

    expect(find('seven-day-fable')?.remainingPercent).toBe(21);
    expect(find('seven-day')?.remainingPercent).toBe(4);
  });

  test('disabled credentials are excluded even when supplied directly', () => {
    expect(
      buildQuotaPools(
        [{ ...entry('a'), file: { ...entry('a').file, disabled: true } }],
        () => quota(0),
        now
      )
    ).toEqual([]);
  });
});

describe('quota identity masking', () => {
  test('masks local email text in generic labels without changing ordinary names', () => {
    expect(maskQuotaIdentity('alice@example.com')).toBe('al…e@example.com');
    expect(maskQuotaIdentity('account.json · Alice@Example.com')).toBe(
      'account.json · Al…e@Example.com'
    );
    expect(maskQuotaIdentity('personal-account.json')).toBe('personal-account.json');
    expect(maskQuotaIdentity('josé@exämple.com')).toBe('j…é@exämple.com');
  });

  test('copilot pool counts unlimited seats and averages only limited buckets', () => {
    const copilot = (name: string, disabled = false) => ({
      type: 'copilot' as const,
      file: { name, type: 'copilot', disabled },
    });
    const reset = now + 5 * 86_400_000;
    const bucket = (id: string, unlimited: boolean, percent: number | null = null) => ({
      id: id as 'premium_interactions' | 'chat' | 'completions',
      unlimited,
      percentRemaining: percent,
      remaining: percent === null ? null : percent * 3,
      entitlement: percent === null ? null : 300,
    });
    const states: Record<string, unknown> = {
      business: {
        status: 'success',
        observedAt: new Date(now).toISOString(),
        data: {
          buckets: ['premium_interactions', 'chat', 'completions'].map((id) => bucket(id, true)),
          resetAtMs: reset,
          plan: 'business',
          login: 'a',
          creditsUsed: 1,
        },
      },
      pro: {
        status: 'success',
        observedAt: new Date(now).toISOString(),
        data: {
          buckets: [bucket('premium_interactions', false, 40), bucket('chat', true)],
          resetAtMs: reset + 1000,
          plan: 'individual',
          login: 'b',
          creditsUsed: null,
        },
      },
      stale: {
        status: 'success',
        observedAt: new Date(now - 60 * 60_000).toISOString(),
        data: {
          buckets: [bucket('premium_interactions', false, 0)],
          resetAtMs: reset,
          plan: null,
          login: null,
          creditsUsed: null,
        },
      },
    };
    const entries = [copilot('business'), copilot('pro'), copilot('stale'), copilot('off', true)];
    const [pool] = buildQuotaPools(entries, (item) => states[item.file.name] as never, now);
    expect(pool.provider).toBe('copilot');
    expect(pool.total).toBe(3);
    expect(pool.windows.map((w) => w.id)).toEqual(['premium_interactions', 'chat', 'completions']);
    expect(pool.windows[0]).toMatchObject({
      periodHours: null,
      periodKey: 'quota_pool.monthly',
      labelKey: 'copilot_quota.bucket_premium_interactions',
      known: 2,
      unlimited: 1,
      remainingPercent: 40,
      used: 180,
      entitlement: 300,
      nextResetAtMs: reset,
    });
    expect(pool.windows[1]).toMatchObject({ known: 2, unlimited: 2, remainingPercent: null });
    expect(pool.windows[2]).toMatchObject({ known: 1, unlimited: 1 });

    const mixed = buildQuotaPools(
      [copilot('business'), copilot('spent'), copilot('half')],
      (item) =>
        ({
          ...states.business,
          ...(item.file.name === 'business'
            ? {}
            : {
                data: {
                  ...(states.business as { data: object }).data,
                  buckets: [
                    {
                      ...bucket('premium_interactions', false, 0),
                      ...(item.file.name === 'half'
                        ? { percentRemaining: 50, remaining: 500, entitlement: 1000 }
                        : {}),
                    },
                  ],
                },
              }),
        }) as never,
      now
    )[0].windows[0];
    // Pooled from request counts: 500 left of 1,300, not mean(0%, 50%).
    expect(mixed).toMatchObject({
      known: 3,
      unlimited: 1,
      exhausted: 1,
      used: 800,
      entitlement: 1300,
    });
    expect(mixed.remainingPercent).toBeCloseTo((100 * 500) / 1300);

    const [empty] = buildQuotaPools([copilot('new')], () => undefined, now);
    expect(empty.windows.map((w) => [w.id, w.known])).toEqual([['premium_interactions', 0]]);
  });
});

describe('antigravity pool summary', () => {
  const antigravity = (name: string, disabled = false) => ({
    type: 'antigravity' as const,
    file: { name, type: 'antigravity', disabled },
  });
  const geminiWeeklyReset = now + 3 * 24 * 60 * 60_000;
  const reading = (
    geminiWeekly: number,
    geminiFiveHour: number,
    thirdPartyWeekly: number,
    observedAt = new Date(now).toISOString()
  ): AntigravityQuotaState => ({
    status: 'success',
    observedAt,
    groups: buildAntigravityQuotaGroups({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: geminiWeekly,
              resetTime: new Date(geminiWeeklyReset + geminiWeekly * 60_000).toISOString(),
            },
            {
              bucketId: 'gemini-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              remainingFraction: geminiFiveHour,
              resetTime: new Date(now + 5 * 60 * 60_000).toISOString(),
            },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            {
              bucketId: '3p-weekly',
              displayName: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingFraction: thirdPartyWeekly,
            },
            {
              bucketId: '3p-5h',
              displayName: 'Five Hour Limit Remaining',
              window: '5h',
              remainingFraction: 1,
            },
          ],
        },
      ],
    }),
  });

  test('pools raw remaining per group and window, counting spent and blocked seats', () => {
    const states: Record<string, AntigravityQuotaState> = {
      ultra: reading(0, 1, 1),
      pro: reading(0, 1, 1),
      lite: reading(0.9, 0.5, 1),
      old: reading(1, 1, 1, new Date(now - 60 * 60_000).toISOString()),
    };
    const entries = [
      antigravity('ultra'),
      antigravity('pro'),
      antigravity('lite'),
      antigravity('old'),
      antigravity('off', true),
    ];
    const [pool] = buildQuotaPools(entries, (item) => states[item.file.name], now);
    expect(pool.provider).toBe('antigravity');
    expect(pool.total).toBe(4);
    expect(pool.windows.map((w) => [w.id, w.labelKey, w.periodHours])).toEqual([
      ['gemini-models:5h', 'antigravity_quota.group_gemini_models', 5],
      ['gemini-models:weekly', 'antigravity_quota.group_gemini_models', 168],
      ['claude-and-gpt-models:5h', 'antigravity_quota.group_claude_gpt_models', 5],
      ['claude-and-gpt-models:weekly', 'antigravity_quota.group_claude_gpt_models', 168],
    ]);
    const [geminiFiveHour, geminiWeekly, thirdPartyFiveHour, thirdPartyWeekly] = pool.windows;
    // Two of three fresh seats spent their weekly Gemini limit: 30% pooled, next reset when theirs renews.
    expect(geminiWeekly).toMatchObject({ known: 3, exhausted: 2, blocked: 0 });
    expect(geminiWeekly.remainingPercent).toBeCloseTo(30);
    expect(geminiWeekly.nextResetAtMs).toBe(geminiWeeklyReset);
    // 5-hour stays raw; the seats it cannot serve are counted, not subtracted.
    expect(geminiFiveHour).toMatchObject({ known: 3, exhausted: 0, blocked: 2 });
    expect(geminiFiveHour.remainingPercent).toBeCloseTo(250 / 3);
    // Full windows without a running timer still count as observed.
    expect(thirdPartyWeekly).toMatchObject({
      known: 3,
      remainingPercent: 100,
      nextResetAtMs: null,
    });
    expect(thirdPartyFiveHour).toMatchObject({ known: 3, remainingPercent: 100 });
  });

  test('shows the usual unknown rows before the first reading', () => {
    const [pool] = buildQuotaPools([antigravity('new')], () => undefined, now);
    expect(pool.windows.map((w) => [w.id, w.known, w.remainingPercent])).toEqual([
      ['gemini-models:5h', 0, null],
      ['gemini-models:weekly', 0, null],
      ['claude-and-gpt-models:5h', 0, null],
      ['claude-and-gpt-models:weekly', 0, null],
    ]);
  });
});
