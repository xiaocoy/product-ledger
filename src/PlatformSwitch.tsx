import { salePlatformLabel, type SalePlatform } from './LedgerTypes';

const PLATFORMS: readonly SalePlatform[] = ['dewu', 'xianyu'];

export default function PlatformSwitch({
  value,
  disabled = false,
  onChange,
}: {
  value: SalePlatform;
  disabled?: boolean;
  onChange: (platform: SalePlatform) => void;
}) {
  return (
    <div className="platform-field">
      <span className="platform-field-label">销售平台</span>
      <div className="platform-switch" role="radiogroup" aria-label="销售平台">
        {PLATFORMS.map(platform => (
          <button
            key={platform}
            type="button"
            role="radio"
            aria-checked={value === platform}
            className={`platform-option ${platform} ${value === platform ? 'active' : ''}`}
            disabled={disabled}
            onClick={() => onChange(platform)}
          >
            {salePlatformLabel(platform)}
          </button>
        ))}
      </div>
    </div>
  );
}
