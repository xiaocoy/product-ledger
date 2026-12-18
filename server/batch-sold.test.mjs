import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { MAX_CENTS, MAX_RECORDS, readBackup } from './store.mjs';

const product = overrides => ({ brand: '测试品牌', style: '批量出售商品', sku: 'same-sku', size: '44', purchaseCents: 10_000, rebateCents: 500, saleCents: 12_000, shippingCents: 800, ...overrides });
const oldStamp = '2026-11-14T08:00:00.000Z';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-batch-sold-'));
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-batch-sold-')) throw new Error('批量出售测试清理路径不正确');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  async function request(route, { method = 'GET', body } = {}) {
    const response = await fetch(base + route, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = response.status === 204 ? null : response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data };
  }
  return {
    dataDir, request, get store() { return ledger.store; },
    products: () => request('/api/products').then(result => result.data.products),
    summary: () => request('/api/summary').then(result => result.data),
    batch: body => request('/api/products/batch-sold', { method: 'POST', body }),
    async add(input, sold = false) {
      const added = await request('/api/products', { method: 'POST', body: input });
      assert.equal(added.status, 201);
      if (sold) {
        const selling = await request(`/api/products/${added.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
        assert.equal(selling.status, 200);
      }
      ledger.store.db.prepare('UPDATE products SET updatedAt=? WHERE id=?').run(oldStamp, added.data.product.id);
      return ledger.store.get(added.data.product.id);
    },
    restart: async () => { await stop(); await start(); },
  };
}

function assertOnlySoldChanged(before, after, expectedPlatform = 'dewu') {
  assert.equal(after.status, 'sold');
  assert.equal(after.salePlatform, expectedPlatform);
  assert.notEqual(after.updatedAt, before.updatedAt);
  assert.ok(Number.isFinite(Date.parse(after.updatedAt)));
  const unchanged = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['status', 'salePlatform', 'updatedAt', 'profitCents', 'roi'].includes(key)));
  assert.deepEqual(unchanged(after), unchanged(before));
}

test('批量出售只改变选中未售状态，混合已售跳过，统计、利润率及额外收支沿原口径计算', async t => {
  const f = await fixture(t);
  const gain = await f.add(product()); // +1700，17%
  const loss = await f.add(product({ saleCents: 9000 })); // -1300，-13%
  const sold = await f.add(product({ saleCents: 11_000 }), true); // +700，7%
  const unselected = await f.add(product());
  const income = { date: '2026-11-17', title: '额外收入', amountCents: 3000, note: '' };
  await f.request('/api/extra-income', { method: 'POST', body: income });
  await f.request('/api/unexpected-loss', { method: 'POST', body: { ...income, title: '意外损失', amountCents: 1000 } });
  const before = await f.summary();
  const result = await f.batch({ ids: [gain.id, sold.id, loss.id], status: 'unsold', saleCents: 1, shippingCents: 0 });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { selectedCount: 3, updatedCount: 2, skippedCount: 1 });
  const rows = await f.products();
  assertOnlySoldChanged(gain, rows[0]);
  assertOnlySoldChanged(loss, rows[1]);
  assert.deepEqual(rows.slice(2), [sold, unselected]);
  assert.equal(rows[0].profitCents, 1700);
  assert.equal(rows[1].profitCents, -1300);
  const summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 4, sold: 3, unsold: 1 });
  assert.equal(summary.metrics.shipping.cents, 2400);
  assert.equal(summary.metrics.sales.cents, 32000);
  assert.equal(summary.metrics.salesProfit.cents, 1100);
  assert.equal(summary.metrics.totalProfit.cents, 3100);
  assert.equal(summary.metrics.inventory.cents, 9500);
  assert.deepEqual(summary.metrics.extraIncome, before.metrics.extraIncome);
  assert.deepEqual(summary.metrics.unexpectedLoss, before.metrics.unexpectedLoss);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 1100 / 28500) < 1e-12);
  assert.ok(Math.abs(summary.rates.totalRoi.value - 3100 / 28500) < 1e-12);
  assert.ok(Math.abs(summary.rates.salesMargin.value - 1100 / 32000) < 1e-12);
  const again = await f.batch({ ids: [gain.id, loss.id, sold.id] });
  assert.deepEqual(again.data, { selectedCount: 3, updatedCount: 0, skippedCount: 3 });
  assert.deepEqual(await f.products(), rows);
});

test('四项金额全部为0允许批量出售，缺少品牌款式的旧导入商品保留原信息后可出售', async t => {
  const f = await fixture(t);
  const zero = await f.add(product({ purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 }));
  const importedId = f.store.insertRaw({ ...product({ brand: '', style: '', shippingCents: 0 }), status: 'unsold' });
  f.store.db.prepare('UPDATE products SET updatedAt=? WHERE id=?').run(oldStamp, importedId);
  const imported = f.store.get(importedId);
  const result = await f.batch({ ids: [zero.id, importedId] });
  assert.equal(result.status, 200);
  assert.equal(result.data.updatedCount, 2);
  const rows = await f.products();
  assertOnlySoldChanged(zero, rows[0]);
  assertOnlySoldChanged(imported, rows[1]);
  assert.equal(rows[0].profitCents, 0);
  assert.equal(rows[1].brand, '');
  assert.equal(rows[1].style, '');
  const summary = await f.summary();
  assert.equal(summary.rates.salesRoi.eligibleCount, 2);
  assert.equal(summary.rates.salesRoi.excludedCount, 0);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 2500 / 9500) < 1e-12);
});

test('任一未售商品缺金额时整批拒绝，提示具体商品与字段，不信任请求中额外提供的金额', async t => {
  const f = await fixture(t);
  const complete = await f.add(product());
  const labels = [['purchaseCents', '进价'], ['rebateCents', '返利'], ['saleCents', '售价'], ['shippingCents', '运费']];
  const missing = [];
  for (const [key] of labels) missing.push(await f.add(product({ [key]: null })));
  const all = [complete, ...missing];
  const result = await f.batch({ ids: all.map(row => row.id), purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 });
  assert.equal(result.status, 400);
  for (let index = 0; index < missing.length; index++) assert.ok(result.data.error.includes(`商品 #${missing[index].id} 缺少${labels[index][1]}`));
  assert.deepEqual(await f.products(), all);
  f.store.update(complete.id, product({ shippingCents: null }));
  const changedBeforeCommit = await f.products();
  const stale = await f.batch({ ids: [complete.id] });
  assert.equal(stale.status, 400);
  assert.match(stale.data.error, /运费/);
  assert.deepEqual(await f.products(), changedBeforeCommit);
});

test('缺失提示最多展开前10件，金额缺失只影响未售，已有已售记录保持不改', async t => {
  const f = await fixture(t);
  const sold = await f.add(product(), true);
  f.store.db.prepare('UPDATE products SET shippingCents=NULL WHERE id=?').run(sold.id);
  const soldMissing = f.store.get(sold.id);
  const skipped = await f.batch({ ids: [sold.id] });
  assert.deepEqual(skipped.data, { selectedCount: 1, updatedCount: 0, skippedCount: 1 });
  assert.deepEqual(await f.products(), [soldMissing]);
  const missing = [];
  for (let index = 0; index < 12; index++) missing.push(await f.add(product({ shippingCents: null })));
  const result = await f.batch({ ids: missing.map(row => row.id) });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /另有 2 件商品待补充/);
  assert.equal((result.data.error.match(/商品 #/g) || []).length, 10);
  assert.deepEqual(await f.products(), [soldMissing, ...missing]);
});

test('无效或重复选择、不存在的ID和恢复忙碌拒绝操作，非法现有金额沿商品校验拒绝', async t => {
  const f = await fixture(t);
  const saved = await f.add(product());
  for (const ids of [[], null, '1', [saved.id, saved.id], [0], [-1], [1.5], ['1'], [Number.MAX_SAFE_INTEGER + 1], Array(MAX_RECORDS + 1).fill(saved.id)]) {
    assert.equal((await f.batch({ ids })).status, 400);
  }
  for (const body of [null, [], {}]) assert.equal((await f.batch(body)).status, 400);
  const missing = await f.batch({ ids: [saved.id, 999999] });
  assert.equal(missing.status, 404);
  assert.match(missing.data.error, /999999/);
  assert.deepEqual(await f.products(), [saved]);
  f.store.busy = true;
  try { assert.equal((await f.batch({ ids: [saved.id] })).status, 409); }
  finally { f.store.busy = false; }
  assert.deepEqual(await f.products(), [saved]);
  for (const value of [-1, 1.5, MAX_CENTS + 1]) {
    f.store.db.prepare('UPDATE products SET shippingCents=? WHERE id=?').run(value, saved.id);
    const before = await f.products();
    const rejected = await f.batch({ ids: [saved.id] });
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.error, new RegExp(`商品 #${saved.id}.*运费`));
    assert.deepEqual(await f.products(), before);
  }
});

test('不存在或已删商品使整批不写，中途SQL失败回滚已改状态和更新时间', async t => {
  const f = await fixture(t);
  const first = await f.add(product());
  const second = await f.add(product());
  const deleted = await f.add(product());
  await f.request(`/api/products/${deleted.id}`, { method: 'DELETE' });
  assert.equal((await f.batch({ ids: [first.id, deleted.id] })).status, 404);
  assert.deepEqual(await f.products(), [first, second]);
  f.store.db.exec(`CREATE TRIGGER block_test_sold BEFORE UPDATE OF status ON products WHEN OLD.id=${second.id} BEGIN SELECT RAISE(ABORT, 'test sale write failure'); END;`);
  try {
    assert.throws(() => f.store.batchSold({ ids: [first.id, second.id] }), /test sale write failure/);
    assert.deepEqual(await f.products(), [first, second]);
  } finally { f.store.db.exec('DROP TRIGGER block_test_sold'); }
  assert.equal((await f.batch({ ids: [first.id, second.id] })).data.updatedCount, 2);
});

test('批量出售支持超过50000的有效ID，重启、Excel和数据库备份恢复保留状态与所有金额', async t => {
  const f = await fixture(t);
  f.store.db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('products',?)").run(MAX_RECORDS);
  const selected = await f.add(product());
  const other = await f.add(product());
  assert.ok(selected.id > MAX_RECORDS);
  assert.equal((await f.batch({ ids: [selected.id] })).status, 200);
  const expected = await f.products();
  assert.deepEqual(expected[1], other);
  await f.restart();
  assert.deepEqual(await f.products(), expected);
  const exported = await f.request('/api/export');
  const workbook = XLSX.read(exported.data, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['商品明细'], { header: 1, defval: null });
  assert.equal(rows[1][11], '已出售');
  assert.equal(rows[1][12], '得物');
  assert.equal(rows[1][13], 17);
  assert.deepEqual(rows[1].slice(6, 11), [100, 5, 95, 120, 8]);
  assert.equal(rows[2][11], '未出售');
  assert.equal(rows[2][12], null);
  const backup = await f.request('/api/backup');
  const backupPath = path.join(f.dataDir, 'batch-sold-backup.sqlite');
  fs.writeFileSync(backupPath, backup.data);
  const snapshot = readBackup(backupPath);
  assert.equal(snapshot.products[0].status, 'sold');
  assert.equal(snapshot.products[0].shippingCents, 800);
  await f.request(`/api/products/${selected.id}/status`, { method: 'PATCH', body: { status: 'unsold', expectedStatus: 'sold' } });
  await f.store.restore(snapshot);
  assert.deepEqual(await f.products(), expected);
});
