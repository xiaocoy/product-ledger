import { isValidIsoDate, type SalePlatform } from './LedgerTypes.ts';
export { isValidIsoDate };

export type PurchaseStatProduct = {
  id: number;
  brand: string;
  style: string;
  sku: string;
  size: string;
  purchaseCents: number | null;
  rebateCents: number | null;
  status: 'unsold' | 'sold';
  salePlatform: SalePlatform | null;
  addedDate: string;
  netCostCents: number | null;
};

export type PurchaseMetricMode = 'net' | 'purchase';
export type PurchaseChartType = 'bar' | 'line';
export type PurchaseSortMode = 'date-desc' | 'date-asc' | 'net-desc' | 'purchase-desc' | 'count-desc';
export type DateRangePreset = 'all' | 'today' | 'last7' | 'last30' | 'thisMonth' | 'fullYear' | 'custom';

export type PurchaseTableItem =
  | { kind: 'day'; row: DailyPurchaseRow }
  | { kind: 'empty-group'; key: string; startDate: string; endDate: string; contiguous: boolean; rows: DailyPurchaseRow[] };

export type DailyPurchaseRow = {
  date: string;
  isEmpty: boolean;
  totalCount: number;
  soldCount: number;
  unsoldCount: number;
  netCostCents: number;
  netCostEligibleCount: number;
  netCostMissingCount: number;
  netCostRebateMissingCount: number;
  purchaseCents: number;
  purchaseEligibleCount: number;
  purchaseMissingCount: number;
  rebateCents: number;
  rebateMissingCount: number;
  products: PurchaseStatProduct[];
};

export type PurchaseStageSummary = {
  totalCount: number;
  soldCount: number;
  unsoldCount: number;
  activeDays: number;
  spanDays: number;
  emptyDaysInSpan: number;
  rangeStart: string | null;
  rangeEnd: string | null;
  emptyFillCapped: boolean;
  netCostCents: number;
  netCostEligibleCount: number;
  netCostMissingCount: number;
  netCostRebateMissingCount: number;
  purchaseCents: number;
  purchaseEligibleCount: number;
  purchaseMissingCount: number;
  rebateCents: number;
  rebateMissingCount: number;
  avgNetPerItemCents: number | null;
  avgPurchasePerItemCents: number | null;
  avgNetPerActiveDayCents: number | null;
  avgNetPerSpanDayCents: number | null;
  avgPurchasePerActiveDayCents: number | null;
  avgPurchasePerSpanDayCents: number | null;
  rebateRatio: number | null;
  peakNetDay: DailyPurchaseRow | null;
  peakPurchaseDay: DailyPurchaseRow | null;
};

export type PurchaseStatsResult = {
  invalidRange: boolean;
  filteredProducts: PurchaseStatProduct[];
  chartRows: DailyPurchaseRow[];
  tableRows: DailyPurchaseRow[];
  summary: PurchaseStageSummary;
};

export const MAX_EMPTY_FILL_DAYS = 400;

const DAY_MS = 86_400_000;
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function addIsoDays(isoDate: string, deltaDays: number): string {
  const utc = Date.parse(`${isoDate}T00:00:00Z`);
  return new Date(utc + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

export function diffIsoDaysInclusive(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  return Math.floor((end - start) / DAY_MS) + 1;
}

export function weekdayLabel(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return '';
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return WEEKDAY_LABELS[day] ?? '';
}

export function defaultPresetForYear(ledgerYear: number, today: string): 'last7' | 'all' {
  return isValidIsoDate(today) && Number(today.slice(0, 4)) === ledgerYear ? 'last7' : 'all';
}

export function groupDailyTableRows(rows: readonly DailyPurchaseRow[]): PurchaseTableItem[] {
  const items: PurchaseTableItem[] = [];
  let buffer: DailyPurchaseRow[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      items.push({ kind: 'day', row: buffer[0]! });
    } else {
      let minDate = buffer[0]!.date;
      let maxDate = buffer[0]!.date;
      for (const row of buffer) {
        if (row.date < minDate) minDate = row.date;
        if (row.date > maxDate) maxDate = row.date;
      }
      const contiguous = isValidIsoDate(minDate) && isValidIsoDate(maxDate)
        && diffIsoDaysInclusive(minDate, maxDate) === buffer.length;
      items.push({
        kind: 'empty-group',
        key: `${minDate}..${maxDate}:${buffer.length}`,
        startDate: minDate,
        endDate: maxDate,
        contiguous,
        rows: buffer,
      });
    }
    buffer = [];
  };

  for (const row of rows) {
    if (row.isEmpty) {
      buffer.push(row);
    } else {
      flush();
      items.push({ kind: 'day', row });
    }
  }
  flush();
  return items;
}

export function presetRange(
  preset: Exclude<DateRangePreset, 'custom'>,
  ledgerYear: number,
  today: string,
): { startDate: string; endDate: string } {
  if (preset === 'all') return { startDate: '', endDate: '' };
  if (preset === 'today') return { startDate: today, endDate: today };
  if (preset === 'last7') return { startDate: addIsoDays(today, -6), endDate: today };
  if (preset === 'last30') return { startDate: addIsoDays(today, -29), endDate: today };
  if (preset === 'thisMonth') return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  return { startDate: `${ledgerYear}-01-01`, endDate: `${ledgerYear}-12-31` };
}

export function detectPreset(
  startDate: string,
  endDate: string,
  ledgerYear: number,
  today: string,
): DateRangePreset {
  if (!startDate && !endDate) return 'all';
  const currentYear = Number(today.slice(0, 4));
  const candidates: Exclude<DateRangePreset, 'custom' | 'all'>[] = currentYear === ledgerYear
    ? ['today', 'last7', 'last30', 'thisMonth']
    : ['fullYear'];
  for (const candidate of candidates) {
    const expected = presetRange(candidate, ledgerYear, today);
    if (expected.startDate === startDate && expected.endDate === endDate) return candidate;
  }
  return 'custom';
}

function createEmptyDayRow(date: string): DailyPurchaseRow {
  return {
    date,
    isEmpty: true,
    totalCount: 0,
    soldCount: 0,
    unsoldCount: 0,
    netCostCents: 0,
    netCostEligibleCount: 0,
    netCostMissingCount: 0,
    netCostRebateMissingCount: 0,
    purchaseCents: 0,
    purchaseEligibleCount: 0,
    purchaseMissingCount: 0,
    rebateCents: 0,
    rebateMissingCount: 0,
    products: [],
  };
}

function roundDiv(numerator: bigint, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round(Number(numerator) / denominator);
}

function resolveNetCostCents(product: PurchaseStatProduct): number | null {
  if (typeof product.netCostCents === 'number' && Number.isSafeInteger(product.netCostCents)) {
    return product.netCostCents;
  }
  if (product.purchaseCents === null) return null;
  if (product.status === 'sold') {
    return product.rebateCents === null ? null : product.purchaseCents - product.rebateCents;
  }
  return product.purchaseCents - (product.rebateCents ?? 0);
}

function pickPeak(rows: DailyPurchaseRow[], selector: (row: DailyPurchaseRow) => number): DailyPurchaseRow | null {
  let best: DailyPurchaseRow | null = null;
  for (const row of rows) {
    if (row.isEmpty) continue;
    const value = selector(row);
    if (!best || value > selector(best) || (value === selector(best) && row.date > best.date)) {
      best = row;
    }
  }
  return best;
}

export function buildPurchaseStats({
  products,
  ledgerYear,
  today,
  startDate,
  endDate,
  includeEmptyDays,
  sortMode,
}: {
  products: readonly PurchaseStatProduct[];
  ledgerYear: number;
  today: string;
  startDate: string;
  endDate: string;
  includeEmptyDays: boolean;
  sortMode: PurchaseSortMode;
}): PurchaseStatsResult {
  const validStart = startDate && isValidIsoDate(startDate) ? startDate : '';
  const validEnd = endDate && isValidIsoDate(endDate) ? endDate : '';
  const invalidRange = Boolean(validStart && validEnd && validStart > validEnd);

  if (invalidRange) {
    return {
      invalidRange: true,
      filteredProducts: [],
      chartRows: [],
      tableRows: [],
      summary: {
        totalCount: 0,
        soldCount: 0,
        unsoldCount: 0,
        activeDays: 0,
        spanDays: 0,
        emptyDaysInSpan: 0,
        rangeStart: validStart,
        rangeEnd: validEnd,
        emptyFillCapped: false,
        netCostCents: 0,
        netCostEligibleCount: 0,
        netCostMissingCount: 0,
        netCostRebateMissingCount: 0,
        purchaseCents: 0,
        purchaseEligibleCount: 0,
        purchaseMissingCount: 0,
        rebateCents: 0,
        rebateMissingCount: 0,
        avgNetPerItemCents: null,
        avgPurchasePerItemCents: null,
        avgNetPerActiveDayCents: null,
        avgNetPerSpanDayCents: null,
        avgPurchasePerActiveDayCents: null,
        avgPurchasePerSpanDayCents: null,
        rebateRatio: null,
        peakNetDay: null,
        peakPurchaseDay: null,
      },
    };
  }

  const filteredProducts = products.filter(product => {
    const date = product.addedDate;
    if (validStart && date < validStart) return false;
    if (validEnd && date > validEnd) return false;
    return true;
  });

  type Accumulator = {
    date: string;
    totalCount: number;
    soldCount: number;
    unsoldCount: number;
    netCostBig: bigint;
    netCostEligibleCount: number;
    netCostMissingCount: number;
    netCostRebateMissingCount: number;
    purchaseBig: bigint;
    purchaseEligibleCount: number;
    purchaseMissingCount: number;
    rebateBig: bigint;
    rebateMissingCount: number;
    products: PurchaseStatProduct[];
  };

  const dayMap = new Map<string, Accumulator>();
  let soldCount = 0;
  let netCostBig = 0n;
  let netCostEligibleCount = 0;
  let netCostMissingCount = 0;
  let netCostRebateMissingCount = 0;
  let purchaseBig = 0n;
  let purchaseEligibleCount = 0;
  let purchaseMissingCount = 0;
  let rebateBig = 0n;
  let rebateMissingCount = 0;

  for (const product of filteredProducts) {
    const date = product.addedDate;
    let acc = dayMap.get(date);
    if (!acc) {
      acc = {
        date,
        totalCount: 0,
        soldCount: 0,
        unsoldCount: 0,
        netCostBig: 0n,
        netCostEligibleCount: 0,
        netCostMissingCount: 0,
        netCostRebateMissingCount: 0,
        purchaseBig: 0n,
        purchaseEligibleCount: 0,
        purchaseMissingCount: 0,
        rebateBig: 0n,
        rebateMissingCount: 0,
        products: [],
      };
      dayMap.set(date, acc);
    }

    acc.totalCount++;
    acc.products.push(product);
    if (product.status === 'sold') {
      acc.soldCount++;
      soldCount++;
    } else {
      acc.unsoldCount++;
    }

    if (product.purchaseCents !== null) {
      const value = BigInt(product.purchaseCents);
      acc.purchaseBig += value;
      acc.purchaseEligibleCount++;
      purchaseBig += value;
      purchaseEligibleCount++;
    } else {
      acc.purchaseMissingCount++;
      purchaseMissingCount++;
    }

    if (product.rebateCents !== null) {
      const value = BigInt(product.rebateCents);
      acc.rebateBig += value;
      rebateBig += value;
    } else {
      acc.rebateMissingCount++;
      rebateMissingCount++;
    }

    const netCost = resolveNetCostCents(product);
    if (netCost !== null) {
      const value = BigInt(netCost);
      acc.netCostBig += value;
      acc.netCostEligibleCount++;
      netCostBig += value;
      netCostEligibleCount++;
      if (product.status === 'unsold' && product.rebateCents === null) {
        acc.netCostRebateMissingCount++;
        netCostRebateMissingCount++;
      }
    } else {
      acc.netCostMissingCount++;
      netCostMissingCount++;
    }
  }

  const activeRowsAsc: DailyPurchaseRow[] = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(acc => ({
      date: acc.date,
      isEmpty: false,
      totalCount: acc.totalCount,
      soldCount: acc.soldCount,
      unsoldCount: acc.unsoldCount,
      netCostCents: Number(acc.netCostBig),
      netCostEligibleCount: acc.netCostEligibleCount,
      netCostMissingCount: acc.netCostMissingCount,
      netCostRebateMissingCount: acc.netCostRebateMissingCount,
      purchaseCents: Number(acc.purchaseBig),
      purchaseEligibleCount: acc.purchaseEligibleCount,
      purchaseMissingCount: acc.purchaseMissingCount,
      rebateCents: Number(acc.rebateBig),
      rebateMissingCount: acc.rebateMissingCount,
      products: [...acc.products].sort((a, b) => a.id - b.id),
    }));

  const earliestActive = activeRowsAsc[0]?.date ?? null;
  const latestActive = activeRowsAsc.at(-1)?.date ?? null;
  const isCurrentYear = isValidIsoDate(today) && Number(today.slice(0, 4)) === ledgerYear;

  let rangeStart: string | null = null;
  let rangeEnd: string | null = null;
  if (validStart && validEnd) {
    rangeStart = validStart;
    rangeEnd = validEnd;
  } else if (validStart) {
    rangeStart = validStart;
    if (latestActive && latestActive >= validStart) {
      rangeEnd = isCurrentYear && today > latestActive ? today : latestActive;
    } else {
      rangeEnd = isCurrentYear && today >= validStart ? today : validStart;
    }
  } else if (validEnd) {
    rangeEnd = validEnd;
    rangeStart = earliestActive && earliestActive <= validEnd ? earliestActive : validEnd;
  } else if (earliestActive && latestActive) {
    rangeStart = earliestActive;
    rangeEnd = isCurrentYear && today > latestActive && earliestActive <= today ? today : latestActive;
  }

  const activeDays = activeRowsAsc.length;
  const spanDays = rangeStart && rangeEnd && isValidIsoDate(rangeStart) && isValidIsoDate(rangeEnd) && rangeStart <= rangeEnd
    ? diffIsoDaysInclusive(rangeStart, rangeEnd)
    : activeDays;
  const emptyDaysInSpan = Math.max(0, spanDays - activeDays);
  const emptyFillCapped = includeEmptyDays && spanDays > MAX_EMPTY_FILL_DAYS;

  let chartRows: DailyPurchaseRow[];
  if (includeEmptyDays && !emptyFillCapped && rangeStart && rangeEnd && spanDays > 0) {
    const activeByDate = new Map(activeRowsAsc.map(row => [row.date, row]));
    chartRows = [];
    for (let index = 0; index < spanDays; index++) {
      const date = addIsoDays(rangeStart, index);
      chartRows.push(activeByDate.get(date) ?? createEmptyDayRow(date));
    }
  } else {
    chartRows = activeRowsAsc;
  }

  const tableRows = [...chartRows].sort((a, b) => {
    if (sortMode === 'date-desc') return b.date.localeCompare(a.date);
    if (sortMode === 'date-asc') return a.date.localeCompare(b.date);
    if (sortMode === 'net-desc') return (b.netCostCents - a.netCostCents) || (b.totalCount - a.totalCount) || b.date.localeCompare(a.date);
    if (sortMode === 'purchase-desc') return (b.purchaseCents - a.purchaseCents) || (b.totalCount - a.totalCount) || b.date.localeCompare(a.date);
    return (b.totalCount - a.totalCount) || (b.netCostCents - a.netCostCents) || b.date.localeCompare(a.date);
  });

  const netCostCents = Number(netCostBig);
  const purchaseCents = Number(purchaseBig);
  const rebateCents = Number(rebateBig);
  const peakNetDay = pickPeak(activeRowsAsc, row => row.netCostCents);
  const peakPurchaseDay = pickPeak(activeRowsAsc, row => row.purchaseCents);

  return {
    invalidRange: false,
    filteredProducts,
    chartRows,
    tableRows,
    summary: {
      totalCount: filteredProducts.length,
      soldCount,
      unsoldCount: filteredProducts.length - soldCount,
      activeDays,
      spanDays,
      emptyDaysInSpan,
      rangeStart,
      rangeEnd,
      emptyFillCapped,
      netCostCents,
      netCostEligibleCount,
      netCostMissingCount,
      netCostRebateMissingCount,
      purchaseCents,
      purchaseEligibleCount,
      purchaseMissingCount,
      rebateCents,
      rebateMissingCount,
      avgNetPerItemCents: roundDiv(netCostBig, netCostEligibleCount),
      avgPurchasePerItemCents: roundDiv(purchaseBig, purchaseEligibleCount),
      avgNetPerActiveDayCents: roundDiv(netCostBig, activeDays),
      avgNetPerSpanDayCents: roundDiv(netCostBig, spanDays),
      avgPurchasePerActiveDayCents: roundDiv(purchaseBig, activeDays),
      avgPurchasePerSpanDayCents: roundDiv(purchaseBig, spanDays),
      rebateRatio: purchaseCents > 0 ? rebateCents / purchaseCents : null,
      peakNetDay,
      peakPurchaseDay,
    },
  };
}
