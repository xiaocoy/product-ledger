import { useRef, useState, type FormEvent } from 'react';
import { Check, CircleAlert, Copy, LoaderCircle, Minus, Plus, Trash2 } from 'lucide-react';
import Modal from './Modal';
import PlatformSwitch from './PlatformSwitch';
import { api, jsonOptions } from './api';
import {
  assertValidIsoDate,
  formatNullableMoney,
  formatSignedRate,
  MAX_TEXT_LENGTH,
  MONEY_META,
  parseOptionalCents,
  todayInShanghai,
  toDraftAmount,
  type Product,
  type SalePlatform,
} from './LedgerTypes';

const MAX_BATCH_CREATE_ROWS = 200;
const MAX_BATCH_CREATE_ITEM_QTY = 500;
const MAX_BATCH_CREATE_TOTAL = 1000;

type ProductDraft = {
  addedDate: string;
  brand: string;
  style: string;
  sku: string;
  size: string;
  purchase: string;
  rebate: string;
  sale: string;
  shipping: string;
};

type SizeQtyRow = {
  key: number;
  size: string;
  quantity: string;
};

const emptyDraft: Omit<ProductDraft, 'addedDate'> = {
  brand: '',
  style: '',
  sku: '',
  size: '',
  purchase: '',
  rebate: '',
  sale: '',
  shipping: '',
};

function parseRowQuantity(raw: string, rowIndex: number): number {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`第 ${rowIndex + 1} 行数量请填写 1 至 ${MAX_BATCH_CREATE_ITEM_QTY} 的整数。`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_BATCH_CREATE_ITEM_QTY) {
    throw new Error(`第 ${rowIndex + 1} 行数量应为 1 至 ${MAX_BATCH_CREATE_ITEM_QTY} 的整数。`);
  }
  return value;
}

export default function ProductForm({
  product,
  template,
  itemNumber,
  ledgerYear,
  commonShippingCents,
  onClose,
  onSaved,
}: {
  product: Product | null;
  template?: Product | null;
  itemNumber?: number;
  ledgerYear: number;
  commonShippingCents: number[];
  onClose: () => void;
  onSaved: (options: { editing: boolean; continueAdding: boolean; createdCount?: number }) => Promise<void>;
}) {
  const [draft, setDraft] = useState<ProductDraft>(() => product
    ? {
        addedDate: product.addedDate || todayInShanghai(),
        brand: product.brand,
        style: product.style,
        sku: product.sku,
        size: product.size,
        purchase: toDraftAmount(product.purchaseCents),
        rebate: toDraftAmount(product.rebateCents),
        sale: toDraftAmount(product.saleCents),
        shipping: toDraftAmount(product.shippingCents),
      }
    : template
      ? { ...emptyDraft, addedDate: todayInShanghai(), brand: template.brand, style: template.style, sku: template.sku }
      : { ...emptyDraft, addedDate: todayInShanghai() });

  const nextRowKey = useRef(2);
  const [sizeRows, setSizeRows] = useState<SizeQtyRow[]>(() => [{ key: 1, size: '', quantity: '1' }]);

  const currentStatus = product?.status ?? 'unsold';
  const [salePlatform, setSalePlatform] = useState<SalePlatform>(() => product?.salePlatform ?? 'dewu');
  const historicalPending = Boolean(product?.source)
    && currentStatus === 'sold'
    && [product?.purchaseCents, product?.rebateCents, product?.saleCents, product?.shippingCents].some(value => value === null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sizeInput = useRef<HTMLInputElement>(null);

  const update = (key: keyof ProductDraft, value: string) => {
    setDraft(current => ({ ...current, [key]: value }));
    setError('');
  };

  const updateSizeRow = (rowKey: number, patch: Partial<Pick<SizeQtyRow, 'size' | 'quantity'>>) => {
    setSizeRows(current => current.map(row => (row.key === rowKey ? { ...row, ...patch } : row)));
    setError('');
  };

  const adjustRowQty = (rowKey: number, delta: number) => {
    setSizeRows(current => current.map(row => {
      if (row.key !== rowKey) return row;
      const parsed = /^\d+$/.test(row.quantity.trim()) ? Number(row.quantity.trim()) : 1;
      const next = Math.min(MAX_BATCH_CREATE_ITEM_QTY, Math.max(1, parsed + delta));
      return { ...row, quantity: String(next) };
    }));
    setError('');
  };

  const addSizeRow = () => {
    if (sizeRows.length >= MAX_BATCH_CREATE_ROWS) return;
    const key = nextRowKey.current++;
    setSizeRows(current => [...current, { key, size: '', quantity: '1' }]);
    setError('');
  };

  const removeSizeRow = (rowKey: number) => {
    setSizeRows(current => (current.length > 1 ? current.filter(row => row.key !== rowKey) : current));
    setError('');
  };

  const createTotalQty = product
    ? 1
    : sizeRows.reduce((sum, row) => {
        const text = row.quantity.trim();
        if (!/^\d+$/.test(text)) return sum;
        const n = Number(text);
        return Number.isSafeInteger(n) && n > 0 ? sum + n : sum;
      }, 0);
  const isBatchCreate = !product && (sizeRows.length > 1 || createTotalQty > 1);

  let preview: number | null = null;
  let previewRoi: number | null = null;
  let batchNetCostTotal: number | null = null;
  try {
    const sale = parseOptionalCents(draft.sale, '售价');
    const purchase = parseOptionalCents(draft.purchase, '进价');
    const rebate = parseOptionalCents(draft.rebate, '返利');
    const shipping = parseOptionalCents(draft.shipping, '运费');
    if (currentStatus === 'sold' && sale !== null && purchase !== null && rebate !== null && shipping !== null) {
      const netCost = purchase - rebate;
      preview = sale - netCost - shipping;
      previewRoi = netCost > 0 ? preview / netCost : null;
    }
    if (isBatchCreate && purchase !== null && createTotalQty > 0) {
      const unitNet = purchase - (rebate ?? 0);
      const total = unitNet * createTotalQty;
      if (Number.isSafeInteger(total)) batchNetCostTotal = total;
    }
  } catch { /* Invalid input is explained on submit. */ }

  const save = async (continueAdding: boolean) => {
    setError('');
    try {
      if (!draft.brand.trim() || !draft.style.trim()) throw new Error('请填写品牌和款式。');
      const addedDate = assertValidIsoDate(draft.addedDate.trim(), '添加时间');
      const purchaseCents = parseOptionalCents(draft.purchase, '进价');
      const rebateCents = parseOptionalCents(draft.rebate, '返利');
      const saleCents = parseOptionalCents(draft.sale, '售价');
      const shippingCents = parseOptionalCents(draft.shipping, '运费');
      if (currentStatus === 'sold' && !historicalPending && [purchaseCents, rebateCents, saleCents, shippingCents].some(value => value === null)) {
        throw new Error('已出售商品请填写进价、返利、售价和运费。没有返利或运费时，请明确填写 0。');
      }

      if (product) {
        setSaving(true);
        await api<{ product: Product }>(
          `/api/products/${product.id}`,
          jsonOptions({
            ledgerYear,
            addedDate,
            brand: draft.brand.trim(),
            style: draft.style.trim(),
            sku: draft.sku.trim(),
            size: draft.size.trim(),
            purchaseCents,
            rebateCents,
            saleCents,
            shippingCents,
            ...(currentStatus === 'sold' ? { salePlatform } : {}),
          }, 'PUT'),
        );
        await onSaved({ editing: true, continueAdding: false, createdCount: 1 });
        return;
      }

      const parsedItems = sizeRows.map((row, index) => ({
        size: row.size.trim(),
        quantity: parseRowQuantity(row.quantity, index),
      }));
      const totalCount = parsedItems.reduce((sum, item) => sum + item.quantity, 0);
      if (totalCount > MAX_BATCH_CREATE_TOTAL) {
        throw new Error(`单次最多批量新增 ${MAX_BATCH_CREATE_TOTAL} 件商品。`);
      }

      setSaving(true);
      let createdCount = 1;
      if (parsedItems.length === 1 && totalCount === 1) {
        await api<{ product: Product }>(
          '/api/products',
          jsonOptions({
            ledgerYear,
            addedDate,
            brand: draft.brand.trim(),
            style: draft.style.trim(),
            sku: draft.sku.trim(),
            size: parsedItems[0].size,
            purchaseCents,
            rebateCents,
            saleCents,
            shippingCents,
          }, 'POST'),
        );
      } else {
        const result = await api<{ createdCount: number; products: Product[] }>(
          '/api/products/batch-create',
          jsonOptions({
            ledgerYear,
            addedDate,
            brand: draft.brand.trim(),
            style: draft.style.trim(),
            sku: draft.sku.trim(),
            purchaseCents,
            rebateCents,
            saleCents,
            shippingCents,
            items: parsedItems,
          }, 'POST'),
        );
        createdCount = result.createdCount;
      }

      await onSaved({ editing: false, continueAdding, createdCount });
      if (continueAdding) {
        setDraft(current => ({ ...emptyDraft, addedDate: current.addedDate, brand: current.brand, style: current.style, sku: current.sku }));
        setSizeRows([{ key: nextRowKey.current++, size: '', quantity: '1' }]);
        setSaving(false);
        window.setTimeout(() => sizeInput.current?.focus(), 0);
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

  const primaryLabel = saving
    ? '正在保存…'
    : !product && createTotalQty > 1
      ? `批量新增 ${createTotalQty} 件`
      : '保存商品';

  return (
    <Modal
      title={product ? '编辑商品' : template ? '复制同款商品' : '新增商品'}
      description={
        product
          ? `${ledgerYear} 年 · 商品 #${itemNumber ?? product.id} · 每件商品独立保存`
          : template
            ? `${ledgerYear} 年账单 · 已带入 #${itemNumber ?? template.id} 的品牌、款式和货号，请填写尺码、数量与金额`
            : `${ledgerYear} 年账单 · 支持一次录入同款多件或多尺码，每件独立保存。`
      }
      onClose={() => { if (!saving) onClose(); }}
    >
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          {product?.source && (
            <div className="history-source-note">
              <strong>历史记录 · {product.source.sheet} 第 {product.source.row} 行</strong>
              {product.source.rawRemark && product.source.rawRemark.trim() !== '闪电' && <p>原备注：{product.source.rawRemark}</p>}
              {product.source.originalStatus && product.source.originalStatus !== '交易成功' && <p>原售出情况：{product.source.originalStatus}</p>}
              <p>利润按当前四项金额计算；有效备注收支已单独记账，不再重复加减。</p>
            </div>
          )}
          <div className="form-section-label">商品信息</div>
          <div className="form-grid">
            <label className="form-field">
              <span>品牌 <em>*</em></span>
              <input aria-label="品牌" maxLength={MAX_TEXT_LENGTH} value={draft.brand} onChange={event => update('brand', event.target.value)} placeholder="例如：安踏" required />
            </label>
            <label className="form-field">
              <span>款式 <em>*</em></span>
              <input aria-label="款式" maxLength={MAX_TEXT_LENGTH} value={draft.style} onChange={event => update('style', event.target.value)} placeholder="例如：欧文一代" required />
            </label>
            <label className="form-field">
              <span>货号</span>
              <input aria-label="货号" maxLength={MAX_TEXT_LENGTH} value={draft.sku} onChange={event => update('sku', event.target.value)} placeholder="可不填写" />
            </label>
            {product ? (
              <>
                <label className="form-field">
                  <span>尺码</span>
                  <input ref={sizeInput} aria-label="尺码" maxLength={MAX_TEXT_LENGTH} value={draft.size} onChange={event => update('size', event.target.value)} placeholder="例如：44、L、均码" />
                </label>
                <label className="form-field full-width">
                  <span>添加时间 <em>*</em><span className="field-unit">用于计算未售商品在库天数与积压提醒</span></span>
                  <input type="date" aria-label="添加时间" value={draft.addedDate} onChange={event => update('addedDate', event.target.value)} required />
                </label>
              </>
            ) : (
              <label className="form-field">
                <span>添加时间 <em>*</em></span>
                <input type="date" aria-label="添加时间" value={draft.addedDate} onChange={event => update('addedDate', event.target.value)} required />
              </label>
            )}
          </div>

          {!product && (
            <div className="size-qty-block">
              <div className="form-section-label size-qty-header">
                <span>尺码与数量 <small className="size-qty-sub">同款多件或多尺码一次录入，共享下方单件金额</small></span>
                <button
                  type="button"
                  className="text-button size-qty-add-btn"
                  disabled={saving || sizeRows.length >= MAX_BATCH_CREATE_ROWS}
                  onClick={addSizeRow}
                >
                  <Plus size={14} />添加尺码
                </button>
              </div>
              <div className="size-qty-list">
                {sizeRows.map((row, index) => {
                  const qtyNum = /^\d+$/.test(row.quantity.trim()) ? Number(row.quantity.trim()) : 1;
                  return (
                    <div className="size-qty-row" key={row.key}>
                      <input
                        ref={index === 0 ? sizeInput : undefined}
                        data-autofocus={index === 0 && template ? '' : undefined}
                        aria-label={index === 0 ? '尺码' : `尺码 ${index + 1}`}
                        maxLength={MAX_TEXT_LENGTH}
                        value={row.size}
                        onChange={event => updateSizeRow(row.key, { size: event.target.value })}
                        placeholder={index === 0 ? '尺码，如 42、44、L、均码' : '尺码'}
                        disabled={saving}
                      />
                      <div className="size-qty-stepper">
                        <button
                          type="button"
                          className="size-qty-step-btn"
                          aria-label={index === 0 ? '减少数量' : `减少第 ${index + 1} 行数量`}
                          disabled={saving || qtyNum <= 1}
                          onClick={() => adjustRowQty(row.key, -1)}
                        >
                          <Minus size={13} />
                        </button>
                        <input
                          aria-label={index === 0 ? '数量' : `数量 ${index + 1}`}
                          inputMode="numeric"
                          value={row.quantity}
                          onChange={event => updateSizeRow(row.key, { quantity: event.target.value })}
                          disabled={saving}
                        />
                        <span className="size-qty-unit">件</span>
                        <button
                          type="button"
                          className="size-qty-step-btn"
                          aria-label={index === 0 ? '增加数量' : `增加第 ${index + 1} 行数量`}
                          disabled={saving || qtyNum >= MAX_BATCH_CREATE_ITEM_QTY}
                          onClick={() => adjustRowQty(row.key, 1)}
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                      {sizeRows.length > 1 && (
                        <button
                          type="button"
                          className="icon-button size-qty-remove-btn"
                          aria-label={`删除第 ${index + 1} 行尺码`}
                          disabled={saving}
                          onClick={() => removeSizeRow(row.key)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {isBatchCreate && (
                <div className="size-qty-summary" aria-live="polite">
                  <span>
                    将新增 <strong>{createTotalQty}</strong> 件独立商品
                    {sizeRows.length > 1 && <>（{sizeRows.length} 组尺码）</>}
                    ，每件共享相同单件金额
                  </span>
                  {batchNetCostTotal !== null && (
                    <strong>预计净投入 ¥ {formatNullableMoney(batchNetCostTotal)}</strong>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="form-section-label money-section">
            {isBatchCreate ? '单件金额信息' : '金额信息'} <span>单位：元{isBatchCreate ? ' / 件' : ''}</span>
          </div>
          <div className="form-grid">
            {MONEY_META.map(field => (
              <label className="form-field" key={field.key}>
                <span>{field.label}{currentStatus === 'sold' && !historicalPending && <em> *</em>}</span>
                <div className="amount-input">
                  <span>¥</span>
                  <input aria-label={field.label} inputMode="decimal" value={draft[field.key]} onChange={event => update(field.key, event.target.value)} placeholder="待填写" />
                </div>
              </label>
            ))}
          </div>
          {commonShippingCents.length > 0 && (
            <div className="quick-chips" aria-label="常用运费">
              <span>常用运费：</span>
              {commonShippingCents.map(cents => {
                const text = cents === 0 ? '0' : (cents / 100).toFixed(2);
                return (
                  <button type="button" key={cents} className="quick-chip" disabled={saving} onClick={() => update('shipping', text)}>
                    {cents === 0 ? '免运费 ¥0' : `¥${text}`}
                  </button>
                );
              })}
            </div>
          )}
          {currentStatus === 'sold' && (
            <PlatformSwitch value={salePlatform} disabled={saving} onChange={setSalePlatform} />
          )}
          <div className="form-hint">空白表示尚未填写，0 表示确实没有该项金额。</div>
          {historicalPending && <div className="form-hint">这条历史已售记录的金额待补，可分次保存；四项金额补齐后再计算利润。</div>}
          <div className="form-hint">出售状态请在商品明细表中直接修改。</div>
          <div className="profit-preview">
            <div>
              <span>商品利润 / ROI</span>
              <small>{currentStatus === 'unsold' ? '未出售商品暂不计算利润' : preview === null ? '补全四项金额后自动计算' : '售价 − (进价 − 返利) − 运费'}</small>
            </div>
            <div className="profit-preview-values">
              <strong className={preview !== null && preview < 0 ? 'negative' : ''}>{preview === null ? '—' : `¥ ${formatNullableMoney(preview)}`}</strong>
              {preview !== null && <small className={previewRoi !== null && previewRoi < 0 ? 'negative' : ''}>{previewRoi === null ? 'ROI —' : `ROI ${formatSignedRate(previewRoi)}`}</small>}
            </div>
          </div>
          {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" onClick={onClose} disabled={saving}>取消</button>
          {!product && (
            <button type="button" className="button secondary" disabled={saving} onClick={() => void save(true)}>
              <Copy size={15} />保存并继续同款
            </button>
          )}
          <button type="submit" className="button primary" disabled={saving}>
            {saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {primaryLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
