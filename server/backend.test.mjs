import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { validateProduct } from './store.mjs';

const example = overrides => ({ brand: '测试品牌', style: '测试款式', sku: 'same-sku', size: '44', purchaseCents: 30000, rebateCents: 1000, saleCents: 35000, shippingCents: 800, status: 'unsold', ...overrides });

async function fixture(t, seed) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-tests-'));
  const seedPath = seed ? path.join(dataDir, 'seed.json') : null;
  if (seed) fs.writeFileSync(seedPath, JSON.stringify(seed));
  let ledger; let server; let base;
  async function start() {
    ledger = createApp({ dataDir, seedPath });
    server = ledger.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (server) { await new Promise(resolve => server.close(resolve)); ledger.close(); server = null; }
  }
  await start();
  t.after(async () => {
    await stop();
    const expectedParent = path.resolve(os.tmpdir());
    if (path.dirname(path.resolve(dataDir)) !== expectedParent || !path.basename(dataDir).startsWith('ledger-tests-')) throw new Error('测试清理路径不正确');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    dataDir, get ledger() { return ledger; },
    restart: async () => { await stop(); await start(); },
    request: async (route, { method = 'GET', body, file, filename } = {}) => {
      let headers = {}; let payload;
      if (file) { payload = new FormData(); payload.append('file', new Blob([file]), filename); }
      else if (body !== undefined) { headers = { 'Content-Type': 'application/json' }; payload = JSON.stringify(body); }
      const response = await fetch(base + route, { method, headers, body: payload });
      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json()
        : response.status === 204 ? null : Buffer.from(await response.arrayBuffer());
      return { status: response.status, data, headers: response.headers };
    },
  };
}

function excelBuffer(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['序号', '品牌', '款式', '货号', '尺码', '进价', '返利', '售价', '运费'], ...rows,
  ]), 'Sheet1');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

test('金额校验区分空白与零，已出售要求全部金额，售价不自动改变状态', () => {
  const item = validateProduct(example({ shippingCents: null, saleCents: 0 }));
  assert.equal(item.status, 'unsold'); assert.equal(item.saleCents, 0); assert.equal(item.shippingCents, null);
  assert.throws(() => validateProduct(example({ status: 'sold', shippingCents: null })), /运费/);
  assert.throws(() => validateProduct(example({ purchaseCents: 300.1 })), /进价/);
  assert.throws(() => validateProduct(example({ rebateCents: -1 })), /返利/);
  assert.equal(validateProduct(example({ status: 'sold', purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 })).saleCents, 0);
});

test('同货号尺码商品独立 CRUD，利润和统计随状态变化，重新打开后仍保留', async t => {
  const f = await fixture(t);
  const first = await f.request('/api/products', { method: 'POST', body: example() });
  const second = await f.request('/api/products', { method: 'POST', body: example() });
  assert.equal(first.status, 201); assert.notEqual(first.data.product.id, second.data.product.id);
  assert.equal(first.data.product.profitCents, null);
  const sold = await f.request(`/api/products/${first.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold', profitCents: 999999 } });
  assert.equal(sold.data.product.profitCents, 5200);
  const summary = (await f.request('/api/summary')).data;
  assert.deepEqual(summary.counts, { total: 2, sold: 1, unsold: 1 });
  assert.equal(summary.metrics.purchase.cents, 60000); assert.equal(summary.metrics.rebate.cents, 2000);
  assert.equal(summary.metrics.sales.cents, 35000); assert.equal(summary.metrics.profit.cents, 5200);
  assert.equal(summary.metrics.soldNetCost.cents, 29000);
  assert.equal(summary.metrics.inventory.cents, 29000); assert.equal(summary.metrics.shipping.cents, 800);
  assert.equal(summary.metrics.netPurchase.cents, 58000);
  assert.equal(summary.metrics.netCashflow.cents, 5200 - 29000);
  assert.deepEqual(summary.soldBreakdown, { purchaseCents: 30000, rebateCents: 1000, netCostCents: 29000, saleCents: 35000, shippingCents: 800, profitCents: 5200 });
  await f.request(`/api/products/${first.data.product.id}/status`, { method: 'PATCH', body: { status: 'unsold', expectedStatus: 'sold' } });
  assert.equal((await f.request('/api/summary')).data.metrics.profit.cents, 0);
  assert.equal((await f.request('/api/products')).data.products[0].saleCents, 35000);
  assert.equal((await f.request(`/api/products/${first.data.product.id}`, { method: 'DELETE' })).status, 204);
  await f.restart();
  assert.deepEqual((await f.request('/api/products')).data.products.map(row => row.id), [second.data.product.id]);
  assert.equal((await f.request(`/api/products/${first.data.product.id}`, { method: 'DELETE' })).status, 404);
});

test('真实零值、缺失进价和负利润分别正确统计', async t => {
  const f = await fixture(t);
  await f.request('/api/products', { method: 'POST', body: example({ purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: null }) });
  await f.request('/api/products', { method: 'POST', body: example({ purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 }) });
  const loss = await f.request('/api/products', { method: 'POST', body: example({ purchaseCents: 30000, rebateCents: 0, saleCents: 29000, shippingCents: 500 }) });
  await f.request(`/api/products/${loss.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
  const summary = (await f.request('/api/summary')).data;
  assert.deepEqual(summary.metrics.purchase, { cents: 30000, missingCount: 1 });
  assert.deepEqual(summary.metrics.rebate, { cents: 0, missingCount: 1 });
  assert.deepEqual(summary.metrics.inventory, { cents: 0, purchaseCents: 0, rebateCents: 0, missingCount: 1, rebateMissingCount: 0 });
  assert.equal(summary.metrics.profit.cents, -1500);
  const incomplete = await f.request('/api/products', { method: 'POST', body: example({ shippingCents: null }) });
  const invalid = await f.request(`/api/products/${incomplete.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
  assert.equal(invalid.status, 400); assert.match(invalid.data.error, /运费/);
});

test('初始数据只载入一次，删除全部记录后不重新载入，源文件被记录为已导入', async t => {
  const sourceHash = crypto.createHash('sha256').update('source').digest('hex');
  const f = await fixture(t, { products: [example(), example({ purchaseCents: null })], sourceHash, sourceName: '初始账单.xlsx' });
  const products = (await f.request('/api/products')).data.products;
  assert.equal(products.length, 2); assert.equal(f.ledger.store.wasImported(sourceHash), true);
  for (const product of products) await f.request(`/api/products/${product.id}`, { method: 'DELETE' });
  await f.restart();
  assert.equal((await f.request('/api/products')).data.products.length, 0);
});

test('Excel 导入预览保留逐件、空白、零和文字尺码，重复导入需要明确确认', async t => {
  const f = await fixture(t);
  const file = excelBuffer([
    [1, '安踏', '同一款', 'same', 44, 300.01, 0, 350, null],
    [2, '安踏', '同一款', 'same', 44, null, 5.6, null, 0],
    [3, '李宁', '衣服', 'shirt', 'L', 100, 3, null, null],
  ]);
  const preview = await f.request('/api/import/preview', { method: 'POST', file, filename: '测试账单.xlsx' });
  assert.equal(preview.status, 200); assert.equal(preview.data.rowCount, 3); assert.equal(preview.data.fileName, '测试账单.xlsx');
  assert.deepEqual(preview.data.missing, { purchase: 1, rebate: 0, sale: 2, shipping: 2 });
  assert.equal(preview.data.preview[0].purchaseCents, 30001); assert.equal(preview.data.preview[0].rebateCents, 0);
  assert.equal(preview.data.preview[1].purchaseCents, null); assert.equal(preview.data.preview[1].shippingCents, 0);
  assert.equal(preview.data.preview[2].size, 'L'); assert.equal(preview.data.preview[0].status, 'unsold');
  assert.equal((await f.request('/api/products')).data.products.length, 0);
  const commit = await f.request('/api/import/commit', { method: 'POST', body: { token: preview.data.token } });
  assert.deepEqual(commit.data, { importedCount: 3 });
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: preview.data.token } })).status, 410);
  const duplicate = await f.request('/api/import/preview', { method: 'POST', file, filename: '测试账单.xlsx' });
  assert.equal(duplicate.data.duplicate, true);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: duplicate.data.token } })).status, 409);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: duplicate.data.token, allowDuplicate: true } })).status, 200);
  assert.equal((await f.request('/api/products')).data.products.length, 6);
});

test('错误 Excel 不会部分写入；导出保留金额数值、出售状态和利润', async t => {
  const f = await fixture(t);
  const invalid = excelBuffer([[1, '品牌', '正确', '', 'M', 300, 0, null, null], [2, '品牌', '错误', '', 'M', -100, 0, null, null]]);
  assert.equal((await f.request('/api/import/preview', { method: 'POST', file: invalid, filename: 'bad.xlsx' })).status, 400);
  assert.equal((await f.request('/api/products')).data.products.length, 0);
  const toSell = await f.request('/api/products', { method: 'POST', body: example() });
  await f.request(`/api/products/${toSell.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
  await f.request('/api/products', { method: 'POST', body: example({ purchaseCents: null }) });
  const result = await f.request('/api/export');
  assert.equal(result.status, 200); assert.match(result.headers.get('content-disposition'), /filename\*/);
  const workbook = XLSX.read(result.data, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: null });
  assert.equal(rows[0][0], '添加时间'); assert.equal(rows[0][1], '序号');
  assert.match(rows[1][0], /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(rows[1][6], 300); assert.equal(rows[1][8], 290); assert.equal(rows[1][11], '已出售'); assert.equal(rows[1][12], '得物'); assert.equal(rows[1][13], 52);
  assert.ok(Math.abs(rows[1][14] - 52 / 290) < 1e-12);
  assert.equal(rows[2][6], null); assert.equal(rows[2][8], null); assert.equal(rows[2][11], '未出售'); assert.equal(rows[2][12], null); assert.equal(rows[2][13], null); assert.equal(rows[2][14], null);
});

test('数据库备份和恢复保留 ID、金额与状态，替换前自动备份，恢复后重复导入信息仍在', async t => {
  const f = await fixture(t);
  const initial = (await f.request('/api/products', { method: 'POST', body: example() })).data.product;
  const first = (await f.request(`/api/products/${initial.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } })).data.product;
  const second = (await f.request('/api/products', { method: 'POST', body: example({ purchaseCents: null }) })).data.product;
  const sourceHash = crypto.createHash('sha256').update('previously-imported-file').digest('hex');
  f.ledger.store.setImport(sourceHash, '旧账单.xlsx');
  const backup = await f.request('/api/backup');
  assert.equal(backup.status, 200); assert.equal(backup.data.subarray(0, 15).toString(), 'SQLite format 3');
  await f.request(`/api/products/${first.id}`, { method: 'DELETE' });
  await f.request('/api/products', { method: 'POST', body: example({ style: '后来新增' }) });
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: backup.data, filename: '备份.sqlite' });
  assert.equal(preview.status, 200); assert.equal(preview.data.rowCount, 2);
  const restore = await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } });
  assert.equal(restore.status, 200); assert.equal(restore.data.restoredCount, 2);
  assert.equal(fs.existsSync(path.join(f.dataDir, 'backups', restore.data.backupName)), true);
  assert.deepEqual((await f.request('/api/products')).data.products, [first, second]);
  assert.equal(f.ledger.store.wasImported(sourceHash), true);
  assert.match(restore.data.backupName, /^恢复前备份-\d{4}-\d{2}-\d{2}-/);
  const later = (await f.request('/api/products', { method: 'POST', body: example() })).data.product;
  assert.ok(later.id > second.id + 1);
  await f.request(`/api/products/${later.id}`, { method: 'DELETE' });
  await f.restart();
  assert.deepEqual((await f.request('/api/summary')).data.counts, { total: 2, sold: 1, unsold: 1 });
  assert.equal((await f.request('/api/restore/preview', { method: 'POST', file: Buffer.from('not a database'), filename: 'bad.sqlite' })).status, 400);
  assert.equal((await f.request('/api/products')).data.products.length, 2);
});
