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

const daysAgo = days => {
  const today = shanghaiDateOf();
  return new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
};
const todayText = shanghaiDateOf();
const d40 = daysAgo(40);
const d35 = daysAgo(35);
const d50 = daysAgo(50);
const d10 = daysAgo(10);

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-ux-'));
const outputDir = path.join(rootDir, 'test-results', 'ux-optimizations-dom');
fs.mkdirSync(outputDir, { recursive: true });

const ledger = createApp({ dataDir, seedPath: null });
ledger.store.createYear(2027);
// Create 2026 records first so 2027 records have global DB IDs starting at 3, verifying per-year sequential numbering.
ledger.store.create({ ledgerYear: 2026, brand: '旧年品牌', style: '2026款A', sku: 'OLD26A', size: '40', purchaseCents: 20000, rebateCents: 0, saleCents: 25000, shippingCents: 0, status: 'sold' });
ledger.store.create({ ledgerYear: 2026, brand: '旧年品牌', style: '2026款B', sku: 'OLD26B', size: '41', purchaseCents: 22000, rebateCents: 0, saleCents: 26000, shippingCents: 0, status: 'sold' });
const p1 = ledger.store.create({ ledgerYear: 2027, addedDate: d40, brand: '耐克', style: 'AF1', sku: 'CW2288', size: '42.5', purchaseCents: 50000, rebateCents: null, saleCents: 60000, shippingCents: 1000, status: 'unsold' });
const p2 = ledger.store.create({ ledgerYear: 2027, addedDate: d50, brand: '安踏', style: '欧文1', sku: 'ANTA01', size: '44', purchaseCents: 40000, rebateCents: 0, saleCents: 56000, shippingCents: 0, status: 'sold', salePlatform: 'dewu' }); // profit 16000, rate 40%
const p3 = ledger.store.create({ ledgerYear: 2027, addedDate: d10, brand: '李宁', style: '韦德10', sku: 'LN10', size: '43', purchaseCents: 100000, rebateCents: 0, saleCents: 110000, shippingCents: 0, status: 'sold', salePlatform: 'xianyu' }); // profit 10000, rate 10%
const p4 = ledger.store.create({ ledgerYear: 2027, addedDate: d35, brand: '安踏', style: '狂潮5', sku: 'ANTA05', size: '41', purchaseCents: 30000, rebateCents: null, saleCents: null, shippingCents: null, status: 'unsold' });

const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/products`, pretendToBeVisual: true });
dom.window.localStorage.setItem('product-ledger:products-view-mode', 'flat');
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'SVGElement', 'localStorage']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => originalFetch(new URL(url, base), options);

let reactRoot;
const input = label => document.querySelector(`[aria-label="${label}"]`);
const dialog = () => document.querySelector('[role="dialog"]');
const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === name);
const row = id => document.querySelector(`tr[data-product-id="${id}"]`);
const rowIds = () => [...document.querySelectorAll('.products-table tbody tr')].map(el => Number(el.dataset.productId));
const rowDisplayNumbers = () => [...document.querySelectorAll('.products-table tbody tr .id-cell')].map(el => Number(el.textContent.trim()));
async function settle(check, name = '界面更新') {
  const deadline = Date.now() + 6000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`DOM 验证等待超时：${name}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
async function click(element, init) {
  assert.ok(element, '操作控件存在');
  await act(async () => {
    if (init) element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    else element.click();
  });
}
async function setInput(label, value) {
  const element = input(label);
  assert.ok(element, `输入控件存在：${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}
async function choose(label, value) {
  await act(async () => {
    const element = input(label);
    element.value = value;
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}

try {
  await build({
    entryPoints: [path.join(rootDir, 'src', 'App.tsx')],
    outfile: path.join(outputDir, 'App.mjs'),
    bundle: true, platform: 'node', format: 'esm', jsx: 'automatic',
    external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react'],
    logLevel: 'silent',
    plugins: [{
      name: 'dom-charts',
      setup(context) {
        context.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'dom-charts' }));
        context.onLoad({ filter: /.*/, namespace: 'dom-charts' }, () => ({ contents: 'export const use=()=>{}; export const init=()=>({setOption(){},resize(){},dispose(){}}); export const BarChart={},LineChart={},PieChart={},GraphicComponent={},GridComponent={},TooltipComponent={},MarkLineComponent={},CanvasRenderer={};', loader: 'js' }));
      },
    }],
  });
  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));

  // 1. Automatically defaults to latest year (2027) and numbers from 1 (not global DB ID 3..6)
  await settle(() => input('账单年份')?.value === '2027' && row(p1.id) && !document.querySelector('.table-count .spin'), '默认加载最新年份2027');
  assert.equal(document.querySelector('input[type="checkbox"]'), null, '普通模式依然无复选框');
  assert.equal(window.localStorage.getItem('product-ledger:selected-year'), '2027');
  assert.deepEqual(rowDisplayNumbers(), [1, 2, 3, 4], '2027年按当年录入顺序从1编号而非全局ID');
  const productHeaders = [...document.querySelectorAll('.products-table th')].map(el => el.textContent.trim());
  assert.equal(productHeaders[0], '添加时间', '添加时间列应位于最左侧（序号左边）');
  assert.equal(productHeaders[1], '序号');
  assert.equal(row(p1.id).querySelector('.added-date-main')?.textContent, d40);
  assert.equal(row(p1.id).querySelector('.backlog-tag')?.textContent, '积压 40 天', '40 > 35 应标为积压');
  assert.equal(row(p4.id).querySelector('.backlog-tag'), null, '严格大于：满 35 天当天还不算积压');
  assert.equal(row(p4.id).querySelector('.age-hint')?.textContent, '在库 35 天');
  assert.equal(row(p2.id).querySelector('.backlog-tag'), null, '已出售商品即使添加超 35 天也不标积压');
  assert.equal(row(p2.id).querySelector('.age-hint'), null, '已出售商品不显示在库天数');

  // 1b. Dashboard conditional backlog alert jumps directly to filtered backlog products + editable threshold
  await click(document.querySelector('nav a[href="/dashboard"]'));
  await settle(() => document.querySelector('h1')?.textContent === '年度概览' && document.querySelector('.dashboard-backlog-alert'), '年度概览显示积压轻提示');
  assert.match(document.querySelector('.dashboard-backlog-alert').textContent, /1 件未售商品在库超过 35 天.*500\.00/);
  await click(button('查看积压商品'));
  await settle(() => document.querySelector('h1')?.textContent === '商品明细' && input('仅看积压商品')?.getAttribute('aria-pressed') === 'true', '点击提示跳转并自动筛出积压货');
  assert.deepEqual(rowIds(), [p1.id], '仅看积压默认筛出 >35 天的 p1');
  await click(button('超过 35 天 · 修改天数'));
  assert.equal(dialog().querySelector('h2').textContent, '积压提醒设置');
  assert.equal(input('账单年份').disabled, true, '打开提醒设置时锁定年份切换');
  await setInput('积压提醒天数', '20');
  await click(button('保存设置', dialog()));
  await settle(() => !dialog() && rowIds().length === 2, '改阈值为 20 天后 p4（35天）也进入积压');
  assert.deepEqual(rowIds(), [p1.id, p4.id], '按添加时间从早到晚排列：40天在前、35天在后');
  assert.equal(ledger.store.getSettings().backlogDays, 20);
  await click(button('超过 20 天 · 修改天数'));
  await click(button('35 天', dialog()));
  await click(button('保存设置', dialog()));
  await settle(() => !dialog() && rowIds().length === 1, '恢复 35 天阈值');
  await click(button('清空筛选'));
  await choose('排序方式', 'oldest');

  // 2. Search matches size, shows filtered summary bar, and keeps fixed yearly numbers
  await setInput('搜索商品', '42.5');
  assert.deepEqual(rowIds(), [p1.id], '支持按尺码搜索');
  assert.deepEqual(rowDisplayNumbers(), [1]);
  assert.match(document.querySelector('.filter-summary-bar').textContent, /1 件.*库存净成本.*500\.00/);
  await setInput('搜索商品', '安踏');
  assert.deepEqual(rowIds(), [p2.id, p4.id]);
  assert.deepEqual(rowDisplayNumbers(), [2, 4], '搜索时保留当年固定序号');
  assert.match(document.querySelector('.filter-summary-bar').textContent, /2 件.*已售 1 · 未售 1.*已售净成本.*400\.00.*已售总额.*560\.00.*已售利润.*160\.00.*加权 ROI.*40\.00%.*库存净成本.*300\.00/);
  assert.equal(row(p2.id).querySelector('.profit-main').textContent, '+160.00');
  assert.equal(row(p2.id).querySelector('.profit-roi').textContent, '+40.00%');
  assert.equal(row(p2.id).querySelector('.platform-tag.dewu')?.textContent, '得物');
  assert.equal(row(p4.id).querySelector('.platform-tag'), null, '未售商品不显示平台标签');
  await click(button('清空筛选'));
  assert.equal(document.querySelector('.filter-summary-bar'), null);

  // 2b. Sales platform filter + per-platform sales summary
  await choose('筛选销售平台', 'xianyu');
  assert.deepEqual(rowIds(), [p3.id], '按闲鱼筛选仅显示闲鱼已售商品');
  assert.equal(row(p3.id).querySelector('.platform-tag.xianyu')?.textContent, '闲鱼');
  assert.match(document.querySelector('.filter-summary-bar').textContent, /1 件.*已售 1 · 未售 0.*已售总额.*1,100\.00.*已售利润.*100\.00/);
  await choose('筛选销售平台', 'dewu');
  assert.deepEqual(rowIds(), [p2.id], '按得物筛选仅显示得物已售商品');
  assert.match(document.querySelector('.filter-summary-bar').textContent, /1 件.*已售总额.*560\.00.*已售利润.*160\.00/);
  await click(button('清空筛选'));
  assert.equal(rowIds().length, 4);

  // 2c. Extra Ledger sold-only income product linking (and hidden for unexpected loss)
  await click(document.querySelector('nav a[href="/extra-ledger"]'));
  await settle(() => document.querySelector('h1')?.textContent === '额外收支' && !document.querySelector('.table-count .spin'), '进入额外收支页');
  await click(button('新增收支'));
  const linkedSelect = dialog().querySelector('select[aria-label="关联商品"]');
  assert.ok(linkedSelect, '额外收入应显示关联商品下拉框');
  const linkedOptionValues = [...linkedSelect.options].map(opt => opt.value).filter(Boolean);
  assert.deepEqual(linkedOptionValues, [String(p2.id), String(p3.id)], '关联商品仅列出已出售商品（不含未售 p1/p4）');
  assert.match(linkedSelect.options[1].textContent, /#2.*欧文1.*得物/);
  assert.match(linkedSelect.options[2].textContent, /#3.*韦德10.*闲鱼/);
  const lossOption = [...dialog().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes('意外损失'));
  await click(lossOption);
  assert.equal(dialog().querySelector('select[aria-label="关联商品"]'), null, '切到意外损失后完全隐藏关联商品下拉框');
  await click(button('取消', dialog()));
  await click(document.querySelector('nav a[href="/products"]'));
  await settle(() => row(p1.id) && !document.querySelector('.table-count .spin'), '返回商品明细页');

  // 3. Redundant missing-amount filter toggle has been removed
  assert.equal(input('仅看金额待补'), null, '已移除冗余的仅看金额待补筛选按钮');

  // 4. Sort by profit rate while preserving fixed yearly numbers
  await choose('排序方式', 'rate-desc');
  assert.deepEqual(rowIds(), [p2.id, p3.id, p1.id, p4.id], '利润率从高到低：40% > 10% > 无利润率');
  assert.deepEqual(rowDisplayNumbers(), [2, 3, 1, 4], '排序切换时仍保留当年固定序号');
  await choose('排序方式', 'rate-asc');
  assert.deepEqual(rowIds(), [p3.id, p2.id, p1.id, p4.id], '利润率从低到高：10% < 40% < 无利润率');
  await choose('排序方式', 'oldest');

  // 5. Minimalist Copy Same Model + Save & Continue (only brand/style/sku, focus size, amounts empty)
  await click(input(`复制同款商品 ${p2.id}`));
  assert.equal(dialog().querySelector('h2').textContent, '复制同款商品');
  assert.match(dialog().textContent, /已带入 #2 的品牌、款式和货号/);
  assert.equal(input('品牌').value, '安踏');
  assert.equal(input('款式').value, '欧文1');
  assert.equal(input('货号').value, 'ANTA01');
  assert.equal(input('添加时间').value, todayText, '复制同款默认使用今天日期，不沿用旧商品老日期');
  assert.equal(input('尺码').value, '', '复制同款不带入尺码');
  assert.equal(input('进价').value, '', '复制同款不带入进价');
  assert.equal(input('返利').value, '', '复制同款不带入返利');
  assert.equal(input('售价').value, '', '复制同款不带入售价');
  assert.equal(input('运费').value, '', '复制同款不带入运费');
  assert.equal(document.activeElement?.getAttribute('aria-label'), '尺码', '打开复制同款弹窗自动聚焦尺码输入框');
  await setInput('添加时间', d10);
  await setInput('尺码', '45');
  await setInput('进价', '420.00');
  await setInput('售价', '580.00');
  await click(button('保存并继续同款', dialog()));
  await settle(() => ledger.store.list(2027).length === 5 && input('尺码')?.value === '', '保存并继续保留弹窗且清空尺码与金额');
  assert.equal(input('添加时间').value, d10, '保存并继续同款保留刚填写的补录日期');
  assert.equal(input('品牌').value, '安踏');
  assert.equal(input('款式').value, '欧文1');
  assert.equal(input('货号').value, 'ANTA01');
  assert.equal(input('进价').value, '', '继续同款清空进价');
  assert.equal(input('返利').value, '', '继续同款清空返利');
  assert.equal(input('售价').value, '', '继续同款清空售价');
  assert.equal(input('运费').value, '', '继续同款清空运费');
  await setInput('尺码', '46');
  await setInput('进价', '450.00');
  await click(button('保存商品', dialog()));
  await settle(() => !dialog() && ledger.store.list(2027).length === 6 && !document.querySelector('.table-count .spin'), '连续录入第二双完成');
  const copies = ledger.store.list(2027).filter(p => p.sku === 'ANTA01' && p.id !== p2.id);
  assert.deepEqual(copies.map(p => [p.size, p.purchaseCents, p.saleCents, p.status]), [['45', 42000, 58000, 'unsold'], ['46', 45000, null, 'unsold']]);
  assert.deepEqual(rowDisplayNumbers(), [1, 2, 3, 4, 5, 6], '连续新增后本年序号紧跟连续递增');

  // 6. Batch mode: Shift range-select + Batch Rebate
  await click(button('批量操作'));
  await click(row(p1.id));
  assert.equal(document.querySelector('.batch-selection-bar strong').textContent, '1');
  await click(row(p4.id), { shiftKey: true });
  assert.equal(document.querySelector('.batch-selection-bar strong').textContent, '4', 'Shift连选1到4行');
  await click(button('批量填写返利'));
  assert.equal(dialog().querySelector('h2').textContent, '批量填写返利');
  assert.match(dialog().textContent, /空白返利 2 件 · 已有返利 2 件/);
  await setInput('每件返利', '12.50');
  await click(button('确认填写', dialog()));
  await settle(() => !dialog() && document.querySelector('.batch-selection-bar strong')?.textContent === '0', '批量填写返利完成');
  assert.equal(ledger.store.get(p1.id, 2027).rebateCents, 1250);
  assert.equal(ledger.store.get(p4.id, 2027).rebateCents, 1250);
  assert.equal(ledger.store.get(p2.id, 2027).rebateCents, 0, '只填空白模式不覆盖已有0元返利');
  assert.match(row(p1.id).querySelector('.net-cost-hint')?.textContent || '', /净 487\.50/, '有返利时进价下显示净成本小字');

  // 6b. Batch Sale Price (empty-only)
  await click(row(p1.id));
  await click(row(p4.id));
  await click(button('批量填写售价'));
  assert.equal(dialog().querySelector('h2').textContent, '批量填写售价');
  assert.match(dialog().textContent, /空白售价 1 件 · 已有售价 1 件/);
  await setInput('每件售价', '388.00');
  await click(button('确认填写', dialog()));
  await settle(() => !dialog() && document.querySelector('.batch-selection-bar strong')?.textContent === '0', '批量填写售价完成');
  assert.equal(ledger.store.get(p4.id, 2027).saleCents, 38800);
  assert.equal(ledger.store.get(p1.id, 2027).saleCents, 60000, '只填空白模式不覆盖已有售价');
  assert.match(document.querySelector('.table-footer').textContent, /共 6 件.*已售利润.*库存净成本/, '底部常驻汇总条可见');

  // 7. Inspection return workflow: only unsold rows show button; keep clears sale/shipping; refund removes product without double-counting rebate
  await click(button('退出批量操作'));
  assert.equal(row(p2.id).querySelector(`[aria-label="查验退回商品 ${p2.id}"]`), null, '已出售商品不显示查验退回按钮');
  assert.ok(row(p1.id).querySelector(`[aria-label="查验退回商品 ${p1.id}"]`), '未出售商品显示查验退回按钮');
  await click(input(`查验退回商品 ${p1.id}`));
  assert.equal(dialog().querySelector('h2').textContent, '查验退回处理');
  assert.equal(input('账单年份').disabled, true, '打开退回弹窗时锁定年份切换');
  assert.equal(input('寄出运费').value, '10.00', '自动带入商品已填寄出运费');
  await setInput('退回日期', '2027-05-01');
  await setInput('退回运费', '15.00');
  await setInput('退回备注', '鞋盒压损');
  assert.match(dialog().querySelector('.profit-preview').textContent, /-¥ 25\.00/);
  await click(button('确认退回手里', dialog()));
  await settle(() => !dialog() && ledger.store.listEntries('loss', 2027).length === 1 && !document.querySelector('.table-count .spin'), '退回手里完成');
  const p1After = ledger.store.get(p1.id, 2027);
  assert.equal(p1After.status, 'unsold');
  assert.equal(p1After.addedDate, d40, '查验退回手里保留原添加时间不重置');
  assert.equal(p1After.purchaseCents, 50000);
  assert.equal(p1After.rebateCents, 1250, '退回手里保留进货返利');
  assert.equal(p1After.saleCents, null, '退回手里清空预填售价');
  assert.equal(p1After.shippingCents, null, '退回手里清空预填运费');
  assert.equal(ledger.store.listEntries('loss', 2027)[0].amountCents, 2500);

  // Return to original channel (refund): removes p4 directly and records shipping loss only (rebate not double-counted)
  await click(input(`查验退回商品 ${p4.id}`));
  const refundRadio = [...dialog().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes('退回原渠道'));
  await click(refundRadio);
  assert.match(dialog().textContent, /不会重复扣减返利/);
  await setInput('退回日期', '2027-05-02');
  await setInput('寄出运费', '8.00');
  await setInput('退回运费', '12.00');
  await click(button('确认退回并移除', dialog()));
  await settle(() => !dialog() && !row(p4.id) && ledger.store.listEntries('loss', 2027).length === 2, '退回原渠道移除完成');
  const refundLoss = ledger.store.listEntries('loss', 2027)[1];
  assert.equal(refundLoss.amountCents, 2000, '仅记寄出+退回运费 20 元，不重复扣减返利');
  assert.match(refundLoss.note, /原进价 ¥300\.00、返利 ¥12\.50已退回冲销/);
  const summary2027 = ledger.store.summary(2027);
  assert.equal(summary2027.metrics.unexpectedLoss.cents, 4500);
  assert.equal(summary2027.metrics.netCashflow.cents, summary2027.metrics.totalProfit.cents - summary2027.metrics.inventory.cents);

  // 8. Multi-size batch create in ProductForm + Batch Purchase Price (empty-only & overwrite)
  await click(button('新增商品'));
  assert.equal(dialog().querySelector('h2').textContent, '新增商品');
  await setInput('品牌', '耐克');
  await setInput('款式', 'AJ1批量款');
  await setInput('货号', 'AJ1-BATCH');
  await setInput('尺码', '42');
  await setInput('数量', '2');
  await click(button('添加尺码', dialog()));
  await setInput('尺码 2', '43');
  await setInput('数量 2', '3');
  await setInput('返利', '10.00');
  assert.match(dialog().querySelector('.size-qty-summary')?.textContent || '', /将新增 5 件独立商品（2 组尺码）/);
  await click(button('批量新增 5 件', dialog()));
  await settle(() => !dialog() && ledger.store.list(2027).filter(p => p.sku === 'AJ1-BATCH').length === 5 && !document.querySelector('.table-count .spin'), '多尺码批量新增 5 件完成');
  const batchItems = ledger.store.list(2027).filter(p => p.sku === 'AJ1-BATCH');
  assert.deepEqual(batchItems.map(p => [p.size, p.purchaseCents, p.rebateCents, p.status]), [
    ['42', null, 1000, 'unsold'],
    ['42', null, 1000, 'unsold'],
    ['43', null, 1000, 'unsold'],
    ['43', null, 1000, 'unsold'],
    ['43', null, 1000, 'unsold'],
  ]);

  // Fill purchase price in batch for those 5 blank-purchase items + 1 already-filled item (p2)
  await click(button('批量操作'));
  await click(row(p2.id));
  for (const item of batchItems) await click(row(item.id));
  await click(button('批量填写进价'));
  assert.equal(dialog().querySelector('h2').textContent, '批量填写进价');
  assert.match(dialog().textContent, /空白进价 5 件 · 已有进价 1 件/);
  await setInput('每件进价', '350.00');
  await click(button('确认填写', dialog()));
  await settle(() => !dialog() && document.querySelector('.batch-selection-bar strong')?.textContent === '0', '批量填写进价完成');
  for (const item of batchItems) assert.equal(ledger.store.get(item.id, 2027).purchaseCents, 35000);
  assert.equal(ledger.store.get(p2.id, 2027).purchaseCents, 40000, '只填空白模式不覆盖已有进价');
  await click(button('退出批量操作'));

  // 9. Remember selected year across unmount/remount, and adding to 2026 gets yearly #3 (not jumping past 2027 IDs)
  await choose('账单年份', '2026');
  await settle(() => input('账单年份')?.value === '2026' && document.querySelector('.products-table tbody')?.textContent.includes('2026款A'), '切到2026年');
  assert.deepEqual(rowDisplayNumbers(), [1, 2]);
  await click(button('新增商品'));
  await setInput('品牌', '旧年品牌'); await setInput('款式', '2026新增不跳号');
  await click(button('保存商品', dialog()));
  await settle(() => !dialog() && ledger.store.list(2026).length === 3 && !document.querySelector('.table-count .spin'), '2026新增完成');
  assert.deepEqual(rowDisplayNumbers(), [1, 2, 3], '跨年已有后续全局ID时，2026新增仍顺延为3不跳号');
  assert.equal(window.localStorage.getItem('product-ledger:selected-year'), '2026');
  await act(async () => reactRoot.unmount());
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => input('账单年份')?.value === '2026' && document.querySelector('.products-table tbody')?.textContent.includes('2026款A'), '重新打开记住上次年份2026');

  console.log('高频体验优化纯 DOM 集成验证通过：默认最新/记忆年份、尺码搜索、筛选动态汇总、利润率排序、多尺码批量录入、复制新增与连续录入同款、Shift连选、批量填写进价/返利/售价。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close();
  globalThis.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve));
  ledger.close();
  stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-ux-')) throw new Error('测试清理路径不正确');
  fs.rmSync(resolved, { recursive: true, force: true });
}
