import { useRef, useState, type FormEvent } from 'react';
import { Check, CircleAlert, Copy, LoaderCircle } from 'lucide-react';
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
  onSaved: (options: { editing: boolean; continueAdding: boolean }) => Promise<void>;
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

  let preview: number | null = null;
  let previewRoi: number | null = null;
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
      setSaving(true);
      await api<{ product: Product }>(
        product ? `/api/products/${product.id}` : '/api/products',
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
          ...(product && currentStatus === 'sold' ? { salePlatform } : {}),
        }, product ? 'PUT' : 'POST'),
      );
      await onSaved({ editing: Boolean(product), continueAdding: !product && continueAdding });
      if (!product && continueAdding) {
        setDraft(current => ({ ...emptyDraft, addedDate: current.addedDate, brand: current.brand, style: current.style, sku: current.sku }));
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

  return (
    <Modal
      title={product ? '编辑商品' : template ? '复制同款商品' : '新增商品'}
      description={
        product
          ? `${ledgerYear} 年 · 商品 #${itemNumber ?? product.id} · 每件商品独立保存`
          : template
            ? `${ledgerYear} 年账单 · 已带入 #${itemNumber ?? template.id} 的品牌、款式和货号，请填写尺码与金额`
            : `${ledgerYear} 年账单 · 一条记录对应一件商品。`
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
            <label className="form-field">
              <span>尺码</span>
              <input ref={sizeInput} data-autofocus={!product && template ? '' : undefined} aria-label="尺码" maxLength={MAX_TEXT_LENGTH} value={draft.size} onChange={event => update('size', event.target.value)} placeholder="例如：44、L、均码" />
            </label>
            <label className="form-field full-width">
              <span>添加时间 <em>*</em><span className="field-unit">用于计算未售商品在库天数与积压提醒</span></span>
              <input type="date" aria-label="添加时间" value={draft.addedDate} onChange={event => update('addedDate', event.target.value)} required />
            </label>
          </div>
          <div className="form-section-label money-section">金额信息 <span>单位：元</span></div>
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
            {saving ? '正在保存…' : '保存商品'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
