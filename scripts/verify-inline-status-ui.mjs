import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, stop as stopBuildService } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createApp } from '../server/app.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ui-status-'));
const outputDir = path.join(rootDir, 'test-results', 'inline-status-dom');
fs.mkdirSync(outputDir, { recursive: true });
const ledger = createApp({ dataDir, seedPath: null });
const complete = ledger.store.create({ brand: '测试品牌', style: '完整金额', sku: 'same', size: '44', purchaseCents: 10000, rebateCents: 0, saleCents: 12000, shippingCents: 0, status: 'unsold' });
const incomplete = ledger.store.create({ ...complete, style: '缺少金额', saleCents: null, shippingCents: null });
const server = ledger.app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `${base}/products`, pretendToBeVisual: true });
dom.window.localStorage.setItem('product-ledger:products-view-mode', 'flat');
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'SVGElement']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
const mutations = [];
globalThis.fetch = (url, options) => {
  if (options?.method && options.method !== 'GET') mutations.push({ url, options });
  return originalFetch(new URL(url, base), options);
};
let reactRoot;

const button = (name, scope = document) => [...scope.querySelectorAll('button')].find(el => el.textContent.trim() === name);
const dialog = () => document.querySelector('[role="dialog"]');
const rowSelect = id => document.querySelector(`select[aria-label="商品 ${id} 出售状态"]`);
async function settle(check) {
  const deadline = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('DOM 验证等待超时');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
async function click(el) {
  assert.ok(el, '操作控件应存在');
  await act(async () => el.click());
}
async function choose(id, value) {
  const select = rowSelect(id);
  assert.ok(select, '列表应有状态下拉');
  await act(async () => { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
}

try {
  await build({ entryPoints: [path.join(rootDir, 'src', 'App.tsx')], outfile: path.join(outputDir, 'App.mjs'), bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'echarts/*', 'lucide-react'], logLevel: 'silent' });
  const { createRoot } = await import('react-dom/client');
  const { default: App } = await import(pathToFileURL(path.join(outputDir, 'App.mjs')).href);
  reactRoot = createRoot(document.getElementById('root'));
  await act(async () => reactRoot.render(React.createElement(App)));
  await settle(() => rowSelect(complete.id));

  await choose(complete.id, 'sold');
  assert.match(dialog().textContent, /确认修改出售状态/);
  assert.match(dialog().textContent, new RegExp(`商品 #${complete.id}`));
  assert.equal(rowSelect(complete.id).value, 'unsold');
  assert.equal(mutations.length, 0);
  await click(button('取消', dialog()));
  assert.equal(dialog(), null);
  assert.equal(ledger.store.get(complete.id).status, 'unsold');
  assert.equal(mutations.length, 0);

  await choose(complete.id, 'sold');
  await click(button('确认修改', dialog()));
  await settle(() => !dialog() && rowSelect(complete.id)?.value === 'sold');
  assert.equal(ledger.store.get(complete.id).status, 'sold');
  assert.equal(ledger.store.get(complete.id).salePlatform, 'dewu');
  assert.deepEqual(JSON.parse(mutations[0].options.body), { status: 'sold', expectedStatus: 'unsold', ledgerYear: 2026, salePlatform: 'dewu' });
  assert.equal(ledger.store.get(incomplete.id).status, 'unsold');

  await click(document.querySelector(`[aria-label="编辑商品 ${complete.id}"]`));
  assert.equal(dialog().querySelector('select[aria-label="出售状态"]'), null);
  await click(button('闲鱼', dialog()));
  const saleInput = dialog().querySelector('input[aria-label="售价"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(saleInput, '130');
    saleInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await click(button('保存商品', dialog()));
  await settle(() => !dialog());
  assert.equal(ledger.store.get(complete.id).saleCents, 13000);
  assert.equal(ledger.store.get(complete.id).status, 'sold');
  assert.equal(ledger.store.get(complete.id).salePlatform, 'xianyu', '编辑已售商品应可修改销售平台');
  assert.equal(Object.hasOwn(JSON.parse(mutations.at(-1).options.body), 'status'), false);
  assert.equal(JSON.parse(mutations.at(-1).options.body).ledgerYear, 2026, '编辑保存明确携带当前账单年份');

  const mutationCount = mutations.length;
  await choose(incomplete.id, 'sold');
  assert.match(dialog().textContent, /补齐金额并确认售出/);
  await click(button('确认售出', dialog()));
  assert.match(dialog().querySelector('[role="alert"]')?.textContent || '', /售价、运费/);
  assert.equal(mutations.length, mutationCount, '金额未补齐时不发请求');
  await click(button('编辑完整信息', dialog()));
  assert.match(dialog().textContent, /编辑商品/);
  assert.equal(dialog().querySelector('select[aria-label="出售状态"]'), null);
  await click(button('取消', dialog()));
  assert.equal(mutations.length, mutationCount);
  assert.equal(ledger.store.get(incomplete.id).status, 'unsold');

  // One-step sell: fill missing sale & shipping directly in status modal
  await choose(incomplete.id, 'sold');
  const setModalInput = async (label, value) => {
    const el = dialog().querySelector(`input[aria-label="${label}"]`);
    assert.ok(el, `应存在输入框：${label}`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  await setModalInput('补齐售价', '150');
  await click(button('免运费 ¥0', dialog()));
  await click(button('闲鱼', dialog()));
  assert.equal(dialog().querySelector('input[aria-label="补齐运费"]').value, '0', '快捷运费按钮应自动填入 0');
  await click(button('确认售出', dialog()));
  await settle(() => !dialog() && rowSelect(incomplete.id)?.value === 'sold');
  assert.equal(ledger.store.get(incomplete.id).status, 'sold');
  assert.equal(ledger.store.get(incomplete.id).salePlatform, 'xianyu', '一步补齐售出应记录所选销售平台');
  assert.equal(ledger.store.get(incomplete.id).saleCents, 15000);
  assert.equal(ledger.store.get(incomplete.id).shippingCents, 0);
  await choose(incomplete.id, 'unsold');
  await click(button('确认修改', dialog()));
  await settle(() => !dialog() && rowSelect(incomplete.id)?.value === 'unsold');
  assert.equal(ledger.store.get(incomplete.id).salePlatform, null, '切回未售应清空销售平台');

  await choose(complete.id, 'unsold');
  await click(button('确认修改', dialog()));
  await settle(() => !dialog() && rowSelect(complete.id)?.value === 'unsold');
  assert.equal(ledger.store.summary().rates.salesRoi.value, null);
  await choose(complete.id, 'sold');
  ledger.store.changeStatus(complete.id, { status: 'sold', expectedStatus: 'unsold' });
  await click(button('确认修改', dialog()));
  await settle(() => Boolean(dialog()?.querySelector('[role="alert"]')));
  assert.match(dialog().textContent, /状态已改变/);
  assert.equal(button('确认修改', dialog()).disabled, true);
  await click(button('刷新列表', dialog()));
  await settle(() => !dialog() && rowSelect(complete.id)?.value === 'sold');

  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ confirmation: true, cancellationDoesNotSave: true, incompleteMoneyBlocked: true, editHasNoStatusAndPreservesStatus: true, staleConfirmationProtected: true, realScreenUsed: false }, null, 2));
  console.log('纯 DOM 交互验证通过：确认、取消、缺失金额、编辑保留状态、冲突刷新；未操作或截取真实屏幕。');
} finally {
  if (reactRoot) await act(async () => reactRoot.unmount());
  dom.window.close();
  globalThis.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve));
  ledger.close();
  stopBuildService();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-ui-status-')) throw new Error('测试清理路径不正确');
  fs.rmSync(resolved, { recursive: true, force: true });
}
