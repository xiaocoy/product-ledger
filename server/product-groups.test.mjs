import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LedgerStore, MAX_CENTS } from './store.mjs';
import { isoDateToUtcMs } from '../src/LedgerTypes.ts';
import {
  buildProductGroups,
  compareSizeLabels,
  productGroupKey,
} from '../src/productGroupsModel.ts';

function makeProduct(overrides = {}) {
  const purchaseCents = overrides.purchaseCents === undefined ? 30000 : overrides.purchaseCents;
  const rebateCents = overrides.rebateCents === undefined ? 1000 : overrides.rebateCents;
  const saleCents = overrides.saleCents === undefined ? null : overrides.saleCents;
  const shippingCents = overrides.shippingCents === undefined ? null : overrides.shippingCents;
  const status = overrides.status ?? 'unsold';
  const netCostCents = status === 'sold'
    ? (purchaseCents !== null && rebateCents !== null ? purchaseCents - rebateCents : null)
    : (purchaseCents !== null ? purchaseCents - (rebateCents ?? 0) : null);
  const profitCents = status === 'sold' && [purchaseCents, rebateCents, saleCents, shippingCents].every(v => v !== null)
    ? saleCents - purchaseCents + rebateCents - shippingCents
    : null;
  const roi = profitCents !== null && netCostCents !== null && netCostCents > 0 ? profitCents / netCostCents : null;
  return {
    id: 1,
    ledgerYear: 2026,
    source: null,
    brand: '安踏',
    style: '欧文一代',
    sku: 'ANTA-001',
    size: '42',
    purchaseCents,
    rebateCents,
    saleCents,
    shippingCents,
    status,
    salePlatform: status === 'sold' ? 'dewu' : null,
    addedDate: '2026-12-01',
    netCostCents,
    profitCents,
    roi,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

test('分组键按标准化货号归组，空货号回退品牌+款式', () => {
  assert.deepEqual(productGroupKey({ brand: 'Nike', style: 'Dunk', sku: ' dd1391-100 ' }), {
    key: 'sku:DD1391-100',
    hasSku: true,
  });
  assert.deepEqual(productGroupKey({ brand: '耐克', style: 'Dunk 低帮', sku: 'DD1391 100' }), {
    key: 'sku:DD1391100',
    hasSku: true,
  });
  assert.deepEqual(productGroupKey({ brand: '安踏', style: '袜子', sku: '   ' }), {
    key: 'bs:安踏||袜子',
    hasSku: false,
  });
});

test('自然尺码排序正确排列鞋码、服装码与空白尺码', () => {
  const raw = ['', 'XXL', '44', 'M', '40.5', '42 2/3', 'S', '均码', '39', '42', 'L'];
  const sorted = [...raw].sort(compareSizeLabels);
  assert.deepEqual(sorted, ['39', '40.5', '42', '42 2/3', '44', 'S', 'M', 'L', 'XXL', '均码', '']);
});

test('单件与多件均统一生成父组，已售完款式沉底，组内未售始终排在已售前面', () => {
  const todayUtcMs = isoDateToUtcMs('2026-12-06');
  const products = [
    // 已售罄款（最新日期 12-06，但应沉底）
    makeProduct({ id: 10, sku: 'SOLD-OUT', style: '已售完新款', status: 'sold', purchaseCents: 20000, rebateCents: 0, saleCents: 26000, shippingCents: 1000, addedDate: '2026-12-06' }),
    // 混合款（2 已售 + 2 未售，进价/返利/尺码不同）
    makeProduct({ id: 1, sku: 'MIX-1', style: '混合款', size: '43', status: 'sold', purchaseCents: 30000, rebateCents: 1000, saleCents: 40000, shippingCents: 1000, addedDate: '2026-12-05' }),
    makeProduct({ id: 2, sku: 'MIX-1', style: '混合款', size: '42', status: 'unsold', purchaseCents: 28000, rebateCents: 500, addedDate: '2026-10-20' }),
    makeProduct({ id: 3, sku: 'MIX-1', style: '混合款', size: '42', status: 'unsold', purchaseCents: 32000, rebateCents: null, addedDate: '2026-12-02' }),
    makeProduct({ id: 4, sku: 'mix-1', style: '混合款', size: '44', status: 'sold', purchaseCents: 30000, rebateCents: 2000, saleCents: 35000, shippingCents: 1000, addedDate: '2026-12-04' }),
    // 单件在库款（也统一生成父组）
    makeProduct({ id: 5, sku: 'SINGLE-1', style: '单件款', size: 'L', status: 'unsold', purchaseCents: 15000, rebateCents: 0, addedDate: '2026-12-03' }),
    // 空货号两件（按品牌+款式归入同组，已售罄）
    makeProduct({ id: 6, sku: '', brand: '李宁', style: '无货号旧款', size: '41', status: 'sold', purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0, addedDate: '2026-11-01' }),
    makeProduct({ id: 7, sku: '', brand: '李宁', style: '无货号旧款', size: '42', status: 'sold', purchaseCents: 0, rebateCents: 0, saleCents: null, shippingCents: null, addedDate: '2026-11-02' }),
  ];

  const groups = buildProductGroups({ products, todayUtcMs, backlogDays: 35, groupSort: 'recent' });
  assert.equal(groups.length, 4);

  // 前 2 组在库（MIX-1 最新 12-05 > SINGLE-1 12-03），后 2 组已售罄沉底（SOLD-OUT 12-06 > 无货号 11-02）
  assert.deepEqual(groups.map(g => g.key), ['sku:MIX-1', 'sku:SINGLE-1', 'sku:SOLD-OUT', 'bs:李宁||无货号旧款']);
  assert.equal(groups[0].isSoldOut, false);
  assert.equal(groups[1].isSoldOut, false);
  assert.equal(groups[1].totalCount, 1);
  assert.equal(groups[2].isSoldOut, true);
  assert.equal(groups[3].isSoldOut, true);

  // MIX-1 组内未售（id 3, 2）必须排在已售（id 1, 4）前面
  const mix = groups[0];
  assert.deepEqual(mix.products.map(p => [p.id, p.status]), [
    [3, 'unsold'],
    [2, 'unsold'],
    [1, 'sold'],
    [4, 'sold'],
  ]);
  assert.equal(mix.backlogCount, 1); // 2026-10-20 距 12-06 为 47 天 > 35
  assert.equal(mix.maxUnsoldAgeDays, 47);
  assert.equal(mix.purchaseMinCents, 28000);
  assert.equal(mix.purchaseMaxCents, 32000);
  assert.equal(mix.avgPurchaseCents, 30000);
  assert.equal(mix.unsoldNetCostCents, 27500 + 32000);
  assert.equal(mix.unsoldRebateSumCents, 500);
  assert.equal(mix.soldRebateSumCents, 3000);
  assert.equal(mix.unsoldRebateMissingCount, 1);
  // 已售两件净成本：29000 + 28000 = 57000；利润：10000 + 6000 = 16000
  assert.equal(mix.soldProfitCents, 16000);
  assert.equal(mix.soldNetCostCents, 57000);
  assert.ok(Math.abs(mix.salesRoi - 16000 / 57000) < 1e-12);
  assert.deepEqual(mix.unsoldSizes, [{ size: '42', label: '42', count: 2 }]);
  assert.deepEqual(mix.soldSizes, [
    { size: '43', label: '43', count: 1 },
    { size: '44', label: '44', count: 1 },
  ]);

  // 0 元已售净成本不误判为缺失
  const zeroGroup = groups[3];
  assert.equal(zeroGroup.soldNetCostCents, 0);
  assert.equal(zeroGroup.soldNetCostMissingCount, 0);
  assert.equal(zeroGroup.completeSoldCount, 1);
  assert.equal(zeroGroup.soldMissingCount, 1);
});

test('同货号多种品牌/款式写法选频次最高（并列取最新 id）并保留 variants 提示', () => {
  const products = [
    makeProduct({ id: 1, sku: 'V-1', brand: 'Nike', style: '老写法' }),
    makeProduct({ id: 2, sku: 'V-1', brand: '耐克', style: '标准写法' }),
    makeProduct({ id: 3, sku: 'V-1', brand: '耐克', style: '标准写法' }),
  ];
  const [group] = buildProductGroups({
    products,
    todayUtcMs: isoDateToUtcMs('2026-12-06'),
    backlogDays: 35,
    groupSort: 'recent',
  });
  assert.equal(group.brand, '耐克');
  assert.equal(group.style, '标准写法');
  assert.equal(group.representative.id, 3);
  assert.deepEqual(group.variants, ['耐克 · 标准写法', 'Nike · 老写法']);
});

test('分组汇总与 LedgerStore.summary 金额口径及大额 BigInt 累加完全一致', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-group-test-'));
  const store = new LedgerStore({ dataDir: dir, seedPath: null });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.create({ brand: 'A', style: '大额1', sku: 'BIG', size: '42', purchaseCents: MAX_CENTS, rebateCents: 0, saleCents: null, shippingCents: null });
  store.create({ brand: 'A', style: '大额1', sku: 'BIG', size: '43', purchaseCents: MAX_CENTS, rebateCents: 500, saleCents: null, shippingCents: null });
  const sold = store.create({ brand: 'B', style: '已售', sku: 'S1', size: '41', purchaseCents: 40000, rebateCents: 2000, saleCents: 52000, shippingCents: 1500 });
  store.changeStatus(sold.id, { status: 'sold', expectedStatus: 'unsold', salePlatform: 'xianyu' });

  const list = store.list();
  const summary = store.summary();
  const groups = buildProductGroups({
    products: list,
    todayUtcMs: isoDateToUtcMs('2026-12-06'),
    backlogDays: 35,
    groupSort: 'inventory-desc',
  });

  const totalInventory = groups.reduce((s, g) => s + g.unsoldNetCostCents, 0);
  const totalSoldProfit = groups.reduce((s, g) => s + g.soldProfitCents, 0);
  assert.equal(totalInventory, summary.metrics.inventory.cents);
  assert.equal(totalSoldProfit, summary.metrics.salesProfit.cents);
  assert.equal(groups[0].key, 'sku:BIG');
  assert.equal(groups[1].key, 'sku:S1');
});
