'use strict';

const { app, BrowserWindow, Menu, dialog, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRuntimeShutdown } = require('./runtime.cjs');

const applicationRoot = path.resolve(__dirname, '..');
const initialPage = process.argv.includes('--products') ? 'products' : 'dashboard';
app.setName('ProductLedger');
app.setAppUserModelId('local.product-ledger');

const dataDir = process.env.LEDGER_DATA_DIR
  ? path.resolve(process.env.LEDGER_DATA_DIR)
  : path.join(app.getPath('appData'), 'ProductLedger');
const profileDir = process.env.LEDGER_DATA_DIR ? path.join(dataDir, 'electron-profile') : dataDir;
fs.mkdirSync(profileDir, { recursive: true });
app.setPath('userData', profileDir);

const runtimeInfoFile = process.env.LEDGER_RUNTIME_INFO_FILE
  ? path.resolve(process.env.LEDGER_RUNTIME_INFO_FILE)
  : path.join(profileDir, 'desktop-runtime.json');

let window = null;
let ledger = null;
let server = null;
let startup = null;
let quitting = false;
let quitPromise = null;
let serverOrigin = null;
let wroteRuntimeInfo = false;

const shutdownResources = createRuntimeShutdown({
  getServer: () => server,
  closeLedger: () => {
    if (ledger) {
      const current = ledger;
      ledger = null;
      current.close();
    }
  },
});

function isApplicationURL(value) {
  try { return new URL(value).origin === serverOrigin; }
  catch { return false; }
}

function removeRuntimeInfo() {
  if (!wroteRuntimeInfo) return;
  try {
    const current = JSON.parse(fs.readFileSync(runtimeInfoFile, 'utf8'));
    if (current.pid === process.pid) fs.unlinkSync(runtimeInfoFile);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('无法移除运行信息：', error.message);
  }
}

async function exitApplication() {
  if (quitPromise) return quitPromise;
  quitting = true;
  quitPromise = (async () => {
    let exitCode = 0;
    try {
      if (startup) await startup.catch(() => {});
      await shutdownResources();
    } catch (error) {
      exitCode = 1;
      console.error('关闭商品账单时发生错误：', error);
    } finally {
      removeRuntimeInfo();
      app.exit(exitCode);
    }
  })();
  return quitPromise;
}

async function startApplication() {
  const { createApp } = await import(pathToFileURL(path.join(applicationRoot, 'server', 'app.mjs')).href);
  if (quitting) return;
  const bundledSeed = path.join(applicationRoot, 'data', 'seed.json');
  ledger = createApp({
    dataDir,
    seedPath: fs.existsSync(bundledSeed) ? bundledSeed : null,
    distDir: path.join(applicationRoot, 'dist'),
  });
  server = ledger.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  if (quitting) return;
  serverOrigin = `http://127.0.0.1:${server.address().port}`;

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]));
  } else {
    Menu.setApplicationMenu(null);
  }
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const iconPath = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const options = {
    title: '商品账单',
    width: 1440,
    height: 960,
    minWidth: 900,
    minHeight: 650,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f7f8fa',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  };
  if (fs.existsSync(iconPath)) options.icon = iconPath;
  window = new BrowserWindow(options);
  const currentWindow = window;
  currentWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  currentWindow.webContents.on('will-navigate', (event, targetURL) => {
    if (!isApplicationURL(targetURL)) event.preventDefault();
  });
  currentWindow.webContents.on('will-redirect', (event, targetURL) => {
    if (!isApplicationURL(targetURL)) event.preventDefault();
  });
  currentWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  currentWindow.webContents.on('page-title-updated', event => {
    event.preventDefault();
    currentWindow.setTitle('商品账单');
  });
  currentWindow.webContents.on('render-process-gone', (_event, details) => {
    if (!quitting) {
      dialog.showErrorBox('商品账单', `页面运行异常，软件将退出。请重新打开。\n${details.reason}`);
      app.quit();
    }
  });
  session.defaultSession.on('will-download', (event, item, contents) => {
    if (quitting || contents?.id !== currentWindow.webContents.id) {
      event.preventDefault();
      return;
    }
    const name = path.basename(item.getFilename());
    const extension = path.extname(name).toLowerCase();
    if (!['.xlsx', '.sqlite'].includes(extension)) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({
      title: extension === '.sqlite' ? '保存商品账单备份' : '导出商品账单',
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: [{ name: extension === '.sqlite' ? '商品账单数据库备份' : 'Excel 工作簿', extensions: [extension.slice(1)] }],
    });
  });
  currentWindow.once('ready-to-show', () => {
    if (!quitting) {
      currentWindow.show();
      currentWindow.focus();
    }
  });
  currentWindow.on('closed', () => {
    window = null;
    app.quit();
  });
  await currentWindow.loadURL(`${serverOrigin}/${initialPage}`);
  if (quitting || currentWindow.isDestroyed()) return;
  fs.mkdirSync(path.dirname(runtimeInfoFile), { recursive: true });
  fs.writeFileSync(runtimeInfoFile, JSON.stringify({
    pid: process.pid,
    port: server.address().port,
    url: `${serverOrigin}/${initialPage}`,
    dataDir,
    ready: true,
  }, null, 2), 'utf8');
  wroteRuntimeInfo = true;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });
  app.on('before-quit', event => {
    event.preventDefault();
    void exitApplication();
  });
  app.on('window-all-closed', () => app.quit());
  process.once('SIGINT', () => app.quit());
  process.once('SIGTERM', () => app.quit());
  app.whenReady().then(() => {
    startup = startApplication();
    return startup;
  }).catch(error => {
    console.error('商品账单启动失败：', error);
    if (!quitting) dialog.showErrorBox('商品账单启动失败', `无法打开商品账单。\n${error.message}`);
    app.quit();
  });
}
