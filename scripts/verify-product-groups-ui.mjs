import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, stop as stopBuildService } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createApp } from '../server/app.mjs';
import { shanghaiDateOf } from '../server/store.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-groups-'));
const outputDir = path.join(rootDir, 'test-results', 'product-groups-dom');
fs.mkdirSync(outputDir, { recursive: true });

const today = shanghaiDateOf();
const minusDays = n => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

const ledger = createApp({ dataDir, seedPath: null });
// 已售罄款（日期最新，验证仍沉底）
const soldOutItem = ledger.store.create({
  brand: '耐克', style: '已售罄款', sku: 'NK-SOLD', size: '42',
  addedDate: today, purchaseCents: 50000, rebateCents: 2000, saleCents: 62000, shippingCents: 1500,
});
ledger.store.changeStatus(soldOutItem.id, { status: 'sold', expectedStatus: 'unsold', salePlatform: 'dewu' });

// 同款混合组（2 未售 + 1 已售，进价/返利/尺码各异，含 1 件积压）
const mixSold = ledger.store.create({
  brand: '安踏', style: '欧文一代', sku: 'ANTA-KY1', size: '44',
  addedDate: minusDays(1), purchaseCents: 30000, rebateCents: 1000, saleCents: 41000, shippingCents: 1000,
});
ledger.store.changeStatus(mixSold.id, { status: 'sold', expectedStatus: 'unsold', salePlatform: 'xianyu' });
const mixOldUnsold = ledger.store.create({
  brand: '安踏', style: '欧文一代', sku: 'ANTA-KY1', size: '42',
  addedDate: minusDays(45), purchaseCents: 28000, rebateCents: null, saleCents: null, shippingCents: null,
});
const mixNewUnsold = ledger.store.create({
  brand: '安踏', style: '欧文一代', sku: 'ANTA-KY1', size: '42',
  addedDate: minusDays(2), purchaseCents: 32000, rebateCents: 500, saleCents: null, shippingCents: null,
});

// 单件在库款（验证同样统一显示为父行）
const singleUnsold = ledger.store.create({
  brand: '李宁', style: '单件款', sku: 'LN-ONE', size: 'L',
  addedDate: minusDays(3), purchaseCents: 20000, rebateCents: 0, saleCents: 26000, shippingCents: 0,
});

const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/products` });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'FormData', 'localStorage']) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => originalFetch(new URL(url, base), options);

const { createRoot } = await import('react-dom/client');
let reactRoot;
const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(el => el.textContent.trim() === name);
const input = label => document.querySelector(`[aria-label="${label}"]`);
const dialog = () => document.querySelector('[role="dialog"]');
const groupRows = () => [...document.querySelectorAll('tr.product-group-row')];
async function click(el, init = {}) {
  assert.ok(el, 'Expected clickable element');
  await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ...init })); });
}
async function settle(check, label = '界面更新') {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`DOM 验证等待超时：${label}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
}

try {
  await build({
    entryPoints: [path.join(rootDir, 'src', 'App.tsx')],
    outfile: path.join(outputDir, 'App.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react'],
    logLevel: 'silent',
    plugins: [{
      name: 'dom-charts',
      setup(context) {
        context.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'dom-charts' }));
        context.onLoad({ filter: /.*/, namespace: 'dom-charts' }, () => ({
          contents: 'export const use=()=>{};export const init=()=>({setOption(){},on(){},resize(){},dispose(){}});export const BarChart={},LineChart={},PieChart={},GraphicComponent={},GridComponent={},TooltipComponent={},MarkLineComponent={},CanvasRenderer={};',
          loader: 'js',
        }));
      },
    }],
  });

  const { default: App } = await import(`${pathToFileURL(path.join(outputDir, 'App.mjs')).href}?t=${Date.now()}`);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => { reactRoot.render(React.createElement(App)); });
  await settle(() => groupRows().length === 3 && !document.querySelector('.table-count .spin'), '默认按款分组加载');

  // 1. 确认未添加品牌筛选、状态分段按钮，且已移除冗余的「仅看金额待补」按钮
  assert.equal(document.querySelector('select[aria-label*="品牌"]'), null, '不应新增品牌筛选');
  assert.equal(document.querySelector('[aria-label="筛选出售状态"]')?.tagName, 'SELECT', '应保留原生出售状态下拉框');
  assert.equal(input('仅看金额待补'), null, '已移除冗余的仅看金额待补按钮');
  assert.equal(button('按款分组')?.getAttribute('aria-pressed'), 'true', '默认进入按款分组视图');

  // 2. 全部款式（含单件款）统一为父行，已售罄沉底且有分隔行，且无重复徽章/文案
  assert.deepEqual(groupRows().map(tr => tr.dataset.groupKey), ['sku:ANTA-KY1', 'sku:LN-ONE', 'sku:NK-SOLD']);
  assert.ok(document.querySelector('tr[data-soldout-divider]'), '在库与已售罄之间应有分隔提示行');
  assert.doesNotMatch(document.querySelector('.view-bar-split')?.textContent ?? '', /已沉底/, '视图栏不再重复写（已沉底）');
  assert.equal(document.querySelector('.group-alert-chip.is-missing'), null, '父行不再显示冗余的待补徽章');
  assert.equal(document.querySelector('.group-soldout-badge'), null, '第1列不再重复显示已售罄徽章');
  assert.equal(document.querySelector('.group-toggle-link'), null, '右侧操作列不再重复显示展开/收起按钮');

  const ky1Row = document.querySelector('tr[data-group-key="sku:ANTA-KY1"]');
  assert.match(ky1Row.textContent, /3 件/);
  assert.match(ky1Row.textContent, /未售 2/);
  assert.match(ky1Row.textContent, /已售 1/);
  assert.match(ky1Row.textContent, /积压 1/);
  assert.match(ky1Row.textContent, /最久在库 45 天/);
  assert.match(ky1Row.textContent, /42×2/);
  assert.match(ky1Row.textContent, /280\.00 ~ 320\.00/);

  const singleRow = document.querySelector('tr[data-group-key="sku:LN-ONE"]');
  assert.match(singleRow.textContent, /在库 3 天/);
  assert.doesNotMatch(singleRow.textContent, /最久在库/, '单件未售直接显示在库天数');

  const soldRow = document.querySelector('tr[data-group-key="sku:NK-SOLD"]');
  assert.match(soldRow.textContent, /全部已售/);
  assert.doesNotMatch(soldRow.textContent, /单日录入/, '单日已售罄款式不显示单日录入');

  // 3. 展开混合组：未售（mixNewUnsold, mixOldUnsold）排在已售（mixSold）前面
  await click(ky1Row);
  const childIds = [...document.querySelectorAll('tr[data-group-detail="sku:ANTA-KY1"] tr[data-product-id]')].map(tr => Number(tr.dataset.productId));
  assert.deepEqual(childIds, [mixNewUnsold.id, mixOldUnsold.id, mixSold.id], '组内未售应排在已售前面');

  // 4. 单件款也可展开并执行行内操作
  await click(document.querySelector('tr[data-group-key="sku:LN-ONE"]'));
  assert.ok(document.querySelector(`tr[data-group-detail="sku:LN-ONE"] tr[data-product-id="${singleUnsold.id}"]`), '单件款父行可展开');

  // 5. 全部收起 / 全部展开
  await click(button('全部展开'));
  assert.equal(document.querySelectorAll('tr.product-group-detail-row').length, 3);
  await click(button('全部收起'));
  assert.equal(document.querySelectorAll('tr.product-group-detail-row').length, 0);

  // 6. 父行点击「录入同款」自动带入品牌、款式、货号
  await click(document.querySelector('tr[data-group-key="sku:ANTA-KY1"] button[title="录入同款商品"]'));
  assert.ok(dialog(), '应打开复制同款弹窗');
  assert.equal(input('品牌').value, '安踏');
  assert.equal(input('款式').value, '欧文一代');
  assert.equal(input('货号').value, 'ANTA-KY1');
  await click(button('取消', dialog()));

  // 7. 批量模式：无 checkbox，支持整组选择与混合组「选未售」
  await click(button('批量操作'));
  assert.equal(document.querySelector('.products-table input[type="checkbox"]'), null, '表格内不显示复选框');
  const selText = () => document.querySelector('.batch-selection-bar strong')?.textContent;
  await click(document.querySelector('tr[data-group-key="sku:ANTA-KY1"] button[title*="未出售"]'));
  assert.equal(selText(), '2', '选未售应只选中 2 件未售商品');
  await click(document.querySelector('tr[data-group-key="sku:ANTA-KY1"]'));
  assert.equal(selText(), '3', '点击父行应全选整组 3 件');
  await click(document.querySelector('tr[data-group-key="sku:ANTA-KY1"]'));
  assert.equal(selText(), '0', '再次点击父行应取消整组选择');
  await click(button('退出批量操作'));

  // 8. 切换到「逐件明细」并记忆到 localStorage
  await click(button('逐件明细'));
  assert.equal(dom.window.localStorage.getItem('product-ledger:products-view-mode'), 'flat');
  assert.equal(document.querySelectorAll('.products-table tbody tr[data-product-id]').length, 5);

  // 补齐混合组未售件返利后重新挂载，验证成本列仅汇总未售返利（2.00 + 5.00 = 7.00，不含已售 10.00）
  ledger.store.update(mixOldUnsold.id, {
    brand: '安踏', style: '欧文一代', sku: 'ANTA-KY1', size: '42',
    addedDate: minusDays(45), purchaseCents: 28000, rebateCents: 200, saleCents: null, shippingCents: null,
  });

  // 重新挂载后仍记住逐件视图，再切回按款分组
  await act(async () => { reactRoot.unmount(); });
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => { reactRoot.render(React.createElement(App)); });
  await settle(() => document.querySelectorAll('.products-table tbody tr[data-product-id]').length === 5, '记忆逐件视图');
  await click(button('按款分组'));
  assert.equal(dom.window.localStorage.getItem('product-ledger:products-view-mode'), 'grouped');
  assert.equal(groupRows().length, 3);
  const ky1After = document.querySelector('tr[data-group-key="sku:ANTA-KY1"] .group-cost-cell');
  assert.match(ky1After.textContent, /库存净 · 返利 7\.00/, '混售组库存净成本副文案应仅计未售返利');

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({
    defaultGrouped: true,
    noBrandFilterOrStatusSegmented: true,
    allUnifiedAsParentRows: true,
    soldOutSinksBelowDivider: true,
    unsoldBeforeSoldInGroup: true,
    batchGroupAndUnsoldSelect: true,
    viewModePersisted: true,
  }, null, 2));
  console.log('按款分组纯 DOM 集成验证全部通过：默认分组、统一父行、售罄沉底、组内未售优先、尺码/区间汇总、录同款、批量整组/选未售与视图记忆。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close();
  globalThis.fetch = originalFetch;
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  ledger.close();
  stopBuildService();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
