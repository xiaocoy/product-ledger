# 商品账单（Product Ledger）

一款面向球鞋、潮牌、服饰等个人二转卖家的**本地离线桌面记账软件**。数据全部保存在本机 SQLite 数据库中，无需注册账号、不依赖云端服务，开箱即用。

- **技术栈**：Electron + React 19 + TypeScript + Vite + Express 5 + Node.js 内置 `node:sqlite` + ECharts 6
- **支持平台**：Windows 10/11 (x64)、macOS (Apple Silicon `arm64` / Intel `x64`)
- **账务精度**：底层全量使用整数“分”与 `BigInt` 汇总，避免浮点误差

---

## 核心功能

软件包含 5 个核心页面，支持**多年度账单**切换与独立新建：

1. **年度概览**
   - 实时汇总当前年份的经营损益、库存资产、净现金流与销售占比图表。
   - 展示总利润、资金回报率（加权 ROI）、销售净利率、综合 ROI、售罄率与压货占比。
   - 当存在超期未售积压库存时，自动展示轻提示并支持一键跳转筛选。
2. **商品明细**
   - **逐件独立管理**：每条记录代表一件实物商品，同货号/同尺码互不合并；支持**按款归组**与**逐件列表**两种视图切换。
   - **高频录单优化**：支持新增时按同尺码多件或多尺码混买批量录入（共享相同单件进价与返利，每件独立建行）、复制同款与连续录入、未售商品在确认弹窗内一步补齐售价与运费并选择销售平台（得物 / 闲鱼）。
   - **批量操作**：无复选框简洁表格，进入批量模式支持点击/Shift 连选、批量填进价/返利/售价、**按总运费均摊（按分精确平摊，无尾差）**或按单件填运费、批量标记已出售。
   - **查验退回处理**：未售商品查验未通过时，可一键选择“退回手里（继续转卖，保留原添加时间）”或“退回原渠道（退货退款并移除，进价与返利同步冲销不重复扣减）”，来回运费自动记入意外损失。
   - **库存积压提醒**：记录每件商品的添加时间，未售商品超过自定义天数（默认 35 天，可随时修改）自动标出橙色积压标签，支持一键筛选积压商品。
3. **额外收支**
   - 统一管理商品交易以外的**额外收入**（如服务费返还、平台补偿）与**意外损失**（如包材、退货运费、瑕疵扣款）。
   - 额外收入支持快捷关联已出售商品并自动带入货号备注，支持按类型、月份筛选与搜索。
4. **进货统计**
   - 按添加时间维度统计每日/区间的进货件数、投入净成本与走势趋势图。
5. **账单总览**
   - 跨全部已建年份汇总累计经营表现与各年度对比，支持快速跳转至对应年度。

---

## 账务与统计口径

- **空白与 0 严格区分**：空白表示待补充，显示为 `—`；`0` 表示明确为零，显示为 `0.00`。已出售商品要求进价、返利、售价、运费四项完整（`0` 为有效值）。
- **单件净成本** = `进价 − 返利`（未售商品返利待补时暂按进价计入库存净成本，并明确标注待补件数）。
- **单件利润** = `售价 − 净成本 − 运费`（仅已出售且四项金额完整时计入）；**单件 ROI** = `单件利润 ÷ 单件净成本`（净成本 > 0）。
- **总利润** = `销售利润 + 额外收入 − 意外损失`（允许为负数）。
- **金额加权比率**（先求和再相除，不直接平均百分比）：
  - **资金回报率（销售 ROI）** = `Σ完整已售利润 ÷ Σ完整已售净成本`
  - **销售净利率** = `Σ完整已售利润 ÷ Σ完整已售售价`
  - **综合 ROI** = `总利润 ÷ Σ完整已售净成本`
- **资金流水恒等式**：`累计净投入 = 已售净成本 + 库存净成本`；`净现金流 = 累计净回款 − 累计净投入 = 总利润 − 库存净成本`。

---

## 下载与安装（普通用户）

无需安装 Node.js 或配置环境，前往本仓库的 **Releases** 或 **Actions** 页面下载对应系统的压缩包即可：

### Windows (x64)
1. 下载 `ProductLedger-win32-x64.zip` 并**解压整个文件夹**（不要只单独拖出 `.exe`）。
2. 双击目录内的 **`商品账单.exe`** 即可打开（可右键创建桌面快捷方式）。
3. 首次运行若 Windows 弹出安全提示，点击 **“更多信息 → 仍要运行”** 即可。

### macOS (Apple Silicon / Intel)
1. M1/M2/M3/M4 芯片请下载 `ProductLedger-darwin-arm64.zip`，老款 Intel Mac 请下载 `ProductLedger-darwin-x64.zip`。
2. 解压后将 `ProductLedger.app` 拖入 **“应用程序”** 文件夹。
3. 由于个人开源软件未购买苹果开发者签名，首次打开若提示 **“已损坏，无法打开”**，请打开“终端”执行一次以下命令解除隔离属性：
   ```bash
   xattr -cr /Applications/ProductLedger.app
   ```

### 本机数据存储与备份
软件数据与程序文件分离，升级覆盖程序不会丢失历史账单：
- **Windows**：`%APPDATA%\ProductLedger\ledger.sqlite`
- **macOS**：`~/Library/Application Support/ProductLedger/ledger.sqlite`

支持在商品明细页右上角 **`更多`** 菜单中进行：
- **导出 Excel**：导出当前年份的商品明细、额外收入、意外损失三个工作表。
- **备份数据 / 恢复备份**：完整备份或恢复所有年份的 SQLite 数据库与提醒设置；恢复前系统会自动备份当前数据。

---

## 本地开发与打包

需要 **Node.js 24+**（使用内置 `node:sqlite`）。

```bash
# 1. 安装依赖
npm install

# 2. 桌面模式开发运行（需要先构建前端，或另开终端运行 vite）
npm run build
npm run desktop:dev

# 或以网页模式开发（前后端分离热更新）
npm start          # 启动本地 API 服务（默认 127.0.0.1:4318）
npm run dev        # 启动 Vite 前端开发服务器
```

### 运行测试
```bash
npm run typecheck  # TypeScript 类型检查
npm test           # 后端与核心模型单元测试
npm run test:ui    # DOM 集成测试
npm run test:e2e   # 隐藏 Electron 端到端测试（需先 npm run build）
```

> 自动化测试会自动创建临时隔离目录，不会修改你的真实本机账单。本地调试如需隔离数据，可设置环境变量 `LEDGER_DATA_DIR`。

### 打包桌面程序
```bash
# 打包当前平台的纯净分享版（不含本地 data/ 数据）
npm run desktop:package

# 指定目标平台与架构（macOS 打包建议在 macOS 环境或 GitHub Actions 中执行）
node scripts/package-desktop.mjs --clean --platform win32 --arch x64
node scripts/package-desktop.mjs --clean --platform darwin --arch arm64
```

### 使用 GitHub Actions 云端双平台构建
仓库已内置 [`.github/workflows/release.yml`](.github/workflows/release.yml)：
- **手动触发**：在 GitHub 仓库的 **Actions → Build Desktop Release → Run workflow** 点击运行，等待几分钟即可在产物中下载 Windows 与 macOS 安装包。
- **打标签自动发版**：推送 `v*` 版本标签（例如 `git tag v1.0.0 && git push origin v1.0.0`），会自动构建并发布到 GitHub **Releases** 页面。

---

## 目录结构

```text
├── desktop/        # Electron 主进程、退出生命周期管理与图标
├── server/         # Express 本地接口、SQLite 存储层、Excel 导入导出与单元测试
├── src/            # React + TypeScript 前端页面、组件与样式
├── scripts/        # 桌面打包脚本与 DOM / Electron 自动化验证脚本
├── public/         # 静态资源
└── .github/        # CI 与 Windows/macOS 双平台自动打包工作流
```

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
