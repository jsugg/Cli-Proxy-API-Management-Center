import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { COPILOT_CONFIG, parseCopilotQuota } from '@/features/quota/providers/copilot/data';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CopilotQuotaBody } from '@/features/quota/providers/copilot/CopilotQuotaBody';
import { QUOTA_CLASS_KEYS, bindQuotaClasses } from '@/features/quota/types';
import i18n from '@/i18n';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import { useQuotaStore } from '@/stores/useQuotaStore';

const file = { name: 'copilot-test.json', authIndex: 'test-index', type: 'copilot' };
const observedAt = '2026-12-02T16:00:00Z';
const snapshot = {
  quota_remaining: 1150.9,
  remaining: 1150,
  entitlement: 20000,
  percent_remaining: 5.7,
};
const payload = (premium: unknown) => ({
  login: 'fixture-account',
  quota_snapshots: { premium_interactions: premium },
});

afterEach(() => mock.restore());

test('reads quota for the selected credential from the hub without downloading credentials', async () => {
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  const download = spyOn(authFilesApi, 'downloadText').mockResolvedValue('{}');
  const post = spyOn(apiClient, 'post').mockResolvedValue({
    provider: 'copilot',
    auth_index: 'test-index',
    observed_at: observedAt,
    quota: payload(snapshot),
  });
  const data = await COPILOT_CONFIG.fetchQuota(file, i18n.t);
  expect(download).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledWith('/credentials/quota', { auth_index: 'test-index' });
  const state = COPILOT_CONFIG.buildSuccessState(data);
  expect(state.observedAt).toBe(observedAt);
  expect(state.data).toEqual({
    buckets: [
      {
        id: 'premium_interactions',
        unlimited: false,
        percentRemaining: 5.7,
        remaining: 1150.9,
        entitlement: 20000,
      },
    ],
    resetAtMs: null,
    plan: null,
    login: 'fixture-account',
    creditsUsed: null,
    chatEnabled: null,
  });
});

// Shape of a live business seat (token-billed, every bucket unlimited), 2026-11-25.
const businessSeat = {
  login: 'fixture_ENT',
  copilot_plan: 'business',
  quota_reset_date: '2026-12-01',
  quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
  token_based_billing: true,
  quota_snapshots: Object.fromEntries(
    ['chat', 'completions', 'premium_interactions'].map((id) => [
      id,
      {
        quota_id: id,
        unlimited: true,
        percent_remaining: 100,
        quota_remaining: 0,
        remaining: 0,
        entitlement: 0,
        credits_used: id === 'premium_interactions' ? 58524 : 0,
        overage_permitted: id === 'premium_interactions',
      },
    ])
  ),
};

test('business seats with unlimited buckets are a successful reading, not unavailable', () => {
  expect(parseCopilotQuota(businessSeat)).toEqual({
    buckets: ['premium_interactions', 'chat', 'completions'].map((id) => ({
      id,
      unlimited: true,
      percentRemaining: null,
      remaining: null,
      entitlement: null,
    })),
    resetAtMs: Date.parse('2026-12-01T00:00:00.000Z'),
    plan: 'business',
    login: 'fixture_ENT',
    creditsUsed: 58524,
    chatEnabled: null,
  });
  const dateOnly = { ...businessSeat, quota_reset_date_utc: undefined };
  expect(parseCopilotQuota(dateOnly)?.resetAtMs).toBe(Date.parse('2026-12-01T00:00:00Z'));
  expect(
    parseCopilotQuota({ ...businessSeat, login: 'not a login', copilot_plan: '<b>' })
  ).toMatchObject({ login: null, plan: null });
});

test('zero is valid but missing and invalid windows are not exhausted quotas', () => {
  expect(
    parseCopilotQuota(payload({ ...snapshot, quota_remaining: 0, percent_remaining: 0 }))
      ?.buckets[0].remaining
  ).toBe(0);
  for (const premium of [undefined, {}, { ...snapshot, percent_remaining: null }]) {
    expect(parseCopilotQuota(payload(premium))).toBeNull();
  }
});

test('renders reported percentages independently of has_quota and optional counts', async () => {
  await i18n.changeLanguage('en');
  const classes = bindQuotaClasses(Object.fromEntries(QUOTA_CLASS_KEYS.map((k) => [k, k])), 'test');
  const render = (premium: unknown) => {
    const data = parseCopilotQuota(payload(premium));
    return renderToStaticMarkup(
      createElement(CopilotQuotaBody, {
        quota: { status: 'success', data: data ?? undefined },
        classes,
      })
    );
  };
  for (const counts of [
    {},
    { entitlement: '100' },
    { quota_remaining: null },
    { quota_remaining: '0', entitlement: '0' },
  ]) {
    const markup = render({ percent_remaining: ' 0 ', has_quota: false, ...counts });
    expect(markup).toContain('aria-valuenow="0"');
    expect(markup).not.toContain('quotaAmount');
  }
  const markup = render({ percent_remaining: '0.5', entitlement: '100', quota_remaining: '0' });
  expect(markup).toContain('aria-valuenow="0.5"');
  expect(markup).toContain('100 / 100 used');
  for (const premium of [
    {},
    ...[' ', false, 'NaN', -1, 101].map((percent_remaining) => ({ percent_remaining })),
  ]) {
    const unavailable = render(premium);
    expect(unavailable).not.toContain('role="meter"');
    expect(unavailable).not.toContain('quotaAmount');
    expect(unavailable).toContain(i18n.t('copilot_quota.no_data'));
  }
});

test('renders unlimited buckets, plan, monthly reset and credits without inventing a meter', async () => {
  await i18n.changeLanguage('en');
  const classes = bindQuotaClasses(Object.fromEntries(QUOTA_CLASS_KEYS.map((k) => [k, k])), 'test');
  const markup = renderToStaticMarkup(
    createElement(CopilotQuotaBody, {
      quota: { status: 'success', data: parseCopilotQuota(businessSeat) ?? undefined },
      classes,
    })
  );
  expect(markup.match(/Unlimited/g)).toHaveLength(3);
  for (const label of ['Premium requests', 'Chat', 'Code completions', 'business', 'Resets'])
    expect(markup).toContain(label);
  expect(markup).toContain('58,524');
  expect(markup).not.toContain('role="meter"');
  expect(markup).not.toContain('quotaAmount');
});

test('rejects an observation after its credential or connection changes', async () => {
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  const revision = spyOn(apiClient, 'getConnectionRevision').mockReturnValue(1);
  const post = spyOn(apiClient, 'post');
  for (const mode of ['file', 'session', 'connection']) {
    revision.mockReturnValue(1);
    post.mockImplementation(async () => {
      if (mode === 'connection') revision.mockReturnValue(2);
      else useQuotaStore.getState().clearQuotaCache(mode === 'file' ? [file.name] : undefined);
      return {
        provider: 'copilot',
        auth_index: 'test-index',
        observed_at: observedAt,
        quota: payload(snapshot),
      };
    });
    await expect(COPILOT_CONFIG.fetchQuota(file, i18n.t)).rejects.toThrow(
      i18n.t('copilot_quota.unavailable')
    );
  }
});

test('rejects a quota observation for a different auth index or provider', async () => {
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  const post = spyOn(apiClient, 'post');
  for (const wrongField of [{ auth_index: 'other-index' }, { provider: 'antigravity' }]) {
    post.mockResolvedValue({
      provider: 'copilot',
      auth_index: 'test-index',
      observed_at: observedAt,
      quota: payload(snapshot),
      ...wrongField,
    });
    await expect(COPILOT_CONFIG.fetchQuota(file, i18n.t)).rejects.toThrow(
      i18n.t('copilot_quota.request_failed')
    );
  }
});

test('failures use safe messages with distinct provider status and empty data', async () => {
  await i18n.changeLanguage('en');
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  const post = spyOn(apiClient, 'post');
  const sensitive = 'test-token';
  const expectFailure = async (key: string, params?: Record<string, unknown>) => {
    const error = await COPILOT_CONFIG.fetchQuota(file, i18n.t).catch((err: Error) => err);
    expect((error as Error).message).toBe(i18n.t(`copilot_quota.${key}`, params));
    expect((error as Error).message).not.toContain(sensitive);
  };
  for (const status of [401, 403]) {
    post.mockRejectedValue(
      Object.assign(new Error(sensitive), {
        status: 502,
        apiCode: 'quota_read_failed',
        data: { upstream_status: status },
      })
    );
    await expectFailure('token_rejected', { status });
  }
  post.mockRejectedValue(
    Object.assign(new Error(sensitive), {
      status: 502,
      apiCode: 'quota_read_failed',
      data: { upstream_status: 429 },
    })
  );
  await expectFailure('http_error', { status: 429 });
  post.mockResolvedValue({
    provider: 'copilot',
    auth_index: 'test-index',
    observed_at: observedAt,
    quota: { login: 'fixture-account' },
  });
  await expectFailure('no_data');
  post.mockRejectedValue(new Error(sensitive));
  await expectFailure('request_failed');
});

test('a Copilot seat without chat entitlement has an explicit status and hides capacity', async () => {
  await i18n.changeLanguage('en');
  const classes = bindQuotaClasses(Object.fromEntries(QUOTA_CLASS_KEYS.map((k) => [k, k])), 'test');
  const data = parseCopilotQuota({ ...businessSeat, chat_enabled: false });
  expect(data?.chatEnabled).toBe(false);
  expect(parseCopilotQuota({ chat_enabled: false })?.chatEnabled).toBe(false);
  const markup = renderToStaticMarkup(
    createElement(CopilotQuotaBody, {
      quota: { status: 'success', data: data ?? undefined },
      classes,
    })
  );
  expect(markup).toContain(i18n.t('copilot_quota.chat_disabled'));
  expect(markup).not.toContain('Unlimited');
  expect(markup).not.toContain('role="meter"');
});
