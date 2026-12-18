import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';

const product = overrides => ({ brand: '总览测试', style: '逐件商品', sku: 'same-sku', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'sold', ...overrides });
const entry = overrides => ({ date: '2026-11-25', title: '测试收支', amountCents: 1000, note: '', ...overrides });

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-overview-'));
  const distDir = path.join(dataDir, 'dist');
  fs.mkdirSync(distDir); fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>isolated SPA fixture</body></html>');
  const ledger = createApp({ dataDir, seedPath: null, distDir });
  const server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve)); ledger.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-overview-')) throw new Error('账单总览测试清理路径不正确');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return {
    store: ledger.store,
    async request(route) {
      const response = await fetch(origin + route);
      return { status: response.status, cacheControl: response.headers.get('cache-control'), data: response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text() };
    },
  };
}

function assertYearTotals(result, store) {
  for (const row of result.years) assert.deepEqual(row.summary, store.summary(row.year), `${row.year} 年总览与年度概览同口径`);
  const sum = select => result.years.reduce((total, row) => total + select(row.summary), 0);
  for (const key of Object.keys(result.summary.counts)) assert.equal(result.summary.counts[key], sum(summary => summary.counts[key]));
  for (const key of Object.keys(result.summary.metrics)) {
    assert.equal(result.summary.metrics[key].cents, sum(summary => summary.metrics[key].cents), `${key} 累计金额`);
    assert.equal(result.summary.metrics[key].missingCount, sum(summary => summary.metrics[key].missingCount), `${key} 累计缺失件数`);
  }
  for (const key of Object.keys(result.summary.entryCounts)) assert.equal(result.summary.entryCounts[key], sum(summary => summary.entryCounts[key]));
  for (const key of Object.keys(result.summary.soldBreakdown)) assert.equal(result.summary.soldBreakdown[key], sum(summary => summary.soldBreakdown[key]));
  for (const rateKey of ['salesRoi', 'totalRoi', 'salesMargin']) {
    for (const field of ['eligibleCount', 'excludedCount', 'numeratorCents', 'denominatorCents']) {
      assert.equal(result.summary.rates[rateKey][field], sum(summary => summary.rates[rateKey][field]), `${rateKey}.${field} 跨年累加`);
    }
  }
}

test('账单总览跨全部年份累计，资金回报率与净利率按全部完整已售商品金额加权而非平均年度百分比', async t => {
  const f = await fixture(t);
  for (const year of [2024, 2025, 2027]) f.store.createYear(year);
  f.store.create(product({ ledgerYear: 2024 })); // 净成本100，利润20（20%），1件
  for (let index = 0; index < 3; index++) f.store.create(product({ ledgerYear: 2025, saleCents: 11000 })); // 净成本100，利润10（10%），3件
  f.store.create(product({ ledgerYear: 2026, purchaseCents: 20000, saleCents: 19000 })); // 净成本200，利润-10（-5%），1件
  f.store.createEntry('income', entry({ ledgerYear: 2024, amountCents: 10000 }));
  f.store.createEntry('loss', entry({ ledgerYear: 2025, amountCents: 2000 }));
  f.store.createEntry('loss', entry({ ledgerYear: 2026, amountCents: 11000 }));
  const result = f.store.overview();
  assert.deepEqual(result.years.map(row => row.year), [2027, 2026, 2025, 2024]);
  assert.deepEqual(result.summary.counts, { total: 5, sold: 5, unsold: 0 });
  assert.equal(result.summary.metrics.purchase.cents, 60000);
  assert.equal(result.summary.metrics.sales.cents, 64000);
  assert.equal(result.summary.metrics.salesProfit.cents, 4000);
  assert.equal(result.summary.metrics.extraIncome.cents, 10000);
  assert.equal(result.summary.metrics.unexpectedLoss.cents, 13000);
  assert.equal(result.summary.metrics.totalProfit.cents, 1000);
  assert.equal(result.summary.metrics.netCashflow.cents, 1000);
  assert.deepEqual(result.summary.entryCounts, { extraIncome: 1, unexpectedLoss: 2 });
  assert.equal(result.summary.rates.salesRoi.eligibleCount, 5);
  assert.ok(Math.abs(result.summary.rates.salesRoi.value - 4000 / 60000) < 1e-12);
  assert.ok(Math.abs(result.summary.rates.totalRoi.value - 1000 / 60000) < 1e-12);
  assert.ok(Math.abs(result.summary.rates.salesMargin.value - 4000 / 64000) < 1e-12);
  assert.ok(Math.abs(result.summary.rates.salesRoi.value - (0.2 + 0.1 - 0.05) / 3) > 0.001);
  assert.equal(f.store.summary().metrics.totalProfit.cents, -12000, '默认2026年度仍独立，不冒充全部年份累计');
  assertYearTotals(result, f.store);
});

test('累计保留已售缺金额、未售缺进价、真实零与负利润，缺失和参与数量不丢失', async t => {
  const f = await fixture(t);
  f.store.commitHistory({
    products: [product({ ledgerYear: 2024, purchaseCents: null, rebateCents: null, saleCents: 9000, shippingCents: 100, source: { key: 'overview:incomplete', note: '源信息保留' } })],
    extraIncome: [entry({ ledgerYear: 2024, date: null, amountCents: 2800, source: { key: 'overview:income' } })],
    unexpectedLoss: [], importKey: 'overview-history', fileName: '隔离历史.xlsx',
  });
  f.store.create(product({ ledgerYear: 2025, saleCents: 5000, shippingCents: 1000 }));
  f.store.create(product({ ledgerYear: 2026, purchaseCents: 0, saleCents: 0, rebateCents: 0, shippingCents: 0 }));
  f.store.create(product({ ledgerYear: 2026, status: 'unsold', purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: null }));
  f.store.createEntry('loss', entry({ ledgerYear: 2025, amountCents: 5000 }));
  const result = f.store.overview();
  assert.deepEqual(result.summary.counts, { total: 4, sold: 3, unsold: 1 });
  assert.deepEqual(result.summary.metrics.purchase, { cents: 10000, missingCount: 2 });
  assert.deepEqual(result.summary.metrics.rebate, { cents: 0, missingCount: 2 });
  assert.deepEqual(result.summary.metrics.sales, { cents: 14000, missingCount: 0 });
  assert.deepEqual(result.summary.metrics.shipping, { cents: 1100, missingCount: 0 });
  assert.deepEqual(result.summary.metrics.salesProfit, { cents: -6000, missingCount: 1 });
  assert.deepEqual(result.summary.metrics.inventory, { cents: 0, purchaseCents: 0, rebateCents: 0, missingCount: 1, rebateMissingCount: 0 });
  assert.deepEqual(result.summary.metrics.totalProfit, { cents: -8200, missingCount: 1 });
  assert.deepEqual(result.summary.rates.salesRoi, { value: -0.6, eligibleCount: 2, excludedCount: 1, numeratorCents: -6000, denominatorCents: 10000 });
  assert.deepEqual(result.summary.rates.totalRoi, { value: -0.82, eligibleCount: 2, excludedCount: 1, numeratorCents: -8200, denominatorCents: 10000 });
  assert.deepEqual(result.summary.rates.salesMargin, { value: -1.2, eligibleCount: 2, excludedCount: 1, numeratorCents: -6000, denominatorCents: 5000 });
  assert.deepEqual(result.summary.entryCounts, { extraIncome: 1, unexpectedLoss: 1 });
  assertYearTotals(result, f.store);
});

test('无商品和空年份在总览中保留，累计与每年零金额和不可计算比率正确', async t => {
  const f = await fixture(t);
  for (const year of [2024, 2025, 2027]) f.store.createYear(year);
  const result = f.store.overview();
  assert.deepEqual(result.years.map(row => row.year), [2027, 2026, 2025, 2024]);
  assert.deepEqual(result.summary.counts, { total: 0, sold: 0, unsold: 0 });
  for (const rateKey of ['salesRoi', 'totalRoi', 'salesMargin']) {
    assert.deepEqual(result.summary.rates[rateKey], { value: null, eligibleCount: 0, excludedCount: 0, numeratorCents: 0, denominatorCents: 0 });
  }
  for (const metric of Object.values(result.summary.metrics)) {
    assert.equal(metric.cents, 0);
    assert.equal(metric.missingCount, 0);
  }
  assertYearTotals(result, f.store);
  for (const row of result.years) assert.deepEqual(row.summary, result.summary);
});

test('总览HTTP忽略任意年份query，SPA路由可读，读取不改变记录/来源/目录/元数据/序号', async t => {
  const f = await fixture(t);
  f.store.commitHistory({
    products: [product({ ledgerYear: 2024, source: { key: 'overview:readonly:product', originalFinalIncomeCents: 2000 } })],
    extraIncome: [], unexpectedLoss: [entry({ ledgerYear: 2025, date: null, source: { key: 'overview:readonly:loss' } })],
    importKey: 'overview-readonly', fileName: '来源不改.xlsx',
  });
  f.store.createYear(2027); f.store.create(product({ ledgerYear: 2026, saleCents: 9000 }));
  const snapshot = () => Object.fromEntries([
    ['products', 'id'], ['extra_income', 'id'], ['unexpected_loss', 'id'],
    ['years', 'year'], ['metadata', 'key'], ['history_sources', 'key'], ['sqlite_sequence', 'name'],
  ].map(([table, order]) => [table, f.store.db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all().map(row => ({ ...row }))]));
  const before = snapshot();
  const changes = f.store.db.prepare('SELECT total_changes() AS total').get().total;
  const expected = f.store.overview();
  for (const query of ['', '?year=2026', '?year=2024', '?year=2099', '?year=invalid', '?year=2024&year=2025']) {
    const response = await f.request('/api/overview' + query);
    assert.equal(response.status, 200); assert.equal(response.cacheControl, 'no-store');
    assert.deepEqual(response.data, expected);
  }
  const overviewPage = await f.request('/overview'), annualPage = await f.request('/dashboard');
  assert.equal(overviewPage.status, 200); assert.equal(annualPage.status, 200);
  assert.equal(overviewPage.data, annualPage.data);
  assert.deepEqual(snapshot(), before);
  assert.equal(f.store.db.prepare('SELECT total_changes() AS total').get().total, changes);
  assert.equal(f.store.getMeta('schema_version'), '5');
});
