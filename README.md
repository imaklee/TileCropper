<div align="center">

# TileCropper

**Isometric Dual-Grid Terrain Editor · 等距双网格地形编辑器**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)](#下载与运行)
[![Version](https://img.shields.io/badge/Version-0.3.0-informational)](CHANGELOG.md)

</div>

![TileCropper 变换对比视图](docs/screenshots/app-compare.png)

[简体中文](#简体中文) · [English](#english)

---

## 简体中文

**TileCropper** 是一个基于 [Tauri v2](https://tauri.app) 的 Windows 桌面应用，用节点图的方式组合等距（2:1）双网格地表材质与 16 掩码，在 WebGL 中实时预览，并导出 4×4 掩码图集 PNG 或 16 张单图 ZIP。界面提供简体中文与 English 双语（`.po` 词条文件），导出像素与原始原型 `doc/terrain_tilecropper_v3.html` 逐字节一致。

### 功能特性

- **节点图编辑**：12 种节点——地形、形状掩码、噪声掩码、手绘掩码、掩码运算、填充、图层、掩码混合、地形过渡、地表质感、地图输出、16 掩码图集输出；引脚类型校验、防环、可改接与删除。
- **实时 WebGL 预览**：三种视图（变换对比 / 16 掩码 / 仅地图），16 掩码矩阵带槽位底、细框与 0–15 编号；悬停显示格点 / 掩码瓦片信息，点击瓦片高亮并联动检查器；预览缩放（− / 适配 / +）。
- **导出**：4×4 掩码图集 PNG（64×32 / 128×64 / 256×128 / 512×256 四档，透明背景）与单图 ZIP（16 张 `tile_<x><y>_<掩码>.png`）；统一走系统保存对话框，取消与失败均有应用内提示。
- **工程文件**：节点图 JSON 另存为 / 打开（系统对话框，默认 `tilecropper_graph.json`）；内置参考图、海岸线、生态区、空白画布四个示例；图、视图与面板尺寸自动保存，重启恢复。
- **编辑体验**：撤销 / 重做（上限 80 步）、框选与多选、复制、全选、自动整理（输入 / 处理 / 输出三列）、适应视图；画布空白处右键 / 双击添加节点（搜索 + 分类 + 键盘导航），右键只显示应用内添加节点菜单。
- **界面**：哑光工业暗色主题；蓝色立方体品牌标志与应用图标；Tabler Icons 线性图标；右侧检查器 / 导出 / 图例统计面板可收起；顶栏按 1120 px 以下自动收为纯图标，最小窗口 1024×640 不溢出。
- **多语言**：默认简体中文，顶栏语言下拉即时切换 English；界面、节点标题、检查器、状态栏、提示、文档标题与原生窗口标题同步更新，选择持久化保存。
- **运行体验**：启动先显示加载遮罩（蓝色立方体 + TileCropper + 副标题 + 加载提示），首屏求值与渲染完成后淡出；WebView2 统一关闭 GPU 合成并走 SwiftShader 软件 WebGL，规避部分机器 D3D11 路径挂起黑屏与原生下拉菜单不可见的问题。

### 界面截图

| 变换对比视图 | 16 掩码视图 | English 界面 |
|---|---|---|
| ![变换对比](docs/screenshots/app-compare.png) | ![16 掩码](docs/screenshots/app-16masks.png) | ![English](docs/screenshots/app-en.png) |

### 下载与运行

从本仓库的 **Releases** 页面下载构建产物，或按下方「从源码构建」自行编译：

- **安装版**：`TileCropper_0.3.0_x64-setup.exe`（简体中文 NSIS 向导），安装后从开始菜单 / 桌面启动。
- **便携版**：`tilecropper.exe`，直接双击运行。

系统要求：Windows 10 / 11 x64，WebView2 Runtime（Windows 11 自带；Windows 10 可安装 Evergreen Runtime）。

> 安装包未做代码签名，首次运行 Windows SmartScreen 可能提示「未知发布者」，选择「更多信息 → 仍要运行」即可。

### 操作说明

| 操作 | 方式 |
|---|---|
| 平移画布 | 空白处左键拖动；按住空格拖动；中键 / 右键拖动；悬浮工具条「平移」 |
| 缩放画布 | 滚轮（Ctrl+滚轮更精细）；状态栏 − % +；悬浮工具条 ±；`F` 或顶栏「适应视图」 |
| 添加节点 | 顶栏「添加节点」，或在画布空白处右键 / 双击 → 搜索或选分类 → 方向键 / 回车确认，`Esc` 取消 |
| 连线 / 改接 | 从引脚拖到兼容引脚（类型不符或成环会被拒绝并提示）；拖动已连线的输入引脚可改接；选中连线后 `Del` 删除 |
| 选择 | 单击节点；空白拖动框选；`Shift` 加选；`Ctrl+A` 全选；点空白或 `Esc` 取消 |
| 编辑节点 | 下拉、颜色、滑块、数值输入（等宽右对齐）、开关、手绘掩码（点击 / 拖动格点、填满、清空）、噪声种子骰子 |
| 撤销 / 重做 | 顶栏按钮；`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` |
| 复制 / 删除 | `Ctrl+D` 复制选中节点；`Del` / `Backspace` 删除选中节点或连线 |
| 面板布局 | 拖动中间竖向分隔条调整画布 / 面板宽度；拖动预览与面板间横向分隔条调整高度；顶栏最右按钮收起 / 展开右侧面板 |
| 切换预览视图 | 预览区顶部「变换对比 / 16 掩码 / 仅地图」；预览区右上 − / 适配 / + 调整预览缩放 |
| 悬停 / 选中瓦片 | 预览中悬停地图格点或掩码瓦片，状态栏与预览状态行显示信息；点击瓦片高亮并在检查器显示详情 |
| 保存 / 载入 JSON | 顶栏「保存」「载入」，默认文件名 `tilecropper_graph.json` |
| 导出 | 在「16 掩码图集输出」节点点击「导出图集 PNG」/「单图 ZIP」，或在右侧「导出」Tab 选择瓦片尺寸后导出 |
| 自动保存 | 无需手动保存；状态栏显示 已保存 / 未保存 / 保存中… |
| 界面语言 | 顶栏语言下拉（简体中文 / English），切换后立即生效并记住选择 |

### 从源码构建

环境要求（Windows）：

- Node.js 22+ 与 npm
- Rust 稳定版（≥ 1.94，`x86_64-pc-windows-msvc` 工具链，可用 `rustup` 安装）
- Visual Studio 2022「使用 C++ 的桌面开发」工作负载 + Windows SDK 10（提供 MSVC 链接器）
- WebView2 Runtime

```bash
npm install
npm run build
```

构建产物位于 `src-tauri/target/release/`：`tilecropper.exe` 与 `bundle/nsis/TileCropper_0.3.0_x64-setup.exe`。

| 命令 | 说明 |
|---|---|
| `npm install` | 安装 Tauri CLI 与官方 JS 插件包（api、plugin-dialog、plugin-fs、plugin-store） |
| `npm run dev` | 启动开发模式（`tauri dev`，直接提供 `src/`） |
| `npm run dev:debug` | 开发模式并开放 WebView2 调试端口（默认 9222，可用 `TILECROPPER_DEBUG_PORT` 指定，仅调试构建） |
| `npm run build` | 发布构建（便携版 exe + NSIS 安装包） |
| `npm run sync-vendor` | 把 `@tauri-apps/*` 的 ESM 运行时代码同步到 `src/vendor`（升级依赖后执行） |
| `npm run i18n:check` | 校验 `.po` 词条与源码 msgid 覆盖率 |
| `node scripts/make-icon.mjs` | 重新生成图标源 `assets/icon-source.png`，再执行 `npx tauri icon assets/icon-source.png` 导出 `src-tauri/icons/` |

> 若终端存在 HTTP 代理环境变量导致 cargo 拉取 crates 卡住，构建前先清除 `http_proxy / https_proxy / HTTP_PROXY / HTTPS_PROXY / ALL_PROXY`；依赖已缓存后可加 `CARGO_NET_OFFLINE=true` 离线构建。

### 多语言与词条

- 词条位于 `src/locales/zh-CN.po`（基准：`msgid` 为简体中文原文）与 `src/locales/en.po`（英文），当前各 287 条。
- 运行时由零依赖的 `src/js/i18n.js` 解析 `.po` 文件，支持 `%s` / `%d` / `%%` 占位符；界面静态文案通过 `data-i18n` 与 `title` / `aria-label` / `placeholder` 属性标注，动态文案调用 `t()`。
- 新增或修改界面文案后，同步更新两个 `.po` 文件并运行 `npm run i18n:check`（校验文件头、重复 msgid、空译文、占位符一致、英文无中日韩字符、双语键对齐、源码 msgid 覆盖率）。

### 自动化测试

测试不依赖第三方测试框架，直接通过 Chrome DevTools Protocol 驱动无头 Chrome 或真实 WebView2。

| 命令 | 内容 | 说明 |
|---|---|---|
| `npm test` | 浏览器模式全量 e2e（211 项） | 无头 Chrome + 本地静态服务器；覆盖布局、示例、节点编辑、撤销 / 重做、自动保存、JSON 读写、导出、多语言、右键菜单等；结果写入 `tests/output/e2e_browser.json` |
| `npm run test:parity` | 导出保真度对照（9 项） | 同时加载原型 `doc/terrain_tilecropper_v3.html` 与重构版，对参考图 / 生态区 × 128 / 256 × 图集 / ZIP 解码逐字节对比（要求 0 字节差异）；结果写入 `tests/output/parity.json` |
| `npm run test:app` | 真机 WebView2 全量验收（40 项，Windows） | 自动启停 `dev:debug` 实例，通过 CDP 验证真实 plugin-store 落盘与重启恢复、真实 JSON 往返、真实 PNG / ZIP 导出、三视图渲染、原生下拉、右键菜单、中英文切换与原生窗口标题；结果写入 `tests/output/s5_real_probe.json` |

浏览器测试需要本机有可用的 Chrome / Chromium：

- 设置环境变量 `CHROME_PATH` 指向浏览器可执行文件；或
- 将便携版 Chrome 放到 `tools/chrome-win64/chrome.exe`（该目录已被 `.gitignore` 忽略）。

```powershell
$env:CHROME_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
npm test
npm run test:parity
```

`npm run test:app` 仅在 Windows 上运行，需要完整的 Rust / WebView2 开发环境；脚本默认追加 `--no-sandbox` 以适配受限自动化会话（可用 `TILECROPPER_DEBUG_EXTRA_ARGS` 覆盖，仅调试构建读取），并会临时备份、结束后还原已有存档文件。

### 项目结构

```
src/                        前端静态资源（tauri.conf.json 的 frontendDist）
  index.html                页面结构（无内联脚本；含启动加载遮罩）
  styles/app.css            样式与设计变量
  locales/                  .po 词条（zh-CN.po 基准 / en.po 英文）
  vendor/                   官方 Tauri JS ESM 运行时（sync-vendor 生成）
  js/                       原生 ES Modules：main / i18n / config / graph / eval / shaders / gl-renderer /
                            preview / node-dom / graph-view / panel / menu / ui / hooks / history /
                            samples / store / platform / exporter / png
src-tauri/                  Rust 桌面外壳（Tauri v2 + dialog / fs / store 插件）
  tauri.conf.json           窗口、CSP、NSIS 打包配置
  src/lib.rs                插件注册、主窗口创建、WebView2 启动参数
  capabilities/             最小权限声明
  icons/                    应用图标
scripts/                    sync-vendor.mjs、dev-debug.mjs、make-icon.mjs、i18n-check.mjs
tests/                      零依赖自动化测试（cdp.mjs、formats.mjs、e2e.mjs、parity.mjs、real.mjs）
doc/                        v3 原型（只读参照，用于保真度对照）与 v1 原型
assets/                     图标源文件
docs/screenshots/           README 截图
```

### 技术栈

- **外壳**：Tauri v2（Rust），官方插件 `@tauri-apps/plugin-dialog`、`plugin-fs`、`plugin-store`
- **前端**：原生 HTML / CSS / JavaScript（ES Modules），不引入框架或打包器
- **渲染**：WebGL 1.0 / GLSL ES 1.00，自研 PNG 编码（`CompressionStream('deflate')`）与 ZIP（store 模式）打包
- **多语言**：`.po` 词条 + 零依赖运行时
- **测试**：Node.js + CDP，无第三方依赖

### 数据与存档路径

- 自动保存（`@tauri-apps/plugin-store`）：`%APPDATA%\com.tilecropper.desktop\tilecropper.json`，键为 `graph`（节点图 JSON 字符串）、`view`（`{x, y, k}` 平移缩放）、`pw`（预览宽度百分比）、`ph`（预览高度百分比）、`lang`（界面语言代码 `zh-CN` / `en`）。
- 浏览器调试模式（无 Tauri 运行时）回退到 `localStorage` 键 `tilecropper.store.v3`。
- 默认文件名：`tilecropper_graph.json`、`tilecropper_atlas_<w>x<h>.png`、`tilecropper_tiles_<w>x<h>.zip`。

### 已知事项

- 仅支持 Windows 10 / 11 x64；NSIS 安装包未签名。
- 发布版与调试版统一使用 `--disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader`（关闭 GPU 合成 + SwiftShader 软件 WebGL）：规避部分机器 D3D11 路径挂起黑屏与 GPU 合成下原生 `<select>` 下拉不可见；画布平移与节点拖动实测约 73–77 fps，极端大图导出速度取决于 CPU。
- `doc/terrain_tilecropper_v3.html` 为只读参照原型，不随界面迭代同步；导出保真度以其为准（`u_export=1` 时透明区 RGB 保持原型 `(16, 21, 28)/255`，预览背景为 `(21, 22, 26)/255` 即 `#15161A`）。
- 英文词条为人工整理，如个别术语与你的习惯不同，直接修改 `src/locales/en.po` 并运行 `npm run i18n:check` 即可，无需改动代码。

### 致谢

- [Tauri](https://tauri.app) — 桌面外壳与官方插件（MIT / Apache-2.0）
- [Tabler Icons](https://tabler.io/icons) — 界面线性图标（MIT）
- 原始 v3 原型 `doc/terrain_tilecropper_v3.html` 的设计与着色器实现

### 开源协议

本项目基于 [MIT License](LICENSE) 开源，Copyright (c) 2026 TileCropper contributors。

---

## English

**TileCropper** is a Windows desktop application built with [Tauri v2](https://tauri.app). It combines isometric (2:1) dual-grid terrain materials and 16 masks in a node graph, previews the result in real time with WebGL, and exports a 4×4 mask atlas PNG or a ZIP of 16 single tiles. The interface ships in Simplified Chinese and English (`.po` catalogs), and exported pixels are byte-identical to the original prototype `doc/terrain_tilecropper_v3.html`.

### Features

- **Node graph**: 12 node types — Terrain, Shape Mask, Noise Mask, Paint Mask, Mask Ops, Fill, Layer, Mask Blend, Terrain Transition, Surface Texture, Map Output, and 16-Mask Atlas Output; typed pins, cycle prevention, re-wiring and deletion.
- **Real-time WebGL preview**: three views (Compare / 16 Masks / Map Only); the 16-mask matrix has slot backing, thin borders and 0–15 indices; hover shows cell / mask tile details, clicking a tile highlights it and syncs the inspector; preview zoom (− / Fit / +).
- **Export**: 4×4 mask atlas PNG (64×32, 128×64, 256×128, 512×256; transparent background) and a tile ZIP (16 files named `tile_<x><y>_<mask>.png`); all writes go through native save dialogs, with in-app notices for cancel and failure.
- **Projects**: save / open node graph JSON via native dialogs (default `tilecropper_graph.json`); four built-in samples (Reference, Coastline, Biome, Blank); graph, view transform and panel sizes are auto-saved and restored on restart.
- **Editing**: undo / redo (up to 80 steps), marquee and multi-select, duplicate, select all, auto arrange (inputs / processing / outputs columns), fit view; right-click or double-click empty canvas to add a node (search + categories + keyboard navigation); right-click shows only the in-app add-node menu.
- **Interface**: matte industrial dark theme; blue cube brand mark and app icon; Tabler line icons; collapsible inspector / export / stats panel; the top bar collapses to icon-only buttons below 1120 px so both languages fit at the 1024×640 minimum window size.
- **Localization**: Simplified Chinese by default, English selectable from the top-bar language menu; UI, node titles, inspector, status bar, notices, document title and native window title update immediately, and the choice is persisted.
- **Startup**: a loading splash (blue cube + TileCropper + subtitle + loading message) is shown first and fades out once the first evaluation and render complete; WebView2 always runs with GPU compositing disabled and SwiftShader software WebGL to avoid blank windows on machines where the D3D11 path stalls and invisible native `<select>` popups.

### Screenshots

| Compare view | 16 Masks view | English UI |
|---|---|---|
| ![Compare](docs/screenshots/app-compare.png) | ![16 Masks](docs/screenshots/app-16masks.png) | ![English](docs/screenshots/app-en.png) |

### Download and run

Grab a build from the **Releases** page of this repository, or compile it yourself (see "Build from source"):

- **Installer**: `TileCropper_0.3.0_x64-setup.exe` (Simplified Chinese NSIS wizard).
- **Portable**: `tilecropper.exe`, run it directly.

Requirements: Windows 10 / 11 x64 with WebView2 Runtime (included in Windows 11; install the Evergreen Runtime on Windows 10).

> The installer is not code-signed, so Windows SmartScreen may warn about an unknown publisher on first launch. Choose "More info → Run anyway".

### Usage

| Action | How |
|---|---|
| Pan canvas | Drag empty canvas with the left button; hold Space and drag; middle / right button drag; "Pan" on the floating toolbar |
| Zoom canvas | Mouse wheel (Ctrl + wheel for finer steps); status bar − % +; floating toolbar ±; `F` or "Fit View" |
| Add node | "Add Node" in the top bar, or right-click / double-click empty canvas → search or pick a category → arrow keys / Enter, `Esc` to cancel |
| Connect / rewire | Drag from a pin to a compatible pin (wrong type or cycles are rejected with a notice); drag a connected input pin to rewire; select a wire and press `Del` |
| Selection | Click a node; drag a marquee on empty canvas; `Shift` adds; `Ctrl+A` selects all; click empty canvas or press `Esc` to clear |
| Edit nodes | Dropdowns, color swatches, sliders, numeric inputs (monospaced, right-aligned), toggles, paint mask (click / drag cells, Fill all, Clear), noise seed dice |
| Undo / redo | Top-bar buttons; `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` |
| Duplicate / delete | `Ctrl+D` duplicates selected nodes; `Del` / `Backspace` deletes selected nodes or wires |
| Panel layout | Drag the vertical splitter between canvas and panel; drag the horizontal splitter between preview and panel; toggle the right panel from the last top-bar button |
| Switch preview view | "Compare / 16 Masks / Map Only" at the top of the preview; − / Fit / + at the top-right of the preview |
| Hover / select tiles | Hover map cells or mask tiles to show details in the status bar and preview status line; click a tile to highlight it and show details in the inspector |
| Save / load JSON | "Save" / "Load" in the top bar, default file name `tilecropper_graph.json` |
| Export | Click "Export Atlas PNG" / "Tile ZIP" on the "16-Mask Atlas Output" node, or pick a tile size in the "Export" tab and export |
| Auto save | No manual saving needed; the status bar shows Saved / Unsaved / Saving… |
| Language | Top-bar language menu (简体中文 / English); applies immediately and is remembered |

### Build from source

Requirements (Windows):

- Node.js 22+ and npm
- Stable Rust (≥ 1.94, `x86_64-pc-windows-msvc` toolchain, installable via `rustup`)
- Visual Studio 2022 "Desktop development with C++" workload + Windows SDK 10 (for the MSVC linker)
- WebView2 Runtime

```bash
npm install
npm run build
```

Outputs go to `src-tauri/target/release/`: `tilecropper.exe` and `bundle/nsis/TileCropper_0.3.0_x64-setup.exe`.

| Command | Description |
|---|---|
| `npm install` | Install the Tauri CLI and official JS plugins (api, plugin-dialog, plugin-fs, plugin-store) |
| `npm run dev` | Start the dev app (`tauri dev`, serves `src/` directly) |
| `npm run dev:debug` | Dev app with a WebView2 debug port (default 9222, override with `TILECROPPER_DEBUG_PORT`; debug builds only) |
| `npm run build` | Release build (portable exe + NSIS installer) |
| `npm run sync-vendor` | Copy the `@tauri-apps/*` ESM runtime into `src/vendor` (run after upgrading dependencies) |
| `npm run i18n:check` | Validate `.po` catalogs and source msgid coverage |
| `node scripts/make-icon.mjs` | Regenerate the icon source `assets/icon-source.png`, then run `npx tauri icon assets/icon-source.png` to rebuild `src-tauri/icons/` |

> If cargo stalls downloading crates, clear the `http_proxy / https_proxy / HTTP_PROXY / HTTPS_PROXY / ALL_PROXY` environment variables before building; once dependencies are cached you can build offline with `CARGO_NET_OFFLINE=true`.

### Localization

- Catalogs live in `src/locales/zh-CN.po` (base catalog: `msgid` is the Simplified Chinese source text) and `src/locales/en.po` (English), 287 entries each.
- A zero-dependency runtime in `src/js/i18n.js` parses the `.po` files at load time and supports `%s` / `%d` / `%%` placeholders. Static UI text is tagged with `data-i18n` and `title` / `aria-label` / `placeholder` attributes; dynamic text calls `t()`.
- After adding or changing UI text, update both `.po` files and run `npm run i18n:check` (checks headers, duplicate msgids, empty translations, placeholder parity, no CJK / full-width characters in English, key parity between locales, and source msgid coverage).

### Automated tests

Tests use no third-party test framework: they drive headless Chrome or the real WebView2 through the Chrome DevTools Protocol.

| Command | Scope | Description |
|---|---|---|
| `npm test` | Browser-mode e2e (211 checks) | Headless Chrome + local static server; covers layout, samples, node editing, undo / redo, autosave, JSON I/O, export, localization, context menu and more; writes `tests/output/e2e_browser.json` |
| `npm run test:parity` | Export fidelity (9 checks) | Loads both the prototype `doc/terrain_tilecropper_v3.html` and this build, exports reference / biome samples at 128 and 256 as atlas and ZIP, decodes and compares pixels byte by byte (requires 0-byte difference); writes `tests/output/parity.json` |
| `npm run test:app` | Real WebView2 acceptance (40 checks, Windows) | Starts and stops a `dev:debug` instance and verifies real plugin-store persistence across restarts, real JSON round-trips, real PNG / ZIP export, three-view rendering, native dropdowns, context menu, zh / en switching and the native window title via CDP; writes `tests/output/s5_real_probe.json` |

Browser tests need a local Chrome / Chromium:

- Set `CHROME_PATH` to the browser executable, or
- Place a portable Chrome at `tools/chrome-win64/chrome.exe` (ignored by `.gitignore`).

```powershell
$env:CHROME_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
npm test
npm run test:parity
```

`npm run test:app` runs on Windows only and needs the full Rust / WebView2 toolchain. The script appends `--no-sandbox` by default for restricted automation sessions (override with `TILECROPPER_DEBUG_EXTRA_ARGS`; debug builds only) and temporarily backs up and restores the existing store file.

### Project structure

```
src/                        Frontend static assets (tauri.conf.json frontendDist)
  index.html                Page markup (no inline scripts; includes the boot splash)
  styles/app.css            Styles and design tokens
  locales/                  .po catalogs (zh-CN.po base / en.po English)
  vendor/                   Official Tauri JS ESM runtime (generated by sync-vendor)
  js/                       Vanilla ES modules: main / i18n / config / graph / eval / shaders / gl-renderer /
                            preview / node-dom / graph-view / panel / menu / ui / hooks / history /
                            samples / store / platform / exporter / png
src-tauri/                  Rust desktop shell (Tauri v2 + dialog / fs / store plugins)
  tauri.conf.json           Window, CSP and NSIS bundle configuration
  src/lib.rs                Plugin registration, main window creation, WebView2 launch flags
  capabilities/             Minimal permission set
  icons/                    App icons
scripts/                    sync-vendor.mjs, dev-debug.mjs, make-icon.mjs, i18n-check.mjs
tests/                      Zero-dependency tests (cdp.mjs, formats.mjs, e2e.mjs, parity.mjs, real.mjs)
doc/                        v3 prototype (read-only reference for fidelity tests) and v1 prototype
assets/                     Icon source image
docs/screenshots/           README screenshots
```

### Tech stack

- **Shell**: Tauri v2 (Rust) with the official `@tauri-apps/plugin-dialog`, `plugin-fs` and `plugin-store` plugins
- **Frontend**: vanilla HTML / CSS / JavaScript (ES modules), no framework or bundler
- **Rendering**: WebGL 1.0 / GLSL ES 1.00, custom PNG encoder (`CompressionStream('deflate')`) and ZIP writer (stored entries)
- **Localization**: `.po` catalogs + zero-dependency runtime
- **Tests**: Node.js + CDP, no third-party dependencies

### Data and storage

- Auto save (`@tauri-apps/plugin-store`): `%APPDATA%\com.tilecropper.desktop\tilecropper.json`, keys `graph` (graph JSON string), `view` (`{x, y, k}` pan / zoom), `pw` (preview width percent), `ph` (preview height percent), `lang` (`zh-CN` / `en`).
- Browser debug mode (without the Tauri runtime) falls back to the `localStorage` key `tilecropper.store.v3`.
- Default file names: `tilecropper_graph.json`, `tilecropper_atlas_<w>x<h>.png`, `tilecropper_tiles_<w>x<h>.zip`.

### Notes

- Windows 10 / 11 x64 only; the NSIS installer is not code-signed.
- Both release and debug builds run with `--disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader` (GPU compositing off + SwiftShader software WebGL) to avoid blank windows on machines where the D3D11 path stalls and invisible native `<select>` popups under GPU compositing. Canvas panning and node dragging measure roughly 73–77 fps; very large exports depend on CPU speed.
- `doc/terrain_tilecropper_v3.html` is a read-only reference prototype that does not follow UI iterations; export fidelity is defined by it (`u_export=1` keeps the prototype's `(16, 21, 28)/255` in transparent pixels, while the preview background is `(21, 22, 26)/255`, i.e. `#15161A`).
- English entries are hand-maintained; if a term does not fit your preference, edit `src/locales/en.po` and run `npm run i18n:check` — no code changes needed.

### Credits

- [Tauri](https://tauri.app) — desktop shell and official plugins (MIT / Apache-2.0)
- [Tabler Icons](https://tabler.io/icons) — UI line icons (MIT)
- The original v3 prototype `doc/terrain_tilecropper_v3.html` for its design and shader implementation

### License

[MIT](LICENSE) © 2026 TileCropper contributors
