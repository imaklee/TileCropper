# 更新日志

## 0.3.0 — 2026-12-24（首个公开版本）

**品牌与界面**

- 应用图标（exe / 安装包 / 任务栏 / 标题栏）统一为蓝色立方体；顶栏品牌区为内联 Tabler `cube` 图标 +「TileCropper」字标（无副标题）；启动遮罩显示立方体 + TileCropper + 副标题 + 加载提示。
- 软件名称 TileCropper，副标题中文「等距双网格地形编辑器」/ 英文「Isometric Dual-Grid Terrain Editor」；窗口标题随界面语言同步。
- 哑光工业暗色主题、Tabler 线性图标、五类按钮与统一字体层级；右侧检查器 / 导出 / 图例统计面板可收起；最小窗口 1024×640 下顶栏自动收为纯图标，两种语言均不溢出。

**多语言**

- 新增 `.po` 本地化：`src/locales/zh-CN.po`（基准，287 条）与 `src/locales/en.po`（287 条），零依赖运行时 `src/js/i18n.js`。
- 默认简体中文；顶栏语言下拉可切换 English，界面、节点标题、检查器、状态栏、提示、文档标题与原生窗口标题即时更新，选择持久化到存档 `lang` 键，重启保持。
- 新增 `npm run i18n:check` 校验词条文件头、占位符、双语键对齐与源码 msgid 覆盖率。

**编辑与渲染**

- 节点图：12 种节点、引脚类型校验、防环、改接与删除；撤销 / 重做、框选 / 多选、复制、自动整理、适应视图。
- 三种预览视图（变换对比 / 16 掩码 / 仅地图）、16 掩码槽位矩阵与编号、瓦片悬停 / 点击联动检查器。
- 导出 4×4 掩码图集 PNG（64×32 / 128×64 / 256×128 / 512×256）与单图 ZIP；导出像素与原型 `doc/terrain_tilecropper_v3.html` 逐字节一致。
- WebView2 统一使用 `--disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader`（关闭 GPU 合成 + 软件 WebGL），修复原生 `<select>` 下拉不可见、启动黑屏与拖动卡顿。
- 画布右键只弹出应用内「添加节点」菜单，抑制浏览器原生右键菜单。

**测试**

- `npm test`（浏览器模式 e2e，211 项）、`npm run test:parity`（导出保真度，9 项，0 字节差异）、`npm run test:app`（真机 WebView2，40 项）。

---

# Changelog

## 0.3.0 — 2026-12-24 (first public release)

**Brand and UI**

- App icons (exe, installer, taskbar, title bar) unified as a blue cube; the top-bar brand area shows an inline Tabler `cube` icon plus the "TileCropper" wordmark (no subtitle); the boot splash shows the cube, TileCropper, the subtitle and a loading message.
- Product name TileCropper; subtitle "等距双网格地形编辑器" (Chinese) / "Isometric Dual-Grid Terrain Editor" (English); the window title follows the interface language.
- Matte industrial dark theme, Tabler line icons, five button variants and a consistent type scale; collapsible inspector / export / stats panel; below 1120 px the top bar collapses to icon-only buttons so both languages fit at the 1024×640 minimum window size.

**Localization**

- New `.po` localization: `src/locales/zh-CN.po` (base, 287 entries) and `src/locales/en.po` (287 entries), with a zero-dependency runtime in `src/js/i18n.js`.
- Simplified Chinese by default; the top-bar language menu switches to English, updating the UI, node titles, inspector, status bar, notices, document title and native window title immediately; the choice is persisted in the `lang` store key and restored on restart.
- New `npm run i18n:check` validates `.po` headers, placeholders, key parity between locales and source msgid coverage.

**Editing and rendering**

- Node graph: 12 node types, typed pins, cycle prevention, re-wiring and deletion; undo / redo, marquee / multi-select, duplicate, auto arrange, fit view.
- Three preview views (Compare / 16 Masks / Map Only), 16-mask slot matrix with indices, tile hover / click synced with the inspector.
- Export 4×4 mask atlas PNG (64×32, 128×64, 256×128, 512×256) and tile ZIP; exported pixels are byte-identical to the prototype `doc/terrain_tilecropper_v3.html`.
- WebView2 always runs with `--disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader` (GPU compositing off + software WebGL), fixing invisible native `<select>` popups, blank startup windows and sluggish dragging.
- Right-clicking the canvas shows only the in-app add-node menu; the browser context menu is suppressed.

**Tests**

- `npm test` (browser-mode e2e, 211 checks), `npm run test:parity` (export fidelity, 9 checks, 0-byte difference), `npm run test:app` (real WebView2, 40 checks).
