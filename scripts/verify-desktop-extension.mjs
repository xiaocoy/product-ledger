import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.resolve(process.argv[2] || workspace);
const electron = path.join(workspace, 'node_modules', 'electron', 'dist', 'electron.exe');
for (const file of [electron, path.join(appRoot, 'dist', 'index.html'), path.join(appRoot, 'server', 'app.mjs')]) {
  fs.accessSync(file);
}
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-electron-extension-'));
const resultFile = path.join(temporary, 'result.json');
const harnessFile = path.join(temporary, 'harness.cjs');
const configuration = { appRoot, temporary, resultFile };

// This separate hidden window uses the built application resources and an isolated database.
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
const result = { hiddenWindow: true, screenshotUsed: false, isolatedDatabase: true, appRoot: config.appRoot };
const timeout = setTimeout(() => { errors.push('Electron verification exceeded 45 seconds'); void finish(1); }, 45000);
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
      try { await fetch(result.origin + '/api/health'); throw new Error('The application port remained open'); }
      catch (error) { if (!/fetch failed/.test(error.message)) throw error; }
      try { ledger.store.count(); throw new Error('The database remained open'); }
      catch (error) { if (!/not open|closed/i.test(error.message)) throw error; }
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
  const soldProduct = ledger.store.create({ brand: '验证品牌', style: '已售运费', sku: 'sold', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 800, status: 'sold' });
  const blankShippingProduct = ledger.store.create({ brand: '验证品牌', style: '空白运费', sku: 'blank', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: null, status: 'unsold' });
  const zeroShippingProduct = ledger.store.create({ brand: '验证品牌', style: '零元运费', sku: 'zero', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'unsold' });
  const missingSaleProduct = ledger.store.create({ brand: '金额缺失验证', style: '缺售价商品', sku: 'incomplete', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: null, shippingCents: 0, status: 'unsold' });
  ledger.store.createEntry('income', { date: '2026-11-17', title: '已保存收入', amountCents: 500, note: '隔离数据' });
  ledger.store.createEntry('loss', { date: '2026-11-17', title: '已保存损失', amountCents: 200, note: '隔离数据' });
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  result.origin = 'http://127.0.0.1:' + server.address().port;
  window = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.on('render-process-gone', (_event, details) => errors.push('Renderer exited: ' + details.reason));
  window.webContents.on('did-fail-load', (_event, code, description) => errors.push('Page failed to load: ' + code + ' ' + description));
  window.webContents.on('console-message', (_event, details, message) => {
    const level = typeof details === 'object' ? details.level : details;
    const content = typeof details === 'object' ? details.message : message;
    if (level === 'error' || level === 3) errors.push(content);
  });
  await window.loadURL(result.origin + '/dashboard');
  await window.webContents.executeJavaScript("localStorage.setItem('product-ledger:products-view-mode', 'flat')");
  const run = async fn => window.webContents.executeJavaScript('(' + fn.toString() + ')()', true);
  await run(async () => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async condition => {
      const deadline = Date.now() + 12000;
      while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for the dashboard'); await delay(); }
    };
    await wait(() => document.querySelector('article[aria-label="总利润"]'));
    const labels = [...document.querySelectorAll('nav[aria-label="主导航"] a')].map(element => element.textContent);
    if (JSON.stringify(labels) !== JSON.stringify(['年度概览', '商品明细', '额外收支', '进货统计', '账单总览'])) throw new Error('Navigation labels differ: ' + labels);
    if (document.querySelector('.navigation-label')?.textContent.trim() !== '账单管理') throw new Error('Navigation section should be labelled 账单管理');
    if (document.querySelector('nav[aria-label="主导航"] a')?.getAttribute('href') !== '/dashboard') throw new Error('Annual overview should be the first navigation entry');
    const divider = document.querySelector('nav[aria-label="主导航"] .nav-divider');
    if (!divider || divider.previousElementSibling?.getAttribute('href') !== '/purchases' || divider.nextElementSibling?.getAttribute('href') !== '/overview') throw new Error('A divider should separate purchases and overview');
    if (document.querySelector('h1')?.textContent.trim() !== '年度概览') throw new Error('/dashboard should retain the annual overview');
    const expected = { '销售利润': '12.00', '额外收入': '5.00', '意外损失': '2.00', '总利润': '15.00', '资金回报率': '12.00%' };
    for (const [label, value] of Object.entries(expected)) {
      const text = document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent;
      if (!text?.includes(value)) throw new Error(label + ' differs: ' + text);
    }
    if (!document.querySelector('[data-metric="sales-margin"]')?.textContent.includes('10.00%')) throw new Error('销售净利率 differs');
    if (document.querySelectorAll('.chart canvas').length !== 1) throw new Error('The quantity chart should render');
  });
  result.dashboard = true;
  for (const [kind, subject] of [['income', '收入'], ['loss', '损失']]) {
    await window.webContents.executeJavaScript('(' + (async ({ subject }) => {
      const delay = () => new Promise(resolve => setTimeout(resolve, 25));
      const wait = async condition => {
        const deadline = Date.now() + 12000;
        while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for extra-ledger'); await delay(); }
      };
      const modal = () => document.querySelector('[role="dialog"]');
      const button = label => [...(modal() || document).querySelectorAll('button')].find(element => element.textContent.trim() === label);
      const setValue = (label, value) => {
        const element = modal().querySelector('input[aria-label="' + label + '"]');
        if (!element) throw new Error('Missing input ' + label);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      };
      document.querySelector('nav a[href="/extra-ledger"]').click();
      await wait(() => document.querySelector('h1')?.textContent === '额外收支');
      const headers = [...document.querySelectorAll('.entries-table th')].map(element => element.textContent);
      if (JSON.stringify(headers) !== JSON.stringify(['序号', '日期', '类型', '收支事项', '金额（元）', '备注', '操作'])) throw new Error('Incorrect entry table headers: ' + headers);
      document.querySelector('.entry-add-button').click();
      await wait(() => modal());
      const radio = [...modal().querySelectorAll('[role="radio"]')].find(el => el.textContent.includes(subject === '收入' ? '额外收入' : '意外损失'));
      radio.click();
      await wait(() => modal().querySelector('input[aria-label="' + subject + '事项"]'));
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const today = ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
      if (modal().querySelector('input[type="date"]').value !== today) throw new Error('New record date should default to Shanghai today');
      setValue(subject + '事项', '桌面新增验证' + subject);
      setValue(subject + '金额', '7.50');
      modal().querySelector('form').requestSubmit();
      await wait(() => !modal() && document.querySelector('.entries-table tbody')?.textContent.includes('桌面新增验证' + subject));
      const row = [...document.querySelectorAll('.entries-table tbody tr')].find(element => element.textContent.includes('桌面新增验证' + subject));
      row.querySelector('button[title="编辑"]').click();
      await wait(() => modal());
      if (modal().querySelector('input[aria-label="' + subject + '金额"]').value !== '7.50') throw new Error('Edit did not load saved amount');
      setValue(subject + '金额', '8.25');
      modal().querySelector('form').requestSubmit();
      await wait(() => !modal() && row.textContent.includes('8.25'));
      row.querySelector('button[title="删除"]').click();
      await wait(() => modal());
      button('取消').click();
      await wait(() => !modal());
      if (!row.isConnected) throw new Error('Cancelling deletion removed a row');
      row.querySelector('button[title="删除"]').click();
      await wait(() => modal());
      button('确认删除').click();
      await wait(() => !modal() && !row.isConnected);
    }).toString() + ')(' + JSON.stringify({ subject }) + ')', true);
    assert.equal(ledger.store.listEntries(kind).length, 1, 'The isolated CRUD test must preserve the initial record');
  }
  result.entryCrud = true;
  await run(async () => {
    document.querySelector('nav a[href="/dashboard"]').click();
    const deadline = Date.now() + 12000;
    while (!document.querySelector('article[aria-label="总利润"]')) {
      if (Date.now() > deadline) throw new Error('Dashboard did not reopen');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!document.querySelector('article[aria-label="总利润"] .metric-value').textContent.includes('15.00')) throw new Error('Dashboard total did not refresh after entry deletion');
  });
  result.liveTotals = true;
  result.batchShipping = await window.webContents.executeJavaScript('(' + (async ({ soldId, blankId, zeroId }) => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async condition => {
      const deadline = Date.now() + 12000;
      while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for batch shipping'); await delay(); }
    };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const modal = () => document.querySelector('[role="dialog"]');
    const button = (label, scope = modal() || document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === label);
    const row = id => document.querySelector('.products-table tbody tr[data-product-id="' + id + '"]');
    const selected = id => row(id)?.getAttribute('aria-selected') === 'true';
    const selectionCount = () => Number(document.querySelector('.batch-selection-bar strong')?.textContent);
    const enterBatchMode = async () => {
      button('批量操作', document).click();
      await wait(() => button('退出批量操作', document));
    };
    const setValue = (element, value) => {
      check(element, 'The expected input should exist');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const products = async () => (await (await fetch('/api/products')).json()).products;
    const originalFetch = window.fetch;
    const mutations = [];
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      if (String(url).endsWith('/api/products/batch-shipping') && options?.method === 'POST') {
        mutations.push({ body: JSON.parse(options.body), response: await response.clone().json() });
      }
      return response;
    };
    try {
      document.querySelector('nav a[href="/products"]').click();
      await wait(() => row(soldId) && !document.querySelector('select[aria-label="商品 ' + soldId + ' 出售状态"]').disabled);
      check(!document.querySelector('.products-table input[type="checkbox"]'), 'The ordinary product table should have no selection checkboxes');
      check(!document.querySelector('.batch-selection-bar'), 'The ordinary table should have no batch toolbar');
      row(blankId).click();
      check(!selected(blankId) && !document.querySelector('.batch-selection-bar'), 'An ordinary row click should not enter batch selection');
      await enterBatchMode();
      row(blankId).click();
      await wait(() => selected(blankId) && selectionCount() === 1);
      check(row(blankId).className.includes('selected'), 'The selected row should receive its selection highlight class');
      row(blankId).click();
      await wait(() => !selected(blankId) && selectionCount() === 0);
      const search = document.querySelector('input[aria-label="搜索商品"]');
      setValue(search, '空白运费');
      await wait(() => row(blankId) && !row(soldId) && !row(zeroId));
      button('选择当前筛选结果', document).click();
      await wait(() => selectionCount() === 1);
      check(selected(blankId), 'Selecting the filtered results should select the blank shipping product');
      setValue(search, '');
      await wait(() => row(soldId) && row(zeroId) && selectionCount() === 0);
      check(!selected(soldId) && !selected(zeroId) && !selected(blankId), 'Changing search should clear the selection');
      check(button('退出批量操作', document), 'Changing search should keep batch mode active');
      row(blankId).click();
      await wait(() => selectionCount() === 1);
      const status = document.querySelector('select[aria-label="筛选出售状态"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(status, 'unsold');
      status.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => !row(soldId) && selectionCount() === 0);
      check(button('退出批量操作', document), 'Changing status filter should keep batch mode active');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(status, 'all');
      status.dispatchEvent(new Event('change', { bubbles: true }));
      setValue(search, '验证品牌');
      await wait(() => row(soldId) && row(blankId) && row(zeroId) && document.querySelectorAll('.products-table tbody tr').length === 3);
      button('选择当前筛选结果', document).click();
      await wait(() => selectionCount() === 3);
      check(selected(soldId) && selected(blankId) && selected(zeroId), 'The filtered rows should be selected together');
      check(!document.querySelector('.products-table input[type="checkbox"]'), 'Batch mode should select rows without checkboxes');
      const editButton = row(soldId).querySelector('button[title="编辑"]');
      check(editButton.disabled, 'Single-product editing should be disabled while choosing a batch');
      editButton.click();
      editButton.closest('td').click();
      check(!modal() && selectionCount() === 3, 'The edit control should not change row selection');
      const saleStatus = document.querySelector('select[aria-label="商品 ' + soldId + ' 出售状态"]');
      check(saleStatus.disabled, 'Single-product status editing should be disabled while choosing a batch');
      saleStatus.click();
      saleStatus.closest('td').click();
      check(!modal() && selectionCount() === 3, 'The sale status control should not change row selection');
      button('批量填写运费', document).click();
      await wait(() => modal());
      check(modal().querySelector('input[aria-label="只填写空白运费"]').checked, 'The safe blank-only mode should be the default');
      check(button('按总运费均摊').getAttribute('aria-checked') === 'true', 'Split-total should be the default shipping calculation mode');
      check(modal().textContent.includes('空白运费 1 件') && modal().textContent.includes('已有运费 2 件'), 'The batch preview should distinguish blank from zero');
      setValue(modal().querySelector('input[aria-label="总运费"]'), '0');
      button('确认填写').click();
      await wait(() => !modal() && selectionCount() === 0 && mutations.length === 1);
      check(JSON.stringify(mutations[0].body) === JSON.stringify({ ids: [soldId, blankId, zeroId], shippingCents: 0, mode: 'empty-only', ledgerYear: 2026, splitMode: 'split-total' }), 'The blank-only request should use selected IDs, zero cents, split-total and the fixed year');
      check(JSON.stringify(mutations[0].response) === JSON.stringify({ selectedCount: 3, updatedCount: 1, skippedCount: 2, unchangedCount: 0 }), 'Blank-only update counts should report one update and two skips');
      let rows = await products();
      check(rows.find(product => product.id === blankId).shippingCents === 0, 'Blank shipping should accept zero');
      check(rows.find(product => product.id === zeroId).shippingCents === 0, 'Existing zero shipping should be retained');
      check(rows.find(product => product.id === soldId).shippingCents === 800, 'Existing sold shipping should be skipped');
      check(rows.find(product => product.id === soldId).status === 'sold' && rows.filter(product => product.status === 'unsold').length === 3, 'Batch writing should preserve all sale statuses');
      row(soldId).click();
      await wait(() => selectionCount() === 1);
      button('批量填写运费', document).click();
      await wait(() => modal());
      check(button('确认填写').disabled, 'Blank-only confirmation should be disabled when the selection has no blank shipping');
      modal().querySelector('input[aria-label="覆盖已有运费"]').click();
      setValue(modal().querySelector('input[aria-label="总运费"]'), '15.00');
      const beforeCancel = JSON.stringify(await products());
      button('取消').click();
      await wait(() => !modal());
      check(mutations.length === 1 && JSON.stringify(await products()) === beforeCancel, 'Cancelling an overwrite must make no writes');
      button('批量填写运费', document).click();
      await wait(() => modal());
      modal().querySelector('input[aria-label="覆盖已有运费"]').click();
      button('按单件填写').click();
      await wait(() => modal().querySelector('input[aria-label="每件运费"]'));
      setValue(modal().querySelector('input[aria-label="每件运费"]'), '2.50');
      button('确认填写').click();
      await wait(() => !modal() && selectionCount() === 0 && mutations.length === 2);
      rows = await products();
      check(rows.find(product => product.id === soldId).shippingCents === 250 && rows.find(product => product.id === soldId).profitCents === 1750, 'Overwriting sold shipping should recalculate its profit');
      check(rows.find(product => product.id === soldId).status === 'sold', 'Overwriting shipping should keep the product sold');
      document.querySelector('nav a[href="/dashboard"]').click();
      await wait(() => document.querySelector('article[aria-label="总利润"]'));
      const expected = { '销售运费': '2.50', '销售利润': '17.50', '总利润': '20.50', '资金回报率': '17.50%' };
      for (const [label, value] of Object.entries(expected)) {
        check(document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent.includes(value), 'The dashboard should refresh ' + label + ' after batch shipping');
      }
      document.querySelector('nav a[href="/products"]').click();
      await wait(() => row(soldId) && !document.querySelector('select[aria-label="商品 ' + soldId + ' 出售状态"]').disabled);
      check(!document.querySelector('.batch-selection-bar'), 'Leaving the product page should exit batch mode');
      await enterBatchMode();
      row(soldId).click();
      await wait(() => selectionCount() === 1);
      button('批量填写运费', document).click();
      await wait(() => modal());
      modal().querySelector('input[aria-label="覆盖已有运费"]').click();
      setValue(modal().querySelector('input[aria-label="总运费"]'), '0');
      button('确认填写').click();
      await wait(() => !modal() && selectionCount() === 0 && mutations.length === 3);
      document.querySelector('nav a[href="/dashboard"]').click();
      await wait(() => document.querySelector('article[aria-label="总利润"]'));
      const restored = { '销售运费': '0.00', '销售利润': '20.00', '总利润': '23.00', '资金回报率': '20.00%' };
      for (const [label, value] of Object.entries(restored)) {
        check(document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent.includes(value), 'Zero shipping should refresh ' + label);
      }
      return { noCheckboxes: true, rowSelection: true, filteredSelectAll: true, searchAndStatusClearSelection: true, pageExitClearsBatchMode: true, interactiveControlsPreserveSelection: true, selectionCount: true, defaultBlankOnly: true, blankDiffersFromZero: true, zeroShippingAccepted: true, cancellationDoesNotSave: true, overwriteSold: true, saleStatusesPreserved: true, liveProfitAndAverage: true };
    } finally { window.fetch = originalFetch; }
  }).toString() + ')(' + JSON.stringify({ soldId: soldProduct.id, blankId: blankShippingProduct.id, zeroId: zeroShippingProduct.id }) + ')', true);
  assert.equal(ledger.store.get(soldProduct.id).shippingCents, 0);
  assert.equal(ledger.store.get(soldProduct.id).profitCents, 2000);
  assert.equal(ledger.store.get(soldProduct.id).status, 'sold');
  assert.equal(ledger.store.get(blankShippingProduct.id).status, 'unsold');
  assert.equal(ledger.store.get(zeroShippingProduct.id).status, 'unsold');
  result.batchSold = await window.webContents.executeJavaScript('(' + (async ({ soldId, completeId, otherId, missingId }) => {
    const delay = () => new Promise(resolve => setTimeout(resolve, 25));
    const wait = async condition => {
      const deadline = Date.now() + 12000;
      while (!condition()) { if (Date.now() > deadline) throw new Error('Timed out waiting for batch sold'); await delay(); }
    };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const modal = () => document.querySelector('[role="dialog"]');
    const button = (label, scope = modal() || document) => [...scope.querySelectorAll('button')].find(element => element.textContent.trim() === label);
    const row = id => document.querySelector('.products-table tbody tr[data-product-id="' + id + '"]');
    const selectionCount = () => Number(document.querySelector('.batch-selection-bar strong')?.textContent);
    const products = async () => (await (await fetch('/api/products')).json()).products;
    const setSearch = value => {
      const element = document.querySelector('input[aria-label="搜索商品"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const originalFetch = window.fetch;
    const mutations = [];
    const attempts = [];
    let failNextBatchSold = false;
    window.fetch = async (url, options) => {
      if (String(url).endsWith('/api/products/batch-sold') && options?.method === 'POST') {
        attempts.push(JSON.parse(options.body));
        if (failNextBatchSold) {
          failNextBatchSold = false;
          return new Response(JSON.stringify({ error: '隔离验证：保存失败，请重试' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
      }
      const response = await originalFetch(url, options);
      if (String(url).endsWith('/api/products/batch-sold') && options?.method === 'POST') {
        mutations.push({ body: JSON.parse(options.body), response: await response.clone().json() });
      }
      return response;
    };
    try {
      document.querySelector('nav a[href="/products"]').click();
      await wait(() => row(soldId) && button('批量操作', document) && !button('批量操作', document).disabled);
      check(!document.querySelector('.products-table input[type="checkbox"]') && !document.querySelector('.batch-selection-bar'), 'Returning to products should show the normal checkbox-free table');
      setSearch('');
      await wait(() => row(missingId));
      button('批量操作', document).click();
      await wait(() => button('退出批量操作', document));
      row(soldId).click();
      row(completeId).click();
      await wait(() => selectionCount() === 2);
      button('批量标记已出售', document).click();
      await wait(() => modal());
      check(modal().textContent.includes('待标记已出售 1 件') && modal().textContent.includes('已出售跳过 1 件'), 'The sold preview should separate pending products from already sold products');
      check(!button('确认标记已出售').disabled, 'A complete pending product should permit confirmation');
      const beforeConfirm = await products();
      button('取消').click();
      await wait(() => !modal());
      check(!attempts.length && JSON.stringify(await products()) === JSON.stringify(beforeConfirm), 'Cancelling a complete batch must not submit or update any product');
      button('批量标记已出售', document).click();
      await wait(() => modal());
      failNextBatchSold = true;
      button('确认标记已出售').click();
      await wait(() => modal()?.querySelector('[role="alert"]')?.textContent.includes('保存失败') && !button('确认标记已出售').disabled);
      check(attempts.length === 1 && !mutations.length && JSON.stringify(await products()) === JSON.stringify(beforeConfirm), 'A failed batch should preserve every product and permit retry');
      check(selectionCount() === 2, 'A failed batch should keep the chosen products selected');
      button('确认标记已出售').click();
      await wait(() => !modal() && selectionCount() === 0 && mutations.length === 1);
      check(attempts.length === 2 && JSON.stringify(attempts[0]) === JSON.stringify(attempts[1]), 'Retry should submit the same fixed targets');
      check(JSON.stringify(mutations[0].body) === JSON.stringify({ ids: [soldId, completeId], salePlatform: 'dewu', ledgerYear: 2026 }), 'Batch sold should submit the exact selected product IDs, platform and fixed year');
      check(JSON.stringify(mutations[0].response) === JSON.stringify({ selectedCount: 2, updatedCount: 1, skippedCount: 1 }), 'Batch sold should update the pending product and skip the existing sold product');
      const afterConfirm = await products();
      check(afterConfirm.find(product => product.id === completeId).status === 'sold', 'The complete unsold product should become sold');
      check(afterConfirm.find(product => product.id === soldId).status === 'sold', 'The existing sold product should stay sold');
      for (const original of beforeConfirm) {
        const current = afterConfirm.find(product => product.id === original.id);
        for (const field of ['brand', 'style', 'sku', 'size', 'purchaseCents', 'rebateCents', 'saleCents', 'shippingCents', 'createdAt']) {
          check(current[field] === original[field], 'Batch sold must preserve field ' + field + ' for product ' + original.id);
        }
      }
      check(JSON.stringify(afterConfirm.find(product => product.id === soldId)) === JSON.stringify(beforeConfirm.find(product => product.id === soldId)), 'Skipped sold products should not be rewritten');
      document.querySelector('nav a[href="/dashboard"]').click();
      await wait(() => document.querySelector('article[aria-label="总利润"]'));
      const expected = { '销售总额': '240.00', '销售利润': '40.00', '总利润': '43.00', '资金回报率': '20.00%' };
      for (const [label, value] of Object.entries(expected)) {
        check(document.querySelector('article[aria-label="' + label + '"] .metric-value')?.textContent.includes(value), 'Batch sold should update dashboard ' + label);
      }
      document.querySelector('nav a[href="/products"]').click();
      await wait(() => row(missingId) && button('批量操作', document) && !button('批量操作', document).disabled);
      check(!document.querySelector('.batch-selection-bar'), 'Leaving after batch sold should clear batch mode');
      button('批量操作', document).click();
      await wait(() => button('退出批量操作', document));
      row(otherId).click();
      row(missingId).click();
      await wait(() => selectionCount() === 2);
      button('批量标记已出售', document).click();
      await wait(() => modal());
      check(button('确认标记已出售').disabled, 'A selection containing missing sale amount should block confirmation');
      const missingItem = modal().querySelector('.batch-missing-item');
      check(missingItem?.textContent.includes('商品 #' + missingId) && missingItem.textContent.includes('待补充：售价'), 'Missing-amount feedback should name the product and exact sale field');
      const beforeCancel = JSON.stringify(await products());
      button('取消').click();
      await wait(() => !modal());
      check(mutations.length === 1 && JSON.stringify(await products()) === beforeCancel, 'Cancelling the incomplete batch should leave every product unchanged');
      button('批量标记已出售', document).click();
      await wait(() => modal());
      modal().querySelector('button[aria-label="补充商品 ' + missingId + ' 金额"]').click();
      await wait(() => modal()?.querySelector('input[aria-label="售价"]'));
      check(modal().textContent.includes('编辑商品') && !document.querySelector('.batch-selection-bar'), 'Supplementing a missing amount should open the product editor and leave batch mode');
      check(modal().querySelector('input[aria-label="售价"]').value === '', 'The editor should preserve the missing sale amount');
      button('取消').click();
      await wait(() => !modal());
      check(JSON.stringify(await products()) === beforeCancel, 'Cancelling missing-amount editing must not change the batch targets');
      button('批量操作', document).click();
      await wait(() => selectionCount() === 0);
      row(soldId).click();
      await wait(() => selectionCount() === 1);
      button('批量标记已出售', document).click();
      await wait(() => modal());
      check(button('确认标记已出售').disabled && modal().textContent.includes('待标记已出售 0 件') && modal().textContent.includes('已出售跳过 1 件'), 'A batch containing only sold products should require no write');
      button('取消').click();
      await wait(() => !modal());
      check(attempts.length === 2 && JSON.stringify(await products()) === beforeCancel, 'An already-sold batch should submit no mutation');
      button('清空选择', document).click();
      await wait(() => selectionCount() === 0);
      row(otherId).click();
      await wait(() => selectionCount() === 1);
      button('退出批量操作', document).click();
      await wait(() => !document.querySelector('.batch-selection-bar'));
      check(!row(otherId).hasAttribute('aria-selected') && !document.querySelector('.products-table input[type="checkbox"]'), 'Exiting batch mode should remove row selection state and retain the normal table');
      button('批量操作', document).click();
      await wait(() => selectionCount() === 0);
      button('退出批量操作', document).click();
      await wait(() => !document.querySelector('.batch-selection-bar'));
      return { completeUnsoldBecomesSold: true, soldSkipped: true, amountsPreserved: true, missingSaleBlocksConfirmation: true, exactMissingFieldShown: true, cancellationDoesNotSave: true, failureDoesNotSave: true, retryKeepsFixedTargets: true, missingAmountOpensEditor: true, allSoldBatchDoesNotSave: true, exitClearsSelection: true, checkboxFree: true, liveSalesProfitAndAverage: true };
    } finally { window.fetch = originalFetch; }
  }).toString() + ')(' + JSON.stringify({ soldId: soldProduct.id, completeId: blankShippingProduct.id, otherId: zeroShippingProduct.id, missingId: missingSaleProduct.id }) + ')', true);
  assert.equal(ledger.store.get(blankShippingProduct.id).status, 'sold');
  assert.equal(ledger.store.get(zeroShippingProduct.id).status, 'unsold');
  assert.equal(ledger.store.get(missingSaleProduct.id).status, 'unsold');
  assert.equal(ledger.store.summary().metrics.salesProfit.cents, 4000);
  assert.equal(ledger.store.summary().metrics.totalProfit.cents, 4300);
  assert.equal(window.isVisible(), false, 'The verification window must remain hidden');
  assert.deepEqual(errors, [], 'The renderer should have no console or load errors');
  await finish(0);
}).catch(error => { errors.push(error.stack); void finish(1); });
`;
fs.writeFileSync(harnessFile, harness, 'utf8');
fs.writeFileSync(path.join(temporary, 'config.json'), JSON.stringify(configuration), 'utf8');
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
delete environment.LEDGER_DATA_DIR;
delete environment.LEDGER_RUNTIME_INFO_FILE;
let child;
let output = '';
try {
  child = spawn(electron, [harnessFile, path.join(temporary, 'config.json')], { env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Electron verification process did not exit in 60 seconds')); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  assert.equal(code, 0, JSON.stringify(result) + '\n' + output);
  assert.ok(result?.dashboard && result.entryCrud && result.liveTotals && result.batchShipping?.liveProfitAndAverage && result.batchSold?.liveSalesProfitAndAverage && result.portReleased && result.databaseClosed);
  const outputDir = path.join(workspace, 'test-results', 'desktop-extension');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ ...result, childExited: true }, null, 2));
  console.log('隐藏 Electron 验证通过：五菜单、年度看板、收入/损失增删改、行选择批量运费和批量已售及利润联动；窗口隐藏，未截图，数据库和端口已关闭。');
} finally {
  if (child?.exitCode === null) child.kill();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-electron-extension-')) throw new Error('Desktop verification cleanup path is invalid');
  fs.rmSync(resolved, { recursive: true, force: true });
}
