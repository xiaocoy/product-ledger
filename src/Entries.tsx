import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, Check, CircleAlert, Coins, Copy, LoaderCircle, Pencil, Plus, Search, Trash2, TrendingDown, X } from 'lucide-react';
import Modal from './Modal';
import {
  assertValidIsoDate,
  defaultDateForYear,
  formatMoney,
  parseRequiredCents,
  salePlatformLabel,
  type HistoricalSource,
  type SalePlatform,
} from './LedgerTypes';

export type Entry = { id: number; date: string | null; title: string; amountCents: number; note: string; createdAt: string; updatedAt: string; ledgerYear?: number; source?: HistoricalSource | null };
export type EntryKind = 'extra-income' | 'unexpected-loss';
export type EntryInput = Pick<Entry, 'date' | 'title' | 'amountCents' | 'note'>;
export type LinkedProduct = { id: number; number: number; brand: string; style: string; sku: string; size: string; salePlatform?: SalePlatform | null };

type CombinedEntry = Entry & { kind: EntryKind };
type EntryDraft = { kind: EntryKind; date: string; title: string; amount: string; note: string };
type KindFilter = 'all' | EntryKind;
type EntrySort = 'date-desc' | 'date-asc' | 'amount-desc' | 'amount-asc';

type PageProps = {
  ledgerYear: number;
  incomeEntries: Entry[];
  lossEntries: Entry[];
  products: LinkedProduct[];
  initialFilter?: KindFilter;
  loading: boolean;
  onSave: (kind: EntryKind, entry: Entry | null, input: EntryInput) => Promise<void>;
  onDelete: (kind: EntryKind, entry: Entry) => Promise<void>;
  onDialogChange: (open: boolean) => void;
};

const QUICK_TITLES: Record<EntryKind, readonly string[]> = {
  'extra-income': ['服务费返还', '平台补偿', '退货补贴', '活动返现', '其他收入'],
  'unexpected-loss': ['包材鞋盒', '退货运费', '换货取回', '瑕疵扣款', '快递丢件'],
};

const ROW_PAGE_SIZE = 200;
const formatAmount = formatMoney;
const formatSigned = (cents: number) => `${cents > 0 ? '+' : cents < 0 ? '-' : ''}¥ ${formatAmount(Math.abs(cents))}`;
const parsePositiveAmount = (value: string) => parseRequiredCents(value, '金额', { positive: true });

function EntryForm({
  entry,
  defaultKind,
  entryNumber,
  ledgerYear,
  products,
  onClose,
  onSave,
}: {
  entry: CombinedEntry | null;
  defaultKind: EntryKind;
  entryNumber?: number;
  ledgerYear: number;
  products: LinkedProduct[];
  onClose: () => void;
  onSave: PageProps['onSave'];
}) {
  const [draft, setDraft] = useState<EntryDraft>(() => entry
    ? { kind: entry.kind, date: entry.date ?? '', title: entry.title, amount: (entry.amountCents / 100).toFixed(2), note: entry.note }
    : { kind: defaultKind, date: defaultDateForYear(ledgerYear), title: '', amount: '', note: '' });
  const [linkedProductId, setLinkedProductId] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const titleInput = useRef<HTMLInputElement>(null);

  const visibleLinkedProducts = useMemo(() => {
    const normalized = productQuery.trim().toLocaleLowerCase();
    if (!normalized) return products;
    return products.filter(product =>
      String(product.id) === linkedProductId
      || [String(product.number), product.brand, product.style, product.sku, product.size, salePlatformLabel(product.salePlatform)]
        .some(part => part.toLocaleLowerCase().includes(normalized)));
  }, [products, productQuery, linkedProductId]);

  const isIncome = draft.kind === 'extra-income';
  const subject = isIncome ? '收入' : '损失';
  const update = <K extends keyof EntryDraft>(field: K, value: EntryDraft[K]) => { setDraft(current => ({ ...current, [field]: value })); setError(''); };

  const attachProduct = (idText: string) => {
    setLinkedProductId(idText);
    if (!idText) return;
    const item = products.find(product => String(product.id) === idText);
    if (!item) return;
    const tag = [item.sku ? `货号：${item.sku}` : '', item.brand || item.style ? `${item.brand} ${item.style}`.trim() : '', item.size ? `尺码：${item.size}` : ''].filter(Boolean).join('；');
    setDraft(current => {
      if (!tag || current.note.includes(tag)) return current;
      return { ...current, note: current.note.trim() ? `${current.note.trim()}；${tag}` : tag };
    });
    setError('');
  };

  const save = async (continueAdding: boolean) => {
    setError('');
    try {
      if (!draft.title.trim()) throw new Error(`请填写${subject}事项。`);
      if (!draft.date && !entry?.source) throw new Error('请选择真实发生日期。');
      if (draft.date) assertValidIsoDate(draft.date, '日期');
      const amountCents = parsePositiveAmount(draft.amount);
      setSaving(true);
      await onSave(draft.kind, entry, { date: draft.date || null, title: draft.title.trim(), amountCents, note: draft.note.trim() });
      if (!entry && continueAdding) {
        setDraft(current => ({ ...current, title: '', amount: '', note: '' }));
        setLinkedProductId('');
        setProductQuery('');
        setSaving(false);
        window.setTimeout(() => titleInput.current?.focus(), 0);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
      setSaving(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await save(false);
  };

  return <Modal title={entry ? `编辑${subject}` : '新增收支'} description={`${ledgerYear} 年账单${entry ? ` · ${subject}记录 #${entryNumber ?? entry.id}` : ' · 记录商品销售以外的额外收入或意外损失'}`} onClose={() => { if (!saving) onClose(); }}>
    <form noValidate onSubmit={submit}>
      <div className="modal-body">
        {entry ? (
          <div className="entry-kind-readonly">
            <span>收支类型</span>
            <span className={`entry-kind-badge ${isIncome ? 'income' : 'loss'}`}>{isIncome ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}{isIncome ? '额外收入（计入总利润）' : '意外损失（从总利润扣除）'}</span>
          </div>
        ) : (
          <div className="entry-kind-switch" role="radiogroup" aria-label="收支类型">
            <button type="button" role="radio" aria-checked={isIncome} className={`entry-kind-option income ${isIncome ? 'active' : ''}`} disabled={saving} onClick={() => update('kind', 'extra-income')}>
              <ArrowUpRight size={16} />
              <span><strong>额外收入</strong><small>计入总利润</small></span>
            </button>
            <button type="button" role="radio" aria-checked={!isIncome} className={`entry-kind-option loss ${!isIncome ? 'active' : ''}`} disabled={saving} onClick={() => { update('kind', 'unexpected-loss'); setLinkedProductId(''); setProductQuery(''); }}>
              <ArrowDownRight size={16} />
              <span><strong>意外损失</strong><small>从总利润扣除</small></span>
            </button>
          </div>
        )}

        <div className="form-grid">
          <label className="form-field"><span>日期 {!entry?.source && <em>*</em>}</span><input type="date" aria-label={`${subject}日期`} value={draft.date} onChange={event => update('date', event.target.value)} disabled={saving} required={!entry?.source} /></label>
          <label className="form-field"><span>金额 <em>*</em><span className="field-unit">元</span></span><div className="amount-input"><span>¥</span><input aria-label={`${subject}金额`} inputMode="decimal" value={draft.amount} onChange={event => update('amount', event.target.value)} placeholder="例如：100.00" disabled={saving} required /></div></label>
          <div className="form-field full-width">
            <label className="form-field"><span>{subject}事项 <em>*</em></span><input ref={titleInput} aria-label={`${subject}事项`} maxLength={200} value={draft.title} onChange={event => update('title', event.target.value)} placeholder={`记录这笔${subject}的事项`} disabled={saving} required /></label>
            <div className="quick-chips" aria-label={`常用${subject}事项`}>
              <span>快捷填入：</span>
              {QUICK_TITLES[draft.kind].map(label => (
                <button type="button" key={label} className={`quick-chip ${draft.title === label ? 'active' : ''}`} disabled={saving} onClick={() => update('title', label)}>{label}</button>
              ))}
            </div>
          </div>
          {isIncome && products.length > 0 && (
            <div className="form-field full-width">
              <label className="form-field">
                <span>关联已售商品<span className="field-unit">选填 · 仅列已出售商品，自动写入备注</span></span>
                {products.length > 8 && (
                  <input
                    className="entry-product-search"
                    aria-label="筛选关联商品"
                    value={productQuery}
                    disabled={saving}
                    onChange={event => setProductQuery(event.target.value)}
                    placeholder={`快速筛选 ${products.length} 件已售商品（序号 / 品牌 / 款式 / 货号 / 尺码）`}
                  />
                )}
                <select aria-label="关联商品" value={linkedProductId} disabled={saving} onChange={event => attachProduct(event.target.value)}>
                  <option value="">不关联具体商品</option>
                  {visibleLinkedProducts.map(product => (
                    <option key={product.id} value={String(product.id)}>
                      #{product.number} · {product.brand || '未填品牌'} {product.style || '未填款式'}{product.size ? `（${product.size}）` : ''}{product.sku ? ` · ${product.sku}` : ''}{product.salePlatform ? ` · ${salePlatformLabel(product.salePlatform)}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label className="form-field full-width"><span>备注</span><textarea aria-label={`${subject}备注`} maxLength={2000} value={draft.note} onChange={event => update('note', event.target.value)} placeholder="可不填写" rows={3} disabled={saving} /></label>
        </div>
        <p className="form-hint">金额填写正数（大于 0，最多两位小数），系统按收支类型自动加减总利润。</p>
        {entry?.source && <p className="form-hint">历史原表没有发生日期的暂留空白，可在这里补充；备注金额已作为本笔收支单独记账。</p>}
        {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      </div>
      <div className="modal-footer">
        <button type="button" className="button secondary" onClick={onClose} disabled={saving}>取消</button>
        {!entry && <button type="button" className="button secondary" disabled={saving} onClick={() => void save(true)}><Copy size={15} />保存并继续</button>}
        <button type="submit" className="button primary" disabled={saving}>{saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}{saving ? '正在保存…' : `保存${subject}`}</button>
      </div>
    </form>
  </Modal>;
}

export default function EntryPage({ ledgerYear, incomeEntries, lossEntries, products, initialFilter = 'all', loading, onSave, onDelete, onDialogChange }: PageProps) {
  const [kindFilter, setKindFilter] = useState<KindFilter>(initialFilter);
  const [monthFilter, setMonthFilter] = useState('all');
  const [sort, setSort] = useState<EntrySort>('date-desc');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [visibleLimit, setVisibleLimit] = useState(ROW_PAGE_SIZE);
  const [formState, setFormState] = useState<{ entry: CombinedEntry | null; defaultKind: EntryKind } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CombinedEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => { setKindFilter(initialFilter); }, [initialFilter]);
  useEffect(() => { onDialogChange(formState !== null || deleteTarget !== null); return () => onDialogChange(false); }, [formState, deleteTarget, onDialogChange]);

  const combined = useMemo<CombinedEntry[]>(() => [
    ...incomeEntries.map(entry => ({ ...entry, kind: 'extra-income' as const })),
    ...lossEntries.map(entry => ({ ...entry, kind: 'unexpected-loss' as const })),
  ], [incomeEntries, lossEntries]);

  const months = useMemo(() => {
    const set = new Set<string>();
    let hasUnknown = false;
    for (const entry of combined) {
      if (entry.date) set.add(entry.date.slice(0, 7));
      else hasUnknown = true;
    }
    return { list: [...set].sort((a, b) => b.localeCompare(a)), hasUnknown };
  }, [combined]);

  useEffect(() => {
    if (monthFilter !== 'all' && monthFilter !== 'unknown' && !months.list.includes(monthFilter)) setMonthFilter('all');
    if (monthFilter === 'unknown' && !months.hasUnknown) setMonthFilter('all');
  }, [monthFilter, months]);

  const sortedAll = useMemo(() => {
    return [...combined].sort((a, b) => {
      if (sort === 'date-desc' || sort === 'date-asc') {
        if (!a.date && !b.date) return b.id - a.id || a.kind.localeCompare(b.kind);
        if (!a.date) return 1;
        if (!b.date) return -1;
        const cmp = sort === 'date-desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
        if (cmp !== 0) return cmp;
        return b.createdAt.localeCompare(a.createdAt) || b.id - a.id || a.kind.localeCompare(b.kind);
      }
      const diff = sort === 'amount-desc' ? b.amountCents - a.amountCents : a.amountCents - b.amountCents;
      if (diff !== 0) return diff;
      return (b.date || '').localeCompare(a.date || '') || b.id - a.id;
    });
  }, [combined, sort]);

  const filtered = useMemo(() => {
    const text = deferredQuery.trim().toLocaleLowerCase();
    return sortedAll.filter(entry => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (monthFilter === 'unknown' && entry.date !== null) return false;
      if (monthFilter !== 'all' && monthFilter !== 'unknown' && !entry.date?.startsWith(monthFilter)) return false;
      if (text && ![entry.title, entry.note, entry.date || ''].some(value => value.toLocaleLowerCase().includes(text))) return false;
      return true;
    });
  }, [sortedAll, kindFilter, monthFilter, deferredQuery]);

  useEffect(() => { setVisibleLimit(ROW_PAGE_SIZE); }, [deferredQuery, kindFilter, monthFilter, sort]);
  const visibleEntries = useMemo(
    () => (filtered.length > visibleLimit ? filtered.slice(0, visibleLimit) : filtered),
    [filtered, visibleLimit],
  );
  const remainingCount = filtered.length - visibleEntries.length;

  const incomeTotalCents = incomeEntries.reduce((sum, entry) => sum + entry.amountCents, 0);
  const lossTotalCents = lossEntries.reduce((sum, entry) => sum + entry.amountCents, 0);
  const netImpactCents = incomeTotalCents - lossTotalCents;

  const filteredTotals = useMemo(() => {
    let income = 0, loss = 0;
    for (const entry of filtered) {
      if (entry.kind === 'extra-income') income += entry.amountCents;
      else loss += entry.amountCents;
    }
    return { income, loss, net: income - loss };
  }, [filtered]);

  const hasFilter = Boolean(query.trim() || kindFilter !== 'all' || monthFilter !== 'all');
  const openCreate = (kind: EntryKind = kindFilter === 'unexpected-loss' ? 'unexpected-loss' : 'extra-income') => {
    setFormState({ entry: null, defaultKind: kind });
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true); setDeleteError('');
    try { await onDelete(deleteTarget.kind, deleteTarget); setDeleteTarget(null); }
    catch (err) { setDeleteError(err instanceof Error ? err.message : '删除失败，请重试。'); }
    finally { setDeleting(false); }
  };

  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">收支流水</div>
        <h1>额外收支</h1>
        <p>统一管理商品销售以外的额外收入与意外损失，默认按发生日期从新到旧排列。</p>
      </div>
      <button className="button primary entry-add-button" onClick={() => openCreate()} disabled={deleting}><Plus size={17} />新增收支</button>
    </div>

    <div className="entry-overview-grid" aria-label="额外收支汇总">
      <div className="entry-stat-card income">
        <span className="metric-icon green"><Coins size={18} strokeWidth={1.7} /></span>
        <div className="entry-stat-body"><span>额外收入（{incomeEntries.length} 笔）</span><strong className="positive">+¥ {formatAmount(incomeTotalCents)}</strong></div>
      </div>
      <div className="entry-stat-card loss">
        <span className="metric-icon orange"><TrendingDown size={18} strokeWidth={1.7} /></span>
        <div className="entry-stat-body"><span>意外损失（{lossEntries.length} 笔）</span><strong className={lossTotalCents > 0 ? 'negative' : ''}>{lossTotalCents > 0 ? `-¥ ${formatAmount(lossTotalCents)}` : '¥ 0.00'}</strong></div>
      </div>
      <div className="entry-stat-card net">
        <span className="metric-icon slate"><ArrowLeftRight size={18} strokeWidth={1.7} /></span>
        <div className="entry-stat-body"><span>净影响（共 {combined.length} 笔）</span><strong className={netImpactCents < 0 ? 'negative' : netImpactCents > 0 ? 'positive' : ''}>{formatSigned(netImpactCents)}</strong></div>
      </div>
    </div>

    <section className="panel entries-panel" aria-label="额外收支列表">
      <div className="table-toolbar entries-toolbar">
        <div className="search-input">
          <Search size={17} />
          <input aria-label="搜索额外收支" placeholder="搜索事项、货号或备注" value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button aria-label="清空额外收支搜索" onClick={() => setQuery('')}><X size={14} /></button>}
        </div>
        <div className="segmented-control" role="group" aria-label="筛选收支类型">
          {([['all', `全部 ${combined.length}`], ['extra-income', `收入 ${incomeEntries.length}`], ['unexpected-loss', `损失 ${lossEntries.length}`]] as const).map(([key, label]) => (
            <button key={key} type="button" className={kindFilter === key ? 'active' : ''} aria-pressed={kindFilter === key} onClick={() => setKindFilter(key)}>{label}</button>
          ))}
        </div>
        {(months.list.length > 0 || months.hasUnknown) && (
          <select className="filter-select entry-month-select" aria-label="筛选月份" value={monthFilter} onChange={event => setMonthFilter(event.target.value)}>
            <option value="all">全部月份</option>
            {months.list.map(month => <option key={month} value={month}>{month}</option>)}
            {months.hasUnknown && <option value="unknown">日期待补</option>}
          </select>
        )}
        <select className="sort-select" aria-label="收支排序方式" value={sort} onChange={event => setSort(event.target.value as EntrySort)}>
          <option value="date-desc">最新日期</option>
          <option value="date-asc">最早日期</option>
          <option value="amount-desc">金额从高到低</option>
          <option value="amount-asc">金额从低到高</option>
        </select>
        <span className="table-count">{hasFilter ? <>{filtered.length} / {combined.length}</> : combined.length}<span>笔记录</span>{loading && <LoaderCircle size={13} className="spin" />}</span>
      </div>

      <div className="table-scroll">
        <table className="products-table entries-table">
          <thead>
            <tr><th>序号</th><th>日期</th><th>类型</th><th>收支事项</th><th className="number-cell">金额（元）</th><th>备注</th><th className="actions-cell">操作</th></tr>
          </thead>
          <tbody>
            {visibleEntries.map((entry, index) => {
              const isIncome = entry.kind === 'extra-income';
              const subject = isIncome ? '收入' : '损失';
              return <tr key={`${entry.kind}:${entry.id}`}>
                <td className="id-cell">{index + 1}</td>
                <td className="entry-date">{entry.date || <span className="empty-value" title="原表没有发生日期，可编辑补充">— 待补</span>}</td>
                <td><span className={`entry-kind-badge ${isIncome ? 'income' : 'loss'}`}>{isIncome ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}{subject}</span></td>
                <td className="entry-title">{entry.title}</td>
                <td className={`number-cell entry-amount ${isIncome ? 'positive' : 'negative'}`}>{isIncome ? '+' : '-'}{formatAmount(entry.amountCents)}</td>
                <td className="entry-note">{entry.note || <span className="empty-value">—</span>}</td>
                <td className="actions-cell">
                  <button className="row-action" aria-label={`编辑${subject} ${entry.id}`} title="编辑" onClick={() => setFormState({ entry, defaultKind: entry.kind })} disabled={deleting}><Pencil size={15} /></button>
                  <button className="row-action row-delete" aria-label={`删除${subject} ${entry.id}`} title="删除" onClick={() => { setDeleteTarget(entry); setDeleteError(''); }} disabled={deleting}><Trash2 size={15} /></button>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
        {remainingCount > 0 && (
          <div className="load-more-bar">
            <span>已显示 {visibleEntries.length} / {filtered.length} 笔记录（剩余 {remainingCount} 笔）</span>
            <button type="button" className="text-button" onClick={() => setVisibleLimit(current => current + ROW_PAGE_SIZE)}>
              加载更多 {Math.min(ROW_PAGE_SIZE, remainingCount)} 笔
            </button>
            <button type="button" className="text-button" onClick={() => setVisibleLimit(filtered.length)}>
              显示全部
            </button>
          </div>
        )}
      </div>

      {!filtered.length && (
        <div className="list-empty">
          <span className="empty-icon"><ArrowLeftRight size={27} strokeWidth={1.5} /></span>
          <h3>{combined.length ? '没有找到匹配的收支记录' : '还没有额外收支记录'}</h3>
          <p>{combined.length ? '试试切换收支类型、月份或清空搜索条件。' : '点击“新增收支”，记录平台补偿、包材或退换货费用。'}</p>
          {hasFilter && <button className="text-button" onClick={() => { setQuery(''); setKindFilter('all'); setMonthFilter('all'); }}>清空筛选条件</button>}
        </div>
      )}

      <div className="table-footer">
        <span>金额单位：元 <span className="footer-divider">·</span> 收入计入总利润，损失从总利润扣除</span>
        {hasFilter
          ? <span>筛选结果：{filtered.length} 笔 · 收入 ¥ {formatAmount(filteredTotals.income)} · 损失 ¥ {formatAmount(filteredTotals.loss)} · 净影响 {formatSigned(filteredTotals.net)}</span>
          : <span>共 {combined.length} 笔 · 净影响 {formatSigned(netImpactCents)}</span>}
      </div>
    </section>

    {formState !== null && (() => {
      const matchedIndex = formState.entry
        ? filtered.findIndex(item => item.kind === formState.entry?.kind && item.id === formState.entry?.id)
        : -1;
      return (
        <EntryForm
          entry={formState.entry}
          defaultKind={formState.defaultKind}
          entryNumber={matchedIndex >= 0 ? matchedIndex + 1 : undefined}
          ledgerYear={ledgerYear}
          products={products}
          onClose={() => setFormState(null)}
          onSave={onSave}
        />
      );
    })()}

    {deleteTarget && (
      <Modal title={`删除这笔${deleteTarget.kind === 'extra-income' ? '收入' : '损失'}？`} description={`删除后，该记录将从${deleteTarget.kind === 'extra-income' ? '额外收入' : '意外损失'}和账单总利润中移除。`} onClose={() => { if (!deleting) setDeleteTarget(null); }}>
        <div className="modal-body">
          <div className="delete-summary">
            <span className="delete-icon"><Trash2 size={22} /></span>
            <div>
              <strong>{deleteTarget.title}</strong>
              <p>{deleteTarget.kind === 'extra-income' ? '额外收入' : '意外损失'} · {deleteTarget.date || '日期待补'} · {deleteTarget.kind === 'extra-income' ? '+' : '-'}¥ {formatAmount(deleteTarget.amountCents)}</p>
            </div>
          </div>
          {deleteError && <div className="form-error" role="alert"><CircleAlert size={16} />{deleteError}</div>}
        </div>
        <div className="modal-footer">
          <button className="button secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>取消</button>
          <button className="button danger" aria-label={`确认删除${deleteTarget.kind === 'extra-income' ? '收入' : '损失'}`} disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? <LoaderCircle size={16} className="spin" /> : <Trash2 size={16} />}{deleting ? '正在删除…' : '确认删除'}</button>
        </div>
      </Modal>
    )}
  </>;
}
