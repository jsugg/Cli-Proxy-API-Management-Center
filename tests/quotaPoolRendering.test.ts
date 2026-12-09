import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import '../src/i18n/index';
import i18n from '../src/i18n';
import { QuotaPoolSummary } from '../src/features/quota/components/QuotaPoolSummary';
import { QuotaTimeline } from '../src/features/quota/components/QuotaTimeline';
import { readFileSync } from 'node:fs';

test('summaries explain missing data and never display an invented balance or forecast', async () => {
  await i18n.changeLanguage('en');
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: [{ type: 'claude', file: { name: 'alice@example.com.json' } }],
      quotaFor: () => undefined,
      now: Date.now(),
    })
  );
  expect(markup).toContain('Unweighted');
  expect(markup).toContain('0/1');
  expect(markup).toContain('Unknown');
  expect(markup).not.toContain('alice@example');
  expect(markup).not.toContain('100%');
});

test('loaded summaries omit absent limits while retaining reported unknown limits', async () => {
  await i18n.changeLanguage('en');
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: ['a', 'b', 'c'].map((name) => ({ type: 'claude' as const, file: { name } })),
      quotaFor: () => ({
        status: 'success',
        stale: true,
        windows: [
          { id: 'seven-day', label: 'Weekly', usedPercent: 20, periodHours: 168, resetLabel: '' },
        ],
      }),
      now: Date.now(),
    })
  );
  expect(markup).not.toContain('5-hour limit');
  expect(markup).not.toContain(' · 5h');
  expect(markup).toContain('Weekly');
  expect(markup).toContain('Unknown');
  expect(markup).toContain('0/3');
});

test('loaded limit labels follow a language switch', async () => {
  const render = () =>
    renderToStaticMarkup(
      createElement(QuotaPoolSummary, {
        entries: [{ type: 'claude' as const, file: { name: 'a' } }],
        quotaFor: () => ({
          status: 'success',
          windows: [
            {
              id: 'seven-day',
              label: 'Fetched in English',
              labelKey: 'claude_quota.seven_day',
              usedPercent: 20,
              periodHours: 168,
              resetLabel: '',
            },
          ],
        }),
        now: Date.now(),
      })
    );
  try {
    await i18n.changeLanguage('zh-CN');
    const markup = render();
    expect(markup).toContain(i18n.t('claude_quota.seven_day'));
    expect(markup).not.toContain('Fetched in English');
  } finally {
    await i18n.changeLanguage('en');
  }
});

test('timeline masks email identities by default, including titles', () => {
  const now = Date.now();
  const markup = renderToStaticMarkup(
    createElement(QuotaTimeline, {
      entries: [{ type: 'claude', file: { name: 'alice@example.com.json' } }],
      quotaFor: () => ({
        status: 'success',
        windows: [
          {
            id: 'seven-day',
            label: 'Weekly',
            usedPercent: 20,
            resetAtMs: now + 100_000,
            periodHours: 168,
          },
        ],
      }),
      displayNameFor: (name: string) => name,
      resolvedTheme: 'dark',
      now,
    })
  );
  expect(markup).not.toContain('alice@example.com');
  expect(markup).toContain('al…e@example.com');
});

test('quota cards hide email identities by default and allow explicit reveal', () => {
  const source = readFileSync(
    new URL('../src/features/quota/components/QuotaCard.tsx', import.meta.url),
    'utf8'
  );
  expect(source).toContain('showEmails = false');
  expect(source).toContain('labelForFile?.(file) ?? getQuotaDisplayLabel(file, showEmails)');
  expect(source).toContain('context={creditOverageDialogContext}');
});

test('development fixture renders the real summary with a privacy toggle', () => {
  const source = readFileSync(
    new URL('../src/features/quota/preview/QuotaTierPreview.tsx', import.meta.url),
    'utf8'
  );
  expect(source).toContain('<QuotaPoolSummary');
  expect(source).toContain('showEmails={showEmails}');
});

test('new observations advance the summary clock between minute ticks', () => {
  const source = readFileSync(
    new URL('../src/features/quota/components/QuotaPoolSummary.tsx', import.meta.url),
    'utf8'
  );
  expect(source).toContain('setReceiptTime(Date.now())');
  expect(source).toContain('Math.max(tick, receiptTime)');
});

test('summary scopes remembered provider windows to the quota cache session', () => {
  const source = readFileSync(
    new URL('../src/features/quota/components/QuotaPoolSummary.tsx', import.meta.url),
    'utf8'
  );
  expect(source).toContain('state.cacheGeneration');
  expect(source).toContain('remembered.session === session ? remembered.windows : {}');
  expect(source).toContain('previous.session === session');
  expect(source).toContain("state?.status === 'success'");
});

test('a GitHub Copilot summary card shows monthly buckets and marks unlimited seats', async () => {
  await i18n.changeLanguage('en');
  const now = Date.now();
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: [{ type: 'copilot', file: { name: 'copilot-1.json', type: 'copilot' } }],
      quotaFor: () => ({
        status: 'success',
        observedAt: new Date(now).toISOString(),
        data: {
          buckets: ['premium_interactions', 'chat', 'completions'].map((id) => ({
            id,
            unlimited: true,
            percentRemaining: null,
            remaining: null,
            entitlement: null,
          })),
          resetAtMs: now + 6 * 86_400_000,
          plan: 'business',
          login: 'octo',
          creditsUsed: 1,
        },
      }),
      now,
    })
  );
  expect(markup).toContain('GitHub Copilot');
  expect(markup).toContain('1 enabled credential<');
  for (const label of ['Premium requests', 'Chat', 'Code completions'])
    expect(markup).toContain(label);
  expect(markup).toContain('monthly');
  expect(markup.match(/Unlimited/g)?.length).toBeGreaterThanOrEqual(3);
  expect(markup).toContain('1/1');
  expect(markup).not.toContain('octo');
});

const copilotSummary = (
  seats: Record<
    string,
    {
      unlimited: boolean;
      remaining?: number;
      entitlement?: number;
      chatEnabled?: boolean;
      inventoryChatEnabled?: boolean;
      unavailable?: boolean;
    }
  >,
  now: number
) =>
  renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: Object.keys(seats).map((name) => ({
        type: 'copilot' as const,
        file: {
          name,
          type: 'copilot',
          unavailable: seats[name].unavailable,
          chatEnabled: seats[name].inventoryChatEnabled,
        },
      })),
      quotaFor: (entry) => {
        const seat = seats[entry.file.name];
        const limited = !seat.unlimited && seat.entitlement !== undefined;
        return {
          status: 'success',
          observedAt: new Date(now).toISOString(),
          data: {
            buckets: [
              {
                id: 'premium_interactions',
                unlimited: seat.unlimited,
                percentRemaining: limited ? (100 * seat.remaining!) / seat.entitlement! : null,
                remaining: limited ? seat.remaining! : null,
                entitlement: limited ? seat.entitlement! : null,
              },
            ],
            resetAtMs: now + 6 * 86_400_000,
            plan: null,
            login: null,
            creditsUsed: null,
            chatEnabled: seat.chatEnabled ?? null,
          },
        } as never;
      },
      now,
    })
  );

const premiumRow = (markup: string) =>
  markup.slice(markup.indexOf('data-pool-window="premium_interactions"'));

test('an unlimited Copilot seat keeps premium requests Unlimited next to an exhausted one', async () => {
  await i18n.changeLanguage('en');
  const markup = premiumRow(
    copilotSummary(
      {
        business: { unlimited: true },
        enterprise: { unlimited: false, remaining: 0, entitlement: 50_000 },
      },
      Date.now()
    )
  );
  expect(markup).toContain('<strong>Unlimited</strong>');
  expect(markup).toContain('width:100%');
  expect(markup).toContain('2/2 observed · 1 unlimited · 1 exhausted · 50,000/50,000 used');
  expect(markup).not.toContain('0%<');
});

test('limited Copilot seats pool request counts into a remaining percentage', async () => {
  await i18n.changeLanguage('en');
  const markup = premiumRow(
    copilotSummary(
      {
        a: { unlimited: false, remaining: 0, entitlement: 50_000 },
        b: { unlimited: false, remaining: 240, entitlement: 300 },
      },
      Date.now()
    )
  );
  // (0 + 240) / (50,000 + 300), not the unweighted mean of 0% and 80%.
  expect(markup).toContain('<strong>0%</strong>');
  expect(markup).toContain('1 exhausted · 50,060/50,300 used');

  const balanced = premiumRow(
    copilotSummary(
      {
        a: { unlimited: false, remaining: 100, entitlement: 1000 },
        b: { unlimited: false, remaining: 140, entitlement: 1000 },
      },
      Date.now()
    )
  );
  expect(balanced).toContain('<strong>12%</strong>');
  expect(balanced).not.toContain('exhausted');
});

test('all-unlimited Copilot seats read Unlimited without limited detail', async () => {
  await i18n.changeLanguage('en');
  const markup = premiumRow(
    copilotSummary({ a: { unlimited: true }, b: { unlimited: true } }, Date.now())
  );
  expect(markup).toContain('<strong>Unlimited</strong>');
  expect(markup).toContain('2/2 observed<');
  expect(markup).not.toContain('exhausted');
  expect(markup).not.toContain('used');
});

test('Copilot excludes chat-disabled and runtime-unavailable seats from usable pooled quota', async () => {
  await i18n.changeLanguage('en');
  const markup = copilotSummary(
    {
      business: { unlimited: true, chatEnabled: false },
      inventoryBlocked: { unlimited: true, inventoryChatEnabled: false },
      expired: { unlimited: true, unavailable: true },
      enterprise: { unlimited: false, chatEnabled: true, remaining: 0, entitlement: 50_000 },
    },
    Date.now()
  );
  expect(markup).toContain('3 unavailable');
  expect(premiumRow(markup)).toContain('<strong>0%</strong>');
  expect(premiumRow(markup)).toContain('1/4 observed');
  expect(markup).not.toContain('Unlimited');
});

test('antigravity summary names spent weekly seats and the 5-hour seats they block', async () => {
  await i18n.changeLanguage('en');
  const now = Date.parse('2026-12-09T16:00:00Z');
  const bucket = (window: string, remainingFraction: number) => ({
    id: window,
    label: window === 'weekly' ? 'Weekly Limit Remaining' : 'Five Hour Limit Remaining',
    window,
    remainingFraction,
    periodHours: window === 'weekly' ? 168 : 5,
    resetAtMs: remainingFraction < 1 ? now + 3 * 24 * 60 * 60_000 : null,
  });
  const state = (weekly: number) => ({
    status: 'success' as const,
    observedAt: new Date(now).toISOString(),
    groups: [
      {
        id: 'gemini-models',
        label: 'Gemini Models',
        buckets: [bucket('5h', 1), bucket('weekly', weekly)],
      },
    ],
  });
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: ['a', 'b', 'c'].map((name) => ({ type: 'antigravity' as const, file: { name } })),
      quotaFor: (entry: { file: { name: string } }) => state(entry.file.name === 'c' ? 0.9 : 0),
      now,
    })
  );
  expect(markup).toContain('Antigravity');
  expect(markup).toContain('3 enabled credentials');
  // The period renders as its own muted span after the group label.
  expect(markup).toMatch(/Gemini models<span[^>]*> · 7d<\/span>/);
  expect(markup).toContain('30%');
  expect(markup).toContain('3/3 observed · 2 exhausted');
  expect(markup).toContain('3/3 observed · 2 blocked by weekly limit');
  expect(markup).toContain('Resets in 3d');
});

test('labels that already name their window drop the redundant period suffix', async () => {
  await i18n.changeLanguage('en');
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: [{ type: 'claude' as const, file: { name: 'a' } }],
      quotaFor: () => ({
        status: 'success',
        observedAt: new Date().toISOString(),
        windows: [
          {
            id: 'seven-day',
            label: 'Weekly limit',
            labelKey: 'claude_quota.seven_day',
            usedPercent: 20,
            periodHours: 168,
            resetLabel: '',
          },
        ],
      }),
      now: Date.now(),
    })
  );
  expect(markup).toContain('Weekly limit');
  expect(markup).not.toContain('168h');
});

test('a provider still reading shows a pending state instead of Unknown', async () => {
  await i18n.changeLanguage('en');
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: [{ type: 'codex' as const, file: { name: 'a' } }],
      quotaFor: () => ({ status: 'loading' }),
      now: Date.now(),
    })
  );
  expect(markup).toContain('Checking…');
  expect(markup).not.toContain('Unknown');
  expect(markup).toContain('How these figures are calculated');
});

test('a figure from under half the accounts is marked thin', async () => {
  await i18n.changeLanguage('en');
  const now = Date.now();
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: ['a', 'b', 'c'].map((name) => ({ type: 'claude' as const, file: { name } })),
      quotaFor: (entry: { file: { name: string } }) =>
        entry.file.name === 'a'
          ? {
              status: 'success',
              observedAt: new Date(now).toISOString(),
              windows: [
                {
                  id: 'seven-day',
                  label: 'Weekly limit',
                  labelKey: 'claude_quota.seven_day',
                  usedPercent: 20,
                  periodHours: 168,
                  resetAtMs: now + 3_600_000,
                  resetLabel: '',
                },
              ],
            }
          : { status: 'error', error: 'failed' },
      now,
    })
  );
  expect(markup).toContain('data-thin=""');
  expect(markup).toContain('1/3 observed');
});

test('a provider waiting for its turn reads as checking while other reads run', async () => {
  await i18n.changeLanguage('en');
  const markup = renderToStaticMarkup(
    createElement(QuotaPoolSummary, {
      entries: [
        { type: 'claude' as const, file: { name: 'a' } },
        { type: 'copilot' as const, file: { name: 'b', type: 'copilot' } },
      ],
      quotaFor: (entry: { type: string }) =>
        entry.type === 'claude' ? { status: 'loading' } : undefined,
      now: Date.now(),
    })
  );
  expect(markup).not.toContain('Unknown');
  expect(markup).not.toContain('Next reset unknown');
  expect(markup.match(/Checking…/g)?.length).toBeGreaterThanOrEqual(2);
});

test('the summary offers a jump to the accounts only when the page can scroll there', async () => {
  await i18n.changeLanguage('en');
  const props = {
    entries: [{ type: 'claude' as const, file: { name: 'a' } }],
    quotaFor: () => undefined,
    now: Date.now(),
  };
  expect(renderToStaticMarkup(createElement(QuotaPoolSummary, props))).not.toContain(
    'Go to accounts'
  );
  expect(
    renderToStaticMarkup(createElement(QuotaPoolSummary, { ...props, onJumpToAccounts: () => {} }))
  ).toContain('Go to accounts');
});
