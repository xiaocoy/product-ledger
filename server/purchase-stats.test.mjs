import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';
import {
  addIsoDays, buildPurchaseStats, defaultPresetForYear, detectPreset,
  groupDailyTableRows, MAX_EMPTY_FILL_DAYS, presetRange,
} from '../src/purchaseStatsModel.ts';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-purchase-stats-'));
  const distDir = path.join(dataDir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><div id="root"></div>');
  const ledger = createApp({ dataDir, seedPath: null, distDir });
  const server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    ledger.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-purchase-stats-')) {
      throw new Error('进货统计测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return { store: ledger.store, base };
}

test('GET /purchases 返回前端入口页并与 /dashboard 一致', async t => {
  const f = await fixture(t);
  const purchasesRes = await fetch(`${f.base}/purchases`);
  const dashboardRes = await fetch(`${f.base}/dashboard`);
  assert.equal(purchasesRes.status, 200);
  assert.equal(await purchasesRes.text(), await dashboardRes.text());
});

test('buildPurchaseStats 全量统计与 LedgerStore.summary 口径完全一致（含待补与历史已售）', async t => {
  const f = await fixture(t);
  f.store.createYear(2025);
  // 已售完整：净成本 290.00
  const soldComplete = f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-10', brand: '安踏', style: '欧文一代', sku: 'A1', size: '43',
    purchaseCents: 30_000, rebateCents: 1_000, saleCents: 38_000, shippingCents: 220, status: 'unsold',
  });
  f.store.changeStatus(soldComplete.id, { status: 'sold', expectedStatus: 'unsold', ledgerYear: 2026, salePlatform: 'dewu' });
  // 未售有返利：净成本 185.00
  f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-10', brand: '安踏', style: '欧文一代', sku: 'A2', size: '44',
    purchaseCents: 20_000, rebateCents: 1_500, saleCents: null, shippingCents: null,
  });
  // 未售返利待补：净成本暂按进价 250.00，netCostRebateMissingCount = 1
  f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-12', brand: '耐克', style: 'AJ1', sku: 'N1', size: '42',
    purchaseCents: 25_000, rebateCents: null, saleCents: null, shippingCents: null,
  });
  // 未售进价待补
  f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-12', brand: '李宁', style: '韦德之道', sku: 'L1', size: '43',
    purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: null,
  });
  // 历史已售缺返利：不计入净成本，计入原进价
  f.store.commitHistory({
    importKey: 'purchase-stats-hist',
    fileName: 'hist.xlsx',
    products: [{
      ledgerYear: 2026, addedDate: '2025-12-31', brand: '阿迪', style: '历史款', sku: 'AD1', size: '44',
      purchaseCents: 40_000, rebateCents: null, saleCents: 50_000, shippingCents: 200, status: 'sold',
      source: { key: 'purchase-stats-hist:1' },
    }],
  });
  // 查验退回（继续转卖保留原日期；退回原渠道删除不计入）
  const keepItem = f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-08', brand: '匹克', style: '态极', sku: 'P1', size: '42',
    purchaseCents: 15_000, rebateCents: 500, saleCents: null, shippingCents: null,
  });
  f.store.returnProduct(keepItem.id, { ledgerYear: 2026, disposition: 'keep', date: '2026-11-20', outboundShippingCents: 800 });
  const refundItem = f.store.create({
    ledgerYear: 2026, addedDate: '2026-11-09', brand: '乔丹', style: '退回款', sku: 'Q1', size: '41',
    purchaseCents: 18_000, rebateCents: 0, saleCents: null, shippingCents: null,
  });
  f.store.returnProduct(refundItem.id, { ledgerYear: 2026, disposition: 'refund', date: '2026-11-20', outboundShippingCents: 0 });
  // 2025 年数据不应混入 2026
  f.store.create({
    ledgerYear: 2025, addedDate: '2025-06-01', brand: '旧年', style: '款', sku: 'O1', size: '40',
    purchaseCents: 99_900, rebateCents: 0, saleCents: null, shippingCents: null,
  });

  const products = f.store.list(2026);
  const storeSummary = f.store.summary(2026);
  const stats = buildPurchaseStats({
    products,
    ledgerYear: 2026,
    today: '2026-12-06',
    startDate: '',
    endDate: '',
    includeEmptyDays: false,
    sortMode: 'date-desc',
  });

  assert.equal(stats.invalidRange, false);
  assert.equal(stats.summary.totalCount, storeSummary.counts.total);
  assert.equal(stats.summary.soldCount, storeSummary.counts.sold);
  assert.equal(stats.summary.unsoldCount, storeSummary.counts.unsold);
  assert.equal(stats.summary.netCostCents, storeSummary.metrics.netPurchase.cents);
  assert.equal(stats.summary.netCostMissingCount, storeSummary.metrics.netPurchase.missingCount);
  assert.equal(stats.summary.netCostRebateMissingCount, storeSummary.metrics.netPurchase.rebateMissingCount);
  assert.equal(stats.summary.purchaseCents, storeSummary.metrics.purchase.cents);
  assert.equal(stats.summary.purchaseMissingCount, storeSummary.metrics.purchase.missingCount);
  assert.equal(stats.summary.rebateCents, storeSummary.metrics.rebate.cents);
  assert.equal(stats.summary.rebateMissingCount, storeSummary.metrics.rebate.missingCount);
  assert.equal(stats.summary.activeDays, 4, '包含跨年 addedDate 2025-12-31 与 11-08/11-10/11-12，不含已退回删除的 11-09');
  assert.equal(stats.tableRows[0].date, '2026-11-12');
  assert.equal(stats.tableRows.at(-1).date, '2025-12-31');
  assert.equal(stats.summary.peakNetDay?.date, '2026-11-10');
  assert.equal(stats.summary.peakNetDay?.netCostCents, 47_500);
  assert.equal(stats.summary.peakPurchaseDay?.date, '2026-11-10');
  assert.equal(stats.summary.peakPurchaseDay?.purchaseCents, 50_000);
});

test('日期筛选、空日期补齐、排序、400 天上限保护与非法倒挂区间', () => {
  const sample = [
    { id: 1, brand: 'A', style: 'S1', sku: '', size: '42', purchaseCents: 20_000, rebateCents: 1_000, status: 'sold', salePlatform: 'dewu', addedDate: '2026-12-01', netCostCents: 19_000 },
    { id: 2, brand: 'B', style: 'S2', sku: '', size: '43', purchaseCents: 10_000, rebateCents: 500, status: 'unsold', salePlatform: null, addedDate: '2026-12-04', netCostCents: 9_500 },
    { id: 3, brand: 'C', style: 'S3', sku: '', size: '44', purchaseCents: 12_000, rebateCents: 0, status: 'unsold', salePlatform: null, addedDate: '2026-12-04', netCostCents: 12_000 },
    { id: 4, brand: 'D', style: 'S4', sku: '', size: '44', purchaseCents: 50_000, rebateCents: 2_000, status: 'unsold', salePlatform: null, addedDate: '2026-11-15', netCostCents: 48_000 },
  ];

  // 快捷预设
  assert.deepEqual(presetRange('last7', 2026, '2026-12-06'), { startDate: '2026-11-30', endDate: '2026-12-06' });
  assert.equal(detectPreset('2026-11-30', '2026-12-06', 2026, '2026-12-06'), 'last7');
  assert.equal(detectPreset('2026-12-01', '2026-12-06', 2026, '2026-12-06'), 'thisMonth');
  assert.equal(detectPreset('2025-01-01', '2025-12-31', 2025, '2026-12-06'), 'fullYear');
  assert.equal(detectPreset('2026-12-02', '2026-12-05', 2026, '2026-12-06'), 'custom');

  // 含空日期（2026-12-01 ~ 2026-12-05 共 5 天，3 天无进货）
  const withEmpty = buildPurchaseStats({
    products: sample,
    ledgerYear: 2026,
    today: '2026-12-06',
    startDate: '2026-12-01',
    endDate: '2026-12-05',
    includeEmptyDays: true,
    sortMode: 'date-asc',
  });
  assert.equal(withEmpty.summary.totalCount, 3);
  assert.equal(withEmpty.summary.activeDays, 2);
  assert.equal(withEmpty.summary.spanDays, 5);
  assert.equal(withEmpty.summary.emptyDaysInSpan, 3);
  assert.equal(withEmpty.chartRows.length, 5);
  assert.deepEqual(withEmpty.chartRows.map(r => r.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  assert.equal(withEmpty.chartRows[1].isEmpty, true);
  assert.equal(withEmpty.summary.netCostCents, 40_500);
  assert.equal(withEmpty.summary.avgNetPerActiveDayCents, 20_250);
  assert.equal(withEmpty.summary.avgNetPerSpanDayCents, 8_100);

  // 按件数排序
  const byCount = buildPurchaseStats({
    products: sample,
    ledgerYear: 2026,
    today: '2026-12-06',
    startDate: '',
    endDate: '',
    includeEmptyDays: false,
    sortMode: 'count-desc',
  });
  assert.deepEqual(byCount.tableRows.map(r => r.date), ['2026-12-04', '2026-11-15', '2026-12-01']);

  // 超过 MAX_EMPTY_FILL_DAYS 自动降级不卡顿（区间覆盖全部 3 个有进货日期）
  const hugeStart = addIsoDays('2026-12-06', -(MAX_EMPTY_FILL_DAYS + 50));
  const capped = buildPurchaseStats({
    products: sample,
    ledgerYear: 2026,
    today: '2026-12-06',
    startDate: hugeStart,
    endDate: '2026-12-06',
    includeEmptyDays: true,
    sortMode: 'date-desc',
  });
  assert.equal(capped.summary.emptyFillCapped, true);
  assert.equal(capped.chartRows.length, 3);

  // 倒挂区间
  const invalid = buildPurchaseStats({
    products: sample,
    ledgerYear: 2026,
    today: '2026-12-06',
    startDate: '2026-12-10',
    endDate: '2026-12-01',
    includeEmptyDays: true,
    sortMode: 'date-desc',
  });
  assert.equal(invalid.invalidRange, true);
  assert.equal(invalid.tableRows.length, 0);
  assert.equal(invalid.summary.netCostCents, 0);
});

test('defaultPresetForYear 与 groupDailyTableRows 连续空日期折叠逻辑', () => {
  assert.equal(defaultPresetForYear(2026, '2026-12-06'), 'last7');
  assert.equal(defaultPresetForYear(2025, '2026-12-06'), 'all');

  const sample = [
    { id: 1, brand: 'A', style: 'S1', sku: '', size: '42', purchaseCents: 10_000, rebateCents: 0, status: 'unsold', salePlatform: null, addedDate: '2026-12-01', netCostCents: 10_000 },
    { id: 2, brand: 'B', style: 'S2', sku: '', size: '43', purchaseCents: 20_000, rebateCents: 0, status: 'unsold', salePlatform: null, addedDate: '2026-12-03', netCostCents: 20_000 },
    { id: 3, brand: 'C', style: 'S3', sku: '', size: '44', purchaseCents: 30_000, rebateCents: 0, status: 'unsold', salePlatform: null, addedDate: '2026-12-06', netCostCents: 30_000 },
  ];

  // 2026-12-01..12-06 倒序：12-06(有), 12-05(空), 12-04(空), 12-03(有), 12-02(空), 12-01(有)
  const chrono = buildPurchaseStats({
    products: sample, ledgerYear: 2026, today: '2026-12-06',
    startDate: '2026-12-01', endDate: '2026-12-06',
    includeEmptyDays: true, sortMode: 'date-desc',
  });
  const grouped = groupDailyTableRows(chrono.tableRows);
  assert.equal(grouped.length, 5, '连续 2 天空日(12-04~12-05)应折叠为 1 组，单独 1 天空日(12-02)保持单行');
  assert.equal(grouped[0].kind, 'day');
  assert.equal(grouped[1].kind, 'empty-group');
  assert.equal(grouped[1].startDate, '2026-12-04');
  assert.equal(grouped[1].endDate, '2026-12-05');
  assert.equal(grouped[1].contiguous, true);
  assert.equal(grouped[1].rows.length, 2);
  assert.equal(grouped[3].kind, 'day');
  assert.equal(grouped[3].row.date, '2026-12-02');
  assert.equal(grouped[3].row.isEmpty, true);

  // 非时间排序时，空日期聚在底部但日期不连续（12-02, 12-04, 12-05）
  const byNet = buildPurchaseStats({
    products: sample, ledgerYear: 2026, today: '2026-12-06',
    startDate: '2026-12-01', endDate: '2026-12-06',
    includeEmptyDays: true, sortMode: 'net-desc',
  });
  const groupedNet = groupDailyTableRows(byNet.tableRows);
  assert.equal(groupedNet.length, 4);
  assert.equal(groupedNet[3].kind, 'empty-group');
  assert.equal(groupedNet[3].contiguous, false);
  assert.equal(groupedNet[3].rows.length, 3);
});
