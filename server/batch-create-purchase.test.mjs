import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-batch-cp-'));
  const ledger = createApp({ dataDir, seedPath: null });
  const server = ledger.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    ledger.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-batch-cp-')) {
      throw new Error('测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = (url, options) => fetch(`${base}${url}`, options);
  const json = (body, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ledger, store: ledger.store, request, json };
}

test('批量新增支持同尺码多件与多尺码混买，独立建行并强制未出售状态', async t => {
  const { store, request, json } = await fixture(t);
  store.createYear(2027);

  // Mixed sizes: 42×2, 43×3, 44×1 with shared purchase & rebate; status='sold' must be ignored/forced to unsold
  const res = await request('/api/products/batch-create', json({
    ledgerYear: 2027,
    addedDate: '2027-04-12',
    brand: '安踏',
    style: '欧文一代',
    sku: '912631113SF-10',
    purchaseCents: 27500,
    rebateCents: 850,
    saleCents: null,
    shippingCents: null,
    status: 'sold',
    salePlatform: 'xianyu',
    items: [
      { size: ' 42 ', quantity: 2 },
      { size: '43', quantity: 3 },
      { size: '44', quantity: 1 },
    ],
  }));
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.createdCount, 6);
  assert.equal(body.products.length, 6);
  assert.deepEqual(body.products.map(p => p.size), ['42', '42', '43', '43', '43', '44']);
  assert.equal(new Set(body.products.map(p => p.id)).size, 6, '每件商品都有独立 ID');
  for (const item of body.products) {
    assert.equal(item.ledgerYear, 2027);
    assert.equal(item.addedDate, '2027-04-12');
    assert.equal(item.brand, '安踏');
    assert.equal(item.style, '欧文一代');
    assert.equal(item.sku, '912631113SF-10');
    assert.equal(item.purchaseCents, 27500);
    assert.equal(item.rebateCents, 850);
    assert.equal(item.netCostCents, 26650);
    assert.equal(item.status, 'unsold');
    assert.equal(item.salePlatform, null);
  }
  assert.equal(store.list(2026).length, 0, '跨年隔离');
  assert.equal(store.list(2027).length, 6);
  assert.equal(store.summary(2027).metrics.inventory.cents, 26650 * 6);

  // Same size multiple pairs + empty size allowed
  const sameSizeRes = await request('/api/products/batch-create', json({
    ledgerYear: 2027,
    addedDate: '2027-04-13',
    brand: '耐克',
    style: '袜子',
    sku: '',
    purchaseCents: 3500,
    rebateCents: 0,
    items: [{ size: '', quantity: 4 }],
  }));
  assert.equal(sameSizeRes.status, 201);
  const sameBody = await sameSizeRes.json();
  assert.equal(sameBody.createdCount, 4);
  assert.deepEqual(sameBody.products.map(p => p.size), ['', '', '', '']);
});

test('批量新增校验非法参数并在数据库失败时整批回滚', async t => {
  const { store, request, json } = await fixture(t);

  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', items: [] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', items: [{ size: '42', quantity: 0 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', items: [{ size: '42', quantity: 1.5 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', items: [{ size: '42', quantity: 501 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', items: [{ size: '42', quantity: 500 }, { size: '43', quantity: 500 }, { size: '44', quantity: 1 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '', style: '欧文', items: [{ size: '42', quantity: 2 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', purchaseCents: -100, items: [{ size: '42', quantity: 2 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ brand: '安踏', style: '欧文', addedDate: '2026-02-30', items: [{ size: '42', quantity: 2 }] }))).status, 400);
  assert.equal((await request('/api/products/batch-create', json({ ledgerYear: 2099, brand: '安踏', style: '欧文', items: [{ size: '42', quantity: 2 }] }))).status, 404);
  assert.equal(store.list(2026).length, 0);

  // Trigger failure midway through transaction -> must roll back entire batch
  store.db.exec(`CREATE TRIGGER fail_third_insert BEFORE INSERT ON products WHEN NEW.size = '44' BEGIN SELECT RAISE(ABORT, 'midway fail'); END;`);
  const failRes = await request('/api/products/batch-create', json({
    brand: '安踏',
    style: '回滚测试',
    purchaseCents: 20000,
    items: [
      { size: '42', quantity: 2 },
      { size: '44', quantity: 1 },
    ],
  }));
  assert.equal(failRes.status, 500);
  assert.equal(store.list(2026).length, 0, '中途失败必须整批回滚，不残留前两条');
  store.db.exec('DROP TRIGGER fail_third_insert;');
});

test('批量进价默认只填空白并保留 0 元购，覆盖模式重算库存净成本、已售利润与 ROI', async t => {
  const { store, request, json } = await fixture(t);
  const blank = store.create({ brand: '安踏', style: '欧文', sku: 'A1', size: '44', purchaseCents: null, rebateCents: 1000, saleCents: null, shippingCents: null, status: 'unsold' });
  const zero = store.create({ brand: '安踏', style: '欧文', sku: 'A1', size: '43', purchaseCents: 0, rebateCents: 0, saleCents: null, shippingCents: null, status: 'unsold' });
  const sold = store.create({ brand: '耐克', style: '科比', sku: 'N1', size: '42', purchaseCents: 30000, rebateCents: 1000, saleCents: 39200, shippingCents: 200, status: 'sold' });

  const emptyOnlyRes = await request('/api/products/batch-purchase', json({ ids: [blank.id, zero.id, sold.id], purchaseCents: 26000, mode: 'empty-only', ledgerYear: 2026 }));
  assert.equal(emptyOnlyRes.status, 200);
  assert.deepEqual(await emptyOnlyRes.json(), { selectedCount: 3, updatedCount: 1, skippedCount: 2, unchangedCount: 0 });
  assert.equal(store.get(blank.id).purchaseCents, 26000);
  assert.equal(store.get(blank.id).netCostCents, 25000);
  assert.equal(store.get(blank.id).status, 'unsold');
  assert.equal(store.get(zero.id).purchaseCents, 0, '0 元购视为已填进价，只填空白不覆盖');
  assert.equal(store.get(sold.id).purchaseCents, 30000);

  const overwriteRes = await request('/api/products/batch-purchase', json({ ids: [zero.id, sold.id], purchaseCents: 25000, mode: 'overwrite', ledgerYear: 2026 }));
  assert.equal(overwriteRes.status, 200);
  assert.deepEqual(await overwriteRes.json(), { selectedCount: 2, updatedCount: 2, skippedCount: 0, unchangedCount: 0 });
  assert.equal(store.get(zero.id).purchaseCents, 25000);
  assert.equal(store.get(sold.id).purchaseCents, 25000);
  assert.equal(store.get(sold.id).netCostCents, 24000);
  assert.equal(store.get(sold.id).profitCents, 15000);
  const summary = store.summary(2026);
  assert.equal(summary.metrics.inventory.cents, 25000 + 25000);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 15000 / 24000) < 1e-12);
});

test('批量进价拒绝总价均摊、非法参数与跨年混选并保持原子性', async t => {
  const { store, request, json } = await fixture(t);
  store.createYear(2027);
  const item2026 = store.create({ brand: '李宁', style: '韦德', sku: 'L1', size: '44', purchaseCents: null, rebateCents: 0, saleCents: null, shippingCents: null, status: 'unsold', ledgerYear: 2026 });
  const item2027 = store.create({ brand: '李宁', style: '韦德', sku: 'L2', size: '44', purchaseCents: null, rebateCents: 0, saleCents: null, shippingCents: null, status: 'unsold', ledgerYear: 2027 });

  assert.equal((await request('/api/products/batch-purchase', json({ ids: [item2026.id], purchaseCents: 10000, splitMode: 'split-total', ledgerYear: 2026 }))).status, 400);
  assert.equal((await request('/api/products/batch-purchase', json({ ids: [item2026.id], purchaseCents: -1, ledgerYear: 2026 }))).status, 400);
  assert.equal((await request('/api/products/batch-purchase', json({ ids: [item2026.id, item2026.id], purchaseCents: 100, ledgerYear: 2026 }))).status, 400);
  assert.equal((await request('/api/products/batch-purchase', json({ ids: [item2026.id, item2027.id], purchaseCents: 100, ledgerYear: 2026 }))).status, 404);
  assert.equal((await request('/api/products/batch-purchase', json({ ids: [item2026.id, 99999], purchaseCents: 100, ledgerYear: 2026 }))).status, 404);
  assert.equal(store.get(item2026.id, 2026).purchaseCents, null, '失败时整批不写');
  assert.equal(store.get(item2027.id, 2027).purchaseCents, null);
});
