import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { DEFAULT_BACKLOG_DAYS, readBackup, shanghaiDateOf } from './store.mjs';

const item = overrides => ({
  brand: '安踏', style: '欧文一代', sku: 'ANTA-99', size: '44',
  purchaseCents: 28_000, rebateCents: 800, saleCents: 36_000, shippingCents: 220,
  ...overrides,
});

async function fixture(t, prepare) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-added-date-'));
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-added-date-')) {
      throw new Error('添加时间测试清理路径不正确');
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

function createV4Ledger(filePath) {
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`PRAGMA application_id=1279607879;
      CREATE TABLE products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        brand TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '',
        sku TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '',
        purchaseCents INTEGER, rebateCents INTEGER, saleCents INTEGER, shippingCents INTEGER,
        status TEXT NOT NULL CHECK(status IN ('sold','unsold')),
        salePlatform TEXT CHECK(salePlatform IN ('dewu','xianyu')),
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
    db.prepare('INSERT INTO years(year,createdAt) VALUES(2026,?)').run('2026-10-01T00:00:00.000Z');
    // UTC 2026-10-20T18:30:00.000Z -> Asia/Shanghai 2026-10-21 02:30:00
    db.prepare('INSERT INTO products(id,brand,style,sku,size,purchaseCents,rebateCents,saleCents,shippingCents,status,salePlatform,createdAt,updatedAt,ledgerYear,source) VALUES(5,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('耐克', '凌晨录入款', 'NK-UTC', '43', 40_000, 0, null, null, 'unsold', null, '2026-10-20T18:30:00.000Z', '2026-10-20T18:30:00.000Z', 2026, null);
    db.prepare('INSERT INTO products(id,brand,style,sku,size,purchaseCents,rebateCents,saleCents,shippingCents,status,salePlatform,createdAt,updatedAt,ledgerYear,source) VALUES(6,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('李宁', '闲鱼旧已售', 'LN-XY', '44', 30_000, 500, 38_000, 220, 'sold', 'xianyu', '2026-09-15T06:00:00.000Z', '2026-09-15T06:00:00.000Z', 2026, null);
    db.prepare("UPDATE sqlite_sequence SET seq=20 WHERE name='products'").run();
    for (const [key, value] of [['seed_initialized', 'true'], ['schema_version', '4']]) {
      db.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(key, value);
    }
  } finally { db.close(); }
}

test('商品 addedDate 默认北京时间今天、支持新增/编辑修改、省略保留原值、查验退回不重置、拒绝非法日期', async t => {
  const f = await fixture(t);
  const today = shanghaiDateOf();

  const defaultItem = (await f.request('/api/products', { method: 'POST', body: item() })).data.product;
  assert.equal(defaultItem.addedDate, today);

  const customItem = (await f.request('/api/products', { method: 'POST', body: item({ addedDate: '2026-10-01' }) })).data.product;
  assert.equal(customItem.addedDate, '2026-10-01');

  // 非法 addedDate 拒绝
  for (const bad of ['', null, 123, '2026-1-5', '2026-02-29', '2026-04-31', '0000-01-01']) {
    assert.equal((await f.request('/api/products', { method: 'POST', body: item({ addedDate: bad }) })).status, 400);
    assert.equal((await f.request(`/api/products/${customItem.id}`, { method: 'PUT', body: item({ addedDate: bad }) })).status, 400);
  }

  // PUT 省略 addedDate 保留原值；显式传入可修改
  const kept = await f.request(`/api/products/${customItem.id}`, { method: 'PUT', body: item({ style: '改款不改日期' }) });
  assert.equal(kept.status, 200);
  assert.equal(kept.data.product.addedDate, '2026-10-01');
  const updated = await f.request(`/api/products/${customItem.id}`, { method: 'PUT', body: item({ style: '改日期', addedDate: '2026-09-18' }) });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.product.addedDate, '2026-09-18');

  // 查验退回手里（继续转卖）保留原添加时间
  const ret = await f.request(`/api/products/${customItem.id}/return`, {
    method: 'POST',
    body: { disposition: 'keep', date: today, outboundShippingCents: 1_000, returnShippingCents: 1_200 },
  });
  assert.equal(ret.status, 200);
  assert.equal(ret.data.product.addedDate, '2026-09-18');

  // Excel 导出将添加时间放在第 1 列（序号左边）
  const exported = await f.request('/api/export');
  const book = XLSX.read(exported.data, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets['商品明细'], { header: 1, defval: null });
  assert.equal(rows[0][0], '添加时间');
  assert.equal(rows[0][1], '序号');
  assert.equal(rows[1][0], today);
  assert.equal(rows[2][0], '2026-09-18');
});

test('积压提醒天数默认 35 天，支持持久化修改、重启保留、校验非法输入，并随 V5 备份恢复', async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.request('/api/settings')).data, { backlogDays: DEFAULT_BACKLOG_DAYS });

  for (const bad of [null, [], {}, { backlogDays: 0 }, { backlogDays: -5 }, { backlogDays: 35.5 }, { backlogDays: '35' }, { backlogDays: 3651 }]) {
    assert.equal((await f.request('/api/settings', { method: 'PUT', body: bad })).status, 400);
  }
  assert.deepEqual((await f.request('/api/settings')).data, { backlogDays: 35 });

  const saved = await f.request('/api/settings', { method: 'PUT', body: { backlogDays: 45 } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, { backlogDays: 45 });

  await f.restart();
  assert.deepEqual((await f.request('/api/settings')).data, { backlogDays: 45 });

  const created = (await f.request('/api/products', { method: 'POST', body: item({ addedDate: '2026-08-12' }) })).data.product;
  const v5Backup = (await f.request('/api/backup')).data;
  const v5Path = path.join(f.dataDir, 'v5.sqlite');
  fs.writeFileSync(v5Path, v5Backup);
  const snap = readBackup(v5Path);
  assert.equal(snap.schemaVersion, 5);
  assert.equal(snap.products[0].addedDate, '2026-08-12');

  // 修改为 20 天后恢复备份，应还原回 45 天和原 addedDate
  await f.request('/api/settings', { method: 'PUT', body: { backlogDays: 20 } });
  await f.request(`/api/products/${created.id}`, { method: 'PUT', body: item({ addedDate: '2026-12-01' }) });
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: v5Backup, filename: 'v5.sqlite' });
  assert.equal(preview.status, 200);
  assert.equal((await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } })).status, 200);
  assert.deepEqual((await f.request('/api/settings')).data, { backlogDays: 45 });
  assert.equal(f.store.get(created.id).addedDate, '2026-08-12');

  // 篡改 V5 备份的 addedDate 或 backlog_alert_days 均拒绝
  for (const [name, sql] of [
    ['null-added-date.sqlite', 'UPDATE products SET addedDate=NULL'],
    ['bad-added-date.sqlite', "UPDATE products SET addedDate='2026-02-30'"],
    ['bad-backlog-days.sqlite', "UPDATE metadata SET value='0' WHERE key='backlog_alert_days'"],
    ['overflow-backlog-days.sqlite', "UPDATE metadata SET value='9999' WHERE key='backlog_alert_days'"],
  ]) {
    const badPath = path.join(f.dataDir, name);
    fs.writeFileSync(badPath, v5Backup);
    const db = new DatabaseSync(badPath);
    try { db.exec(sql); } finally { db.close(); }
    assert.equal((await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(badPath), filename: name })).status, 400);
  }
});

test('V4 数据库自动升级与 V4 备份恢复均按北京时间 createdAt 准确补齐 addedDate', async t => {
  const f = await fixture(t, dataDir => createV4Ledger(path.join(dataDir, 'ledger.sqlite')));
  assert.equal(f.store.getMeta('schema_version'), '5');
  assert.equal(f.store.get(5).addedDate, '2026-10-21', 'UTC 18:30 应转换为北京时间次日 2026-10-21');
  assert.equal(f.store.get(6).addedDate, '2026-09-15');
  assert.equal(f.store.get(6).salePlatform, 'xianyu');
  assert.deepEqual(f.store.getSettings(), { backlogDays: 35 });

  // 测试从 V4 备份恢复
  const v4Path = path.join(f.dataDir, 'old-v4.sqlite');
  createV4Ledger(v4Path);
  await f.request('/api/settings', { method: 'PUT', body: { backlogDays: 15 } });
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(v4Path), filename: 'old-v4.sqlite' });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.schemaVersion, 4);
  assert.equal((await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } })).status, 200);
  assert.equal(f.store.get(5).addedDate, '2026-10-21');
  assert.equal(f.store.get(6).addedDate, '2026-09-15');
  assert.deepEqual(f.store.getSettings(), { backlogDays: 35 });
});
