import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { MAX_CENTS, MAX_RECORDS, readBackup } from './store.mjs';

const product = overrides => ({ brand: '测试品牌', style: '批量运费商品', sku: 'same-sku', size: '44', purchaseCents: 10_000, rebateCents: 500, saleCents: 12_000, shippingCents: null, ...overrides });
const oldStamp = '2026-11-14T08:00:00.000Z';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-batch-shipping-'));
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-batch-shipping-')) throw new Error('批量运费测试清理路径不正确');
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
    batch: body => request('/api/products/batch-shipping', { method: 'POST', body }),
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

function assertOnlyShippingChanged(before, after, shippingCents) {
  assert.equal(after.shippingCents, shippingCents);
  assert.notEqual(after.updatedAt, before.updatedAt);
  assert.ok(Number.isFinite(Date.parse(after.updatedAt)));
  const unchanged = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['shippingCents', 'updatedAt', 'profitCents', 'roi'].includes(key)));
  assert.deepEqual(unchanged(after), unchanged(before));
}

test('批量运费默认只填空白，0 是已填金额，未选的同货号商品保持完整记录', async t => {
  const f = await fixture(t);
  const blank = await f.add(product());
  const zero = await f.add(product({ shippingCents: 0 }));
  const filled = await f.add(product({ shippingCents: 1299 }));
  const unselected = await f.add(product());
  const result = await f.batch({ ids: [blank.id, zero.id, filled.id], shippingCents: 888, status: 'sold', purchaseCents: 1 });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { selectedCount: 3, updatedCount: 1, skippedCount: 2, unchangedCount: 0 });
  const rows = await f.products();
  assertOnlyShippingChanged(blank, rows[0], 888);
  assert.equal(rows[0].status, 'unsold');
  assert.equal(rows[0].profitCents, null);
  assert.deepEqual(rows.slice(1), [zero, filled, unselected]);
  const noChanges = await f.batch({ ids: [blank.id, zero.id], shippingCents: 0, mode: 'empty-only' });
  assert.deepEqual(noChanges.data, { selectedCount: 2, updatedCount: 0, skippedCount: 2, unchangedCount: 0 });
  assert.deepEqual(await f.products(), rows);
});

test('覆盖模式更新已售和未售运费，销售状态不变，利润及平均利润率按新运费重算', async t => {
  const f = await fixture(t);
  const sold = await f.add(product({ shippingCents: 0 }), true);
  const unsold = await f.add(product());
  const same = await f.add(product({ shippingCents: 800 }));
  const extra = await f.add(product({ shippingCents: 300 }), true);
  const beforeSummary = await f.summary();
  const result = await f.batch({ ids: [sold.id, unsold.id, same.id], shippingCents: 800, mode: 'overwrite' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { selectedCount: 3, updatedCount: 2, skippedCount: 0, unchangedCount: 1 });
  const rows = await f.products();
  assertOnlyShippingChanged(sold, rows[0], 800);
  assertOnlyShippingChanged(unsold, rows[1], 800);
  assert.equal(rows[0].status, 'sold');
  assert.equal(rows[0].profitCents, 1700);
  assert.equal(rows[1].status, 'unsold');
  assert.equal(rows[1].profitCents, null);
  assert.deepEqual(rows.slice(2), [same, extra]);
  const summary = await f.summary();
  assert.deepEqual(summary.counts, beforeSummary.counts);
  assert.equal(summary.metrics.shipping.cents, 1100);
  assert.equal(summary.metrics.salesProfit.cents, 3900);
  assert.equal(summary.metrics.totalProfit.cents, 3900);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 3900 / 19000) < 1e-12);
  const zeros = await f.batch({ ids: [sold.id, unsold.id], shippingCents: 0, mode: 'overwrite' });
  assert.equal(zeros.data.updatedCount, 2);
  assert.equal((await f.products())[0].profitCents, 2500);
});

test('非法金额、选择或模式均拒绝，记录与更新时间保持原样，恢复忙碌时返回409', async t => {
  const f = await fixture(t);
  const saved = await f.add(product());
  for (const shippingCents of [-1, 1.5, null, '100', MAX_CENTS + 1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await f.batch({ ids: [saved.id], shippingCents })).status, 400);
  }
  for (const ids of [[], null, '1', [saved.id, saved.id], [0], [-1], [1.5], ['1'], [Number.MAX_SAFE_INTEGER + 1], Array(MAX_RECORDS + 1).fill(saved.id)]) {
    assert.equal((await f.batch({ ids, shippingCents: 0 })).status, 400);
  }
  for (const mode of ['unknown', '', null, 0]) {
    assert.equal((await f.batch({ ids: [saved.id], shippingCents: 0, mode })).status, 400);
  }
  for (const body of [null, [], {}]) assert.equal((await f.batch(body)).status, 400);
  assert.deepEqual(await f.products(), [saved]);
  f.store.busy = true;
  try { assert.equal((await f.batch({ ids: [saved.id], shippingCents: 0 })).status, 409); }
  finally { f.store.busy = false; }
  assert.deepEqual(await f.products(), [saved]);
});

test('任一商品不存在或已删除时全不写，数据库中途写入失败会回滚已更新运费', async t => {
  const f = await fixture(t);
  const first = await f.add(product());
  const second = await f.add(product({ shippingCents: 123 }));
  const deleted = await f.add(product());
  await f.request(`/api/products/${deleted.id}`, { method: 'DELETE' });
  const original = [first, second];
  for (const ids of [[first.id, deleted.id], [999999, second.id]]) {
    assert.equal((await f.batch({ ids, shippingCents: 800, mode: 'overwrite' })).status, 404);
    assert.deepEqual(await f.products(), original);
  }
  f.store.db.exec(`CREATE TRIGGER block_test_shipping BEFORE UPDATE OF shippingCents ON products WHEN OLD.id=${second.id} BEGIN SELECT RAISE(ABORT, 'test write failure'); END;`);
  try {
    assert.throws(() => f.store.batchShipping({ ids: [first.id, second.id], shippingCents: 800, mode: 'overwrite' }), /test write failure/);
    assert.deepEqual(await f.products(), original);
  } finally { f.store.db.exec('DROP TRIGGER block_test_shipping'); }
  assert.equal((await f.batch({ ids: [first.id, second.id], shippingCents: 800, mode: 'overwrite' })).data.updatedCount, 2);
});

test('批量运费支持序号超过记录上限的商品，金额上限、重启、导出和备份恢复保持准确', async t => {
  const f = await fixture(t);
  f.store.db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('products',?)").run(MAX_RECORDS);
  const sold = await f.add(product({ shippingCents: 0 }), true);
  const unsold = await f.add(product());
  assert.ok(sold.id > MAX_RECORDS);
  const result = await f.batch({ ids: [sold.id, unsold.id], shippingCents: MAX_CENTS, mode: 'overwrite' });
  assert.equal(result.status, 200);
  assert.equal(result.data.updatedCount, 2);
  const expected = await f.products();
  assert.equal(expected[0].profitCents, 2500 - MAX_CENTS);
  await f.restart();
  assert.deepEqual(await f.products(), expected);
  const exported = await f.request('/api/export');
  const workbook = XLSX.read(exported.data, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['商品明细'], { header: 1 });
  assert.equal(rows[1][10], MAX_CENTS / 100);
  assert.equal(rows[2][10], MAX_CENTS / 100);
  assert.equal(rows[1][11], '已出售');
  assert.equal(rows[1][12], '得物');
  assert.equal(rows[1][13], (2500 - MAX_CENTS) / 100);
  const backup = await f.request('/api/backup');
  const backupPath = path.join(f.dataDir, 'batch-shipping-backup.sqlite');
  fs.writeFileSync(backupPath, backup.data);
  const snapshot = readBackup(backupPath);
  assert.deepEqual(snapshot.products.map(row => row.shippingCents), [MAX_CENTS, MAX_CENTS]);
  await f.batch({ ids: [sold.id, unsold.id], shippingCents: 0, mode: 'overwrite' });
  await f.store.restore(snapshot);
  assert.deepEqual(await f.products(), expected);
});

test('按总运费均摊精确到分无尾差，只填空白仅均摊空白商品，且仅运费支持均摊', async t => {
  const f = await fixture(t);
  const p1 = await f.add(product({ saleCents: 12_000, shippingCents: null }));
  const p2 = await f.add(product({ saleCents: 12_000, shippingCents: null }));
  const p3 = await f.add(product({ saleCents: 12_000, shippingCents: null }));
  const filled = await f.add(product({ saleCents: 12_000, shippingCents: 500 }));
  const zero = await f.add(product({ saleCents: 12_000, shippingCents: 0 }));

  // empty-only：总运费 10.00 元（1000 分）仅均摊给 3 件空白商品 -> 334, 333, 333，合计严格等于 1000
  const splitBlank = await f.batch({
    ids: [p1.id, filled.id, p2.id, zero.id, p3.id],
    shippingCents: 1000,
    mode: 'empty-only',
    splitMode: 'split-total',
  });
  assert.equal(splitBlank.status, 200);
  assert.deepEqual(splitBlank.data, { selectedCount: 5, updatedCount: 3, skippedCount: 2, unchangedCount: 0 });
  const afterBlank = await f.products();
  assert.equal(afterBlank.find(r => r.id === p1.id).shippingCents, 334);
  assert.equal(afterBlank.find(r => r.id === p2.id).shippingCents, 333);
  assert.equal(afterBlank.find(r => r.id === p3.id).shippingCents, 333);
  assert.equal(afterBlank.find(r => r.id === filled.id).shippingCents, 500, '已有运费跳过');
  assert.equal(afterBlank.find(r => r.id === zero.id).shippingCents, 0, '0 元运费跳过');

  // 全部切为已售，核对总销售运费精确等于 334+333+333 = 1000 分（无尾差）
  for (const id of [p1.id, p2.id, p3.id]) {
    assert.equal((await f.request(`/api/products/${id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } })).status, 200);
  }
  const summary = await f.summary();
  assert.equal(summary.metrics.shipping.cents, 1000);
  assert.equal(summary.metrics.salesProfit.cents, (12_000 - 9_500) * 3 - 1000);

  // overwrite：总运费 10.00 元均摊给 3 件已有完全相同运费的商品 -> 全部 unchanged
  const repeat = await f.batch({ ids: [p1.id, p2.id, p3.id], shippingCents: 1000, mode: 'overwrite', splitMode: 'split-total' });
  assert.equal(repeat.status, 200);
  assert.deepEqual(repeat.data, { selectedCount: 3, updatedCount: 0, skippedCount: 0, unchangedCount: 3 });

  // overwrite：总运费 26.00 元（2600 分）均摊给 5 件 -> 每件 520 分
  const even = await f.batch({ ids: [p1.id, p2.id, p3.id, filled.id, zero.id], shippingCents: 2600, mode: 'overwrite', splitMode: 'split-total' });
  assert.equal(even.status, 200);
  assert.deepEqual(even.data, { selectedCount: 5, updatedCount: 5, skippedCount: 0, unchangedCount: 0 });
  assert.deepEqual((await f.products()).map(r => r.shippingCents), [520, 520, 520, 520, 520]);

  // 0 元总运费均摊
  const zeroSplit = await f.batch({ ids: [p1.id, p2.id], shippingCents: 0, mode: 'overwrite', splitMode: 'split-total' });
  assert.equal(zeroSplit.status, 200);
  assert.equal((await f.products()).find(r => r.id === p1.id).shippingCents, 0);
  assert.equal((await f.products()).find(r => r.id === p2.id).shippingCents, 0);

  // 非法 splitMode 拒绝；返利和售价不支持 split-total
  for (const splitMode of ['invalid', '', null, 1]) {
    assert.equal((await f.batch({ ids: [p1.id], shippingCents: 100, mode: 'overwrite', splitMode })).status, 400);
  }
  assert.equal((await f.request('/api/products/batch-rebate', { method: 'POST', body: { ids: [p1.id], rebateCents: 100, mode: 'overwrite', splitMode: 'split-total' } })).status, 400);
  assert.equal((await f.request('/api/products/batch-sale', { method: 'POST', body: { ids: [p1.id], saleCents: 100, mode: 'overwrite', splitMode: 'split-total' } })).status, 400);
});
