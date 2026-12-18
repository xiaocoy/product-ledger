import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { init, use, type ECharts } from 'echarts/core';
import { PieChart } from 'echarts/charts';
import { GraphicComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';
import { ArrowUpRight, CalendarDays, CircleAlert, Clock3, Info, Package, ReceiptText, Sparkles } from 'lucide-react';
import {
  CHART_FONT_FAMILY,
  currentShanghaiYear,
  formatMoney,
  formatRate,
  valueSizeClass,
} from './LedgerTypes';
import './dashboard.css';

type Metric = { cents: number; missingCount: number };
type NetCostMetric = Metric & { purchaseCents: number; rebateCents: number };
type InventoryMetric = NetCostMetric & { rebateMissingCount: number };
type CashflowMetric = Metric & { rebateMissingCount: number };
export type WeightedRate = { value: number | null; eligibleCount: number; excludedCount: number; numeratorCents: number; denominatorCents: number };

export type DashboardSummary = {
  counts: { total: number; sold: number; unsold: number };
  metrics: {
    purchase: Metric;
    rebate: Metric;
    sales: Metric;
    shipping: Metric;
    profit: Metric;
    salesProfit: Metric;
    soldNetCost: NetCostMetric;
    inventory: InventoryMetric;
    netPurchase: CashflowMetric;
    extraIncome: Metric;
    unexpectedLoss: Metric;
    totalProfit: Metric;
    netInflow: Metric;
    netCashflow: CashflowMetric;
  };
  entryCounts: { extraIncome: number; unexpectedLoss: number };
  soldBreakdown: { purchaseCents: number; rebateCents: number; netCostCents: number; saleCents: number; shippingCents: number; profitCents: number };
  rates: {
    salesRoi: WeightedRate;
    totalRoi: WeightedRate;
    salesMargin: WeightedRate;
    sellThroughRate: number | null;
    inventoryCapitalRatio: number | null;
    shippingRatio: number | null;
  };
};

use([PieChart, GraphicComponent, TooltipComponent, CanvasRenderer]);
const amount = formatMoney;
const rateText = formatRate;
const ratioText = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const sizeClass = valueSizeClass;

function Chart({ option, label }: { option: EChartsOption; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<ECharts | null>(null);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const instance = init(container);
    instanceRef.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      instance.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    instanceRef.current?.setOption(option, true);
  }, [option]);

  return <div className="chart" role="img" aria-label={label} ref={ref} />;
}

function MoneyValue({ cents, emphasizePositive = false }: { cents: number; emphasizePositive?: boolean }) {
  const formatted = amount(cents);
  return <div className={`metric-value ${cents < 0 ? 'negative' : emphasizePositive && cents > 0 ? 'positive' : ''} ${sizeClass(formatted)}`}><span className="currency">¥</span><span>{formatted}</span></div>;
}

function RateValue({ value }: { value: number | null }) {
  const formatted = rateText(value);
  return <div className={`metric-value ${value !== null && value < 0 ? 'negative' : ''} ${sizeClass(formatted)}`}>{formatted}</div>;
}

function MissingInline({ count, text }: { count: number; text?: string }) {
  return <span className="dashboard-missing-inline"><CircleAlert size={12} /><span>{text || `已填合计 · ${count} 件待补`}</span></span>;
}

function InventoryCaption({ inventory, unsoldCount }: { inventory: InventoryMetric; unsoldCount: number }) {
  if (inventory.missingCount > 0 && inventory.rebateMissingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>已填合计 · {inventory.missingCount} 件进价待补，{inventory.rebateMissingCount} 件返利待补</span></div>;
  }
  if (inventory.missingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>已填合计 · {inventory.missingCount} 件进价待补</span></div>;
  }
  if (inventory.rebateMissingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>含 {inventory.rebateMissingCount} 件返利待补（暂按进价计）</span></div>;
  }
  return <div className="metric-caption">{unsoldCount > 0 ? `原进价 ¥${amount(inventory.purchaseCents)} − 返利 ¥${amount(inventory.rebateCents)}` : '当前无未售库存'}</div>;
}

function CashflowCaption({ metric, caption }: { metric: CashflowMetric; caption: string }) {
  if (metric.missingCount > 0 && metric.rebateMissingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>已填合计 · {metric.missingCount} 件待补，{metric.rebateMissingCount} 件返利待补</span></div>;
  }
  if (metric.missingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>已填合计 · {metric.missingCount} 件待补充</span></div>;
  }
  if (metric.rebateMissingCount > 0) {
    return <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>{caption} · 含 {metric.rebateMissingCount} 件返利待补</span></div>;
  }
  return <div className="metric-caption">{caption}</div>;
}

export type BacklogAlert = {
  count: number;
  netCostCents: number;
  days: number;
  onView: () => void;
};

export default function Dashboard({ summary, ledgerYear = currentShanghaiYear(), navigate, backlogAlert = null, scope = 'year', yearCount = 1, children }: { summary: DashboardSummary; ledgerYear?: number; navigate: (page: 'products') => void; backlogAlert?: BacklogAlert | null; scope?: 'year' | 'all'; yearCount?: number; children?: ReactNode }) {
  const { counts, metrics, rates, entryCounts } = summary;
  const extraNetImpact = metrics.extraIncome.cents - metrics.unexpectedLoss.cents;
  const netImpactText = `${extraNetImpact > 0 ? '+' : extraNetImpact < 0 ? '-' : ''}¥${amount(Math.abs(extraNetImpact))}`;

  const quantityOption = useMemo<EChartsOption>(() => ({
    textStyle: { fontFamily: CHART_FONT_FAMILY },
    tooltip: { show: counts.total > 0, trigger: 'item', formatter: '{b}：{c} 件（{d}%）', textStyle: { fontFamily: CHART_FONT_FAMILY } },
    color: ['#059669', '#cbd5e1'],
    series: [{ type: 'pie', radius: ['64%', '83%'], center: ['50%', '50%'], label: { show: false }, labelLine: { show: false }, emphasis: { scaleSize: 3 }, data: counts.total ? [{ name: '已出售', value: counts.sold }, { name: '未出售', value: counts.unsold }] : [{ name: '暂无商品', value: 1, itemStyle: { color: '#eef2f6' } }] }],
    graphic: [
      { type: 'text', left: 'center', top: '38%', style: { text: '商品总数', fill: '#64748b', fontSize: 14, fontFamily: 'Microsoft YaHei' } },
      { type: 'text', left: 'center', top: '49%', style: { text: String(counts.total), fill: '#172b47', fontSize: 32, fontWeight: 600, fontFamily: 'Times New Roman' } },
    ],
  }), [counts.total, counts.sold, counts.unsold]);

  return <div className="dashboard-view">
    <div className="page-heading dashboard-heading"><div><h1>{scope === 'all' ? '账单总览' : '年度概览'}</h1><p>{scope === 'all' ? `全部 ${yearCount} 个年份累计汇总 · 不受年度选择或明细筛选影响` : `${ledgerYear} 年账单实时汇总 · 商品明细的搜索与筛选不影响此页统计范围`}</p></div><button className="button primary" onClick={() => navigate('products')}>{scope === 'all' ? <CalendarDays size={17} /> : <Package size={17} />}{scope === 'all' ? '年度概览' : '管理商品'}<ArrowUpRight size={16} /></button></div>

    {scope === 'year' && backlogAlert && backlogAlert.count > 0 && (
      <div className="dashboard-backlog-alert" role="status" aria-label="库存积压提醒">
        <div className="dashboard-backlog-text">
          <Clock3 size={16} />
          <span>
            有 <strong>{backlogAlert.count}</strong> 件未售商品在库超过 <strong>{backlogAlert.days}</strong> 天
            {backlogAlert.netCostCents > 0 && <>（压货净成本 <strong>¥{amount(backlogAlert.netCostCents)}</strong>）</>}
          </span>
        </div>
        <button type="button" className="dashboard-backlog-action" onClick={backlogAlert.onView}>
          查看积压商品 <ArrowUpRight size={14} />
        </button>
      </div>
    )}

    <section className="dashboard-primary-grid" aria-label="经营核心指标">
      <article className={`metric-card dashboard-primary-card dashboard-total-card ${metrics.totalProfit.cents < 0 ? 'is-negative' : ''}`} aria-label="总利润">
        <div className="metric-top"><span className="dashboard-total-title"><Sparkles size={16} />总利润</span><span className="dashboard-tag income-tag">含额外收支</span></div>
        <MoneyValue cents={metrics.totalProfit.cents} />
        <div className="dashboard-sub-pill" title="含额外收支的资金回报率 = 总利润 ÷ 已售净成本">
          <span>综合 ROI</span>
          <strong data-metric="total-roi" className={rates.totalRoi.value !== null && rates.totalRoi.value < 0 ? 'negative' : rates.totalRoi.value !== null && rates.totalRoi.value > 0 ? 'positive' : ''}>{rateText(rates.totalRoi.value)}</strong>
        </div>
        {metrics.totalProfit.missingCount > 0
          ? <div className="metric-caption dashboard-missing"><CircleAlert size={12} /><span>已填合计 · {metrics.totalProfit.missingCount} 件待补充</span></div>
          : <div className="metric-caption dashboard-formula">销售利润 + 额外收入 − 意外损失</div>}
      </article>

      <article className="metric-card dashboard-primary-card dashboard-rate-card" aria-label="资金回报率">
        <div className="metric-top"><span>资金回报率</span><span className="dashboard-rate-hint" title="已售总利润 ÷ 已售净成本（进价 − 返利），按金额加权；仅纳入金额完整的已售商品。"><Info size={14} />加权 ROI</span></div>
        <RateValue value={rates.salesRoi.value} />
        <div className="dashboard-sub-pill" title="已售总利润 ÷ 已售总销售额，反映每卖 100 元实际落袋多少">
          <span>销售净利率</span>
          <strong data-metric="sales-margin" className={rates.salesMargin.value !== null && rates.salesMargin.value < 0 ? 'negative' : rates.salesMargin.value !== null && rates.salesMargin.value > 0 ? 'positive' : ''}>{rateText(rates.salesMargin.value)}</strong>
        </div>
        <div className="metric-caption">{rates.salesRoi.eligibleCount ? `利润 ÷ 净成本 · 参与 ${rates.salesRoi.eligibleCount} 件` : '暂无可计算商品'}</div>
        {rates.salesRoi.excludedCount > 0 && <div className="dashboard-rate-excluded">{rates.salesRoi.excludedCount} 件已售金额待补，未计入比率</div>}
        {rates.salesRoi.eligibleCount > 0 && rates.salesRoi.denominatorCents <= 0 && <div className="dashboard-rate-excluded">已售净成本 ≤ 0，暂不计算回报率</div>}
      </article>

      <article className="metric-card dashboard-primary-card dashboard-stock-card" aria-label="库存净成本">
        <div className="metric-top"><span>库存净成本</span><span className="dashboard-tag stock-tag">在库 {counts.unsold} 件</span></div>
        <MoneyValue cents={metrics.inventory.cents} />
        <div className="dashboard-sub-pill" title="已售件数 ÷ 商品总数">
          <span>售罄率</span>
          <strong data-metric="sell-through-rate" className="sell-through-value">{ratioText(rates.sellThroughRate)}</strong>
          <span className="dashboard-pill-note">{counts.total ? `${counts.sold}/${counts.total} 件` : '暂无'}</span>
        </div>
        <InventoryCaption inventory={metrics.inventory} unsoldCount={counts.unsold} />
      </article>

      <article className={`metric-card dashboard-primary-card dashboard-cashflow-card ${metrics.netCashflow.cents < 0 ? 'is-negative' : ''}`} aria-label="净现金流">
        <div className="metric-top"><span>净现金流</span><span className="dashboard-tag">现金视角</span></div>
        <MoneyValue cents={metrics.netCashflow.cents} emphasizePositive />
        <div className="dashboard-sub-pill" title="库存净成本 ÷ 累计净投入">
          <span>压货占比</span>
          <strong data-metric="inventory-ratio" className="inventory-ratio-value">{ratioText(rates.inventoryCapitalRatio)}</strong>
        </div>
        <CashflowCaption metric={metrics.netCashflow} caption="= 总利润 − 库存净成本" />
      </article>
    </section>

    <div className="dashboard-detail-grid">
      <section className="panel dashboard-detail-panel dashboard-pnl-panel" aria-label="经营损益">
        <div className="dashboard-panel-header">
          <h2><span className="dashboard-group-icon sales-icon"><ReceiptText size={18} /></span>经营损益明细</h2>
          <span className="dashboard-tag sold-tag">已售 {counts.sold} 件</span>
        </div>
        <div className="pnl-statement">
          <article className="pnl-row" aria-label="销售总额">
            <div className="pnl-row-label">
              <span className="pnl-op" aria-hidden="true" />
              <div className="pnl-row-text">
                <span className="pnl-name">销售总额</span>
                <span className="pnl-meta">{metrics.sales.missingCount > 0 ? <MissingInline count={metrics.sales.missingCount} /> : '已出售商品售价合计'}</span>
              </div>
            </div>
            <MoneyValue cents={metrics.sales.cents} />
          </article>

          <article className="pnl-row" aria-label="已售净成本">
            <div className="pnl-row-label">
              <span className="pnl-op">−</span>
              <div className="pnl-row-text">
                <span className="pnl-name">已售净成本</span>
                <span className="pnl-meta">{metrics.soldNetCost.missingCount > 0 ? <MissingInline count={metrics.soldNetCost.missingCount} /> : counts.sold > 0 ? `进价 ¥${amount(metrics.soldNetCost.purchaseCents)} − 返利 ¥${amount(metrics.soldNetCost.rebateCents)}` : '已售进价 − 已售返利'}</span>
              </div>
            </div>
            <MoneyValue cents={metrics.soldNetCost.cents} />
          </article>

          <article className="pnl-row" aria-label="销售运费">
            <div className="pnl-row-label">
              <span className="pnl-op">−</span>
              <div className="pnl-row-text">
                <span className="pnl-name">销售运费</span>
                <span className="pnl-meta">占销售额 <span data-metric="shipping-ratio">{ratioText(rates.shippingRatio)}</span>{metrics.shipping.missingCount > 0 && <> · <MissingInline count={metrics.shipping.missingCount} /></>}</span>
              </div>
            </div>
            <MoneyValue cents={metrics.shipping.cents} />
          </article>

          <article className="pnl-row pnl-subtotal-row" aria-label="销售利润">
            <div className="pnl-row-label">
              <span className="pnl-op">=</span>
              <div className="pnl-row-text">
                <span className="pnl-name">销售利润</span>
                <span className="pnl-meta">{metrics.salesProfit.missingCount > 0 ? <MissingInline count={metrics.salesProfit.missingCount} /> : '仅商品交易盈利'}</span>
              </div>
            </div>
            <MoneyValue cents={metrics.salesProfit.cents} emphasizePositive />
          </article>

          <article className="pnl-row pnl-income-row" aria-label="额外收入">
            <div className="pnl-row-label">
              <span className="pnl-op positive">+</span>
              <div className="pnl-row-text">
                <span className="pnl-name">额外收入</span>
                <span className="pnl-meta">{entryCounts.extraIncome} 笔记录</span>
              </div>
            </div>
            <MoneyValue cents={metrics.extraIncome.cents} />
          </article>

          <article className="pnl-row pnl-loss-row" aria-label="意外损失">
            <div className="pnl-row-label">
              <span className="pnl-op negative">−</span>
              <div className="pnl-row-text">
                <span className="pnl-name">意外损失</span>
                <span className="pnl-meta">{entryCounts.unexpectedLoss} 笔记录</span>
              </div>
            </div>
            <MoneyValue cents={metrics.unexpectedLoss.cents} />
          </article>

          <div className={`pnl-row pnl-total-row ${metrics.totalProfit.cents < 0 ? 'is-negative' : ''}`}>
            <div className="pnl-row-label">
              <span className="pnl-op">=</span>
              <div className="pnl-row-text">
                <span className="pnl-name">最终总利润</span>
                <span className="pnl-meta">额外收支净影响 <strong data-metric="extra-net-impact" className={extraNetImpact < 0 ? 'negative' : extraNetImpact > 0 ? 'positive' : ''}>{netImpactText}</strong></span>
              </div>
            </div>
            <div className={`pnl-total-amount ${metrics.totalProfit.cents < 0 ? 'negative' : 'positive'} ${sizeClass(amount(metrics.totalProfit.cents))}`}><span className="currency">¥</span><span>{amount(metrics.totalProfit.cents)}</span></div>
          </div>
        </div>
      </section>

      <section className="panel dashboard-detail-panel dashboard-structure-panel" aria-label="库存与资金结构">
        <div className="dashboard-panel-header">
          <h2><span className="dashboard-group-icon inventory-icon"><Package size={18} /></span>库存与资金结构</h2>
          <span className="dashboard-tag">共 {counts.total} 件</span>
        </div>

        <div className="dashboard-quantity-layout">
          <Chart option={quantityOption} label={`商品总数 ${counts.total} 件，已出售 ${counts.sold} 件，未出售 ${counts.unsold} 件`} />
          <div className="dashboard-quantity-legend">
            {[{ label: '已出售', value: counts.sold, status: 'sold' }, { label: '未出售', value: counts.unsold, status: 'unsold' }].map(item => (
              <div className="dashboard-legend-item" key={item.status}>
                <span className="dashboard-legend-label"><span className={`dashboard-legend-dot ${item.status}`} />{item.label}</span>
                <strong>{item.value} 件</strong>
                <span className="dashboard-legend-percent">{counts.total ? `${(item.value / counts.total * 100).toFixed(1)}%` : '—'}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="structure-cashflow-section">
          <div className="dashboard-inventory-share">
            <div className="dashboard-share-heading">
              <span>压货资金占比（库存净成本 ÷ 累计净投入）</span>
              <strong>{ratioText(rates.inventoryCapitalRatio)}</strong>
            </div>
            <div className={`dashboard-share-track ${rates.inventoryCapitalRatio === null ? 'is-unavailable' : ''}`} role="progressbar" aria-label="压货资金占比" aria-valuemin={0} aria-valuemax={100} aria-valuenow={rates.inventoryCapitalRatio === null ? undefined : Number((rates.inventoryCapitalRatio * 100).toFixed(1))} aria-valuetext={rates.inventoryCapitalRatio === null ? '金额缺失或累计净投入不为正，暂不可计算' : ratioText(rates.inventoryCapitalRatio)}>
              <span style={{ width: `${rates.inventoryCapitalRatio === null ? 0 : Math.min(100, Math.max(0, rates.inventoryCapitalRatio * 100))}%` }} />
            </div>
          </div>

          <div className="structure-cashflow-rows">
            <article className="structure-cash-row" aria-label="累计净投入">
              <div className="structure-cash-label">
                <span className="pnl-name">累计净投入</span>
                <span className="pnl-meta">{metrics.netPurchase.missingCount > 0 ? <MissingInline count={metrics.netPurchase.missingCount} /> : metrics.netPurchase.rebateMissingCount > 0 ? <MissingInline count={metrics.netPurchase.rebateMissingCount} text={`已售 + 库存净成本 · 含 ${metrics.netPurchase.rebateMissingCount} 件返利待补`} /> : '已售净成本 + 库存净成本'}</span>
              </div>
              <MoneyValue cents={metrics.netPurchase.cents} />
            </article>

            <article className="structure-cash-row" aria-label="累计净回款">
              <div className="structure-cash-label">
                <span className="pnl-name">累计净回款</span>
                <span className="pnl-meta">{metrics.netInflow.missingCount > 0 ? <MissingInline count={metrics.netInflow.missingCount} /> : '销售额 − 运费 + 额外净额'}</span>
              </div>
              <MoneyValue cents={metrics.netInflow.cents} />
            </article>
          </div>

          <div className="dashboard-cashflow-footnote">
            <span>原总进价 ¥{amount(metrics.purchase.cents)}{metrics.purchase.missingCount > 0 ? `（${metrics.purchase.missingCount} 件待补）` : ''}</span>
            <span>原总返利 ¥{amount(metrics.rebate.cents)}{metrics.rebate.missingCount > 0 ? `（${metrics.rebate.missingCount} 件待补）` : ''}</span>
          </div>
        </div>
      </section>
    </div>

    {children}

    <div className="dashboard-statistics-note"><span className="dashboard-note-title"><Info size={15} />口径说明</span><span>净成本 = 进价 − 返利（未售待补返利暂按 0 计并提示）</span><span>利润 = 售价 − 净成本 − 运费（仅已售）</span><span>资金回报率 = Σ已售利润 ÷ Σ已售净成本 · 净现金流 = 总利润 − 库存净成本</span></div>
  </div>;
}
