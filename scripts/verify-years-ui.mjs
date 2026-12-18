import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.resolve(process.argv[2] || workspace);
const electron = path.join(workspace, 'node_modules', 'electron', 'dist', 'electron.exe');
for (const file of [electron, path.join(appRoot, 'dist', 'index.html'), path.join(appRoot, 'server', 'app.mjs')]) fs.accessSync(file);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-years-ui-'));
const configurationFile = path.join(temporary, 'config.json');
const harnessFile = path.join(temporary, 'harness.cjs');
const resultFile = path.join(temporary, 'result.json');
fs.writeFileSync(configurationFile, JSON.stringify({ appRoot, workspace, temporary, resultFile }), 'utf8');
const harness = String.raw`
'use strict';
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
app.setPath('userData', path.join(config.temporary, 'profile'));
let ledger, server, window;
const errors = [];
const downloads = [];
const result = { appRoot: config.appRoot, hiddenWindow: true, screenshotUsed: false, isolatedDatabase: true };
const timeout = setTimeout(() => { errors.push('Year verification exceeded 55 seconds'); void finish(1); }, 55000);
let finishing;
async function finish(exitCode) {
  if (finishing) return finishing;
  finishing = (async () => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (server) {
      const { createRuntimeShutdown } = require(path.join(config.appRoot, 'desktop', 'runtime.cjs'));
      await createRuntimeShutdown({ getServer: () => server, closeLedger: () => ledger.close(), timeoutMs: 1000 })();
      result.portReleased = !server.listening;
      await assert.rejects(fetch(result.origin + '/api/health'), /fetch failed/);
      assert.throws(() => ledger.store.count(), /not open|closed/i);
      result.databaseClosed = true;
    }
    result.errors = errors;
    fs.writeFileSync(config.resultFile, JSON.stringify(result, null, 2));
    app.exit(exitCode);
  })().catch(error => {
    result.errors = [...errors, error.stack];
    fs.writeFileSync(config.resultFile, JSON.stringify(result, null, 2));
    app.exit(1);
  });
  return finishing;
}
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const { createApp } = await import(pathToFileURL(path.join(config.appRoot, 'server', 'app.mjs')).href);
  ledger = createApp({ dataDir: path.join(config.temporary, 'database'), seedPath: null, distDir: path.join(config.appRoot, 'dist') });
  const base = { brand: '虚构年度品牌', style: '年度商品', sku: 'YEAR-DEMO', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'unsold' };
  ledger.store.commitHistory({ importKey: 'f'.repeat(64), fileName: '虚构年度验收.xlsx', products: [
    { ...base, ledgerYear: 2024, style: '2024已售', sku: '2024-SOLD', status: 'sold', source: { key: 'ui-years:2024:complete' } },
    { ...base, ledgerYear: 2024, style: '2024历史缺售价', sku: '2024-MISSING', purchaseCents: 20000, rebateCents: 1000, saleCents: null, shippingCents: 500, status: 'sold', source: { key: 'ui-years:2024:missing' } },
    { ...base, ledgerYear: 2024, style: '2024待售', sku: '2024-READY', purchaseCents: 30000, saleCents: 35000, shippingCents: 500, source: { key: 'ui-years:2024:ready' } },
    { ...base, ledgerYear: 2024, style: '2024历史分次补金额', sku: '2024-PARTIAL', purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: 0, status: 'sold', source: { key: 'ui-years:2024:partial' } },
  ], extraIncome: [{ ledgerYear: 2024, date: null, title: '2024收入日期待补', amountCents: 5000, note: '历史日期未知', source: { key: 'ui-years:2024:income' } }], unexpectedLoss: [{ ledgerYear: 2024, date: null, title: '2024损失日期待补', amountCents: 700, note: '历史日期未知', source: { key: 'ui-years:2024:loss' } }] });
  if (!ledger.store.listYears().includes(2025)) ledger.store.createYear(2025);
  for (const year of [2025, 2026]) {
    ledger.store.create({ ...base, ledgerYear: year, style: year + '已售', sku: year + '-SOLD', saleCents: year === 2025 ? 15000 : 13000, shippingCents: 500, status: 'sold' });
    ledger.store.create({ ...base, ledgerYear: year, style: year + '待售', sku: year + '-READY' });
    for (const [kind, cents] of [['income', year === 2025 ? 1000 : 3000], ['loss', year === 2025 ? 200 : 500]]) ledger.store.createEntry(kind, { ledgerYear: year, date: year + '-01-15', title: year + (kind === 'income' ? '收入' : '损失'), amountCents: cents, note: '隔离测试' });
  }
  const fixtures = {};
  for (const year of [2024, 2025, 2026]) fixtures[year] = { products: ledger.store.list(year), income: ledger.store.listEntries('income', year), loss: ledger.store.listEntries('loss', year), summary: ledger.store.summary(year) };
  // Independently calculated fixture totals: 20+50-7, 45+10-2, 25+30-5 yuan.
  assert.equal(fixtures[2024].summary.metrics.totalProfit.cents, 6300);
  assert.equal(fixtures[2025].summary.metrics.totalProfit.cents, 5300);
  assert.equal(fixtures[2026].summary.metrics.totalProfit.cents, 5000);
  result.fixtureTotals = { 2024: 6300, 2025: 5300, 2026: 5000 };
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  result.origin = 'http://127.0.0.1:' + server.address().port;
  session.defaultSession.on('will-download', (_event, item) => {
    const extension = path.extname(item.getFilename()).toLowerCase();
    assert.ok(['.xlsx', '.sqlite'].includes(extension), 'Only isolated ledger downloads are expected');
    const target = path.join(config.temporary, 'download-' + (downloads.length + 1) + extension);
    item.setSavePath(target);
    item.once('done', (_event, state) => { downloads.push({ target, extension, state }); });
  });
  window = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.on('render-process-gone', (_event, details) => errors.push('Renderer exited: ' + details.reason));
  window.webContents.on('did-fail-load', (_event, code, description) => errors.push('Load failed: ' + code + ' ' + description));
  window.webContents.on('console-message', (_event, details, message) => { const level = typeof details === 'object' ? details.level : details; if (level === 'error' || level === 3) errors.push(typeof details === 'object' ? details.message : message); });
  await window.loadURL(result.origin + '/dashboard');
  await window.webContents.executeJavaScript("localStorage.setItem('product-ledger:products-view-mode', 'flat')");
  result.ui = await window.webContents.executeJavaScript('(' + (async fixtures => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async (condition, name) => { const deadline = Date.now() + 7000; while (!condition()) { if (Date.now() > deadline) throw new Error('Year UI wait failed: ' + name); await delay(); } };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const yearControl = () => document.querySelector('select[aria-label="账单年份"]');
    const dialog = () => document.querySelector('[role="dialog"]');
    const button = (label, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === label);
    const input = label => document.querySelector('[aria-label="' + label + '"]');
    const row = id => document.querySelector('tr[data-product-id="' + id + '"]');
    const selection = () => Number(document.querySelector('.batch-selection-bar strong')?.textContent);
    const setInput = (label, value) => { const element = input(label); check(element, 'Input should exist: ' + label); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true })); };
    const choose = (label, value) => { const element = input(label); check(element, 'Select should exist: ' + label); element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); };
    const submit = () => { const form = dialog().querySelector('form'); if (form) form.requestSubmit(); else dialog().querySelector('.modal-footer .button.primary').click(); };
    const metric = label => document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent.replace(/[¥,\s]/g, '');
    const originalFetch = window.fetch;
    const requests = [];
    let holdNextBatch = false, held = false, release;
    window.fetch = async (url, options) => {
      const target = new URL(url, location.origin);
      const method = options?.method || 'GET';
      let body = null;
      if (typeof options?.body === 'string') { try { body = JSON.parse(options.body); } catch {} }
      requests.push({ path: target.pathname, method, year: target.searchParams.get('year'), ledgerYear: body?.ledgerYear, body });
      if (holdNextBatch && target.pathname === '/api/products/batch-shipping' && method === 'POST') { holdNextBatch = false; held = true; await new Promise(resolve => { release = resolve; }); }
      return originalFetch(url, options);
    };
    const products = async year => (await (await fetch('/api/products?year=' + year)).json()).products;
    const entries = async (route, year) => (await (await fetch('/api/' + route + '?year=' + year)).json()).entries;
    const switchYear = async year => { choose('账单年份', String(year)); await wait(() => yearControl().value === String(year) && !yearControl().disabled && !document.querySelector('.initial-loading'), 'switch to ' + year); };
    const navigate = async route => { document.querySelector('nav a[href="/' + route + '"]').click(); await wait(() => document.querySelector('nav a[href="/' + route + '"]').getAttribute('aria-current') === 'page' && !yearControl().disabled, 'page ' + route); };
    const checkPage = year => {
      const page = document.querySelector('nav a[aria-current="page"]').getAttribute('href').slice(1);
      if (page === 'dashboard') check(metric('总利润') === (fixtures[year].summary.metrics.totalProfit.cents / 100).toFixed(2), 'Dashboard total should belong to ' + year);
      else if (page === 'products') {
        const rows = [...document.querySelectorAll('.products-table tbody tr')];
        check(rows.length === fixtures[year].products.length && rows.every(element => element.textContent.includes(String(year))), 'Product rows should belong exclusively to ' + year);
      } else {
        check(document.querySelector('.entries-table tbody')?.textContent.includes(String(year)), 'Entry rows should belong to ' + year);
        const incomeTotal = document.querySelector('.entry-stat-card.income strong').textContent.replace(/[+¥,\s]/g, '');
        const expected = fixtures[year].income.reduce((sum, entry) => sum + entry.amountCents, 0);
        check(incomeTotal === (expected / 100).toFixed(2), 'Entry income total should belong to ' + year);
      }
    };
    try {
      await wait(() => yearControl()?.value === '2026' && !yearControl().disabled && metric('总利润'), 'initial year');
      check(JSON.stringify([...yearControl().options].map(option => Number(option.value)).sort()) === '[2024,2025,2026]', 'Existing years should be selectable');
      const yearResponse = await (await fetch('/api/years')).json();
      check(JSON.stringify([...yearResponse.years].sort((a, b) => a - b)) === '[2024,2025,2026]', 'Year API should list existing years');
      for (const route of ['dashboard', 'products', 'extra-ledger']) {
        await navigate(route);
        for (const year of [2024, 2025, 2026]) { await switchYear(year); checkPage(year); }
      }
      await switchYear(2024); await navigate('extra-ledger');
      const historicalIncomeRow = [...document.querySelectorAll('.entries-table tbody tr')].find(element => element.textContent.includes('2024收入'));
      check(/待补|—|未填/.test(historicalIncomeRow.querySelector('.entry-date').textContent), 'Unknown historical date should remain visibly unavailable');
      historicalIncomeRow.querySelector('button[title="编辑"]').click();
      await wait(() => dialog() && yearControl().disabled, 'edit unknown date');
      check(input('收入日期').value === '', 'Historical edit must not invent today for an unknown date');
      check(yearControl().disabled && button('新建年份').disabled, 'Entry editors should lock both year controls');
      button('取消', dialog()).click(); await wait(() => !dialog() && !yearControl().disabled, 'cancel historical date edit');
      setInput('搜索额外收支', '2024');
      await switchYear(2025);
      check(!dialog() && input('搜索额外收支').value === '', 'Switching years should clear entry editors and entry searches');
      await navigate('products');
      button('新增商品').click(); await wait(() => dialog(), 'new product');
      setInput('品牌', 'UI2025'); setInput('款式', '普通新增2025'); setInput('货号', '2025-NEW'); setInput('进价', '123.45'); setInput('返利', '0'); setInput('运费', '0'); submit();
      await wait(() => !dialog() && document.querySelector('.products-table tbody').textContent.includes('普通新增2025'), 'save selected-year product');
      check((await products(2025)).some(product => product.sku === '2025-NEW') && !(await products(2026)).some(product => product.sku === '2025-NEW'), 'New product should be isolated to the selected year');
      await navigate('extra-ledger'); button('新增收支').click(); await wait(() => dialog(), 'new income');
      setInput('收入日期', '2025-02-03'); setInput('收入事项', '普通收入2025'); setInput('收入金额', '5.00'); submit();
      await wait(() => !dialog() && document.querySelector('.entries-table tbody').textContent.includes('普通收入2025'), 'save selected-year income');
      check((await entries('extra-income', 2025)).some(entry => entry.title === '普通收入2025') && !(await entries('extra-income', 2026)).some(entry => entry.title === '普通收入2025'), 'New income should be isolated to the selected year');
      button('新建年份').click(); await wait(() => input('年份'), 'create-year dialog'); setInput('年份', '2027'); submit();
      await wait(() => !dialog() && yearControl().value === '2027' && !yearControl().disabled, 'create 2027');
      for (const route of ['dashboard', 'products', 'extra-ledger']) {
        await navigate(route);
        if (route === 'dashboard') check(metric('总利润') === '0.00' && metric('资金回报率') === '—' && document.querySelector('[data-metric="sales-margin"]')?.textContent.trim() === '—', 'New year dashboard should be empty');
        else check(document.querySelectorAll(route === 'products' ? '.products-table tbody tr' : '.entries-table tbody tr').length === 0, 'New year lists should be empty');
      }
      button('新建年份').click(); await wait(() => input('年份'), 'duplicate-year dialog'); setInput('年份', '2027');
      const createButton = dialog().querySelector('.modal-footer .button.primary');
      if (!createButton.disabled) { submit(); await wait(() => dialog()?.querySelector('[role="alert"]') || createButton.disabled, 'reject duplicate year'); }
      check(dialog() && (dialog().querySelector('[role="alert"]') || createButton.disabled), 'Duplicate year creation should be rejected');
      button('取消', dialog()).click(); await wait(() => !dialog(), 'cancel duplicate');
      const duplicate = await fetch('/api/years', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ year: 2027 }) });
      check(!duplicate.ok, 'The server must reject duplicate year creation too');
      await switchYear(2026); await navigate('products');
      setInput('搜索商品', '2026'); choose('筛选出售状态', 'unsold'); choose('排序方式', 'newest');
      await wait(() => row(fixtures[2026].products.find(product => product.status === 'unsold').id), 'filtered 2026 row');
      await navigate('dashboard'); await navigate('products');
      check(input('搜索商品').value === '2026' && input('筛选出售状态').value === 'unsold' && input('排序方式').value === 'newest', 'Cross-page navigation within one year should preserve product filters');
      button('批量操作').click(); await wait(() => document.querySelector('.batch-selection-bar'), 'batch mode');
      row(fixtures[2026].products.find(product => product.status === 'unsold').id).click(); await wait(() => selection() === 1, 'select year batch');
      button('批量填写运费').click(); await wait(() => dialog(), 'batch shipping dialog');
      check(yearControl().disabled && button('新建年份').disabled, 'Open batch targets should lock both year controls');
      button('取消', dialog()).click(); await wait(() => !dialog() && !yearControl().disabled, 'cancel batch before switching');
      await switchYear(2024);
      check(!dialog() && !document.querySelector('.batch-selection-bar') && input('搜索商品').value === '' && input('筛选出售状态').value === 'all' && input('排序方式').value === 'oldest', 'Year switching should clear filters, sorting, batch mode and open targets');
      const ready24 = fixtures[2024].products.find(product => product.status === 'unsold');
      button('批量操作').click(); await wait(() => document.querySelector('.batch-selection-bar'), '2024 batch'); row(ready24.id).click(); await wait(() => selection() === 1, 'select 2024 batch');
      button('批量填写运费').click(); await wait(() => dialog(), '2024 shipping'); input('覆盖已有运费').click(); setInput('总运费', '2.20'); holdNextBatch = true; submit();
      await wait(() => held && yearControl().disabled, 'save busy year guard');
      check(button('新建年份').disabled, 'Creating a year should also be disabled while saving');
      release(); await wait(() => !dialog() && !yearControl().disabled, 'complete scoped batch');
      check((await products(2024)).find(product => product.id === ready24.id).shippingCents === 220, 'Batch shipping should save the selected year');
      for (const year of [2025, 2026]) check((await products(year)).find(product => product.status === 'unsold' && product.sku === year + '-READY').shippingCents === 0, 'Batch writing must preserve another year');
      button('退出批量操作').click(); await wait(() => !document.querySelector('.batch-selection-bar'), 'leave batch');
      const missing24 = fixtures[2024].products.find(product => product.saleCents === null);
      check(row(missing24.id).querySelector('.profit-cell').textContent.trim() === '—', 'A historical sold product with missing sale amount should show unavailable profit');
      row(missing24.id).querySelector('button[title="编辑"]').click(); await wait(() => dialog(), 'edit historical sold product');
      check(input('售价').value === '' && dialog().querySelector('.profit-preview strong').textContent.trim() === '—', 'History editor should preserve the missing sale amount');
      setInput('售价', '400.00'); submit(); await wait(() => !dialog() && row(missing24.id).querySelector('.profit-cell').textContent.includes('205.00'), 'complete historical sold amount');
      const completed = (await products(2024)).find(product => product.id === missing24.id);
      check(completed.status === 'sold' && completed.saleCents === 40000 && completed.profitCents === 20500, 'Completing history should retain sold and compute its profit');
      const partial24 = fixtures[2024].products.find(product => product.sku === '2024-PARTIAL');
      row(partial24.id).querySelector('button[title="编辑"]').click(); await wait(() => dialog(), 'edit historical multiple missing amounts');
      setInput('售价', '10.00'); submit();
      await wait(() => !dialog() || dialog().querySelector('[role="alert"]'), 'save one historical amount');
      check(!dialog(), 'Historical sold records should permit completing one amount at a time: ' + (dialog()?.querySelector('[role="alert"]')?.textContent || ''));
      const partialSaved = (await products(2024)).find(product => product.id === partial24.id);
      check(partialSaved.status === 'sold' && partialSaved.saleCents === 1000 && partialSaved.purchaseCents === null && partialSaved.rebateCents === null && partialSaved.profitCents === null && row(partial24.id).querySelector('.profit-cell').textContent.trim() === '—', 'Saving one historical amount should preserve remaining blanks and unavailable profit');
      check((await entries('extra-income', 2024))[0].date === null && (await entries('unexpected-loss', 2024))[0].date === null, 'Unedited historical dates should remain null');
      await navigate('dashboard'); check(metric('销售利润') === '225.00' && metric('总利润') === '268.00', 'Historical completion should refresh only that year totals');
      await switchYear(2026); check(metric('总利润') === '50.00', 'Another year total should remain unchanged');
      await switchYear(2024); await navigate('products');
      document.querySelector('.more-actions summary').click(); button('导出 Excel').click();
      await wait(() => requests.some(request => request.path === '/api/export' && request.year === '2024'), 'selected-year export');
      await wait(() => document.querySelector('.toast')?.textContent.includes('Excel'), 'export generated');
      document.querySelector('.more-actions summary').click(); button('备份数据').click();
      await wait(() => requests.some(request => request.path === '/api/backup'), 'all-years backup');
      await wait(() => document.querySelector('.toast')?.textContent.includes('备份'), 'backup generated');
      const yearReads = requests.filter(request => request.method === 'GET' && ['/api/products', '/api/summary', '/api/extra-income', '/api/unexpected-loss', '/api/export'].includes(request.path));
      check(yearReads.every(request => /^202[4-7]$/.test(request.year || '')), 'All yearly reads and exports should identify their year');
      const yearlyWrites = requests.filter(request => ['POST', 'PUT', 'PATCH'].includes(request.method) && /^\/api\/(?:products|extra-income|unexpected-loss)(?:\/|$)/.test(request.path));
      check(yearlyWrites.length >= 4 && yearlyWrites.every(request => [2024, 2025].includes(request.ledgerYear)), 'Each ordinary or batch write should carry the selected ledgerYear');
      return { fourPagesSwitchTogether: true, newYearEmpty: true, duplicateYearRejected: true, ordinaryNewRecordsScoped: true, unknownHistoricalDatesPreserved: true, historyMissingSaleCompletes: true, historicalPartialSaveKeepsUnknownProfit: true, dialogsLockYearControls: true, sameYearNavigationKeepsProductFilters: true, yearSwitchClearsFiltersAndBatch: true, busyDisablesYearControls: true, batchWritesStayInYear: true, yearQueriesAndBodies: true, requests: requests.map(({ path, method, year, ledgerYear }) => ({ path, method, year, ledgerYear })) };
    } finally { window.fetch = originalFetch; }
  }).toString() + ')(' + JSON.stringify(fixtures) + ')', true);
  const deadline = Date.now() + 7000;
  while (downloads.length < 2) { if (Date.now() > deadline) throw new Error('Isolated export/backup did not finish'); await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.ok(downloads.every(download => download.state === 'completed'));
  const XLSX = require(path.join(config.workspace, 'node_modules', 'xlsx'));
  const workbook = XLSX.readFile(downloads.find(download => download.extension === '.xlsx').target);
  assert.deepEqual(workbook.SheetNames, ['商品明细', '额外收入', '意外损失']);
  const exported = XLSX.utils.sheet_to_json(workbook.Sheets['商品明细'], { header: 1, defval: null });
  assert.equal(exported.length - 1, ledger.store.list(2024).length);
  const skuColumn = exported[0].indexOf('货号');
  assert.ok(exported.slice(1).every(row => String(row[skuColumn]).startsWith('2024-')), 'Excel should contain the selected year only');
  const backedUp = new DatabaseSync(downloads.find(download => download.extension === '.sqlite').target, { readOnly: true });
  try {
    for (const table of ['products', 'extra_income', 'unexpected_loss']) {
      const years = backedUp.prepare('SELECT DISTINCT ledgerYear FROM ' + table + ' ORDER BY ledgerYear').all().map(row => row.ledgerYear);
      assert.deepEqual(years, [2024, 2025, 2026], 'A full backup should include every populated year: ' + table);
    }
    assert.deepEqual(backedUp.prepare('SELECT year FROM years ORDER BY year').all().map(row => row.year), [2024, 2025, 2026, 2027], 'Full backup should preserve empty year directories too');
  } finally { backedUp.close(); }
  assert.deepEqual([...ledger.store.listYears()].sort((a, b) => a - b), [2024, 2025, 2026, 2027]);
  result.files = { selectedYearExcel: 2024, allYearsDatabaseBackup: true, downloadedOnlyToTemporaryFolder: true };
  assert.equal(window.isVisible(), false);
  assert.deepEqual(errors, []);
  await finish(0);
}).catch(error => { errors.push(error.stack); void finish(1); });
`;
fs.writeFileSync(harnessFile, harness, 'utf8');
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
delete environment.LEDGER_DATA_DIR;
delete environment.LEDGER_RUNTIME_INFO_FILE;
let child;
let output = '';
try {
  child = spawn(electron, [harnessFile, configurationFile], { env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Year verification did not exit within 60 seconds')); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  const outputDir = path.join(workspace, 'test-results', 'years-ui');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ ...result, childExited: true }, null, 2));
  assert.equal(code, 0, JSON.stringify(result) + '\n' + output);
  assert.ok(result.ui?.fourPagesSwitchTogether && result.files?.allYearsDatabaseBackup && result.portReleased && result.databaseClosed);
  console.log('多年度隐藏 Electron 验证通过：四页切年、空年份创建、重复拒绝、归属/批量/历史补齐、当年Excel及全年度备份；未截图、测试数据和下载隔离、退出资源释放。');
} finally {
  if (child?.exitCode === null) child.kill();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-years-ui-')) throw new Error('Year verification cleanup path is invalid');
  fs.rmSync(resolved, { recursive: true, force: true });
}
