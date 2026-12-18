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
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-overview-ui-'));
const resultFile = path.join(temporary, 'result.json');
const harnessFile = path.join(temporary, 'harness.cjs');
const configurationFile = path.join(temporary, 'config.json');
fs.writeFileSync(configurationFile, JSON.stringify({ appRoot, temporary, resultFile }), 'utf8');
const harness = String.raw`
'use strict';
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
app.setPath('userData', path.join(config.temporary, 'profile'));
let ledger, server, window;
const errors = [];
const result = { appRoot: config.appRoot, hiddenWindow: true, screenshotUsed: false, isolatedDatabase: true };
const timeout = setTimeout(() => { errors.push('Overview verification exceeded 55 seconds'); void finish(1); }, 55000);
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
  const base = { brand: '虚构总览品牌', style: '年度测试商品', sku: 'OVERVIEW-DEMO', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'sold' };
  ledger.store.commitHistory({ importKey: 'overview-ui-isolated', fileName: '虚构总览.xlsx', products: [
    { ...base, ledgerYear: 2024, sku: '2024-COMPLETE', style: '2024已售', shippingCents: 800, source: { key: 'overview:2024:complete' } },
    { ...base, ledgerYear: 2024, sku: '2024-MISSING', style: '2024历史缺售价', purchaseCents: 20000, rebateCents: 1000, saleCents: null, shippingCents: 500, source: { key: 'overview:2024:missing' } },
    { ...base, ledgerYear: 2024, sku: '2024-UNSOLD', style: '2024未售', purchaseCents: 30000, saleCents: 35000, status: 'unsold', source: { key: 'overview:2024:unsold' } },
  ], extraIncome: [{ ledgerYear: 2024, date: null, title: '2024收入', amountCents: 5000, note: '', source: { key: 'overview:2024:income' } }], unexpectedLoss: [{ ledgerYear: 2024, date: null, title: '2024损失', amountCents: 700, note: '', source: { key: 'overview:2024:loss' } }] });
  ledger.store.create({ ...base, ledgerYear: 2025, sku: '2025-LOSS', style: '2025亏损', saleCents: 9000, shippingCents: 1000 });
  ledger.store.createEntry('loss', { ledgerYear: 2025, date: '2025-01-15', title: '2025损失', amountCents: 1000, note: '' });
  for (let i = 0; i < 2; i++) ledger.store.create({ ...base, ledgerYear: 2026, sku: '2026-ZERO-' + i, style: '2026零利润', saleCents: 10000 });
  ledger.store.createEntry('income', { ledgerYear: 2026, date: '2026-01-15', title: '2026收入', amountCents: 3000, note: '' });
  ledger.store.createEntry('loss', { ledgerYear: 2026, date: '2026-01-15', title: '2026损失', amountCents: 500, note: '' });
  ledger.store.createYear(2027);
  const snapshot = () => ledger.store.overview();
  const expected = snapshot();
  // Complete sold: 2024 (+1200 / 10000), 2025 (-2000 / 10000), 2026 (0 / 10000 x2) => weighted salesRoi = -800 / 40000 = -2%, totalRoi = 5000 / 40000 = 12.5%.
  assert.equal(expected.summary.counts.total, 6);
  assert.equal(expected.summary.metrics.salesProfit.cents, -800);
  assert.equal(expected.summary.metrics.totalProfit.cents, 5000);
  assert.equal(expected.summary.rates.salesRoi.eligibleCount, 4);
  assert.ok(Math.abs(expected.summary.rates.salesRoi.value - (-.02)) < 1e-12);
  assert.ok(Math.abs(expected.summary.rates.totalRoi.value - 0.125) < 1e-12);
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  result.origin = 'http://127.0.0.1:' + server.address().port;
  for (const suffix of ['', '?year=2024', '?year=invalid']) assert.deepEqual(await (await fetch(result.origin + '/api/overview' + suffix)).json(), expected, 'Overview API should always use all years');
  result.api = { cumulativeProfitCents: 5000, salesRoi: expected.summary.rates.salesRoi.value, totalRoi: expected.summary.rates.totalRoi.value, eligibleCount: 4, ignoresYearQuery: true };
  window = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.on('render-process-gone', (_event, details) => errors.push('Renderer exited: ' + details.reason));
  window.webContents.on('did-fail-load', (_event, code, description) => errors.push('Load failed: ' + code + ' ' + description));
  window.webContents.on('console-message', (_event, details, message) => { const level = typeof details === 'object' ? details.level : details; if (level === 'error' || level === 3) errors.push(typeof details === 'object' ? details.message : message); });
  const execute = (fn, argument) => window.webContents.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(argument) + ')', true);
  await window.loadURL(result.origin + '/');
  result.defaultLanding = await execute(async () => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const deadline = Date.now() + 7000;
    while (document.querySelector('h1')?.textContent !== '年度概览') { if (Date.now() > deadline) throw new Error('Default annual overview did not load'); await delay(); }
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    check(location.pathname === '/dashboard', 'The default page should be the annual overview');
    check(Boolean(document.querySelector('select[aria-label="账单年份"]')), 'The default annual overview should include the yearly selector');
    const divider = document.querySelector('nav[aria-label="主导航"] .nav-divider');
    check(divider && divider.previousElementSibling?.getAttribute('href') === '/purchases' && divider.nextElementSibling?.getAttribute('href') === '/overview', 'A visual divider should place overview below purchases');
    document.querySelector('nav a[href="/overview"]').click();
    return { pathname: location.pathname, heading: document.querySelector('h1')?.textContent, hasDivider: Boolean(divider) };
  }, null);
  const inspect = async expected => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const deadline = Date.now() + 7000;
    while (!document.querySelector('section[aria-label="各年份汇总"] tr[data-year]')) { if (Date.now() > deadline) throw new Error('Overview year table did not load'); await delay(); }
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    check(location.pathname === '/overview' && document.querySelector('h1')?.textContent === '账单总览', 'The overview route should display the all-years overview');
    check(!document.querySelector('select[aria-label="账单年份"]'), 'The all-years overview should omit the yearly selector');
    check(document.querySelector('.topbar').textContent.includes('全部年份'), 'The overview header should state all years');
    check([...document.querySelectorAll('button')].some(button => button.textContent.trim() === '新建年份'), 'Creating a year should remain available from the overview');
    const labels = [...document.querySelectorAll('nav[aria-label="主导航"] a')].map(element => element.textContent.trim());
    check(JSON.stringify(labels) === JSON.stringify(['年度概览', '商品明细', '额外收支', '进货统计', '账单总览']), 'The navigation should place overview below purchases');
    const divider = document.querySelector('nav[aria-label="主导航"] .nav-divider');
    check(divider && divider.previousElementSibling?.getAttribute('href') === '/purchases' && divider.nextElementSibling?.getAttribute('href') === '/overview', 'A visual divider should separate purchases and overview');
    check(document.querySelector('.sidebar').textContent.includes('账单管理'), 'The sidebar should identify its ledger-management group');
    const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const metrics = {
      '总利润': 'totalProfit', '销售利润': 'salesProfit', '销售总额': 'sales', '已售净成本': 'soldNetCost',
      '销售运费': 'shipping', '库存净成本': 'inventory', '额外收入': 'extraIncome', '意外损失': 'unexpectedLoss',
      '净现金流': 'netCashflow', '累计净投入': 'netPurchase', '累计净回款': 'netInflow',
    };
    for (const [label, key] of Object.entries(metrics)) {
      const card = document.querySelector('article[aria-label="' + label + '"]');
      check(card?.querySelector('.metric-value')?.textContent.replace(/[¥\s]/g, '') === money.format(expected.summary.metrics[key].cents / 100), 'The global ' + label + ' should match all years');
      if (expected.summary.metrics[key].missingCount) check(/已填|待补|缺失/.test(card.textContent), 'Global incomplete totals should retain their warning');
    }
    check(document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent.trim() === percent.format(expected.summary.rates.salesRoi.value), 'The global weighted sales ROI should use all complete sold items');
    check(document.querySelector('[data-metric="sales-margin"]').textContent.trim() === percent.format(expected.summary.rates.salesMargin.value), 'The global weighted sales margin should appear inside the ROI card');
    check(document.querySelector('[data-metric="total-roi"]').textContent.trim() === percent.format(expected.summary.rates.totalRoi.value), 'The global comprehensive ROI should appear in total profit card');
    check(document.querySelector('.dashboard-primary-grid').querySelectorAll('article .metric-value').length === 4 && document.querySelector('.dashboard-detail-grid').querySelectorAll('section[aria-label]').length === 2, 'The overview should retain four primary cards and two detail panels');
    check(document.querySelectorAll('.chart canvas').length === 1, 'The global quantity chart should render');
    const table = document.querySelector('section[aria-label="各年份汇总"] table');
    const headers = [...table.querySelectorAll('thead th')].map(element => element.textContent.trim());
    const columns = {};
    const columnNames = { count: ['商品数', '商品数量', '商品总数'], sales: ['销售总额'], salesProfit: ['销售利润'], extraIncome: ['额外收入'], unexpectedLoss: ['意外损失'], totalProfit: ['总利润'], salesRoi: ['资金回报率'], salesMargin: ['销售净利率'] };
    check(headers.some(label => label === '年份'), 'The summary table should have a year column');
    for (const [key, aliases] of Object.entries(columnNames)) { columns[key] = headers.findIndex(label => aliases.includes(label)); check(columns[key] >= 0, 'The summary table should include ' + aliases[0]); }
    const rows = [...table.querySelectorAll('tbody tr[data-year]')];
    check(JSON.stringify(rows.map(row => Number(row.dataset.year)).sort((a, b) => a - b)) === JSON.stringify(expected.years.map(row => row.year).sort((a, b) => a - b)), 'The summary table should include every year, including empty years');
    for (const { year, summary } of expected.years) {
      const row = table.querySelector('tr[data-year="' + year + '"]');
      const cells = [...row.querySelectorAll('td')];
      check(Number(cells[columns.count].textContent.match(/\d+/)?.[0]) === summary.counts.total, 'The year ' + year + ' product count should match');
      for (const key of ['sales', 'salesProfit', 'extraIncome', 'unexpectedLoss', 'totalProfit']) {
        const value = cells[columns[key]].textContent.match(/-?\d[\d,]*\.\d{2}/)?.[0];
        check(value === money.format(summary.metrics[key].cents / 100), year + ' ' + key + ' should retain zero, negative and partial amounts');
      }
      const roiCell = cells[columns.salesRoi].textContent;
      check(summary.rates.salesRoi.value === null ? roiCell.includes('—') : roiCell.includes(percent.format(summary.rates.salesRoi.value)), 'The yearly sales ROI should preserve zero or unavailable rates');
      const marginCell = cells[columns.salesMargin].textContent;
      check(summary.rates.salesMargin.value === null ? marginCell.includes('—') : marginCell.includes(percent.format(summary.rates.salesMargin.value)), 'The yearly sales margin should preserve zero or unavailable rates');
      if (summary.metrics.sales.missingCount || summary.metrics.salesProfit.missingCount) {
        const descriptions = row.textContent + [...row.querySelectorAll('[title],[aria-label]')].map(element => element.getAttribute('title') || element.getAttribute('aria-label')).join(' ');
        check(/已填|待补|缺失/.test(descriptions), 'Partial historical year totals should be identified');
      }
      check(row.querySelector('button[aria-label="查看' + year + '年年度概览"]'), 'Every year should have a scoped annual-overview action');
    }
    return { years: rows.map(row => Number(row.dataset.year)), headerColumns: headers, globalSalesRoi: percent.format(expected.summary.rates.salesRoi.value) };
  };
  result.initial = await execute(inspect, expected);
  result.navigation = await execute(async expected => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async (condition, label) => { const deadline = Date.now() + 7000; while (!condition()) { if (Date.now() > deadline) throw new Error('Overview navigation wait failed: ' + label); await delay(); } };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const yearControl = () => document.querySelector('select[aria-label="账单年份"]');
    const metric = label => document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent.replace(/[¥,\s]/g, '');
    const button = (label, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === label);
    const dialog = () => document.querySelector('[role="dialog"]');
    const originalFetch = window.fetch;
    const requests = [];
    window.fetch = (url, options) => { const target = new URL(url, location.origin); requests.push({ path: target.pathname, year: target.searchParams.get('year'), method: options?.method || 'GET' }); return originalFetch(url, options); };
    const navigate = async route => { document.querySelector('nav a[href="/' + route + '"]').click(); await wait(() => location.pathname === '/' + route && !document.querySelector('.initial-loading') && (!yearControl() || !yearControl().disabled), route); };
    const switchYear = async year => { yearControl().value = String(year); yearControl().dispatchEvent(new Event('change', { bubbles: true })); await wait(() => yearControl()?.value === String(year) && !yearControl().disabled, 'year ' + year); };
    try {
      localStorage.setItem('product-ledger:products-view-mode', 'flat');
      document.querySelector('button[aria-label="查看2024年年度概览"]').click();
      await wait(() => location.pathname === '/dashboard' && yearControl()?.value === '2024' && !yearControl().disabled, 'view 2024');
      check(document.querySelector('h1').textContent === '年度概览' && metric('总利润') === '55.00', 'The year action should open the selected annual overview');
      button('管理商品').click(); await wait(() => location.pathname === '/products' && !yearControl().disabled, 'manage selected year');
      check(document.querySelectorAll('.products-table tbody tr').length === 3 && document.querySelector('.products-table tbody').textContent.includes('2024历史缺售价'), 'Managing from an annual overview should show that year products');
      await navigate('extra-ledger'); check(document.querySelector('.entries-table tbody').textContent.includes('2024'), 'The selected year should scope extra-ledger page');
      await switchYear(2025); await navigate('dashboard');
      check(metric('总利润') === '-30.00' && metric('资金回报率') === '-20.00%', 'The annual page should retain its negative year totals');
      await navigate('overview');
      check(!yearControl() && metric('总利润') === '50.00' && metric('资金回报率') === '-2.00%', 'Returning to the overview must ignore the previously selected year');
      await navigate('dashboard'); check(yearControl().value === '2025' && metric('总利润') === '-30.00', 'Returning to annual overview should retain the chosen year');
      await navigate('overview'); button('新建年份').click(); await wait(() => dialog(), 'new year');
      const input = dialog().querySelector('input[aria-label="年份"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2028'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); dialog().querySelector('form').requestSubmit();
      await wait(() => !dialog() && location.pathname === '/dashboard' && yearControl()?.value === '2028' && !yearControl().disabled, 'create empty 2028');
      check(metric('总利润') === '0.00' && metric('资金回报率') === '—', 'A newly created year should open its empty annual overview');
      await navigate('overview');
      await wait(() => document.querySelector('tr[data-year="2028"]'), 'new year overview row');
      check(!yearControl() && metric('总利润') === '50.00', 'Creating an empty year should not change cumulative money');
      const scopedReads = requests.filter(request => ['/api/products', '/api/summary', '/api/extra-income', '/api/unexpected-loss'].includes(request.path));
      check(scopedReads.length > 0 && scopedReads.every(request => ['2024', '2025', '2028'].includes(request.year)), 'All annual management reads should retain selected-year queries');
      check(requests.some(request => request.path === '/api/overview'), 'Returning to overview should request global data');
      return { yearActionScopesAnnualPage: true, yearlyManagementScoped: true, overviewIgnoresPreviousYear: true, newYearOpensEmptyAnnualPage: true, emptyYearAppearsInGlobalTable: true, requests };
    } finally { window.fetch = originalFetch; }
  }, expected);
  result.afterNewYear = await execute(inspect, snapshot());
  for (let i = 0; i < 30; i++) ledger.store.createEntry('income', { ledgerYear: 2025, date: '2025-11-25', title: '虚构大额收入 ' + i, amountCents: 90_000_000_000, note: '' });
  const large = snapshot();
  assert.equal(large.summary.metrics.totalProfit.cents, 2_700_000_005_000);
  await window.loadURL(result.origin + '/overview');
  result.large = await execute(inspect, large);
  result.geometry = [];
  for (const outer of [[1440, 960], [1280, 800], [900, 650]]) {
    window.setSize(...outer);
    result.geometry.push(await execute(async outer => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise(resolve => setTimeout(resolve, 160));
      const check = (condition, message) => { if (!condition) throw new Error(outer.join('x') + ': ' + message); };
      const main = document.querySelector('main').getBoundingClientRect();
      check(document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2, 'The global page should not horizontally overflow');
      for (const element of document.querySelectorAll('article .metric-value,[data-metric]')) {
        const box = element.getBoundingClientRect();
        check(box.left >= main.left - 2 && box.right <= Math.min(main.right, innerWidth) + 2 && element.scrollWidth <= element.clientWidth + 2, 'Global values should remain in their content area');
      }
      for (const chart of document.querySelectorAll('.chart')) check(chart.getBoundingClientRect().width > 120 && chart.querySelector('canvas')?.width > 0, 'Global charts should have usable canvases');
      const section = document.querySelector('section[aria-label="各年份汇总"]');
      const table = section.querySelector('table');
      let scroller = table.parentElement;
      while (scroller && scroller !== section && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
      check(scroller && ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX), 'The annual table should own its horizontal scrolling');
      const box = scroller.getBoundingClientRect();
      check(box.left >= main.left - 2 && box.right <= Math.min(main.right, innerWidth) + 2, 'The annual table scroller should stay inside the page');
      for (const cell of table.querySelectorAll('tbody td.number-cell')) {
        const cellBox = cell.getBoundingClientRect();
        check(cell.scrollWidth <= cell.clientWidth + 2, 'Annual table numbers should not be clipped by their cells');
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(walker.currentNode);
          for (const textBox of range.getClientRects()) check(textBox.left >= cellBox.left - 2 && textBox.right <= cellBox.right + 2, 'Annual table text should remain inside its own cell');
        }
      }
      if (outer[0] === 900) { check(scroller.scrollWidth > scroller.clientWidth + 2, 'The nine-column annual table should scroll at the small window size'); scroller.scrollLeft = 150; check(scroller.scrollLeft > 0, 'The annual table should actually scroll horizontally'); scroller.scrollLeft = 0; }
      check(getComputedStyle(document.querySelector('.sidebar')).backgroundColor === 'rgb(255, 255, 255)', 'The sidebar should retain its white background');
      return { outer, content: [innerWidth, innerHeight], wholePageOverflow: false, tableScrollable: scroller.scrollWidth > scroller.clientWidth, largeValuesFit: true };
    }, outer));
  }
  window.webContents.debugger.attach('1.3');
  await window.webContents.debugger.sendCommand('DOM.enable');
  await window.webContents.debugger.sendCommand('CSS.enable');
  const rootNode = (await window.webContents.debugger.sendCommand('DOM.getDocument', { depth: 0 })).root.nodeId;
  const fontChecks = {};
  for (const [name, selector, required, allowed] of [
    ['overviewTitle', '.dashboard-view h1', 'Microsoft YaHei', ['Microsoft YaHei']],
    ['annualTableAmount', 'section[aria-label="各年份汇总"] tr[data-year="2025"] td:nth-child(3)', 'Times New Roman', ['Times New Roman', 'Microsoft YaHei']],
  ]) {
    const { nodeId } = await window.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: rootNode, selector });
    assert.ok(nodeId);
    const { fonts } = await window.webContents.debugger.sendCommand('CSS.getPlatformFontsForNode', { nodeId });
    const used = fonts.filter(font => font.glyphCount > 0).map(font => font.familyName);
    assert.ok(used.includes(required), name + ' should retain actual ' + required + ' glyphs');
    assert.ok(used.every(family => allowed.includes(family)), name + ' should not introduce a different platform font');
    fontChecks[name] = used;
  }
  window.webContents.debugger.detach();
  result.fonts = fontChecks;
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
let child, output = '';
try {
  child = spawn(electron, [harnessFile, configurationFile], { env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Overview verification did not exit within 60 seconds')); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  const outputDir = path.join(workspace, 'test-results', 'overview-ui'); fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ ...result, childExited: true }, null, 2));
  assert.equal(code, 0, JSON.stringify(result) + '\n' + output);
  assert.ok(result.navigation?.overviewIgnoresPreviousYear && result.geometry?.length === 3 && result.fonts?.annualTableAmount && result.portReleased && result.databaseClosed);
  console.log('账单总览隐藏 Electron 验证通过：默认年度概览首页、侧栏分割线与总览分区、年度表与跳转、空年创建、年度隔离、逐件累计利润率、缺失/负/零/大金额、三尺寸表格滚动及真实字体；未截图、测试库隔离、退出资源释放。');
} finally {
  if (child?.exitCode === null) child.kill();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-overview-ui-')) throw new Error('Overview verification cleanup path is invalid');
  fs.rmSync(resolved, { recursive: true, force: true });
}
