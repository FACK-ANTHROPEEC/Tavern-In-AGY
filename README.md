<div align="center">

<img src="./plugin/assets/logo.svg" alt="TavernInAGY Logo" width="76" height="76" />

# TavernInAGY

**基于 Google Antigravity 原生插件体系构建的本地互动小说与角色扮演创作工作室**

[![Release](https://img.shields.io/github/v/release/FACK-ANTHROPEEC/Tavern-In-AGY?style=flat-square&color=8b5e3c)](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases)
[![License](https://img.shields.io/badge/License-Apache_2.0-5c7a67?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-4a6b82?style=flat-square)](https://nodejs.org/)
[![Antigravity](https://img.shields.io/badge/Antigravity-Native_Plugin-a36a43?style=flat-square)](#)

**简体中文** | [English](./README.en.md)

</div>

---

**TavernInAGY** 是一款 100% 基于 Antigravity 官方原生扩展能力（`MCP Apps` + `Local MCP Server` + `Lifecycle Hooks` + `Custom Agents` + `Skills`）打造的侧边栏互动小说与角色卡跑团插件。它完整兼容社区主流 SillyTavern 角色卡、多段式预设、世界书、正则、MVU 变量、EJS 模板与前端美化脚本，同时将创作体验完全隔离在单个对话窗口与暖墨书卷风侧边栏内，对你的日常开发窗口 **100% 零污染**。

---

## ⚠️ 合规声明与免责叠甲（使用前必读）

在使用、二次开发或分发本项目前，请务必完整阅读并严格遵守以下条款：

1. **100% 官方原生扩展路径（零修改客户端、零 AGY 反代、零凭据抽取）**
   - 本项目仅使用 Antigravity 官方公开文档支持的插件扩展面（`plugin.json`、`mcp_config.json`、`hooks.json`、SEP-1865 MCP Apps `ui://`、Custom Agents、Skills）。
   - 本项目**不包含**任何逆向工程、内存注入、网络抓包、AGY API 反向代理、OAuth/Cookie/Token 提取、客户端二进制修改或未公开私有接口调用。用户主动配置的外部副模型 API 或 IM 通道完全独立于 AGY 登录与账号凭据。
2. **严禁作为第三方 Agent 中继器（Non-Relay / Non-Harness）**
   - 本项目**绝对不是**第三方编程代理（如外部 Agent、外部自动化脚本）的中继器或算力封装（Wrapper / Relay / Harness）。
   - 本项目**不使用**无人值守自动续跑循环，不包含后台定时刷量、并发刷量或 GUI 模拟点击。正文创作轮仅由用户手动发起（启用可选 IM 后也可由本人绑定的聊天发起）；仅在显式开启记忆/档案功能时，随当前对话进度执行辅助整理。
3. **不提供、不内置、不支持任何安全绕过机制**
   - 本项目是纯粹的**本地互动小说排版、角色卡片解析、世界观词条检索、状态追踪与多周目存档管理工具**。
   - 本仓库**不内置任何角色卡、风格预设或世界书内容**，亦**绝不提供、不承诺、不鼓励任何形式的内容安全绕过、越狱或覆盖系统指令的做法**。
4. **用户责任与服务条款（ToS）提醒**
   - 用户须自行确保所导入的本地角色卡、提示词预设与世界书内容完全合法合规，并严格遵守 **Google Antigravity 服务条款与附加服务条款**。
   - 本项目按“现状（AS-IS）”开源提供，作者不对用户因导入第三方提示词、违规内容或高频滥用导致的任何账号限制、风控或损失承担责任。请保持合理、正常的人类创作与阅读节奏。

---

## ✨ 核心特性一览

| 维度 | 能力亮点 |
| :--- | :--- |
| **沉浸阅读体验** | 暖墨衬线书卷风侧边栏阅读器（MCP App）、主聊天框单行楼层索引、缩放/字号/行距/版心自由调节、多玩家人设一键切换 |
| **单窗口零污染调度** | `/rp` 仅绑定当前窗口；默认**零工具纯文本直出** + **跨轮写手租约复用**（可一键切回每轮全新纯净重拼），支持跨窗口接管与断流自愈 |
| **ST 生态深度兼容** | V2/V3 PNG & JSON 角色卡（含**原地无损更新**）、多段式预设、外部/内嵌世界书、三层正则、QuickJS WASM EJS、MVU（含 Zod）、JS-Slash-Runner 常用脚本 API 与 CSP 安全 `iframe` 沙箱 |
| **分层长程记忆（可选）** | 滑动窗口逐楼小总结与 TableDB 结构化表格记忆**完全独立双层开关**，可选 RUBY v3 周期档案分析、剧情导演与外部 OpenAI 兼容副模型 |
| **多周目与跨端（可选）** | 单卡多周目无损存档、SillyTavern JSONL 导入、**移动端伴侣 PWA（扫码加密直连 + 可选公网 HTTPS 隧道）**、可选双向 IM 桥接（Telegram / 飞书 / Discord / Matrix） |

---

### 📖 1. 暖墨书卷风侧边栏阅读器（MCP App）
- **专注阅读，拒绝刷屏**：主对话窗口仅展示 1 行极简楼层索引，正文、折叠思考链、状态卡片与美化组件全部在右侧暖墨衬线面板中沉浸呈现。
- **精细排版控制**：支持自由调节 **页面整体缩放（80%~130%）**、**正文字号**、**行距** 与 **书卷居中版心宽度**。
- **完整编辑与安全锁**：支持在侧边栏直接发话、编辑楼层、回滚重 Roll、切换周目与角色卡；正文生成期间自动锁定高风险切卡/删档操作，避免存档竞态。
- **正文方向键**：在可发送的正文页清空输入框，按 ← / → 循环切换开场白。已有回复后，← 查看上一条候选，→ 查看下一条。在最后一条按 → 会直接重 Roll 一次，无需按 Enter。原有重 Roll 按钮仍可撤回后编辑指令。
- **多玩家人设（Personas）**　可在「玩家」页新建、编辑和切换人设。点「绑定当前角色」会立即启用这份人设，今后切回该角色卡也会自动选中它。同一份人设能绑定多张卡，未绑定的卡沿用当前玩家。手动切换人设从下一轮生效，保留已有楼层的署名。

### 🎬 2. 单窗口导演与高效写手调度
- **单窗口隔离**：任意对话窗口输入 **`/rp`** 即可打开侧边栏并绑定当前窗口，随时输入 **`/rp off`** 退出；其他日常写代码、查资料的窗口 **100% 零干扰**。
- **零工具纯文本直出（默认）**：默认采用 `plain_text_stop_hook` 模式，写手专注于纯文本创作，落盘、变量结算与记忆入库由 Stop 钩子自动收口，更稳更省上下文（同时保留 `mcp_tool` 兼容模式）。
- **指定写手模型（可选）**。在运行设置中可按宿主模型选择器的显示名和思考档填写。普通写手和加强写手在下次新派发时请求该模型。实际可用性取决于客户端、账号和当前主对话，首次派发后请核对。内置 `self` 跟随主窗口。
- **MCP 单次提交（可选）**。在运行设置的「子智能体落盘方式」选择 `mcp_once`。普通写手用 `story_commit_turn` 保存，本机核对本轮输入、写手身份和存档后，直接把楼号和待分析标记交给主对话。首次使用可能需要手动允许保存。无法核实时保留模型确认，加强写手和 `self` 沿用经典 MCP。切入或离开这个模式时会重新创建普通写手。
  - 普通派工会缩短调度提示。只有本轮记录能确认写手已接到任务，才跳过主对话紧接着的一次空等。轮换写手时，须在同一次派工中确认旧写手已回收、新写手已创建。正文落盘后，主对话仍会接收写手通知并回复楼号。涉及剧情规划、已有后台任务或记录不完整时，保留正常等待流程。
- **跨轮写手复用（默认开启，可切换）**：支持在底栏或设置中开启/关闭写手租约复用，同一会话内复用写手上下文以降低重复开销，并内置跨窗口 `/rp` 自动接管、内容指纹退役与断流僵尸自愈机制；也可随时一键切回每轮全量重拼的全新纯净子体。
- **灵活切换子智能体**：默认使用 `story-writer` 纯净子智能体，可在底部快捷栏或设置中切换可选加强版或内置 `self`。

### 🃏 3. SillyTavern 生态与前端美化卡深度兼容
- **角色卡库与原地无损更新**：
  - 支持导入标准 **PNG（V2/V3 元数据）** 与 **JSON** 角色卡；每页展示 20 张，支持翻页、跳转、按名称/标签搜索与 ☆ 收藏（跨重启持久化）。
  - 支持 **原地更新角色卡**：直接导入新版卡覆盖封面、设定、内嵌世界书、正则与脚本，**完整保留该卡所有历史周目存档与收藏状态**。
- **预设、世界书与三层正则**：
  - 完整支持多段式风格预设、外部与内嵌世界书（主/次关键词、正则、递归扫描、冷却去重）与 **作者注释（Author's Note）**。
  - 支持全局、预设与角色卡三层正则管线（区分显示渲染与提示词注入阶段）。
- **变量、模板与酒馆助手运行层**：
  - 内置 **QuickJS WASM 沙箱版 EJS 模板引擎**、嵌套宏、**MVU 变量树**（`[initvar]` + RFC 6902 JSON Patch + Zod 校验运行时）。
  - 兼容社区主流 **酒馆助手（JS-Slash-Runner / `TavernHelper`）** 常用脚本能力，支持变量读写、楼层消息交互、正则/世界书/预设脚本读写与事件桥接。
  - 含 `<style>` / `<script>` 的前端美化卡自动隔离进 CSP 安全自适应 `iframe` 沙箱（兼容主流图床），未匹配的自定义残留标签自动折叠不污染正文。
- **提示词精准对齐与历史净化**：
  - 历史楼层与 SillyTavern 深度规范对齐，自动在提示词副本中剥离旧楼行动选项与初始化块（绝不修改磁盘 JSONL 与阅读器显示）；
  - 为本轮玩家输入增加明确边界提示，并支持对纯编号选择（如 `2`、`选2`）进行无痕提示词解析，避免上下文混淆。

### 🧠 4. 分层长程记忆、剧情导演与外部副模型（均可选，默认关闭）
- **双层独立记忆**：
  - **滑动窗口逐楼小总结** 与 **结构化表格记忆（TableDB）** 为完全独立的两层开关，可单独开启或叠加使用。
  - 如果预设已经要求写小总结，可在滑动窗口里开启 **沿用预设小总结**，避免重复生成。重建上下文时，窗口外缺少摘要的楼层会自动摘录。
  - **复用已有分层摘要** 默认关闭。开启滑动窗口和这个选项后，可导入含柏宝书分组的 JSONL，或在存档菜单里用「配对摘要」给当前存档匹配文件。手动配对只保存匹配关系和摘要，正文保持不变。导出时附带仍有效的章节，重新导入时也需开启复用。
  - 重建上下文时，近期正文和最近 8 轮小结保留，较早的记录可用更短的完整章节替代。编辑、换候选或隐藏楼层会让对应章节失效。复用本身不调用模型，柏宝书自己的补摘和合并仍使用插件设置的通道。
  - 如果使用的柏宝书提供「优先预设摘要」，同时开启该选项、「仅摘要」和当前角色的自动摘要后，普通发送前会把已有的逐轮小结填到扩展空缺的位置。已有的扩展摘要和手改内容保留。官方 1.3.7 没有这个选项。
  - TableDB 的表格内容、行锁与快照按存档严格隔离；从模板导入不会误清旧存档，覆盖需显式确认。
- **周期档案分析与剧情导演**：
  - 支持 RUBY v3 兼容的周期档案分析，自动提炼并更新动态世界书档案；
  - 支持剧情导演（阶段目标生成器），按周期维护长期 / 中期 / 短期剧情账本，辅助把握叙事节奏。
- **独立外部副模型 API**：
  - 支持在「设置 → 外部连接」中挂载任意 **OpenAI 兼容 API**（如轻量高性价比模型），专门分担后台小总结、TableDB 自动填表、周期档案与剧情导演计算，不消耗主窗口额度。

### 💾 5. 无损多周目存档、移动端伴侣与双向 IM 桥接
- 在正文的**存档菜单**中可以新建、重命名或复制当前存档，也能导入和导出 SillyTavern JSONL 聊天记录。名称留空即可恢复自动编号。在「设置 → 运行与存档」里也可以直接管理其他周目。
- **复制存档**会保留开场白选择、楼层和候选回复、表格、聊天变量、分析记录及导演进度。复制后仍留在原档，切换到副本即可分叉续写。角色卡、普通世界书等共享资源仍由各周目共用。
- **移动端伴侣阅读器（PWA，可选，默认关闭）**：
  - 在「状态与设置 → 外部连接」中一键开启后，手机扫码或输入 8 位数字配对码即可在手机浏览器中沉浸阅读正文、翻看角色卡/世界书/预设并直接发话续写（通过电脑端侧边栏官方接口串行转发，零凭据接触）。
  - 独立手机端极简壳（单行顶栏 + 弹出导航抽屉 + 折叠工具底栏），全程采用 **ChaCha20-Poly1305 端到端加密**，并支持一键开启 **Cloudflare 免费临时 HTTPS 公网隧道**（免配置防火墙、不与 VPN 冲突，按需随开随关）。
- **双向 IM 桥接（可选，默认关闭）**：支持 **Telegram、飞书、Discord、Matrix**，未启用时不会发起任何外部网络连接。

---

## 🚀 快速安装

### 环境要求

- **Google Antigravity**（最新版）
- **Node.js 20+**（安装与卸载脚本优先使用系统 `node`，未安装时自动尝试 Antigravity 内置的 `agy-node`）

### 方式一：Antigravity Agent 自动安装

在 Antigravity 任意对话窗口发送以下提示词，即可自动完成下载、安装与校验（首次安装与覆盖更新通用）：

```text
请帮我安装（或更新）Antigravity 插件 TavernInAGY：
1. 从 https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases 下载最新版的 tavern-in-agy-v*.zip（勿下载 Source code 归档），完整解压到临时目录。
2. 在解压目录运行对应平台的安装脚本：
   - Windows：powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   - macOS / Linux：sh ./install.sh
3. 严禁修改或删除 ~/.gemini/antigravity/plugin_data/tavern-in-agy 中的用户数据，也不要强制退出 Antigravity。
4. 校验 ~/.gemini/config/plugins/tavern-in-agy/plugin.json 与 .tavern-install.json 中的版本号一致后，提醒我重启 Antigravity。
```

更多自动化参数（如 `--json`、离线 `.bundle.gz` 包）与排障指引见 [docs/INSTALL_AGENT.md](./docs/INSTALL_AGENT.md)。

### 方式二：手动安装预构建发行包

免编译、零 `node_modules` 依赖：

1. 前往 [Releases](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases) 下载最新版的 **`tavern-in-agy-v<版本号>.zip`** 并完整解压到临时目录。
2. 在解压目录中执行对应平台的安装脚本：

```powershell
# Windows (PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

```bash
# macOS / Linux
sh ./install.sh
```

> [!IMPORTANT]
> 请下载发行包 **`tavern-in-agy-v*.zip`**，**不要**下载 GitHub 自动生成的 `Source code` 归档，也**不要**直接拷贝源码中的 `plugin/` 目录覆盖安装（源码 `plugin/` 不含预编译的 `dist/` 产物）。

### 方式三：从源码构建安装（开发者）

```bash
git clone https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY.git
cd Tavern-In-AGY
npm install
npm run install:plugin
```

`npm run install:plugin` 会自动构建与 Release 相同的独立免依赖运行包并执行原子安装（无需单独运行 `npm run build`，也不会在插件目录创建 `node_modules` 软链接）。

### 目录结构与数据安全

| 类型 | 路径 | 说明 |
| :--- | :--- | :--- |
| **程序目录** | `~/.gemini/config/plugins/tavern-in-agy` | 独立运行包；原子替换、SHA-256 校验、自动备份旧版并在失败时回滚；Antigravity 自动发现并启用 |
| **数据目录** | `~/.gemini/antigravity/plugin_data/tavern-in-agy` | 存放角色卡、存档、预设、世界书、人设与设置；更新绝不覆盖，旧版遗留 `data/` 首次安装时自动迁移 |

### 快速开始

1. 安装完成后**重启 Antigravity**。
2. 在任意新对话窗口发送 **`/rp`**，右侧将打开暖墨阅读器并仅绑定当前窗口。
3. 在侧边栏导入并启用你的角色卡、预设与世界书，随后直接发话即可开始。
4. 随时发送 **`/rp off`** 退出当前窗口的 RP 模式。

---

### 安装酒馆扩展（实验性）

在桌面侧栏打开 **状态与设置 → 扩展与插件 → 兼容插件目录**。每项列出了作者、GitHub 来源、实测版本和已知限制。

- 点击「一键安装」下载实测提交。安装后默认关闭，确认信任来源后，在「管理已安装的扩展」中启用。
- 「按地址安装」可以直接装仓库默认分支，也可指定分支或标签。「检查更新」继续跟踪原仓库。更新后的版本可能与[实测版本](./docs/ST_EXTENSION_ROADMAP.md#第一轮功能复测)不同。
- 双马尾是全局助手脚本。请从目录中的作者社区帖获取 JSON，点击「导入 JSON」确认导入，在同页「全局助手脚本」中启用。这里的开关与「预设 → 全局助手脚本」同步。
  - 启用后，在正文输入框上方点击「⚙ 双马尾插件」，或在底栏「扩展菜单」打开「双马尾插件控制台」。即使写手输入保留「原文」，也可以打开控制台调整设置。
  - 如需处理侧栏导演模式下的当前发言，请在「写手输入 · 双马尾文本适配」中选择已启用的脚本。无需开启外部 API 转发。选回「原文」即可解除绑定。
  - 聊天记录和世界书匹配仍用原文。直接在 AGY 主窗口输入的消息不经过此适配，详见[支持范围](./docs/ST_EXTENSION_ROADMAP.md#第一轮功能复测)。
- 若扩展显示「需重开侧栏」，请关闭并重新打开侧栏以完成切换。右上角「刷新」只同步数据。

### 查看运行时诊断日志

遇到扩展加载失败、脚本报错或点击发送后中断时，先复现一次，再到 **设置 → 状态总览 → 运行时诊断日志** 查看、复制或导出。查看后，复制和导出使用屏幕上的同一份记录。如需包含刚发生的问题，先点「刷新日志」。

- 当前页面保留最近 200 条前端事件，重开侧栏后清空。后台在插件数据目录的 `logs/runtime` 保留最近 200 条 MCP 和钩子记录。手机伴侣显示本机页面和同一后台的记录，排查桌面扩展请从桌面侧栏导出。
- 记录包含生成阶段、消息数量、错误类型、堆栈行列号以及启用的脚本和扩展名称。诊断不收集聊天正文、请求参数、密钥或完整报错。文件由你自行保存和分享，反馈前请检查名称是否含有私人信息。

### Windows 面板全屏（实验性）

**更新插件后请重启酒馆的 MCP 服务**。在 Antigravity 打开「插件 → 已安装 → TavernInAGY → MCP」，点击 `tavern-in-agy` 右侧的「更多操作 → 重启」。仅刷新面板不会重载后台，旧服务可能报 `Unknown app action: story_app_toggle_fullscreen`。

在桌面插件的 **状态与设置 → 外观与阅读 → 面板全屏** 点击「切换全屏」，也可选择快捷键（默认关闭）。在酒馆的非输入区域按快捷键切换，按 Esc 或切换窗口退出。宿主可能会优先处理部分按键。

此功能按需通过 Windows PowerShell 5.1 和 UI 自动化临时调整、裁剪并置顶前台 Antigravity 窗口，使酒馆填满所在屏幕。全屏时使用分栏布局隐藏主对话浮动输入框，退出时尝试恢复原窗口。若宿主布局不兼容，请先还原面板并拉宽酒馆。仅限桌面端，手机伴侣无法调用。

## 🔄 更新与卸载

### 更新

- **插件内更新**：侧边栏「状态与设置 → 🔄 关于与更新」可检查新版本；点「更新」后插件在后台下载、校验并安装，完成后重启 Antigravity 即可。有进行中的任务时只下载、不安装，任务结束后再点「安装」；不点「更新」不会发生任何下载或安装。
- **Agent 自动更新**：向 Antigravity 重新发送上方「方式一」的提示词即可自动覆盖升级。
- **发行包用户**：下载新版 `tavern-in-agy-v*.zip`，解压后重新运行 `install.ps1` / `install.sh`。
- **源码用户**：在仓库目录执行 `npm run update`（`git pull && npm install && npm run install:plugin`）。

更新仅替换程序文件并自动清理旧版残留，**不会影响数据目录中的角色卡、存档与配置**。完成后重启 Antigravity 生效。

插件内更新只访问 GitHub（`api.github.com` 与 `github.com/{owner}/{repo}` 的发布页与资产），不携带任何令牌，也不发送任何用户数据；检测到系统代理时经系统代理请求，代理不可用时回退直连。可在「关于与更新」里切换 **稳定版 / 测试版** 渠道，或关闭自动检查（手动「检查更新」仍然可用）。

### 卸载

卸载会自动从 Antigravity 注销插件、Sidecar 与本插件写入的 Hook 并移除程序目录；**默认保留全部用户数据**，仅在显式传入 `--purge-data` 时一并删除。

**Windows（PowerShell）：**
```powershell
# 在解压包目录执行（保留用户数据）
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1
# 连同角色卡与存档一并删除（不可恢复）
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -- --purge-data

# 若已删除解压包，可直接调用已安装目录内的卸载脚本
node "$HOME\.gemini\config\plugins\tavern-in-agy\scripts\uninstall.mjs"
```

**macOS / Linux：**
```bash
# 在解压包目录执行（保留用户数据）
sh ./uninstall.sh
# 连同角色卡与存档一并删除（不可恢复）
sh ./uninstall.sh --purge-data

# 若已删除解压包，可直接调用已安装目录内的卸载脚本
node ~/.gemini/config/plugins/tavern-in-agy/scripts/uninstall.mjs
```

> 源码克隆目录也支持 `npm run uninstall:plugin`（清除数据加 `-- --purge-data`）。更多参数（如离线 `.bundle.gz`、`--json`、`--home`）及排查说明见 [docs/INSTALL_AGENT.md](./docs/INSTALL_AGENT.md)。

---

## 🧪 开发与测试

使用 AI 辅助开发时，先让助手阅读[项目贡献指南](./AGENTS.md)。里面列出了各项功能的入口、状态归属和对应的回归测试。

```bash
npm run typecheck   # 后端与侧栏 TypeScript 严格类型检查
npm test            # 运行全部 Vitest 单元测试
npm run build       # 构建后端 TypeScript 与单文件前端 UI
npm run install:plugin
```

延伸文档：
- [安装 / 更新 / 卸载指南（含 Agent 提示词）](./docs/INSTALL_AGENT.md)
- [开发维护手册](./DEVELOPMENT.md)
- [当前架构与扩展路径](./ARCHITECTURE.md)
- [初版架构设计](./docs/DESIGN.md)
- [最新进度快照](./PROGRESS.md)

---

## 🙏 致谢与生态参考

本项目核心引擎为独立净室实现，仅兼容公开的数据格式与接口约定，特向以下社区项目与开放标准致谢：

- **SillyTavern**
- **MagVarUpdate (MVU)**
- **ST-Prompt-Template (EJS)**
- **JS-Slash-Runner**
- **[玄黄数据 (shujuku)](https://github.com/AlbusKen/shujuku)** — 结构化表格记忆设计参考
- **[RUBY](https://github.com/xm212617-code/RUBY)** — 周期档案分析与剧情导演设计参考
- **Model Context Protocol (MCP / MCP Apps)**

---

## 📄 开源协议与商标声明

本项目基于 [Apache License 2.0](./LICENSE) 开源。

本项目为独立净室实现（Clean-room Implementation），仅兼容社区公开的角色卡、预设、JSON Patch 与模板数据格式规范，不包含任何第三方项目的源代码，亦与 Antigravity 或任何第三方社区项目无隶属或官方背书关系。所有第三方名称、格式规范及商标均归其各自所有者所有。
