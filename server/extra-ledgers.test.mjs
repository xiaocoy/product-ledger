import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { MAX_CENTS, readBackup } from './store.mjs';

const entry = overrides => ({ date: '2026-11-17', title: '测试事项', amountCents: 123, note: '测试备注', ...overrides });
const product = overrides => ({ brand: '测试品牌', style: '独立商品', sku: 'same-sku', size: '44', purchaseCents: 10_000, rebateCents: 0, saleCents: 12_000, shippingCents: 0, ...overrides });

async function fixture(t, prepare) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-extra-ledgers-'));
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
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-extra-ledgers-')) throw new Error('额外账单测试清理路径不正确');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const request = async (route, { method = 'GET', body, file, filename } = {}) => {
    let headers = {}, payload;
    if (file) { payload = new FormData(); payload.append('file', new Blob([file]), filename); }
    else if (body !== undefined) { headers = { 'Content-Type': 'application/json' }; payload = JSON.stringify(body); }
    const response = await fetch(base + route, { method, headers, body: payload });
    const data = response.status === 204 ? null : response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data };
  };
  return {
    dataDir, request, get store() { return ledger.store; },
    entries: async route => (await request(`/api/${route}`)).data.entries,
    products: async () => (await request('/api/products')).data.products,
    summary: async () => (await request('/api/summary')).data,
    add: async (route, input) => {
      const result = await request(`/api/${route}`, { method: 'POST', body: input });
      assert.equal(result.status, 201);
      return result.data.entry;
    },
    sell: async input => {
      const added = await request('/api/products', { method: 'POST', body: input });
      assert.equal(added.status, 201);
      const sold = await request(`/api/products/${added.data.product.id}/status`, { method: 'PATCH', body: { status: 'sold', expectedStatus: 'unsold' } });
      assert.equal(sold.status, 200);
      return sold.data.product;
    },
    restart: async () => { await stop(); await start(); },
  };
}

function createV1Ledger(filePath) {
  const db = new DatabaseSync(filePath);
  const stamp = '2026-11-14T08:00:00.000Z';
  const products = [
    { ...product(), id: 17, status: 'sold', createdAt: stamp, updatedAt: stamp },
    { ...product({ purchaseCents: null, rebateCents: 0, saleCents: null, shippingCents: null, size: 'L' }), id: 31, status: 'unsold', createdAt: stamp, updatedAt: stamp },
  ];
  const sourceHash = 'a'.repeat(64);
  try {
    db.exec(`PRAGMA application_id=1279607879;
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, brand TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '', sku TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '', purchaseCents INTEGER, rebateCents INTEGER, saleCents INTEGER, shippingCents INTEGER, status TEXT NOT NULL CHECK(status IN ('sold','unsold')), createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const keys = ['id', 'brand', 'style', 'sku', 'size', 'purchaseCents', 'rebateCents', 'saleCents', 'shippingCents', 'status', 'createdAt', 'updatedAt'];
    for (const item of products) db.prepare(`INSERT INTO products(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(key => item[key]));
    db.prepare("UPDATE sqlite_sequence SET seq=70 WHERE name='products'").run();
    for (const [key, value] of [['seed_initialized', 'true'], ['schema_version', '1'], [`import:${sourceHash}`, JSON.stringify({ name: '旧账单.xlsx', importedAt: stamp })]]) db.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(key, value);
  } finally { db.close(); }
  return { products: products.map((item, index) => ({ ...item, salePlatform: index ? null : 'dewu', addedDate: '2026-11-14', ledgerYear: 2026, source: null, netCostCents: index ? null : 10_000, profitCents: index ? null : 2_000, roi: index ? null : 0.2 })), sourceHash };
}

test('额外收入与意外损失独立 CRUD，模块 ID 不串写，分精度、导出与重启保持一致', async t => {
  const f = await fixture(t);
  const income = await f.add('extra-income', entry({ amountCents: 1, note: '  一分钱  ' }));
  const incomeOnly = await f.add('extra-income', entry({ title: '仅收入模块存在' }));
  const loss = await f.add('unexpected-loss', entry({ date: '2024-02-29', title: '合法闰日损失', amountCents: 29 }));
  assert.equal(income.id, loss.id, '两个模块可以各自拥有相同数值的 ID');
  assert.equal(income.amountCents, 1);
  assert.equal(income.note, '一分钱');
  assert.ok(Number.isFinite(Date.parse(income.createdAt)));
  const wrongUpdate = await f.request(`/api/unexpected-loss/${incomeOnly.id}`, { method: 'PUT', body: entry({ amountCents: 999 }) });
  assert.equal(wrongUpdate.status, 404);
  assert.equal((await f.request(`/api/unexpected-loss/${incomeOnly.id}`, { method: 'DELETE' })).status, 404);
  assert.deepEqual((await f.entries('extra-income')).find(row => row.id === incomeOnly.id), incomeOnly);
  const updated = await f.request(`/api/extra-income/${income.id}`, { method: 'PUT', body: entry({ amountCents: 111, title: '更新收入', note: '更新备注' }) });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.entry.id, income.id);
  assert.equal(updated.data.entry.createdAt, income.createdAt);
  assert.equal(updated.data.entry.amountCents, 111);
  assert.deepEqual((await f.entries('unexpected-loss'))[0], loss);
  assert.equal((await f.request(`/api/extra-income/${incomeOnly.id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await f.entries('extra-income')).map(row => row.id), [income.id]);
  const summary = await f.summary();
  assert.equal(summary.metrics.totalProfit.cents, 82); // 1.11 - 0.29 = 0.82 元
  assert.deepEqual(summary.entryCounts, { extraIncome: 1, unexpectedLoss: 1 });
  const exported = await f.request('/api/export');
  const workbook = XLSX.read(exported.data, { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, ['商品明细', '额外收入', '意外损失']);
  const incomeRows = XLSX.utils.sheet_to_json(workbook.Sheets['额外收入'], { header: 1 });
  const lossRows = XLSX.utils.sheet_to_json(workbook.Sheets['意外损失'], { header: 1 });
  assert.equal(incomeRows[1][3], 1.11);
  assert.equal(lossRows[1][3], 0.29);
  assert.equal(typeof incomeRows[1][3], 'number');
  await f.restart();
  assert.deepEqual(await f.entries('extra-income'), [updated.data.entry]);
  assert.deepEqual(await f.entries('unexpected-loss'), [loss]);
  assert.equal((await f.summary()).metrics.totalProfit.cents, 82);
});

test('两模块拒绝零、负数、非整数分和不真实日期，失败编辑不改变原记录', async t => {
  const f = await fixture(t);
  for (const route of ['extra-income', 'unexpected-loss']) {
    for (const amountCents of [0, -1, 1.5, null, '100', MAX_CENTS + 1, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal((await f.request(`/api/${route}`, { method: 'POST', body: entry({ amountCents }) })).status, 400);
    }
    for (const date of ['0000-01-01', '2026-02-29', '2026-04-31', '2026-11-31', '2026-2-03']) {
      assert.equal((await f.request(`/api/${route}`, { method: 'POST', body: entry({ date }) })).status, 400);
    }
    assert.equal((await f.request(`/api/${route}`, { method: 'POST', body: entry({ title: '   ' }) })).status, 400);
    assert.deepEqual(await f.entries(route), []);
    const saved = await f.add(route, entry());
    assert.equal((await f.request(`/api/${route}/${saved.id}`, { method: 'PUT', body: entry({ amountCents: 0 }) })).status, 400);
    assert.equal((await f.request(`/api/${route}/${saved.id}`, { method: 'PUT', body: entry({ date: '2026-02-30' }) })).status, 400);
    assert.deepEqual(await f.entries(route), [saved]);
  }
});

test('两个模块支持界面允许的 2000 字备注，拒绝超长字段，金额上限仍精确计入和导出', async t => {
  const f = await fixture(t);
  for (const route of ['extra-income', 'unexpected-loss']) {
    const saved = await f.add(route, entry({ title: '事'.repeat(200), note: '注'.repeat(2000), amountCents: MAX_CENTS }));
    assert.equal(saved.note.length, 2000);
    assert.equal(saved.amountCents, MAX_CENTS);
    for (const invalid of [entry({ title: '事'.repeat(201) }), entry({ note: '注'.repeat(2001) }), entry({ note: 123 })]) {
      assert.equal((await f.request(`/api/${route}/${saved.id}`, { method: 'PUT', body: invalid })).status, 400);
      assert.deepEqual(await f.entries(route), [saved]);
    }
  }
  const summary = await f.summary();
  assert.equal(summary.metrics.extraIncome.cents, MAX_CENTS);
  assert.equal(summary.metrics.unexpectedLoss.cents, MAX_CENTS);
  assert.equal(summary.metrics.totalProfit.cents, 0);
  const exported = await f.request('/api/export');
  const workbook = XLSX.read(exported.data, { type: 'buffer' });
  for (const sheet of ['额外收入', '意外损失']) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { header: 1 });
    assert.equal(rows[1][3], MAX_CENTS / 100);
    assert.equal(rows[1][4].length, 2000);
  }
});

test('总净利润包含销售盈亏加额外收入减意外损失，平均利润率始终只计算销售商品', async t => {
  const f = await fixture(t);
  await f.sell(product()); // 销售利润 +2,000 分，20%
  await f.sell(product({ saleCents: 9_000 })); // 销售利润 -1,000 分，-10%
  await f.request('/api/products', { method: 'POST', body: product({ purchaseCents: 80_000, saleCents: 99_999 }) });
  const original = await f.summary();
  const income = await f.add('extra-income', entry({ amountCents: 7_500 }));
  const loss = await f.add('unexpected-loss', entry({ amountCents: 10_000 }));
  let summary = await f.summary();
  assert.equal(summary.metrics.profit.cents, 1_000);
  assert.equal(summary.metrics.salesProfit.cents, 1_000);
  assert.equal(summary.metrics.extraIncome.cents, 7_500);
  assert.equal(summary.metrics.unexpectedLoss.cents, 10_000);
  assert.equal(summary.metrics.totalProfit.cents, -1_500);
  assert.deepEqual(summary.rates.salesRoi, original.rates.salesRoi);
  assert.deepEqual(summary.rates.salesMargin, original.rates.salesMargin);
  assert.ok(Math.abs(summary.rates.salesRoi.value - 0.05) < 1e-12);
  assert.ok(Math.abs(summary.rates.totalRoi.value - (-0.075)) < 1e-12);
  assert.deepEqual(summary.counts, original.counts);
  await f.request(`/api/extra-income/${income.id}`, { method: 'PUT', body: entry({ amountCents: 15_000 }) });
  summary = await f.summary();
  assert.equal(summary.metrics.totalProfit.cents, 6_000);
  assert.deepEqual(summary.rates.salesRoi, original.rates.salesRoi);
  assert.ok(Math.abs(summary.rates.totalRoi.value - 0.3) < 1e-12);
  await f.request(`/api/unexpected-loss/${loss.id}`, { method: 'DELETE' });
  assert.equal((await f.summary()).metrics.totalProfit.cents, 16_000);
  await f.request(`/api/extra-income/${income.id}`, { method: 'DELETE' });
  assert.equal((await f.summary()).metrics.totalProfit.cents, 1_000);
});

test('新版备份恢复三类记录及独立 ID，保留删除过的两模块序列并生成完整恢复前备份', async t => {
  const f = await fixture(t);
  const sold = await f.sell(product());
  const income = await f.add('extra-income', entry());
  const loss = await f.add('unexpected-loss', entry({ amountCents: 456 }));
  const otherLoss = await f.add('unexpected-loss', entry({ title: '第二笔损失', amountCents: 789 }));
  const removedIncome = await f.add('extra-income', entry());
  const removedLoss = await f.add('unexpected-loss', entry());
  await f.request(`/api/extra-income/${removedIncome.id}`, { method: 'DELETE' });
  await f.request(`/api/unexpected-loss/${removedLoss.id}`, { method: 'DELETE' });
  const backup = await f.request('/api/backup');
  assert.equal(backup.status, 200);
  const backupPath = path.join(f.dataDir, 'new-backup.sqlite');
  fs.writeFileSync(backupPath, backup.data);
  const snapshot = readBackup(backupPath);
  assert.equal(snapshot.schemaVersion, 5);
  assert.deepEqual(snapshot.extraIncome, [income]);
  assert.deepEqual(snapshot.unexpectedLoss, [loss, otherLoss]);
  assert.deepEqual(snapshot.extraSequences, { income: removedIncome.id, loss: removedLoss.id });
  const laterIncome = await f.add('extra-income', entry({ title: '恢复后应消失' }));
  const laterLoss = await f.add('unexpected-loss', entry({ title: '恢复后应消失' }));
  await f.request(`/api/extra-income/${laterIncome.id}`, { method: 'DELETE' });
  await f.request(`/api/unexpected-loss/${laterLoss.id}`, { method: 'DELETE' });
  await f.request(`/api/extra-income/${income.id}`, { method: 'PUT', body: entry({ amountCents: 999 }) });
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: backup.data, filename: '新版备份.sqlite' });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.schemaVersion, 5);
  assert.equal(preview.data.extraIncomeCount, 1);
  assert.equal(preview.data.unexpectedLossCount, 2);
  const restored = await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.restoredCount, 1);
  assert.equal(restored.data.extraIncomeCount, 1);
  assert.equal(restored.data.unexpectedLossCount, 2);
  assert.deepEqual(await f.products(), [sold]);
  assert.deepEqual(await f.entries('extra-income'), [income]);
  assert.deepEqual(await f.entries('unexpected-loss'), [loss, otherLoss]);
  const beforeRestore = readBackup(path.join(f.dataDir, 'backups', restored.data.backupName));
  assert.equal(beforeRestore.extraIncome[0].amountCents, 999);
  const nextIncome = await f.add('extra-income', entry());
  const nextLoss = await f.add('unexpected-loss', entry());
  assert.ok(nextIncome.id > laterIncome.id);
  assert.ok(nextLoss.id > laterLoss.id);
  const currentIncome = await f.entries('extra-income'), currentLoss = await f.entries('unexpected-loss');
  await f.restart();
  assert.deepEqual(await f.entries('extra-income'), currentIncome);
  assert.deepEqual(await f.entries('unexpected-loss'), currentLoss);
});

test('V1 旧备份可预览及恢复，明确无新模块记录，保留商品与旧标记且清空当前额外账单', async t => {
  const f = await fixture(t);
  await f.sell(product());
  const income = await f.add('extra-income', entry());
  const loss = await f.add('unexpected-loss', entry());
  const oldPath = path.join(f.dataDir, 'old-v1.sqlite');
  const legacy = createV1Ledger(oldPath);
  const oldSnapshot = readBackup(oldPath);
  assert.equal(oldSnapshot.schemaVersion, 1);
  assert.deepEqual(oldSnapshot.extraIncome, []);
  assert.deepEqual(oldSnapshot.unexpectedLoss, []);
  assert.deepEqual(oldSnapshot.extraSequences, { income: 0, loss: 0 });
  const preview = await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(oldPath), filename: '旧版备份.sqlite' });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.schemaVersion, 1);
  assert.equal(preview.data.rowCount, 2);
  assert.equal(preview.data.extraIncomeCount, 0);
  assert.equal(preview.data.unexpectedLossCount, 0);
  assert.deepEqual(await f.entries('extra-income'), [income], '预览不能修改现有账单');
  const restored = await f.request('/api/restore/commit', { method: 'POST', body: { token: preview.data.token } });
  assert.equal(restored.status, 200);
  assert.deepEqual(await f.products(), legacy.products);
  assert.deepEqual(await f.entries('extra-income'), []);
  assert.deepEqual(await f.entries('unexpected-loss'), []);
  assert.equal(f.store.getMeta('schema_version'), '5');
  assert.equal(f.store.wasImported(legacy.sourceHash), true);
  const preserved = readBackup(path.join(f.dataDir, 'backups', restored.data.backupName));
  assert.deepEqual(preserved.extraIncome, [income]);
  assert.deepEqual(preserved.unexpectedLoss, [loss]);
  const summary = await f.summary();
  assert.equal(summary.metrics.extraIncome.cents, 0);
  assert.equal(summary.metrics.unexpectedLoss.cents, 0);
  assert.equal(summary.metrics.totalProfit.cents, 2_000);
  assert.ok((await f.add('extra-income', entry())).id > income.id);
  assert.ok((await f.add('unexpected-loss', entry())).id > loss.id);
});

test('直接打开旧 V1 数据库时自动升级，只增加新账单表，不丢商品、金额空值、状态或 ID 序列', async t => {
  let legacy;
  const f = await fixture(t, dataDir => { legacy = createV1Ledger(path.join(dataDir, 'ledger.sqlite')); });
  assert.deepEqual(await f.products(), legacy.products);
  assert.equal(f.store.getMeta('schema_version'), '5');
  assert.equal(f.store.wasImported(legacy.sourceHash), true);
  assert.deepEqual(await f.entries('extra-income'), []);
  assert.deepEqual(await f.entries('unexpected-loss'), []);
  const summary = await f.summary();
  assert.deepEqual(summary.counts, { total: 2, sold: 1, unsold: 1 });
  assert.equal(summary.metrics.totalProfit.cents, 2_000);
  assert.equal(summary.metrics.purchase.missingCount, 1);
  const newProduct = await f.request('/api/products', { method: 'POST', body: product() });
  assert.ok(newProduct.data.product.id > 70);
  const income = await f.add('extra-income', entry({ amountCents: 1 }));
  const loss = await f.add('unexpected-loss', entry({ amountCents: 2 }));
  await f.restart();
  assert.deepEqual((await f.products()).slice(0, 2), legacy.products);
  assert.deepEqual(await f.entries('extra-income'), [income]);
  assert.deepEqual(await f.entries('unexpected-loss'), [loss]);
});

test('新版备份缺账单表或含无效日期时拒绝恢复，当前商品与两模块记录均不被部分覆盖', async t => {
  const f = await fixture(t);
  await f.sell(product());
  await f.add('extra-income', entry());
  await f.add('unexpected-loss', entry());
  const original = { products: await f.products(), income: await f.entries('extra-income'), loss: await f.entries('unexpected-loss') };
  const backup = await f.request('/api/backup');
  for (const [name, mutation] of [
    ['missing-table.sqlite', 'DROP TABLE unexpected_loss'],
    ['bad-date.sqlite', "UPDATE extra_income SET date='2026-02-30'"],
  ]) {
    const badPath = path.join(f.dataDir, name);
    fs.writeFileSync(badPath, backup.data);
    const db = new DatabaseSync(badPath);
    try { db.exec(mutation); } finally { db.close(); }
    const result = await f.request('/api/restore/preview', { method: 'POST', file: fs.readFileSync(badPath), filename: name });
    assert.equal(result.status, 400);
    assert.deepEqual(await f.products(), original.products);
    assert.deepEqual(await f.entries('extra-income'), original.income);
    assert.deepEqual(await f.entries('unexpected-loss'), original.loss);
  }
});
