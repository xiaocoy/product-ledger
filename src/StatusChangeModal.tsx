import { useState, type FormEvent } from 'react';
import { ArrowRight, Check, CircleAlert, LoaderCircle } from 'lucide-react';
import Modal from './Modal';
import PlatformSwitch from './PlatformSwitch';
import {
  formatNullableMoney,
  formatSignedRate,
  MONEY_META,
  parseOptionalCents,
  toDraftAmount,
  type Product,
  type SalePlatform,
} from './LedgerTypes';

type MoneyDraft = { purchase: string; rebate: string; sale: string; shipping: string };
export type StatusAmounts = Partial<Record<'purchaseCents' | 'rebateCents' | 'saleCents' | 'shippingCents', number>>;

export default function StatusChangeModal({
  product,
  nextStatus,
  itemNumber,
  commonShippingCents,
  busy,
  conflict,
  error,
  onClose,
  onRefresh,
  onEditFull,
  onConfirm,
}: {
  product: Product;
  nextStatus: Product['status'];
  itemNumber: number;
  commonShippingCents: number[];
  busy: boolean;
  conflict: boolean;
  error: string;
  onClose: () => void;
  onRefresh: () => void;
  onEditFull: () => void;
  onConfirm: (amounts?: StatusAmounts, salePlatform?: SalePlatform) => Promise<void>;
}) {
  const missingFields = nextStatus === 'sold' ? MONEY_META.filter(field => product[field.centsKey] === null) : [];
  const [draft, setDraft] = useState<MoneyDraft>(() => ({
    purchase: toDraftAmount(product.purchaseCents),
    rebate: toDraftAmount(product.rebateCents),
    sale: toDraftAmount(product.saleCents),
    shipping: toDraftAmount(product.shippingCents),
  }));
  const [salePlatform, setSalePlatform] = useState<SalePlatform>(() => product.salePlatform ?? 'dewu');
  const [localError, setLocalError] = useState('');

  const update = (key: keyof MoneyDraft, value: string) => {
    setDraft(current => ({ ...current, [key]: value }));
    setLocalError('');
  };

  let previewProfit: number | null = null;
  let previewRoi: number | null = null;
  if (nextStatus === 'sold') {
    try {
      const purchase = parseOptionalCents(draft.purchase, '进价');
      const rebate = parseOptionalCents(draft.rebate, '返利');
      const sale = parseOptionalCents(draft.sale, '售价');
      const shipping = parseOptionalCents(draft.shipping, '运费');
      if (purchase !== null && rebate !== null && sale !== null && shipping !== null) {
        const netCost = purchase - rebate;
        previewProfit = sale - netCost - shipping;
        previewRoi = netCost > 0 ? previewProfit / netCost : null;
      }
    } catch { /* Handled on submit. */ }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || conflict) return;
    setLocalError('');
    if (missingFields.length === 0) {
      await onConfirm(undefined, nextStatus === 'sold' ? salePlatform : undefined);
      return;
    }
    try {
      const parsed: StatusAmounts = {};
      const stillMissing: string[] = [];
      for (const field of missingFields) {
        const cents = parseOptionalCents(draft[field.key], field.label);
        if (cents === null) stillMissing.push(field.label);
        else parsed[field.centsKey] = cents;
      }
      if (stillMissing.length > 0) {
        setLocalError(`请先补充${stillMissing.join('、')}。没有返利或运费时请填写 0。`);
        return;
      }
      await onConfirm(parsed, salePlatform);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '金额格式不正确，请检查输入。');
    }
  };

  const displayError = localError || error;

  return (
    <Modal
      title={missingFields.length > 0 ? '补齐金额并确认售出' : '确认修改出售状态？'}
      description={`商品 #${itemNumber} · 每件商品独立修改`}
      onClose={() => { if (!busy) onClose(); }}
    >
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="status-product-summary">
            <strong>{product.brand || '未填品牌'} · {product.style || '未填款式'}</strong>
            <p>{product.size ? `尺码 ${product.size}` : '未填尺码'}{product.sku ? ` · ${product.sku}` : ''}</p>
          </div>
          <div className="status-transition">
            <span className={`status-badge ${product.status}`}><span />{product.status === 'sold' ? '已出售' : '未出售'}</span>
            <ArrowRight size={19} />
            <span className={`status-badge ${nextStatus}`}><span />{nextStatus === 'sold' ? '已出售' : '未出售'}</span>
          </div>

          {nextStatus === 'sold' && (
            <PlatformSwitch value={salePlatform} disabled={busy || conflict} onChange={setSalePlatform} />
          )}

          {missingFields.length > 0 ? (
            <div className="one-step-sell-box">
              <div className="form-section-label">补齐缺失金额后一步完成售出 <span>单位：元</span></div>
              <div className="form-grid">
                {missingFields.map((field, index) => (
                  <label className="form-field" key={field.key}>
                    <span>{field.label} <em>*</em></span>
                    <div className="amount-input">
                      <span>¥</span>
                      <input
                        data-autofocus={index === 0 ? '' : undefined}
                        aria-label={`补齐${field.label}`}
                        inputMode="decimal"
                        value={draft[field.key]}
                        disabled={busy || conflict}
                        placeholder={field.key === 'shipping' || field.key === 'rebate' ? '没有填 0' : '请输入金额'}
                        onChange={event => update(field.key, event.target.value)}
                      />
                    </div>
                  </label>
                ))}
              </div>
              {missingFields.some(field => field.key === 'shipping') && commonShippingCents.length > 0 && (
                <div className="quick-chips" aria-label="快捷运费">
                  <span>常用运费：</span>
                  {commonShippingCents.map(cents => {
                    const text = cents === 0 ? '0' : (cents / 100).toFixed(2);
                    return (
                      <button type="button" key={cents} className="quick-chip" disabled={busy || conflict} onClick={() => update('shipping', text)}>
                        {cents === 0 ? '免运费 ¥0' : `¥${text}`}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <p className="modal-note">确认后，该商品的利润及账单统计会自动更新。</p>
          )}

          {nextStatus === 'sold' && (
            <div className="profit-preview">
              <div>
                <span>预计利润 / ROI</span>
                <small>{previewProfit === null ? '补齐缺失金额后实时计算' : '售价 − (进价 − 返利) − 运费'}</small>
              </div>
              <div className="profit-preview-values">
                <strong className={previewProfit !== null && previewProfit < 0 ? 'negative' : ''}>{previewProfit === null ? '—' : `¥ ${formatNullableMoney(previewProfit)}`}</strong>
                {previewProfit !== null && <small className={previewRoi !== null && previewRoi < 0 ? 'negative' : ''}>{previewRoi === null ? 'ROI —' : `ROI ${formatSignedRate(previewRoi)}`}</small>}
              </div>
            </div>
          )}

          {displayError && <div className="form-error" role="alert"><CircleAlert size={16} /><span>{displayError}</span></div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>取消</button>
          {missingFields.length > 0 && <button type="button" className="button secondary" disabled={busy} onClick={onEditFull}>编辑完整信息</button>}
          {conflict && <button type="button" className="button secondary" disabled={busy} onClick={onRefresh}>刷新列表</button>}
          <button type="submit" className="button primary" disabled={busy || conflict}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {busy ? '正在保存…' : missingFields.length > 0 ? '确认售出' : '确认修改'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
