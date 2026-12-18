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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-purchases-'));
const outputDir = path.join(rootDir, 'test-results', 'purchase-stats-dom');
fs.mkdirSync(outputDir, { recursive: true });

const today = shanghaiDateOf();
const currentYear = Number(today.slice(0, 4));
const prevYear = currentYear - 1;
const minusDays = n => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const dayMinus2 = minusDays(2);
const dayMinus6 = minusDays(6);
const dayMinus15 = minusDays(15);

const ledger = createApp({ dataDir, seedPath: null });
if (!ledger.store.listYears().includes(currentYear)) ledger.store.createYear(currentYear);
if (!ledger.store.listYears().includes(prevYear)) ledger.store.createYear(prevYear);

const p1 = ledger.store.create({
  ledgerYear: currentYear, addedDate: dayMinus15, brand: '安踏', style: '欧文一代', sku: 'ANTA-1', size: '44',
  purchaseCents: 30_000, rebateCents: 1_000, saleCents: 39_000, shippingCents: 220,
});
ledger.store.changeStatus(p1.id, { status: 'sold', expectedStatus: 'unsold', ledgerYear: currentYear, salePlatform: 'dewu' });
ledger.store.create({
  ledgerYear: currentYear, addedDate: dayMinus2, brand: '耐克', style: 'Dunk', sku: 'NK-2', size: '43',
  purchaseCents: 50_000, rebateCents: 2_500, saleCents: null, shippingCents: null,
});
ledger.store.create({
  ledgerYear: currentYear, addedDate: today, brand: '李宁', style: '驭帅', sku: 'LN-3', size: '42',
  purchaseCents: 20_000, rebateCents: null, saleCents: null, shippingCents: null,
});
ledger.store.create({
  ledgerYear: prevYear, addedDate: `${prevYear}-08-18`, brand: '旧年品牌', style: '历史款', sku: 'OLD-1', size: '41',
  purchaseCents: 42_000, rebateCents: 2_000, saleCents: null, shippingCents: null,
});

const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/dashboard`, pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'SVGElement']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.__capturedCharts = [];

const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => originalFetch(new URL(url, base), options);

let reactRoot;
async function settle(check, label = '界面更新') {
  const deadline = Date.now() + 6000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`DOM 验证等待超时：${label}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
async function click(element, label = '控件') {
  assert.ok(element, `操作控件应存在：${label}`);
  await act(async () => element.click());
}
async function setInput(ariaLabel, value) {
  const element = document.querySelector(`[aria-label="${ariaLabel}"]`);
  assert.ok(element, `输入控件应存在：${ariaLabel}`);
  const prototype = element.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}
const cardValue = label => document.querySelector(`article[aria-label="${label}"] .metric-value`)?.textContent.replace(/[¥\s]/g, '');
const buttonText = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === name);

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
      name: 'capture-charts',
      setup(context) {
        context.onResolve({ filter: /^echarts\// }, args => ({ path: args.path, namespace: 'capture-charts' }));
        context.onLoad({ filter: /.*/, namespace: 'capture-charts' }, () => ({
          contents: `
            export const use = () => {};
            export const init = () => {
              const record = { option: null, handlers: {} };
              globalThis.__capturedCharts.push(record);
              return {
                setOption(opt) { record.option = opt; },
                on(event, fn) { record.handlers[event] = fn; },
                resize() {},
                dispose() {},
              };
            };
            export const BarChart = {}, LineChart = {}, PieChart = {}, GraphicComponent = {}, GridComponent = {}, TooltipComponent = {}, MarkLineComponent = {}, CanvasRenderer = {};
          `,
          loader: 'js',
        }));
      },
    }],
  });

  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => document.querySelector('h1')?.textContent === '年度概览', '年度概览加载');

  // 1. 验证侧边栏顺序与分隔线位置
  const navLabels = [...document.querySelectorAll('nav[aria-label="主导航"] a')].map(el => el.textContent.trim());
  assert.deepEqual(navLabels, ['年度概览', '商品明细', '额外收支', '进货统计', '账单总览']);
  const divider = document.querySelector('nav[aria-label="主导航"] .nav-divider');
  assert.equal(divider?.previousElementSibling?.getAttribute('href'), '/purchases');
  assert.equal(divider?.nextElementSibling?.getAttribute('href'), '/overview');

  // 2. 点击进入进货统计：当年默认打开“近 7 天”
  await click(document.querySelector('nav a[href="/purchases"]'), '进货统计导航');
  await settle(() => document.querySelector('h1')?.textContent === '进货统计', '进货统计页面');
  assert.equal(window.location.pathname, '/purchases');
  assert.equal(document.querySelector('nav [aria-current="page"]')?.textContent.trim(), '进货统计');
  assert.equal(document.querySelector('[aria-label="开始日期"]').value, dayMinus6, '当年默认近 7 天开始日期');
  assert.equal(document.querySelector('[aria-label="结束日期"]').value, today, '当年默认近 7 天结束日期');
  assert.equal(buttonText('近 7 天')?.getAttribute('aria-pressed'), 'true');
  assert.equal(buttonText('恢复近 7 天'), undefined, '默认态不显示多余的恢复按钮');
  assert.equal(cardValue('阶段净成本'), '675.00');
  assert.equal(cardValue('原进价合计'), '700.00');
  assert.equal(cardValue('进货件数'), '2件');
  assert.equal(document.querySelectorAll('tr.purchase-day-row').length, 2);

  // 3. 紧凑图表宽度 & 柱顶标签 & 字号 & 柱状图/折线图切换（boundaryGap 保持 true 防首尾重合）
  const latestChart = () => globalThis.__capturedCharts.at(-1);
  assert.equal(document.querySelector('.purchase-chart-stage')?.style.maxWidth, '600px', '少日期时图表应紧凑收窄');
  assert.equal(latestChart().option.series[0].type, 'bar');
  assert.equal(latestChart().option.series[0].name, '净成本');
  assert.equal(latestChart().option.series[0].label.show, true, '日期 ≤ 10 天时显示精简金额标签');
  assert.equal(latestChart().option.xAxis.boundaryGap, true);
  assert.ok(latestChart().option.series[0].label.fontSize >= 13, '柱顶金额标签字号应清晰可读');
  assert.ok(latestChart().option.xAxis.axisLabel.fontSize >= 13, 'X 轴日期字号应清晰可读');
  assert.ok(latestChart().option.yAxis.axisLabel.fontSize >= 13, 'Y 轴刻度字号应清晰可读');
  assert.ok(latestChart().option.series[0].markLine.label.fontSize >= 13, '均线标签字号应清晰可读');

  await click(buttonText('折线图'), '切换折线图');
  assert.equal(latestChart().option.series[0].type, 'line');
  assert.equal(latestChart().option.xAxis.boundaryGap, true, '折线图也应保留两端留白，避免首点与 Y 轴刻度重合');
  assert.equal(latestChart().option.series[0].label.show, true);
  await click(buttonText('柱状图'), '切回柱状图');
  assert.equal(latestChart().option.series[0].type, 'bar');

  // 4. 开启“包含无进货日期”：图表保持 7 天连续，表格折叠连续空日期（4 天连续空日折叠为 1 组，1 天孤立空日保持单行）
  await click(document.querySelector('[aria-label="包含无进货日期"]'), '包含无进货日期');
  assert.equal(latestChart().option.xAxis.data.length, 7, '图表应保留完整 7 天连续日期');
  const emptyGroups = document.querySelectorAll('tr.purchase-empty-group-row');
  assert.equal(emptyGroups.length, 1, '连续 4 天无进货应折叠为 1 行');
  assert.match(emptyGroups[0].textContent, /连续 4 天无进货/);
  assert.equal(document.querySelectorAll('tr.purchase-day-row.is-empty-day').length, 1, '仅孤立 1 天无进货直接显示');

  // 展开空日期组后显示逐日空行
  await click(emptyGroups[0], '展开空日期组');
  assert.equal(document.querySelectorAll('tr.purchase-day-row.is-empty-day').length, 5, '展开后共 5 个空日期行');
  await click(document.querySelector('tr.purchase-empty-group-row'), '收起空日期组');
  assert.equal(document.querySelectorAll('tr.purchase-day-row.is-empty-day').length, 1);

  // 5. 切到“全部”验证全量汇总与待补提示、口径切换
  await click(buttonText('全部'), '全部');
  assert.ok(buttonText('恢复近 7 天'), '非默认态应显示恢复近 7 天');
  assert.equal(cardValue('阶段净成本'), '965.00');
  assert.equal(cardValue('原进价合计'), '1,000.00');
  assert.equal(cardValue('返利合计'), '35.00');
  assert.equal(cardValue('进货件数'), '3件');
  assert.match(document.querySelector('article[aria-label="阶段净成本"]').textContent, /1 件未售返利待补/);
  assert.equal(latestChart().option.xAxis.data.length, 16, '15 天前至今天共 16 天');
  assert.equal(latestChart().option.series[0].label.show, false, '超过 10 天时自动隐藏柱顶标签避免拥挤');

  await click(document.querySelector('[aria-label="包含无进货日期"]'), '关闭包含无进货日期');
  await click(buttonText('原进价'), '原进价切换');
  assert.equal(latestChart().option.series[0].name, '原进价');
  assert.deepEqual(latestChart().option.series[0].data.map(d => d.value), [300, 500, 200]);
  assert.match(document.querySelector('.purchase-daily-table thead').textContent, /占阶段（原进价）/);
  await click(buttonText('净成本'), '切回净成本');
  assert.deepEqual(latestChart().option.series[0].data.map(d => d.value), [290, 475, 200]);

  // 6. 点击柱条展开对应日期商品明细
  await act(async () => {
    latestChart().handlers.click({ componentType: 'series', name: dayMinus2 });
  });
  const detailRow = document.querySelector(`tr[data-purchase-detail="${dayMinus2}"]`);
  assert.ok(detailRow, '点击柱条应展开当天商品明细');
  assert.match(detailRow.textContent, /耐克/);
  assert.match(detailRow.textContent, /Dunk/);
  assert.match(detailRow.textContent, /475\.00/);

  // 7. 倒挂日期校验 & 对调日期
  await setInput('开始日期', today);
  await setInput('结束日期', dayMinus2);
  assert.ok(document.querySelector('.purchase-filter-alert.is-error'), '倒挂日期应提示错误');
  await click([...document.querySelectorAll('button')].find(el => el.textContent.includes('对调日期')), '对调日期');
  assert.equal(document.querySelector('[aria-label="开始日期"]').value, dayMinus2);
  assert.equal(document.querySelector('[aria-label="结束日期"]').value, today);
  assert.equal(document.querySelectorAll('tr.purchase-day-row').length, 2);

  // 8. 切换历史年份：默认“全部”并隔离统计
  await setInput('账单年份', String(prevYear));
  await settle(() => cardValue('阶段净成本') === '400.00', '切换历史年份');
  assert.equal(cardValue('原进价合计'), '420.00');
  assert.equal(cardValue('进货件数'), '1件');
  assert.equal(document.querySelector('[aria-label="开始日期"]').value, '', '历史年份默认全部');

  // 9. 切回当年：恢复默认近 7 天；切到全部后点“查看明细”跳转商品明细页
  await setInput('账单年份', String(currentYear));
  await settle(() => cardValue('阶段净成本') === '675.00', '切回当前年份恢复近 7 天');
  await click(buttonText('全部'), '查看全部以跳转 15 天前日期');
  await click(document.querySelector(`[aria-label="在商品明细中查看 ${dayMinus15}"]`), '查看明细跳转');
  await settle(() => document.querySelector('h1')?.textContent === '商品明细', '跳转商品明细');
  assert.equal(document.querySelector('[aria-label="搜索商品"]').value, dayMinus15);
  assert.equal(document.querySelectorAll('.products-table tbody tr').length, 1);
  assert.match(document.querySelector('.products-table tbody tr').textContent, /欧文一代/);

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({
    sidebarOrderAndDivider: true,
    defaultLast7CurrentYear: true,
    defaultAllHistoricalYear: true,
    compactChartStageAndLabels: true,
    barAndLineToggle: true,
    metricToggleNetAndPurchase: true,
    consecutiveEmptyDaysFoldedAndExpandable: true,
    barClickExpandDayDetails: true,
    invalidRangeSwapRecovery: true,
    jumpToProductsByDate: true,
  }, null, 2));
  console.log('进货统计 DOM 集成验证全部通过。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close();
  globalThis.fetch = originalFetch;
  delete globalThis.__capturedCharts;
  await new Promise(resolve => server.close(resolve));
  ledger.close();
  stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-purchases-')) {
    throw new Error('进货统计 UI 验证清理路径不正确');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}
