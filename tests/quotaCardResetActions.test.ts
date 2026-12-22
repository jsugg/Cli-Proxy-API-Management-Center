import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QuotaResetLabel } from '../src/features/quota/components/QuotaResetLabel';

const card = readFileSync('src/features/quota/components/QuotaCard.tsx', 'utf8');
const body = readFileSync('src/features/quota/components/QuotaBody.module.scss', 'utf8');

test('a failed read still offers a reset grant the account holds', () => {
  expect(card).toContain('(hasReading || (claudeReset.count ?? 0) > 0)');
  expect(card).toContain("entry.type === 'claude' && hasReading;");
});

test('the footer reset stays unless the card lists a credit it can spend directly', () => {
  expect(card).toMatch(/\.some\(\s*\(credit\) => credit\.id\s*\)/);
});

test('phones drop only the absolute reset instant, never other notes', () => {
  const markup = renderToStaticMarkup(
    createElement(QuotaResetLabel, {
      display: { absolute: '12/09, 17:12', relative: 'in 2h' },
      classes: { quotaReset: 'r', quotaResetRelative: 'rr', quotaResetRelativeSoon: 's' } as never,
    })
  );
  expect(markup).toContain('data-reset-absolute=""');
  expect(body).toContain('.quotaReset[data-reset-absolute]:has(+ .quotaResetRelative)');
  expect(body).not.toMatch(/\n\s*\.quotaReset:has\(\+ \.quotaResetRelative\)/);
});
