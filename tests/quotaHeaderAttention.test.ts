import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n';
import { QuotaHeader } from '../src/features/quota/components/QuotaHeader';

const render = (props: Partial<Parameters<typeof QuotaHeader>[0]>) =>
  renderToStaticMarkup(
    createElement(QuotaHeader, {
      totalCount: 4,
      loadedCount: 2,
      attentionCount: 2,
      refreshing: false,
      disableControls: false,
      onRefreshAll: () => {},
      ...props,
    })
  );

test('the attention count is a pressed-state toggle when the page can filter', async () => {
  await i18n.changeLanguage('en');
  const off = render({ onToggleAttention: () => {} });
  expect(off).toMatch(/<button[^>]*aria-pressed="false"[^>]*>2 need attention<\/button>/);
  const on = render({ onToggleAttention: () => {}, attentionActive: true });
  expect(on).toContain('aria-pressed="true"');
});

test('without a filter handler the count stays plain text', async () => {
  await i18n.changeLanguage('en');
  const markup = render({});
  expect(markup).toContain('2 need attention');
  expect(markup).not.toContain('aria-pressed');
});

test('accounts that need sign-in are counted apart and come first', async () => {
  await i18n.changeLanguage('en');
  const markup = render({ onToggleAttention: () => {}, signInCount: 2, attentionCount: 1 });
  expect(markup.indexOf('2 need sign-in')).toBeGreaterThan(-1);
  expect(markup.indexOf('2 need sign-in')).toBeLessThan(markup.indexOf('2 loaded'));
  expect(markup).toContain('1 need attention');
});
