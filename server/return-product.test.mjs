import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';
import { MAX_CENTS } from './store.mjs';

const sample = overrides => ({
  brand: '安踏',
  style: '欧文一代',
  sku: '912631113SF-10',
  size: '44',
  purchaseCents: 30_000,
  rebateCents: 1_000,
  saleCents: 38_000,
  shippingCents: 1_000,
  ...overrides,
});

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-return-'));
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-return-')) {
      throw new Error('查验退回测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = async (route, { method = 'GET', body } = {}) => {
    const response = await fetch(base + route, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = response.status === 204 ? null : await response.json();
    return { status: response.status, data };
  };
  return {
    request,
    get store() { return ledger.store; },
    restart: async () => { await stop(); await start(); },
  };
}

test('退回手里（继续转卖）保留库存进价与返利，清空预填售价/运费并写入意外损失，现金流严格勾稽', async t => {
  const f = await fixture(t);
  const created = (await f.request('/api/products', { method: 'POST', body: sample() })).data.product;
  const untouched = (await f.request('/api/products', { method: 'POST', body: sample({ size: '43', saleCents: 39_000, shippingCents: 220 }) })).data.product;

  const result = await f.request(`/api/products/${created.id}/return`, {
    method: 'POST',
    body: {
      ledgerYear: 2026,
      disposition: 'keep',
      date: '2026-12-05',
      outboundShippingCents: 1_000,
      returnShippingCents: 1_500,
      otherFeeCents: 500,
      note: '鞋盒压损',
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.disposition, 'keep');
  assert.equal(result.data.removedProductId, null);
  assert.equal(result.data.product.status, 'unsold');
  assert.equal(result.data.product.purchaseCents, 30_000);
  assert.equal(result.data.product.rebateCents, 1_000);
  assert.equal(result.data.product.netCostCents, 29_000);
  assert.equal(result.data.product.saleCents, null, '清空预填售价');
  assert.equal(result.data.product.shippingCents, null, '清空预填运费');
  assert.equal(result.data.product.salePlatform, null);

  const loss = result.data.lossEntry;
  assert.equal(loss.date, '2026-12-05');
  assert.equal(loss.title, '查验退回（继续转卖）');
  assert.equal(loss.amountCents, 3_000);
  assert.match(loss.note, /安踏 欧文一代（44）.*912631113SF-10/);
  assert.match(loss.note, /寄出运费 ¥10\.00 \+ 退回运费 ¥15\.00 \+ 其他费用 ¥5\.00/);
  assert.match(loss.note, /备注：鞋盒压损/);

  // 同货号另一件商品不受影响
  assert.deepEqual(f.store.get(untouched.id), untouched);

  // 汇总与现金流恒等式核对：两件库存净成本 290*2=580，意外损失 30，净现金流 = -30 - 580 = -610
  const summary = f.store.summary(2026);
  assert.deepEqual(summary.counts, { total: 2, sold: 0, unsold: 2 });
  assert.equal(summary.metrics.inventory.cents, 58_000);
  assert.equal(summary.metrics.unexpectedLoss.cents, 3_000);
  assert.equal(summary.metrics.totalProfit.cents, -3_000);
  assert.equal(summary.metrics.netCashflow.cents, -61_000);
  assert.equal(summary.metrics.netCashflow.cents, summary.metrics.totalProfit.cents - summary.metrics.inventory.cents);

  await f.restart();
  assert.equal(f.store.listEntries('loss', 2026).length, 1);
  assert.equal(f.store.get(created.id).saleCents, null);
});

test('退回原渠道（退货退款）直接移除商品并同步冲销进价与返利，不重复扣减返利', async t => {
  const f = await fixture(t);
  const created = (await f.request('/api/products', { method: 'POST', body: sample() })).data.product;

  const result = await f.request(`/api/products/${created.id}/return`, {
    method: 'POST',
    body: {
      ledgerYear: 2026,
      disposition: 'refund',
      date: '2026-12-05',
      outboundShippingCents: 1_000,
      returnShippingCents: 1_500,
      otherFeeCents: 0,
      note: '溢胶退原店',
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.disposition, 'refund');
  assert.equal(result.data.removedProductId, created.id);
  assert.equal(result.data.product, null);
  assert.deepEqual(f.store.list(2026), [], '退回原渠道后商品应从商品明细移除');

  const loss = result.data.lossEntry;
  assert.equal(loss.title, '查验退回（退回原渠道）');
  assert.equal(loss.amountCents, 2_500, '真实净亏仅含寄出+退回运费 25 元，不重复扣减 10 元返利');
  assert.match(loss.note, /原进价 ¥300\.00、返利 ¥10\.00已退回冲销/);
  assert.match(loss.note, /寄出运费 ¥10\.00 \+ 退回运费 ¥15\.00/);
  assert.match(loss.note, /备注：溢胶退原店/);

  const summary = f.store.summary(2026);
  assert.deepEqual(summary.counts, { total: 0, sold: 0, unsold: 0 });
  assert.equal(summary.metrics.purchase.cents, 0);
  assert.equal(summary.metrics.rebate.cents, 0);
  assert.equal(summary.metrics.inventory.cents, 0);
  assert.equal(summary.metrics.unexpectedLoss.cents, 2_500);
  assert.equal(summary.metrics.totalProfit.cents, -2_500);
  assert.equal(summary.metrics.netCashflow.cents, -2_500);
});

test('总运费损失为 0 时支持退回手里与退回原渠道，不生成 0 元意外损失记录', async t => {
  const f = await fixture(t);
  const keepItem = (await f.request('/api/products', { method: 'POST', body: sample() })).data.product;
  const refundItem = (await f.request('/api/products', { method: 'POST', body: sample({ size: '42' }) })).data.product;

  const r1 = await f.request(`/api/products/${keepItem.id}/return`, {
    method: 'POST',
    body: { disposition: 'keep', date: null, outboundShippingCents: 0, returnShippingCents: 0, otherFeeCents: 0 },
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.lossEntry, null);
  assert.equal(f.store.get(keepItem.id).saleCents, null);
  assert.equal(f.store.get(keepItem.id).shippingCents, null);

  const r2 = await f.request(`/api/products/${refundItem.id}/return`, {
    method: 'POST',
    body: { disposition: 'refund', outboundShippingCents: 0, returnShippingCents: 0 },
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.lossEntry, null);
  assert.deepEqual(f.store.list(2026).map(row => row.id), [keepItem.id]);
  assert.deepEqual(f.store.listEntries('loss', 2026), []);
});

test('已出售商品拒绝查验退回（409），跨年/非法输入/金额溢出/忙碌状态均拒绝且不写入', async t => {
  const f = await fixture(t);
  f.store.createYear(2025);
  const sold = (await f.request('/api/products', { method: 'POST', body: sample() })).data.product;
  await f.request(`/api/products/${sold.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
  const unsold = (await f.request('/api/products', { method: 'POST', body: sample({ size: '42' }) })).data.product;

  // 已出售商品不允许直接查验退回
  const soldRes = await f.request(`/api/products/${sold.id}/return`, {
    method: 'POST',
    body: { disposition: 'refund', date: '2026-12-05', outboundShippingCents: 1_000, returnShippingCents: 1_500 },
  });
  assert.equal(soldRes.status, 409);
  assert.match(soldRes.data.error, /未出售/);
  assert.equal(f.store.get(sold.id).status, 'sold');
  assert.equal(f.store.listEntries('loss', 2026).length, 0);

  // 跨年隔离 404
  assert.equal((await f.request(`/api/products/${unsold.id}/return`, {
    method: 'POST',
    body: { ledgerYear: 2025, disposition: 'keep', date: '2025-12-05', outboundShippingCents: 100 },
  })).status, 404);

  // 非法参数 400
  for (const body of [
    null,
    [],
    { disposition: 'invalid', date: '2026-12-05' },
    { disposition: 'keep', date: '2026-02-30', outboundShippingCents: 100 },
    { disposition: 'keep', date: '2026-02-30', outboundShippingCents: 0 },
    { disposition: 'keep', date: null, outboundShippingCents: 100 },
    { disposition: 'keep', date: '2026-12-05', outboundShippingCents: -1 },
    { disposition: 'keep', date: '2026-12-05', returnShippingCents: 1.5 },
    { disposition: 'keep', date: '2026-12-05', otherFeeCents: '100' },
    { disposition: 'keep', date: '2026-12-05', outboundShippingCents: MAX_CENTS, returnShippingCents: 1 },
    { disposition: 'keep', date: '2026-12-05', outboundShippingCents: 100, note: '注'.repeat(1001) },
  ]) {
    assert.equal((await f.request(`/api/products/${unsold.id}/return`, { method: 'POST', body })).status, 400);
  }
  assert.equal(f.store.listEntries('loss', 2026).length, 0);

  // 恢复忙碌返回 409
  f.store.busy = true;
  try {
    assert.equal((await f.request(`/api/products/${unsold.id}/return`, {
      method: 'POST',
      body: { disposition: 'refund', date: '2026-12-05', outboundShippingCents: 100 },
    })).status, 409);
  } finally { f.store.busy = false; }
  assert.equal(f.store.get(unsold.id).id, unsold.id);
});

test('SQL 中途失败整笔原子回滚，超长商品文字自动截断备注不超过 2000 字', async t => {
  const f = await fixture(t);
  const item = (await f.request('/api/products', {
    method: 'POST',
    body: sample({
      brand: '品'.repeat(250),
      style: '款'.repeat(250),
      sku: 'S'.repeat(250),
      size: '码'.repeat(250),
    }),
  })).data.product;

  f.store.db.exec(`CREATE TRIGGER block_return_delete BEFORE DELETE ON products WHEN OLD.id=${item.id} BEGIN SELECT RAISE(ABORT, 'test delete abort'); END;`);
  try {
    assert.throws(() => f.store.returnProduct(item.id, {
      ledgerYear: 2026,
      disposition: 'refund',
      date: '2026-12-05',
      outboundShippingCents: 1_000,
      returnShippingCents: 1_500,
      note: '备'.repeat(1000),
    }), /test delete abort/);
    assert.equal(f.store.list(2026).length, 1, '删除失败时商品保留');
    assert.equal(f.store.listEntries('loss', 2026).length, 0, '删除失败时意外损失同步回滚');
  } finally {
    f.store.db.exec('DROP TRIGGER block_return_delete');
  }

  const ok = f.store.returnProduct(item.id, {
    ledgerYear: 2026,
    disposition: 'refund',
    date: '2026-12-05',
    outboundShippingCents: 1_000,
    returnShippingCents: 1_500,
    note: '备'.repeat(1000),
  });
  assert.equal(ok.lossEntry.amountCents, 2_500);
  assert.ok(ok.lossEntry.note.length <= 2000);
  assert.equal(f.store.list(2026).length, 0);
});
