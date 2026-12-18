import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, 'release');

const cli = {
  platform: process.platform === 'darwin' ? 'darwin' : 'win32',
  arch: process.arch === 'arm64' ? 'arm64' : 'x64',
  includeSeed: false,
};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--platform') cli.platform = args[++i];
  else if (arg === '--arch') cli.arch = args[++i];
  else if (arg === '--include-seed') cli.includeSeed = true;
  else if (arg === '--clean') cli.includeSeed = false;
  else throw new Error(`未知打包参数：${arg}`);
}
if (!['win32', 'darwin'].includes(cli.platform)) throw new Error(`不支持的目标平台：${cli.platform}`);
if (!['x64', 'arm64'].includes(cli.arch)) throw new Error(`不支持的目标架构：${cli.arch}`);

const managedOutput = path.resolve(out, `ProductLedger-${cli.platform}-${cli.arch}`);
if (path.dirname(out) !== root || path.dirname(managedOutput) !== out) {
  throw new Error('打包输出目录必须位于当前项目的 release 目录内');
}
await fs.access(path.join(root, 'dist', 'index.html'));
await fs.access(path.join(root, 'desktop', 'main.cjs'));
const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));

function ignore(inputPath) {
  const normalized = inputPath.replaceAll('\\', '/');
  const normalizedRoot = root.replaceAll('\\', '/');
  const relative = normalized.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)
    ? normalized.slice(normalizedRoot.length + 1)
    : normalized.replace(/^\/+/, '');
  const top = relative.split('/')[0];
  if (['release', 'test-results', 'preview', 'src', 'scripts', '.git', '.github'].includes(top)) return true;
  if (top === 'data') {
    if (!cli.includeSeed) return true;
    if (relative !== 'data' && relative !== 'data/seed.json') return true;
  }
  if (/^node_modules\/(?:electron|@electron\/packager|\.bin)(?:\/|$)/.test(relative)) return true;
  if (/\.(?:test\.(?:mjs|cjs)|tsbuildinfo)$/.test(relative)) return true;
  if (/\.(?:cmd|ps1)$/.test(relative) && !relative.startsWith('node_modules/')) return true;
  if (['.gitignore', 'tsconfig.json', 'vite.config.ts', 'index.html', 'package-lock.json', 'LICENSE'].includes(relative)) return true;
  if (/^[^/]+\.md$/i.test(relative)) return true;
  return false;
}

const iconFile = cli.platform === 'win32'
  ? path.join(root, 'desktop', 'icon.ico')
  : path.join(root, 'desktop', 'icon.icns');

const folders = await packager({
  dir: root,
  out,
  name: 'ProductLedger',
  executableName: cli.platform === 'win32' ? '商品账单' : 'ProductLedger',
  platform: cli.platform,
  arch: cli.arch,
  electronVersion: packageJson.devDependencies.electron,
  appVersion: packageJson.version,
  ...(existsSync(iconFile) ? { icon: iconFile } : {}),
  asar: false,
  prune: true,
  overwrite: true,
  ignore,
  ...(cli.platform === 'win32' ? {
    win32metadata: {
      CompanyName: 'ProductLedger',
      FileDescription: '商品账单',
      ProductName: '商品账单',
      OriginalFilename: '商品账单.exe',
    },
  } : {}),
});

const packagedApp = cli.platform === 'darwin'
  ? path.join(folders[0], 'ProductLedger.app', 'Contents', 'Resources', 'app')
  : path.join(folders[0], 'resources', 'app');

await fs.access(path.join(packagedApp, 'dist', 'index.html'));
const packagedDataDir = path.join(packagedApp, 'data');
if (existsSync(packagedDataDir)) {
  const packagedDataFiles = await fs.readdir(packagedDataDir);
  const allowed = cli.includeSeed ? packagedDataFiles.every(name => name === 'seed.json') : packagedDataFiles.length === 0;
  if (!allowed) throw new Error('打包结果包含不应打包的用户数据、日志或备份');
}

if (cli.platform === 'win32') {
  const localesDir = path.join(folders[0], 'locales');
  const keepLocales = new Set(['zh-CN.pak', 'en-US.pak']);
  try {
    for (const name of await fs.readdir(localesDir)) {
      if (name.endsWith('.pak') && !keepLocales.has(name)) {
        await fs.unlink(path.join(localesDir, name));
      }
    }
  } catch { /* Ignore if locales directory is absent. */ }
}

const entryPath = cli.platform === 'darwin'
  ? path.join(folders[0], 'ProductLedger.app')
  : path.join(folders[0], '商品账单.exe');
console.log(`桌面软件已生成：${entryPath}`);
