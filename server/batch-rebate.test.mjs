import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.mjs';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-batch-rebate-'));
  const ledger = createApp({ dataDir, seedPath: null });
  const server = ledger.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    ledger.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-batch-rebate-')) {
      throw new Error('测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = (url, options) => fetch(`${base}${url}`, options);
  const json = (body, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ledger, store: ledger.store, request, json };
}

test('批量返利默认只填空白，覆盖模式更新已售利润与平均利润率并保持出售状态', async t => {
  const { store, request, json } = await fixture(t);
  const blank = store.create({ brand: '安踏', style: '欧文', sku: 'A1', size: '44', purchaseCents: 10000, rebateCents: null, saleCents: 12000, shippingCents: 0, status: 'unsold' });
  const zero = store.create({ brand: '安踏', style: '欧文', sku: 'A1', size: '43', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'unsold' });
  const sold = store.create({ brand: '耐克', style: '科比', sku: 'N1', size: '42', purchaseCents: 10000, rebateCents: 500, saleCents: 12000, shippingCents: 500, status: 'sold' });

  const emptyOnlyRes = await request('/api/products/batch-rebate', json({ ids: [blank.id, zero.id, sold.id], rebateCents: 1500, mode: 'empty-only', ledgerYear: 2026 }));
  assert.equal(emptyOnlyRes.status, 200);
  assert.deepEqual(await emptyOnlyRes.json(), { selectedCount: 3, updatedCount: 1, skippedCount: 2, unchangedCount: 0 });
  assert.equal(store.get(blank.id).rebateCents, 1500);
  assert.equal(store.get(blank.id).status, 'unsold');
  assert.equal(store.get(zero.id).rebateCents, 0);
  assert.equal(store.get(sold.id).rebateCents, 500);

  const overwriteRes = await request('/api/products/batch-rebate', json({ ids: [zero.id, sold.id], rebateCents: 1000, mode: 'overwrite', ledgerYear: 2026 }));
  assert.equal(overwriteRes.status, 200);
  assert.deepEqual(await overwriteRes.json(), { selectedCount: 2, updatedCount: 2, skippedCount: 0, unchangedCount: 0 });
  assert.equal(store.get(zero.id).rebateCents, 1000);
  assert.equal(store.get(sold.id).rebateCents, 1000);
  assert.equal(store.get(sold.id).status, 'sold');
  assert.equal(store.get(sold.id).netCostCents, 9000);
  assert.equal(store.get(sold.id).profitCents, 2500);
  assert.equal(store.summary(2026).metrics.rebate.cents, 3500);
  assert.equal(store.summary(2026).metrics.inventory.cents, 17500);
  assert.ok(Math.abs(store.summary(2026).rates.salesRoi.value - 2500 / 9000) < 1e-12);
});

test('批量返利校验非法输入、跨年隔离及不存在商品原子回滚', async t => {
  const { store, request, json } = await fixture(t);
  store.createYear(2027);
  const item2026 = store.create({ brand: '李宁', style: '韦德', sku: 'L1', size: '44', purchaseCents: 10000, rebateCents: null, saleCents: null, shippingCents: null, status: 'unsold', ledgerYear: 2026 });
  const item2027 = store.create({ brand: '李宁', style: '韦德', sku: 'L2', size: '44', purchaseCents: 10000, rebateCents: null, saleCents: null, shippingCents: null, status: 'unsold', ledgerYear: 2027 });

  assert.equal((await request('/api/products/batch-rebate', json({ ids: [item2026.id], rebateCents: -1, ledgerYear: 2026 }))).status, 400);
  assert.equal((await request('/api/products/batch-rebate', json({ ids: [item2026.id, item2026.id], rebateCents: 100, ledgerYear: 2026 }))).status, 400);
  assert.equal((await request('/api/products/batch-rebate', json({ ids: [item2026.id, item2027.id], rebateCents: 100, ledgerYear: 2026 }))).status, 404);
  assert.equal((await request('/api/products/batch-rebate', json({ ids: [item2026.id, 99999], rebateCents: 100, ledgerYear: 2026 }))).status, 404);
  assert.equal(store.get(item2026.id, 2026).rebateCents, null, '失败时整批不写');
  assert.equal(store.get(item2027.id, 2027).rebateCents, null);
});
