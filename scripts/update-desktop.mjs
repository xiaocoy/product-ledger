import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopFolder = path.resolve(root, 'release', 'ProductLedger-win32-x64');
const appFolder = path.resolve(desktopFolder, 'resources', 'app');
if (!appFolder.startsWith(`${desktopFolder}${path.sep}`) || path.dirname(path.dirname(desktopFolder)) !== root) throw new Error('桌面更新目录不正确');
await fs.access(path.join(desktopFolder, '商品账单.exe'));
await fs.access(path.join(root, 'dist', 'index.html'));

// The packaged runtime is unchanged; update only the application resources.
const targetAssets = path.join(appFolder, 'dist', 'assets');
if (path.dirname(path.dirname(targetAssets)) !== appFolder) throw new Error('资源目录路径不正确');
await fs.rm(targetAssets, { recursive: true, force: true });
await fs.cp(path.join(root, 'dist', 'assets'), targetAssets, { recursive: true, force: true });
await fs.copyFile(path.join(root, 'public', 'favicon.svg'), path.join(appFolder, 'dist', 'favicon.svg'));
for (const name of ['app.mjs', 'store.mjs', 'excel.mjs', 'index.mjs', 'history.mjs']) {
  await fs.copyFile(path.join(root, 'server', name), path.join(appFolder, 'server', name));
}
for (const name of ['main.cjs', 'runtime.cjs', 'icon.ico', 'icon.png']) {
  await fs.copyFile(path.join(root, 'desktop', name), path.join(appFolder, 'desktop', name));
}
await fs.copyFile(path.join(root, 'dist', 'index.html'), path.join(appFolder, 'dist', 'index.html'));
const packagedDataDir = path.join(appFolder, 'data');
try {
  const packagedData = await fs.readdir(packagedDataDir);
  if (packagedData.some(name => name !== 'seed.json')) throw new Error('程序资源中存在不应打包的用户数据');
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
console.log(`桌面软件已更新：${path.join(desktopFolder, '商品账单.exe')}`);
