import { useState, type FormEvent } from 'react';
import { CalendarPlus, Check, CircleAlert, LoaderCircle } from 'lucide-react';
import Modal from './Modal';
import { currentShanghaiYear } from './LedgerTypes';

export default function NewYear({ years, onClose, onCreate }: { years: number[]; onClose: () => void; onCreate: (year: number) => Promise<void> }) {
  const maxExisting = years.reduce((max, year) => Math.max(max, year), currentShanghaiYear());
  const nextYear = maxExisting + 1;
  const [value, setValue] = useState(nextYear <= 9999 ? String(nextYear) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!/^\d{4}$/.test(value) || Number(value) < 1900 || Number(value) > 9999) {
      setError('请输入 1900—9999 之间的四位年份。');
      return;
    }
    if (years.includes(Number(value))) {
      setError('这个年份已经存在，请直接切换到该年份。');
      return;
    }
    setSaving(true);
    try {
      await onCreate(Number(value));
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败，请重试。');
      setSaving(false);
    }
  };

  return (
    <Modal title="新建年份" description="创建独立的空年度账单，不复制或结转已有记录。" onClose={() => { if (!saving) onClose(); }}>
      <form onSubmit={event => void submit(event)} noValidate>
        <div className="modal-body">
          <label className="form-field">
            <span>年份 <em>*</em></span>
            <input
              aria-label="年份"
              inputMode="numeric"
              maxLength={4}
              value={value}
              disabled={saving}
              onChange={event => { setValue(event.target.value); setError(''); }}
              placeholder={`例如：${Math.min(9999, nextYear)}`}
            />
          </label>
          <p className="form-hint year-form-hint"><CalendarPlus size={16} />创建后自动进入新年份，可以新增商品、导入 Excel 和记录额外收支。</p>
          {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="button primary" disabled={saving}>
            {saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            {saving ? '正在创建…' : '确认创建'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
