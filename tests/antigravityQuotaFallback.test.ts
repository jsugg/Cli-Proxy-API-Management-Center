import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { ANTIGRAVITY_CONFIG } from '@/features/quota/providers/antigravity/data';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';

const t = ((key: string) => key) as unknown as TFunction;
const file = { name: 'test.json', auth_index: 'test-account' };
const group = (displayName: string, bucketId: string, remainingFraction = 0.5) => ({
  displayName,
  buckets: [{ bucketId, window: 'weekly', remainingFraction }],
});
const claude = group('Claude and GPT models', 'claude-weekly');
const gemini = group('Gemini Models', 'gemini-weekly');

afterEach(() => mock.restore());

function mockObservation(summaries: Array<{ groups: unknown[] }>) {
  spyOn(apiClient, 'captureConnection').mockReturnValue(apiClient);
  return spyOn(apiClient, 'post').mockResolvedValue({
    provider: 'antigravity',
    auth_index: 'test-account',
    observed_at: '2026-12-02T16:00:00Z',
    quota: {
      summaries,
      subscription: { paidTier: { id: 'g1-pro-tier', name: 'Pro' } },
      server_time: '2026-12-02T16:00:00Z',
    },
  });
}

test('uses the hub observation with no credential download or browser project discovery', async () => {
  const download = spyOn(authFilesApi, 'downloadText').mockResolvedValue('{}');
  const post = mockObservation([{ groups: [claude, gemini] }]);
  const result = await ANTIGRAVITY_CONFIG.fetchQuota(file, t);
  expect(download).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledWith('/credentials/quota', { auth_index: 'test-account' });
  expect(result.groups).toHaveLength(2);
  expect(result.subscription?.plan).toBe('pro');
  expect(result.serverTimeOffsetMs).not.toBeNull();
  expect(ANTIGRAVITY_CONFIG.buildSuccessState(result).observedAt).toBe('2026-12-02T16:00:00Z');
});

test('merges partial summaries while retaining the first value for a bucket', async () => {
  mockObservation([
    { groups: [claude] },
    {
      groups: [
        {
          ...claude,
          buckets: [
            { bucketId: 'claude-weekly', window: 'weekly', remainingFraction: 0.1 },
            { bucketId: 'claude-five-hour', window: '5h', remainingFraction: 0.7 },
          ],
        },
        gemini,
      ],
    },
  ]);
  const result = await ANTIGRAVITY_CONFIG.fetchQuota(file, t);
  expect(result.groups.map((entry) => entry.label)).toEqual([
    'Claude and GPT models',
    'Gemini Models',
  ]);
  expect(result.groups[0].buckets.map((bucket) => bucket.id)).toEqual([
    'claude-five-hour',
    'claude-weekly',
  ]);
  expect(result.groups[0].buckets.map((bucket) => bucket.remainingFraction)).toEqual([0.7, 0.5]);
});

test('retains an empty quota success separately from a failed lookup', async () => {
  mockObservation([{ groups: [] }]);
  const result = await ANTIGRAVITY_CONFIG.fetchQuota(file, t);
  expect(result.groups).toEqual([]);
  expect(result.serverTimeOffsetMs).toBeNull();
});

test('reports Google account verification separately from a failed lookup', async () => {
  const post = mockObservation([]);
  post.mockRejectedValue(
    Object.assign(new Error('provider detail'), {
      status: 403,
      apiCode: 'verification_required',
    })
  );
  await expect(ANTIGRAVITY_CONFIG.fetchQuota(file, t)).rejects.toThrow(
    'antigravity_quota.verification_required'
  );
  post.mockRejectedValue(new Error('provider detail'));
  await expect(ANTIGRAVITY_CONFIG.fetchQuota(file, t)).rejects.toThrow(
    'antigravity_quota.request_failed'
  );
});
