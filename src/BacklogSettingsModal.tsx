import { useState, type FormEvent } from 'react';
import { Check, CircleAlert, Clock3, LoaderCircle } from 'lucide-react';
import Modal from './Modal';

const PRESET_DAYS = [15, 30, 35, 45, 60] as const;

export default function BacklogSettingsModal({
  currentDays,
  busy,
  onClose,
  onSave,
}: {
  currentDays: number;
  busy: boolean;
  onClose: () => void;
  onSave: (backlogDays: number) => Promise<void>;
}) {
  const [value, setValue] = useState(String(currentDays));
  const [error, setError] = useState('');

  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const previewValid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!previewValid) {
      setError('提醒天数请填写 1 至 3650 之间的整数。');
      return;
    }
    try {
      await onSave(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
    }
  };

  return (
    <Modal
      title="积压提醒设置"
      description="全局生效并保存在本机数据库中，随备份一起恢复。"
      onClose={() => { if (!busy) onClose(); }}
    >
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="batch-shipping-summary">
            <Clock3 size={22} />
            <div>
              <strong>库存积压判定规则</strong>
              <p>
                {previewValid
                  ? `未出售商品在库超过 ${parsed} 天（第 ${parsed + 1} 天起）自动标记为积压。`
                  : '仅针对未出售商品按自然日（北京时间）计算在库天数。'}
              </p>
            </div>
          </div>

          <label className="form-field batch-shipping-amount">
            <span>积压提醒天数 <em>*</em><span className="field-unit">1 – 3650 天</span></span>
            <div className="amount-input">
              <input
                data-autofocus=""
                aria-label="积压提醒天数"
                inputMode="numeric"
                value={value}
                disabled={busy}
                placeholder="例如：35"
                onChange={event => { setValue(event.target.value); setError(''); }}
              />
              <span>天</span>
            </div>
          </label>

          <div className="quick-chips" aria-label="常用提醒天数">
            <span>常用天数：</span>
            {PRESET_DAYS.map(days => (
              <button
                type="button"
                key={days}
                className={`quick-chip ${previewValid && parsed === days ? 'active' : ''}`}
                disabled={busy}
                onClick={() => { setValue(String(days)); setError(''); }}
              >
                {days} 天
              </button>
            ))}
          </div>

          <p className="form-hint">已出售商品不计入积压提醒；查验退回手里（继续转卖）的商品保留原添加时间。</p>
          {error && <div className="form-error" role="alert"><CircleAlert size={16} /><span>{error}</span></div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {busy ? '正在保存…' : '保存设置'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
