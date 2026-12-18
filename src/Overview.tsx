import { ArrowUpRight, CalendarDays, CircleAlert } from 'lucide-react';
import Dashboard, { type DashboardSummary } from './Dashboard';
import { formatMoney, formatRate, rateFormatter } from './LedgerTypes';
import './overview.css';

export type OverviewData = { summary: DashboardSummary; years: { year: number; summary: DashboardSummary }[] };
type MetricKey = 'sales' | 'salesProfit' | 'extraIncome' | 'unexpectedLoss' | 'totalProfit';
const columns: { key: MetricKey; label: string }[] = [
  { key: 'sales', label: '销售总额' },
  { key: 'salesProfit', label: '销售利润' },
  { key: 'extraIncome', label: '额外收入' },
  { key: 'unexpectedLoss', label: '意外损失' },
  { key: 'totalProfit', label: '总利润' },
];

export default function Overview({ data, locked, onYear, onAnnual }: { data: OverviewData; locked: boolean; onYear: (year: number) => void; onAnnual: () => void }) {
  return <Dashboard summary={data.summary} scope="all" yearCount={data.years.length} navigate={() => onAnnual()}>
    <section className="panel overview-years-panel" aria-label="各年份汇总">
      <div className="overview-years-heading"><div><h2><CalendarDays size={18} />各年份汇总</h2><p>查看各年度经营情况，点击“查看”进入对应年度。</p></div><span>{data.years.length} 个年份 · 金额单位：元</span></div>
      <div className="overview-table-scroll"><table className="overview-years-table"><thead><tr><th>年份</th><th className="number-cell">商品数量</th>{columns.map(column => <th className="number-cell" key={column.key}>{column.label}</th>)}<th className="number-cell">资金回报率</th><th className="number-cell">销售净利率</th><th className="overview-action-cell">操作</th></tr></thead><tbody>{data.years.map(({ year, summary }) => {
        const hasExtra = summary.metrics.extraIncome.cents > 0 || summary.metrics.unexpectedLoss.cents > 0;
        const { salesRoi, totalRoi, salesMargin } = summary.rates;
        return <tr key={year} data-year={year}>
          <td className="overview-year-cell"><strong>{year} 年</strong>{summary.counts.total === 0 && summary.entryCounts.extraIncome === 0 && summary.entryCounts.unexpectedLoss === 0 && <span>空账单</span>}</td>
          <td className="number-cell"><strong>{summary.counts.total} 件</strong><span className="overview-cell-note">已售 {summary.counts.sold} · 未售 {summary.counts.unsold}</span></td>
          {columns.map(column => { const metric = summary.metrics[column.key]; return <td key={column.key} className={`number-cell ${metric.cents < 0 ? 'negative' : ''} ${column.key === 'totalProfit' ? 'overview-profit-cell' : ''}`}><strong>{formatMoney(metric.cents)}</strong>{metric.missingCount > 0 && <span className="overview-cell-note overview-cell-missing" title={`${metric.missingCount} 件金额待补，当前显示已填合计`}><CircleAlert size={11} />已填合计 · {metric.missingCount} 件待补</span>}</td>; })}
          <td className={`number-cell ${salesRoi.value !== null && salesRoi.value < 0 ? 'negative' : ''}`}>
            <strong>{formatRate(salesRoi.value)}</strong>
            <span className="overview-cell-note">{hasExtra && totalRoi.value !== null ? `综合 ${rateFormatter.format(totalRoi.value)}` : salesRoi.eligibleCount ? `参与 ${salesRoi.eligibleCount} 件` : '暂无可计算商品'}</span>
          </td>
          <td className={`number-cell ${salesMargin.value !== null && salesMargin.value < 0 ? 'negative' : ''}`}>
            <strong>{formatRate(salesMargin.value)}</strong>
            <span className="overview-cell-note">{salesMargin.excludedCount > 0 ? `${salesMargin.excludedCount} 件待补` : salesMargin.eligibleCount ? `参与 ${salesMargin.eligibleCount} 件` : '暂无可计算商品'}</span>
          </td>
          <td className="overview-action-cell"><button className="text-button" aria-label={`查看${year}年年度概览`} disabled={locked} onClick={() => onYear(year)}>查看<ArrowUpRight size={13} /></button></td>
        </tr>;
      })}</tbody></table></div>
      <div className="overview-years-footer">累计资金回报率（ROI）与销售净利率按全部年份金额完整的已售商品先求和再相除（金额加权），不直接平均各年百分比。</div>
    </section>
  </Dashboard>;
}
