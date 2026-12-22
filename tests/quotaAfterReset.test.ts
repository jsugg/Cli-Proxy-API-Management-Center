import { beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { lastReadFailed } from '@/features/quota/attention';
import { needsRevalidation } from '@/features/quota/autoRevalidate';
import { QuotaResetPending } from '@/features/quota/components/QuotaReadNotice';
import { CLAUDE_CONFIG } from '@/features/quota/providers/claude/data';
import { shouldReadResetGrants } from '@/features/quota/providers/claude/resetGrantReads';
import type { QuotaAdapter, QuotaCardState } from '@/features/quota/providers';
import { readQuota } from '@/features/quota/readQuota';
import { markResetPending, quotaView } from '@/features/quota/readState';
import { useNotificationStore } from '@/stores';
import { createStatusError } from '@/utils/quota';
import {
  captureQuotaCacheGeneration,
  commitIfQuotaCacheCurrent,
  useQuotaStore,
} from '@/stores/useQuotaStore';
import type { ClaudeQuotaState, QuotaReadFailure } from '@/types';

const now = Date.parse('2026-12-21T22:34:00Z');
const file = { name: 'claude-a.json', type: 'claude' };
const adapter = CLAUDE_CONFIG as unknown as QuotaAdapter;
const limited: QuotaReadFailure = { kind: 'rate_limited', status: 429, retryAt: now + 540_000 };
const spent: ClaudeQuotaState = {
  status: 'success',
  observedAt: '2026-12-21T22:30:00Z',
  planType: 'plan_max20',
  windows: [{ id: 'seven-day', label: 'Weekly', usedPercent: 100, resetLabel: '' }],
};
const card = () => useQuotaStore.getState().claudeQuota[file.name];
const put = (state: ClaudeQuotaState) =>
  useQuotaStore.getState().setClaudeQuota((prev) => ({ ...prev, [file.name]: state }));
const failRead = () => {
  put(CLAUDE_CONFIG.buildLoadingState());
  put({ ...CLAUDE_CONFIG.buildErrorState('x', 429), failure: limited });
};

beforeEach(() => {
  useQuotaStore.getState().clearQuotaCache();
  put(spent);
  markResetPending(adapter, file);
});

describe('reading on request', () => {
  const answering = (fetchQuota: () => Promise<unknown>) =>
    ({ ...adapter, fetchQuota }) as unknown as QuotaAdapter;

  test('a reset followed by a rate-limited read gives one calm message and no toast', async () => {
    useNotificationStore.setState({ notifications: [] });
    await readQuota(
      answering(async () => {
        throw createStatusError('Could not read quota', 429, limited);
      }),
      file,
      i18n.t
    );
    expect(quotaView(file, card() as QuotaCardState)).toMatchObject({
      resetPending: true,
      hasReading: false,
      failure: undefined,
    });
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  test('a failed refresh keeps the reading and gives one message, no toast', async () => {
    useQuotaStore.getState().clearQuotaCache();
    put(spent);
    await readQuota(
      answering(async () => {
        throw createStatusError('Could not read quota', 429, limited);
      }),
      file,
      i18n.t
    );
    expect(quotaView(file, card() as QuotaCardState)).toMatchObject({
      hasReading: true,
      failure: limited,
    });
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  test('asks for a new read', async () => {
    let options: unknown;
    await readQuota(
      {
        ...adapter,
        fetchQuota: async (_file, _t, given) => {
          options = given;
          return { windows: [], observedAt: '2026-12-21T22:50:00Z' };
        },
      },
      file,
      i18n.t
    );
    expect(options).toEqual({ refresh: true });
    expect(card().resetPending).toBeUndefined();
  });
});

describe('after a reset is claimed', () => {
  test('the numbers from before the reset are gone at once', () => {
    expect(card().windows).toEqual([]);
    expect(card().observedAt).toBeUndefined();
    expect(quotaView(file, card() as QuotaCardState)).toMatchObject({
      resetPending: true,
      hasReading: false,
    });
  });

  test('a failed follow-up read shows neither an error nor the old numbers', () => {
    failRead();
    failRead();
    const view = quotaView(file, card() as QuotaCardState);
    expect(view).toMatchObject({ resetPending: true, hasReading: false, failure: undefined });
    expect(card().windows).toEqual([]);
    expect(lastReadFailed(card())).toBe(false);
  });

  test('a cached or stale answer from before the reset does not bring them back', () => {
    put(spent);
    expect(card()).toMatchObject({ windows: [], resetPending: {} });
    put({ ...spent, observedAt: '2026-12-21T22:33:00Z', failure: limited });
    expect(card()).toMatchObject({ windows: [], failure: limited });
  });

  test('a read that started before the claim cannot land after it', () => {
    put(spent);
    const inFlight = captureQuotaCacheGeneration(file.name);
    markResetPending(adapter, file);
    expect(commitIfQuotaCacheCurrent(inFlight, () => put(spent))).toBe(false);
  });

  test('the next successful read replaces the pending state', () => {
    failRead();
    const fresh = { ...spent, observedAt: '2026-12-21T22:45:00Z' };
    put(fresh);
    expect(card()).toBe(fresh);
    expect(quotaView(file, card() as QuotaCardState)).toMatchObject({
      resetPending: false,
      hasReading: true,
    });
  });

  test('the panel keeps checking by itself, but not before the retry time', () => {
    failRead();
    expect(needsRevalidation(card() as QuotaCardState, now)).toBe(false);
    expect(needsRevalidation(card() as QuotaCardState, now + 540_000)).toBe(true);
    // An older hub gives no retry time; the journal still limits how often this runs.
    put({ ...card(), failure: { ...limited, retryAt: null } });
    expect(needsRevalidation(card() as QuotaCardState, now)).toBe(true);
  });

  test('a hub that supplies grants is not asked for them separately meanwhile', () => {
    put({ ...spent, observedAt: '2026-12-21T22:50:00Z', resetGrants: null });
    markResetPending(adapter, file);
    expect(shouldReadResetGrants(card(), false, now)).toBe(false);
  });

  test('the card says the reset worked and when it can check again', () => {
    const markup = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: i18n.cloneInstance({ lng: 'en' }) },
        createElement(QuotaResetPending, { retryAt: limited.retryAt, now })
      )
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('Reset done');
    expect(markup).toContain('in 9m');
    expect(markup).not.toContain('role="alert"');
  });
});
