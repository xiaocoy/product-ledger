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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-sold-'));
const outputDir = path.join(rootDir, 'test-results', 'batch-sold-dom');
fs.mkdirSync(outputDir, { recursive: true });
const ledger = createApp({ dataDir, seedPath: null });
const baseProduct = { brand: '测试品牌', sku: '出售测试', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 800, status: 'unsold' };
const ready = ledger.store.create({ ...baseProduct, style: '金额齐全' });
const zero = ledger.store.create({ ...baseProduct, style: '四项零金额', purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 });
const sold = ledger.store.create({ ...baseProduct, style: '已出售', status: 'sold', saleCents: 14000, shippingCents: 0 });
const missingCost = ledger.store.create({ ...baseProduct, style: '缺进价运费', purchaseCents: null, shippingCents: null });
const missingSale = ledger.store.create({ ...baseProduct, style: '缺返利售价', rebateCents: null, saleCents: null });
const untouched = ledger.store.create({ ...baseProduct, style: '未选商品', saleCents: 13000, shippingCents: 500 });
ledger.store.createEntry('income', { date: '2026-11-17', title: '额外收入测试', amountCents: 5000, note: '' });
ledger.store.createEntry('loss', { date: '2026-11-17', title: '意外损失测试', amountCents: 700, note: '' });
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
  if (url === '/api/products/batch-sold') {
    requests.push(JSON.parse(options.body));
    if (failNextBatch) {
      failNextBatch = false;
      return new Response(JSON.stringify({ error: '测试标记失败，请重试' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  }
  return originalFetch(new URL(url, base), options);
};
let reactRoot;
const input = label => document.querySelector(`[aria-label="${label}"]`);
const dialog = () => document.querySelector('[role="dialog"]');
const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === name);
const selection = () => document.querySelector('.batch-selection-bar strong')?.textContent;
const row = id => document.querySelector(`tr[data-product-id="${id}"]`);
const metric = label => document.querySelector(`article[aria-label="${label}"] .metric-value`)?.textContent;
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
async function select(...ids) { for (const id of ids) await click(row(id)); }
async function enterMode() { await click(button('批量操作')); assert.equal(selection(), '0'); }
async function openBatch() { await click(button('批量标记已出售')); assert.equal(dialog().querySelector('h2').textContent, '批量标记已出售'); }
async function confirm() { await click(button('确认标记已出售', dialog())); }
async function productsPage() {
  await click(document.querySelector('nav a[href="/products"]'));
  await settle(() => row(ready.id) && !document.querySelector('.table-count .spin'), '商品页面重新加载');
}

try {
  await build({ entryPoints: [path.join(rootDir, 'src', 'App.tsx')], outfile: path.join(outputDir, 'App.mjs'), bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react'], logLevel: 'silent', plugins: [{ name: 'dom-charts', setup(context) {
    context.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'dom-charts' }));
    context.onLoad({ filter: /.*/, namespace: 'dom-charts' }, () => ({ contents: 'export const use=()=>{}; export const init=()=>({setOption(){},resize(){},dispose(){}}); export const BarChart={},LineChart={},PieChart={},GraphicComponent={},GridComponent={},TooltipComponent={},MarkLineComponent={},CanvasRenderer={};', loader: 'js' }));
  } }] });
  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => row(ready.id) && !document.querySelector('.table-count .spin'));
  assert.equal(document.querySelector('input[type="checkbox"]'), null, '正常模式无复选框');
  assert.equal(button('批量标记已出售'), undefined, '正常模式隐藏批量出售');
  await enterMode();
  assert.equal(button('批量标记已出售').disabled, true, '未选择时不可出售');
  await select(ready.id, sold.id, missingCost.id, missingSale.id);
  const initialProducts = ledger.store.list();
  await openBatch();
  assert.match(dialog().textContent, /已选 4 件商品/);
  assert.match(dialog().textContent, /待标记已出售 3 件/);
  assert.match(dialog().textContent, /已出售跳过 1 件/);
  const missingItems = [...dialog().querySelectorAll('.batch-missing-item')];
  assert.equal(missingItems.length, 2, '逐件列出缺失商品');
  assert.match(missingItems[0].textContent, new RegExp(`商品 #${missingCost.id}.*缺进价运费.*待补充：进价、运费`));
  assert.match(missingItems[1].textContent, new RegExp(`商品 #${missingSale.id}.*缺返利售价.*待补充：返利、售价`));
  assert.equal(button('确认标记已出售', dialog()).disabled, true, '缺金额禁止提交整批');
  await confirm();
  assert.equal(requests.length, 0);
  await click(button('取消', dialog()));
  assert.equal(selection(), '4', '取消保留选择');
  assert.deepEqual(ledger.store.list(), initialProducts, '取消不写任何记录');
  await openBatch();
  await click(input(`补充商品 ${missingCost.id} 金额`));
  assert.equal(dialog().querySelector('h2').textContent, '编辑商品');
  assert.match(dialog().textContent, new RegExp(`商品 #${missingCost.id}`));
  assert.equal(input('款式').value, missingCost.style, '编辑对应商品');
  assert.equal(input('进价').value, ''); assert.equal(input('运费').value, '');
  assert.equal(document.querySelector('.batch-selection-bar'), null, '去补充退出批量模式');
  await setInput('进价', '100'); await setInput('运费', '0');
  await click(button('保存商品', dialog()));
  await settle(() => !dialog() && !document.querySelector('.table-count .spin'), '补充金额保存');
  assert.equal(ledger.store.get(missingCost.id).status, 'unsold', '补充不自动出售');
  assert.equal(ledger.store.get(missingCost.id).shippingCents, 0);
  assert.equal(ledger.store.get(missingCost.id).profitCents, null);

  await enterMode(); await select(ready.id, zero.id, sold.id); await openBatch();
  assert.match(dialog().textContent, /待标记已出售 2 件/);
  assert.match(dialog().textContent, /已出售跳过 1 件/);
  assert.equal(dialog().querySelector('.batch-missing-list'), null, '四项0均有效');
  assert.equal(button('确认标记已出售', dialog()).disabled, false);
  const beforeSale = ledger.store.list();
  const beforeEntries = [ledger.store.listEntries('income'), ledger.store.listEntries('loss')];
  await act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(dialog(), null, 'Escape取消确认');
  assert.deepEqual(ledger.store.list(), beforeSale);
  assert.equal(requests.length, 0);
  await openBatch(); failNextBatch = true; await confirm();
  await settle(() => dialog()?.textContent.includes('测试标记失败'), '失败提示');
  assert.equal(button('确认标记已出售', dialog()).disabled, false, '失败允许重试');
  assert.equal(selection(), '3', '失败保留选择');
  assert.deepEqual(ledger.store.list(), beforeSale, '保存失败不写数据');
  await confirm(); await settle(() => !dialog() && selection() === '0', '整批出售完成');
  assert.deepEqual(requests.at(-1), { ids: [ready.id, zero.id, sold.id], salePlatform: 'dewu', ledgerYear: 2026 });
  assert.equal(ledger.store.get(ready.id).status, 'sold');
  assert.equal(ledger.store.get(ready.id).salePlatform, 'dewu');
  assert.equal(ledger.store.get(ready.id).profitCents, 1200);
  assert.equal(ledger.store.get(zero.id).status, 'sold');
  assert.equal(ledger.store.get(zero.id).profitCents, 0);
  for (const product of [ready, zero]) {
    const current = ledger.store.get(product.id);
    for (const key of ['id', 'brand', 'style', 'sku', 'size', 'purchaseCents', 'rebateCents', 'saleCents', 'shippingCents', 'createdAt']) assert.equal(current[key], product[key], `出售保留${key}`);
  }
  assert.deepEqual(ledger.store.get(sold.id), sold, '已出售跳过且更新时间不变');
  for (const product of beforeSale.filter(product => ![ready.id, zero.id].includes(product.id))) assert.deepEqual(ledger.store.get(product.id), product, '只更改所选未售商品');
  assert.deepEqual([ledger.store.listEntries('income'), ledger.store.listEntries('loss')], beforeEntries, '独立收支记录不变');
  assert.match(document.querySelector('.toast').textContent, /更新 2 件，已出售跳过 1 件/);
  assert.equal(row(ready.id).querySelector('select').value, 'sold', '列表刷新出售状态');
  assert.equal(row(ready.id).querySelector('.profit-main').textContent, '+12.00');
  assert.equal(row(ready.id).querySelector('.profit-roi').textContent, '+12.00%');
  await select(ready.id, zero.id, sold.id); await openBatch();
  assert.match(dialog().textContent, /待标记已出售 0 件/);
  assert.match(dialog().textContent, /所选商品均已出售/);
  assert.equal(button('确认标记已出售', dialog()).disabled, true, '全已售不能重复提交');
  const requestsBeforeNoop = requests.length; await confirm();
  assert.equal(requests.length, requestsBeforeNoop);
  await click(button('取消', dialog()));

  await click(document.querySelector('nav a[href="/dashboard"]'));
  await settle(() => metric('销售利润') === '¥52.00' && metric('总利润') === '¥95.00', '利润看板刷新');
  assert.equal(metric('销售总额'), '¥260.00');
  assert.equal(metric('销售运费'), '¥8.00');
  assert.equal(metric('库存净成本'), '¥300.00');
  assert.match(document.querySelector('article[aria-label="库存净成本"]').textContent, /含 1 件返利待补/);
  assert.equal(metric('资金回报率'), '26.00%');
  assert.equal(document.querySelector('[data-metric="sales-margin"]').textContent, '20.00%');
  assert.equal(document.querySelector('[data-metric="total-roi"]').textContent, '47.50%');
  const rateCard = document.querySelector('article[aria-label="资金回报率"]');
  assert.match(rateCard.querySelector('.metric-caption').textContent, /参与 3 件/);
  assert.equal(document.querySelector('.chart[aria-label="商品总数 6 件，已出售 3 件，未出售 3 件"]') !== null, true, '件数与图表说明刷新');
  await productsPage();
  assert.equal(document.querySelector('.batch-selection-bar'), null, '离页退出并清空批量模式');
  await enterMode(); await select(missingCost.id, untouched.id); await openBatch();
  assert.match(dialog().textContent, /已选 2 件商品/);
  await select(missingSale.id);
  assert.equal(selection(), '3');
  assert.match(dialog().textContent, /已选 2 件商品/, '弹窗操作目标冻结');
  ledger.store.update(missingCost.id, { ...ledger.store.get(missingCost.id), shippingCents: null });
  const afterExternalEdit = ledger.store.list();
  await confirm();
  await settle(() => dialog()?.textContent.includes(`商品 #${missingCost.id} 缺少运费`), '后台复核金额');
  assert.deepEqual(requests.at(-1), { ids: [missingCost.id, untouched.id], salePlatform: 'dewu', ledgerYear: 2026 }, '提交冻结目标集合、平台与当前年份');
  assert.deepEqual(ledger.store.list(), afterExternalEdit, '后台金额冲突整批不保存');
  await click(button('取消', dialog()));
  ledger.store.update(missingCost.id, { ...ledger.store.get(missingCost.id), shippingCents: 0 });
  await click(document.querySelector('nav a[href="/dashboard"]')); await productsPage();
  await enterMode(); await select(missingCost.id, untouched.id); await openBatch();
  ledger.store.delete(untouched.id);
  const afterExternalDelete = ledger.store.list();
  await confirm();
  await settle(() => dialog()?.textContent.includes(`商品 #${untouched.id} 不存在或已删除`), '后台复核商品存在');
  assert.deepEqual(ledger.store.list(), afterExternalDelete, '存在已删商品整批回滚');
  assert.equal(selection(), '2');
  await click(button('取消', dialog())); await click(button('退出批量操作'));
  assert.equal(document.querySelector('.batch-selection-bar'), null);
  await enterMode(); assert.equal(selection(), '0', '退出清空全部选择');

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ normalModeHasNoCheckboxes: true, missingFieldsPerProduct: true, incompleteBatchBlockedBeforeRequest: true, supplementOpensCorrectProduct: true, supplementPreservesUnsold: true, mixedSoldAndUnsold: true, zeroAmountsValid: true, allSoldSubmitDisabled: true, cancelAndEscapePreserveData: true, failurePreservesSelectionAndAllowsRetry: true, onlySelectedUnsoldChange: true, originalAmountsAndIdentityPreserved: true, soldSkippedWithoutTimestampChanges: true, extraLedgersPreserved: true, profitCountsAndDashboardRefresh: true, averageRateExcludesZeroCost: true, navigationAndExitClearSelection: true, modalTargetsFrozen: true, backendRevalidatesCurrentAmounts: true, missingProductRollsBackBatch: true, isolatedData: true, realScreenUsed: false, canvasRenderingTested: false }, null, 2));
  console.log('批量出售纯 DOM 集成验证通过：缺项逐件提示/补充、混合已售跳过、0有效、取消/失败重试、目标冻结、金额变更与删除整批不写、状态/利润/看板同步；使用隔离数据，无截图。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close(); globalThis.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve)); ledger.close(); stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-sold-')) throw new Error('测试清理路径不正确');
  fs.rmSync(resolved, { recursive: true, force: true });
}
