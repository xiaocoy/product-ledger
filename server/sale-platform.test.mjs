import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { readBackup } from './store.mjs';

const item = overrides => ({
  brand: '安踏', style: '欧文一代', sku: '912631113SF-10', size: '44',
  purchaseCents: 27_518, rebateCents: 936, saleCents: 38_751, shippingCents: 220,
  ...overrides,
});

async function fixture(t, prepare) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-platform-'));
  if (prepare) prepare(dataDir);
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-platform-')) {
      throw new Error('销售平台测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = async (route, { method = 'GET', body, file, filename = 'backup.sqlite' } = {}) => {
    let headers = {}, payload;
    if (file) { payload = new FormData(); payload.append('file', new Blob([file]), filename); }
    else if (body !== undefined) { headers = { 'Content-Type': 'application/json' }; payload = JSON.stringify(body); }
    const response = await fetch(base + route, { method, headers, body: payload });
    const data = response.status === 204 ? null : response.headers.get('content-type')?.includes('application/json')
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data };
  };
  return { dataDir, request, get store() { return ledger.store; }, restart: async () => { await stop(); await start(); } };
}

function createV3Ledger(filePath) {
  const db = new DatabaseSync(filePath);
  const stamp = '2026-08-01T10:00:00.000Z';
  try {
    db.exec(`PRAGMA application_id=1279607879;
      CREATE TABLE products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        brand TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '',
        sku TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '',
        purchaseCents INTEGER, rebateCents INTEGER, saleCents INTEGER, shippingCents INTEGER,
        status TEXT NOT NULL CHECK(status IN ('sold','unsold')),
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
      );
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE extra_income (
        id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, title TEXT NOT NULL,
        amountCents INTEGER NOT NULL CHECK(typeof(amountCents)='integer' AND amountCents>0),
        note TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
      );
      CREATE TABLE unexpected_loss (
        id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, title TEXT NOT NULL,
        amountCents INTEGER NOT NULL CHECK(typeof(amountCents)='integer' AND amountCents>0),
        note TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
      );
      CREATE TABLE years (year INTEGER PRIMARY KEY CHECK(year BETWEEN 1900 AND 9999), createdAt TEXT NOT NULL);
      CREATE TABLE history_sources (key TEXT PRIMARY KEY, importKey TEXT NOT NULL);`);
    db.prepare('INSERT INTO years(year,createdAt) VALUES(2026,?)').run(stamp);
    db.prepare('INSERT INTO years(year,createdAt) VALUES(2025,?)').run(stamp);
    db.prepare('INSERT INTO products(id,brand,style,sku,size,purchaseCents,rebateCents,saleCents,shippingCents,status,createdAt,updatedAt,ledgerYear,source) VALUES(11,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('安踏', '历史已售', 'V3-SOLD', '44', 20_000, 500, 26_000, 200, 'sold', stamp, stamp, 2026, null);
    db.prepare('INSERT INTO products(id,brand,style,sku,size,purchaseCents,rebateCents,saleCents,shippingCents,status,createdAt,updatedAt,ledgerYear,source) VALUES(12,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('李宁', '历史未售', 'V3-UNSOLD', '43', 18_000, 400, null, null, 'unsold', stamp, stamp, 2026, null);
    db.prepare("UPDATE sqlite_sequence SET seq=50 WHERE name='products'").run();
    for (const [key, value] of [['seed_initialized', 'true'], ['schema_version', '3']]) {
      db.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(key, value);
    }
  } finally { db.close(); }
}

test('单件售出、一步补齐售出、编辑已售与批量标记支持得物/闲鱼，切回未售清空平台并拒绝非法平台', async t => {
  const f = await fixture(t);
  const a = (await f.request('/api/products', { method: 'POST', body: item({ style: '闲鱼单件', saleCents: null, shippingCents: null }) })).data.product;
  const b = (await f.request('/api/products', { method: 'POST', body: item({ style: '得物默认' }) })).data.product;
  const c = (await f.request('/api/products', { method: 'POST', body: item({ style: '批量闲鱼1' }) })).data.product;
  const d = (await f.request('/api/products', { method: 'POST', body: item({ style: '批量闲鱼2' }) })).data.product;
  assert.equal(a.salePlatform, null);

  // 非法销售平台在售出/编辑/批量标记均被拒绝
  assert.equal((await f.request(`/api/products/${a.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold', salePlatform: 'taobao', amounts: { saleCents: 38_000, shippingCents: 800 } } })).status, 400);
  assert.equal((await f.request(`/api/products/${b.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold', salePlatform: '' } })).status, 400);
  assert.equal((await f.request('/api/products/batch-sold', { method: 'POST', body: { ids: [c.id], salePlatform: 'pdd' } })).status, 400);

  // 一步补齐售出并指定闲鱼
  const soldA = await f.request(`/api/products/${a.id}/status`, {
    method: 'PATCH',
    body: { status: 'sold', expectedStatus: 'unsold', salePlatform: 'xianyu', amounts: { saleCents: 36_000, shippingCents: 1_200 } },
  });
  assert.equal(soldA.status, 200);
  assert.equal(soldA.data.product.salePlatform, 'xianyu');
  assert.equal(soldA.data.product.profitCents, 36_000 - (27_518 - 936) - 1_200);

  // 编辑已售商品时：省略 salePlatform 保持原平台，显式传入可修改
  const kept = await f.request(`/api/products/${a.id}`, { method: 'PUT', body: item({ style: '闲鱼单件-改款', saleCents: 36_000, shippingCents: 1_200 }) });
  assert.equal(kept.status, 200);
  assert.equal(kept.data.product.salePlatform, 'xianyu', '省略 salePlatform 时不得把闲鱼覆盖回得物');
  const switched = await f.request(`/api/products/${a.id}`, { method: 'PUT', body: item({ style: '改回得物', saleCents: 36_000, shippingCents: 1_200, salePlatform: 'dewu' }) });
  assert.equal(switched.status, 200);
  assert.equal(switched.data.product.salePlatform, 'dewu');

  // 默认得物售出后切回未售清空平台
  const soldB = await f.request(`/api/products/${b.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
  assert.equal(soldB.data.product.salePlatform, 'dewu');
  const revertedB = await f.request(`/api/products/${b.id}/status`, { method: 'PATCH', body: { status: 'unsold', expectedStatus: 'sold' } });
  assert.equal(revertedB.status, 200);
  assert.equal(revertedB.data.product.salePlatform, null);
  assert.equal(revertedB.data.product.saleCents, 38_751, '切回未售保留原售价');

  // 批量标记已出售支持指定闲鱼，且不覆盖选中里已经以得物售出的商品
  const batch = await f.request('/api/products/batch-sold', { method: 'POST', body: { ids: [a.id, c.id, d.id], salePlatform: 'xianyu' } });
  assert.equal(batch.status, 200);
  assert.deepEqual(batch.data, { selectedCount: 3, updatedCount: 2, skippedCount: 1 });
  const rows = (await f.request('/api/products')).data.products;
  assert.equal(rows.find(row => row.id === a.id).salePlatform, 'dewu', '已售商品跳过不改原平台');
  assert.equal(rows.find(row => row.id === b.id).salePlatform, null);
  assert.equal(rows.find(row => row.id === c.id).salePlatform, 'xianyu');
  assert.equal(rows.find(row => row.id === d.id).salePlatform, 'xianyu');

  // Excel 导出写入中文平台，未售留空
  const exported = await f.request('/api/export');
  const book = XLSX.read(exported.data, { type: 'buffer' });
  const sheet = XLSX.utils.sheet_to_json(book.Sheets['商品明细'], { header: 1, defval: null });
  assert.equal(sheet[0][12], '销售平台');
  assert.equal(sheet[1][12], '得物');
  assert.equal(sheet[2][12], null);
  assert.equal(sheet[3][12], '闲鱼');
  assert.equal(sheet[4][12], '闲鱼');
});

test('V3 数据库直接打开自动升级至 V5，旧已售自动归属得物，未售为 null，且补齐添加时间', async t => {
  const f = await fixture(t, dataDir => createV3Ledger(path.join(dataDir, 'ledger.sqlite')));
  assert.equal(f.store.getMeta('schema_version'), '5');
  assert.deepEqual(f.store.listYears(), [2026, 2025]);
  const sold = f.store.get(11);
  const unsold = f.store.get(12);
  assert.equal(sold.status, 'sold');
  assert.equal(sold.salePlatform, 'dewu');
  assert.equal(sold.addedDate, '2026-08-01');
  assert.equal(unsold.status, 'unsold');
  assert.equal(unsold.salePlatform, null);
  assert.equal(unsold.addedDate, '2026-08-01');
  const created = f.store.create(item());
  assert.ok(created.id > 50);
  assert.equal(created.salePlatform, null);
});

test('V3 备份可恢复到 V5 并自动补全得物，新版备份完整保留闲鱼并拒绝被篡改的平台值', async t => {
  const f = await fixture(t);
  const xianyu = (await f.request('/api/products', { method: 'POST', body: item({ style: '闲鱼鞋' }) })).data.product;
  await f.request(`/api/products/${xianyu.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold', salePlatform: 'xianyu' } });
  const unsold = (await f.request('/api/products', { method: 'POST', body: item({ style: '未售鞋' }) })).data.product;

  const v4Backup = (await f.request('/api/backup')).data;
  const v4Path = path.join(f.dataDir, 'v5.sqlite');
  fs.writeFileSync(v4Path, v4Backup);
  const v4Snapshot = readBackup(v4Path);
  assert.equal(v4Snapshot.schemaVersion, 5);
  assert.equal(v4Snapshot.products[0].salePlatform, 'xianyu');
  assert.equal(v4Snapshot.products[1].salePlatform, null);

  // 篡改 V4 备份（已售平台为空、未售带平台）均应拒绝
  for (const [name, sql] of [
    ['sold-null-platform.sqlite', "UPDATE products SET salePlatform=NULL WHERE status='sold'"],
    ['unsold-with-platform.sqlite', "UPDATE products SET salePlatform='dewu' WHERE status='unsold'"],
  ]) {
    const badPath = path.join(f.dataDir, name);
    fs.writeFileSync(badPath, v4Backup);
    const db = new DatabaseSync(badPath);
    try { db.exec(sql); } finally { db.close(); }
    assert.equal((await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(badPath), filename: name })).status, 400);
  }

  // 恢复 V3 备份：历史已售自动归属得物，未售为 null
  const v3Path = path.join(f.dataDir, 'v3-old.sqlite');
  createV3Ledger(v3Path);
  const v3Preview = await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(v3Path), filename: 'v3-old.sqlite' });
  assert.equal(v3Preview.status, 200);
  assert.equal(v3Preview.data.schemaVersion, 3);
  assert.equal((await f.request('/api/restore/commit', { method: 'POST', body: { token: v3Preview.data.token } })).status, 200);
  assert.equal(f.store.get(11).salePlatform, 'dewu');
  assert.equal(f.store.get(12).salePlatform, null);

  // 再恢复 V4 备份：闲鱼与未售均准确还原
  const v4Preview = await f.request('/api/restore/preview', { method: 'POST', file: v4Backup, filename: 'v4.sqlite' });
  assert.equal(v4Preview.status, 200);
  assert.equal((await f.request('/api/restore/commit', { method: 'POST', body: { token: v4Preview.data.token } })).status, 200);
  assert.equal(f.store.get(xianyu.id).salePlatform, 'xianyu');
  assert.equal(f.store.get(unsold.id).salePlatform, null);
});
