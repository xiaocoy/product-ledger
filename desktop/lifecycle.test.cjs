const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { createRuntimeShutdown } = require('./runtime.cjs');

async function ledgerFixture(t) {
  const { LedgerStore } = await import('../server/store.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-desktop-lifecycle-'));
  const store = new LedgerStore({ dataDir, seedPath: null });
  t.after(() => {
    try { store.close(); } catch { /* Already closed by the lifecycle under test. */ }
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-desktop-lifecycle-')) {
      throw new Error('桌面生命周期测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return { store, dataDir, LedgerStore };
}

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  return server;
}

test('桌面关闭释放真实端口并关闭 SQLite，并发或重复关闭仅执行一次且保存数据保留', async t => {
  const { store, dataDir, LedgerStore } = await ledgerFixture(t);
  const product = store.create({ brand: '测试', style: '关闭后保留', sku: '', size: '44',
    purchaseCents: 30_000, rebateCents: 1_000, saleCents: 35_000, shippingCents: 800, status: 'sold' });
  const server = await listen(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ count: store.count() }));
  });
  const url = `http://127.0.0.1:${server.address().port}/health`;
  assert.deepEqual(await (await fetch(url)).json(), { count: 1 });
  let closeCount = 0;
  const shutdown = createRuntimeShutdown({ getServer: () => server, closeLedger: async () => {
    assert.equal(server.listening, false, '应先停止 HTTP listener 再关闭数据库');
    closeCount += 1;
    store.close();
  }, timeoutMs: 500 });
  await Promise.all([shutdown(), shutdown(), shutdown()]);
  await shutdown();
  assert.equal(closeCount, 1);
  assert.equal(server.listening, false);
  await assert.rejects(fetch(url), /fetch failed/);
  assert.throws(() => store.count(), /not open|closed/i);
  const reopened = new LedgerStore({ dataDir, seedPath: null });
  try { assert.deepEqual(reopened.get(product.id), product); }
  finally { reopened.close(); }
});

test('未结束的 HTTP 请求不会让关闭窗口后服务无限驻留，超时会释放连接', async t => {
  let requestArrived;
  const arrived = new Promise(resolve => { requestArrived = resolve; });
  const server = await listen(t, () => { requestArrived(); /* Intentionally keep the response open. */ });
  const socket = net.connect({ host: '127.0.0.1', port: server.address().port });
  t.after(() => socket.destroy());
  socket.on('error', () => { /* Closing the server may reset this test connection. */ });
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write('GET /unfinished HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');
  await arrived;
  let closeCount = 0;
  const shutdown = createRuntimeShutdown({ getServer: () => server, closeLedger: () => { closeCount += 1; }, timeoutMs: 50 });
  await Promise.race([
    shutdown(),
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('关闭服务未在限定时间内结束')), 1_500);
      timer.unref();
    }),
  ]);
  assert.equal(server.listening, false);
  assert.equal(closeCount, 1);
  if (!socket.destroyed) await new Promise(resolve => socket.once('close', resolve));
  assert.equal(socket.destroyed, true);
});

test('启动尚未创建 listener 时关闭仍清理已打开数据库，并保持关闭幂等', async () => {
  let closeCount = 0;
  const shutdown = createRuntimeShutdown({ getServer: () => undefined, closeLedger: async () => { closeCount += 1; } });
  await shutdown();
  await shutdown();
  assert.equal(closeCount, 1);
});

test('数据库关闭失败会向调用方报告错误，重复关闭不会再次执行资源清理', async () => {
  let closeCount = 0;
  const shutdown = createRuntimeShutdown({ getServer: () => undefined, closeLedger: () => {
    closeCount += 1;
    throw new Error('模拟数据库关闭失败');
  } });
  await assert.rejects(shutdown(), /模拟数据库关闭失败/);
  await assert.rejects(shutdown(), /模拟数据库关闭失败/);
  assert.equal(closeCount, 1);
});
