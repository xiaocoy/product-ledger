export type SalePlatform = 'dewu' | 'xianyu';
export type BatchMoneyMode = 'empty-only' | 'overwrite';
export type BatchMoneyKind = 'purchase' | 'shipping' | 'rebate' | 'sale';
export type BatchShippingSplitMode = 'split-total' | 'per-item';

export function splitCentsEvenly(totalCents: number, count: number): {
  baseCents: number;
  remainder: number;
  lowCount: number;
} {
  if (!Number.isInteger(count) || count <= 0) return { baseCents: 0, remainder: 0, lowCount: 0 };
  const baseCents = Math.floor(totalCents / count);
  const remainder = totalCents % count;
  return { baseCents, remainder, lowCount: count - remainder };
}

export const DEFAULT_BACKLOG_DAYS = 35;
export const MAX_CENTS = 90_000_000_000;
export const MAX_TEXT_LENGTH = 250;
export const CHART_FONT_FAMILY = '"Times New Roman", "Microsoft YaHei", serif';

const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT_PATTERN = /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/;

const shanghaiDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const moneyFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const intFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
export const rateFormatter = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatMoney = (cents: number): string => moneyFormatter.format(cents / 100);
export const formatNullableMoney = (cents: number | null): string => (cents === null ? '—' : moneyFormatter.format(cents / 100));
export const formatSignedMoney = (cents: number): string => `${cents > 0 ? '+' : ''}${moneyFormatter.format(cents / 100)}`;
export const formatRate = (value: number | null): string => (value === null ? '—' : rateFormatter.format(value));
export const formatSignedRate = (value: number): string => `${value > 0 ? '+' : ''}${rateFormatter.format(value)}`;
export const toDraftAmount = (cents: number | null): string => (cents === null ? '' : (cents / 100).toFixed(2));
export const valueSizeClass = (text: string): string => (text.length > 14 ? 'very-long-value' : text.length > 9 ? 'long-value' : '');

export const SALE_PLATFORM_LABELS: Record<SalePlatform, string> = {
  dewu: '得物',
  xianyu: '闲鱼',
};

export function salePlatformLabel(platform: SalePlatform | null | undefined): string {
  return platform ? SALE_PLATFORM_LABELS[platform] : '';
}

export function todayInShanghai(date: Date = new Date()): string {
  const parts = shanghaiDateFormatter.formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function currentShanghaiYear(): number {
  return Number(todayInShanghai().slice(0, 4));
}

export function defaultDateForYear(ledgerYear: number): string {
  const today = todayInShanghai();
  return Number(today.slice(0, 4)) === ledgerYear ? today : '';
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value) || Number(value.slice(0, 4)) < 1) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function assertValidIsoDate(value: string, label = '日期'): string {
  if (!ISO_DATE_PATTERN.test(value) || Number(value.slice(0, 4)) < 1) {
    throw new Error(`请选择有效的${label}（格式为 YYYY-MM-DD）。`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`请选择真实有效的${label}。`);
  }
  return value;
}

export function isoDateToUtcMs(isoDate: string): number {
  if (!ISO_DATE_PATTERN.test(isoDate)) return NaN;
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return NaN;
  return Date.UTC(year, month - 1, day);
}

export function inventoryAgeDays(addedDate: string, today: string | number = todayInShanghai()): number {
  const start = isoDateToUtcMs(addedDate);
  const end = typeof today === 'number' ? today : isoDateToUtcMs(today);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.floor((end - start) / DAY_MS));
}

export function parseOptionalCents(value: string, label = '金额'): number | null {
  const text = value.trim();
  if (!text) return null;
  if (!AMOUNT_PATTERN.test(text)) {
    throw new Error(`${label}请填写非负数字，最多保留两位小数。`);
  }
  const [whole, decimal = ''] = text.split('.');
  const cents = Number(whole || '0') * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) {
    throw new Error(`${label}不能超过 900,000,000.00 元，请检查输入。`);
  }
  return cents;
}

export function parseRequiredCents(
  value: string,
  label = '金额',
  { positive = false, emptyMessage }: { positive?: boolean; emptyMessage?: string } = {},
): number {
  const text = value.trim();
  if (!text || !AMOUNT_PATTERN.test(text)) {
    throw new Error(
      emptyMessage
        ?? `${label}请填写${positive ? '大于 0 的' : '非负'}数字，最多保留两位小数。`,
    );
  }
  const [whole, decimal = ''] = text.split('.');
  const cents = Number(whole || '0') * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) {
    throw new Error(`${label}不能超过 900,000,000.00 元，请检查输入。`);
  }
  if (positive && cents <= 0) {
    throw new Error(`${label}必须大于 0。`);
  }
  return cents;
}

export type HistoricalSource = {
  key?: string;
  fileName?: string;
  fileHash?: string;
  sheet?: string;
  row?: number;
  rawRemark?: string;
  originalStatus?: string | null;
  originalProfitCents?: number | null;
  originalFinalIncomeCents?: number | null;
  differenceCents?: number | null;
};

export type Product = {
  id: number;
  ledgerYear?: number;
  source?: HistoricalSource | null;
  brand: string;
  style: string;
  sku: string;
  size: string;
  purchaseCents: number | null;
  rebateCents: number | null;
  saleCents: number | null;
  shippingCents: number | null;
  status: 'unsold' | 'sold';
  salePlatform: SalePlatform | null;
  addedDate: string;
  netCostCents: number | null;
  profitCents: number | null;
  roi: number | null;
  createdAt: string;
  updatedAt: string;
};

export const MONEY_META = [
  { key: 'purchase', centsKey: 'purchaseCents', label: '进价' },
  { key: 'rebate', centsKey: 'rebateCents', label: '返利' },
  { key: 'sale', centsKey: 'saleCents', label: '售价' },
  { key: 'shipping', centsKey: 'shippingCents', label: '运费' },
] as const;

export function profitRateOf(product: Product): number | null {
  if (typeof product.roi === 'number' && Number.isFinite(product.roi)) return product.roi;
  if (product.status !== 'sold' || product.profitCents === null || product.purchaseCents === null || product.rebateCents === null) return null;
  const netCost = product.purchaseCents - product.rebateCents;
  return netCost > 0 ? product.profitCents / netCost : null;
}
