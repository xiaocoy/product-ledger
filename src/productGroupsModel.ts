import {
  inventoryAgeDays,
  profitRateOf,
  type Product,
} from './LedgerTypes.ts';

export type ProductsViewMode = 'grouped' | 'flat';

export type ProductGroupSort =
  | 'recent'
  | 'added-asc'
  | 'unsold-desc'
  | 'count-desc'
  | 'inventory-desc'
  | 'profit-desc'
  | 'profit-asc'
  | 'rate-desc'
  | 'rate-asc'
  | 'oldest';

export type SizeCount = {
  size: string;
  label: string;
  count: number;
};

export type ProductGroup = {
  key: string;
  sku: string;
  hasSku: boolean;
  brand: string;
  style: string;
  variants: string[];
  representative: Product;
  products: Product[];
  totalCount: number;
  soldCount: number;
  unsoldCount: number;
  isSoldOut: boolean;
  backlogCount: number;
  maxUnsoldAgeDays: number | null;
  purchaseMinCents: number | null;
  purchaseMaxCents: number | null;
  purchaseSumCents: number;
  purchaseFilledCount: number;
  purchaseMissingCount: number;
  avgPurchaseCents: number | null;
  rebateSumCents: number;
  rebateMissingCount: number;
  unsoldNetCostCents: number;
  unsoldNetCostMissingCount: number;
  unsoldRebateSumCents: number;
  unsoldRebateMissingCount: number;
  soldNetCostCents: number;
  soldNetCostMissingCount: number;
  soldRebateSumCents: number;
  soldSaleCents: number;
  soldProfitCents: number;
  completeSoldCount: number;
  soldMissingCount: number;
  salesRoi: number | null;
  latestAddedDate: string;
  earliestAddedDate: string;
  latestId: number;
  earliestId: number;
  unsoldSizes: SizeCount[];
  soldSizes: SizeCount[];
  allSizes: SizeCount[];
};

const APPAREL_SIZE_ORDER: Record<string, number> = {
  XXXS: 1,
  '3XS': 1,
  XXS: 2,
  '2XS': 2,
  XS: 3,
  S: 4,
  M: 5,
  L: 6,
  XL: 7,
  XXL: 8,
  '2XL': 8,
  XXXL: 9,
  '3XL': 9,
  XXXXL: 10,
  '4XL': 10,
  XXXXXL: 11,
  '5XL': 11,
  F: 90,
  FREE: 90,
  OS: 90,
  均码: 90,
};

function parseLeadingShoeSize(raw: string): number | null {
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(raw);
  if (mixed) {
    const denom = Number(mixed[3]);
    if (denom > 0) return Number(mixed[1]) + Number(mixed[2]) / denom;
  }
  const simple = /^(\d+(?:\.\d+)?)(?:\s*(?:码|EU|US|UK|CM|MM))?$/i.exec(raw);
  if (simple) return Number(simple[1]);
  return null;
}

export function compareSizeLabels(a: string, b: string): number {
  const ta = a.trim();
  const tb = b.trim();
  if (!ta && !tb) return 0;
  if (!ta) return 1;
  if (!tb) return -1;

  const na = parseLeadingShoeSize(ta);
  const nb = parseLeadingShoeSize(tb);
  if (na !== null && nb !== null) {
    return (na - nb) || ta.localeCompare(tb, 'zh-CN', { numeric: true, sensitivity: 'base' });
  }
  if (na !== null) return -1;
  if (nb !== null) return 1;

  const oa = APPAREL_SIZE_ORDER[ta.toUpperCase().replace(/\s+/g, '')];
  const ob = APPAREL_SIZE_ORDER[tb.toUpperCase().replace(/\s+/g, '')];
  if (oa !== undefined && ob !== undefined) {
    return (oa - ob) || ta.localeCompare(tb, 'zh-CN', { sensitivity: 'base' });
  }
  if (oa !== undefined) return -1;
  if (ob !== undefined) return 1;

  return ta.localeCompare(tb, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

export function normalizeSkuKey(sku: string): string {
  return sku.trim().toUpperCase().replace(/\s+/g, '');
}

export function productGroupKey(product: Pick<Product, 'brand' | 'style' | 'sku'>): { key: string; hasSku: boolean } {
  const normSku = normalizeSkuKey(product.sku);
  if (normSku) return { key: `sku:${normSku}`, hasSku: true };
  const normBrand = product.brand.trim().toLocaleLowerCase();
  const normStyle = product.style.trim().toLocaleLowerCase();
  return { key: `bs:${normBrand}||${normStyle}`, hasSku: false };
}

function summarizeSizes(items: readonly Product[]): SizeCount[] {
  const map = new Map<string, { size: string; count: number }>();
  for (const item of items) {
    const trimmed = item.size.trim();
    const bucketKey = trimmed ? trimmed.toUpperCase().replace(/\s+/g, ' ') : '';
    const existing = map.get(bucketKey);
    if (existing) {
      existing.count++;
    } else {
      map.set(bucketKey, { size: trimmed, count: 1 });
    }
  }
  return [...map.values()]
    .sort((a, b) => compareSizeLabels(a.size, b.size))
    .map(entry => ({
      size: entry.size,
      label: entry.size || '未填码',
      count: entry.count,
    }));
}

function compareNullableNumber(a: number | null, b: number | null, direction: 'asc' | 'desc'): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === 'asc' ? a - b : b - a;
}

function compareItemsInGroup(a: Product, b: Product, groupSort: ProductGroupSort): number {
  // Unsold items always appear before sold items inside each group.
  const statusDiff = (a.status === 'sold' ? 1 : 0) - (b.status === 'sold' ? 1 : 0);
  if (statusDiff !== 0) return statusDiff;

  if (groupSort === 'added-asc') {
    return a.addedDate.localeCompare(b.addedDate) || a.id - b.id;
  }
  if (groupSort === 'oldest') {
    return a.id - b.id;
  }
  if (groupSort === 'profit-desc' || groupSort === 'profit-asc') {
    const diff = compareNullableNumber(a.profitCents, b.profitCents, groupSort === 'profit-asc' ? 'asc' : 'desc');
    if (diff !== 0) return diff;
  }
  if (groupSort === 'rate-desc' || groupSort === 'rate-asc') {
    const diff = compareNullableNumber(profitRateOf(a), profitRateOf(b), groupSort === 'rate-asc' ? 'asc' : 'desc');
    if (diff !== 0) return diff;
  }
  return b.addedDate.localeCompare(a.addedDate) || b.id - a.id;
}

function compareGroups(a: ProductGroup, b: ProductGroup, groupSort: ProductGroupSort): number {
  // Sold-out groups always sink to the bottom beneath active (unsold > 0) groups.
  const soldOutDiff = Number(a.isSoldOut) - Number(b.isSoldOut);
  if (soldOutDiff !== 0) return soldOutDiff;

  switch (groupSort) {
    case 'recent':
      return b.latestAddedDate.localeCompare(a.latestAddedDate) || b.latestId - a.latestId;
    case 'added-asc':
      return a.earliestAddedDate.localeCompare(b.earliestAddedDate) || a.earliestId - b.earliestId;
    case 'oldest':
      return a.earliestId - b.earliestId;
    case 'unsold-desc':
      return (b.unsoldCount - a.unsoldCount) || (b.totalCount - a.totalCount) || b.latestAddedDate.localeCompare(a.latestAddedDate) || b.latestId - a.latestId;
    case 'count-desc':
      return (b.totalCount - a.totalCount) || (b.unsoldCount - a.unsoldCount) || b.latestAddedDate.localeCompare(a.latestAddedDate) || b.latestId - a.latestId;
    case 'inventory-desc':
      return (b.unsoldNetCostCents - a.unsoldNetCostCents) || (b.unsoldCount - a.unsoldCount) || b.latestId - a.latestId;
    case 'profit-desc': {
      const av = a.completeSoldCount > 0 ? a.soldProfitCents : null;
      const bv = b.completeSoldCount > 0 ? b.soldProfitCents : null;
      return compareNullableNumber(av, bv, 'desc') || b.latestId - a.latestId;
    }
    case 'profit-asc': {
      const av = a.completeSoldCount > 0 ? a.soldProfitCents : null;
      const bv = b.completeSoldCount > 0 ? b.soldProfitCents : null;
      return compareNullableNumber(av, bv, 'asc') || a.earliestId - b.earliestId;
    }
    case 'rate-desc':
      return compareNullableNumber(a.salesRoi, b.salesRoi, 'desc') || b.latestId - a.latestId;
    case 'rate-asc':
      return compareNullableNumber(a.salesRoi, b.salesRoi, 'asc') || a.earliestId - b.earliestId;
  }
}

export function buildProductGroups({
  products,
  todayUtcMs,
  backlogDays,
  groupSort,
}: {
  products: readonly Product[];
  todayUtcMs: number;
  backlogDays: number;
  groupSort: ProductGroupSort;
}): ProductGroup[] {
  const buckets = new Map<string, { hasSku: boolean; items: Product[] }>();
  for (const product of products) {
    const { key, hasSku } = productGroupKey(product);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { hasSku, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push(product);
  }

  const groups: ProductGroup[] = [];
  for (const [key, { hasSku, items }] of buckets.entries()) {
    const sortedItems = [...items].sort((a, b) => compareItemsInGroup(a, b, groupSort));

    // Pick the most common (brand, style) pair; tie-break by highest id.
    const labelCounts = new Map<string, { brand: string; style: string; count: number; maxId: number; representative: Product }>();
    let skuDisplay = '';
    let skuMaxId = -1;

    let soldCount = 0;
    let unsoldCount = 0;
    let backlogCount = 0;
    let maxUnsoldAgeDays: number | null = null;

    let purchaseMinCents: number | null = null;
    let purchaseMaxCents: number | null = null;
    let purchaseSumBig = 0n;
    let purchaseFilledCount = 0;
    let purchaseMissingCount = 0;

    let rebateSumBig = 0n;
    let rebateMissingCount = 0;

    let unsoldNetCostBig = 0n;
    let unsoldNetCostMissingCount = 0;
    let unsoldRebateSumBig = 0n;
    let unsoldRebateMissingCount = 0;

    let soldNetCostBig = 0n;
    let soldNetCostMissingCount = 0;
    let soldRebateSumBig = 0n;
    let soldSaleBig = 0n;
    let completeSoldProfitBig = 0n;
    let completeSoldNetCostBig = 0n;
    let completeSoldCount = 0;

    let latestAddedDate = sortedItems[0]!.addedDate;
    let earliestAddedDate = sortedItems[0]!.addedDate;
    let latestId = sortedItems[0]!.id;
    let earliestId = sortedItems[0]!.id;

    const unsoldItems: Product[] = [];
    const soldItems: Product[] = [];

    for (const item of sortedItems) {
      const brand = item.brand.trim();
      const style = item.style.trim();
      const labelKey = `${brand.toLocaleLowerCase()}||${style.toLocaleLowerCase()}`;
      const existingLabel = labelCounts.get(labelKey);
      if (existingLabel) {
        existingLabel.count++;
        if (item.id > existingLabel.maxId) {
          existingLabel.brand = brand;
          existingLabel.style = style;
          existingLabel.maxId = item.id;
          existingLabel.representative = item;
        }
      } else {
        labelCounts.set(labelKey, { brand, style, count: 1, maxId: item.id, representative: item });
      }

      if (hasSku && item.sku.trim() && item.id > skuMaxId) {
        skuDisplay = item.sku.trim();
        skuMaxId = item.id;
      }

      if (item.addedDate > latestAddedDate) latestAddedDate = item.addedDate;
      if (item.addedDate < earliestAddedDate) earliestAddedDate = item.addedDate;
      if (item.id > latestId) latestId = item.id;
      if (item.id < earliestId) earliestId = item.id;

      if (item.purchaseCents !== null) {
        if (purchaseMinCents === null || item.purchaseCents < purchaseMinCents) purchaseMinCents = item.purchaseCents;
        if (purchaseMaxCents === null || item.purchaseCents > purchaseMaxCents) purchaseMaxCents = item.purchaseCents;
        purchaseSumBig += BigInt(item.purchaseCents);
        purchaseFilledCount++;
      } else {
        purchaseMissingCount++;
      }

      if (item.rebateCents !== null) {
        rebateSumBig += BigInt(item.rebateCents);
      } else {
        rebateMissingCount++;
      }

      if (item.status === 'sold') {
        soldCount++;
        soldItems.push(item);
        if (item.rebateCents !== null) soldRebateSumBig += BigInt(item.rebateCents);
        if (item.netCostCents !== null) soldNetCostBig += BigInt(item.netCostCents);
        else soldNetCostMissingCount++;
        if (item.saleCents !== null) soldSaleBig += BigInt(item.saleCents);
        if (item.profitCents !== null && item.netCostCents !== null) {
          completeSoldCount++;
          completeSoldProfitBig += BigInt(item.profitCents);
          completeSoldNetCostBig += BigInt(item.netCostCents);
        }
      } else {
        unsoldCount++;
        unsoldItems.push(item);
        if (item.rebateCents !== null) unsoldRebateSumBig += BigInt(item.rebateCents);
        const age = inventoryAgeDays(item.addedDate, todayUtcMs);
        if (maxUnsoldAgeDays === null || age > maxUnsoldAgeDays) maxUnsoldAgeDays = age;
        if (age > backlogDays) backlogCount++;
        if (item.netCostCents !== null) {
          unsoldNetCostBig += BigInt(item.netCostCents);
        } else {
          unsoldNetCostMissingCount++;
        }
        if (item.purchaseCents !== null && item.rebateCents === null) {
          unsoldRebateMissingCount++;
        }
      }
    }

    const sortedLabels = [...labelCounts.values()].sort((a, b) => (b.count - a.count) || (b.maxId - a.maxId));
    const canonical = sortedLabels[0]!;
    const variants = sortedLabels.map(entry => `${entry.brand || '未填品牌'} · ${entry.style || '未填款式'}`);

    groups.push({
      key,
      sku: skuDisplay,
      hasSku,
      brand: canonical.brand,
      style: canonical.style,
      variants,
      representative: canonical.representative,
      products: sortedItems,
      totalCount: sortedItems.length,
      soldCount,
      unsoldCount,
      isSoldOut: unsoldCount === 0,
      backlogCount,
      maxUnsoldAgeDays,
      purchaseMinCents,
      purchaseMaxCents,
      purchaseSumCents: Number(purchaseSumBig),
      purchaseFilledCount,
      purchaseMissingCount,
      avgPurchaseCents: purchaseFilledCount > 0 ? Math.round(Number(purchaseSumBig) / purchaseFilledCount) : null,
      rebateSumCents: Number(rebateSumBig),
      rebateMissingCount,
      unsoldNetCostCents: Number(unsoldNetCostBig),
      unsoldNetCostMissingCount,
      unsoldRebateSumCents: Number(unsoldRebateSumBig),
      unsoldRebateMissingCount,
      soldNetCostCents: Number(soldNetCostBig),
      soldNetCostMissingCount,
      soldRebateSumCents: Number(soldRebateSumBig),
      soldSaleCents: Number(soldSaleBig),
      soldProfitCents: Number(completeSoldProfitBig),
      completeSoldCount,
      soldMissingCount: soldCount - completeSoldCount,
      salesRoi: completeSoldCount > 0 && completeSoldNetCostBig > 0n
        ? Number(completeSoldProfitBig) / Number(completeSoldNetCostBig)
        : null,
      latestAddedDate,
      earliestAddedDate,
      latestId,
      earliestId,
      unsoldSizes: summarizeSizes(unsoldItems),
      soldSizes: summarizeSizes(soldItems),
      allSizes: summarizeSizes(sortedItems),
    });
  }

  return groups.sort((a, b) => compareGroups(a, b, groupSort));
}
