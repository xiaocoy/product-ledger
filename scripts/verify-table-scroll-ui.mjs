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

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-table-scroll-'));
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
const result = { appRoot: config.appRoot, checks: [] };
const timeout = setTimeout(() => { errors.push('Table scroll verification timed out'); void finish(1); }, 55000);
let finishing;
async function finish(exitCode) {
  if (finishing) return finishing;
  finishing = (async () => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (server) {
      const { createRuntimeShutdown } = require(path.join(config.appRoot, 'desktop', 'runtime.cjs'));
      await createRuntimeShutdown({ getServer: () => server, closeLedger: () => ledger.close(), timeoutMs: 1000 })();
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
  for (let i = 1; i <= 40; i++) {
    ledger.store.create({ brand: '测试品牌', style: '滚动款式-' + i, sku: 'SCROLL-SKU-' + String(i).padStart(4, '0'), size: '44', purchaseCents: 10000 + i * 100, rebateCents: 200, saleCents: 13000 + i * 100, shippingCents: 220, status: i % 2 === 0 ? 'sold' : 'unsold' });
    ledger.store.createEntry('income', { date: '2026-05-01', title: '滚动收入事项-' + i, amountCents: 500 + i, note: '这是一条较长的备注用于验证额外收入表格滚动容器与表头吸顶效果-' + i });
    ledger.store.createEntry('loss', { date: '2026-05-02', title: '滚动损失事项-' + i, amountCents: 300 + i, note: '这是一条较长的备注用于验证意外损失表格滚动容器与表头吸顶效果-' + i });
  }
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  window = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.on('render-process-gone', (_e, details) => errors.push('Renderer exited: ' + details.reason));
  window.webContents.on('did-fail-load', (_e, code, desc) => errors.push('Load failed: ' + code + ' ' + desc));
  window.webContents.on('console-message', (_e, details, msg) => { const level = typeof details === 'object' ? details.level : details; if (level === 'error' || level === 3) errors.push(typeof details === 'object' ? details.message : msg); });

  const execute = (fn, arg) => window.webContents.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(arg) + ')', true);

  for (const [route, outer] of [['products', [1280, 800]], ['products', [900, 650]], ['extra-ledger', [900, 650]], ['extra-income', [900, 650]]]) {
    window.setSize(...outer);
    await window.loadURL(origin + '/' + route);
    const checkResult = await execute(async ({ route, outer }) => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const deadline = Date.now() + 7000;
      while (document.querySelectorAll('tbody tr').length < 40) { if (Date.now() > deadline) throw new Error('Rows did not load for ' + route); await delay(25); }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const check = (cond, msg) => { if (!cond) throw new Error(route + ' ' + outer.join('x') + ': ' + msg); };
      const scroller = document.querySelector('.table-scroll');
      const footer = document.querySelector('.table-footer');
      const scrollBox = scroller.getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      check(document.documentElement.scrollHeight <= document.documentElement.clientHeight + 2, 'Outer page should not vertically overflow');
      check(scrollBox.bottom <= window.innerHeight + 1 && footerBox.bottom <= window.innerHeight + 1, 'Table scrollbar and footer must stay inside viewport');
      check(scroller.scrollHeight > scroller.clientHeight + 20, 'Table container should scroll vertically');
      check(scroller.scrollWidth > scroller.clientWidth + 2, 'Table container should have horizontal overflow at ' + outer.join('x'));

      // Scroll down to middle rows and verify sticky header + horizontal scroll still work
      scroller.scrollTop = 500;
      scroller.scrollLeft = 100;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      check(scroller.scrollTop > 0, 'Vertical scroll inside table-scroll should advance');
      check(scroller.scrollLeft > 0, 'Horizontal scroll inside table-scroll should advance while scrolled down');
      const firstTh = document.querySelector('thead th').getBoundingClientRect();
      const actionTh = document.querySelector('thead th.actions-cell').getBoundingClientRect();
      check(Math.abs(firstTh.top - scrollBox.top) <= 2, 'Table header should stay sticky at top of scroll container');
      check(Math.abs(actionTh.top - scrollBox.top) <= 2 && Math.abs(actionTh.right - scrollBox.right) <= 18, 'Actions header should stay sticky top-right');

      // On products page, also open batch mode + filter summary bar and confirm scrollbar still stays inside viewport
      if (route === 'products') {
        const search = document.querySelector('[aria-label="搜索商品"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, '滚动款式');
        search.dispatchEvent(new Event('input', { bubbles: true }));
        const batchBtn = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '批量操作');
        batchBtn.click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const boxWithBars = scroller.getBoundingClientRect();
        const footerWithBars = footer.getBoundingClientRect();
        check(document.querySelector('.filter-summary-bar') && document.querySelector('.batch-selection-bar'), 'Both filter summary and batch bar should be open');
        check(boxWithBars.bottom <= window.innerHeight + 1 && footerWithBars.bottom <= window.innerHeight + 1, 'Scrollbar must remain inside viewport even with filter summary & batch bar open');
      }
      return { route, outer, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, stickyHeaderOk: true };
    }, { route, outer });
    result.checks.push(checkResult);
  }

  assert.deepEqual(errors, []);
  await finish(0);
}).catch(error => { errors.push(error.stack); void finish(1); });
`;

fs.writeFileSync(harnessFile, harness, 'utf8');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.LEDGER_DATA_DIR;
delete env.LEDGER_RUNTIME_INFO_FILE;

let child, output = '';
try {
  child = spawn(electron, [harnessFile, configurationFile], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Table scroll verification timed out')); }, 60000);
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('exit', c => { clearTimeout(timer); resolve(c); });
  });
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  assert.equal(code, 0, JSON.stringify(result) + '\n' + output);
  assert.equal(result.checks.length, 4);
  console.log('表格内部滚动与表头吸顶隐藏 Electron 验证通过：商品明细/额外收入/意外损失在多窗口尺寸下外层无溢出、横向滚动条常驻视口底部、纵向滚动中间行表头吸顶且可随时横向拖动、筛选汇总与批量栏同时展开仍不顶出底部。');
} finally {
  if (child?.exitCode === null) child.kill();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-table-scroll-')) throw new Error('Invalid cleanup path');
  fs.rmSync(resolved, { recursive: true, force: true });
}
