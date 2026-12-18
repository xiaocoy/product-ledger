import { Fragment, useEffect, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import {
  ArrowLeftRight, ArrowUpRight, BarChart3, CalendarDays, CalendarRange,
  ChevronDown, ChevronRight, CircleAlert, Info, Package, RotateCcw, TrendingUp,
} from 'lucide-react';
import PurchaseTrendChart from './PurchaseTrendChart';
import {
  CHART_FONT_FAMILY,
  formatMoney,
  formatNullableMoney,
  intFormatter,
  salePlatformLabel,
  todayInShanghai,
  valueSizeClass,
} from './LedgerTypes';
import {
  buildPurchaseStats, defaultPresetForYear, detectPreset, groupDailyTableRows,
  MAX_EMPTY_FILL_DAYS, presetRange, weekdayLabel,
  type DailyPurchaseRow, type DateRangePreset, type PurchaseChartType,
  type PurchaseMetricMode, type PurchaseSortMode, type PurchaseStatProduct,
} from './purchaseStatsModel';
import './purchase-stats.css';

const amount = formatMoney;
const nullableAmount = formatNullableMoney;
const sizeClass = valueSizeClass;
const chartFontFamily = CHART_FONT_FAMILY;

const PALETTE = {
  net: {
    barTop: '#648fc4',
    barBottom: '#93b4db',
    barHover: '#4d78ae',
    line: '#5582b8',
    areaTop: 'rgba(85, 130, 184, 0.17)',
    areaBottom: 'rgba(85, 130, 184, 0.01)',
    markLine: '#a4bcd6',
    markLabel: '#4f6b8b',
    text: '#2b4c73',
    pointerShadow: 'rgba(85, 130, 184, 0.06)',
  },
  purchase: {
    barTop: '#65939e',
    barBottom: '#94b7c0',
    barHover: '#4e7c87',
    line: '#52808b',
    areaTop: 'rgba(82, 128, 139, 0.17)',
    areaBottom: 'rgba(82, 128, 139, 0.01)',
    markLine: '#a7c1c8',
    markLabel: '#4a6b73',
    text: '#385f69',
    pointerShadow: 'rgba(82, 128, 139, 0.06)',
  },
} as const;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => (
    char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '"' ? '&quot;' : '&#39;'
  ));
}

function formatAxisMoney(value: number): string {
  if (Math.abs(value) >= 10_000) {
    const wan = value / 10_000;
    return `¥${Number.isInteger(wan) ? wan : wan.toFixed(1)}w`;
  }
  return `¥${Number.isInteger(value) ? intFormatter.format(value) : value.toFixed(0)}`;
}

function formatCompactMoneyLabel(cents: number): string {
  if (cents === 0) return '¥0';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  if (abs >= 1_000_000) {
    const wan = (abs / 1_000_000).toFixed(2).replace(/\.?0+$/, '');
    return `${sign}¥${wan}w`;
  }
  if (abs >= 10_000 || abs % 100 === 0) {
    return `${sign}¥${intFormatter.format(Math.round(abs / 100))}`;
  }
  return `${sign}¥${(abs / 100).toFixed(2).replace(/0$/, '')}`;
}

function shortDateLabel(isoDate: string, multiYear: boolean): string {
  return multiYear ? isoDate.slice(2) : isoDate.slice(5);
}

function chartStageMaxWidth(count: number): string | undefined {
  if (count <= 3) return '600px';
  if (count <= 5) return '780px';
  if (count <= 8) return '940px';
  if (count <= 12) return '1120px';
  return undefined;
}

function MoneyDisplay({ cents }: { cents: number }) {
  const formatted = amount(cents);
  return (
    <div className={`metric-value ${cents < 0 ? 'negative' : ''} ${sizeClass(formatted)}`}>
      <span className="currency">¥</span>
      <span>{formatted}</span>
    </div>
  );
}

export default function PurchaseStats({
  products,
  ledgerYear,
  getProductNumber,
  onManageProducts,
  onViewDateInProducts,
}: {
  products: readonly PurchaseStatProduct[];
  ledgerYear: number;
  getProductNumber: (id: number) => number;
  onManageProducts: () => void;
  onViewDateInProducts: (date: string) => void;
}) {
  const today = todayInShanghai();
  const defaultPreset = defaultPresetForYear(ledgerYear, today);
  const isCurrentYear = defaultPreset === 'last7';
  const initialRange = useMemo(
    () => presetRange(defaultPreset, ledgerYear, today),
    [defaultPreset, ledgerYear, today],
  );

  const [startDate, setStartDate] = useState(() => initialRange.startDate);
  const [endDate, setEndDate] = useState(() => initialRange.endDate);
  const [metricMode, setMetricMode] = useState<PurchaseMetricMode>('net');
  const [chartType, setChartType] = useState<PurchaseChartType>('bar');
  const [includeEmptyDays, setIncludeEmptyDays] = useState(false);
  const [sortMode, setSortMode] = useState<PurchaseSortMode>('date-desc');
  const [expandedDates, setExpandedDates] = useState<Set<string>>(() => new Set());
  const [expandedEmptyGroups, setExpandedEmptyGroups] = useState<Set<string>>(() => new Set());
  const [highlightedDate, setHighlightedDate] = useState<string | null>(null);

  const activePreset = useMemo(
    () => detectPreset(startDate, endDate, ledgerYear, today),
    [startDate, endDate, ledgerYear, today],
  );

  const presetOptions = useMemo<{ key: Exclude<DateRangePreset, 'custom'>; label: string }[]>(() => (
    isCurrentYear
      ? [
          { key: 'last7', label: '近 7 天' },
          { key: 'today', label: '今天' },
          { key: 'last30', label: '近 30 天' },
          { key: 'thisMonth', label: '本月' },
          { key: 'all', label: '全部' },
        ]
      : [
          { key: 'all', label: '全部' },
          { key: 'fullYear', label: '整年' },
        ]
  ), [isCurrentYear]);

  const applyPreset = (preset: Exclude<DateRangePreset, 'custom'>) => {
    const next = presetRange(preset, ledgerYear, today);
    setStartDate(next.startDate);
    setEndDate(next.endDate);
  };

  const resetToDefault = () => {
    setStartDate(initialRange.startDate);
    setEndDate(initialRange.endDate);
  };

  const showAllRecords = () => {
    setStartDate('');
    setEndDate('');
  };

  const swapRange = () => {
    setStartDate(endDate);
    setEndDate(startDate);
  };

  const stats = useMemo(
    () => buildPurchaseStats({ products, ledgerYear, today, startDate, endDate, includeEmptyDays, sortMode }),
    [products, ledgerYear, today, startDate, endDate, includeEmptyDays, sortMode],
  );
  const { summary, chartRows, tableRows, invalidRange } = stats;

  const groupedTableItems = useMemo(
    () => groupDailyTableRows(tableRows),
    [tableRows],
  );

  const activeDateList = useMemo(
    () => tableRows.filter(row => !row.isEmpty).map(row => row.date),
    [tableRows],
  );

  useEffect(() => {
    const validSet = new Set(activeDateList);
    setExpandedDates(current => {
      if (current.size === 0) return current;
      const next = new Set([...current].filter(date => validSet.has(date)));
      return next.size === current.size ? current : next;
    });
  }, [activeDateList]);

  useEffect(() => {
    const validGroupKeys = new Set(
      groupedTableItems.filter(item => item.kind === 'empty-group').map(item => item.key),
    );
    setExpandedEmptyGroups(current => {
      if (current.size === 0) return current;
      const next = new Set([...current].filter(key => validGroupKeys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [groupedTableItems]);

  useEffect(() => {
    if (!highlightedDate) return;
    const timer = window.setTimeout(() => setHighlightedDate(null), 2200);
    return () => window.clearTimeout(timer);
  }, [highlightedDate]);

  const toggleDate = (date: string) => {
    setExpandedDates(current => {
      const next = new Set(current);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const toggleEmptyGroup = (key: string) => {
    setExpandedEmptyGroups(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allExpanded = activeDateList.length > 0 && activeDateList.every(date => expandedDates.has(date));
  const toggleExpandAll = () => {
    setExpandedDates(allExpanded ? new Set() : new Set(activeDateList));
  };

  const handleChartSelect = (date: string) => {
    const target = tableRows.find(row => row.date === date);
    if (!target || target.isEmpty) return;
    setExpandedDates(current => {
      const next = new Set(current);
      next.add(date);
      return next;
    });
    setHighlightedDate(date);
    window.setTimeout(() => {
      document.querySelector(`tr[data-purchase-date="${date}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }, 0);
  };

  const isNetMode = metricMode === 'net';
  const metricLabel = isNetMode ? '净成本' : '原进价';
  const chartTypeLabel = chartType === 'bar' ? '柱状图' : '折线图';
  const metricTotalCents = isNetMode ? summary.netCostCents : summary.purchaseCents;
  const peakDay = isNetMode ? summary.peakNetDay : summary.peakPurchaseDay;
  const activeDayAvgCents = isNetMode ? summary.avgNetPerActiveDayCents : summary.avgPurchasePerActiveDayCents;
  const hasRangeFilter = Boolean(startDate || endDate);
  const canResetDefault = activePreset !== defaultPreset;

  const rangeBadgeText = useMemo(() => {
    if (invalidRange) return '日期范围无效';
    if (summary.rangeStart && summary.rangeEnd) {
      const span = summary.rangeStart === summary.rangeEnd ? summary.rangeStart : `${summary.rangeStart} ~ ${summary.rangeEnd}`;
      return `${span} · ${summary.activeDays} 天有进货`;
    }
    return '暂无进货记录';
  }, [invalidRange, summary.rangeStart, summary.rangeEnd, summary.activeDays]);

  const multiYearChart = useMemo(() => {
    const years = new Set(chartRows.map(row => row.date.slice(0, 4)));
    return years.size > 1;
  }, [chartRows]);

  const stageMaxWidth = useMemo(
    () => chartStageMaxWidth(chartRows.length),
    [chartRows.length],
  );

  const chartOption = useMemo<EChartsOption>(() => {
    const colors = PALETTE[metricMode];
    const rowByDate = new Map(chartRows.map(row => [row.date, row]));
    const avgYuan = summary.activeDays >= 2 && activeDayAvgCents !== null ? activeDayAvgCents / 100 : null;
    const count = chartRows.length;
    const showValueLabels = count > 0 && count <= 10;
    const maxBarWidth = count <= 3 ? 48 : count <= 5 ? 44 : count <= 8 ? 38 : count <= 12 ? 32 : count <= 24 ? 22 : count <= 40 ? 15 : 11;

    const markLine = avgYuan !== null
      ? {
          symbol: ['none', 'none'] as [string, string],
          silent: true,
          lineStyle: { color: colors.markLine, type: 'dashed' as const, width: 1.2 },
          label: {
            show: true,
            position: 'end' as const,
            distance: 10,
            color: colors.markLabel,
            fontSize: 13,
            fontWeight: 500,
            fontFamily: chartFontFamily,
            formatter: () => `均 ¥${amount(activeDayAvgCents!)}`,
          },
          data: [{ yAxis: Number(avgYuan.toFixed(2)) }],
        }
      : undefined;

    const valueLabelConfig = {
      show: showValueLabels,
      position: 'top' as const,
      distance: chartType === 'line' ? 9 : 6,
      color: '#34475e',
      fontSize: 13.5,
      fontWeight: 600,
      backgroundColor: 'rgba(255, 255, 255, 0.82)',
      padding: [1, 4],
      borderRadius: 3,
      fontFamily: chartFontFamily,
      formatter: (params: { dataIndex?: number }) => {
        const row = typeof params.dataIndex === 'number' ? chartRows[params.dataIndex] : undefined;
        if (!row || row.isEmpty) return '';
        return formatCompactMoneyLabel(isNetMode ? row.netCostCents : row.purchaseCents);
      },
    };

    const activeSeries = chartType === 'bar'
      ? {
          name: metricLabel,
          type: 'bar' as const,
          barMaxWidth: maxBarWidth,
          barCategoryGap: count <= 6 ? '44%' : '36%',
          cursor: 'pointer',
          label: valueLabelConfig,
          itemStyle: {
            color: {
              type: 'linear' as const,
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: colors.barTop },
                { offset: 1, color: colors.barBottom },
              ],
            },
            borderRadius: [4, 4, 0, 0],
          },
          emphasis: {
            itemStyle: { color: colors.barHover },
          },
          data: chartRows.map(row => ({
            value: Number(((isNetMode ? row.netCostCents : row.purchaseCents) / 100).toFixed(2)),
            ...(row.isEmpty ? { label: { show: false }, itemStyle: { color: '#e6ecf2' } } : {}),
          })),
          ...(markLine ? { markLine } : {}),
        }
      : {
          name: metricLabel,
          type: 'line' as const,
          smooth: false,
          showSymbol: count <= 24,
          symbol: 'circle',
          symbolSize: count <= 14 ? 7 : 4,
          cursor: 'pointer',
          label: valueLabelConfig,
          lineStyle: { color: colors.line, width: 2.2 },
          itemStyle: { color: colors.line, borderColor: '#ffffff', borderWidth: 1.5 },
          emphasis: { scale: 1.35, itemStyle: { color: colors.barHover } },
          areaStyle: {
            color: {
              type: 'linear' as const,
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: colors.areaTop },
                { offset: 1, color: colors.areaBottom },
              ],
            },
          },
          data: chartRows.map(row => ({
            value: Number(((isNetMode ? row.netCostCents : row.purchaseCents) / 100).toFixed(2)),
            symbolSize: row.isEmpty ? (count <= 14 ? 4 : 0) : (count <= 14 ? 7 : 4),
            ...(row.isEmpty ? { label: { show: false }, itemStyle: { color: '#cbd5e1', borderColor: '#ffffff', borderWidth: 1 } } : {}),
          })),
          ...(markLine ? { markLine } : {}),
        };

    return {
      textStyle: { fontFamily: chartFontFamily },
      animationDuration: 240,
      grid: { top: showValueLabels ? 40 : 24, right: avgYuan !== null ? 108 : 24, bottom: 34, left: 74 },
      tooltip: {
        trigger: 'axis',
        axisPointer: chartType === 'line'
          ? { type: 'line', lineStyle: { color: '#cbd5e1', type: 'dashed' } }
          : { type: 'shadow', shadowStyle: { color: colors.pointerShadow } },
        backgroundColor: '#ffffff',
        borderColor: '#dfe7f1',
        borderWidth: 1,
        padding: [10, 13],
        textStyle: { color: '#243247', fontSize: 13, fontFamily: chartFontFamily },
        formatter(params: unknown) {
          const item = Array.isArray(params) ? params[0] : params;
          const date = typeof (item as { axisValue?: unknown })?.axisValue === 'string'
            ? (item as { axisValue: string }).axisValue
            : '';
          const row = rowByDate.get(date);
          if (!row) return '';
          const week = weekdayLabel(row.date);
          const header = `<div style="font-weight:600;color:#243247;margin-bottom:5px;">${escapeHtml(row.date)}${week ? ` <span style="color:#64748b;font-weight:400;">${week}</span>` : ''}</div>`;
          if (row.isEmpty) {
            return `${header}<div style="color:#64748b;">当日无进货记录</div>`;
          }
          const lines = [
            `<div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:2px;"><span style="color:#64748b;">进货件数</span><strong>${row.totalCount} 件（已售 ${row.soldCount} · 未售 ${row.unsoldCount}）</strong></div>`,
            `<div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:2px;"><span style="color:${isNetMode ? PALETTE.net.text : '#64748b'};font-weight:${isNetMode ? 600 : 400};">净成本</span><strong style="color:${isNetMode ? PALETTE.net.text : '#243247'};">¥ ${amount(row.netCostCents)}</strong></div>`,
            `<div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:2px;"><span style="color:${!isNetMode ? PALETTE.purchase.text : '#64748b'};font-weight:${!isNetMode ? 600 : 400};">原进价</span><strong style="color:${!isNetMode ? PALETTE.purchase.text : '#243247'};">¥ ${amount(row.purchaseCents)}</strong></div>`,
            `<div style="display:flex;justify-content:space-between;gap:16px;"><span style="color:#64748b;">返利合计</span><strong>¥ ${amount(row.rebateCents)}</strong></div>`,
          ];
          const warnings: string[] = [];
          if (row.purchaseMissingCount > 0) warnings.push(`${row.purchaseMissingCount} 件进价待补`);
          if (row.rebateMissingCount > 0) warnings.push(`${row.rebateMissingCount} 件返利待补`);
          if (warnings.length > 0) {
            lines.push(`<div style="margin-top:5px;padding-top:4px;border-top:1px solid #eef2f7;color:#9a6016;font-size:11.5px;">提示：${escapeHtml(warnings.join('，'))}</div>`);
          }
          return `${header}${lines.join('')}`;
        },
      },
      xAxis: {
        type: 'category',
        boundaryGap: true,
        data: chartRows.map(row => row.date),
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisTick: { show: false },
        axisLabel: {
          color: '#52657e',
          fontSize: 13.5,
          margin: 12,
          formatter: (value: string) => shortDateLabel(value, multiYearChart),
        },
      },
      yAxis: {
        type: 'value',
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: '#eff3f8', type: 'dashed' } },
        axisLabel: {
          color: '#52657e',
          fontSize: 13,
          margin: 12,
          formatter: (value: number) => formatAxisMoney(value),
        },
      },
      series: [activeSeries],
    };
  }, [chartRows, chartType, metricMode, isNetMode, metricLabel, multiYearChart, summary.activeDays, activeDayAvgCents]);

  const describeDayMissing = (row: DailyPurchaseRow): string | null => {
    const parts: string[] = [];
    if (row.purchaseMissingCount > 0) parts.push(`${row.purchaseMissingCount} 件进价待补`);
    if (row.netCostMissingCount > row.purchaseMissingCount) {
      parts.push(`${row.netCostMissingCount - row.purchaseMissingCount} 件已售返利待补（未计净成本）`);
    }
    if (row.netCostRebateMissingCount > 0) {
      parts.push(`${row.netCostRebateMissingCount} 件未售返利待补（暂按进价计）`);
    }
    return parts.length > 0 ? parts.join('；') : null;
  };

  const renderDayRow = (row: DailyPurchaseRow, nestedInEmptyGroup = false) => {
    const isExpanded = expandedDates.has(row.date);
    const isToday = row.date === today;
    const missingNote = row.isEmpty ? null : describeDayMissing(row);
    const rowMetric = isNetMode ? row.netCostCents : row.purchaseCents;
    const share = !row.isEmpty && metricTotalCents > 0 && rowMetric >= 0
      ? Math.min(1, rowMetric / metricTotalCents)
      : null;

    return (
      <Fragment key={row.date}>
        <tr
          data-purchase-date={row.date}
          className={[
            'purchase-day-row',
            row.isEmpty ? 'is-empty-day' : 'is-expandable',
            nestedInEmptyGroup ? 'is-nested-empty' : '',
            isExpanded ? 'is-expanded' : '',
            highlightedDate === row.date ? 'is-highlighted' : '',
          ].filter(Boolean).join(' ')}
          onClick={() => { if (!row.isEmpty) toggleDate(row.date); }}
        >
          <td className="purchase-date-cell">
            <div className="purchase-date-cell-inner">
              {row.isEmpty ? (
                <span className="purchase-expand-placeholder" aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  className="purchase-expand-btn"
                  aria-label={`${isExpanded ? '收起' : '展开'} ${row.date} 商品明细`}
                  aria-expanded={isExpanded}
                  onClick={event => { event.stopPropagation(); toggleDate(row.date); }}
                >
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              )}
              <div className="purchase-date-inline">
                <strong>{row.date}</strong>
                <span>{weekdayLabel(row.date)}</span>
                {isToday && <em className="purchase-today-tag">今天</em>}
              </div>
            </div>
          </td>
          <td className="number-cell purchase-count-cell">
            {row.isEmpty ? (
              <span className="empty-value">0 件 · 无进货</span>
            ) : (
              <div className="purchase-count-inline">
                <strong>{row.totalCount} 件</strong>
                <span className="purchase-cell-sub">已售 {row.soldCount} · 未售 {row.unsoldCount}</span>
              </div>
            )}
          </td>
          <td className={`number-cell ${row.isEmpty ? 'empty-value' : ''}`}>
            {row.isEmpty ? '0.00' : (
              <>
                <span className={!isNetMode ? 'purchase-emphasized-amount' : ''}>{amount(row.purchaseCents)}</span>
                {row.purchaseMissingCount > 0 && (
                  <span className="purchase-cell-missing" title={`${row.purchaseMissingCount} 件进价待补`}>
                    {row.purchaseMissingCount} 件待补
                  </span>
                )}
              </>
            )}
          </td>
          <td className={`number-cell ${row.isEmpty ? 'empty-value' : ''}`}>
            {row.isEmpty ? '0.00' : (
              <>
                <span>{amount(row.rebateCents)}</span>
                {row.rebateMissingCount > 0 && (
                  <span className="purchase-cell-missing" title={`${row.rebateMissingCount} 件返利待补`}>
                    {row.rebateMissingCount} 件待补
                  </span>
                )}
              </>
            )}
          </td>
          <td className={`number-cell purchase-net-cell ${row.isEmpty ? 'empty-value' : ''}`}>
            {row.isEmpty ? '0.00' : (
              <>
                <strong className={row.netCostCents < 0 ? 'negative' : isNetMode ? 'purchase-primary-amount' : ''}>
                  {amount(row.netCostCents)}
                </strong>
                {missingNote && (
                  <span className="purchase-cell-missing" title={missingNote}>
                    <CircleAlert size={11} />含待补
                  </span>
                )}
              </>
            )}
          </td>
          <td className="purchase-share-cell">
            {row.isEmpty ? (
              <span className="empty-value">0.0%</span>
            ) : share === null ? (
              <span className="empty-value">—</span>
            ) : (
              <div className="purchase-share-wrap">
                <div className="purchase-share-track" aria-hidden="true">
                  <span
                    className={isNetMode ? 'net' : 'gross'}
                    style={{ width: `${Math.max(share > 0 ? 3 : 0, share * 100)}%` }}
                  />
                </div>
                <span>{(share * 100).toFixed(1)}%</span>
              </div>
            )}
          </td>
          <td className="actions-cell purchase-action-col" onClick={event => event.stopPropagation()}>
            {row.isEmpty ? (
              <span className="empty-value">—</span>
            ) : (
              <button
                type="button"
                className="text-button purchase-jump-btn"
                aria-label={`在商品明细中查看 ${row.date}`}
                onClick={() => onViewDateInProducts(row.date)}
              >
                查看明细<ArrowUpRight size={13} />
              </button>
            )}
          </td>
        </tr>

        {isExpanded && !row.isEmpty && (
          <tr className="purchase-detail-row" data-purchase-detail={row.date}>
            <td colSpan={7}>
              <div className="purchase-subtable-wrap">
                <table className="purchase-subtable" aria-label={`${row.date} 进货商品明细`}>
                  <thead>
                    <tr>
                      <th>序号</th>
                      <th>品牌 / 款式</th>
                      <th>货号</th>
                      <th>尺码</th>
                      <th className="number-cell">进价</th>
                      <th className="number-cell">返利</th>
                      <th className="number-cell">净成本</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {row.products.map(product => (
                      <tr key={product.id}>
                        <td className="purchase-sub-id">#{getProductNumber(product.id)}</td>
                        <td className="purchase-sub-name">
                          <strong>{product.brand || '未填品牌'}</strong>
                          <span>{product.style || '未填款式'}</span>
                        </td>
                        <td>{product.sku || <span className="empty-value">—</span>}</td>
                        <td>{product.size || <span className="empty-value">—</span>}</td>
                        <td className={`number-cell ${product.purchaseCents === null ? 'empty-value' : ''}`}>
                          {nullableAmount(product.purchaseCents)}
                        </td>
                        <td className={`number-cell ${product.rebateCents === null ? 'empty-value' : ''}`}>
                          {nullableAmount(product.rebateCents)}
                        </td>
                        <td className={`number-cell purchase-sub-net ${product.netCostCents === null ? 'empty-value' : ''}`}>
                          {nullableAmount(product.netCostCents)}
                          {product.status === 'unsold' && product.purchaseCents !== null && product.rebateCents === null && (
                            <em className="purchase-sub-note" title="返利待补，暂按进价计">待补返利</em>
                          )}
                        </td>
                        <td>
                          <span className={`status-badge ${product.status}`}>
                            <span />{product.status === 'sold' ? '已出售' : '未出售'}
                          </span>
                          {product.status === 'sold' && product.salePlatform && (
                            <span className={`platform-tag purchase-sub-platform ${product.salePlatform}`}>
                              {salePlatformLabel(product.salePlatform)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  const hasChartData = !invalidRange && chartRows.length > 0 && (summary.activeDays > 0 || includeEmptyDays);

  return (
    <div className="dashboard-view purchase-stats-view">
      <div className="page-heading dashboard-heading purchase-heading">
        <div>
          <div className="eyebrow">进货分析</div>
          <h1>进货统计</h1>
          <p>{ledgerYear} 年账单 · 按商品添加时间统计每日与阶段进货金额，以净成本为主口径并同步展示原进价与返利。</p>
        </div>
        <button type="button" className="button primary" onClick={onManageProducts}>
          <Package size={16} />管理商品<ArrowUpRight size={15} />
        </button>
      </div>

      <section className="panel purchase-filter-panel" aria-label="进货日期筛选">
        <div className="purchase-filter-row">
          <div className="segmented-control purchase-presets" role="group" aria-label="快捷日期范围">
            {presetOptions.map(option => (
              <button
                key={option.key}
                type="button"
                className={activePreset === option.key ? 'active' : ''}
                aria-pressed={activePreset === option.key}
                onClick={() => applyPreset(option.key)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="purchase-date-inputs">
            <label className="purchase-date-field">
              <CalendarRange size={14} aria-hidden="true" />
              <input
                type="date"
                aria-label="开始日期"
                value={startDate}
                onChange={event => setStartDate(event.target.value)}
              />
            </label>
            <span className="purchase-date-sep" aria-hidden="true">至</span>
            <label className="purchase-date-field">
              <input
                type="date"
                aria-label="结束日期"
                value={endDate}
                onChange={event => setEndDate(event.target.value)}
              />
            </label>
          </div>

          <div className="purchase-filter-right">
            <button
              type="button"
              className={`filter-toggle purchase-empty-toggle ${includeEmptyDays ? 'active' : ''}`}
              aria-pressed={includeEmptyDays}
              aria-label="包含无进货日期"
              onClick={() => setIncludeEmptyDays(current => !current)}
            >
              包含无进货日期
              {!invalidRange && summary.emptyDaysInSpan > 0 && <span>{summary.emptyDaysInSpan}</span>}
            </button>
            {canResetDefault && (
              <button type="button" className="text-button purchase-reset-button" onClick={resetToDefault}>
                <RotateCcw size={13} />{isCurrentYear ? '恢复近 7 天' : '重置'}
              </button>
            )}
          </div>
        </div>

        {invalidRange && (
          <div className="purchase-filter-alert is-error" role="alert">
            <CircleAlert size={15} />
            <span>开始日期（{startDate}）不能晚于结束日期（{endDate}），请调整后再查看。</span>
            <button type="button" className="text-button" onClick={swapRange}>
              <ArrowLeftRight size={13} />对调日期
            </button>
          </div>
        )}

        {!invalidRange && summary.emptyFillCapped && (
          <div className="purchase-filter-alert is-info" role="status">
            <Info size={15} />
            <span>当前区间共 {summary.spanDays} 天，超过 {MAX_EMPTY_FILL_DAYS} 天上限，为保证流畅已暂按有进货日期展示。</span>
          </div>
        )}
      </section>

      <section className="dashboard-primary-grid purchase-summary-grid" aria-label="阶段进货汇总">
        <article className="metric-card dashboard-primary-card purchase-net-card" aria-label="阶段净成本">
          <div className="metric-top">
            <span className="purchase-card-title"><CalendarDays size={15} />阶段净成本</span>
            <span className="dashboard-tag purchase-primary-tag">主口径</span>
          </div>
          <MoneyDisplay cents={summary.netCostCents} />
          <div className="dashboard-sub-pill" title="已计入净成本的合计 ÷ 对应件数">
            <span>件均净成本</span>
            <strong>{summary.avgNetPerItemCents === null ? '—' : `¥ ${amount(summary.avgNetPerItemCents)}`}</strong>
          </div>
          {summary.netCostMissingCount > 0 && summary.netCostRebateMissingCount > 0 ? (
            <div className="metric-caption dashboard-missing">
              <CircleAlert size={12} />
              <span>已填合计 · {summary.netCostMissingCount} 件待补，{summary.netCostRebateMissingCount} 件未售返利待补</span>
            </div>
          ) : summary.netCostMissingCount > 0 ? (
            <div className="metric-caption dashboard-missing">
              <CircleAlert size={12} />
              <span>已填合计 · {summary.netCostMissingCount} 件待补</span>
            </div>
          ) : summary.netCostRebateMissingCount > 0 ? (
            <div className="metric-caption dashboard-missing">
              <CircleAlert size={12} />
              <span>含 {summary.netCostRebateMissingCount} 件未售返利待补（暂按进价计）</span>
            </div>
          ) : (
            <div className="metric-caption">
              {summary.totalCount > 0
                ? `原进价 ¥${amount(summary.purchaseCents)} − 返利 ¥${amount(summary.rebateCents)}`
                : '当前阶段暂无进货记录'}
            </div>
          )}
        </article>

        <article className="metric-card dashboard-primary-card purchase-gross-card" aria-label="原进价合计">
          <div className="metric-top">
            <span>原进价合计</span>
            <span className="dashboard-tag purchase-gross-tag">未扣返利</span>
          </div>
          <MoneyDisplay cents={summary.purchaseCents} />
          <div className="dashboard-sub-pill" title="已填进价合计 ÷ 已填进价件数">
            <span>件均原进价</span>
            <strong>{summary.avgPurchasePerItemCents === null ? '—' : `¥ ${amount(summary.avgPurchasePerItemCents)}`}</strong>
          </div>
          {summary.purchaseMissingCount > 0 ? (
            <div className="metric-caption dashboard-missing">
              <CircleAlert size={12} />
              <span>已填合计 · {summary.purchaseMissingCount} 件进价待补</span>
            </div>
          ) : (
            <div className="metric-caption">下单原始货款合计</div>
          )}
        </article>

        <article className="metric-card dashboard-primary-card purchase-rebate-card" aria-label="返利合计">
          <div className="metric-top">
            <span>返利合计</span>
            <span className="dashboard-tag purchase-rebate-tag">扣减成本</span>
          </div>
          <MoneyDisplay cents={summary.rebateCents} />
          <div className="dashboard-sub-pill" title="已填返利合计 ÷ 已填原进价合计">
            <span>返利占比</span>
            <strong className="purchase-rebate-ratio">{summary.rebateRatio === null ? '—' : `${(summary.rebateRatio * 100).toFixed(2)}%`}</strong>
          </div>
          {summary.rebateMissingCount > 0 ? (
            <div className="metric-caption dashboard-missing">
              <CircleAlert size={12} />
              <span>已填合计 · {summary.rebateMissingCount} 件返利待补</span>
            </div>
          ) : (
            <div className="metric-caption">已录入商品返利合计</div>
          )}
        </article>

        <article className="metric-card dashboard-primary-card purchase-count-card" aria-label="进货件数">
          <div className="metric-top">
            <span>进货件数</span>
            <span className="dashboard-tag purchase-count-tag">有进货 {summary.activeDays} 天</span>
          </div>
          <div className="metric-value">
            <span>{summary.totalCount}</span>
            <span className="purchase-unit">件</span>
          </div>
          <div className="dashboard-sub-pill">
            <span>已售</span>
            <strong className="purchase-rebate-ratio">{summary.soldCount}</strong>
            <span className="dashboard-pill-note">·</span>
            <span>未售</span>
            <strong>{summary.unsoldCount}</strong>
          </div>
          <div className="metric-caption">
            {summary.avgNetPerActiveDayCents === null
              ? '暂无日均数据'
              : summary.spanDays > summary.activeDays && summary.avgNetPerSpanDayCents !== null
                ? `进货日均 ¥${amount(summary.avgNetPerActiveDayCents)} · 区间 ${summary.spanDays} 天日均 ¥${amount(summary.avgNetPerSpanDayCents)}`
                : `进货日均净成本 ¥${amount(summary.avgNetPerActiveDayCents)}`}
          </div>
        </article>
      </section>

      <section className="panel dashboard-detail-panel purchase-chart-panel" aria-label="每日进货趋势">
        <div className="dashboard-panel-header purchase-panel-header">
          <div className="purchase-chart-title-wrap">
            <h2>
              <span className="dashboard-group-icon purchase-chart-icon">
                {chartType === 'bar' ? <BarChart3 size={16} /> : <TrendingUp size={16} />}
              </span>
              每日进货趋势
            </h2>
            <span className="dashboard-tag">{rangeBadgeText}</span>
          </div>
          <div className="purchase-chart-actions">
            <div className="segmented-control purchase-metric-switch" role="group" aria-label="切换图表类型">
              <button
                type="button"
                className={chartType === 'bar' ? 'active' : ''}
                aria-pressed={chartType === 'bar'}
                onClick={() => setChartType('bar')}
              >
                <BarChart3 size={13} />柱状图
              </button>
              <button
                type="button"
                className={chartType === 'line' ? 'active' : ''}
                aria-pressed={chartType === 'line'}
                onClick={() => setChartType('line')}
              >
                <TrendingUp size={13} />折线图
              </button>
            </div>
            <div className="segmented-control purchase-metric-switch" role="group" aria-label="切换图表金额口径">
              <button
                type="button"
                className={metricMode === 'net' ? 'active' : ''}
                aria-pressed={metricMode === 'net'}
                onClick={() => setMetricMode('net')}
              >
                净成本
              </button>
              <button
                type="button"
                className={metricMode === 'purchase' ? 'active' : ''}
                aria-pressed={metricMode === 'purchase'}
                onClick={() => setMetricMode('purchase')}
              >
                原进价
              </button>
            </div>
          </div>
        </div>

        {hasChartData ? (
          <>
            <div className="purchase-chart-body">
              <PurchaseTrendChart
                option={chartOption}
                label={`每日进货${metricLabel}${chartTypeLabel}，共 ${chartRows.length} 个日期`}
                maxWidth={stageMaxWidth}
                onSelectDate={handleChartSelect}
              />
            </div>
            <div className="purchase-chart-footer">
              <span>
                {peakDay
                  ? <>单日最高（{metricLabel}）：<strong>{peakDay.date}</strong>（¥{amount(isNetMode ? peakDay.netCostCents : peakDay.purchaseCents)} · {peakDay.totalCount} 件）</>
                  : '所选区间内暂无进货金额'}
              </span>
              <span className="purchase-chart-tip">
                {summary.activeDays >= 2 && activeDayAvgCents !== null
                  ? `虚线为有进货日均值 ¥${amount(activeDayAvgCents)} · `
                  : ''}
                点击有进货的{chartType === 'bar' ? '柱条' : '节点'}可展开当天商品
              </span>
            </div>
          </>
        ) : (
          <div className="chart-empty purchase-empty">
            <span className="empty-icon"><BarChart3 size={24} strokeWidth={1.5} /></span>
            <h3>{invalidRange ? '日期范围无效' : products.length ? '该时间段内没有进货记录' : `${ledgerYear} 年还没有商品记录`}</h3>
            <p>
              {invalidRange
                ? '请将开始日期调整为不晚于结束日期。'
                : products.length
                  ? '可切换到“全部”查看本年全部进货记录，或调整日期范围。'
                  : '前往“商品明细”新增商品或导入 Excel 后，这里会自动按天统计。'}
            </p>
            {invalidRange ? (
              <button type="button" className="text-button" onClick={swapRange}>对调起止日期</button>
            ) : hasRangeFilter ? (
              <button type="button" className="text-button" onClick={showAllRecords}>查看全部记录</button>
            ) : (
              <button type="button" className="text-button" onClick={onManageProducts}>前往商品明细</button>
            )}
          </div>
        )}
      </section>

      <section className="panel dashboard-detail-panel purchase-table-panel" aria-label="每日进货明细">
        <div className="dashboard-panel-header purchase-panel-header">
          <div className="purchase-chart-title-wrap">
            <h2>
              <span className="dashboard-group-icon purchase-table-icon"><CalendarDays size={16} /></span>
              每日进货明细
            </h2>
            <span className="purchase-table-subtitle">
              {tableRows.length} 天{includeEmptyDays && !summary.emptyFillCapped && summary.emptyDaysInSpan > 0 ? `（含 ${summary.emptyDaysInSpan} 天无进货，连续空日已折叠）` : ''} · 共 {summary.totalCount} 件
            </span>
          </div>
          <div className="purchase-table-controls">
            {activeDateList.length > 0 && (
              <button type="button" className="text-button" onClick={toggleExpandAll}>
                {allExpanded ? '全部收起' : '全部展开'}
              </button>
            )}
            <select
              className="sort-select purchase-sort-select"
              aria-label="每日明细排序"
              value={sortMode}
              onChange={event => setSortMode(event.target.value as PurchaseSortMode)}
            >
              <option value="date-desc">最新日期</option>
              <option value="date-asc">最早日期</option>
              <option value="net-desc">净成本从高到低</option>
              <option value="purchase-desc">原进价从高到低</option>
              <option value="count-desc">件数从多到少</option>
            </select>
          </div>
        </div>

        {groupedTableItems.length > 0 ? (
          <div className="table-scroll purchase-table-scroll">
            <table className="products-table purchase-daily-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="number-cell">进货件数</th>
                  <th className="number-cell">原进价（元）</th>
                  <th className="number-cell">返利（元）</th>
                  <th className="number-cell">净成本（元）</th>
                  <th>占阶段（{metricLabel}）</th>
                  <th className="actions-cell purchase-action-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {groupedTableItems.map(item => {
                  if (item.kind === 'day') return renderDayRow(item.row);
                  const groupExpanded = expandedEmptyGroups.has(item.key);
                  const groupLabel = item.contiguous
                    ? `${item.startDate} ~ ${item.endDate} · 连续 ${item.rows.length} 天无进货`
                    : `其余 ${item.rows.length} 天无进货（${item.startDate} ~ ${item.endDate}）`;

                  return (
                    <Fragment key={item.key}>
                      <tr
                        data-empty-group={item.key}
                        className={`purchase-empty-group-row ${groupExpanded ? 'is-expanded' : ''}`}
                        onClick={() => toggleEmptyGroup(item.key)}
                      >
                        <td colSpan={7}>
                          <div className="purchase-empty-group-inner">
                            <button
                              type="button"
                              className="purchase-expand-btn"
                              aria-label={`${groupExpanded ? '收起' : '展开'} ${groupLabel}`}
                              aria-expanded={groupExpanded}
                              onClick={event => { event.stopPropagation(); toggleEmptyGroup(item.key); }}
                            >
                              {groupExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                            <span className="purchase-empty-group-text">{groupLabel}</span>
                            <span className="purchase-empty-group-action">{groupExpanded ? '收起空日期' : '展开逐日'}</span>
                          </div>
                        </td>
                      </tr>
                      {groupExpanded && item.rows.map(emptyRow => renderDayRow(emptyRow, true))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="list-empty purchase-table-empty">
            <span className="empty-icon"><CalendarDays size={24} strokeWidth={1.5} /></span>
            <h3>{invalidRange ? '日期范围无效' : products.length ? '暂无匹配的每日记录' : '还没有商品进货记录'}</h3>
            <p>{invalidRange ? '调整起止日期后即可查看每日明细。' : products.length ? '可查看全部记录或开启“包含无进货日期”。' : '新增商品后将按添加时间自动生成每日汇总。'}</p>
            {hasRangeFilter && !invalidRange && (
              <button type="button" className="text-button" onClick={showAllRecords}>查看全部记录</button>
            )}
          </div>
        )}

        <div className="table-footer purchase-table-footer">
          <span>
            金额单位：元<span className="footer-divider">·</span>
            点击有进货日期可展开当天商品
          </span>
          <span className="table-footer-summary">
            阶段合计 <strong>{summary.totalCount} 件</strong>
            <span className="footer-divider">·</span>
            原进价 <strong>¥ {amount(summary.purchaseCents)}</strong>
            <span className="footer-divider">·</span>
            返利 <strong>¥ {amount(summary.rebateCents)}</strong>
            <span className="footer-divider">·</span>
            净成本 <strong>¥ {amount(summary.netCostCents)}</strong>
          </span>
        </div>
      </section>

      <div className="dashboard-statistics-note purchase-statistics-note">
        <span className="dashboard-note-title"><Info size={14} />口径说明</span>
        <span>按商品“添加时间”归集（跟随当前 {ledgerYear} 年账单）</span>
        <span>净成本 = 进价 − 返利（未售返利待补暂按 0 计并提示；历史已售缺返利暂不计入净成本）</span>
        <span>查验退回原渠道并移除的商品不计入进货统计</span>
      </div>
    </div>
  );
}
