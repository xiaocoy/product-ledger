import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight, CalendarRange, CheckCircle2, CircleAlert, FileSpreadsheet, Layers3,
  LayoutDashboard, List, LoaderCircle, Plus, ReceiptText, RotateCcw, ShieldCheck, Trash2, Upload, X,
} from 'lucide-react';
import Modal from './Modal';
import BatchMoneyModal, { BATCH_MONEY_CONFIG } from './BatchMoneyModal';
import BatchSold from './BatchSold';
import ProductForm from './ProductForm';
import StatusChangeModal, { type StatusAmounts } from './StatusChangeModal';
import ReturnProductModal, { type ReturnPayload } from './ReturnProductModal';
import BacklogSettingsModal from './BacklogSettingsModal';
import NewYear from './NewYear';
import { api, ApiError, jsonOptions } from './api';
import Dashboard, { type DashboardSummary as Summary } from './Dashboard';
import EntryPage, { type Entry, type EntryInput, type EntryKind, type LinkedProduct } from './Entries';
import ProductsPage from './ProductsPage';
import type { ProductGroupSort } from './productGroupsModel';
import type { OverviewData } from './Overview';
import {
  currentShanghaiYear,
  DEFAULT_BACKLOG_DAYS,
  formatNullableMoney,
  inventoryAgeDays,
  isoDateToUtcMs,
  salePlatformLabel,
  todayInShanghai,
  type BatchMoneyKind,
  type BatchMoneyMode,
  type BatchShippingSplitMode,
  type Product,
  type SalePlatform,
} from './LedgerTypes';

const Overview = lazy(() => import('./Overview'));
const PurchaseStats = lazy(() => import('./PurchaseStats'));

type ImportPreview = {
  token: string;
  ledgerYear: number;
  fileName: string;
  rowCount: number;
  duplicate: boolean;
  missing: { purchase: number; rebate: number; sale: number; shipping: number };
  preview: Product[];
};
type RestorePreview = {
  token: string;
  fileName: string;
  rowCount: number;
  extraIncomeCount: number;
  unexpectedLossCount: number;
  schemaVersion: number;
  years: number[];
};
type Toast = { text: string; error?: boolean };
type Page = 'overview' | 'dashboard' | 'products' | 'extra-ledger' | 'purchases';
type LoadOptions = { force?: boolean; includeSettings?: boolean; checkYearFirst?: boolean };

const pageLabels: Record<Page, string> = {
  overview: '账单总览',
  dashboard: '年度概览',
  products: '商品明细',
  'extra-ledger': '额外收支',
  purchases: '进货统计',
};
const navigationItems: readonly { page: Page; icon: typeof Layers3; dividerBefore?: boolean }[] = [
  { page: 'dashboard', icon: LayoutDashboard },
  { page: 'products', icon: List },
  { page: 'extra-ledger', icon: ArrowLeftRight },
  { page: 'purchases', icon: CalendarRange },
  { page: 'overview', icon: Layers3, dividerBefore: true },
];

function routeFromPath(pathname: string): { page: Page; entryFilter?: 'all' | EntryKind } {
  if (pathname === '/extra-income') return { page: 'extra-ledger', entryFilter: 'extra-income' };
  if (pathname === '/unexpected-loss') return { page: 'extra-ledger', entryFilter: 'unexpected-loss' };
  const candidate = pathname.slice(1) as Page;
  return { page: Object.hasOwn(pageLabels, candidate) ? candidate : 'dashboard' };
}

const YEAR_STORAGE_KEY = 'product-ledger:selected-year';
function readStoredYear(): number | null {
  try {
    const raw = window.localStorage.getItem(YEAR_STORAGE_KEY);
    if (!raw || !/^\d{4}$/.test(raw)) return null;
    const year = Number(raw);
    return year >= 1900 && year <= 9999 ? year : null;
  } catch {
    return null;
  }
}
function writeStoredYear(year: number) {
  try { window.localStorage.setItem(YEAR_STORAGE_KEY, String(year)); } catch { /* Ignore storage failures. */ }
}

export default function App() {
  const initialRoute = useMemo(() => routeFromPath(window.location.pathname), []);
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [entryFilterPreset, setEntryFilterPreset] = useState<'all' | EntryKind>(initialRoute.entryFilter ?? 'all');
  const [ledgerYear, setLedgerYear] = useState<number>(() => readStoredYear() ?? currentShanghaiYear());
  const yearInitialized = useRef(readStoredYear() !== null);
  const [years, setYears] = useState<number[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [extraIncome, setExtraIncome] = useState<Entry[]>([]);
  const [unexpectedLoss, setUnexpectedLoss] = useState<Entry[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Product list filter & batch selection state
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | SalePlatform>('all');
  const [backlogOnly, setBacklogOnly] = useState(false);
  const [backlogDays, setBacklogDays] = useState<number>(DEFAULT_BACKLOG_DAYS);
  const [sort, setSort] = useState('oldest');
  const [groupSort, setGroupSort] = useState<ProductGroupSort>('recent');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [batchMode, setBatchMode] = useState(false);

  // Dialog & action state
  const [newYearOpen, setNewYearOpen] = useState(false);
  const [backlogSettingsOpen, setBacklogSettingsOpen] = useState(false);
  const [entryDialogOpen, setEntryDialogOpen] = useState(false);
  const [batchMoneyModal, setBatchMoneyModal] = useState<{ kind: BatchMoneyKind; products: Product[] } | null>(null);
  const [soldTargets, setSoldTargets] = useState<Product[] | null>(null);
  const [formModal, setFormModal] = useState<{ product: Product | null; template?: Product | null } | null>(null);
  const [returnTarget, setReturnTarget] = useState<Product | null>(null);
  const [returnConflict, setReturnConflict] = useState(false);
  const [deleteProduct, setDeleteProduct] = useState<Product | null>(null);
  const [statusChange, setStatusChange] = useState<{ product: Product; nextStatus: Product['status'] } | null>(null);
  const [statusConflict, setStatusConflict] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [modalError, setModalError] = useState('');
  const [toast, setToast] = useState<Toast | null>(null);

  const moreMenu = useRef<HTMLDetailsElement>(null);
  const loadVersion = useRef(0);
  const loadedYearRef = useRef<number | null>(null);
  const settingsLoadedRef = useRef(false);
  const lastSelectedId = useRef<number | null>(null);

  const applyYearFallback = useCallback((availableYears: number[]): boolean => {
    if (!yearInitialized.current) {
      yearInitialized.current = true;
      const latest = availableYears[0];
      if (latest === undefined) throw new Error('暂无可用年份，请重新加载账单。');
      writeStoredYear(latest);
      if (latest !== ledgerYear) {
        loadedYearRef.current = null;
        setSummary(null);
        setLedgerYear(latest);
        return true;
      }
    } else if (!availableYears.includes(ledgerYear)) {
      const fallback = availableYears[0];
      if (fallback === undefined) throw new Error('暂无可用年份，请重新加载账单。');
      writeStoredYear(fallback);
      loadedYearRef.current = null;
      setSummary(null);
      setLedgerYear(fallback);
      return true;
    }
    return false;
  }, [ledgerYear]);

  const loadData = useCallback(async (options: LoadOptions = {}) => {
    const { force = false, includeSettings = false, checkYearFirst = false } = options;
    if (!force && page !== 'overview' && yearInitialized.current && loadedYearRef.current === ledgerYear) {
      setLoading(false);
      return;
    }
    const version = ++loadVersion.current;
    setLoading(true);
    setLoadError('');
    try {
      if (page === 'overview') {
        const [yearResponse, allYears] = await Promise.all([
          api<{ years: number[] }>('/api/years'),
          api<OverviewData>('/api/overview'),
        ]);
        if (version !== loadVersion.current) return;
        setYears(yearResponse.years);
        setOverview(allYears);
        applyYearFallback(yearResponse.years);
        return;
      }

      const needSettings = includeSettings || !settingsLoadedRef.current;
      const scope = `?year=${ledgerYear}`;

      if (!yearInitialized.current || checkYearFirst) {
        const yearResponse = await api<{ years: number[] }>('/api/years');
        if (version !== loadVersion.current) return;
        setYears(yearResponse.years);
        if (applyYearFallback(yearResponse.years)) return;

        const [productResponse, summaryResponse, incomeResponse, lossResponse, settingsResponse] = await Promise.all([
          api<{ products: Product[] }>(`/api/products${scope}`),
          api<Summary>(`/api/summary${scope}`),
          api<{ entries: Entry[] }>(`/api/extra-income${scope}`),
          api<{ entries: Entry[] }>(`/api/unexpected-loss${scope}`),
          needSettings ? api<{ backlogDays: number }>('/api/settings') : Promise.resolve(null),
        ]);
        if (version !== loadVersion.current) return;
        setProducts(productResponse.products);
        setSummary(summaryResponse);
        setExtraIncome(incomeResponse.entries);
        setUnexpectedLoss(lossResponse.entries);
        if (settingsResponse) {
          setBacklogDays(settingsResponse.backlogDays);
          settingsLoadedRef.current = true;
        }
        loadedYearRef.current = ledgerYear;
        return;
      }

      // Parallelize /api/years with year-scoped reads to eliminate the serial waterfall.
      const [yearResult, productResult, summaryResult, incomeResult, lossResult, settingsResult] = await Promise.allSettled([
        api<{ years: number[] }>('/api/years'),
        api<{ products: Product[] }>(`/api/products${scope}`),
        api<Summary>(`/api/summary${scope}`),
        api<{ entries: Entry[] }>(`/api/extra-income${scope}`),
        api<{ entries: Entry[] }>(`/api/unexpected-loss${scope}`),
        needSettings ? api<{ backlogDays: number }>('/api/settings') : Promise.resolve(null),
      ]);
      if (version !== loadVersion.current) return;
      if (yearResult.status === 'rejected') throw yearResult.reason;
      setYears(yearResult.value.years);
      if (applyYearFallback(yearResult.value.years)) return;

      if (productResult.status === 'rejected') throw productResult.reason;
      if (summaryResult.status === 'rejected') throw summaryResult.reason;
      if (incomeResult.status === 'rejected') throw incomeResult.reason;
      if (lossResult.status === 'rejected') throw lossResult.reason;
      if (settingsResult.status === 'rejected') throw settingsResult.reason;
      setProducts(productResult.value.products);
      setSummary(summaryResult.value);
      setExtraIncome(incomeResult.value.entries);
      setUnexpectedLoss(lossResult.value.entries);
      if (settingsResult.value) {
        setBacklogDays(settingsResult.value.backlogDays);
        settingsLoadedRef.current = true;
      }
      loadedYearRef.current = ledgerYear;
    } catch (error) {
      if (version === loadVersion.current) {
        setLoadError(error instanceof Error ? error.message : '无法读取账单，请重试。');
      }
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [ledgerYear, page, applyYearFallback]);

  const reloadCurrent = useCallback((options: Omit<LoadOptions, 'force'> = {}) => {
    loadedYearRef.current = null;
    return loadData({ ...options, force: true });
  }, [loadData]);

  useEffect(() => { void loadData(); }, [loadData]);
  useEffect(() => { setSelectedIds(new Set()); lastSelectedId.current = null; }, [query, status, platformFilter, backlogOnly]);
  useEffect(() => { if (page !== 'products') { setSelectedIds(new Set()); setBatchMode(false); lastSelectedId.current = null; } }, [page]);
  useEffect(() => {
    const existingIds = new Set(products.map(product => product.id));
    setSelectedIds(current => {
      if (current.size === 0) return current;
      const next = new Set([...current].filter(id => existingIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [products]);
  useEffect(() => {
    const resolved = routeFromPath(window.location.pathname);
    if (window.location.pathname !== `/${resolved.page}`) window.history.replaceState({}, '', `/${resolved.page}`);
    const popState = () => {
      const next = routeFromPath(window.location.pathname);
      setPage(next.page);
      if (next.entryFilter) setEntryFilterPreset(next.entryFilter);
    };
    window.addEventListener('popstate', popState);
    return () => window.removeEventListener('popstate', popState);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const resetFiltersAndSelection = () => {
    setQuery('');
    setStatus('all');
    setPlatformFilter('all');
    setBacklogOnly(false);
    setSort('oldest');
    setGroupSort('recent');
    setSelectedIds(new Set());
    setBatchMode(false);
    lastSelectedId.current = null;
  };

  const hasOpenDialog = newYearOpen || backlogSettingsOpen || entryDialogOpen || formModal !== null
    || Boolean(batchMoneyModal || soldTargets || returnTarget || deleteProduct || statusChange || importPreview || restorePreview);

  const navigate = (next: Page) => {
    if (next === 'extra-ledger') setEntryFilterPreset('all');
    if (next !== page) {
      if (next === 'overview' || loadedYearRef.current !== ledgerYear) {
        ++loadVersion.current;
      }
      window.history.pushState({}, '', `/${next}`);
      setPage(next);
    }
  };

  const changeYear = (year: number) => {
    if (Boolean(actionBusy) || hasOpenDialog) return;
    ++loadVersion.current;
    loadedYearRef.current = null;
    yearInitialized.current = true;
    writeStoredYear(year);
    setLedgerYear(year);
    setSummary(null);
    setProducts([]);
    setExtraIncome([]);
    setUnexpectedLoss([]);
    resetFiltersAndSelection();
    setToast(null);
    if (moreMenu.current) moreMenu.current.open = false;
  };

  const createYear = async (year: number) => {
    setActionBusy('year-create');
    try {
      const result = await api<{ year: number; years: number[] }>('/api/years', jsonOptions({ year }));
      ++loadVersion.current;
      loadedYearRef.current = null;
      yearInitialized.current = true;
      writeStoredYear(result.year);
      setYears(result.years);
      setLedgerYear(result.year);
      setNewYearOpen(false);
      setSummary(null);
      setProducts([]);
      setExtraIncome([]);
      setUnexpectedLoss([]);
      resetFiltersAndSelection();
      setToast({ text: `${result.year} 年账单已创建，当前为空账单` });
      navigate('dashboard');
    } finally {
      setActionBusy('');
    }
  };

  const productNumbers = useMemo(() => new Map(products.map((product, index) => [product.id, index + 1])), [products]);
  const productNo = useCallback((id: number) => productNumbers.get(id) ?? id, [productNumbers]);
  const linkedProducts = useMemo<LinkedProduct[]>(() => products
    .map((product, index) => ({ product, number: index + 1 }))
    .filter(({ product }) => product.status === 'sold')
    .map(({ product, number }) => ({
      id: product.id, number, brand: product.brand, style: product.style, sku: product.sku, size: product.size, salePlatform: product.salePlatform,
    })), [products]);
  const commonShippingCents = useMemo(() => {
    const counts = new Map<number, number>();
    for (const product of products) {
      if (product.shippingCents !== null && product.shippingCents > 0) {
        counts.set(product.shippingCents, (counts.get(product.shippingCents) ?? 0) + 1);
      }
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 3).map(([cents]) => cents);
    return [0, ...top];
  }, [products]);

  const todayText = todayInShanghai();
  const todayUtcMs = useMemo(() => isoDateToUtcMs(todayText), [todayText]);
  const backlogStats = useMemo(() => {
    let count = 0, netCostCents = 0;
    for (const product of products) {
      if (product.status === 'unsold' && inventoryAgeDays(product.addedDate, todayUtcMs) > backlogDays) {
        count++;
        if (product.netCostCents !== null) netCostCents += product.netCostCents;
      }
    }
    return { count, netCostCents };
  }, [products, todayUtcMs, backlogDays]);

  const clearProductFilters = () => { setQuery(''); setStatus('all'); setPlatformFilter('all'); setBacklogOnly(false); };
  const openBacklogProducts = () => {
    setQuery(''); setStatus('all'); setPlatformFilter('all'); setBacklogOnly(true); setSort('added-asc'); setGroupSort('added-asc');
    navigate('products');
  };
  const openProductsByDate = (date: string) => {
    setQuery(date); setStatus('all'); setPlatformFilter('all'); setBacklogOnly(false); setSort('oldest'); setGroupSort('oldest');
    navigate('products');
  };

  const selectProduct = (id: number, filteredIds: number[], shiftKey = false) => {
    if (shiftKey && lastSelectedId.current !== null) {
      const start = filteredIds.indexOf(lastSelectedId.current);
      const end = filteredIds.indexOf(id);
      if (start !== -1 && end !== -1) {
        const rangeIds = filteredIds.slice(Math.min(start, end), Math.max(start, end) + 1);
        setSelectedIds(current => { const next = new Set(current); for (const itemId of rangeIds) next.add(itemId); return next; });
        lastSelectedId.current = id;
        return;
      }
    }
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    lastSelectedId.current = id;
  };
  const toggleGroupSelection = (groupIds: number[]) => {
    if (!groupIds.length) return;
    setSelectedIds(current => {
      const next = new Set(current);
      const allSelected = groupIds.every(id => next.has(id));
      if (allSelected) {
        for (const id of groupIds) next.delete(id);
      } else {
        for (const id of groupIds) next.add(id);
      }
      return next;
    });
    lastSelectedId.current = groupIds.at(-1) ?? null;
  };
  const selectVisibleProducts = (filteredIds: number[]) => {
    setSelectedIds(new Set(filteredIds));
    lastSelectedId.current = filteredIds.at(-1) ?? null;
  };
  const exitBatchMode = () => { setBatchMode(false); setSelectedIds(new Set()); lastSelectedId.current = null; };

  const busy = Boolean(actionBusy);

  const beginBatchMoney = (kind: BatchMoneyKind) => {
    if (busy || loading || !selectedIds.size) return;
    setBatchMoneyModal({ kind, products: products.filter(product => selectedIds.has(product.id)).map(product => ({ ...product })) });
  };
  const saveBatchMoney = async (
    kind: BatchMoneyKind,
    ids: number[],
    cents: number,
    mode: BatchMoneyMode,
    splitMode?: BatchShippingSplitMode,
  ) => {
    const config = BATCH_MONEY_CONFIG[kind];
    setActionBusy(`batch-${kind}`);
    try {
      const payload: Record<string, unknown> = { ids, [config.field]: cents, mode, ledgerYear };
      if (kind === 'shipping' && splitMode === 'split-total') payload.splitMode = 'split-total';
      const result = await api<{ selectedCount: number; updatedCount: number; skippedCount: number; unchangedCount: number }>(
        config.endpoint,
        jsonOptions(payload),
      );
      await reloadCurrent();
      setSelectedIds(new Set());
      lastSelectedId.current = null;
      setBatchMoneyModal(null);
      const actionLabel = kind === 'shipping' && splitMode === 'split-total' ? '总运费已均摊填写' : `${config.label}已批量填写`;
      setToast({ text: `${actionLabel}：更新 ${result.updatedCount} 件，跳过 ${result.skippedCount} 件，金额相同未变 ${result.unchangedCount} 件` });
    } finally {
      setActionBusy('');
    }
  };

  const beginBatchSold = () => {
    if (busy || loading || !selectedIds.size) return;
    setSoldTargets(products.filter(product => selectedIds.has(product.id)).map(product => ({ ...product })));
  };
  const saveBatchSold = async (ids: number[], salePlatform: SalePlatform) => {
    setActionBusy('batch-sold');
    try {
      const result = await api<{ selectedCount: number; updatedCount: number; skippedCount: number }>('/api/products/batch-sold', jsonOptions({ ids, salePlatform, ledgerYear }));
      await reloadCurrent();
      setSelectedIds(new Set());
      lastSelectedId.current = null;
      setSoldTargets(null);
      setToast({ text: `出售状态已批量标记（${salePlatformLabel(salePlatform)}）：更新 ${result.updatedCount} 件，已出售跳过 ${result.skippedCount} 件` });
    } finally {
      setActionBusy('');
    }
  };
  const editMissingSoldProduct = (product: Product) => { setSoldTargets(null); exitBatchMode(); setFormModal({ product }); };

  const afterSave = async ({
    editing,
    continueAdding,
    createdCount = 1,
  }: {
    editing: boolean;
    continueAdding: boolean;
    createdCount?: number;
  }) => {
    if (!continueAdding) setFormModal(null);
    await reloadCurrent();
    if (editing) {
      setToast({ text: '商品已更新' });
    } else if (createdCount > 1) {
      setToast({ text: continueAdding ? `已批量新增 ${createdCount} 件商品，可继续录入同款` : `已批量新增 ${createdCount} 件商品` });
    } else {
      setToast({ text: continueAdding ? '商品已添加，可继续录入同款' : '商品已添加' });
    }
  };

  const saveEntry = async (kind: EntryKind, entry: Entry | null, input: EntryInput) => {
    setActionBusy('entry-save');
    try {
      await api<{ entry: Entry }>(entry ? `/api/${kind}/${entry.id}` : `/api/${kind}`, jsonOptions({ ...input, ledgerYear }, entry ? 'PUT' : 'POST'));
      await reloadCurrent();
      setToast({ text: `${kind === 'extra-income' ? '收入' : '损失'}记录已${entry ? '更新' : '添加'}` });
    } finally {
      setActionBusy('');
    }
  };
  const deleteEntry = async (kind: EntryKind, entry: Entry) => {
    setActionBusy('entry-delete');
    try {
      await api<void>(`/api/${kind}/${entry.id}?year=${ledgerYear}`, { method: 'DELETE' });
      await reloadCurrent();
      setToast({ text: `${kind === 'extra-income' ? '收入' : '损失'}记录已删除` });
    } finally {
      setActionBusy('');
    }
  };

  const beginStatusChange = (product: Product, nextStatus: Product['status']) => {
    if (nextStatus === product.status || busy) return;
    setStatusChange({ product, nextStatus });
    setStatusConflict(false);
    setModalError('');
  };
  const confirmStatusChange = async (amounts?: StatusAmounts, salePlatform?: SalePlatform) => {
    if (!statusChange || statusConflict) return;
    const target = statusChange;
    const no = productNo(target.product.id);
    setActionBusy('status');
    setModalError('');
    try {
      const payload: Record<string, unknown> = {
        status: target.nextStatus,
        expectedStatus: target.product.status,
        ledgerYear,
      };
      if (target.nextStatus === 'sold') payload.salePlatform = salePlatform ?? 'dewu';
      if (amounts && Object.keys(amounts).length > 0) payload.amounts = amounts;
      await api<{ product: Product }>(`/api/products/${target.product.id}/status`, jsonOptions(payload, 'PATCH'));
      setStatusChange(null);
      await reloadCurrent();
      setToast({ text: `商品 #${no} 已改为${target.nextStatus === 'sold' ? `已出售（${salePlatformLabel(salePlatform ?? 'dewu')}）` : '未出售'}` });
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '状态修改失败，请重试。');
      if (error instanceof ApiError && error.status === 409) setStatusConflict(true);
    } finally {
      setActionBusy('');
    }
  };

  const confirmReturnProduct = async (payload: ReturnPayload) => {
    if (!returnTarget || returnConflict) return;
    const target = returnTarget;
    const no = productNo(target.id);
    setActionBusy('return');
    setModalError('');
    try {
      const result = await api<{ disposition: 'keep' | 'refund'; removedProductId: number | null; product: Product | null; lossEntry: Entry | null }>(
        `/api/products/${target.id}/return`,
        jsonOptions({ ...payload, ledgerYear }),
      );
      setReturnTarget(null);
      await reloadCurrent();
      const lossText = result.lossEntry ? `，已记入意外损失 ¥ ${formatNullableMoney(result.lossEntry.amountCents)}` : '（无运费损失）';
      setToast({
        text: result.disposition === 'refund'
          ? `商品 #${no} 已退回原渠道并移除${lossText}`
          : `商品 #${no} 已退回库存待重售${lossText}`,
      });
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '退回处理失败，请重试。');
      if (error instanceof ApiError && error.status === 409) setReturnConflict(true);
    } finally {
      setActionBusy('');
    }
  };

  const saveBacklogDays = async (nextDays: number) => {
    setActionBusy('settings');
    try {
      const updated = await api<{ backlogDays: number }>('/api/settings', jsonOptions({ backlogDays: nextDays }, 'PUT'));
      setBacklogDays(updated.backlogDays);
      settingsLoadedRef.current = true;
      setBacklogSettingsOpen(false);
      setToast({ text: `积压提醒已更新为超过 ${updated.backlogDays} 天（第 ${updated.backlogDays + 1} 天起提醒）` });
    } finally {
      setActionBusy('');
    }
  };

  const deleteItem = async () => {
    if (!deleteProduct) return;
    setActionBusy('delete');
    setModalError('');
    try {
      await api<void>(`/api/products/${deleteProduct.id}?year=${ledgerYear}`, { method: 'DELETE' });
      setDeleteProduct(null);
      await reloadCurrent();
      setToast({ text: '商品已删除' });
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '删除失败，请重试。');
    } finally {
      setActionBusy('');
    }
  };

  const previewFile = async (file: File | undefined, kind: 'import' | 'restore') => {
    if (!file) return;
    setActionBusy(`${kind}-preview`);
    setModalError('');
    const body = new FormData();
    body.append('file', file);
    try {
      if (kind === 'import') {
        const preview = await api<ImportPreview>(`/api/import/preview?year=${ledgerYear}`, { method: 'POST', body });
        setAllowDuplicate(false);
        setImportPreview(preview);
      } else {
        setRestorePreview(await api<RestorePreview>('/api/restore/preview', { method: 'POST', body }));
      }
    } catch (error) {
      setToast({ text: error instanceof Error ? error.message : '文件读取失败，请重试。', error: true });
    } finally {
      setActionBusy('');
    }
  };

  const confirmImport = async () => {
    if (!importPreview) return;
    setActionBusy('import');
    setModalError('');
    try {
      const result = await api<{ importedCount: number }>(
        '/api/import/commit',
        jsonOptions({ token: importPreview.token, ledgerYear: importPreview.ledgerYear, allowDuplicate }),
      );
      setImportPreview(null);
      await reloadCurrent();
      setToast({ text: `已导入 ${result.importedCount} 件商品，出售状态默认为未出售` });
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '导入失败，请重试。');
    } finally {
      setActionBusy('');
    }
  };

  const confirmRestore = async () => {
    if (!restorePreview) return;
    const preview = restorePreview;
    setActionBusy('restore');
    setModalError('');
    try {
      const result = await api<{ restoredCount: number; backupName: string }>('/api/restore/commit', jsonOptions({ token: preview.token }));
      setRestorePreview(null);
      await reloadCurrent({ includeSettings: true, checkYearFirst: true });
      setToast({ text: `完整账单已恢复：${result.restoredCount} 件商品、${preview.extraIncomeCount} 笔额外收入、${preview.unexpectedLossCount} 笔意外损失，恢复前的数据已自动备份` });
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '恢复失败，请重试。');
    } finally {
      setActionBusy('');
    }
  };

  const download = async (kind: 'export' | 'backup') => {
    if (moreMenu.current) moreMenu.current.open = false;
    setActionBusy(kind);
    try {
      const response = await fetch(`/api/${kind}${kind === 'export' ? `?year=${ledgerYear}` : ''}`);
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || '下载失败，请重试。');
      }
      const blob = await response.blob();
      const disposition = response.headers.get('Content-Disposition') || '';
      const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
      const plainName = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
      let name = kind === 'export' ? '商品账单.xlsx' : '商品账单备份.sqlite';
      try { name = encodedName ? decodeURIComponent(encodedName) : plainName || name; } catch { /* Use the readable fallback filename. */ }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setToast({ text: kind === 'export' ? 'Excel 已导出' : '数据库备份已生成' });
    } catch (error) {
      setToast({ text: error instanceof Error ? error.message : '下载失败，请重试。', error: true });
    } finally {
      setActionBusy('');
    }
  };

  const yearLocked = busy || loading || hasOpenDialog;
  const visibleSummary = page === 'overview' ? overview?.summary ?? null : summary;
  const openYear = (year: number) => { if (!yearLocked) { changeYear(year); navigate('dashboard'); } };
  const isListPage = page === 'products' || page === 'extra-ledger';

  const pageFallback = (
    <div className="initial-loading page-fallback">
      <LoaderCircle size={25} className="spin" />
      <p>正在加载页面…</p>
    </div>
  );

  return (
    <div className={`app-shell ${isListPage ? 'is-list-page' : ''}`}>
      <aside className="sidebar">
        <a className="brand" href="/dashboard" onClick={event => { event.preventDefault(); navigate('dashboard'); }} aria-label="商品账单首页">
          <span className="brand-icon"><ReceiptText size={20} strokeWidth={1.9} /></span>
          <span>商品账单</span>
        </a>
        <div className="navigation-label">账单管理</div>
        <nav aria-label="主导航">
          {navigationItems.map(item => {
            const Icon = item.icon;
            return (
              <Fragment key={item.page}>
                {item.dividerBefore && <div className="nav-divider" role="separator" aria-hidden="true" />}
                <a
                  className={`nav-link ${page === item.page ? 'active' : ''}`}
                  href={`/${item.page}`}
                  aria-current={page === item.page ? 'page' : undefined}
                  onClick={event => { event.preventDefault(); navigate(item.page); }}
                >
                  <Icon size={18} strokeWidth={1.7} />{pageLabels[item.page]}
                </a>
              </Fragment>
            );
          })}
        </nav>
        <div className="sidebar-bottom"><span className="local-indicator" /><span>本地账单</span><ShieldCheck size={14} /></div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">商品账单 <span>/</span> <strong>{pageLabels[page]}</strong></div>
          <div className="topbar-right">
            <div className="year-controls">
              {page === 'overview'
                ? <span className="overview-scope-label"><Layers3 size={14} />全部年份</span>
                : (
                  <>
                    <label htmlFor="ledger-year">账单年份</label>
                    <select id="ledger-year" aria-label="账单年份" value={ledgerYear} disabled={yearLocked} onChange={event => changeYear(Number(event.target.value))}>
                      {[...(years.length ? years : [ledgerYear])].sort((a, b) => b - a).map(year => <option key={year} value={year}>{year} 年</option>)}
                    </select>
                  </>
                )}
              <button className="button secondary year-create-button" onClick={() => setNewYearOpen(true)} disabled={yearLocked}><Plus size={14} />新建年份</button>
            </div>
            <div className="topbar-meta"><span className="local-dot" />数据保存在本机</div>
          </div>
        </header>

        <main className="page-content">
          {loadError && (
            <div className="error-banner" role="alert">
              <CircleAlert size={18} />
              <span>{loadError}</span>
              <button className="text-button" onClick={() => void reloadCurrent()}>重新加载 <RotateCcw size={14} /></button>
            </div>
          )}
          {loading && visibleSummary === null ? (
            <div className="initial-loading"><LoaderCircle size={25} className="spin" /><p>正在读取账单…</p></div>
          ) : visibleSummary === null ? (
            <div className="initial-loading"><ReceiptText size={32} /><p>暂时无法读取数据，请重新加载。</p></div>
          ) : (
            <Suspense fallback={pageFallback}>
              {page === 'overview' && overview ? (
                <Overview data={overview} locked={yearLocked} onYear={openYear} onAnnual={() => navigate('dashboard')} />
              ) : page === 'dashboard' ? (
                <Dashboard
                  summary={visibleSummary}
                  ledgerYear={ledgerYear}
                  navigate={navigate}
                  backlogAlert={backlogStats.count > 0 ? { count: backlogStats.count, netCostCents: backlogStats.netCostCents, days: backlogDays, onView: openBacklogProducts } : null}
                />
              ) : page === 'extra-ledger' ? (
                <EntryPage
                  key={`extra-ledger:${ledgerYear}`}
                  ledgerYear={ledgerYear}
                  incomeEntries={extraIncome}
                  lossEntries={unexpectedLoss}
                  products={linkedProducts}
                  initialFilter={entryFilterPreset}
                  loading={loading}
                  onDialogChange={setEntryDialogOpen}
                  onSave={saveEntry}
                  onDelete={deleteEntry}
                />
              ) : page === 'purchases' ? (
                <PurchaseStats
                  key={`purchases:${ledgerYear}`}
                  products={products}
                  ledgerYear={ledgerYear}
                  getProductNumber={productNo}
                  onManageProducts={() => navigate('products')}
                  onViewDateInProducts={openProductsByDate}
                />
              ) : (
                <ProductsPage
                  ledgerYear={ledgerYear}
                  products={products}
                  summary={visibleSummary}
                  loading={loading}
                  busy={busy}
                  actionBusy={actionBusy}
                  backlogDays={backlogDays}
                  backlogCount={backlogStats.count}
                  todayUtcMs={todayUtcMs}
                  query={query}
                  status={status}
                  platformFilter={platformFilter}
                  backlogOnly={backlogOnly}
                  sort={sort}
                  groupSort={groupSort}
                  batchMode={batchMode}
                  selectedIds={selectedIds}
                  moreMenuRef={moreMenu}
                  productNo={productNo}
                  onQueryChange={setQuery}
                  onStatusChange={next => {
                    setStatus(next);
                    if (next === 'unsold') setPlatformFilter('all');
                    if (next === 'sold') setBacklogOnly(false);
                  }}
                  onPlatformFilterChange={next => {
                    setPlatformFilter(next);
                    if (next !== 'all') {
                      if (status === 'unsold') setStatus('all');
                      setBacklogOnly(false);
                    }
                  }}
                  onBacklogOnlyToggle={() => setBacklogOnly(current => {
                    const next = !current;
                    if (next) {
                      if (status === 'sold') setStatus('all');
                      if (platformFilter !== 'all') setPlatformFilter('all');
                    }
                    return next;
                  })}
                  onSortChange={setSort}
                  onGroupSortChange={setGroupSort}
                  onClearFilters={clearProductFilters}
                  onEnterBatchMode={() => setBatchMode(true)}
                  onExitBatchMode={exitBatchMode}
                  onSelectProduct={selectProduct}
                  onToggleGroupSelection={toggleGroupSelection}
                  onSelectVisibleProducts={selectVisibleProducts}
                  onClearSelection={() => { setSelectedIds(new Set()); lastSelectedId.current = null; }}
                  onBeginBatchMoney={beginBatchMoney}
                  onBeginBatchSold={beginBatchSold}
                  onOpenBacklogSettings={() => setBacklogSettingsOpen(true)}
                  onDownload={kind => void download(kind)}
                  onPreviewFile={(file, kind) => void previewFile(file, kind)}
                  onOpenAdd={() => setFormModal({ product: null })}
                  onOpenCopy={product => setFormModal({ product: null, template: product })}
                  onOpenEdit={product => setFormModal({ product })}
                  onOpenReturn={product => { setReturnTarget(product); setReturnConflict(false); setModalError(''); }}
                  onOpenDelete={product => { setDeleteProduct(product); setModalError(''); }}
                  onBeginStatusChange={beginStatusChange}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      {batchMoneyModal && (
        <BatchMoneyModal
          kind={batchMoneyModal.kind}
          products={batchMoneyModal.products}
          commonShippingCents={commonShippingCents}
          onClose={() => { if (!busy) setBatchMoneyModal(null); }}
          onSave={saveBatchMoney}
        />
      )}
      {soldTargets && (
        <BatchSold
          products={soldTargets}
          getNumber={productNo}
          onClose={() => { if (!busy) setSoldTargets(null); }}
          onSave={saveBatchSold}
          onEdit={editMissingSoldProduct}
        />
      )}
      {statusChange && (
        <StatusChangeModal
          product={statusChange.product}
          nextStatus={statusChange.nextStatus}
          itemNumber={productNo(statusChange.product.id)}
          commonShippingCents={commonShippingCents}
          busy={actionBusy === 'status'}
          conflict={statusConflict}
          error={modalError}
          onClose={() => setStatusChange(null)}
          onRefresh={() => { setStatusChange(null); void reloadCurrent(); }}
          onEditFull={() => { setFormModal({ product: statusChange.product }); setStatusChange(null); }}
          onConfirm={confirmStatusChange}
        />
      )}
      {formModal !== null && (
        <ProductForm
          product={formModal.product}
          template={formModal.template}
          itemNumber={formModal.product ? productNo(formModal.product.id) : formModal.template ? productNo(formModal.template.id) : undefined}
          ledgerYear={ledgerYear}
          commonShippingCents={commonShippingCents}
          onClose={() => setFormModal(null)}
          onSaved={afterSave}
        />
      )}
      {returnTarget && (
        <ReturnProductModal
          product={returnTarget}
          itemNumber={productNo(returnTarget.id)}
          ledgerYear={ledgerYear}
          busy={actionBusy === 'return'}
          conflict={returnConflict}
          error={modalError}
          onClose={() => setReturnTarget(null)}
          onRefresh={() => { setReturnTarget(null); void reloadCurrent(); }}
          onConfirm={confirmReturnProduct}
        />
      )}
      {deleteProduct && (
        <Modal title="删除这件商品？" description="删除后，这件商品会从账单和统计中移除。" onClose={() => { if (!busy) setDeleteProduct(null); }}>
          <div className="modal-body">
            <div className="delete-summary">
              <span className="delete-icon"><Trash2 size={22} /></span>
              <div>
                <strong>{deleteProduct.brand} · {deleteProduct.style}</strong>
                <p>商品 #{productNo(deleteProduct.id)}{deleteProduct.size ? ` · 尺码 ${deleteProduct.size}` : ''}{deleteProduct.sku ? ` · ${deleteProduct.sku}` : ''}</p>
              </div>
            </div>
            <p className="modal-note">同货号、同尺码的其他商品不会受影响。</p>
            {modalError && <div className="form-error" role="alert">{modalError}</div>}
          </div>
          <div className="modal-footer">
            <button className="button secondary" disabled={busy} onClick={() => setDeleteProduct(null)}>取消</button>
            <button className="button danger" disabled={busy} onClick={() => void deleteItem()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Trash2 size={16} />}确认删除</button>
          </div>
        </Modal>
      )}
      {importPreview && (
        <Modal title="导入 Excel" description={`${importPreview.ledgerYear} 年账单 · ${importPreview.fileName}`} wide onClose={() => { if (!busy) setImportPreview(null); }}>
          <div className="modal-body">
            <div className="import-summary">
              <span className="import-icon"><FileSpreadsheet size={24} /></span>
              <div>
                <strong>将向 {importPreview.ledgerYear} 年新增 {importPreview.rowCount} 件商品</strong>
                <p>每行分别保存，同货号、同尺码也不会合并。</p>
              </div>
              <span className="status-badge unsold"><span />默认未出售</span>
            </div>
            <div className="import-note">出售状态需要手动选择。已填售价与添加时间会保留，空白金额不会补成 0。</div>
            <div className="import-missing">
              <span>进价待补 <strong>{importPreview.missing.purchase}</strong></span>
              <span>返利未填 <strong>{importPreview.missing.rebate}</strong></span>
              <span>售价未填 <strong>{importPreview.missing.sale}</strong></span>
              <span>运费未填 <strong>{importPreview.missing.shipping}</strong></span>
            </div>
            <div className="preview-label">前 {Math.min(importPreview.preview.length, 5)} 条记录预览</div>
            <div className="preview-table-scroll">
              <table className="preview-table">
                <thead>
                  <tr><th>品牌</th><th>款式</th><th>尺码</th><th className="number-cell">进价</th><th className="number-cell">返利</th><th className="number-cell">售价</th></tr>
                </thead>
                <tbody>
                  {importPreview.preview.slice(0, 5).map((product, index) => (
                    <tr key={index}>
                      <td>{product.brand || '—'}</td>
                      <td>{product.style || '—'}</td>
                      <td>{product.size || '—'}</td>
                      <td className="number-cell">{formatNullableMoney(product.purchaseCents)}</td>
                      <td className="number-cell">{formatNullableMoney(product.rebateCents)}</td>
                      <td className="number-cell">{formatNullableMoney(product.saleCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {importPreview.duplicate && (
              <div className="duplicate-warning">
                <div><CircleAlert size={16} /><span>这个文件已经导入过，再次导入会新增重复商品。</span></div>
                <label><input type="checkbox" checked={allowDuplicate} onChange={event => setAllowDuplicate(event.target.checked)} />我仍要再次导入这个文件</label>
              </div>
            )}
            {modalError && <div className="form-error" role="alert">{modalError}</div>}
          </div>
          <div className="modal-footer">
            <button className="button secondary" disabled={busy} onClick={() => setImportPreview(null)}>取消</button>
            <button className="button primary" disabled={busy || (importPreview.duplicate && !allowDuplicate)} onClick={() => void confirmImport()}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}{busy ? '正在导入…' : '确认导入'}
            </button>
          </div>
        </Modal>
      )}
      {restorePreview && (
        <Modal title="恢复数据库备份" description={`${restorePreview.fileName} · 备份版本 v${restorePreview.schemaVersion}`} onClose={() => { if (!busy) setRestorePreview(null); }}>
          <div className="modal-body">
            <div className="restore-summary">
              <RotateCcw size={25} />
              <div>
                <strong>将恢复完整账单</strong>
                <p>{restorePreview.rowCount} 件商品 · {restorePreview.extraIncomeCount} 笔额外收入 · {restorePreview.unexpectedLossCount} 笔意外损失</p>
                <p>备份年份：{restorePreview.years?.join('、') || String(currentShanghaiYear())}。记录 ID、日期、金额和商品出售状态将按备份恢复。</p>
              </div>
            </div>
            {restorePreview.schemaVersion === 1 && (
              <div className="restore-warning">
                <CircleAlert size={18} />
                <p>这是 v1 旧备份，不包含额外收入和意外损失。<strong>恢复后，这两个模块均为空，当前已有的收入和损失记录会被移除。</strong></p>
              </div>
            )}
            <div className="restore-warning">
              <CircleAlert size={18} />
              <p>确认恢复将替换<strong>所有年份的完整账单</strong>，包含商品、额外收入、意外损失及空年度账单，不是只恢复当前 {ledgerYear} 年。恢复前系统会自动备份全部数据，原 Excel 不会被修改。</p>
            </div>
            {modalError && <div className="form-error" role="alert">{modalError}</div>}
          </div>
          <div className="modal-footer">
            <button className="button secondary" disabled={busy} onClick={() => setRestorePreview(null)}>取消</button>
            <button className="button primary" disabled={busy} onClick={() => void confirmRestore()}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <RotateCcw size={16} />}{busy ? '正在恢复…' : '确认恢复'}
            </button>
          </div>
        </Modal>
      )}
      {newYearOpen && <NewYear years={years} onClose={() => { if (!busy) setNewYearOpen(false); }} onCreate={createYear} />}
      {backlogSettingsOpen && <BacklogSettingsModal currentDays={backlogDays} busy={actionBusy === 'settings'} onClose={() => setBacklogSettingsOpen(false)} onSave={saveBacklogDays} />}
      {toast && (
        <div className={`toast ${toast.error ? 'toast-error' : ''}`} role={toast.error ? 'alert' : 'status'}>
          {toast.error ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
          <span>{toast.text}</span>
          <button aria-label="关闭提示" onClick={() => setToast(null)}><X size={14} /></button>
        </div>
      )}
    </div>
  );
}
