import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/features/quota/QuotaPage.tsx', 'utf8');
const styles = readFileSync('src/features/quota/QuotaPage.module.scss', 'utf8');

describe('quota toolbar presentation contracts', () => {
  test('uses a named, explicit clear action and restores input focus', () => {
    expect(source).toContain('type="search"');
    expect(source).toContain('ref={searchInputRef}');
    expect(source).toContain('{search && (');
    expect(source).toContain("aria-label={t('quota_management.search_clear')}");
    expect(source).toContain(
      "handleSearchChange('');\n                  searchInputRef.current?.focus();"
    );
    expect(source).toContain('<IconX size={14} aria-hidden="true" />');
    expect(styles).toMatch(/&::-webkit-search-cancel-button,[\s\S]*?appearance: none;/);
  });

  test('groups search and sorting separately from provider navigation', () => {
    const toolbarStart = source.indexOf('<div className={styles.toolbar}>');
    const searchStart = source.indexOf('<div className={styles.search}>');
    const sortStart = source.indexOf('<div className={styles.sort}>');
    expect(toolbarStart).toBeGreaterThan(source.indexOf('<ProviderTabs'));
    expect(searchStart).toBeGreaterThan(toolbarStart);
    expect(sortStart).toBeGreaterThan(searchStart);
    expect(styles).toMatch(/\.toolbar\s*\{[^}]*flex-wrap: wrap;/);
    expect(styles).toContain('&:focus-within');
    expect(styles).toContain('&:focus-visible');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

describe('quota provider tabs', () => {
  test('list only providers with credentials, keeping All and the active tab', () => {
    expect(source).toContain('types={visibleTabIds}');
    expect(source).toMatch(
      /TAB_IDS\.filter\(\(id\) => id === 'all' \|\| id === tab \|\| \(tabCounts\[id\] \?\? 0\) > 0\)/
    );
  });
});

describe('quota attention filter', () => {
  test('filters to a snapshot of failed accounts across every tab, settling on its own', () => {
    expect(source).toContain('attentionKeys.has(attentionKey(entry))');
    expect(source).toContain('attentionSnapshot(');
    expect(source).toContain("setTab('all');");
    expect(source).toContain('attentionSettled(attentionKeys');
    expect(source).toContain('onToggleAttention={toggleAttention}');
    expect(source).toContain('onClick={clearAttention}');
  });

  test('Refresh all re-reads the cards on screen; automatic reads keep the unfiltered page', () => {
    expect(source).toContain('selectRefreshTargets(pageItems, getQuota, Date.now())');
    expect(source.match(/loaderItems,\n/g)?.length).toBe(2);
  });
});
