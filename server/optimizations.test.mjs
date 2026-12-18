import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';
import { createApp } from './app.mjs';
import { readExcel } from './excel.mjs';
import { MAX_AUTO_BACKUPS } from './store.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-opt-test-'));
}

function removeTempDir(dir) {
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-opt-test-')) {
    throw new Error('unexpected temp dir');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

test('Excel 导入支持 IEEE 754 浮点金额容差、可选添加时间、公式错误拒绝与超大空行范围保护', () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['添加时间', '品牌', '款式', '货号', '尺码', '进价', '返利', '售价', '运费'],
    ['2026-08-15', '安踏', '浮点测试', 'SKU-FP', '42', 100.30000000000001, 5.199999999999999, 199.99000000000001, 0],
    ['', '李宁', '默认日期', 'SKU-2', 'L', 200, null, null, null],
  ]);
  // Simulate a column formatted far beyond MAX_RECORDS (50,000) with blank trailing rows.
  sheet['!ref'] = 'A1:I120000';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '商品明细');
  const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });

  const parsed = readExcel(buffer);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].addedDate, '2026-08-15');
  assert.equal(parsed[0].purchaseCents, 10030);
  assert.equal(parsed[0].rebateCents, 520);
  assert.equal(parsed[0].saleCents, 19999);
  assert.equal(parsed[0].shippingCents, 0);
  assert.match(parsed[1].addedDate, /^\d{4}-\d{2}-\d{2}$/);

  const errSheet = XLSX.utils.aoa_to_sheet([
    ['品牌', '款式', '进价'],
    ['耐克', '公式错误', 0],
  ]);
  errSheet.C2 = { t: 'e', v: 0x07, w: '#DIV/0!' };
  const errBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(errBook, errSheet, '商品明细');
  assert.throws(
    () => readExcel(XLSX.write(errBook, { type: 'buffer', bookType: 'xlsx' })),
    /公式错误/,
  );

  const badDateBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(badDateBook, XLSX.utils.aoa_to_sheet([
    ['添加时间', '品牌', '款式', '进价'],
    ['2026-02-30', '耐克', '非法日期', 100],
  ]), '商品明细');
  assert.throws(
    () => readExcel(XLSX.write(badDateBook, { type: 'buffer', bookType: 'xlsx' })),
    /添加时间/,
  );
});

test('安全响应头与同端口 Origin 校验生效，阻止跨端口本地来源写请求', async t => {
  const dataDir = makeTempDir();
  const ledger = createApp({ dataDir, seedPath: null });
  const server = ledger.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    ledger.close();
    removeTempDir(dataDir);
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
  assert.match(health.headers.get('content-security-policy') || '', /default-src 'self'/);

  const otherPort = port === 65534 ? 65533 : port + 1;
  const blocked = await fetch(`${base}/api/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${otherPort}`,
    },
    body: JSON.stringify({ brand: '安踏', style: '跨端口测试' }),
  });
  assert.equal(blocked.status, 403);

  const allowed = await fetch(`${base}/api/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: base,
    },
    body: JSON.stringify({ brand: '安踏', style: '同源测试' }),
  });
  assert.equal(allowed.status, 201);
});

test('自动备份轮转仅保留最近 MAX_AUTO_BACKUPS 份且不影响非自动备份文件', async t => {
  const dataDir = makeTempDir();
  const ledger = createApp({ dataDir, seedPath: null });
  t.after(() => {
    ledger.close();
    removeTempDir(dataDir);
  });

  const backupDir = ledger.store.backupDir;
  const manualName = '手动保留备份.sqlite';
  fs.writeFileSync(path.join(backupDir, manualName), 'keep');
  for (let i = 0; i < MAX_AUTO_BACKUPS + 4; i++) {
    const sec = String(i).padStart(2, '0');
    const name = `恢复前备份-2026-01-01-00-00-${sec}-000.sqlite`;
    fs.writeFileSync(path.join(backupDir, name), `old-${i}`);
  }

  const latest = await ledger.store.automaticBackup();
  const remaining = fs.readdirSync(backupDir);
  const autoFiles = remaining.filter(name => name.startsWith('恢复前备份-'));
  assert.equal(autoFiles.length, MAX_AUTO_BACKUPS);
  assert.ok(autoFiles.includes(latest));
  assert.ok(remaining.includes(manualName));
  assert.ok(!autoFiles.includes('恢复前备份-2026-01-01-00-00-00-000.sqlite'));
});

test('最新版本数据库二次启动跳过迁移写入（data_version 保持不变）', t => {
  const dataDir = makeTempDir();
  t.after(() => removeTempDir(dataDir));
  const first = createApp({ dataDir, seedPath: null });
  first.store.create({ brand: '安踏', style: '启动检测', purchaseCents: 10000, rebateCents: 0, saleCents: null, shippingCents: null });
  first.close();

  const dbPath = path.join(dataDir, 'ledger.sqlite');
  const observer = new DatabaseSync(dbPath, { readOnly: true });
  const versionBefore = observer.prepare('PRAGMA data_version').get().data_version;

  const second = createApp({ dataDir, seedPath: null });
  assert.equal(second.store.count(), 1);
  const versionAfter = observer.prepare('PRAGMA data_version').get().data_version;
  second.close();
  observer.close();

  assert.equal(versionAfter, versionBefore);
});
