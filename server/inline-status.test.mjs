import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';

const example = overrides => ({
  brand: '测试品牌', style: '逐件状态测试', sku: 'same-sku', size: '44',
  purchaseCents: 30_000, rebateCents: 1_000, saleCents: 35_000, shippingCents: 800,
  ...overrides,
});

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-inline-status-'));
  let ledger, server, base;
  async function start() {
    ledger = createApp({ dataDir, seedPath: null });
    server = ledger.app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (!server) return;
    await new Promise(resolve => server.close(resolve));
    ledger.close();
    server = null;
  }
  await start();
  t.after(async () => {
    await stop();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-inline-status-')) {
      throw new Error('逐件状态测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  };
  return {
    request,
    products: async () => (await request('/api/products')).data.products,
    summary: async () => (await request('/api/summary')).data,
    create: async input => {
      const result = await request('/api/products', 'POST', input);
      assert.equal(result.status, 201);
      return result.data.product;
    },
    patch: (id, status, expectedStatus, extra = {}) => request(`/api/products/${id}/status`, 'PATCH', { status, expectedStatus, ...extra }),
    restart: async () => { await stop(); await start(); },
  };
}

function stableFields(product) {
  const { status, salePlatform, updatedAt, profitCents, roi, ...unchanged } = product;
  return unchanged;
}

test('独立状态 PATCH 仅改变该件状态及更新时间，保留金额身份，另一件重复商品不受影响', async t => {
  const f = await fixture(t);
  const first = await f.create(example());
  const second = await f.create(example());
  assert.notEqual(first.id, second.id);
  const result = await f.patch(first.id, 'sold', 'unsold', { id: second.id, saleCents: 999_999, brand: '不得写入' });
  assert.equal(result.status, 200);
  const sold = result.data.product;
  assert.equal(sold.status, 'sold');
  assert.equal(sold.salePlatform, 'dewu');
  assert.equal(sold.profitCents, 5_200);
  assert.deepEqual(stableFields(sold), stableFields(first));
  assert.ok(Number.isFinite(Date.parse(sold.updatedAt)));
  assert.ok(Date.parse(sold.updatedAt) >= Date.parse(first.updatedAt));
  assert.deepEqual((await f.products()).find(product => product.id === second.id), second);
  await f.restart();
  assert.deepEqual((await f.products()).find(product => product.id === first.id), sold);
  const reverted = await f.patch(first.id, 'unsold', 'sold');
  assert.equal(reverted.status, 200);
  assert.equal(reverted.data.product.salePlatform, null);
  assert.equal(reverted.data.product.profitCents, null);
  assert.deepEqual(stableFields(reverted.data.product), stableFields(first));
  assert.deepEqual((await f.products()).find(product => product.id === second.id), second);
});

test('四项金额真实为零时允许确认出售，利润为零而零进价不参与平均利润率', async t => {
  const f = await fixture(t);
  const product = await f.create(example({ purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 }));
  const result = await f.patch(product.id, 'sold', 'unsold');
  assert.equal(result.status, 200);
  assert.equal(result.data.product.profitCents, 0);
  assert.deepEqual(stableFields(result.data.product), stableFields(product));
  const summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 1, sold: 1, unsold: 0 });
  assert.deepEqual(summary.rates.salesRoi, { value: null, eligibleCount: 1, excludedCount: 0, numeratorCents: 0, denominatorCents: 0 });
  assert.deepEqual(summary.rates.salesMargin, { value: null, eligibleCount: 1, excludedCount: 0, numeratorCents: 0, denominatorCents: 0 });
});

test('缺少任一必要金额时确认出售被拒绝，原商品和更新时间完全不变', async t => {
  const f = await fixture(t);
  for (const field of ['purchaseCents', 'rebateCents', 'saleCents', 'shippingCents']) {
    const product = await f.create(example({ [field]: null }));
    const result = await f.patch(product.id, 'sold', 'unsold');
    assert.equal(result.status, 400, `${field} 缺失应拒绝出售`);
    assert.match(result.data.error, /补充|填写/);
    assert.deepEqual((await f.products()).find(row => row.id === product.id), product);
  }
  assert.deepEqual((await f.summary()).counts, { total: 4, sold: 0, unsold: 4 });
});

test('确认时原状态已改变返回 409，不覆盖新状态或金额', async t => {
  const f = await fixture(t);
  const product = await f.create(example());
  const wrongBefore = await f.patch(product.id, 'sold', 'sold');
  assert.equal(wrongBefore.status, 409);
  assert.deepEqual((await f.products())[0], product);
  const sold = await f.patch(product.id, 'sold', 'unsold');
  assert.equal(sold.status, 200);
  const staleConfirmation = await f.patch(product.id, 'unsold', 'unsold');
  assert.equal(staleConfirmation.status, 409);
  assert.deepEqual((await f.products())[0], sold.data.product);
});

test('新增不能通过 status 绕过列表确认，填写售价或传入已出售仍以未出售保存', async t => {
  const f = await fixture(t);
  const filled = await f.create(example({ status: 'sold' }));
  const missing = await f.create(example({ status: 'sold', shippingCents: null }));
  assert.equal(filled.status, 'unsold');
  assert.equal(filled.saleCents, 35_000);
  assert.equal(filled.profitCents, null);
  assert.equal(missing.status, 'unsold');
  assert.equal(missing.shippingCents, null);
  assert.deepEqual((await f.summary()).counts, { total: 2, sold: 0, unsold: 2 });
});

test('编辑 PUT 保留数据库当前状态，省略或传入过期 status 都不能重置状态', async t => {
  const f = await fixture(t);
  const product = await f.create(example());
  assert.equal((await f.patch(product.id, 'sold', 'unsold')).status, 200);
  const noStatus = await f.request(`/api/products/${product.id}`, 'PUT', example({ style: '修改信息', saleCents: 40_000 }));
  assert.equal(noStatus.status, 200);
  assert.equal(noStatus.data.product.status, 'sold');
  assert.equal(noStatus.data.product.profitCents, 10_200);
  const staleUnsold = await f.request(`/api/products/${product.id}`, 'PUT', example({ status: 'unsold', saleCents: 36_000 }));
  assert.equal(staleUnsold.status, 200);
  assert.equal(staleUnsold.data.product.status, 'sold');
  assert.equal(staleUnsold.data.product.profitCents, 6_200);
  assert.equal((await f.patch(product.id, 'unsold', 'sold')).status, 200);
  const staleSold = await f.request(`/api/products/${product.id}`, 'PUT', example({ status: 'sold' }));
  assert.equal(staleSold.status, 200);
  assert.equal(staleSold.data.product.status, 'unsold');
  assert.equal(staleSold.data.product.profitCents, null);
});

test('逐件确认出售或取消出售后数量、利润和加权资金回报率即时重算', async t => {
  const f = await fixture(t);
  const first = await f.create(example({ purchaseCents: 10_000, rebateCents: 0, saleCents: 12_000, shippingCents: 0 }));
  const second = await f.create(example({ purchaseCents: 100_000, rebateCents: 0, saleCents: 110_000, shippingCents: 0 }));
  assert.equal((await f.summary()).rates.salesRoi.value, null);
  assert.equal((await f.patch(first.id, 'sold', 'unsold')).status, 200);
  let summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 2, sold: 1, unsold: 1 });
  assert.equal(summary.metrics.profit.cents, 2_000);
  assert.equal(summary.metrics.inventory.cents, 100_000);
  assert.deepEqual(summary.rates.salesRoi, { value: 0.2, eligibleCount: 1, excludedCount: 0, numeratorCents: 2_000, denominatorCents: 10_000 });
  assert.equal((await f.patch(second.id, 'sold', 'unsold')).status, 200);
  summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 2, sold: 2, unsold: 0 });
  assert.equal(summary.metrics.profit.cents, 12_000);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 12_000 / 110_000) < 1e-12);
  assert.equal(summary.rates.salesRoi.eligibleCount, 2);
  assert.equal((await f.patch(first.id, 'unsold', 'sold')).status, 200);
  summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 2, sold: 1, unsold: 1 });
  assert.equal(summary.metrics.profit.cents, 10_000);
  assert.equal(summary.metrics.inventory.cents, 10_000);
  assert.deepEqual(summary.rates.salesRoi, { value: 0.1, eligibleCount: 1, excludedCount: 0, numeratorCents: 10_000, denominatorCents: 100_000 });
  assert.equal((await f.patch(second.id, 'unsold', 'sold')).status, 200);
  summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 2, sold: 0, unsold: 2 });
  assert.equal(summary.metrics.profit.cents, 0);
  assert.deepEqual(summary.rates.salesRoi, { value: null, eligibleCount: 0, excludedCount: 0, numeratorCents: 0, denominatorCents: 0 });
});

test('未售转已售支持在 PATCH amounts 中一步补齐缺失金额并保持并发锁校验', async t => {
  const f = await fixture(t);
  const item = await f.create(example({ purchaseCents: 27_518, rebateCents: 936, saleCents: null, shippingCents: null }));
  const partial = await f.patch(item.id, 'sold', 'unsold', { amounts: { saleCents: 38_751 } });
  assert.equal(partial.status, 400, '只补售价仍缺运费应拒绝');
  assert.equal((await f.products())[0].saleCents, null, '拒绝时不得部分写入售价');

  const invalid = await f.patch(item.id, 'sold', 'unsold', { amounts: { saleCents: -1, shippingCents: 220 } });
  assert.equal(invalid.status, 400, '非法补充金额应拒绝');

  const sold = await f.patch(item.id, 'sold', 'unsold', { amounts: { saleCents: 38_751, shippingCents: 220, brand: '不得修改' } });
  assert.equal(sold.status, 200);
  assert.equal(sold.data.product.status, 'sold');
  assert.equal(sold.data.product.brand, '测试品牌');
  assert.equal(sold.data.product.saleCents, 38_751);
  assert.equal(sold.data.product.shippingCents, 220);
  assert.equal(sold.data.product.netCostCents, 26_582);
  assert.equal(sold.data.product.profitCents, 11_949);

  const conflict = await f.patch(item.id, 'sold', 'unsold', { amounts: { saleCents: 99_999, shippingCents: 0 } });
  assert.equal(conflict.status, 409, '状态已变时拒绝覆盖金额');
  assert.equal((await f.products())[0].saleCents, 38_751);
});
