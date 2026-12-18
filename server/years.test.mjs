import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { readBackup } from './store.mjs';

const product = overrides => ({ brand: '年度测试', style: '同款商品', sku: 'same-sku', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, ...overrides });
const entry = overrides => ({ date: '2026-11-24', title: '年度收支', amountCents: 1000, note: '', ...overrides });
const history = overrides => ({ importKey: 'history-fixture', fileName: '历史账单.xlsx', products: [], extraIncome: [], unexpectedLoss: [], ...overrides });

async function fixture(t, prepare) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-years-'));
  if (prepare) prepare(dataDir);
  let ledger, server, origin;
  async function start() {
    ledger = createApp({ dataDir, seedPath: null });
    server = ledger.app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    origin = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (!server) return;
    await new Promise(resolve => server.close(resolve));
    ledger.close(); server = null;
  }
  await start();
  t.after(async () => {
    await stop();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-years-')) throw new Error('年度测试清理目录不正确');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = async (route, { method = 'GET', body, file, filename = '测试.xlsx', fields = {} } = {}) => {
    let payload, headers = {};
    if (file) {
      payload = new FormData(); payload.append('file', new Blob([file]), filename);
      for (const [key, value] of Object.entries(fields)) payload.append(key, String(value));
    } else if (body !== undefined) { headers = { 'Content-Type': 'application/json' }; payload = JSON.stringify(body); }
    const response = await fetch(origin + route, { method, headers, body: payload });
    const data = response.status === 204 ? null : response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data };
  };
  return { dataDir, request, get store() { return ledger.store; }, restart: async () => { await stop(); await start(); } };
}

function createV2(filePath) {
  const db = new DatabaseSync(filePath);
  const stamp = '2024-01-02T03:04:05.000Z';
  try {
    db.exec(`PRAGMA application_id=1279607879;
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT,brand TEXT NOT NULL,style TEXT NOT NULL,sku TEXT NOT NULL,size TEXT NOT NULL,purchaseCents INTEGER,rebateCents INTEGER,saleCents INTEGER,shippingCents INTEGER,status TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
      CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE extra_income (id INTEGER PRIMARY KEY AUTOINCREMENT,date TEXT NOT NULL,title TEXT NOT NULL,amountCents INTEGER NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
      CREATE TABLE unexpected_loss (id INTEGER PRIMARY KEY AUTOINCREMENT,date TEXT NOT NULL,title TEXT NOT NULL,amountCents INTEGER NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);`);
    db.prepare('INSERT INTO products VALUES(9,?,?,?,?,?,?,?,?,?,?,?)').run('旧品牌', '旧商品', 'old-sku', '44', 10000, 0, 12000, 0, 'sold', stamp, stamp);
    db.prepare('INSERT INTO extra_income VALUES(7,?,?,?,?,?,?)').run('2025-02-03', '旧收入', 321, '原备注', stamp, stamp);
    db.prepare('INSERT INTO unexpected_loss VALUES(5,?,?,?,?,?,?)').run('2024-04-05', '旧损失', 123, '', stamp, stamp);
    db.exec("UPDATE sqlite_sequence SET seq=99 WHERE name='products'; UPDATE sqlite_sequence SET seq=80 WHERE name='extra_income'; UPDATE sqlite_sequence SET seq=40 WHERE name='unexpected_loss';");
    for (const [key, value] of [['seed_initialized', 'true'], ['schema_version', '2'], [`import:${'a'.repeat(64)}`, '{}']]) db.prepare('INSERT INTO metadata VALUES(?,?)').run(key, value);
  } finally { db.close(); }
}

test('V2 原记录归2026且日期/金额/身份/序号不变，空年份独立保存并严格校验', async t => {
  const f = await fixture(t, dataDir => createV2(path.join(dataDir, 'ledger.sqlite')));
  assert.deepEqual(f.store.listYears(), [2026]);
  assert.equal(f.store.getMeta('schema_version'), '5');
  assert.equal(f.store.wasImported('a'.repeat(64), 2026), true);
  const row = f.store.get(9);
  assert.equal(row.ledgerYear, 2026); assert.equal(row.createdAt, '2024-01-02T03:04:05.000Z');
  assert.equal(row.saleCents, 12000); assert.equal(row.profitCents, 2000); assert.equal(row.source, null);
  assert.equal(f.store.getEntry('income', 7).date, '2025-02-03');
  assert.equal(f.store.getEntry('income', 7).ledgerYear, 2026);
  assert.equal((await f.request('/api/products?year=2024')).status, 404);
  for (const year of [2024, 2027]) assert.equal((await f.request('/api/years', { method: 'POST', body: { year } })).status, 201);
  assert.equal((await f.request('/api/years', { method: 'POST', body: { year: 2027 } })).status, 409);
  for (const year of ['2025', null, 2025.5, 1899, 10000, [], {}]) assert.equal((await f.request('/api/years', { method: 'POST', body: { year } })).status, 400);
  for (const suffix of ['null', '2026.0', '2026&year=2024', '2024abc']) assert.equal((await f.request('/api/products?year=' + suffix)).status, 400);
  const blank = (await f.request('/api/summary?year=2027')).data;
  assert.deepEqual(blank.counts, { total: 0, sold: 0, unsold: 0 });
  assert.equal(blank.metrics.totalProfit.cents, 0); assert.equal(blank.rates.salesRoi.value, null); assert.equal(blank.rates.salesMargin.value, null);
  assert.ok(f.store.create(product()).id > 99);
  assert.ok(f.store.createEntry('income', entry()).id > 80);
  assert.ok(f.store.createEntry('loss', entry()).id > 40);
  await f.restart();
  assert.deepEqual(f.store.listYears(), [2027, 2026, 2024]);
  assert.deepEqual(f.store.list(2027), []);
});

test('年度API隔离商品/收支/统计，跨年ID与批量整批拒绝，不允许伪造来源豁免', async t => {
  const f = await fixture(t);
  f.store.createYear(2024); f.store.createYear(2025);
  const a = f.store.create(product({ ledgerYear: 2024 }));
  const b = f.store.create(product({ ledgerYear: 2025, purchaseCents: 0 }));
  const income = f.store.createEntry('income', entry({ ledgerYear: 2024, amountCents: 3000 }));
  const loss = f.store.createEntry('loss', entry({ ledgerYear: 2025, amountCents: 1000 }));
  assert.deepEqual((await f.request('/api/products?year=2024')).data.products, [a]);
  assert.deepEqual((await f.request('/api/extra-income?year=2025')).data.entries, []);
  assert.equal((await f.request('/api/summary?year=2024')).data.metrics.totalProfit.cents, 3000);
  assert.equal((await f.request('/api/summary?year=2025')).data.metrics.totalProfit.cents, -1000);
  for (const [route, method, body] of [
    [`/api/products/${a.id}`, 'PUT', product({ ledgerYear: 2025 })],
    [`/api/products/${a.id}/status`, 'PATCH', { ledgerYear: 2025, status: 'sold', expectedStatus: 'unsold' }],
    [`/api/products/${a.id}?year=2025`, 'DELETE'],
    [`/api/extra-income/${income.id}`, 'PUT', entry({ ledgerYear: 2025 })],
    [`/api/unexpected-loss/${loss.id}?year=2024`, 'DELETE'],
    ['/api/products/batch-shipping', 'POST', { ledgerYear: 2024, ids: [a.id, b.id], shippingCents: 99, mode: 'overwrite' }],
    ['/api/products/batch-sold', 'POST', { ledgerYear: 2024, ids: [a.id, b.id] }],
  ]) assert.equal((await f.request(route, { method, body })).status, 404);
  assert.deepEqual(f.store.get(a.id, 2024), a); assert.deepEqual(f.store.get(b.id, 2025), b);
  for (const ledgerYear of ['2024', null, [], {}, 2024.1]) assert.equal((await f.request('/api/products', { method: 'POST', body: product({ ledgerYear }) })).status, 400);
  const forged = (await f.request('/api/products', { method: 'POST', body: product({ ledgerYear: 2024, purchaseCents: null, source: { key: 'forged' }, status: 'sold' }) })).data.product;
  assert.equal(forged.source, null); assert.equal(forged.status, 'unsold');
  assert.equal((await f.request(`/api/products/${forged.id}/status`, { method: 'PATCH', body: { ledgerYear: 2024, status: 'sold', expectedStatus: 'unsold', source: { key: 'forged' } } })).status, 400);
  assert.equal((await f.request('/api/extra-income', { method: 'POST', body: entry({ ledgerYear: 2024, date: null, source: { key: 'forged' } }) })).status, 400);
  assert.deepEqual(f.store.getEntry('income', income.id, 2024), income);
});

test('可信历史缺价已售可分次补齐，完成后禁止清空；未知日期可编辑但来源不可篡改', async t => {
  const f = await fixture(t);
  const origin = { key: 'row:product', sheet: 'Sheet1', row: 94, note: '原始备注' };
  f.store.commitHistory(history({ products: [product({ ledgerYear: 2024, status: 'sold', purchaseCents: null, saleCents: null, source: origin })], extraIncome: [entry({ ledgerYear: 2024, date: null, source: { key: 'row:income', note: '原收入' } })] }));
  let saved = f.store.list(2024)[0];
  assert.equal(saved.status, 'sold'); assert.equal(saved.profitCents, null);
  assert.equal(f.store.summary(2024).rates.salesRoi.excludedCount, 1);
  const partial = await f.request(`/api/products/${saved.id}`, { method: 'PUT', body: product({ ledgerYear: 2024, purchaseCents: 10000, saleCents: null, source: { key: 'spoof' } }) });
  assert.equal(partial.status, 200); assert.equal(partial.data.product.profitCents, null);
  assert.deepEqual(partial.data.product.source, origin);
  const complete = await f.request(`/api/products/${saved.id}`, { method: 'PUT', body: product({ ledgerYear: 2024 }) });
  assert.equal(complete.status, 200); saved = complete.data.product; assert.equal(saved.profitCents, 2000);
  assert.equal((await f.request(`/api/products/${saved.id}`, { method: 'PUT', body: product({ ledgerYear: 2024, purchaseCents: null }) })).status, 400);
  assert.deepEqual(f.store.get(saved.id, 2024), saved);
  const adjustment = f.store.listEntries('income', 2024)[0];
  const updated = await f.request(`/api/extra-income/${adjustment.id}`, { method: 'PUT', body: entry({ ledgerYear: 2024, date: null, amountCents: 2800, source: null }) });
  assert.equal(updated.status, 200); assert.equal(updated.data.entry.date, null); assert.deepEqual(updated.data.entry.source, adjustment.source);
  assert.equal(f.store.summary(2024).metrics.totalProfit.cents, 4800);
});

test('历史校验/SQL失败整批回滚，文件和来源记录包括已删除记录均不能重复导入', async t => {
  const f = await fixture(t);
  const payload = history({ products: [product({ ledgerYear: 2024, source: { key: 'product-key' } })], extraIncome: [entry({ ledgerYear: 2024, date: null, source: { key: 'income-key' } })] });
  assert.throws(() => f.store.commitHistory({ ...payload, extraIncome: [entry({ ledgerYear: 2024, date: '2024-02-30', source: { key: 'income-key' } })] }), /日期/);
  assert.deepEqual(f.store.listYears(), [2026]); assert.equal(f.store.count(), 0);
  f.store.db.exec("CREATE TRIGGER fail_history BEFORE INSERT ON extra_income BEGIN SELECT RAISE(ABORT,'test history failure'); END;");
  assert.throws(() => f.store.commitHistory(payload), /test history failure/);
  assert.deepEqual(f.store.listYears(), [2026]); assert.equal(f.store.count(), 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM history_sources').get().n, 0);
  f.store.db.exec('DROP TRIGGER fail_history');
  assert.equal(f.store.commitHistory(payload).productCount, 1);
  const saved = f.store.list(2024)[0];
  assert.throws(() => f.store.commitHistory(payload), error => error.status === 409);
  assert.throws(() => f.store.commitHistory({ ...payload, importKey: 'renamed' }), error => error.status === 409);
  f.store.delete(saved.id, 2024);
  assert.throws(() => f.store.commitHistory({ ...payload, importKey: 'after-delete' }), error => error.status === 409);
  assert.equal(f.store.listEntries('income', 2024).length, 1);
});

test('常规Excel预览冻结年份，文件去重按年份，导出只含当前年且标明年度', async t => {
  const f = await fixture(t); f.store.createYear(2024); f.store.createYear(2025);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['品牌', '款式', '进价', '返利', '售价', '运费'], ['测试', '历史商品', 100, 0, 120, 0]]), '商品');
  const file = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const first = await f.request('/api/import/preview', { method: 'POST', file, fields: { ledgerYear: 2024 } });
  assert.equal(first.data.ledgerYear, 2024); assert.equal(first.data.preview[0].ledgerYear, 2024);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: first.data.token, ledgerYear: 2025 } })).status, 409);
  assert.equal(f.store.count(), 0);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: first.data.token } })).status, 200);
  const again = await f.request('/api/import/preview?year=2024', { method: 'POST', file });
  assert.equal(again.data.duplicate, true);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: again.data.token } })).status, 409);
  const other = await f.request('/api/import/preview?year=2025', { method: 'POST', file });
  assert.equal(other.data.duplicate, false);
  assert.equal((await f.request('/api/import/commit', { method: 'POST', body: { token: other.data.token, ledgerYear: 2025 } })).status, 200);
  f.store.createEntry('income', entry({ ledgerYear: 2024, date: '2024-01-02' }));
  f.store.createEntry('loss', entry({ ledgerYear: 2025, date: '2025-01-02' }));
  const exported = await f.request('/api/export?year=2024');
  const book = XLSX.read(exported.data, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['商品明细', '额外收入', '意外损失']);
  const goods = XLSX.utils.sheet_to_json(book.Sheets['商品明细'], { header: 1 });
  assert.equal(goods.length, 2); assert.equal(goods[1][15], 2024);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets['额外收入'], { header: 1 })[1][5], 2024);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets['意外损失'], { header: 1 }).length, 1);
  assert.equal(book.Props.Title, '2024 年商品账单');
});

test('V3备份完整恢复各年/空年/未知日期/来源/去重索引，V2旧备份替换全部年份归2026', async t => {
  const f = await fixture(t);
  const legacy = f.store.create(product());
  f.store.commitHistory(history({ products: [product({ ledgerYear: 2024, status: 'sold', purchaseCents: null, source: { key: 'history:product' } })], extraIncome: [entry({ ledgerYear: 2025, date: null, source: { key: 'history:income' } })] }));
  f.store.createYear(2027);
  const original = { goods: f.store.list(2024), income: f.store.listEntries('income', 2025), years: f.store.listYears() };
  const backup = (await f.request('/api/backup')).data;
  const savedPath = path.join(f.dataDir, 'v3.sqlite'); fs.writeFileSync(savedPath, backup);
  const snapshot = readBackup(savedPath);
  assert.equal(snapshot.schemaVersion, 5); assert.deepEqual(snapshot.years, [2027, 2026, 2025, 2024]);
  assert.deepEqual(snapshot.products.find(row => row.id === original.goods[0].id).source, original.goods[0].source);
  assert.equal(snapshot.extraIncome[0].date, null); assert.equal(snapshot.historySources.length, 2);
  f.store.createYear(2028); f.store.delete(original.goods[0].id, 2024); f.store.deleteEntry('income', original.income[0].id, 2025);
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: backup, filename: 'v3.sqlite' });
  assert.deepEqual(preview.data.years, original.years); assert.equal(preview.data.rowCount, 2);
  const restored = await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } });
  assert.equal(restored.status, 200); assert.deepEqual(restored.data.years, original.years);
  assert.deepEqual(f.store.list(2024), original.goods); assert.deepEqual(f.store.listEntries('income', 2025), original.income);
  assert.deepEqual(f.store.get(legacy.id), legacy);
  assert.throws(() => f.store.commitHistory(history()), error => error.status === 409);
  await f.restart(); assert.deepEqual(f.store.listYears(), original.years);
  const oldPath = path.join(f.dataDir, 'v2.sqlite'); createV2(oldPath);
  const oldPreview = await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(oldPath), filename: 'v2.sqlite' });
  assert.equal(oldPreview.data.schemaVersion, 2); assert.deepEqual(oldPreview.data.years, [2026]);
  assert.equal((await f.request('/api/restore/commit', { method: 'POST', body: { token: oldPreview.data.token } })).status, 200);
  assert.deepEqual(f.store.listYears(), [2026]); assert.equal(f.store.get(9).source, null);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM history_sources').get().n, 0);
  assert.equal(f.store.getEntry('income', 7).date, '2025-02-03');
});

test('V3备份中不存在的年度、丢失来源索引和普通记录未知日期均拒绝恢复', async t => {
  const f = await fixture(t);
  f.store.createEntry('income', entry());
  f.store.commitHistory(history({ products: [product({ ledgerYear: 2024, source: { key: 'backup:product' } })] }));
  const before = f.store.list(2024), years = f.store.listYears();
  const backup = (await f.request('/api/backup')).data;
  for (const [name, sql] of [
    ['wrong-year', 'UPDATE products SET ledgerYear=2099'],
    ['source-index', 'DELETE FROM history_sources'],
    ['source-json', "UPDATE products SET source='invalid json'"],
    ['unknown-date', 'UPDATE extra_income SET date=NULL'],
  ]) {
    const filePath = path.join(f.dataDir, `${name}.sqlite`); fs.writeFileSync(filePath, backup);
    const db = new DatabaseSync(filePath); try { db.exec(sql); } finally { db.close(); }
    assert.equal((await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(filePath), filename: `${name}.sqlite` })).status, 400);
    assert.deepEqual(f.store.list(2024), before); assert.deepEqual(f.store.listYears(), years);
  }
});
