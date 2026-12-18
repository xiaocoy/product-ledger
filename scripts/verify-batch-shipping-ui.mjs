import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, stop as stopBuildService } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createApp } from '../server/app.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-shipping-'));
const outputDir = path.join(rootDir, 'test-results', 'batch-shipping-dom');
fs.mkdirSync(outputDir, { recursive: true });
const ledger = createApp({ dataDir, seedPath: null });
const baseProduct = { brand: '测试品牌', sku: '运费测试', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, status: 'unsold' };
const blank1 = ledger.store.create({ ...baseProduct, style: '甲组空白', shippingCents: null });
const blank2 = ledger.store.create({ ...baseProduct, style: '乙组空白', shippingCents: null });
const zero = ledger.store.create({ ...baseProduct, style: '甲组零运费', shippingCents: 0 });
const sold = ledger.store.create({ ...baseProduct, style: '乙组已出售', shippingCents: 800, status: 'sold' });
const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/products`, pretendToBeVisual: true });
dom.window.localStorage.setItem('product-ledger:products-view-mode', 'flat');
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'SVGElement']) Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
const requests = [];
let failNextBatch = false;
globalThis.fetch = async (url, options) => {
  if (url === '/api/products/batch-shipping') {
    requests.push(JSON.parse(options.body));
    if (failNextBatch) { failNextBatch = false; return new Response(JSON.stringify({ error: '测试保存失败，请重试' }), { status: 400, headers: { 'Content-Type': 'application/json' } }); }
  }
  return originalFetch(new URL(url, base), options);
};
let reactRoot;
const input = label => document.querySelector(`[aria-label="${label}"]`);
const dialog = () => document.querySelector('[role="dialog"]');
const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === name);
const selection = () => document.querySelector('.batch-selection-bar strong')?.textContent;
const row = id => document.querySelector(`tr[data-product-id="${id}"]`);
const all = () => button('选择当前筛选结果');
async function settle(check, name = '界面更新') {
  const deadline = Date.now() + 6000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`DOM 验证等待超时：${name}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
async function click(element) { assert.ok(element, '操作控件存在'); await act(async () => element.click()); }
async function setInput(label, value) {
  const element = input(label);
  assert.ok(element, `输入控件存在：${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}
async function choose(label, value) { await act(async () => { const element = input(label); element.value = value; element.dispatchEvent(new window.Event('change', { bubbles: true })); }); }
async function select(id) { await click(row(id)); }
async function enterMode() { await click(button('批量操作')); assert.equal(selection(), '0'); }
async function openBatch() { await click(button('批量填写运费')); assert.match(dialog().textContent, /批量填写运费/); }
async function confirm() { await click(button('确认填写', dialog())); await settle(() => !dialog(), '批量填写完成'); assert.equal(selection(), '0'); }
function statusesUnchanged() { for (const product of [blank1, blank2, zero, sold]) assert.equal(ledger.store.get(product.id).status, product.status); }

try {
  await build({ entryPoints: [path.join(rootDir, 'src', 'App.tsx')], outfile: path.join(outputDir, 'App.mjs'), bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react'], logLevel: 'silent', plugins: [{ name: 'dom-charts', setup(context) {
    context.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'dom-charts' }));
    context.onLoad({ filter: /.*/, namespace: 'dom-charts' }, () => ({ contents: 'export const use=()=>{}; export const init=()=>({setOption(){},resize(){},dispose(){}}); export const BarChart={},LineChart={},PieChart={},GraphicComponent={},GridComponent={},TooltipComponent={},MarkLineComponent={},CanvasRenderer={};', loader: 'js' }));
  } }] });
  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => row(blank1.id) && !document.querySelector('.table-count .spin'));
  assert.equal(document.querySelector('input[type="checkbox"]'), null, '普通模式没有复选框');
  assert.equal(document.querySelector('.batch-selection-bar'), null, '普通模式隐藏批量工具条');
  await select(blank1.id);
  assert.equal(row(blank1.id).getAttribute('aria-selected'), null, '普通模式点击行不选择');
  await enterMode();
  assert.equal(button('批量填写运费').disabled, true);
  await select(blank1.id);
  assert.equal(selection(), '1'); assert.equal(row(blank1.id).getAttribute('aria-selected'), 'true');
  assert.ok(row(blank1.id).classList.contains('batch-selected-row'));
  assert.equal(row(blank1.id).getAttribute('role'), null, '保留表格行语义');
  await act(async () => row(blank1.id).dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })));
  assert.equal(selection(), '0', '空格切换选择');
  await act(async () => row(blank1.id).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  assert.equal(selection(), '1', '回车切换选择');
  for (const label of [`编辑商品 ${blank1.id}`, `删除商品 ${blank1.id}`, `商品 ${blank1.id} 出售状态`]) {
    assert.equal(input(label).disabled, true, '批量模式禁用单件操作');
    await click(input(label)); assert.equal(selection(), '1', '单件控件不改变选择');
  }
  await click(row(blank1.id).querySelector('.actions-cell'));
  assert.equal(selection(), '1', '行内动作不冒泡选择');
  await click(button('清空选择'));
  assert.equal(selection(), '0');
  await click(button('退出批量操作'));
  assert.equal(document.querySelector('.batch-selection-bar'), null);
  assert.equal(row(blank1.id).getAttribute('aria-selected'), null);
  await enterMode();
  await setInput('搜索商品', '甲组');
  assert.equal(document.querySelectorAll('.products-table tbody tr').length, 2);
  await click(all());
  assert.equal(selection(), '2'); assert.equal(row(blank1.id).getAttribute('aria-selected'), 'true');
  assert.equal(row(blank2.id), null, '选择当前筛选结果只针对可见结果');
  await choose('排序方式', 'newest');
  assert.equal(selection(), '2', '排序保留选择');
  await choose('筛选出售状态', 'sold');
  assert.equal(selection(), '0', '修改状态筛选清空选择');
  await setInput('搜索商品', '');
  await click(all()); assert.equal(selection(), '1');
  await choose('筛选出售状态', 'all'); assert.equal(selection(), '0');
  await select(blank1.id);
  await setInput('搜索商品', '甲组'); assert.equal(selection(), '0', '修改搜索清空选择');
  await setInput('搜索商品', '');

  const beforeCancel = ledger.store.list();
  await select(blank1.id); await select(zero.id); await openBatch();
  assert.match(dialog().textContent, /空白运费 1 件 · 已有运费 1 件/);
  assert.equal(input('只填写空白运费').checked, true);
  assert.equal(button('按总运费均摊', dialog()).getAttribute('aria-checked'), 'true', '批量运费默认停在按总运费均摊');
  assert.match(dialog().textContent, /已填 0 元也算已有运费/);
  await setInput('总运费', '10');
  assert.match(dialog().querySelector('.shipping-split-preview').textContent, /待写入 1 件：每件 ¥ 10\.00，合计 ¥ 10\.00/);
  await click(button('按单件填写', dialog()));
  assert.match(dialog().textContent, /不是所选商品的运费总额/);
  assert.equal(input('每件运费').value, '10');
  await click(button('取消', dialog()));
  assert.equal(selection(), '2', '取消保留选择');
  assert.deepEqual(ledger.store.list(), beforeCancel); assert.equal(requests.length, 0);
  await openBatch();
  await click(button('按单件填写', dialog()));
  for (const value of ['', '-1', '1.001', '900000000.01']) {
    await setInput('每件运费', value);
    await click(button('确认填写', dialog()));
    assert.ok(dialog().querySelector('[role="alert"]'), '非法金额有表单提示');
    assert.equal(requests.length, 0, '非法金额不提交');
  }
  await setInput('每件运费', '10.00');
  failNextBatch = true;
  await click(button('确认填写', dialog()));
  await settle(() => dialog()?.textContent.includes('测试保存失败'));
  assert.equal(input('每件运费').value, '10.00'); assert.equal(selection(), '2');
  assert.deepEqual(ledger.store.list(), beforeCancel, '失败不修改商品');
  await confirm();
  assert.equal(ledger.store.get(blank1.id).shippingCents, 1000);
  assert.equal(ledger.store.get(zero.id).shippingCents, 0);
  assert.equal(ledger.store.get(blank2.id).shippingCents, null);
  assert.match(document.querySelector('.toast').textContent, /更新 1 件，跳过 1 件，金额相同未变 0 件/);
  assert.deepEqual(requests.at(-1), { ids: [blank1.id, zero.id], shippingCents: 1000, mode: 'empty-only', ledgerYear: 2026 });

  await click(all()); await openBatch(); await setInput('总运费', '0'); await confirm();
  assert.equal(ledger.store.get(blank2.id).shippingCents, 0, '空白可填写0');
  assert.equal(ledger.store.get(blank1.id).shippingCents, 1000, '补空不覆盖已有运费');
  assert.match(document.querySelector('.toast').textContent, /更新 1 件，跳过 3 件/);
  assert.deepEqual(requests.at(-1), { ids: [blank1.id, blank2.id, zero.id, sold.id], shippingCents: 0, mode: 'empty-only', ledgerYear: 2026, splitMode: 'split-total' });
  statusesUnchanged();

  // 测试除不尽的总运费精确均摊：10.00 元覆盖 3 件 -> 3.34 + 3.33 + 3.33
  await select(blank1.id); await select(blank2.id); await select(zero.id); await openBatch();
  await click(input('覆盖已有运费'));
  await setInput('总运费', '10.00');
  assert.match(dialog().querySelector('.shipping-split-preview').textContent, /前 1 件 ¥ 3\.34，其余 2 件 ¥ 3\.33，合计 ¥ 10\.00/);
  await confirm();
  assert.equal(ledger.store.get(blank1.id).shippingCents, 334);
  assert.equal(ledger.store.get(blank2.id).shippingCents, 333);
  assert.equal(ledger.store.get(zero.id).shippingCents, 333);
  assert.match(document.querySelector('.toast').textContent, /总运费已均摊填写：更新 3 件/);

  await select(zero.id); await select(sold.id); await openBatch();
  assert.equal(button('确认填写', dialog()).disabled, true, '没有空白时默认确认禁用');
  await click(input('覆盖已有运费'));
  assert.equal(button('确认填写', dialog()).disabled, false);
  assert.match(dialog().textContent, /将覆盖 2 件商品已有的运费/);
  await click(button('按单件填写', dialog()));
  await setInput('每件运费', '8.00'); await confirm();
  assert.equal(ledger.store.get(zero.id).shippingCents, 800);
  assert.equal(ledger.store.get(sold.id).shippingCents, 800);
  assert.match(document.querySelector('.toast').textContent, /更新 1 件，跳过 0 件，金额相同未变 1 件/);
  await select(zero.id); await select(sold.id); await openBatch();
  await click(input('覆盖已有运费')); await click(button('按单件填写', dialog())); await setInput('每件运费', '8'); await confirm();
  assert.match(document.querySelector('.toast').textContent, /更新 0 件，跳过 0 件，金额相同未变 2 件/);
  await select(sold.id); await openBatch(); await click(input('覆盖已有运费')); await setInput('总运费', '10'); await confirm();
  assert.equal(ledger.store.get(sold.id).profitCents, 1000); statusesUnchanged();
  await select(blank1.id);
  await click(document.querySelector('nav a[href="/dashboard"]'));
  await settle(() => document.querySelector('article[aria-label="销售运费"] .metric-value')?.textContent === '¥10.00' && document.querySelector('article[aria-label="销售利润"] .metric-value')?.textContent === '¥10.00', '销售运费和利润看板刷新');
  assert.equal(document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent, '10.00%');
  await click(document.querySelector('nav a[href="/products"]'));
  await settle(() => row(blank1.id) && !document.querySelector('.table-count .spin'));
  assert.equal(document.querySelector('.batch-selection-bar'), null, '离开商品页退出批量模式');
  await enterMode();
  await select(blank1.id); await select(blank2.id);
  ledger.store.delete(blank2.id);
  await click(button('新增商品'));
  await setInput('品牌', '重载测试'); await setInput('款式', '重新读取商品');
  await click(button('保存商品', dialog()));
  await settle(() => !dialog() && !row(blank2.id) && selection() === '1');
  assert.equal(row(blank1.id).getAttribute('aria-selected'), 'true', '重新加载仅剔除已删ID');
  await select(sold.id); await openBatch();
  assert.match(dialog().textContent, /已选 2 件商品/);
  await select(zero.id);
  assert.equal(selection(), '3', '测试弹窗开启后外部选择变化');
  assert.match(dialog().textContent, /已选 2 件商品/, '弹窗冻结操作集合');
  const beforeMissing = ledger.store.get(blank1.id);
  ledger.store.delete(sold.id);
  await click(input('覆盖已有运费')); await click(button('按单件填写', dialog())); await setInput('每件运费', '2'); await click(button('确认填写', dialog()));
  await settle(() => dialog()?.textContent.includes('不存在或已删除'));
  assert.deepEqual(requests.at(-1).ids, [blank1.id, sold.id], '提交冻结的ID集合');
  assert.deepEqual(ledger.store.get(blank1.id), beforeMissing, '含不存在商品整批不写');
  assert.equal(input('每件运费').value, '2'); assert.equal(selection(), '3', '错误保留草稿与选择');
  await click(button('取消', dialog()));

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ rowSelection: true, filteredSelectAll: true, normalModeHasNoCheckboxes: true, rowKeyboardSelection: true, singleItemControlsIsolated: true, sortingPreservesSelection: true, queryStatusAndNavigationClearSelection: true, reloadPrunesDeletedIds: true, modalTargetsFrozen: true, cancelAndFailurePreserveData: true, failurePreservesDraftAndSelection: true, moneyValidation: true, zeroIsValidAndAlreadyFilled: true, emptyOnlyAndOverwrite: true, skippedAndUnchangedCounts: true, statusPreserved: true, soldProfitAndDashboardRefresh: true, missingProductRollsBackBatch: true, isolatedData: true, realScreenUsed: false, canvasRenderingTested: false }, null, 2));
  console.log('批量运费纯 DOM 集成验证通过：批量模式行选择/筛选结果选择、目标冻结、补空与覆盖、金额0和校验、取消/失败、利润看板及不存在商品整批回滚；使用隔离数据，无截图。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close(); globalThis.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve)); ledger.close(); stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-shipping-')) throw new Error('测试清理路径不正确');
  fs.rmSync(resolved, { recursive: true, force: true });
}
