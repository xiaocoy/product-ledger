import { CheckCircle2, Clock3 } from 'lucide-react';
import './sale-status-select.css';

type SaleStatus = 'sold' | 'unsold';

type SaleStatusSelectProps = {
  status: SaleStatus;
  disabled: boolean;
  label: string;
  onChange: (status: SaleStatus) => void;
};

export default function SaleStatusSelect({ status, disabled, label, onChange }: SaleStatusSelectProps) {
  const StatusIcon = status === 'sold' ? CheckCircle2 : Clock3;

  return <span className={`sale-status-select ${status}${disabled ? ' is-disabled' : ''}`}>
    <StatusIcon className="sale-status-icon" size={16} strokeWidth={1.8} aria-hidden="true" focusable="false" />
    <select
      className={`status-select ${status}`}
      aria-label={label}
      value={status}
      disabled={disabled}
      onChange={event => onChange(event.target.value as SaleStatus)}
    >
      <option value="unsold">未出售</option>
      <option value="sold">已出售</option>
    </select>
  </span>;
}
