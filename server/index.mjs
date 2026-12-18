import { createRequire } from 'node:module';
import { createApp } from './app.mjs';

const require = createRequire(import.meta.url);
const { createRuntimeShutdown } = require('../desktop/runtime.cjs');

const port = Number(process.env.PORT || 4318);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 应为有效端口');

const { app, close } = createApp();
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`商品账单已启动：http://127.0.0.1:${port}/dashboard`);
});
const shutdown = createRuntimeShutdown({
  getServer: () => server,
  closeLedger: close,
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用` : error);
  close();
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void shutdown()
      .then(() => process.exit(0))
      .catch(error => {
        console.error('关闭商品账单服务失败：', error);
        process.exit(1);
      });
  });
}
