import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { apiClient } from '@/services/api/client';
import { readSubscriptionQuota } from '@/services/api/subscriptionQuota';
import { needsRevalidation } from '@/features/quota/autoRevalidate';
import { lastReadFailed } from '@/features/quota/attention';
import { QuotaReadNotice } from '@/features/quota/components/QuotaReadNotice';
import { CLAUDE_CONFIG } from '@/features/quota/providers/claude/data';
import { ClaudeQuotaBody } from '@/features/quota/providers/claude/ClaudeQuotaBody';
import { nextRecoveryMs } from '@/features/quota/resetSchedule';
import { QUOTA_CLASS_KEYS, bindQuotaClasses } from '@/features/quota/types';
import { CODEX_CONFIG } from '@/features/quota/providers/codex/data';
import { COPILOT_CONFIG } from '@/features/quota/providers/copilot/data';
import { ANTIGRAVITY_CONFIG } from '@/features/quota/providers/antigravity/data';
import { shouldReadResetGrants } from '@/features/quota/providers/claude/resetGrantReads';
import type { QuotaAdapter, QuotaCardState } from '@/features/quota/providers';
import {
  failedQuotaState,
  isRetryBlocked,
  settledQuotaState,
  withBackgroundFailure,
} from '@/features/quota/readState';
import { useQuotaStore } from '@/stores/useQuotaStore';
import type { ClaudeQuotaState, QuotaReadFailure } from '@/types';
import { CLAUDE_PROFILE_URL } from '@/utils/quota';
import fixture from './fixtures/claude-oauth-usage.json';

const now = Date.parse('2026-12-21T12:00:00Z');
const observedAt = '2026-12-21T11:48:00Z';
const retryAt = '2026-12-21T12:09:00Z';
const claudeFile = { name: 'claude-a.json', type: 'claude', authIndex: 'idx-a' };
const t = i18n.cloneInstance({ lng: 'en' });
const grantBlock = {
  eligible: true,
  at_limit: true,
  next_grant_id: 'g1',
  grants: [
    {
      id: 'g1',
      label: 'Launch reset',
      resets_total: 1,
      resets_left: 1,
      usable_now: true,
      use_requires_limit: true,
      clears: ['seven_day'],
      percent_used: { seven_day: 100 },
    },
  ],
};

const hubError = (status: number | undefined, apiCode?: string, data?: unknown) =>
  Object.assign(new Error('raw detail'), { status, apiCode, data });
const answer = (extra: Record<string, unknown> = {}, provider = 'claude', authIndex = 'idx-a') => ({
  provider,
  auth_index: authIndex,
  observed_at: observedAt,
  quota: fixture,
  ...extra,
});
const mockHub = (quota: () => unknown) => {
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  return spyOn(apiClient, 'post').mockImplementation(async (path) => {
    if (path === '/credentials/quota') return quota();
    return { status_code: 200, header: {}, body: '{"account":{"has_claude_max":true}}' };
  });
};
const pathsOf = (post: ReturnType<typeof mockHub>) => post.mock.calls.map(([path]) => path);

beforeEach(() => useQuotaStore.getState().clearQuotaCache());
afterEach(() => mock.restore());

describe('why a quota read failed', () => {
  test.each([
    [
      'expired sign-in seen by the provider',
      hubError(502, 'quota_read_failed', { upstream_status: 401 }),
      { kind: 'sign_in_required', status: 401, retryAt: null },
    ],
    [
      'credential the hub knows is signed out',
      hubError(400, 'sign_in_required', {}),
      { kind: 'sign_in_required', status: undefined, retryAt: null },
    ],
    [
      'provider rate limit with a retry time',
      hubError(502, 'quota_read_failed', { upstream_status: 429, retry_at: retryAt }),
      { kind: 'rate_limited', status: 429, retryAt: Date.parse(retryAt) },
    ],
    [
      'provider rate limit on an older hub',
      hubError(502, 'quota_read_failed', { upstream_status: 429 }),
      { kind: 'rate_limited', status: 429, retryAt: null },
    ],
    [
      'provider outage',
      hubError(502, 'quota_read_failed', { upstream_status: 503 }),
      { kind: 'provider_error', status: 503, retryAt: null },
    ],
    [
      'provider that never answered',
      hubError(502, 'quota_read_failed', {}),
      { kind: 'provider_error', status: undefined, retryAt: null },
    ],
    [
      'hub that did not answer',
      hubError(undefined),
      { kind: 'hub_unreachable', status: undefined, retryAt: null },
    ],
    [
      'gateway in front of a dead hub',
      hubError(502),
      { kind: 'hub_unreachable', status: 502, retryAt: null },
    ],
  ] as const)('%s', async (_name, error, expected) => {
    mockHub(() => {
      throw error;
    });
    const caught = await readSubscriptionQuota('claude', 'idx-a', 'claude-a.json').catch(
      (reason: unknown) => reason
    );
    expect((caught as { failure?: QuotaReadFailure }).failure).toEqual(expected);
  });

  test('a hub problem that is none of these keeps its own message', async () => {
    mockHub(() => {
      throw hubError(404, 'credential_not_found');
    });
    const caught = await readSubscriptionQuota('claude', 'idx-a', 'claude-a.json').catch(
      (reason: unknown) => reason
    );
    expect(caught).toMatchObject({ status: 404 });
    expect((caught as { failure?: QuotaReadFailure }).failure).toBeUndefined();
  });

  test('a stale answer carries the reading and the reason it is stale', async () => {
    mockHub(() => answer({ stale: true, upstream_status: 429, retry_at: retryAt }));
    const reading = await readSubscriptionQuota('claude', 'idx-a', 'claude-a.json');
    expect(reading.observedAt).toBe(observedAt);
    expect(reading.failure).toEqual({
      kind: 'rate_limited',
      status: 429,
      retryAt: Date.parse(retryAt),
    });
  });

  test('a fresh answer, or one from an older hub, has no failure', async () => {
    mockHub(() => answer({ stale: false }));
    expect((await readSubscriptionQuota('claude', 'idx-a', 'f')).failure).toBeUndefined();
    mock.restore();
    mockHub(() => answer());
    expect((await readSubscriptionQuota('claude', 'idx-a', 'f')).failure).toBeUndefined();
  });

  test('asks the hub for a new read only on an explicit refresh', async () => {
    const post = mockHub(() => answer());
    await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t);
    expect(post).toHaveBeenCalledWith('/credentials/quota', { auth_index: 'idx-a' });
    post.mockClear();
    await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t, { refresh: true });
    expect(post).toHaveBeenCalledWith('/credentials/quota', { auth_index: 'idx-a', refresh: true });
  });

  test.each([
    ['claude', CLAUDE_CONFIG],
    ['codex', CODEX_CONFIG],
    ['antigravity', ANTIGRAVITY_CONFIG],
    ['copilot', COPILOT_CONFIG],
  ] as const)('%s reads pass the reason on to the card state', async (type, config) => {
    mockHub(() => {
      throw hubError(502, 'quota_read_failed', { upstream_status: 429, retry_at: retryAt });
    });
    const file = { name: `${type}.json`, type, provider: type, authIndex: 'idx-a' };
    const error = await config.fetchQuota(file, t.t).catch((reason: unknown) => reason);
    const state = failedQuotaState(config as unknown as QuotaAdapter, error, t.t);
    expect(state).toMatchObject({
      status: 'error',
      failure: { kind: 'rate_limited', status: 429, retryAt: Date.parse(retryAt) },
    });
  });
});

describe('provider reads behind one account card', () => {
  test('a failed usage read never spends the plan read', async () => {
    const post = mockHub(() => {
      throw hubError(502, 'quota_read_failed', { upstream_status: 429 });
    });
    await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t).catch(() => undefined);
    expect(pathsOf(post)).toEqual(['/credentials/quota']);
  });

  test('a stale answer does not spend the plan read either', async () => {
    const post = mockHub(() => answer({ stale: true, upstream_status: 429, retry_at: retryAt }));
    await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t, { refresh: true });
    expect(pathsOf(post)).toEqual(['/credentials/quota']);
  });

  test('a known plan is not read again until the owner refreshes', async () => {
    const post = mockHub(() => answer());
    const first = await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t);
    useQuotaStore
      .getState()
      .setClaudeQuota({ [claudeFile.name]: CLAUDE_CONFIG.buildSuccessState(first) });
    post.mockClear();
    const second = await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t);
    expect(second.planType).toBe('plan_max');
    expect(pathsOf(post)).toEqual(['/credentials/quota']);
    post.mockClear();
    await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t, { refresh: true });
    expect(post).toHaveBeenCalledWith(
      '/requests/api-call',
      expect.objectContaining({ url: CLAUDE_PROFILE_URL }),
      undefined
    );
  });

  test('reset grants come from the hub when it supplies them', async () => {
    mockHub(() => answer({ reset_grants: grantBlock }));
    const supplied = await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t);
    expect(supplied.resetGrants?.grants[0]).toMatchObject({ id: 'g1', resetsLeft: 1 });
    mock.restore();
    mockHub(() => answer({ reset_grants: null }));
    expect((await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t)).resetGrants).toBeNull();
    mock.restore();
    mockHub(() => answer());
    expect((await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t)).resetGrants).toBeUndefined();
  });

  test('the separate reset read is only an older-hub fallback that can still succeed', () => {
    const state = (patch: Partial<ClaudeQuotaState>): ClaudeQuotaState => ({
      status: 'success',
      windows: [],
      ...patch,
    });
    const limited: QuotaReadFailure = { kind: 'rate_limited', status: 429, retryAt: null };
    expect(shouldReadResetGrants(state({}), false, now)).toBe(true);
    expect(shouldReadResetGrants(state({ resetGrants: null }), false, now)).toBe(false);
    expect(
      shouldReadResetGrants(
        state({ failure: { kind: 'sign_in_required', retryAt: null } }),
        false,
        now
      )
    ).toBe(false);
    // A rate limit is not made worse for grants the card already shows.
    expect(shouldReadResetGrants(state({ failure: limited }), true, now)).toBe(false);
    expect(shouldReadResetGrants(state({ failure: limited }), false, now)).toBe(true);
    expect(
      shouldReadResetGrants(state({ failure: { ...limited, retryAt: now + 60_000 } }), false, now)
    ).toBe(false);
  });
});

describe('the last good reading outlives a failed refresh', () => {
  const failure: QuotaReadFailure = { kind: 'rate_limited', status: 429, retryAt: now + 540_000 };

  test('claude keeps windows, plan and manual resets', async () => {
    mockHub(() => answer({ reset_grants: grantBlock }));
    const store = useQuotaStore.getState();
    const good = CLAUDE_CONFIG.buildSuccessState(await CLAUDE_CONFIG.fetchQuota(claudeFile, t.t));
    store.setClaudeQuota({ [claudeFile.name]: good });
    store.setClaudeQuota({ [claudeFile.name]: CLAUDE_CONFIG.buildLoadingState() });
    store.setClaudeQuota({
      [claudeFile.name]: { ...CLAUDE_CONFIG.buildErrorState('x', 429), failure },
    });
    const kept = useQuotaStore.getState().claudeQuota[claudeFile.name];
    expect(kept).toMatchObject({ status: 'error', stale: true, failure, observedAt });
    expect(kept.windows).toBe(good.windows);
    expect(kept.resetGrants).toBe(good.resetGrants);
  });

  test('codex, antigravity and copilot keep theirs too', () => {
    const store = useQuotaStore.getState();
    const codex = {
      ...CODEX_CONFIG.buildLoadingState(),
      status: 'success' as const,
      observedAt,
      planType: 'pro',
      rateLimitResetCreditsAvailableCount: 1,
    };
    store.setCodexQuota({ a: codex });
    store.setCodexQuota({ a: CODEX_CONFIG.buildLoadingState() });
    store.setCodexQuota({ a: { ...CODEX_CONFIG.buildErrorState('x', 429), failure } });
    expect(useQuotaStore.getState().codexQuota.a).toMatchObject({
      status: 'error',
      observedAt,
      planType: 'pro',
      rateLimitResetCreditsAvailableCount: 1,
      failure,
    });

    const groups = [{ id: 'g', label: 'Gemini', buckets: [] }];
    store.setAntigravityQuota({ a: { status: 'success', groups, observedAt } });
    store.setAntigravityQuota({ a: ANTIGRAVITY_CONFIG.buildErrorState('x', 500) });
    expect(useQuotaStore.getState().antigravityQuota.a).toMatchObject({ status: 'error', groups });

    const data = COPILOT_CONFIG.buildSuccessState({ observedAt, data: null as never });
    store.setCopilotQuota({ a: data });
    store.setCopilotQuota({ a: COPILOT_CONFIG.buildErrorState('x', 500) });
    expect(useQuotaStore.getState().copilotQuota.a.observedAt).toBe(observedAt);
  });

  test('a first read that fails invents no reading', () => {
    useQuotaStore.getState().setCodexQuota({ a: CODEX_CONFIG.buildErrorState('x', 500) });
    expect(useQuotaStore.getState().codexQuota.a.observedAt).toBeUndefined();
  });

  test('a stale hub answer stays a usable reading, marked with its cause', () => {
    const adapter = CLAUDE_CONFIG as unknown as QuotaAdapter;
    const data = { windows: [], dollarWindows: [], observedAt, failure };
    expect(settledQuotaState(adapter, data)).toMatchObject({ status: 'success', failure });
    expect(settledQuotaState(adapter, { ...data, failure: undefined }).failure).toBeUndefined();
  });

  test('a failed background read marks the reading instead of hiding the failure', () => {
    const previous = { status: 'success', observedAt } as QuotaCardState;
    const failed = { status: 'error', error: 'x', failure } as QuotaCardState;
    expect(withBackgroundFailure(previous, failed)).toMatchObject({
      status: 'success',
      observedAt,
      failure,
    });
    expect(lastReadFailed(withBackgroundFailure(previous, failed))).toBe(true);
    expect(lastReadFailed(previous)).toBe(false);
  });
});

describe('retry timing', () => {
  const failed = (retry: number | null, kind: QuotaReadFailure['kind'] = 'rate_limited') =>
    ({ status: 'error', failure: { kind, retryAt: retry } }) as QuotaCardState;

  test('nothing is read before the time the provider asked for', () => {
    expect(isRetryBlocked(failed(now + 1), now)).toBe(true);
    expect(isRetryBlocked(failed(now), now)).toBe(false);
    expect(isRetryBlocked(failed(null), now)).toBe(false);
    expect(needsRevalidation(failed(now + 1), now)).toBe(false);
    // Once that time passes the card recovers by itself.
    expect(needsRevalidation(failed(now), now)).toBe(true);
    const old = { status: 'success', observedAt: '2026-12-21T11:00:00Z' } as QuotaCardState;
    expect(needsRevalidation(old, now)).toBe(true);
    expect(needsRevalidation({ ...old, failure: failed(now + 1).failure }, now)).toBe(false);
  });

  test('an expired sign-in is never retried automatically', () => {
    expect(needsRevalidation(failed(now, 'sign_in_required'), now)).toBe(false);
  });
});

describe('failure notice', () => {
  const render = (
    failure: QuotaReadFailure,
    props: Partial<Parameters<typeof QuotaReadNotice>[0]> = {}
  ) =>
    renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: t },
        createElement(QuotaReadNotice, { failure, now, ...props })
      )
    );

  test('an expired sign-in says since when and offers Sign in', () => {
    const markup = render(
      { kind: 'sign_in_required', retryAt: null },
      { since: now - 9 * 86_400_000, onSignIn: () => {} }
    );
    expect(markup).toContain('Sign-in expired');
    expect(markup).toContain('9d ago');
    expect(markup).toMatch(/<button[^>]*>.*Sign in.*<\/button>/);
  });

  test('a rate limit names the provider and the retry time, and the age of the reading', () => {
    const markup = render(
      { kind: 'rate_limited', status: 429, retryAt: now + 9 * 60_000 },
      { observedAt, onSignIn: () => {} }
    );
    expect(markup).toContain('rate-limited');
    expect(markup).toContain('in 9m');
    expect(markup).toContain('12 minutes ago');
    expect(markup).not.toContain('<button');
  });

  test('provider and hub failures read differently', () => {
    expect(render({ kind: 'provider_error', status: 503, retryAt: null })).toContain('HTTP 503');
    expect(render({ kind: 'provider_error', retryAt: null })).not.toContain('HTTP');
    expect(render({ kind: 'hub_unreachable', retryAt: null })).toContain('hub');
  });
});

describe('readings kept after a failure', () => {
  const windowed = (resetAtMs: number) =>
    ({
      status: 'error',
      observedAt,
      windows: [{ id: 'seven-day', label: 'Weekly', usedPercent: 100, resetLabel: '', resetAtMs }],
    }) as ClaudeQuotaState;

  test('still order accounts by recovery', () => {
    expect(nextRecoveryMs('claude', windowed(now + 1000), now)).toBe(now + 1000);
    expect(nextRecoveryMs('claude', { status: 'error', windows: [] }, now)).toBeNull();
  });

  test('do not claim a percentage for a window that has renewed since', () => {
    const classes = bindQuotaClasses(
      Object.fromEntries(QUOTA_CLASS_KEYS.map((key) => [key, key])),
      'test'
    );
    const render = (resetAtMs: number) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n: t },
          createElement(ClaudeQuotaBody, { quota: windowed(resetAtMs), classes })
        )
      );
    expect(render(Date.now() - 86_400_000)).toContain('<span class="quotaPercent">--</span>');
    expect(render(Date.now() + 86_400_000)).toContain('<span class="quotaPercent">0%</span>');
  });
});

test('every locale has the same quota, account and sign-in strings', async () => {
  const sections = [
    'quota_failure',
    'quota_management',
    'quota_pool',
    'auth_files',
    'plugin_resource',
  ];
  const load = async (locale: string) =>
    (await Bun.file(`src/i18n/locales/${locale}.json`).json()) as Record<string, object>;
  const base = (key: string) => key.replace(/_(one|few|many|other|zero|two)$/, '');
  const en = await load('en');
  for (const locale of ['zh-CN', 'zh-TW', 'ru', 'vi', 'ko', 'tr']) {
    const other = await load(locale);
    for (const section of sections) {
      const have = new Set(Object.keys(other[section] ?? {}).map(base));
      expect([
        locale,
        section,
        Object.keys(en[section])
          .map(base)
          .filter((key) => !have.has(key)),
      ]).toEqual([locale, section, []]);
    }
  }
});
