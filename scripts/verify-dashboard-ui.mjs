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
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-dashboard-ui-'));
const resultFile = path.join(temporary, 'result.json');
const configurationFile = path.join(temporary, 'config.json');
const harnessFile = path.join(temporary, 'harness.cjs');
fs.writeFileSync(configurationFile, JSON.stringify({ appRoot, temporary, resultFile }), 'utf8');

// DOM, canvas dimensions and native controls are inspected without taking screenshots.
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
const result = { appRoot: config.appRoot, hiddenWindow: true, screenshotUsed: false, isolatedDatabase: true, scenarios: [] };
const timeout = setTimeout(() => { errors.push('Dashboard verification exceeded 115 seconds'); void finish(1); }, 115000);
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
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  result.origin = 'http://127.0.0.1:' + server.address().port;
  window = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  window.webContents.on('render-process-gone', (_event, details) => errors.push('Renderer exited: ' + details.reason));
  window.webContents.on('did-fail-load', (_event, code, description) => errors.push('Page failed to load: ' + code + ' ' + description));
  window.webContents.on('console-message', (_event, details, message) => {
    const level = typeof details === 'object' ? details.level : details;
    const content = typeof details === 'object' ? details.message : message;
    if (level === 'error' || level === 3) errors.push(content);
  });
  const execute = (fn, data) => window.webContents.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(data) + ')', true);
  await window.loadURL('about:blank');
  window.webContents.debugger.attach('1.3');
  const debugCommand = async (method, parameters) => {
    result.fontDebugStage = method;
    let timer;
    try { return await Promise.race([window.webContents.debugger.sendCommand(method, parameters), new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('CDP font command timed out: ' + method)), 6000); })]); }
    finally { clearTimeout(timer); }
  };
  await debugCommand('DOM.enable');
  await debugCommand('CSS.enable');
  await debugCommand('Page.enable');
  const fontCapture = await debugCommand('Page.addScriptToEvaluateOnNewDocument', { source: '(' + (() => {
    window.__ledgerCanvasFonts = [];
    const seen = new Set();
    for (const method of ['fillText', 'strokeText']) {
      const original = CanvasRenderingContext2D.prototype[method];
      CanvasRenderingContext2D.prototype[method] = function(text, ...args) {
        const record = { text: String(text), font: this.font };
        const key = record.font + '|' + record.text;
        if (!seen.has(key) && seen.size < 3000) { seen.add(key); window.__ledgerCanvasFonts.push(record); }
        return Reflect.apply(original, this, [text, ...args]);
      };
    }
  }).toString() + ')()' });
  const inspectFonts = async total => {
    assert.equal(await execute(() => document.querySelector('.dashboard-view h1')?.textContent.trim(), null), '年度概览', 'Chinese title glyph inspection should use the annual overview');
    const canvasSamples = await execute(async total => {
      const delay = () => new Promise(resolve => setTimeout(resolve, 25));
      const deadline = Date.now() + 4000;
      while (!(window.__ledgerCanvasFonts || []).some(item => item.text === '商品总数')) {
        if (Date.now() > deadline) throw new Error('Canvas did not draw its Chinese quantity label');
        await delay();
      }
      const calls = window.__ledgerCanvasFonts;
      const chinese = calls.find(item => item.text === '商品总数');
      const latin = calls.find(item => item.text === String(total));
      if (!latin) throw new Error('Canvas did not draw its total quantity');
      if (!/Microsoft YaHei/i.test(chinese.font) || !/Times New Roman/i.test(latin.font)) throw new Error('Unexpected actual canvas draw fonts: ' + JSON.stringify({ chinese, latin }));
      const container = document.createElement('div');
      container.id = 'ledger-font-probes';
      Object.assign(container.style, { position: 'absolute', left: '-9999px', top: '0', whiteSpace: 'pre', opacity: '0', pointerEvents: 'none' });
      for (const [id, text, font] of [['ledger-font-latin', 'Abc XYZ 0123456789', null], ['ledger-font-canvas-cn', chinese.text, chinese.font], ['ledger-font-canvas-latin', latin.text, latin.font]]) {
        const span = document.createElement('span'); span.id = id; span.textContent = text;
        if (font) span.style.font = font;
        container.appendChild(span);
      }
      document.body.appendChild(container);
      await document.fonts.ready;
      const chart = [...document.querySelectorAll('.chart')].find(element => element.getAttribute('aria-label')?.includes('商品总数'));
      const canvas = chart.querySelector('canvas');
      canvas.scrollIntoView({ block: 'center' });
      const box = canvas.getBoundingClientRect();
      const clientX = box.left + box.width / 2 + Math.min(box.width, box.height) * .365;
      const clientY = box.top + box.height / 2;
      canvas.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, bubbles: true, pointerType: 'mouse' }));
      let tooltip;
      const tooltipDeadline = Date.now() + 3000;
      while (!tooltip) {
        tooltip = [...chart.querySelectorAll('div')].find(element => getComputedStyle(element).position === 'absolute' && getComputedStyle(element).display !== 'none' && /(?:已出售|未出售).*件/.test(element.textContent));
        if (!tooltip && Date.now() > tooltipDeadline) throw new Error('The quantity chart tooltip did not appear for font inspection');
        if (!tooltip) await delay();
      }
      tooltip.id = 'ledger-font-tooltip';
      return { chinese, latin, tooltipText: tooltip.textContent, tooltipFont: getComputedStyle(tooltip).fontFamily };
    }, total);
    const documentNode = (await debugCommand('DOM.getDocument', { depth: 0 })).root.nodeId;
    const platformFonts = async selector => {
      const { nodeId } = await debugCommand('DOM.querySelector', { nodeId: documentNode, selector });
      assert.ok(nodeId, 'Font verification node should exist: ' + selector);
      const { fonts } = await debugCommand('CSS.getPlatformFontsForNode', { nodeId });
      const used = fonts.filter(font => font.glyphCount > 0);
      assert.ok(used.length, 'Actual platform glyph fonts should be available: ' + selector);
      return used.map(({ familyName, postScriptName, glyphCount }) => ({ familyName, postScriptName, glyphCount }));
    };
    const checks = [
      ['chineseTitle', '.dashboard-view h1', ['Microsoft YaHei']],
      ['chineseSidebar', '.sidebar .nav-link', ['Microsoft YaHei']],
      ['amountDigits', 'article[aria-label="总利润"] .metric-value > span:last-child', ['Times New Roman']],
      ['latinText', '#ledger-font-latin', ['Times New Roman']],
      ['mixedQuantity', '.dashboard-legend-item strong', ['Times New Roman', 'Microsoft YaHei']],
      ['canvasChinese', '#ledger-font-canvas-cn', ['Microsoft YaHei']],
      ['canvasDigits', '#ledger-font-canvas-latin', ['Times New Roman']],
      ['chartTooltip', '#ledger-font-tooltip', ['Times New Roman', 'Microsoft YaHei']],
    ];
    const actual = {};
    for (const [name, selector, expected] of checks) {
      actual[name] = await platformFonts(selector);
      const families = new Set(actual[name].map(font => font.familyName));
      for (const family of expected) assert.ok(families.has(family), name + ' should use actual ' + family + ' glyphs: ' + JSON.stringify(actual[name]));
      for (const family of families) assert.ok(expected.includes(family), name + ' should not fall back to unexpected glyph font ' + family);
    }
    await execute(() => { document.querySelector('#ledger-font-probes').remove(); }, null);
    await debugCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: fontCapture.identifier });
    window.webContents.debugger.detach();
    result.fontDebugStage = 'completed';
    return { actualPlatformGlyphFonts: actual, observedCanvasDrawCalls: canvasSamples, noScreenshots: true };
  };
  const base = { brand: '虚构验证品牌', style: '界面验证商品', sku: 'UI-DEMO', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'unsold' };
  const product = fields => ledger.store.create({ ...base, ...fields });
  const entry = (kind, cents) => ledger.store.createEntry(kind, { date: '2026-11-22', title: '虚构界面验证记录', amountCents: cents, note: '' });
  const clear = () => {
    for (const row of ledger.store.list()) ledger.store.delete(row.id);
    for (const kind of ['income', 'loss']) for (const row of ledger.store.listEntries(kind)) ledger.store.deleteEntry(kind, row.id);
  };
  const scenes = [
    { name: 'normal', populate() { product({ status: 'sold', shippingCents: 800 }); product({}); entry('income', 500); entry('loss', 200); } },
    { name: 'true-zero', populate() { product({ status: 'sold', saleCents: 10000 }); product({ purchaseCents: 0, rebateCents: 0, saleCents: 0, shippingCents: 0 }); } },
    { name: 'missing-amounts', populate() { product({ purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: null }); } },
    { name: 'negative-profit', populate() { product({ status: 'sold', saleCents: 9000, shippingCents: 1000 }); entry('income', 500); entry('loss', 1000); } },
    { name: 'zero-sales-with-shipping', populate() { product({ status: 'sold', saleCents: 0, shippingCents: 800 }); } },
    { name: 'shipping-exceeds-sales', populate() { product({ status: 'sold', saleCents: 100, shippingCents: 800 }); } },
    { name: 'extra-income-positive-net', populate() { entry('income', 10000); entry('loss', 2000); } },
    { name: 'large-extra-income', populate() { entry('income', 90_000_000_000); } },
    { name: 'aggregated-large', populate() { for (let i = 0; i < 30; i++) { entry('income', 90_000_000_000); product({ status: 'sold', saleCents: 100, shippingCents: 90_000_000_000 }); } } },
    { name: 'no-sold-products', populate() { product({}); } },
    { name: 'empty-ledger', populate() {} },
    { name: 'large-amounts', populate() { for (let i = 0; i < 3; i++) product({ status: 'sold', purchaseCents: 100, saleCents: 90_000_000_000, rebateCents: 90_000_000_000 }); } },
  ];
  const inspect = async ({ summary, scene, outer }) => {
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const wait = async condition => {
      const deadline = Date.now() + 7000;
      while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for dashboard in ' + scene); await delay(25); }
    };
    const check = (condition, message) => { if (!condition) throw new Error(scene + ' ' + outer.join('x') + ': ' + message); };
    await wait(() => document.querySelector('article[aria-label="总利润"] .metric-value'));
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await delay(160);
    const primary = ['总利润', '资金回报率', '库存净成本', '净现金流'];
    const secondary = ['销售总额', '已售净成本', '销售运费', '销售利润', '额外收入', '意外损失', '累计净投入', '累计净回款'];
    const labels = [...primary, ...secondary];
    const cards = labels.map(label => document.querySelector('article[aria-label="' + label + '"]'));
    check(cards.every(Boolean), 'All twelve required metrics should appear');
    const metricCards = [...document.querySelectorAll('article')].filter(card => card.querySelector('.metric-value'));
    check(metricCards.length === 12, 'Dashboard should retain four primary and eight detail metrics');
    const primaryParent = document.querySelector('.dashboard-primary-grid');
    check(primaryParent && cards.slice(0, 4).every(card => primaryParent.contains(card)) && primaryParent.querySelectorAll('article .metric-value').length === 4, 'The four primary metrics should retain their own group');
    const groupContainer = document.querySelector('.dashboard-detail-grid');
    check(groupContainer, 'The two detail panels should have their own container');
    const groupDefinitions = {
      '经营损益': ['销售总额', '已售净成本', '销售运费', '销售利润', '额外收入', '意外损失'],
      '库存与资金结构': ['累计净投入', '累计净回款'],
    };
    const groups = Object.entries(groupDefinitions).map(([label, members]) => {
      const group = groupContainer.querySelector('section[aria-label="' + label + '"]');
      check(group && group.querySelectorAll('article .metric-value').length === members.length, label + ' should contain its expected metrics');
      for (const member of members) check(group.contains(document.querySelector('article[aria-label="' + member + '"]')), member + ' should belong to ' + label);
      return group;
    });
    check(groupContainer.querySelectorAll('section[aria-label]').length === 2, 'The detail area should contain exactly two balanced panels');
    check(!document.querySelector('.count-strip'), 'The former top quantity strip should be absent');
    check(!document.querySelector('article[aria-label="商品总数"],article[aria-label="已出售数量"],article[aria-label="未出售数量"]'), 'Quantity should remain in the quantity chart rather than extra metric cards');
    const formatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const moneyMetrics = {
      '总利润': 'totalProfit', '销售利润': 'salesProfit', '销售总额': 'sales', '已售净成本': 'soldNetCost',
      '销售运费': 'shipping', '额外收入': 'extraIncome', '意外损失': 'unexpectedLoss',
      '库存净成本': 'inventory', '净现金流': 'netCashflow', '累计净投入': 'netPurchase', '累计净回款': 'netInflow',
    };
    for (const [label, key] of Object.entries(moneyMetrics)) {
      const card = document.querySelector('article[aria-label="' + label + '"]');
      const value = card.querySelector('.metric-value').textContent.replace(/[¥\s]/g, '');
      check(value === formatter.format(summary.metrics[key].cents / 100), label + ' should match the saved ledger, received ' + value);
      if (summary.metrics[key].missingCount) check(/已填|待补|未填|缺失/.test(card.textContent), label + ' should explain incomplete amounts');
    }
    const rateFormatter = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const salesRoiText = document.querySelector('article[aria-label="资金回报率"] .metric-value').textContent.trim();
    const expectedSalesRoi = summary.rates.salesRoi.value === null ? '—' : rateFormatter.format(summary.rates.salesRoi.value);
    check(salesRoiText === expectedSalesRoi, '资金回报率 should match weighted rate, expected ' + expectedSalesRoi + ', received ' + salesRoiText);
    const derived = {};
    for (const [name, key] of [['total-roi', 'totalRoi'], ['sales-margin', 'salesMargin']]) {
      const element = document.querySelector('[data-metric="' + name + '"]');
      check(element, name + ' should appear in primary cards');
      const expectedText = summary.rates[key].value === null ? '—' : rateFormatter.format(summary.rates[key].value);
      check(element.textContent.trim() === expectedText, name + ' should match weighted rate, expected ' + expectedText + ', received ' + element.textContent.trim());
      derived[name] = element.textContent.trim();
    }
    for (const [name, ratio] of [['sell-through-rate', summary.rates.sellThroughRate], ['inventory-ratio', summary.rates.inventoryCapitalRatio], ['shipping-ratio', summary.rates.shippingRatio]]) {
      const element = document.querySelector('[data-metric="' + name + '"]');
      check(element, name + ' should appear in its panel');
      const value = (element.querySelector('strong,[data-value]') || element).textContent.trim();
      if (ratio === null) check(value === '—', name + ' should be unavailable when amounts are missing or its denominator is zero, received ' + value);
      else {
        const numeric = value.replace(/,/g, '');
        const match = /^-?\d+(?:\.(\d+))?%$/.exec(numeric);
        check(match, name + ' should show a numeric percentage, received ' + value);
        const precision = match[1]?.length || 0;
        check(numeric === (ratio * 100).toFixed(precision) + '%', name + ' should match the ledger at its displayed precision, received ' + value);
      }
      derived[name] = value;
    }
    const netElement = document.querySelector('[data-metric="extra-net-impact"]');
    check(netElement, 'The net effect of extra income and unexpected loss should appear');
    const netValue = (netElement.querySelector('strong,[data-value]') || netElement).textContent.replace(/[¥\s]/g, '').replace(/^\+/, '');
    check(netValue === formatter.format((summary.metrics.extraIncome.cents - summary.metrics.unexpectedLoss.cents) / 100), 'Extra net impact should retain its real positive, negative or zero amount');
    derived['extra-net-impact'] = netValue;
    const quantityChart = [...document.querySelectorAll('.chart[role="img"]')].find(chart => /商品总数/.test(chart.getAttribute('aria-label') || ''));
    check(quantityChart, 'The quantity chart should have a readable total/sold/unsold description');
    const quantityText = quantityChart.getAttribute('aria-label');
    for (const [name, count] of [['商品总数', summary.counts.total], ['已出售', summary.counts.sold], ['未出售', summary.counts.unsold]]) check(new RegExp(name + '\\s*' + count + '(?:\\s|件|，|,|$)').test(quantityText), 'The quantity chart should state ' + name + ' ' + count);
    const charts = [...document.querySelectorAll('.chart')];
    check(charts.length === 1, 'The quantity donut chart should render without redundant amount charts');
    for (const chart of charts) {
      const box = chart.getBoundingClientRect();
      const canvas = chart.querySelector('canvas');
      check(box.width > 120 && box.height > 120 && canvas?.width > 0 && canvas?.height > 0, 'Charts should render into usable canvases');
      check(chart.scrollWidth <= chart.clientWidth + 2, 'A chart should not create horizontal overflow');
    }
    const sidebar = document.querySelector('.sidebar');
    check(getComputedStyle(sidebar).backgroundColor === 'rgb(255, 255, 255)', 'The existing sidebar should retain its white background');
    check(document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2, 'The dashboard should not horizontally overflow the window');
    const main = document.querySelector('main');
    const mainBox = main.getBoundingClientRect();
    const cardWidths = [];
    for (const group of groups) {
      const box = group.getBoundingClientRect();
      check(box.width > 0 && box.left >= mainBox.left - 2 && box.right <= Math.min(mainBox.right, innerWidth) + 2, group.getAttribute('aria-label') + ' panel should fit the content area');
      const heading = group.querySelector('.dashboard-group-heading');
      if (heading) {
        const headingItems = [...heading.children].map(element => element.getBoundingClientRect());
        for (const item of headingItems) check(item.left >= box.left - 2 && item.right <= box.right + 2, group.getAttribute('aria-label') + ' title or badge should stay inside its panel');
        for (let i = 0; i < headingItems.length; i++) for (let j = i + 1; j < headingItems.length; j++) {
          const a = headingItems[i], b = headingItems[j];
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          check(overlapX <= 2 || overlapY <= 2, group.getAttribute('aria-label') + ' title and badge should not overlap');
        }
      }
    }
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      cardWidths.push(Math.round(box.width));
      check(box.width > 0 && box.left >= mainBox.left - 2 && box.right <= Math.min(mainBox.right, innerWidth) + 2, card.getAttribute('aria-label') + ' metric should fit the content area');
      const value = card.querySelector('.metric-value');
      check(value.scrollWidth <= value.clientWidth + 2, card.getAttribute('aria-label') + ' value should not overflow its own box');
      const shippingDescription = card.querySelector('.dashboard-shipping-description');
      if (shippingDescription) {
        const descriptionBox = shippingDescription.getBoundingClientRect();
        const valueBox = value.getBoundingClientRect();
        const overlapX = Math.min(descriptionBox.right, valueBox.right) - Math.max(descriptionBox.left, valueBox.left);
        const overlapY = Math.min(descriptionBox.bottom, valueBox.bottom) - Math.max(descriptionBox.top, valueBox.top);
        check(overlapX <= 2 || overlapY <= 2, 'The shipping amount should not overlap its label or ratio');
        check(shippingDescription.scrollWidth <= shippingDescription.clientWidth + 2, 'The shipping description and ratio should not overflow into its amount: ' + JSON.stringify({ availableWidth: shippingDescription.clientWidth, contentWidth: shippingDescription.scrollWidth, amountWidth: Math.round(valueBox.width), ratio: derived['shipping-ratio'] }));
      }
      const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(walker.currentNode);
        for (const textBox of range.getClientRects()) check(textBox.left >= box.left - 2 && textBox.right <= box.right + 2, card.getAttribute('aria-label') + ' digits should stay inside the card');
      }
    }
    for (const element of document.querySelectorAll('[data-metric]')) {
      const box = element.getBoundingClientRect();
      const panel = element.closest('section[aria-label]').getBoundingClientRect();
      check(box.left >= panel.left - 2 && box.right <= panel.right + 2 && element.scrollWidth <= element.clientWidth + 2, element.getAttribute('data-metric') + ' should fit its financial panel without clipping');
    }
    for (const tool of main.querySelectorAll('.page-heading,.page-actions,button')) {
      const box = tool.getBoundingClientRect();
      if (box.width && box.height) check(box.left >= mainBox.left - 2 && box.right <= Math.min(mainBox.right, innerWidth) + 2, 'Dashboard tools should fit the content area');
    }
    return { scene, outer, content: [innerWidth, innerHeight], primaryCards: 4, detailPanels: 2, embeddedMetrics: 8, derived, charts: charts.length, cardWidths, horizontalOverflow: false, whiteSidebar: true };
  };
  for (const scene of scenes) {
    clear(); scene.populate();
    const summary = ledger.store.summary();
    for (const outer of [[1440, 960], [1280, 800], [900, 650]]) {
      window.setSize(...outer);
      await window.loadURL(result.origin + '/dashboard?verification=' + scene.name);
      result.scenarios.push(await execute(inspect, { summary, scene: scene.name, outer }));
      if (!result.fonts) result.fonts = await inspectFonts(summary.counts.total);
    }
  }
  clear();
  const sold = product({ status: 'sold', shippingCents: 800 });
  const unsold = product({});
  window.setSize(1440, 960);
  await window.webContents.executeJavaScript("localStorage.setItem('product-ledger:products-view-mode', 'flat')");
  await window.loadURL(result.origin + '/products');
  result.saleStatus = await execute(async ({ soldId, unsoldId }) => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async condition => { const deadline = Date.now() + 7000; while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for sale-status control'); await delay(); } };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const select = id => document.querySelector('select[aria-label="商品 ' + id + ' 出售状态"]');
    const modal = () => document.querySelector('[role="dialog"]');
    const button = label => [...modal().querySelectorAll('button')].find(element => element.textContent.trim() === label);
    const choose = (id, status) => { const element = select(id); element.value = status; element.dispatchEvent(new Event('change', { bubbles: true })); };
    const savedStatus = async id => (await (await fetch('/api/products')).json()).products.find(product => product.id === id).status;
    await wait(() => select(unsoldId) && !select(unsoldId).disabled);
    for (const id of [soldId, unsoldId]) {
      const control = select(id);
      check(control.tagName === 'SELECT' && control.closest('.sale-status-select')?.querySelector('svg'), 'Both sale states should keep a native select inside an icon pill');
      const box = control.closest('.sale-status-select').getBoundingClientRect();
      const cell = control.closest('td').getBoundingClientRect();
      check(box.left >= cell.left - 2 && box.right <= cell.right + 2, 'The status pill should stay within its table cell');
    }
    choose(unsoldId, 'sold');
    await wait(() => modal());
    check(await savedStatus(unsoldId) === 'unsold', 'Choosing sold should wait for confirmation');
    button('取消').click();
    await wait(() => !modal());
    check(select(unsoldId).value === 'unsold' && await savedStatus(unsoldId) === 'unsold', 'Cancelling the status dialog should retain unsold');
    choose(unsoldId, 'sold');
    await wait(() => modal());
    button('确认修改').click();
    await wait(() => !modal() && select(unsoldId).value === 'sold' && !select(unsoldId).disabled);
    check(await savedStatus(unsoldId) === 'sold' && select(unsoldId).closest('.sale-status-select').querySelector('svg'), 'Confirming should save sold and retain the pill icon');
    return { nativeSelect: true, bothStateIcons: true, cancelKeepsStatus: true, confirmationSavesStatus: true, fitsTableCell: true };
  }, { soldId: sold.id, unsoldId: unsold.id });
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
    const timer = setTimeout(() => { child.kill(); reject(new Error('Dashboard verification process did not exit within 120 seconds')); }, 120000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  const outputDir = path.join(workspace, 'test-results', 'dashboard-ui');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ ...result, childExited: true }, null, 2));
  assert.equal(code, 0, JSON.stringify(result) + '\n' + output);
  assert.equal(result?.scenarios?.length, 36);
  assert.ok(result.fonts?.actualPlatformGlyphFonts?.chartTooltip?.length);
  assert.ok(result.saleStatus?.confirmationSavesStatus && result.portReleased && result.databaseClosed);
  console.log('年度概览隐藏 Electron 验证通过：36组布局/金额场景及CDP实际字形字体检查，中文微软雅黑、Latin/数字Times New Roman，含图表实际绘制与悬停提示；未截图、测试库隔离、退出释放资源。');
} finally {
  if (child?.exitCode === null) child.kill();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-dashboard-ui-')) throw new Error('Dashboard verification cleanup path is invalid');
  fs.rmSync(resolved, { recursive: true, force: true });
}
