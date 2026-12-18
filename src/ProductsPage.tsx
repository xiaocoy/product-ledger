import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  ArrowDownToLine, BadgeDollarSign, ChevronDown, ChevronRight, Clock3, Copy, FileSpreadsheet,
  Layers3, List, LoaderCircle, MoreHorizontal, Package, Pencil, Plus, RotateCcw, Search,
  ShoppingBag, Tag, Trash2, Truck, Undo2, Upload, Wallet, X,
} from 'lucide-react';
import SaleStatusSelect from './SaleStatusSelect';
import type { DashboardSummary as Summary } from './Dashboard';
import {
  formatNullableMoney,
  formatSignedMoney,
  formatSignedRate,
  inventoryAgeDays,
  profitRateOf,
  rateFormatter,
  salePlatformLabel,
  type BatchMoneyKind,
  type Product,
  type SalePlatform,
} from './LedgerTypes';
import {
  buildProductGroups,
  type ProductGroup,
  type ProductGroupSort,
  type ProductsViewMode,
  type SizeCount,
} from './productGroupsModel';
import './product-groups.css';

const ROW_PAGE_SIZE = 200;
const GROUP_PAGE_SIZE = 100;
const MAX_VISIBLE_SIZE_PILLS = 5;
const VIEW_MODE_STORAGE_KEY = 'product-ledger:products-view-mode';

function readStoredViewMode(): ProductsViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (raw === 'flat' || raw === 'grouped') return raw;
  } catch { /* Ignore storage failures. */ }
  return 'grouped';
}

function writeStoredViewMode(mode: ProductsViewMode) {
  try { window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode); } catch { /* Ignore storage failures. */ }
}

function formatSizeTooltip(group: ProductGroup): string {
  const formatList = (list: SizeCount[]) => list.map(item => (item.count > 1 ? `${item.label} ×${item.count}` : item.label)).join('、');
  const lines: string[] = [];
  if (group.unsoldSizes.length > 0) lines.push(`在库（${group.unsoldCount} 件）：${formatList(group.unsoldSizes)}`);
  if (group.soldSizes.length > 0) lines.push(`已售（${group.soldCount} 件）：${formatList(group.soldSizes)}`);
  return lines.join('\n');
}

export default function ProductsPage({
  ledgerYear,
  products,
  summary,
  loading,
  busy,
  actionBusy,
  backlogDays,
  backlogCount,
  todayUtcMs,
  query,
  status,
  platformFilter,
  backlogOnly,
  sort,
  groupSort,
  batchMode,
  selectedIds,
  moreMenuRef,
  productNo,
  onQueryChange,
  onStatusChange,
  onPlatformFilterChange,
  onBacklogOnlyToggle,
  onSortChange,
  onGroupSortChange,
  onClearFilters,
  onEnterBatchMode,
  onExitBatchMode,
  onSelectProduct,
  onToggleGroupSelection,
  onSelectVisibleProducts,
  onClearSelection,
  onBeginBatchMoney,
  onBeginBatchSold,
  onOpenBacklogSettings,
  onDownload,
  onPreviewFile,
  onOpenAdd,
  onOpenCopy,
  onOpenEdit,
  onOpenReturn,
  onOpenDelete,
  onBeginStatusChange,
}: {
  ledgerYear: number;
  products: Product[];
  summary: Summary;
  loading: boolean;
  busy: boolean;
  actionBusy: string;
  backlogDays: number;
  backlogCount: number;
  todayUtcMs: number;
  query: string;
  status: string;
  platformFilter: 'all' | SalePlatform;
  backlogOnly: boolean;
  sort: string;
  groupSort: ProductGroupSort;
  batchMode: boolean;
  selectedIds: Set<number>;
  moreMenuRef: RefObject<HTMLDetailsElement | null>;
  productNo: (id: number) => number;
  onQueryChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onPlatformFilterChange: (value: 'all' | SalePlatform) => void;
  onBacklogOnlyToggle: () => void;
  onSortChange: (value: string) => void;
  onGroupSortChange: (value: ProductGroupSort) => void;
  onClearFilters: () => void;
  onEnterBatchMode: () => void;
  onExitBatchMode: () => void;
  onSelectProduct: (id: number, orderedIds: number[], shiftKey?: boolean) => void;
  onToggleGroupSelection: (ids: number[]) => void;
  onSelectVisibleProducts: (filteredIds: number[]) => void;
  onClearSelection: () => void;
  onBeginBatchMoney: (kind: BatchMoneyKind) => void;
  onBeginBatchSold: () => void;
  onOpenBacklogSettings: () => void;
  onDownload: (kind: 'export' | 'backup') => void;
  onPreviewFile: (file: File | undefined, kind: 'import' | 'restore') => void;
  onOpenAdd: () => void;
  onOpenCopy: (product: Product) => void;
  onOpenEdit: (product: Product) => void;
  onOpenReturn: (product: Product) => void;
  onOpenDelete: (product: Product) => void;
  onBeginStatusChange: (product: Product, nextStatus: Product['status']) => void;
}) {
  const importInput = useRef<HTMLInputElement>(null);
  const restoreInput = useRef<HTMLInputElement>(null);
  const deferredQuery = useDeferredValue(query);
  const [viewMode, setViewMode] = useState<ProductsViewMode>(readStoredViewMode);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [visibleLimit, setVisibleLimit] = useState(ROW_PAGE_SIZE);
  const [visibleGroupLimit, setVisibleGroupLimit] = useState(GROUP_PAGE_SIZE);

  const changeViewMode = (mode: ProductsViewMode) => {
    setViewMode(mode);
    writeStoredViewMode(mode);
  };

  useEffect(() => {
    setExpandedGroups(new Set());
  }, [ledgerYear]);

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      const menu = moreMenuRef.current;
      if (menu?.open && !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const menu = moreMenuRef.current;
      if (event.key === 'Escape' && menu?.open) {
        menu.open = false;
      }
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [moreMenuRef]);

  useEffect(() => {
    setVisibleLimit(ROW_PAGE_SIZE);
    setVisibleGroupLimit(GROUP_PAGE_SIZE);
  }, [deferredQuery, status, platformFilter, backlogOnly, sort, groupSort, viewMode]);

  const filteredUnsorted = useMemo(() => {
    const normalized = deferredQuery.trim().toLocaleLowerCase();
    return products.filter(product =>
      (status === 'all' || product.status === status)
      && (platformFilter === 'all' || (product.status === 'sold' && product.salePlatform === platformFilter))
      && (!backlogOnly || (product.status === 'unsold' && inventoryAgeDays(product.addedDate, todayUtcMs) > backlogDays))
      && (!normalized || [product.brand, product.style, product.sku, product.size, product.addedDate].some(value => value.toLocaleLowerCase().includes(normalized))));
  }, [products, deferredQuery, status, platformFilter, backlogOnly, todayUtcMs, backlogDays]);

  const filtered = useMemo(() => {
    return [...filteredUnsorted].sort((a, b) => {
      if (sort === 'oldest') return a.id - b.id;
      if (sort === 'newest') return b.id - a.id;
      if (sort === 'added-asc') return a.addedDate.localeCompare(b.addedDate) || a.id - b.id;
      if (sort === 'added-desc') return b.addedDate.localeCompare(a.addedDate) || b.id - a.id;
      const [field, direction] = sort.split('-');
      if (field === 'rate') {
        const av = profitRateOf(a), bv = profitRateOf(b);
        if (av === null && bv === null) return a.id - b.id;
        if (av === null) return 1;
        if (bv === null) return -1;
        return (direction === 'asc' ? av - bv : bv - av) || a.id - b.id;
      }
      const key = (field === 'purchase' ? 'purchaseCents' : field === 'sale' ? 'saleCents' : 'profitCents') as 'purchaseCents' | 'saleCents' | 'profitCents';
      const av = a[key], bv = b[key];
      if (av === null && bv === null) return a.id - b.id;
      if (av === null) return 1;
      if (bv === null) return -1;
      return (direction === 'asc' ? av - bv : bv - av) || a.id - b.id;
    });
  }, [filteredUnsorted, sort]);

  const groups = useMemo(
    () => (viewMode === 'grouped'
      ? buildProductGroups({ products: filteredUnsorted, todayUtcMs, backlogDays, groupSort })
      : []),
    [viewMode, filteredUnsorted, todayUtcMs, backlogDays, groupSort],
  );

  useEffect(() => {
    if (viewMode !== 'grouped') return;
    const validKeys = new Set(groups.map(group => group.key));
    setExpandedGroups(current => {
      if (current.size === 0) return current;
      const next = new Set([...current].filter(key => validKeys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [viewMode, groups]);

  const filteredIds = useMemo(
    () => (viewMode === 'grouped'
      ? groups.flatMap(group => group.products.map(product => product.id))
      : filtered.map(product => product.id)),
    [viewMode, groups, filtered],
  );

  const visibleRows = useMemo(
    () => (filtered.length > visibleLimit ? filtered.slice(0, visibleLimit) : filtered),
    [filtered, visibleLimit],
  );
  const remainingRowCount = filtered.length - visibleRows.length;

  const visibleGroups = useMemo(
    () => (groups.length > visibleGroupLimit ? groups.slice(0, visibleGroupLimit) : groups),
    [groups, visibleGroupLimit],
  );
  const remainingGroupCount = groups.length - visibleGroups.length;

  const expandedChildIds = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    const ids: number[] = [];
    for (const group of visibleGroups) {
      if (expandedGroups.has(group.key)) {
        for (const product of group.products) ids.push(product.id);
      }
    }
    return ids;
  }, [viewMode, visibleGroups, expandedGroups]);

  const groupSplit = useMemo(() => {
    let activeGroups = 0, soldOutGroups = 0, soldOutItems = 0;
    for (const group of groups) {
      if (group.isSoldOut) {
        soldOutGroups++;
        soldOutItems += group.totalCount;
      } else {
        activeGroups++;
      }
    }
    return { activeGroups, soldOutGroups, soldOutItems };
  }, [groups]);

  const allGroupsExpanded = groups.length > 0 && groups.every(group => expandedGroups.has(group.key));
  const toggleGroup = (key: string) => {
    setExpandedGroups(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const toggleExpandAllGroups = () => {
    setExpandedGroups(allGroupsExpanded ? new Set() : new Set(groups.map(group => group.key)));
  };

  const hasActiveFilter = Boolean(query.trim() || status !== 'all' || platformFilter !== 'all' || backlogOnly);

  const filteredStats = useMemo(() => {
    let soldCount = 0, soldNetCostCents = 0, soldSaleCents = 0, soldProfitCents = 0;
    let completeSoldNetCostCents = 0, completeSoldProfitCents = 0;
    let unsoldNetCostCents = 0, missingCount = 0;
    for (const product of filteredUnsorted) {
      if (product.status === 'sold') {
        soldCount++;
        if (product.netCostCents !== null) soldNetCostCents += product.netCostCents;
        if (product.saleCents !== null) soldSaleCents += product.saleCents;
        if (product.profitCents !== null && product.netCostCents !== null) {
          soldProfitCents += product.profitCents;
          completeSoldProfitCents += product.profitCents;
          completeSoldNetCostCents += product.netCostCents;
        } else {
          missingCount++;
        }
      } else {
        if (product.netCostCents !== null) unsoldNetCostCents += product.netCostCents;
        if (product.purchaseCents === null || product.rebateCents === null) missingCount++;
      }
    }
    const salesRoi = completeSoldNetCostCents > 0 ? completeSoldProfitCents / completeSoldNetCostCents : null;
    return { total: filteredUnsorted.length, soldCount, unsoldCount: filteredUnsorted.length - soldCount, soldNetCostCents, soldSaleCents, soldProfitCents, unsoldNetCostCents, salesRoi, missingCount };
  }, [filteredUnsorted]);

  const renderItemRow = (product: Product, orderedIds: number[], options?: { inGroup?: boolean; showVariantName?: boolean; firstSoldInGroup?: boolean }) => {
    const inGroup = Boolean(options?.inGroup);
    const showVariantName = Boolean(options?.showVariantName);
    const rowRoi = profitRateOf(product);
    const showNetCost = product.purchaseCents !== null && product.rebateCents !== null && product.rebateCents > 0 && product.netCostCents !== null;
    const ageDays = product.status === 'unsold' ? inventoryAgeDays(product.addedDate, todayUtcMs) : null;
    const isBacklog = ageDays !== null && ageDays > backlogDays;
    const isSelected = batchMode && selectedIds.has(product.id);
    const rowClasses = [
      inGroup ? 'group-child-row' : '',
      inGroup && product.status === 'sold' ? 'is-group-child-sold' : '',
      options?.firstSoldInGroup ? 'is-first-sold-child' : '',
      batchMode ? 'batch-selectable-row' : '',
      isSelected ? 'batch-selected-row' : '',
    ].filter(Boolean).join(' ') || undefined;

    return (
      <tr
        key={product.id}
        data-product-id={product.id}
        className={rowClasses}
        aria-selected={batchMode ? isSelected : undefined}
        tabIndex={batchMode ? 0 : undefined}
        onClick={event => {
          if (batchMode && !busy && !loading) {
            if (event.shiftKey) window.getSelection()?.removeAllRanges();
            onSelectProduct(product.id, orderedIds, event.shiftKey);
          }
        }}
        onKeyDown={event => {
          if (event.target === event.currentTarget && batchMode && !busy && !loading && (event.key === ' ' || event.key === 'Enter')) {
            event.preventDefault();
            onSelectProduct(product.id, orderedIds, event.shiftKey);
          }
        }}
      >
        <td className={`added-date-cell ${isBacklog ? 'is-backlog' : ''}`}>
          <span className="added-date-main">{product.addedDate}</span>
          {ageDays !== null && (isBacklog
            ? <span className="backlog-tag" title={`已超过 ${backlogDays} 天积压提醒阈值`}>积压 {ageDays} 天</span>
            : <span className="age-hint">在库 {ageDays} 天</span>)}
        </td>
        <td className="id-cell">{productNo(product.id)}</td>
        {(!inGroup || showVariantName) && (
          <td className="product-name">
            <strong>{product.brand || '未填品牌'}</strong>
            <span>{product.style || '未填款式'}</span>
            {product.status === 'sold' && product.profitCents === null && <span className="history-pending">金额待补</span>}
          </td>
        )}
        {!inGroup && <td className="sku-cell">{product.sku || <span className="empty-value">—</span>}</td>}
        <td>
          {product.size || <span className="empty-value">—</span>}
          {inGroup && !showVariantName && product.status === 'sold' && product.profitCents === null && (
            <span className="history-pending child-pending-tag">金额待补</span>
          )}
        </td>
        <td
          className={`number-cell purchase-cell ${product.purchaseCents === null ? 'empty-value' : ''}`}
          title={product.purchaseCents === null ? '进价待补充' : showNetCost ? `净成本 ¥${formatNullableMoney(product.netCostCents)}（进价 − 返利）` : undefined}
        >
          {showNetCost
            ? <><span className="purchase-main">{formatNullableMoney(product.purchaseCents)}</span><span className="net-cost-hint">净 {formatNullableMoney(product.netCostCents)}</span></>
            : formatNullableMoney(product.purchaseCents)}
        </td>
        <td className={`number-cell ${product.rebateCents === null ? 'empty-value' : ''}`}>{formatNullableMoney(product.rebateCents)}</td>
        <td className={`number-cell sale-cell ${product.saleCents === null ? 'empty-value' : ''}`}>
          {product.status === 'sold' && product.salePlatform
            ? <><span className="sale-main">{formatNullableMoney(product.saleCents)}</span><span className={`platform-tag ${product.salePlatform}`}>{salePlatformLabel(product.salePlatform)}</span></>
            : formatNullableMoney(product.saleCents)}
        </td>
        <td className={`number-cell ${product.shippingCents === null ? 'empty-value' : ''}`}>{formatNullableMoney(product.shippingCents)}</td>
        <td onClick={event => event.stopPropagation()}>
          <SaleStatusSelect
            status={product.status}
            disabled={busy || batchMode}
            label={`商品 ${product.id} 出售状态`}
            onChange={nextStatus => onBeginStatusChange(product, nextStatus)}
          />
        </td>
        <td className={`number-cell profit-cell ${product.profitCents === null ? 'empty-value' : product.profitCents < 0 ? 'negative' : product.profitCents > 0 ? 'positive' : ''}`}>
          {product.profitCents === null
            ? '—'
            : <><span className="profit-main">{formatSignedMoney(product.profitCents)}</span><span className={`profit-roi ${rowRoi === null ? 'empty-value' : ''}`}>{rowRoi === null ? 'ROI —' : formatSignedRate(rowRoi)}</span></>}
        </td>
        <td className="actions-cell" onClick={event => event.stopPropagation()}>
          <span className="row-actions-group">
            {product.status === 'unsold' && (
              <button className="row-action row-return" aria-label={`查验退回商品 ${product.id}`} title="查验退回" disabled={busy || batchMode} onClick={() => onOpenReturn(product)}>
                <Undo2 size={15} />
              </button>
            )}
            <button className="row-action" aria-label={`复制同款商品 ${product.id}`} title="复制同款" disabled={busy || batchMode} onClick={() => onOpenCopy(product)}>
              <Copy size={15} />
            </button>
            <button className="row-action" aria-label={`编辑商品 ${product.id}`} title="编辑" disabled={busy || batchMode} onClick={() => onOpenEdit(product)}>
              <Pencil size={15} />
            </button>
            <button className="row-action row-delete" aria-label={`删除商品 ${product.id}`} title="删除" disabled={busy || batchMode} onClick={() => onOpenDelete(product)}>
              <Trash2 size={15} />
            </button>
          </span>
        </td>
      </tr>
    );
  };

  const renderGroupRow = (group: ProductGroup, showSoldOutDividerBefore: boolean) => {
    const isExpanded = expandedGroups.has(group.key);
    const groupIds = group.products.map(product => product.id);
    const unsoldIds = group.unsoldCount > 0 ? group.products.filter(product => product.status === 'unsold').map(product => product.id) : [];
    const selectedInGroup = batchMode ? groupIds.reduce((count, id) => count + (selectedIds.has(id) ? 1 : 0), 0) : 0;
    const allInGroupSelected = batchMode && selectedInGroup === group.totalCount && group.totalCount > 0;
    const partialSelected = batchMode && selectedInGroup > 0 && !allInGroupSelected;
    const allUnsoldSelected = batchMode && unsoldIds.length > 0 && unsoldIds.every(id => selectedIds.has(id));

    const displayBrand = group.brand || '未填品牌';
    const displayStyle = group.style || '未填款式';
    const groupTitle = `${displayBrand} ${displayStyle}${group.sku ? `（${group.sku}）` : ''}`;
    const sizeSource = group.isSoldOut ? group.soldSizes : group.unsoldSizes;
    const visibleSizes = sizeSource.slice(0, MAX_VISIBLE_SIZE_PILLS);
    const hiddenSizeCount = sizeSource.length - visibleSizes.length;
    const sizeTooltip = formatSizeTooltip(group);
    const hasVariants = group.variants.length > 1;
    const hasMixedStatus = group.unsoldCount > 0 && group.soldCount > 0;

    const samePrice = group.purchaseMinCents !== null && group.purchaseMinCents === group.purchaseMaxCents;
    const unsoldCostNote = group.unsoldNetCostMissingCount > 0
      ? `库存净 · ${group.unsoldNetCostMissingCount} 缺进价`
      : group.unsoldRebateMissingCount > 0
        ? `库存净 · ${group.unsoldRebateMissingCount} 待补返利`
        : group.unsoldRebateSumCents > 0
          ? `库存净 · 返利 ${formatNullableMoney(group.unsoldRebateSumCents)}`
          : '库存净成本';
    const soldCostNote = group.soldRebateSumCents > 0
      ? `已售净 · 返利 ${formatNullableMoney(group.soldRebateSumCents)}`
      : '已售净成本';

    const parentClasses = [
      'product-group-row',
      group.isSoldOut ? 'is-sold-out' : '',
      isExpanded ? 'is-expanded' : '',
      batchMode ? 'batch-selectable-row' : '',
      allInGroupSelected ? 'batch-selected-row' : '',
      partialSelected ? 'batch-partial-row' : '',
    ].filter(Boolean).join(' ');

    return (
      <Fragment key={group.key}>
        {showSoldOutDividerBefore && (
          <tr className="product-group-divider-row" data-soldout-divider="">
            <td colSpan={8}>
              <div className="product-group-divider-inner">
                <span>已售罄款式 · {groupSplit.soldOutGroups} 款（{groupSplit.soldOutItems} 件）</span>
              </div>
            </td>
          </tr>
        )}
        <tr
          data-group-key={group.key}
          data-sold-out={group.isSoldOut ? 'true' : 'false'}
          className={parentClasses}
          aria-selected={batchMode ? allInGroupSelected : undefined}
          tabIndex={0}
          onClick={() => {
            if (batchMode) {
              if (!busy && !loading) onToggleGroupSelection(groupIds);
            } else {
              toggleGroup(group.key);
            }
          }}
          onKeyDown={event => {
            if (event.target === event.currentTarget && (event.key === ' ' || event.key === 'Enter')) {
              event.preventDefault();
              if (batchMode) {
                if (!busy && !loading) onToggleGroupSelection(groupIds);
              } else {
                toggleGroup(group.key);
              }
            }
          }}
        >
          <td className="group-identity-cell">
            <div className="group-identity-inner">
              <button
                type="button"
                className="group-expand-btn"
                aria-label={`${isExpanded ? '收起' : '展开'} ${groupTitle} 明细`}
                aria-expanded={isExpanded}
                onClick={event => {
                  event.stopPropagation();
                  toggleGroup(group.key);
                }}
              >
                {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              <div className="group-identity-text">
                <div className="group-title-line">
                  <strong>{displayBrand}</strong>
                  <span className="group-style-text">{displayStyle}</span>
                  {hasVariants && (
                    <span className="group-variant-tag" title={`同货号含多种写法：\n${group.variants.join('\n')}`}>
                      含 {group.variants.length} 种写法
                    </span>
                  )}
                </div>
                <div className="group-meta-line">
                  <span className={`group-sku-text ${group.hasSku ? '' : 'is-empty'}`}>
                    {group.hasSku ? group.sku : '无货号 · 按品牌款式归组'}
                  </span>
                  {batchMode && selectedInGroup > 0 && (
                    <span className={`group-selected-pill ${allInGroupSelected ? 'is-full' : ''}`}>
                      {allInGroupSelected ? '已全选' : `已选 ${selectedInGroup}/${group.totalCount}`}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </td>

          <td className="group-count-cell">
            <div className="group-count-main">
              <strong>{group.totalCount} 件</strong>
              {group.isSoldOut
                ? <span className="group-status-sub is-soldout">全部已售</span>
                : (
                  <span className="group-status-sub">
                    未售 <b>{group.unsoldCount}</b>
                    {group.soldCount > 0 && <> · 已售 {group.soldCount}</>}
                  </span>
                )}
            </div>
            {group.backlogCount > 0 && (
              <div className="group-alert-chips">
                <span className="group-alert-chip is-backlog" title={`有 ${group.backlogCount} 件未售商品在库超过 ${backlogDays} 天`}>
                  积压 {group.backlogCount}
                </span>
              </div>
            )}
          </td>

          <td className="group-sizes-cell" title={sizeTooltip}>
            <div className="group-size-pills">
              {visibleSizes.map(entry => (
                <span key={entry.label} className={`group-size-pill ${group.isSoldOut ? 'is-sold' : ''} ${!entry.size ? 'is-blank' : ''}`}>
                  {entry.label}
                  {entry.count > 1 && <em>×{entry.count}</em>}
                </span>
              ))}
              {hiddenSizeCount > 0 && (
                <span className="group-size-pill is-more">+{hiddenSizeCount} 码</span>
              )}
            </div>
          </td>

          <td className={`number-cell group-price-cell ${group.purchaseFilledCount === 0 ? 'empty-value' : ''}`}>
            {group.purchaseFilledCount === 0 ? (
              '—'
            ) : samePrice ? (
              <>
                <span className="group-money-main">{formatNullableMoney(group.purchaseMinCents)}</span>
                {group.purchaseMissingCount > 0 && (
                  <span className="group-money-sub is-warn">缺 {group.purchaseMissingCount} 件进价</span>
                )}
              </>
            ) : (
              <>
                <span className="group-money-main">
                  {formatNullableMoney(group.purchaseMinCents)} ~ {formatNullableMoney(group.purchaseMaxCents)}
                </span>
                <span className="group-money-sub">
                  均 {formatNullableMoney(group.avgPurchaseCents)}
                  {group.purchaseMissingCount > 0 ? ` · 缺 ${group.purchaseMissingCount}` : ''}
                </span>
              </>
            )}
          </td>

          <td className="number-cell group-cost-cell">
            {group.isSoldOut ? (
              <>
                <span className={`group-money-main ${group.soldNetCostMissingCount === group.soldCount ? 'empty-value' : ''}`}>
                  {group.soldNetCostMissingCount === group.soldCount ? '—' : formatNullableMoney(group.soldNetCostCents)}
                </span>
                <span className={`group-money-sub ${group.soldNetCostMissingCount > 0 ? 'is-warn' : ''}`}>
                  {group.soldNetCostMissingCount > 0 ? `已售净 · ${group.soldNetCostMissingCount} 待补` : soldCostNote}
                </span>
              </>
            ) : (
              <>
                <span className={`group-money-main ${group.unsoldNetCostMissingCount === group.unsoldCount ? 'empty-value' : ''}`}>
                  {group.unsoldNetCostMissingCount === group.unsoldCount ? '—' : formatNullableMoney(group.unsoldNetCostCents)}
                </span>
                <span className={`group-money-sub ${group.unsoldNetCostMissingCount > 0 || group.unsoldRebateMissingCount > 0 ? 'is-warn' : ''}`}>
                  {unsoldCostNote}
                </span>
              </>
            )}
          </td>

          <td className={`number-cell profit-cell ${group.completeSoldCount === 0 ? 'empty-value' : group.soldProfitCents < 0 ? 'negative' : group.soldProfitCents > 0 ? 'positive' : ''}`}>
            {group.completeSoldCount === 0 ? (
              <>
                <span>—</span>
                {group.soldMissingCount > 0 && (
                  <span className="group-money-sub is-warn">{group.soldMissingCount} 件已售待补</span>
                )}
              </>
            ) : (
              <>
                <span className="profit-main">{formatSignedMoney(group.soldProfitCents)}</span>
                <span className={`profit-roi ${group.salesRoi === null ? 'empty-value' : ''}`}>
                  {group.salesRoi === null ? 'ROI —' : formatSignedRate(group.salesRoi)}
                  {group.soldMissingCount > 0 ? ` · ${group.soldMissingCount} 待补` : ''}
                </span>
              </>
            )}
          </td>

          <td className="group-date-cell">
            <span className="added-date-main">{group.latestAddedDate}</span>
            {!group.isSoldOut && group.maxUnsoldAgeDays !== null ? (
              <span className={`group-age-sub ${group.backlogCount > 0 ? 'is-backlog' : ''}`}>
                {group.unsoldCount > 1 ? `最久在库 ${group.maxUnsoldAgeDays} 天` : `在库 ${group.maxUnsoldAgeDays} 天`}
              </span>
            ) : group.earliestAddedDate !== group.latestAddedDate ? (
              <span className="group-age-sub">最早 {group.earliestAddedDate}</span>
            ) : null}
          </td>

          <td className="actions-cell group-actions-cell" onClick={event => event.stopPropagation()}>
            {batchMode ? (
              <span className="group-batch-actions">
                <button
                  type="button"
                  className={`group-mini-btn ${allInGroupSelected ? 'active' : ''}`}
                  disabled={busy || loading}
                  onClick={() => onToggleGroupSelection(groupIds)}
                >
                  {allInGroupSelected ? '取消' : '全选'}
                </button>
                {hasMixedStatus && (
                  <button
                    type="button"
                    className={`group-mini-btn ${allUnsoldSelected ? 'active' : ''}`}
                    disabled={busy || loading}
                    title={`选中该款 ${group.unsoldCount} 件未出售商品`}
                    onClick={() => onToggleGroupSelection(unsoldIds)}
                  >
                    {allUnsoldSelected ? '消未售' : '选未售'}
                  </button>
                )}
              </span>
            ) : (
              <span className="row-actions-group group-row-actions">
                <button
                  type="button"
                  className="row-action"
                  aria-label={`录入同款 ${groupTitle}`}
                  title="录入同款商品"
                  disabled={busy}
                  onClick={() => onOpenCopy(group.representative)}
                >
                  <Copy size={15} />
                </button>
              </span>
            )}
          </td>
        </tr>

        {isExpanded && (
          <tr className="product-group-detail-row" data-group-detail={group.key}>
            <td colSpan={8}>
              <div className="product-group-subtable-wrap">
                <table className="product-group-subtable" aria-label={`${groupTitle} 逐件明细`}>
                  <thead>
                    <tr>
                      <th>添加时间</th>
                      <th>序号</th>
                      {hasVariants && <th>原品牌 / 款式</th>}
                      <th>尺码</th>
                      <th className="number-cell">进价</th>
                      <th className="number-cell">返利</th>
                      <th className="number-cell">售价</th>
                      <th className="number-cell">运费</th>
                      <th>出售状态</th>
                      <th className="number-cell">利润 / ROI</th>
                      <th className="actions-cell">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.products.map((product, idx) => {
                      const prev = idx > 0 ? group.products[idx - 1] : null;
                      const firstSoldInGroup = product.status === 'sold' && prev?.status === 'unsold';
                      return renderItemRow(product, expandedChildIds, {
                        inGroup: true,
                        showVariantName: hasVariants,
                        firstSoldInGroup,
                      });
                    })}
                  </tbody>
                </table>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">逐件管理</div>
          <h1>商品明细</h1>
          <p>每条记录是一件独立商品，默认按款折叠展示；展开后可逐件修改状态、补齐金额或退回。</p>
        </div>
        <div className="page-actions">
          <button className="button secondary" onClick={() => importInput.current?.click()} disabled={busy}>
            {actionBusy === 'import-preview' ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}导入 Excel
          </button>
          {!batchMode && (
            <button className="button secondary" aria-label="批量操作" onClick={onEnterBatchMode} disabled={busy || loading}>
              <List size={16} />批量操作
            </button>
          )}
          <details className="more-actions" ref={moreMenuRef}>
            <summary className={`button secondary ${busy ? 'disabled' : ''}`} aria-label="更多操作">
              <MoreHorizontal size={17} /><span>更多</span><ChevronDown size={12} />
            </summary>
            <div className="action-menu">
              <button onClick={() => { if (moreMenuRef.current) moreMenuRef.current.open = false; onOpenBacklogSettings(); }} disabled={busy}>
                <Clock3 size={16} />积压提醒（{backlogDays}天）
              </button>
              <div className="menu-divider" />
              <button onClick={() => onDownload('export')} disabled={busy}><FileSpreadsheet size={16} />导出 Excel</button>
              <button onClick={() => onDownload('backup')} disabled={busy}><ArrowDownToLine size={16} />备份数据</button>
              <div className="menu-divider" />
              <button onClick={() => { if (moreMenuRef.current) moreMenuRef.current.open = false; restoreInput.current?.click(); }} disabled={busy}>
                <RotateCcw size={16} />恢复备份
              </button>
            </div>
          </details>
          <button className="button primary" onClick={onOpenAdd} disabled={busy}><Plus size={17} />新增商品</button>
        </div>
      </div>

      <section className="panel products-panel" aria-label="商品列表">
        <div className="table-toolbar products-toolbar">
          <div className="search-input">
            <Search size={17} />
            <input
              aria-label="搜索商品"
              placeholder="搜索品牌、款式、货号、尺码或日期"
              value={query}
              onChange={event => onQueryChange(event.target.value)}
            />
            {query && <button aria-label="清空搜索" onClick={() => onQueryChange('')}><X size={14} /></button>}
          </div>
          <select
            className="filter-select"
            aria-label="筛选出售状态"
            value={status}
            onChange={event => onStatusChange(event.target.value)}
          >
            <option value="all">全部状态</option>
            <option value="unsold">未出售</option>
            <option value="sold">已出售</option>
          </select>
          <select
            className="filter-select platform-filter-select"
            aria-label="筛选销售平台"
            value={platformFilter}
            onChange={event => onPlatformFilterChange(event.target.value as 'all' | SalePlatform)}
          >
            <option value="all">全部平台</option>
            <option value="dewu">得物</option>
            <option value="xianyu">闲鱼</option>
          </select>
          {viewMode === 'grouped' ? (
            <select
              className="sort-select"
              aria-label="排序方式"
              value={groupSort}
              onChange={event => onGroupSortChange(event.target.value as ProductGroupSort)}
            >
              <option value="recent">最近添加</option>
              <option value="added-asc">最早添加</option>
              <option value="unsold-desc">未售件数从多到少</option>
              <option value="count-desc">总件数从多到少</option>
              <option value="inventory-desc">库存净成本从高到低</option>
              <option value="profit-desc">已售利润从高到低</option>
              <option value="profit-asc">已售利润从低到高</option>
              <option value="rate-desc">款式 ROI 从高到低</option>
              <option value="rate-asc">款式 ROI 从低到高</option>
              <option value="oldest">最早录入</option>
            </select>
          ) : (
            <select className="sort-select" aria-label="排序方式" value={sort} onChange={event => onSortChange(event.target.value)}>
              <option value="oldest">最早录入</option>
              <option value="newest">最新录入</option>
              <option value="added-asc">添加时间从早到晚</option>
              <option value="added-desc">添加时间从晚到早</option>
              <option value="purchase-desc">进价从高到低</option>
              <option value="purchase-asc">进价从低到高</option>
              <option value="sale-desc">售价从高到低</option>
              <option value="sale-asc">售价从低到高</option>
              <option value="profit-desc">利润从高到低</option>
              <option value="profit-asc">利润从低到高</option>
              <option value="rate-desc">ROI 从高到低</option>
              <option value="rate-asc">ROI 从低到高</option>
            </select>
          )}
          <button
            type="button"
            className={`filter-toggle backlog-toggle ${backlogOnly ? 'active' : ''} ${backlogCount > 0 ? 'has-backlog' : ''}`}
            aria-pressed={backlogOnly}
            aria-label="仅看积压商品"
            title={`筛选在库超过 ${backlogDays} 天的未出售商品`}
            onClick={onBacklogOnlyToggle}
          >
            仅看积压{backlogCount > 0 && <span>{backlogCount}</span>}
          </button>
        </div>

        <div className="products-view-bar">
          <div className="products-view-bar-left">
            <div className="segmented-control view-mode-switch" role="group" aria-label="商品视图模式">
              <button
                type="button"
                className={viewMode === 'grouped' ? 'active' : ''}
                aria-pressed={viewMode === 'grouped'}
                onClick={() => changeViewMode('grouped')}
              >
                <Layers3 size={14} />按款分组
              </button>
              <button
                type="button"
                className={viewMode === 'flat' ? 'active' : ''}
                aria-pressed={viewMode === 'flat'}
                onClick={() => changeViewMode('flat')}
              >
                <List size={14} />逐件明细
              </button>
            </div>
            {viewMode === 'grouped' && groups.length > 0 && (
              <button type="button" className="text-button group-expand-all-btn" onClick={toggleExpandAllGroups}>
                {allGroupsExpanded ? '全部收起' : '全部展开'}
              </button>
            )}
          </div>
          <div className="products-view-bar-right">
            {viewMode === 'grouped' && groupSplit.activeGroups > 0 && groupSplit.soldOutGroups > 0 && (
              <span className="view-bar-split">
                在库 <strong>{groupSplit.activeGroups}</strong> 款 · 已售罄 <strong>{groupSplit.soldOutGroups}</strong> 款
              </span>
            )}
            <span className="table-count">
              {viewMode === 'grouped' ? (
                hasActiveFilter
                  ? <>{groups.length} <span>款 ·</span> {filteredUnsorted.length} / {products.length} <span>件</span></>
                  : <>{groups.length} <span>款 ·</span> {products.length} <span>件</span></>
              ) : (
                hasActiveFilter
                  ? <>{filtered.length} / {products.length} <span>件商品</span></>
                  : <>{products.length} <span>件商品</span></>
              )}
              {loading && <LoaderCircle size={13} className="spin" />}
            </span>
          </div>
        </div>

        {hasActiveFilter && filteredUnsorted.length > 0 && (
          <div className="filter-summary-bar" aria-label="筛选汇总">
            <div>
              <span>筛选结果</span>
              <strong>{viewMode === 'grouped' ? `${groups.length} 款 · ${filteredStats.total} 件` : `${filteredStats.total} 件`}</strong>
              <span>（已售 {filteredStats.soldCount} · 未售 {filteredStats.unsoldCount}）</span>
            </div>
            {filteredStats.soldCount > 0 && (
              <>
                <div><span>已售净成本</span><strong>¥ {formatNullableMoney(filteredStats.soldNetCostCents)}</strong></div>
                <div><span>已售总额</span><strong>¥ {formatNullableMoney(filteredStats.soldSaleCents)}</strong></div>
                <div><span>已售利润</span><strong className={filteredStats.soldProfitCents < 0 ? 'negative' : filteredStats.soldProfitCents > 0 ? 'positive' : ''}>¥ {formatNullableMoney(filteredStats.soldProfitCents)}</strong></div>
                <div><span>加权 ROI</span><strong className={filteredStats.salesRoi !== null && filteredStats.salesRoi < 0 ? 'negative' : filteredStats.salesRoi !== null && filteredStats.salesRoi > 0 ? 'positive' : ''}>{filteredStats.salesRoi === null ? '—' : rateFormatter.format(filteredStats.salesRoi)}</strong></div>
              </>
            )}
            {filteredStats.unsoldCount > 0 && <div><span>库存净成本</span><strong>¥ {formatNullableMoney(filteredStats.unsoldNetCostCents)}</strong></div>}
            {filteredStats.missingCount > 0 && <div className="filter-summary-missing"><span>含 {filteredStats.missingCount} 件待补</span></div>}
            <div className="filter-summary-actions">
              {backlogOnly && <button type="button" className="text-button" onClick={onOpenBacklogSettings}>超过 {backlogDays} 天 · 修改天数</button>}
              <button type="button" className="text-button" onClick={onClearFilters}>清空筛选</button>
            </div>
          </div>
        )}

        {batchMode && (
          <div className="batch-selection-bar">
            <div className="batch-selection-info">
              <span aria-live="polite">已选 <strong>{selectedIds.size}</strong> 件商品</span>
              <small>
                {viewMode === 'grouped'
                  ? '点击款式行全选整款，点左侧箭头展开后可逐件点选（按住 Shift 可连选）。'
                  : '点击商品行选择，按住 Shift 可连选；也可按空格或回车。'}
              </small>
            </div>
            <button className="text-button" disabled={!filteredUnsorted.length || busy || loading} onClick={() => onSelectVisibleProducts(filteredIds)}>选择当前筛选结果</button>
            <button className="text-button" disabled={!selectedIds.size || busy} onClick={onClearSelection}>清空选择</button>
            <div className="batch-action-buttons">
              <button className="button secondary" disabled={!selectedIds.size || busy || loading} onClick={() => onBeginBatchMoney('purchase')}><Wallet size={16} />批量填写进价</button>
              <button className="button secondary" disabled={!selectedIds.size || busy || loading} onClick={() => onBeginBatchMoney('rebate')}><Tag size={16} />批量填写返利</button>
              <button className="button secondary" disabled={!selectedIds.size || busy || loading} onClick={() => onBeginBatchMoney('sale')}><BadgeDollarSign size={16} />批量填写售价</button>
              <button className="button secondary" disabled={!selectedIds.size || busy || loading} onClick={() => onBeginBatchMoney('shipping')}><Truck size={16} />批量填写运费</button>
              <button className="button secondary" disabled={!selectedIds.size || busy || loading} onClick={onBeginBatchSold}><ShoppingBag size={16} />批量标记已出售</button>
              <button className="button secondary" disabled={busy} onClick={onExitBatchMode}>退出批量操作</button>
            </div>
          </div>
        )}

        <div className="table-scroll">
          {viewMode === 'grouped' ? (
            <>
              <table className="products-table product-groups-table">
                <thead>
                  <tr>
                    <th>款式 / 货号</th>
                    <th>件数 / 状态</th>
                    <th>尺码分布</th>
                    <th className="number-cell">进价区间</th>
                    <th className="number-cell">成本汇总</th>
                    <th className="number-cell">已售利润 / ROI</th>
                    <th>最近添加</th>
                    <th className="actions-cell">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleGroups.map((group, idx) => {
                    const prev = idx > 0 ? visibleGroups[idx - 1] : null;
                    const showDivider = groupSplit.activeGroups > 0
                      && groupSplit.soldOutGroups > 0
                      && group.isSoldOut
                      && (!prev || !prev.isSoldOut);
                    return renderGroupRow(group, showDivider);
                  })}
                </tbody>
              </table>
              {remainingGroupCount > 0 && (
                <div className="load-more-bar">
                  <span>已显示 {visibleGroups.length} / {groups.length} 个款式（剩余 {remainingGroupCount} 款）</span>
                  <button type="button" className="text-button" onClick={() => setVisibleGroupLimit(current => current + GROUP_PAGE_SIZE)}>
                    加载更多 {Math.min(GROUP_PAGE_SIZE, remainingGroupCount)} 款
                  </button>
                  <button type="button" className="text-button" onClick={() => setVisibleGroupLimit(groups.length)}>
                    显示全部
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <table className="products-table">
                <thead>
                  <tr>
                    <th>添加时间</th>
                    <th>序号</th>
                    <th>品牌 / 款式</th>
                    <th>货号</th>
                    <th>尺码</th>
                    <th className="number-cell">进价</th>
                    <th className="number-cell">返利</th>
                    <th className="number-cell">售价</th>
                    <th className="number-cell">运费</th>
                    <th>出售状态</th>
                    <th className="number-cell">利润 / ROI</th>
                    <th className="actions-cell">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(product => renderItemRow(product, filteredIds))}
                </tbody>
              </table>
              {remainingRowCount > 0 && (
                <div className="load-more-bar">
                  <span>已显示 {visibleRows.length} / {filtered.length} 件商品（剩余 {remainingRowCount} 件）</span>
                  <button type="button" className="text-button" onClick={() => setVisibleLimit(current => current + ROW_PAGE_SIZE)}>
                    加载更多 {Math.min(ROW_PAGE_SIZE, remainingRowCount)} 件
                  </button>
                  <button type="button" className="text-button" onClick={() => setVisibleLimit(filtered.length)}>
                    显示全部
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {!filteredUnsorted.length && (
          <div className="list-empty">
            <span className="empty-icon"><Package size={27} strokeWidth={1.5} /></span>
            <h3>{products.length ? '没有找到匹配的商品' : '还没有商品记录'}</h3>
            <p>{products.length ? (backlogOnly ? `当前年份没有在库超过 ${backlogDays} 天的未售商品。` : '试试其他关键词或筛选条件。') : '新增商品或导入 Excel，开始记录你的账单。'}</p>
            {products.length > 0 && (
              <div className="list-empty-actions">
                {backlogOnly && <button type="button" className="text-button" onClick={onOpenBacklogSettings}>修改提醒天数（当前 {backlogDays} 天）</button>}
                <button className="text-button" onClick={onClearFilters}>清空筛选条件</button>
              </div>
            )}
          </div>
        )}

        <div className="table-footer">
          <span>共 {summary.counts.total} 件（已售 {summary.counts.sold} · 未售 {summary.counts.unsold}）<span className="footer-divider">·</span>金额单位：元</span>
          <span className="table-footer-summary">
            已售利润 <strong className={summary.metrics.salesProfit.cents < 0 ? 'negative' : summary.metrics.salesProfit.cents > 0 ? 'positive' : ''}>{formatSignedMoney(summary.metrics.salesProfit.cents)}</strong>
            <span className="footer-divider">·</span>
            库存净成本 <strong>¥ {formatNullableMoney(summary.metrics.inventory.cents)}</strong>
          </span>
        </div>
      </section>

      <input className="file-input" type="file" accept=".xlsx" ref={importInput} aria-label="选择导入的 Excel" onChange={event => { onPreviewFile(event.target.files?.[0], 'import'); event.target.value = ''; }} />
      <input className="file-input" type="file" accept=".sqlite" ref={restoreInput} aria-label="选择数据库备份" onChange={event => { onPreviewFile(event.target.files?.[0], 'restore'); event.target.value = ''; }} />
    </>
  );
}
