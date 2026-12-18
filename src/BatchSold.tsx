import { useState } from 'react';
import { Check, CircleAlert, LoaderCircle, Pencil, ShoppingBag } from 'lucide-react';
import Modal from './Modal';
import PlatformSwitch from './PlatformSwitch';
import { MONEY_META, type SalePlatform } from './LedgerTypes';

type SoldTarget = {
  id: number;
  brand: string;
  style: string;
  size: string;
  status: 'sold' | 'unsold';
  purchaseCents: number | null;
  rebateCents: number | null;
  saleCents: number | null;
  shippingCents: number | null;
};

export default function BatchSold<T extends SoldTarget>({
  products,
  getNumber = id => id,
  onClose,
  onSave,
  onEdit,
}: {
  products: T[];
  getNumber?: (id: number) => number;
  onClose: () => void;
  onSave: (ids: number[], salePlatform: SalePlatform) => Promise<void>;
  onEdit: (product: T) => void;
}) {
  const [salePlatform, setSalePlatform] = useState<SalePlatform>('dewu');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = products.filter(product => product.status === 'unsold');
  const skippedCount = products.length - pending.length;
  const missing = pending
    .map(product => ({ product, fields: MONEY_META.filter(field => product[field.centsKey] === null).map(field => field.label) }))
    .filter(row => row.fields.length > 0);

  const confirm = async () => {
    if (saving || !pending.length || missing.length) return;
    setSaving(true);
    setError('');
    try {
      await onSave(products.map(product => product.id), salePlatform);
    } catch (err) {
      setError(err instanceof Error ? err.message : '标记失败，请重试。');
      setSaving(false);
    }
  };

  return (
    <Modal title="批量标记已出售" description={`已选 ${products.length} 件商品 · 确认后才保存出售状态`} onClose={() => { if (!saving) onClose(); }}>
      <div className="modal-body">
        <div className="batch-shipping-summary">
          <ShoppingBag size={22} />
          <div>
            <strong>待标记已出售 {pending.length} 件</strong>
            <p>已出售跳过 {skippedCount} 件</p>
          </div>
        </div>
        {pending.length > 0 && (
          <PlatformSwitch value={salePlatform} disabled={saving} onChange={setSalePlatform} />
        )}
        {missing.length > 0 && (
          <>
            <div className="restore-warning">
              <CircleAlert size={17} />
              <p>有 {missing.length} 件商品的金额未补齐，请先补充后再标记。没有返利或运费时填写 0。</p>
            </div>
            <div className="batch-missing-list">
              {missing.map(({ product, fields }) => (
                <div className="batch-missing-item" key={product.id}>
                  <div>
                    <strong>商品 #{getNumber(product.id)} · {product.brand || '未填品牌'} · {product.style || '未填款式'}</strong>
                    <p>待补充：{fields.join('、')}{product.size ? ` · 尺码 ${product.size}` : ''}</p>
                  </div>
                  <button className="button secondary" aria-label={`补充商品 ${product.id} 金额`} onClick={() => onEdit(product)}>
                    <Pencil size={14} />去补充
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {!pending.length && <p className="form-hint">所选商品均已出售，没有需要标记的商品。</p>}
        <p className="form-hint">确认后只将未出售商品标记为已出售并记录销售平台，保留原金额。年度概览和账单总览的统计会自动更新。</p>
        {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      </div>
      <div className="modal-footer">
        <button type="button" className="button secondary" disabled={saving} onClick={onClose}>取消</button>
        <button type="button" className="button primary" disabled={saving || !pending.length || missing.length > 0} onClick={() => void confirm()}>
          {saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
          {saving ? '正在标记…' : '确认标记已出售'}
        </button>
      </div>
    </Modal>
  );
}
