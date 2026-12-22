/**
 * 额度查询页：提供商 tabs + 统一卡网格。
 *
 * 保留的行为契约（重设计不改）：
 * - Claude/Codex 缓存先显示，过期（5 分钟）或缺失时在可见标签页内后台重读；
 *   其余提供商保持点击加载；Devin 首次可见时主动查询一次；
 * - cacheGeneration 会话隔离 + request-id 去重（见 useQuotaBatchLoader）；
 * - 文件列表变化后按 provider 剪枝额度缓存（已删文件不残留）；
 * - useHeaderRefresh 单槽位：本页唯一注册者，全局刷新 = 重取文件列表。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authFilesApi } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { CardLayoutSwitch } from '@/components/ui/CardLayoutSwitch';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconSearch, IconX } from '@/components/ui/icons';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { StackedColumns } from '@/components/ui/StackedColumns';
import { readCardLayout, writeCardLayout, type CardLayout } from '@/components/ui/cardLayout';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useNow } from '@/hooks/useNow';
import { prefersReducedMotion, useRevealGroup } from '@/hooks/motion';
import { useAuthStore, useQuotaStore, useThemeStore } from '@/stores';
import type { AuthFileItem, ResolvedTheme } from '@/types';
import { createQuotaLabelResolver, getQuotaCacheKey } from '@/utils/quota/identity';
import { ProviderTabs } from '@/features/authFiles/components/ProviderTabs';
import { QuotaHeader } from './components/QuotaHeader';
import { QuotaCard } from './components/QuotaCard';
import { QuotaTimeline } from './components/QuotaTimeline';
import { QuotaPoolSummary } from './components/QuotaPoolSummary';
import { QuotaHistoryPanel } from './history/QuotaHistoryPanel';
import {
  CARD_ENTRANCE_BUDGET_MS,
  QUOTA_CARD_LAYOUT_KEY,
  QUOTA_COMPACT_COLUMNS,
  QUOTA_PAGE_SIZE,
  QUOTA_STACKED_COLUMNS,
  QUOTA_SORT_MODES,
  QUOTA_TAB_ORDER,
  type QuotaSortMode,
  type QuotaTabId,
} from './constants';
import {
  buildTabCounts,
  canRefreshQuotaAfterList,
  classifyQuotaFiles,
  filterEntriesByTab,
  filterEntriesBySearch,
  paginate,
  sortQuotaEntries,
  type QuotaFileEntry,
} from './logic';
import { nextRecoveryMs } from './resetSchedule';
import { QUOTA_ADAPTERS, getQuotaSetter, type QuotaCardState } from './providers';
import {
  codexCreditOverageKey,
  countCodexCreditOverageKeys,
} from './providers/codex/creditOverage';
import type { QuotaProviderType } from './providers/types';
import { useDevinQuotaAutoLoad } from './providers/devin/useDevinQuotaAutoLoad';
import { useQuotaActions } from './hooks/useQuotaActions';
import { useQuotaBatchLoader } from './hooks/useQuotaBatchLoader';
import { useQuotaAutoRevalidate } from './hooks/useQuotaAutoRevalidate';
import { readQuotaUiState, writeQuotaUiState } from './uiState';
import { attentionSettled, attentionSnapshot, lastReadFailed } from './attention';
import { selectRefreshTargets } from './autoRevalidate';
import { quotaView } from './readState';
import { useAccountSignIn } from '@/features/oauth/hooks/useAccountSignIn';
import { partitionFirst } from '@/utils/helpers';
import styles from './QuotaPage.module.scss';

const TAB_IDS: string[] = ['all', ...QUOTA_TAB_ORDER];
const SKELETON_CARD_COUNT = 6;

/**
 * Existing providers display filenames; Devin's card and timeline share an
 * identity-aware display label. Keep the filename fallback stable for memoization.
 */
const displayNameFor = (name: string) => name;

const attentionKey = (entry: QuotaFileEntry) => `${entry.type}:${getQuotaCacheKey(entry.file)}`;

export function QuotaPage() {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const resolvedTheme: ResolvedTheme = useThemeStore((state) => state.resolvedTheme);

  const [files, setFiles] = useState<AuthFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<QuotaTabId>(() => readQuotaUiState()?.tab ?? 'all');
  const [sortMode, setSortMode] = useState<QuotaSortMode>(
    () => readQuotaUiState()?.sortMode ?? 'default'
  );
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  // Narrow the grid to accounts whose last read failed; set from the header's attention count.
  const [attentionKeys, setAttentionKeys] = useState<ReadonlySet<string> | null>(null);
  const attentionOnly = attentionKeys !== null;
  const [showEmails, setShowEmails] = useState(false);
  const [layout, setLayout] = useState<CardLayout>(() => readCardLayout(QUOTA_CARD_LAYOUT_KEY));
  // Compact cards the user opened to full size; not persisted.
  const [expandedCards, setExpandedCards] = useState<ReadonlySet<string>>(() => new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const workbenchRef = useRef<HTMLElement>(null);
  const jumpToAccounts = useCallback(() => {
    const target = workbenchRef.current;
    if (!target) return;
    target.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }, []);
  // 页头 + tabs 的入场级联（标题 → meta → 动作 → tabs，级差 70ms）
  const revealRef = useRevealGroup<HTMLDivElement>();

  const disableControls = connectionStatus !== 'connected';

  /* ---------- 文件列表 ---------- */

  const sessionGeneration = useQuotaStore((state) => state.cacheGeneration);
  const [filesGeneration, setFilesGeneration] = useState<number | null>(null);
  const listRequestRef = useRef(0);
  const loadFiles = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    if (connectionStatus !== 'connected') {
      setFiles([]);
      setFilesGeneration(null);
      setLoading(false);
      return;
    }
    const isCurrent = () =>
      requestId === listRequestRef.current &&
      sessionGeneration === useQuotaStore.getState().cacheGeneration;
    setLoading(true);
    setError('');
    try {
      const data = await authFilesApi.list();
      if (!isCurrent()) return;
      setFiles(data?.files || []);
      setFilesGeneration(sessionGeneration);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : t('notification.refresh_failed');
      setError(message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [connectionStatus, sessionGeneration, t]);

  useHeaderRefresh(loadFiles);

  useEffect(() => {
    void loadFiles();
    return () => {
      listRequestRef.current += 1;
    };
  }, [loadFiles]);

  /* ---------- 额度缓存 ----------
   * 排在归类/排序之前：「最快恢复优先」要读它算排序键。 */

  const antigravityQuota = useQuotaStore((state) => state.antigravityQuota);
  const claudeQuota = useQuotaStore((state) => state.claudeQuota);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const devinQuota = useQuotaStore((state) => state.devinQuota);
  const kimiQuota = useQuotaStore((state) => state.kimiQuota);
  const copilotQuota = useQuotaStore((state) => state.copilotQuota);
  const metaQuota = useQuotaStore((state) => state.metaQuota);
  const pluginQuota = useQuotaStore((state) => state.pluginQuota);
  const xaiQuota = useQuotaStore((state) => state.xaiQuota);

  const quotaByType = useMemo<Record<QuotaProviderType, Record<string, QuotaCardState>>>(
    () =>
      ({
        antigravity: antigravityQuota,
        claude: claudeQuota,
        codex: codexQuota,
        devin: devinQuota,
        kimi: kimiQuota,
        copilot: copilotQuota,
        meta: metaQuota,
        plugin: pluginQuota,
        xai: xaiQuota,
      }) as unknown as Record<QuotaProviderType, Record<string, QuotaCardState>>,
    [
      antigravityQuota,
      claudeQuota,
      codexQuota,
      devinQuota,
      kimiQuota,
      copilotQuota,
      metaQuota,
      pluginQuota,
      xaiQuota,
    ]
  );

  const getQuota = useCallback(
    (entry: QuotaFileEntry): QuotaCardState | undefined =>
      quotaByType[entry.type][getQuotaCacheKey(entry.file)],
    [quotaByType]
  );

  /** Known from the credential list, or found out by the last read. */
  const needsSignIn = useCallback(
    (entry: QuotaFileEntry) =>
      quotaView(entry.file, getQuota(entry)).failure?.kind === 'sign_in_required',
    [getQuota]
  );

  /* ---------- 归类 / 过滤 / 排序 / 分页 ---------- */

  // 只在「最快恢复优先」下订阅分钟时钟。默认序下不门控的话，pageItems 每分钟
  // 换一次身份，会反复空转下面那个「刷新全部」的 loading 下降沿 effect。
  const tick = useNow(sortMode !== 'default');
  const sortNow = sortMode === 'default' ? 0 : tick;

  const entries = useMemo(() => classifyQuotaFiles(files), [files]);
  const copilotLoginFor = useCallback(
    (file: AuthFileItem) => copilotQuota[getQuotaCacheKey(file)]?.data?.login ?? null,
    [copilotQuota]
  );
  const labelForFile = useMemo(
    () =>
      createQuotaLabelResolver(
        entries.map((entry) => entry.file),
        showEmails,
        copilotLoginFor
      ),
    [entries, showEmails, copilotLoginFor]
  );
  const tabCounts = useMemo(() => buildTabCounts(entries), [entries]);
  // Providers without credentials stay out of the strip; the active tab always remains reachable.
  const visibleTabIds = useMemo(
    () => TAB_IDS.filter((id) => id === 'all' || id === tab || (tabCounts[id] ?? 0) > 0),
    [tabCounts, tab]
  );
  // Account-level settings span every page and tab, so count over all entries.
  const codexCreditOverageCounts = useMemo(
    () =>
      countCodexCreditOverageKeys(
        entries.filter((entry) => entry.type === 'codex').map((entry) => entry.file)
      ),
    [entries]
  );
  const attentionStates = useMemo(
    () =>
      new Map(
        entries.map((entry) => [
          attentionKey(entry),
          needsSignIn(entry) ? { status: 'error' } : getQuota(entry),
        ])
      ),
    [entries, getQuota, needsSignIn]
  );
  const searchedEntries = useMemo(
    () => filterEntriesBySearch(filterEntriesByTab(entries, tab), search),
    [entries, tab, search]
  );
  const filteredEntries = useMemo(
    () =>
      attentionKeys
        ? searchedEntries.filter((entry) => attentionKeys.has(attentionKey(entry)))
        : searchedEntries,
    [attentionKeys, searchedEntries]
  );
  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    setPage(1);
  }, []);

  const resolveNextRecovery = useCallback(
    (entry: QuotaFileEntry) => nextRecoveryMs(entry.type, getQuota(entry), sortNow),
    [getQuota, sortNow]
  );
  // 排序在分页之前：否则「最快恢复」只在当前页内成立。
  const sortedEntries = useMemo(
    () =>
      partitionFirst(sortQuotaEntries(filteredEntries, sortMode, resolveNextRecovery), needsSignIn),
    [filteredEntries, needsSignIn, sortMode, resolveNextRecovery]
  );

  const { pageItems, currentPage, totalPages } = useMemo(
    () => paginate(sortedEntries, page, QUOTA_PAGE_SIZE),
    [sortedEntries, page]
  );
  // The attention filter only narrows the view: automatic reads keep working on the page the
  // unfiltered grid would show ("Refresh all" re-reads the cards on screen).
  const loaderItems = useMemo(
    () =>
      attentionOnly
        ? paginate(
            partitionFirst(
              sortQuotaEntries(searchedEntries, sortMode, resolveNextRecovery),
              needsSignIn
            ),
            page,
            QUOTA_PAGE_SIZE
          ).pageItems
        : pageItems,
    [attentionOnly, searchedEntries, needsSignIn, sortMode, resolveNextRecovery, page, pageItems]
  );

  const handleTabChange = useCallback((next: string) => {
    setTab(next as QuotaTabId);
    setPage(1);
    writeQuotaUiState({ tab: next as QuotaTabId });
  }, []);

  const clearAttention = useCallback(() => {
    setAttentionKeys(null);
    setPage(1);
    workbenchRef.current?.focus({ preventScroll: true });
  }, []);
  const toggleAttention = useCallback(() => {
    if (attentionKeys) {
      clearAttention();
      return;
    }
    // The count spans every tab, so the filter does too.
    setAttentionKeys(
      attentionSnapshot(entries.map(attentionKey), (key) => attentionStates.get(key))
    );
    setSearch('');
    setTab('all');
    writeQuotaUiState({ tab: 'all' });
    setPage(1);
  }, [attentionKeys, attentionStates, clearAttention, entries]);

  const handleSortModeChange = useCallback((next: string) => {
    setSortMode(next as QuotaSortMode);
    setPage(1);
    writeQuotaUiState({ sortMode: next as QuotaSortMode });
  }, []);

  const handleLayoutChange = useCallback((next: CardLayout) => {
    setLayout(next);
    writeCardLayout(QUOTA_CARD_LAYOUT_KEY, next);
  }, []);

  const toggleExpandedCard = useCallback((key: string) => {
    setExpandedCards((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  const sortOptions = useMemo(
    () =>
      QUOTA_SORT_MODES.map((mode) => ({ value: mode, label: t(`quota_management.sort_${mode}`) })),
    [t]
  );

  const { loadedCount, attentionCount, signInCount } = useMemo(() => {
    let loaded = 0;
    let signIn = 0;
    let attention = 0;
    entries.forEach((entry) => {
      const state = getQuota(entry);
      if (needsSignIn(entry)) signIn += 1;
      else if (lastReadFailed(state)) attention += 1;
      else if (state?.status === 'success') loaded += 1;
    });
    return { loadedCount: loaded, attentionCount: attention, signInCount: signIn };
  }, [entries, getQuota, needsSignIn]);

  // 剪枝：文件列表落定后，各 provider 缓存只保留仍存在的凭证
  useEffect(() => {
    if (loading || error || filesGeneration !== sessionGeneration) return;
    const survivorsByType = new Map<QuotaProviderType, Set<string>>(
      QUOTA_TAB_ORDER.map((type) => [type, new Set<string>()])
    );
    entries.forEach((entry) => survivorsByType.get(entry.type)?.add(getQuotaCacheKey(entry.file)));

    QUOTA_TAB_ORDER.forEach((type) => {
      const survivors = survivorsByType.get(type) ?? new Set<string>();
      const setQuota = getQuotaSetter(QUOTA_ADAPTERS[type]);
      setQuota((prev) => {
        const staleKeys = Object.keys(prev).filter((name) => !survivors.has(name));
        if (staleKeys.length === 0) return prev;
        const next = { ...prev };
        staleKeys.forEach((name) => delete next[name]);
        return next;
      });
    });
  }, [entries, error, filesGeneration, loading, sessionGeneration]);

  // Once none of the filtered accounts is failing or being re-read, the filter has done its job.
  useEffect(() => {
    if (attentionKeys && attentionSettled(attentionKeys, (key) => attentionStates.get(key))) {
      setAttentionKeys(null);
    }
  }, [attentionKeys, attentionStates]);

  /* ---------- 加载与操作 ---------- */

  const { batchLoading, loadQuota } = useQuotaBatchLoader();
  const { resettingQuotaName, refreshQuota, resetQuota, settleReset } = useQuotaActions(
    disableControls,
    labelForFile
  );

  const { signInHandler, signInDialog } = useAccountSignIn(
    files,
    useCallback(
      (file) => {
        useQuotaStore.getState().clearQuotaCache([file.name]);
        void loadFiles();
      },
      [loadFiles]
    ),
    labelForFile
  );

  const pendingRefreshRef = useRef<number | null>(null);
  const prevLoadingRef = useRef(loading);

  // 刷新全部：先重取文件列表，待其落定（loading 下降沿）再批量拉当前页额度
  const handleRefreshAll = useCallback(() => {
    if (disableControls) return;
    pendingRefreshRef.current = sessionGeneration;
    void loadFiles();
  }, [disableControls, loadFiles, sessionGeneration]);

  useEffect(() => {
    const wasLoading = prevLoadingRef.current;
    prevLoadingRef.current = loading;

    const requestedSession = pendingRefreshRef.current;
    if (requestedSession === null) return;
    if (requestedSession !== sessionGeneration) {
      pendingRefreshRef.current = null;
      return;
    }
    if (loading || !wasLoading) return;

    pendingRefreshRef.current = null;
    if (
      canRefreshQuotaAfterList(
        requestedSession,
        sessionGeneration,
        filesGeneration,
        Boolean(error),
        disableControls
      )
    ) {
      void loadQuota(selectRefreshTargets(pageItems, getQuota, Date.now()), { refresh: true });
    }
  }, [
    disableControls,
    error,
    filesGeneration,
    getQuota,
    loading,
    loadQuota,
    pageItems,
    sessionGeneration,
  ]);

  useDevinQuotaAutoLoad(
    loaderItems,
    disableControls ||
      loading ||
      batchLoading ||
      Boolean(error) ||
      filesGeneration !== sessionGeneration,
    loadQuota
  );

  useQuotaAutoRevalidate(
    loaderItems,
    disableControls ||
      loading ||
      batchLoading ||
      Boolean(error) ||
      filesGeneration !== sessionGeneration,
    loadQuota
  );

  const canUseActions = !disableControls && !loading && filesGeneration === sessionGeneration;

  /* ---------- 首屏卡片一次性级联入场 ----------
   * 首批数据渲染后立即翻转 cardsAnimated；已挂载的卡片在挂载时捕获过自己的
   * 延迟（QuotaCard 内 useState 初始化），后续切 tab/翻页/刷新新挂载的卡片
   * 拿到 null —— 不重播。 */

  const [cardsAnimated, setCardsAnimated] = useState(false);
  const enableCardEntrance = !cardsAnimated && !loading && pageItems.length > 0;
  useEffect(() => {
    if (enableCardEntrance) {
      setCardsAnimated(true);
    }
  }, [enableCardEntrance]);
  const cardEntranceDelay = (index: number): number | null => {
    if (!enableCardEntrance) return null;
    if (pageItems.length <= 1) return 0;
    return Math.round((index / (pageItems.length - 1)) * CARD_ENTRANCE_BUDGET_MS);
  };

  /* ---------- 渲染 ---------- */

  const cardKey = (entry: QuotaFileEntry) => `${entry.type}:${getQuotaCacheKey(entry.file)}`;
  const renderCard = (entry: QuotaFileEntry, index: number) => {
    const key = cardKey(entry);
    return (
      <QuotaCard
        key={key}
        entry={entry}
        labelForFile={labelForFile}
        showEmails={showEmails}
        quota={getQuota(entry)}
        resolvedTheme={resolvedTheme}
        canRefresh={canUseActions && !entry.file.disabled}
        resetting={resettingQuotaName === getQuotaCacheKey(entry.file)}
        entranceDelayMs={cardEntranceDelay(index)}
        creditOverageSharedCount={
          entry.type === 'codex'
            ? codexCreditOverageCounts.get(codexCreditOverageKey(entry.file) ?? '')
            : undefined
        }
        glance={layout === 'compact' ? !expandedCards.has(key) : undefined}
        onToggleGlance={() => toggleExpandedCard(key)}
        onRefresh={() => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
        onReset={(creditId) => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type], creditId)}
        onResetClaimed={(cooldownCleared) =>
          settleReset(entry.file, QUOTA_ADAPTERS[entry.type], cooldownCleared)
        }
        onSignIn={signInHandler(entry.file)}
      />
    );
  };

  const isEmpty = !loading && filteredEntries.length === 0;

  return (
    <div className={styles.page} ref={revealRef}>
      <QuotaHeader
        totalCount={entries.length}
        loadedCount={loadedCount}
        attentionCount={attentionCount}
        signInCount={signInCount}
        attentionActive={attentionOnly}
        onToggleAttention={toggleAttention}
        refreshing={loading || batchLoading}
        disableControls={disableControls}
        onRefreshAll={handleRefreshAll}
      />

      {!loading && !error && filesGeneration === sessionGeneration && (
        <QuotaPoolSummary entries={entries} quotaFor={getQuota} onJumpToAccounts={jumpToAccounts} />
      )}

      <section
        className={styles.workbench}
        ref={workbenchRef}
        tabIndex={-1}
        aria-labelledby="quota-accounts-heading"
      >
        <h2 id="quota-accounts-heading" className={styles.srOnly}>
          {t('quota_management.accounts_heading')}
        </h2>
        {/* 提供商导航与搜索工具栏分层，避免不同控件争夺视觉焦点。 */}
        <div className={styles.tabsRow} data-reveal>
          <ProviderTabs
            types={visibleTabIds}
            counts={tabCounts}
            active={tab}
            resolvedTheme={resolvedTheme}
            onChange={handleTabChange}
          />
        </div>

        <div className={styles.toolbar}>
          <div className={styles.search}>
            <IconSearch size={16} className={styles.searchIcon} aria-hidden="true" />
            <input
              ref={searchInputRef}
              className={styles.searchInput}
              type="search"
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder={t('quota_management.search_placeholder')}
              aria-label={t('quota_management.search_label')}
            />
            {search && (
              <button
                type="button"
                className={styles.clearSearch}
                aria-label={t('quota_management.search_clear')}
                title={t('quota_management.search_clear')}
                onClick={() => {
                  handleSearchChange('');
                  searchInputRef.current?.focus();
                }}
              >
                <IconX size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className={styles.viewControls}>
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={showEmails}
              onClick={() => setShowEmails((value) => !value)}
            >
              {t(showEmails ? 'quota_pool.hide_emails' : 'quota_pool.show_emails')}
            </Button>
            <div className={styles.sort}>
              <Select
                value={sortMode}
                options={sortOptions}
                onChange={handleSortModeChange}
                ariaLabel={t('quota_management.sort_label')}
                size="sm"
              />
            </div>
            <CardLayoutSwitch
              className={styles.layoutSwitch}
              value={layout}
              onChange={handleLayoutChange}
            />
          </div>
        </div>

        <p className={styles.legendNote}>{t('quota_management.percent_legend')}</p>

        {attentionOnly && (
          <div className={styles.filterNotice} role="status">
            <span>{t('quota_management.attention_filter', { count: filteredEntries.length })}</span>
            <button type="button" className={styles.filterClear} onClick={clearAttention}>
              {t('quota_management.attention_clear')}
            </button>
          </div>
        )}

        {error && (
          <div className={styles.errorBanner} role="alert">
            {error}
          </div>
        )}

        {loading ? (
          <div className={styles.grid} aria-hidden="true">
            {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
              <Skeleton key={index} height={168} rounded={14} />
            ))}
          </div>
        ) : isEmpty ? (
          <EmptyState
            title={
              search.trim()
                ? t('quota_management.search_empty_title')
                : tab === 'all'
                  ? t('quota_management.empty_title')
                  : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_title`)
            }
            description={
              search.trim()
                ? t('quota_management.search_empty_desc')
                : tab === 'all'
                  ? t('quota_management.empty_desc')
                  : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_desc`)
            }
            action={
              search.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => handleSearchChange('')}>
                  {t('quota_management.search_clear')}
                </Button>
              ) : tab === 'all' ? undefined : (
                <Button variant="secondary" size="sm" onClick={() => handleTabChange('all')}>
                  {t('auth_files.filter_all')}
                </Button>
              )
            }
          />
        ) : (
          // One container for every layout, so switching layouts never remounts the cards.
          <StackedColumns
            stacked={layout !== 'even'}
            className={layout === 'even' ? styles.grid : undefined}
            {...(layout === 'compact' ? QUOTA_COMPACT_COLUMNS : QUOTA_STACKED_COLUMNS)}
            items={pageItems.map((entry, index) => ({
              key: cardKey(entry),
              node: renderCard(entry, index),
              settled: getQuota(entry)?.status !== 'loading',
            }))}
          />
        )}

        {!loading && filteredEntries.length > QUOTA_PAGE_SIZE && (
          <div className={styles.pagination}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
            >
              {t('auth_files.pagination_prev')}
            </Button>
            <div className={styles.pageInfo}>
              {t('auth_files.pagination_info', {
                current: currentPage,
                total: totalPages,
                count: filteredEntries.length,
              })}
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
              disabled={currentPage >= totalPages}
            >
              {t('auth_files.pagination_next')}
            </Button>
          </div>
        )}

        {/* Recorded history analyses the accounts above, so it follows the cards. */}
        <QuotaHistoryPanel
          enabled={true}
          provider={tab === 'all' ? undefined : tab}
          entries={filesGeneration === sessionGeneration ? entries : []}
          showEmails={showEmails}
        />

        {/* 时间线只比较当前页凭证，避免大量凭证一次性生成无界泳道。 */}
        <QuotaTimeline
          labelForFile={labelForFile}
          showEmails={showEmails}
          entries={pageItems}
          quotaFor={getQuota}
          displayNameFor={displayNameFor}
          resolvedTheme={resolvedTheme}
        />
      </section>
      {signInDialog}
    </div>
  );
}
