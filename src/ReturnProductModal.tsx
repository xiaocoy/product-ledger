import { useState, type FormEvent } from 'react';
import { Check, CircleAlert, LoaderCircle, PackageCheck, Trash2, Undo2 } from 'lucide-react';
import Modal from './Modal';
import {
  assertValidIsoDate,
  defaultDateForYear,
  formatMoney,
  MAX_CENTS,
  parseOptionalCents,
  toDraftAmount,
} from './LedgerTypes';

export type ReturnDisposition = 'keep' | 'refund';

export type ReturnPayload = {
  disposition: ReturnDisposition;
  date: string | null;
  outboundShippingCents: number;
  returnShippingCents: number;
  otherFeeCents: number;
  note: string;
};

type ReturnTarget = {
  id: number;
  brand: string;
  style: string;
  sku: string;
  size: string;
  purchaseCents: number | null;
  rebateCents: number | null;
  saleCents: number | null;
  shippingCents: number | null;
  netCostCents: number | null;
};

const parseNonNegativeCents = (value: string, label: string): number => parseOptionalCents(value, label) ?? 0;

export default function ReturnProductModal({
  product,
  itemNumber,
  ledgerYear,
  busy,
  conflict,
  error,
  onClose,
  onRefresh,
  onConfirm,
}: {
  product: ReturnTarget;
  itemNumber: number;
  ledgerYear: number;
  busy: boolean;
  conflict: boolean;
  error: string;
  onClose: () => void;
  onRefresh: () => void;
  onConfirm: (payload: ReturnPayload) => Promise<void>;
}) {
  const [disposition, setDisposition] = useState<ReturnDisposition>('keep');
  const [date, setDate] = useState(() => defaultDateForYear(ledgerYear));
  const [outbound, setOutbound] = useState(() => toDraftAmount(product.shippingCents));
  const [inbound, setInbound] = useState('');
  const [otherFee, setOtherFee] = useState('');
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState('');

  let totalLossCents: number | null = null;
  try {
    const out = parseNonNegativeCents(outbound, '寄出运费');
    const back = parseNonNegativeCents(inbound, '退回运费');
    const other = parseNonNegativeCents(otherFee, '其他费用');
    const total = out + back + other;
    if (Number.isSafeInteger(total) && total <= MAX_CENTS) totalLossCents = total;
  } catch {
    totalLossCents = null;
  }

  const isRefund = disposition === 'refund';
  const hasPrefilledTrade = product.saleCents !== null || product.shippingCents !== null;

  const costParts: string[] = [];
  if (product.purchaseCents !== null) costParts.push(`进价 ¥${formatMoney(product.purchaseCents)}`);
  if (product.rebateCents !== null) costParts.push(`返利 ¥${formatMoney(product.rebateCents)}`);
  if (product.netCostCents !== null && product.rebateCents !== null && product.rebateCents > 0) {
    costParts.push(`净成本 ¥${formatMoney(product.netCostCents)}`);
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || conflict) return;
    setLocalError('');
    try {
      const outboundShippingCents = parseNonNegativeCents(outbound, '寄出运费');
      const returnShippingCents = parseNonNegativeCents(inbound, '退回运费');
      const otherFeeCents = parseNonNegativeCents(otherFee, '其他费用');
      const total = outboundShippingCents + returnShippingCents + otherFeeCents;
      if (!Number.isSafeInteger(total) || total > MAX_CENTS) throw new Error('合计损失金额不能超过 900,000,000.00 元，请检查输入。');
      const trimmedDate = date.trim();
      if (total > 0 && !trimmedDate) throw new Error('有运费损失时请选择发生日期。');
      if (trimmedDate) assertValidIsoDate(trimmedDate, '日期');
      await onConfirm({
        disposition,
        date: trimmedDate || null,
        outboundShippingCents,
        returnShippingCents,
        otherFeeCents,
        note: note.trim(),
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '输入有误，请检查后重试。');
    }
  };

  const displayError = localError || error;

  return (
    <Modal
      title="查验退回处理"
      description={`${ledgerYear} 年 · 商品 #${itemNumber} · 仅针对未出售商品`}
      onClose={() => { if (!busy) onClose(); }}
    >
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="status-product-summary">
            <strong>{product.brand || '未填品牌'} · {product.style || '未填款式'}</strong>
            <p>
              {product.size ? `尺码 ${product.size}` : '未填尺码'}
              {product.sku ? ` · ${product.sku}` : ''}
              {costParts.length > 0 ? ` · ${costParts.join(' / ')}` : ''}
            </p>
          </div>

          <div className="form-section-label return-section-label">处理去向</div>
          <div className="entry-kind-switch return-mode-switch" role="radiogroup" aria-label="退回处理方式">
            <button
              type="button"
              role="radio"
              aria-checked={!isRefund}
              className={`entry-kind-option return-keep ${!isRefund ? 'active' : ''}`}
              disabled={busy || conflict}
              onClick={() => { setDisposition('keep'); setLocalError(''); }}
            >
              <PackageCheck size={17} />
              <span><strong>退回手里（继续转卖）</strong><small>保留库存与返利{hasPrefilledTrade ? '，清空预填售价/运费' : ''}</small></span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isRefund}
              className={`entry-kind-option loss ${isRefund ? 'active' : ''}`}
              disabled={busy || conflict}
              onClick={() => { setDisposition('refund'); setLocalError(''); }}
            >
              <Undo2 size={17} />
              <span><strong>退回原渠道（退货退款）</strong><small>移出商品明细，进价与返利同步冲销</small></span>
            </button>
          </div>

          <div className="form-section-label">损失费用 <span>单位：元 · 空白按 0 计算</span></div>
          <div className="form-grid">
            <label className="form-field">
              <span>发生日期 {(totalLossCents === null || totalLossCents > 0) && <em>*</em>}</span>
              <input
                type="date"
                aria-label="退回日期"
                value={date}
                disabled={busy || conflict}
                onChange={event => { setDate(event.target.value); setLocalError(''); }}
              />
            </label>
            <label className="form-field">
              <span>寄出运费{product.shippingCents !== null && <span className="field-unit">已带入</span>}</span>
              <div className="amount-input">
                <span>¥</span>
                <input
                  aria-label="寄出运费"
                  inputMode="decimal"
                  value={outbound}
                  disabled={busy || conflict}
                  placeholder="0.00"
                  onChange={event => { setOutbound(event.target.value); setLocalError(''); }}
                />
              </div>
            </label>
            <label className="form-field">
              <span>退回运费</span>
              <div className="amount-input">
                <span>¥</span>
                <input
                  data-autofocus=""
                  aria-label="退回运费"
                  inputMode="decimal"
                  value={inbound}
                  disabled={busy || conflict}
                  placeholder="0.00"
                  onChange={event => { setInbound(event.target.value); setLocalError(''); }}
                />
              </div>
            </label>
            <label className="form-field">
              <span>其他费用 / 扣款</span>
              <div className="amount-input">
                <span>¥</span>
                <input
                  aria-label="其他费用"
                  inputMode="decimal"
                  value={otherFee}
                  disabled={busy || conflict}
                  placeholder="选填，如寄回原店/扣款"
                  onChange={event => { setOtherFee(event.target.value); setLocalError(''); }}
                />
              </div>
            </label>
            <label className="form-field full-width">
              <span>补充备注<span className="field-unit">选填 · 商品与费用明细会自动写入</span></span>
              <input
                aria-label="退回备注"
                maxLength={1000}
                value={note}
                disabled={busy || conflict}
                placeholder="例如：鞋盒压损、溢胶"
                onChange={event => { setNote(event.target.value); setLocalError(''); }}
              />
            </label>
          </div>

          {isRefund && (
            <div className="restore-warning">
              <CircleAlert size={17} />
              <p>
                确认后将<strong>直接从商品明细移除该商品</strong>，原进价
                {product.purchaseCents !== null ? ` ¥${formatMoney(product.purchaseCents)}` : ''}
                {product.rebateCents !== null && product.rebateCents > 0 ? ` 与返利 ¥${formatMoney(product.rebateCents)}` : ''}
                同步冲销，<strong>不会重复扣减返利</strong>；原商品信息会自动保留在意外损失备注中。
              </p>
            </div>
          )}

          <div className="profit-preview">
            <div>
              <span>预计记入意外损失</span>
              <small>
                {totalLossCents === null
                  ? '请检查上方金额格式'
                  : totalLossCents > 0
                    ? '确认后自动写入额外收支 → 意外损失'
                    : '合计为 ¥0.00，不生成意外损失记录'}
              </small>
            </div>
            <div className="profit-preview-values">
              <strong className={totalLossCents !== null && totalLossCents > 0 ? 'negative' : ''}>
                {totalLossCents === null ? '—' : totalLossCents > 0 ? `-¥ ${formatMoney(totalLossCents)}` : '¥ 0.00'}
              </strong>
            </div>
          </div>

          {displayError && <div className="form-error" role="alert"><CircleAlert size={16} /><span>{displayError}</span></div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>取消</button>
          {conflict && <button type="button" className="button secondary" disabled={busy} onClick={onRefresh}>刷新列表</button>}
          <button type="submit" className={`button ${isRefund ? 'danger' : 'primary'}`} disabled={busy || conflict}>
            {busy ? <LoaderCircle size={16} className="spin" /> : isRefund ? <Trash2 size={16} /> : <Check size={16} />}
            {busy ? '正在处理…' : isRefund ? '确认退回并移除' : '确认退回手里'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
