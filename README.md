# 活板

活板是一款数据看板文档格式（`.hb`）与解析展示软件。内容由统一内容块构成，外部数据表驱动自动刷新，标注以公式叠加，输出绑定单一画布（新建时选 16:9 幻灯片或 A4 打印）。

> 当前进度：**v0.0.1（P8 打包）**。在 P7 导出/演示与 P7a 模板库/脚本编辑器基础上，打包了 **Python 3.13 嵌入式运行时 + 应用图标 + NSIS 安装器**：安装后无需本机 Python 即可运行，工具栏「示例」可一键打开内置销售数据演示文档。详细设计见 [docs/活板-技术设计-V2.md](docs/活板-技术设计-V2.md)。

## 功能特性

- 双画布：16:9 幻灯片（MVP 已实现画布渲染）/ 类 A4 打印（后续）
- 16:9 画布：1920×1080 逻辑基准 + scale 自适应 + 多页翻页 + 整体缩放（工具栏 ± / 适配 / Ctrl+滚轮）
- 三栏布局：左侧幻灯片缩略图/大纲（新增/切换/删除）· 中间画布 + 演讲者备注 · 右侧文档信息
- WYSIWYG：拖拽定位（归一化坐标持久化，可拖出画布边界）· 右下角手柄缩放块 · 双击文本就地编辑
- 版式件（P6）：页眉（可选右侧页码）、页脚、图题（图/表前缀 + 页内自动编号）、参考文献（每行一条自动 `[1]` 编号）；文字支持 `{page}` `{total}` `{title}` 占位符，展示时编译、编辑时显示原文、保存仍是原文——翻页/改标题/加页自动跟随；属 `layout` 层，数据刷新不影响；版式默认值存 `layout.json`；一键把本页页眉页脚应用到所有页
- 导出（P7）：**PPTX**——文字为原生可编辑文本框、分隔线为形状、图表/图片栅格化为 PNG 内嵌，演讲者备注写入备注页，纯标准库手写 OOXML（不引 python-pptx）；**PDF**——走独立打印视图 `window.print()`，矢量文字与图表、页尺寸 13.333in × 7.5in（在打印对话框选「另存为 PDF」）
- 演示模式（P7）：全屏播放当前文档，等比适配、方向键/空格/PageUp/PageDown/Home/End 翻页、`N` 切换演讲者备注、点击左 1/3 上一页右 2/3 下一页、`Esc`/`Q` 退出；复用画布块的渲染与标注层
- 备注栏折叠：画布下方备注栏可一键收起，只留标题行
- 脚本与模板（P7a）：内置柱状/折线/散点/瀑布四套纯标准库 Python 模板；右侧「脚本与模板」卡插入模板或新建空白脚本，自动命名为 `scripts/<名>.py` 不冲突
- 可折叠 Python 脚本编辑器：右侧抽屉（收起只露竖标签），行号 gutter 同步滚动、Tab 插 4 空格、Enter 自动缩进、`Ctrl+S` 保存、语法高亮按钮态；「运行并出图」保存脚本后立即走管线执行并刷新图表，脚本内通过 `HUOBAN_INPUT/OUTPUT/WIDTH/HEIGHT/TITLE/LABEL_COLUMN/VALUE_COLUMN` 取输入与环境
- 数据管线同时提供「计算」下拉：默认内置图表（svg-native），选中脚本则改由该脚本产物出图，chart 块 `binding.script` 记住绑定
- 图片导入：选中图片块点「导入图片」即可替换；未选中时自动复用当前页空占位块，随 .hb 落盘离线可看
- 数据管线：CSV → ingest（schema/sha256）→ SVG 图（柱状/折线）→ data_view；单进程 pipeline，异步执行不卡 UI
- chart 块：绑定数据源，数据管线产物即普通块，可拖动/缩放；手动刷新 + watch 自动刷新
- 文件监听：notify 监听外部 CSV，400ms 防抖，sha256 相同不重复渲染
- 所见即所得编辑 + 程序化内容插入并存
- 图层模型：脚本数据层可刷新覆盖，用户标注层保留
- 公式化标注：自研 DSL（无 eval，白名单函数 abs/min/max/round/clamp/pct/len/coalesce + 列聚合），规则对数据视图求值后以 marker / highlight / label 叠加到图表块；坏规则只标异常不中断其他规则
- 数据缓存快照随包写入 `cache/<sourceId>.json`，离线打开也能重算标注
- 默认脚本模板库（柱状/折线/散点/瀑布）+ 支持手写 Python（标准库 / matplotlib / plotly）
- 每页演讲者备注（画布下方备注栏），页眉页脚、图题、参考文献为可拖动版式块
- 文档格式为 zip 容器（`.hb`），可携带缓存快照供离线查看
- Windows 下启动 Python sidecar 不弹出控制台窗口
- 打包分发（P8）：Python 3.13 嵌入式运行时随安装包内嵌（约 20 MB 资源 + 应用本体），干净机器安装即用；NSIS 安装器（当前用户安装，无需管理员），应用图标为活字字盘；安装包内附示例 `demo.hb` + `data/sales.csv`，工具栏「示例」一键打开
- 打包后的内置运行时只含 Python 标准库（四套图表模板与 PPTX 导出均为标准库实现）；如需 matplotlib/plotly 可先设环境变量 `HUOBAN_PYTHON` 指向本机 Python

## 系统要求

- Windows 10/11（WebView2 运行时）
- **直接使用安装包**：仅需 Windows；Python 运行时已内嵌
- **从源码运行/构建**：Rust stable ≥ 1.92、Python ≥ 3.13、Node.js ≥ 18（仅语法检查与 Tauri CLI 用，前端零构建）

## 构建命令

开发运行（本机 Python 或已准备的嵌入式运行时均可）：

```bat
cd src-tauri
cargo check
cargo tauri dev
```

打包安装包（产出自包含的 NSIS 安装器，约 1 分钟内完成依赖准备 + 数分钟编译）：

```bat
python tools/prepare_bundle.py
cd src-tauri
npx @tauri-apps/cli@2 build
```

产物在 `src-tauri/target/release/bundle/nsis/活板_0.0.1_x64-setup.exe`（另有未打包的可执行文件 `src-tauri/target/release/huoban.exe`）。安装后位于 `%LOCALAPPDATA%\活板\`，内含 `huoban.exe` 与 `resources/`（`python/`、`sidecar/`、`examples/`）。
`prepare_bundle.py` 会下载 Python 3.13.14 嵌入式发行版到 `.cache/`（优先华为云镜像，失败回退官方），并暂存 `sidecar/` 与 `examples/` 到 `src-tauri/resources/`（该目录与 `.cache/` 均在 `.gitignore` 中，不入仓库）。

生成图标资产：

```bat
python tools/gen_icon.py
```

## 使用说明

| 操作 | 命令 / 入口 | 说明 |
| --- | --- | --- |
| 校验 Rust 骨架 | `cd src-tauri && cargo check` | 编译检查，不产出可执行文件 |
| 校验前端语法 | `node --check ui/app.js` | 零构建，无需 npm install；`ui/export.js`、`present.js`、`script-editor.js`、`templates.js` 同 |
| 校验 sidecar 握手 | `python tools/check_handshake.py` | 断言 Python 进程 JSON-RPC 往返 |
| 往返一致性单测 | `cd src-tauri && cargo test` | 9 个测试：新建→保存→重开 / P2 拖拽改字 / P3 sidecar 管线 / P4 pipeline+校验和跳过 / P6 版式件落盘 / P7 导出 PPTX 往返 / P7a 脚本管线 / 拒绝坏格式 / 拒绝覆盖 |
| 标注 DSL 断言 | `node tools/test_dsl.mjs` | 36 项：算术/比较/布尔/聚合/白名单函数/非法表达式报错 |
| 版式件断言 | `node tools/test_layout.mjs` | 21 项：占位符编译（{page}/{total}/{title}/边界）+ 图题页内编号（图/表独立、关闭编号不占号） |
| 数据管线断言 | `python tools/check_pipeline.py` | CSV → ingest → data_view → render(bar/line)，10 项断言 |
| 导出 PPTX 断言 | `python tools/check_export.py` | 16 项：生成 .hb 解包校验各 XML 部件良构、关系目标存在、中文/图题/文献/备注、字号与 16:9、媒体字节一致 |
| 脚本模板断言 | `python tools/check_templates.py` | 16 项：逐个模板走 pipeline 出 SVG、标题与列选择生效、坏脚本报错带 traceback |
| 无头渲染验证 | `python tools/headless_check.py` | Edge 无头验证居中/缩放/手柄/拖出画布/多页/备注/chart/图片导入/标注层/版式件/导出视图/演示模式/脚本编辑器，74 项断言 |
| 生成示例文档 | `python tools/make_demo.py` | 产出 `examples/demo.hb`（区域销售数据），供界面「打开」或工具栏「示例」验证 |
| 准备打包资源 | `python tools/prepare_bundle.py` | 下载 Python 3.13.14 嵌入式运行时并暂存 sidecar 与示例到 `src-tauri/resources/` |
| 打包安装包 | `cd src-tauri && npx @tauri-apps/cli@2 build` | 产出 `target/release/bundle/nsis/活板_0.0.1_x64-setup.exe` |
| 启动应用 | `cd src-tauri && cargo tauri dev` | 打开窗口，三栏布局（左幻灯片 / 中画布+备注 / 右信息） |
| 打开示例 | 工具栏「示例」 | 自动定位内置 `demo.hb`（打包后在安装目录 `resources/examples/`）并打开；CSV 路径按文档目录自动填入 |
| 文档操作 | 界面填路径 → 新建/打开/保存 | 保存为原子写 |
| 画布编辑 | 拖动块改位置（可拖出画布）· 选中块右下角手柄缩放 · 双击文本改字 | 改后显示「未保存」，Ctrl+S 或「保存」写盘，重开验证往返 |
| 画布缩放 | 工具栏 − / + / 适配，或 Ctrl+滚轮 | 缩小时可看到并找回拖到画布外的块 |
| 新建幻灯片 | 左侧「+ 新页」 | 追加页并跳转；左侧缩略图可切换/删除（×） |
| 导入图片 | 新建图片块 → 选中 → 点「导入图片」选文件 | webview 直接读字节进包内 `assets/`，随 .hb 落盘（image 块从 extras 渲染） |
| 刷新数据出图 | 右侧「数据管线」填 CSV/列 → 点「刷新数据并出图」 | 异步单进程 pipeline，带阶段提示；chart 为普通块可拖动/缩放 |
| 自动刷新 | 勾选「监听 CSV 变化自动刷新」后修改 CSV 保存 | 400ms 防抖后自动重跑管线；内容未变（sha256 相同）跳过刷新 |
| 公式化标注 | 右侧「标注规则」选目标图表块 → 填 when（如 `y == max(y)` / `y > 40`）→ 选 marker/highlight/label → 添加规则 | 打开 demo.hb 即见「峰值」箭头与高亮圈；点规则条可载入表单修改，× 删除；坏规则标红但不影响其他规则 |
| 版式件 | 右侧「版式件」卡点「+ 页眉 / + 页脚 / + 图题 / + 参考文献」→ 画布上双击就地编辑 | 页眉/页脚每页至多一个；文字支持 `{page}` `{total}` `{title}`（编辑时显示原文，展示时编译）；图题选中后可选图/表前缀与自动编号（按页独立：图 1、图 2、表 1）；参考文献每行一条、Ctrl+Enter 或失焦提交；「默认页眉/页脚」写入 layout.json，供新增时作为默认值；「把本页页眉页脚应用到所有页」批量复制 |
| 翻页 / 备注 | ◀▶ 或 ←→ 翻页 · 画布下方备注区编辑 · 点备注栏「收起」折叠 | 备注按页存 content.json，不出现在画布 |
| 导出 PPTX | 工具栏「导出 PPTX」 | 路径默认与 .hb 同名的 .pptx（文档卡「导出」可改）；文字原生可编辑、图表/图片内嵌、备注进备注页；完成后状态栏给页数/图片数/大小 |
| 导出 PDF | 工具栏「导出 PDF」 | 渲染全部页到打印视图并唤起打印对话框，选「另存为 PDF」；矢量文字与图表，不含备注 |
| 演示模式 | 工具栏「演示」 | 全屏播放；←/→/↑/↓/空格/PageUp/PageDown/Home/End 翻页；点击左 1/3 上页、右 2/3 下页；`N` 切备注；`Esc`/`Q` 退出 |
| 脚本模板 / 编辑器 | 右侧「脚本与模板」→ 选模板 →「插入模板」 | 抽屉从右侧滑出（收起时只露竖标签）；编辑后 `Ctrl+S` 保存或点「保存脚本」；点「运行并出图」保存并立刻按当前 CSV 重算；「新建脚本」得空白模板；「编辑所选脚本」定位到所选图表绑定的脚本 |

## 目录结构

```
huoban/
├── src-tauri/      # Rust 内核：命令、文档读写、文件监听(watcher.rs)、sidecar 管理
├── ui/             # 零构建前端（ESM + 全局 __TAURI__）
│   ├── dsl/        # 公式化标注 DSL（parser.js：tokenizer + Pratt parser + 求值，无 eval）
│   ├── render/     # 渲染层：画布 scale/翻页/缩放 + blocks 注册表(text/image/chart/header/footer/caption/refs) + annotation.js 标注层
│   ├── templates/  # P7a Python 图表模板（bar/line/scatter/waterfall，纯标准库写 SVG）
│   ├── templates.js # 模板元数据、空白脚本、模板拉取缓存、脚本命名去重
│   ├── export.js   # P7 导出：buildPptxModel（版面→模型）+ 栅格化 + PPTX/PDF 入口
│   ├── present.js  # P7 演示模式（全屏、翻页、N 切备注、点击分区翻页）
│   └── script-editor.js # P7a 可折叠脚本抽屉（行号、Tab/自动缩进、Ctrl+S、运行并出图）
├── sidecar/        # Python 运行时：JSON-RPC（hello/ingest/data_view/render/pipeline/export_pptx）+ pptx_writer.py 纯标准库 OOXML 生成
├── src-tauri/resources/ # 打包暂存（prepare_bundle.py 生成，gitignored）：嵌入式 Python + sidecar + 示例
├── docs/           # 技术设计文档（V1/V2）
├── tools/          # 开发/校验/打包脚本（图标、握手、DSL/版式件断言、管线断言、导出与模板断言、无头诊断、示例文档、prepare_bundle）
└── examples/       # 演示文档 demo.hb + 示例数据 data/sales.csv
```

## 技术栈

Tauri 2 · Rust · notify · 零构建 HTML/ESM · Python 3.13（内嵌嵌入式运行时；标准库管线；PPTX 由标准库 zipfile 手写 OOXML，无需 pandas/matplotlib/python-pptx）· serde_json · matplotlib（可选，需外部 Python）

## 许可证

本项目基于 [GNU General Public License v3.0](LICENSE) 开源，版权 © 2026 highwindmx

Powered by WorkBuddy
