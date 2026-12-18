import { useState, type FormEvent } from 'react';
import { BadgeDollarSign, Check, CircleAlert, LoaderCircle, Tag, Truck, Wallet } from 'lucide-react';
import Modal from './Modal';
import {
  formatMoney,
  parseOptionalCents,
  parseRequiredCents,
  splitCentsEvenly,
  type BatchMoneyKind,
  type BatchMoneyMode,
  type BatchShippingSplitMode,
  type Product,
} from './LedgerTypes';

export const BATCH_MONEY_CONFIG: Record<BatchMoneyKind, {
  label: string;
  field: 'purchaseCents' | 'shippingCents' | 'rebateCents' | 'saleCents';
  endpoint: string;
  radioName: string;
  placeholder: string;
  hint: string;
  icon: typeof Truck;
}> = {
  purchase: {
    label: '进价',
    field: 'purchaseCents',
    endpoint: '/api/products/batch-purchase',
    radioName: 'purchase-mode',
    placeholder: '例如：275.00，0 元购填写 0',
    hint: '每件商品填写相同的进价，这里填写的是单件进价，不是所选商品的进价总额。0 表示 0 元购。',
    icon: Wallet,
  },
  shipping: {
    label: '运费',
    field: 'shippingCents',
    endpoint: '/api/products/batch-shipping',
    radioName: 'shipping-mode',
    placeholder: '例如：10.00，免运费填写 0',
    hint: '每件商品填写相同的运费，这里填写的是单件金额，不是所选商品的运费总额。0 表示免运费。',
    icon: Truck,
  },
  rebate: {
    label: '返利',
    field: 'rebateCents',
    endpoint: '/api/products/batch-rebate',
    radioName: 'rebate-mode',
    placeholder: '例如：15.00，无返利填写 0',
    hint: '每件商品填写相同的返利，这里填写的是单件金额，不是所选商品的返利总额。0 表示无返利。',
    icon: Tag,
  },
  sale: {
    label: '售价',
    field: 'saleCents',
    endpoint: '/api/products/batch-sale',
    radioName: 'sale-mode',
    placeholder: '例如：387.51',
    hint: '每件商品填写相同的售价，这里填写的是单件售价，不是所选商品的销售总额。不会自动改变出售状态。',
    icon: BadgeDollarSign,
  },
};

export default function BatchMoneyModal({
  kind,
  products,
  commonShippingCents = [],
  onClose,
  onSave,
}: {
  kind: BatchMoneyKind;
  products: Pick<Product, 'id' | 'purchaseCents' | 'shippingCents' | 'rebateCents' | 'saleCents'>[];
  commonShippingCents?: number[];
  onClose: () => void;
  onSave: (
    kind: BatchMoneyKind,
    ids: number[],
    cents: number,
    mode: BatchMoneyMode,
    splitMode?: BatchShippingSplitMode,
  ) => Promise<void>;
}) {
  const config = BATCH_MONEY_CONFIG[kind];
  const Icon = config.icon;
  const [value, setValue] = useState('');
  const [mode, setMode] = useState<BatchMoneyMode>('empty-only');
  const [splitMode, setSplitMode] = useState<BatchShippingSplitMode>('split-total');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isShipping = kind === 'shipping';
  const isSplitTotal = isShipping && splitMode === 'split-total';
  const emptyCount = products.filter(product => product[config.field] === null).length;
  const filledCount = products.length - emptyCount;
  const targetCount = mode === 'empty-only' ? emptyCount : products.length;
  const quickValues = isShipping && !isSplitTotal ? commonShippingCents : [];

  let splitPreview: { totalCents: number; baseCents: number; remainder: number; lowCount: number } | null = null;
  if (isSplitTotal && targetCount > 0 && value.trim()) {
    try {
      const parsed = parseOptionalCents(value, '总运费');
      if (parsed !== null) {
        splitPreview = { totalCents: parsed, ...splitCentsEvenly(parsed, targetCount) };
      }
    } catch {
      /* Invalid format is explained on submit. */
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      const cents = parseRequiredCents(value, isSplitTotal ? '总运费' : config.label, {
        emptyMessage: isSplitTotal
          ? '请填写这批商品的总运费，金额应为非负数字，最多保留两位小数。'
          : `请填写每件商品的${config.label}，金额应为非负数字，最多保留两位小数。`,
      });
      if (mode === 'empty-only' && !emptyCount) {
        throw new Error(`选中商品的${config.label}都已填写，请选择覆盖已有${config.label}。`);
      }
      setSaving(true);
      await onSave(kind, products.map(product => product.id), cents, mode, isShipping ? splitMode : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : '填写失败，请重试。');
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`批量填写${config.label}`}
      description={isSplitTotal ? `已选 ${products.length} 件商品 · 输入总运费后精确均摊到每件` : `已选 ${products.length} 件商品 · 每件商品分别填写`}
      onClose={() => { if (!saving) onClose(); }}
    >
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="batch-shipping-summary">
            <Icon size={22} />
            <div>
              <strong>已选 {products.length} 件商品</strong>
              <p>空白{config.label} {emptyCount} 件 · 已有{config.label} {filledCount} 件</p>
            </div>
          </div>
          {isShipping && (
            <div className="shipping-split-switch" role="radiogroup" aria-label="运费计算方式">
              <button
                type="button"
                role="radio"
                aria-checked={isSplitTotal}
                className={`shipping-split-option ${isSplitTotal ? 'active' : ''}`}
                disabled={saving}
                onClick={() => { setSplitMode('split-total'); setError(''); }}
              >
                按总运费均摊
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!isSplitTotal}
                className={`shipping-split-option ${!isSplitTotal ? 'active' : ''}`}
                disabled={saving}
                onClick={() => { setSplitMode('per-item'); setError(''); }}
              >
                按单件填写
              </button>
            </div>
          )}
          <label className="form-field batch-shipping-amount">
            <span>
              {isSplitTotal ? '总运费' : `每件${config.label}`} <em>*</em>
              <span className="field-unit">{isSplitTotal ? (targetCount > 0 ? `元 · 均摊到 ${targetCount} 件` : '元') : '元 / 件'}</span>
            </span>
            <div className="amount-input">
              <span>¥</span>
              <input
                data-autofocus=""
                aria-label={isSplitTotal ? '总运费' : `每件${config.label}`}
                inputMode="decimal"
                value={value}
                onChange={event => { setValue(event.target.value); setError(''); }}
                placeholder={isSplitTotal ? '例如：26.00，免运费填写 0' : config.placeholder}
                disabled={saving}
              />
            </div>
          </label>
          {isSplitTotal && targetCount > 0 && (
            <div className="shipping-split-preview" aria-live="polite">
              {splitPreview ? (
                splitPreview.remainder === 0 ? (
                  <>
                    待写入 <strong>{targetCount}</strong> 件：每件 <strong>¥ {formatMoney(splitPreview.baseCents)}</strong>，合计 <strong>¥ {formatMoney(splitPreview.totalCents)}</strong>
                  </>
                ) : (
                  <>
                    待写入 <strong>{targetCount}</strong> 件：前 <strong>{splitPreview.remainder}</strong> 件 <strong>¥ {formatMoney(splitPreview.baseCents + 1)}</strong>，其余 <strong>{splitPreview.lowCount}</strong> 件 <strong>¥ {formatMoney(splitPreview.baseCents)}</strong>，合计 <strong>¥ {formatMoney(splitPreview.totalCents)}</strong>（精确到分，无尾差）
                  </>
                )
              ) : (
                <>将把总运费精确平摊到待写入的 <strong>{targetCount}</strong> 件商品（精确到分，合计无尾差）。</>
              )}
            </div>
          )}
          {quickValues.length > 0 && (
            <div className="quick-chips" aria-label="常用运费">
              <span>常用运费：</span>
              {quickValues.map(cents => {
                const text = cents === 0 ? '0' : (cents / 100).toFixed(2);
                return (
                  <button
                    type="button"
                    key={cents}
                    className="quick-chip"
                    disabled={saving}
                    onClick={() => { setValue(text); setError(''); }}
                  >
                    {cents === 0 ? '免运费 ¥0' : `¥${text}`}
                  </button>
                );
              })}
            </div>
          )}
          {!isSplitTotal && <p className="form-hint">{config.hint}</p>}
          <fieldset className="shipping-modes" disabled={saving}>
            <legend>填写方式</legend>
            <label>
              <input
                type="radio"
                name={config.radioName}
                aria-label={`只填写空白${config.label}`}
                checked={mode === 'empty-only'}
                onChange={() => { setMode('empty-only'); setError(''); }}
              />
              <span>
                <strong>只填写空白{config.label}</strong>
                <small>
                  {isSplitTotal
                    ? `总运费仅均摊给 ${emptyCount} 件空白商品，跳过已有运费的 ${filledCount} 件。已填 0 元也算已有运费。`
                    : `预计填写 ${emptyCount} 件，跳过 ${filledCount} 件。已填 0 元也算已有${config.label}。`}
                </small>
              </span>
            </label>
            <label>
              <input
                type="radio"
                name={config.radioName}
                aria-label={`覆盖已有${config.label}`}
                checked={mode === 'overwrite'}
                onChange={() => { setMode('overwrite'); setError(''); }}
              />
              <span>
                <strong>覆盖已有{config.label}</strong>
                <small>
                  {isSplitTotal
                    ? `将总运费均摊到所选全部 ${products.length} 件商品，覆盖已有运费。`
                    : `为所选 ${products.length} 件商品统一填写${config.label}。`}
                </small>
              </span>
            </label>
          </fieldset>
          {mode === 'overwrite' && filledCount > 0 && (
            <div className="restore-warning">
              <CircleAlert size={17} />
              <p>将覆盖 {filledCount} 件商品已有的{config.label}，包含已填 0 元的商品。</p>
            </div>
          )}
          {mode === 'empty-only' && !emptyCount && (
            <div className="form-hint">没有空白{config.label}可填写。如需修改，请选择“覆盖已有{config.label}”。</div>
          )}
          <p className="form-hint">确认后仅修改{config.label}，保留每件商品的出售状态。已出售商品的利润和看板会自动更新。</p>
          {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="button primary" disabled={saving || (mode === 'empty-only' && !emptyCount)}>
            {saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {saving ? '正在填写…' : '确认填写'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
