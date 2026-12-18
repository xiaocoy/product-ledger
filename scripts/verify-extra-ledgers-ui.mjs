import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, stop as stopBuildService } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createApp } from '../server/app.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-extra-'));
const outputDir = path.join(rootDir, 'test-results', 'extra-ledgers-dom');
fs.mkdirSync(outputDir, { recursive: true });
const ledger = createApp({ dataDir, seedPath: null });
const product = ledger.store.create({ brand: '测试品牌', style: '销售商品', sku: 'UI-test', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'sold' });
const originalProduct = ledger.store.get(product.id);
const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/extra-income`, pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'SVGElement']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
const mutations = [];
const readDelayMs = Number(process.env.LEDGER_UI_DELAY_MS || 0);
assert.ok(Number.isInteger(readDelayMs) && readDelayMs >= 0 && readDelayMs <= 1000, '测试请求延迟应为 0–1000 毫秒');
let holdNextSummary = null;
let failNextMutation = false;
globalThis.fetch = async (url, options) => {
  if (options?.method && options.method !== 'GET') {
    mutations.push({ url, method: options.method });
    if (failNextMutation) {
      failNextMutation = false;
      return new Response(JSON.stringify({ error: '测试保存失败，请重试' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  }
  const target = new URL(url, base);
  const held = target.pathname === '/api/summary' ? holdNextSummary : null;
  if (held) holdNextSummary = null;
  const response = await originalFetch(target, options);
  if (readDelayMs && (!options?.method || options.method === 'GET')) await new Promise(resolve => setTimeout(resolve, readDelayMs));
  if (held) {
    held.received = true;
    await held.gate;
    const originalJson = response.json.bind(response);
    response.json = async () => { const body = await originalJson(); held.consumed = true; return body; };
  }
  return response;
};
let reactRoot;
const dialog = () => document.querySelector('[role="dialog"]');
const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === name);
const input = label => document.querySelector(`[aria-label="${label}"]`);
const rows = () => [...document.querySelectorAll('.entries-table tbody tr')];
async function settle(check, label = '界面更新') {
  const deadline = Date.now() + 6000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`DOM 验证等待超时：${label}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
async function click(element) {
  assert.ok(element, '操作控件应存在');
  await act(async () => element.click());
}
async function setInput(label, value) {
  const element = input(label);
  assert.ok(element, `输入控件应存在：${label}`);
  const prototype = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}
async function navigate(page, title, year) {
  const expectedSummary = ledger.store.summary(year);
  await click(document.querySelector(`nav a[href="/${page}"]`));
  // A dashboard title appears before its asynchronous reload completes. Wait for
  // every displayed amount to match the current store, not just for the page shell.
  await settle(() => document.querySelector('h1')?.textContent === title && !document.querySelector('.table-count .spin') && (page !== 'dashboard' || dashboardMatches(expectedSummary)), title);
  assert.equal(window.location.pathname, `/${page}`);
  assert.equal(document.querySelector('nav [aria-current="page"]')?.textContent, title);
}
function dashboardMatches(summary) {
  const labels = { sales: '销售总额', soldNetCost: '已售净成本', shipping: '销售运费', salesProfit: '销售利润', inventory: '库存净成本', extraIncome: '额外收入', unexpectedLoss: '意外损失', totalProfit: '总利润', netCashflow: '净现金流', netPurchase: '累计净投入', netInflow: '累计净回款' };
  return Object.entries(labels).every(([key, label]) => document.querySelector(`article[aria-label="${label}"] .metric-value`)?.textContent.replace(/^¥/, '') === new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(summary.metrics[key].cents / 100));
}
async function add(subject, title, amount, note = '', date = '') {
  await click(button('新增收支'));
  const targetRadio = [...dialog().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes(subject === '收入' ? '额外收入' : '意外损失'));
  await click(targetRadio);
  if (date) await setInput(`${subject}日期`, date);
  await setInput(`${subject}事项`, title);
  await setInput(`${subject}金额`, amount);
  await setInput(`${subject}备注`, note);
  await click(button(`保存${subject}`, dialog()));
  await settle(() => !dialog() && rows().some(row => row.textContent.includes(title)), `保存${subject}`);
}
function metric(label, value) {
  const element = document.querySelector(`article[aria-label="${label}"] .metric-value`);
  assert.ok(element, `${label}看板应存在`);
  assert.equal(element.textContent.replace(/^¥/, ''), value, `${label}金额`);
  return element;
}
async function selectBackup(filePath) {
  const element = input('选择数据库备份');
  assert.ok(element, '恢复文件控件应存在');
  Object.defineProperty(element, 'files', { configurable: true, value: [new File([fs.readFileSync(filePath)], path.basename(filePath))] });
  await act(async () => element.dispatchEvent(new window.Event('change', { bubbles: true })));
  await settle(() => dialog()?.textContent.includes('恢复数据库备份'), '恢复预览');
}

try {
  // Only canvas rendering is replaced: all page state, forms and HTTP requests use the real implementation.
  await build({
    entryPoints: [path.join(rootDir, 'src', 'App.tsx')], outfile: path.join(outputDir, 'App.mjs'), bundle: true,
    platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react'], logLevel: 'silent',
    plugins: [{ name: 'dom-only-charts', setup(buildContext) {
      buildContext.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'dom-only-charts' }));
      buildContext.onLoad({ filter: /.*/, namespace: 'dom-only-charts' }, () => ({ contents: 'export const use = () => {}; export const init = () => ({ setOption() {}, resize() {}, dispose() {} }); export const BarChart = {}, LineChart = {}, PieChart = {}, GraphicComponent = {}, GridComponent = {}, TooltipComponent = {}, MarkLineComponent = {}, CanvasRenderer = {};', loader: 'js' }));
    } }],
  });
  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => document.querySelector('h1')?.textContent === '额外收支');
  assert.equal(window.location.pathname, '/extra-ledger', '旧路由 /extra-income 应平滑落在统一额外收支页');
  assert.deepEqual([...document.querySelectorAll('.entries-table th')].map(element => element.textContent), ['序号', '日期', '类型', '收支事项', '金额（元）', '备注', '操作']);

  await click(button('新增收支'));
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const today = ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
  assert.equal(input('收入日期').value, today);
  assert.ok(dialog().querySelector('select[aria-label="关联商品"]'), '额外收入应显示已售商品关联下拉框');
  await click(button('服务费返还', dialog()));
  assert.equal(input('收入事项').value, '服务费返还', '服务费返还快捷事项胶囊应自动填入');
  const lossRadio = [...dialog().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes('意外损失'));
  const incomeRadio = [...dialog().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes('额外收入'));
  await click(lossRadio);
  assert.equal(dialog().querySelector('select[aria-label="关联商品"]'), null, '意外损失不应显示关联商品下拉框');
  await click(incomeRadio);
  assert.ok(dialog().querySelector('select[aria-label="关联商品"]'), '切回额外收入后恢复显示关联商品下拉框');
  await click(button('平台补偿', dialog()));
  assert.equal(input('收入事项').value, '平台补偿', '快捷事项胶囊应自动填入');
  await setInput('收入事项', '平台补贴');
  for (const amount of ['0', '-1', '1.001']) {
    const count = mutations.length;
    await setInput('收入金额', amount);
    await click(button('保存收入', dialog()));
    assert.ok(dialog().querySelector('[role="alert"]'), '无效金额应在表单显示错误');
    assert.equal(mutations.length, count, '无效金额不提交');
  }
  await setInput('收入金额', '100.10');
  await setInput('收入日期', '2026-11-01');
  await setInput('收入备注', '秋季活动');
  failNextMutation = true;
  await click(button('保存收入', dialog()));
  await settle(() => dialog()?.textContent.includes('测试保存失败'));
  assert.equal(input('收入金额').value, '100.10', '保存失败保留填写内容');
  assert.equal(ledger.store.listEntries('income').length, 0);
  await click(button('保存收入', dialog()));
  await settle(() => !dialog() && rows().length === 1);
  const income = ledger.store.listEntries('income')[0];
  assert.equal(income.amountCents, 10010);
  assert.equal(income.date, '2026-11-01');
  assert.equal(income.note, '秋季活动');

  // Switch filter to All and add a newer income via Save & Continue + product link
  const allTab = [...document.querySelectorAll('.segmented-control button')].find(el => el.textContent.startsWith('全部'));
  await click(allTab);
  await click(button('新增收支'));
  await setInput('收入事项', '取消记录');
  const cancellationCount = mutations.length;
  await click(button('取消', dialog()));
  assert.equal(mutations.length, cancellationCount, '取消新增不写入');
  await add('收入', '活动奖励', '20.20', '', '2026-11-15');
  const income2 = ledger.store.listEntries('income')[1];
  assert.ok(rows()[0].textContent.includes('活动奖励'), '默认按发生日期倒序：2026-11-15 排在 2026-11-01 前面');
  await click(input(`编辑收入 ${income2.id}`));
  assert.equal(input('收入金额').value, '20.20');
  await setInput('收入金额', '30.30');
  await click(button('保存收入', dialog()));
  await settle(() => !dialog() && rows().some(row => row.textContent.includes('30.30')));
  assert.equal(ledger.store.getEntry('income', income2.id).amountCents, 3030);
  await setInput('搜索额外收支', '秋季');
  assert.equal(rows().length, 1, '备注可用于搜索');
  assert.match(document.querySelector('.entry-overview-grid').textContent, /130\.40/, '搜索期间顶部汇总仍含全部收入');
  assert.match(document.querySelector('.table-footer').textContent, /100\.10/, '搜索结果金额独立展示');
  await setInput('搜索额外收支', '');

  await navigate('dashboard', '年度概览');
  metric('销售利润', '20.00'); metric('额外收入', '130.40'); metric('意外损失', '0.00'); metric('总利润', '150.40');
  assert.equal(document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent, '20.00%');
  assert.equal(document.querySelector('[data-metric="total-roi"]').textContent, '150.40%');
  assert.match(document.querySelector('article[aria-label="总利润"]').textContent, /销售利润 \+ 额外收入 − 意外损失/);

  await navigate('extra-ledger', '额外收支');
  await add('损失', '快递丢件', '70.00', '运输记录', '2026-11-20');
  const loss = ledger.store.listEntries('loss')[0];
  assert.ok(rows()[0].textContent.includes('快递丢件'), '最新日期 2026-11-20 的损失记录排在最前');
  // Test segmented loss filter
  const lossTab = [...document.querySelectorAll('.segmented-control button')].find(el => el.textContent.startsWith('损失'));
  await click(lossTab);
  assert.equal(rows().length, 1);
  await click(input(`编辑损失 ${loss.id}`));
  await setInput('损失金额', '180');
  await click(button('保存损失', dialog()));
  await settle(() => !dialog() && rows()[0]?.textContent.includes('180.00'));
  await navigate('dashboard', '年度概览');
  metric('销售利润', '20.00'); metric('额外收入', '130.40'); metric('意外损失', '180.00');
  assert.ok(metric('总利润', '-29.60').classList.contains('negative'), '总利润亏损显示负数样式');
  assert.equal(document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent, '20.00%');
  assert.equal(document.querySelector('[data-metric="total-roi"]').textContent, '-29.60%');

  await navigate('extra-ledger', '额外收支');
  assert.equal(rows().length, 3, '重新进入额外收支页展示全部 3 笔收入与损失');
  await click(input(`删除收入 ${income2.id}`));
  const deleteCancellationCount = mutations.length;
  await click(button('取消', dialog()));
  assert.equal(mutations.length, deleteCancellationCount, '取消删除不写入');
  await click(input(`删除收入 ${income2.id}`));
  await click(button('确认删除', dialog()));
  await settle(() => !dialog() && rows().length === 2);
  assert.equal(ledger.store.listEntries('income').length, 1);
  assert.equal(ledger.store.listEntries('loss').length, 1, '删除收入不改变损失');
  const fullBackup = path.join(dataDir, '完整账单.sqlite');
  await ledger.store.backupTo(fullBackup);
  const oldBackup = path.join(dataDir, '旧版本账单.sqlite');
  fs.copyFileSync(fullBackup, oldBackup);
  const oldDb = new DatabaseSync(oldBackup);
  try {
    oldDb.exec("DROP TABLE extra_income; DROP TABLE unexpected_loss; DROP INDEX IF EXISTS products_year; ALTER TABLE products DROP COLUMN addedDate; ALTER TABLE products DROP COLUMN salePlatform; ALTER TABLE products DROP COLUMN source; ALTER TABLE products DROP COLUMN ledgerYear; DROP TABLE years; DROP TABLE history_sources; UPDATE metadata SET value='1' WHERE key='schema_version';");
  } finally { oldDb.close(); }

  await setInput('搜索额外收支', '没有匹配');
  assert.equal(rows().length, 0);
  assert.match(document.querySelector('.entry-overview-grid').textContent, /180\.00/);
  await click(button('清空搜索条件') || button('清空筛选条件'));
  await click(input(`删除损失 ${loss.id}`));
  await click(button('确认删除', dialog()));
  await settle(() => !dialog() && ledger.store.listEntries('loss').length === 0 && rows().length === 1);
  await navigate('dashboard', '年度概览');
  metric('总利润', '120.10'); metric('意外损失', '0.00');

  await navigate('products', '商品明细');
  await selectBackup(fullBackup);
  assert.match(dialog().textContent, /备份版本 v5/);
  assert.match(dialog().textContent, /1 件商品 · 1 笔额外收入 · 1 笔意外损失/);
  assert.match(dialog().textContent, /所有年份的完整账单/);
  await click(button('确认恢复', dialog()));
  await settle(() => !dialog() && ledger.store.listEntries('loss').length === 1, 'v5 完整恢复');
  await navigate('dashboard', '年度概览');
  metric('总利润', '-59.90'); metric('额外收入', '100.10'); metric('意外损失', '180.00');
  await navigate('products', '商品明细');
  await selectBackup(oldBackup);
  assert.match(dialog().textContent, /备份版本 v1/);
  assert.match(dialog().textContent, /当前已有的收入和损失记录会被移除/);
  assert.match(dialog().textContent, /1 件商品 · 0 笔额外收入 · 0 笔意外损失/, '旧备份预览明确不含收支');
  assert.equal(ledger.store.listEntries('income').length, 1, '旧备份恢复前仍保留当前收入');
  assert.equal(ledger.store.listEntries('loss').length, 1, '旧备份恢复前仍保留当前损失');
  const restoreCancellationCount = mutations.length;
  await click(button('取消', dialog()));
  assert.equal(mutations.length, restoreCancellationCount, '取消恢复不写入');
  assert.equal(ledger.store.listEntries('loss').length, 1);
  await selectBackup(oldBackup);
  await click(button('确认恢复', dialog()));
  await settle(() => !dialog() && ledger.store.listEntries('income').length === 0 && ledger.store.listEntries('loss').length === 0, 'v1 恢复清空新增模块');
  await navigate('dashboard', '年度概览');
  metric('销售利润', '20.00'); metric('额外收入', '0.00'); metric('意外损失', '0.00'); metric('总利润', '20.00');
  assert.equal(document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent, '20.00%');
  assert.equal(document.querySelector('[data-metric="total-roi"]').textContent, '20.00%');
  assert.deepEqual(ledger.store.get(product.id), originalProduct, '收支 CRUD 和恢复保持商品资料、销售状态和利润口径');
  assert.ok(fs.readdirSync(ledger.store.backupDir).length >= 2, '恢复前已备份完整账单');

  // 同年份切换页面直接命中前端缓存，不重复拉取 /api/summary
  let cachedSummaryHit = false;
  holdNextSummary = { received: false, consumed: false, gate: Promise.resolve() };
  await navigate('extra-ledger', '额外收支');
  cachedSummaryHit = holdNextSummary === null;
  holdNextSummary = null;
  assert.equal(cachedSummaryHit, false, '同年份切页应复用已加载数据，避免重复请求 /api/summary');

  // 在跨年重载尚未返回时快速切页，旧的 /api/summary 乱序返回后必须被忽略
  let releaseOldSummary;
  const held = { received: false, consumed: false, gate: new Promise(resolve => { releaseOldSummary = resolve; }) };
  await click(button('新建年份'));
  await setInput('年份', '2027');
  holdNextSummary = held;
  await click(button('确认创建', dialog()));
  await settle(() => held.received, '等待旧统计响应');
  ledger.store.createEntry('income', { ledgerYear: 2027, date: '2027-01-17', title: '乱序响应测试', amountCents: 500, note: '' });
  await navigate('extra-ledger', '额外收支');
  await settle(() => rows().length === 1, '新请求加载乱序测试收入');
  await navigate('dashboard', '年度概览', 2027);
  metric('总利润', '5.00');
  releaseOldSummary();
  await settle(() => held.consumed, '旧统计已被读取');
  metric('总利润', '5.00');
  metric('额外收入', '5.00');

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ incomeCrud: true, lossCrud: true, cancellationDoesNotSave: true, positiveMoneyValidated: true, shanghaiDateDefault: true, failedSavePreservesDraft: true, searchPreservesOverallSummary: true, totalProfitFormula: true, negativeProfitStyle: true, salesAndAverageRateUnchanged: true, v3FullRestore: true, v1ClearWarningAndRestore: true, automaticBackupOnRestore: true, obsoleteSummaryIgnored: true, readDelayMs, isolatedData: true, realScreenUsed: false, canvasRenderingTested: false }, null, 2));
  console.log('额外收支纯 DOM 集成验证通过：两页增删改查、金额/日期、取消与失败重试、统计联动、v1/v3 备份恢复；使用隔离数据，未调用屏幕截图。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close();
  globalThis.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve));
  ledger.close();
  stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-extra-')) throw new Error('测试清理路径不正确');
  fs.rmSync(resolved, { recursive: true, force: true });
}
