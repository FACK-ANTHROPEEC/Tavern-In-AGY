# TavernInAGY 项目级开发文档

> **项目定位**：基于 Antigravity 原生扩展体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）构建的轻量化 Roleplay 引擎，原生兼容 SillyTavern 社区的角色卡、世界书与预设生态。

---

## 1. 设计目标与合规边界

1. **100% 官方原生扩展路径**：
   - 不抓包、不抽取 OAuth 凭据、不搭建 AGY 反代接口；用户显式配置的外部副模型与 IM 连接不依赖 AGY 登录凭据。
   - 不使用 `Stop` / `PostInvocation` 无人续跑。正文轮由用户发起，按轮触发的可选记忆/分析是辅助工作，不替用户追加正文轮。
2. **高保真兼容 SillyTavern 社区资产**：
   - 角色卡：PNG V2 (`chara`) / V3 (`ccv3`) 与 JSON 格式。
   - 世界书：World Info JSON（常驻条目、主/次关键词、正则、递归扫描、优先级与预算控制）。
   - 社区预设：Chat Completion Preset JSON（`prompts`、`prompt_order`、空内容分组标题、嵌套多行宏、`extensions.regex_scripts`）。
3. **适配 AGY 追加式上下文（Append-only Trajectory）**：
   - 通过 **分层注入 + 冷却去重（Cooldown Deduplication）**，做到“设定不漏掉、上下文不爆仓、主人零手动粘贴”。
4. **低维护解耦设计**：
   - 核心数据与编排逻辑位于零 AGY 宿主依赖的 `src/core/`；AGY Hooks、MCP 与通道适配隔离在 `src/agy/`，界面在 `src/ui/`。

---

## 2. 系统总体架构

```mermaid
flowchart TD
    subgraph AGY["Antigravity Host"]
        Chat["原生对话流"]
        SidePane["右侧边栏 MCP App (aux_pane)"]
        Hooks["Lifecycle Hooks (SessionStart / PreInvocation / PreToolUse)"]
    end

    subgraph Plugin["TavernInAGY Plugin"]
        MCP["Local MCP Server (stdio)"]
        HookScripts["Hook Runners (Node CLI)"]
        Core["Core Engine (src/core/)"]
        Store[("Local JSON / JSONL Store (${PLUGIN_DATA})")]
    end

    SidePane <-->|"callServerTool: story_app_call"| MCP
    SidePane -->|"sendMessage / updateModelContext"| Chat
    Chat <-->|"MCP Tools (状态读写/世界书)"| MCP
    Hooks -->|"stdin/stdout JSON"| HookScripts
    HookScripts --> Core
    MCP --> Core
    Core <--> Store
```

### 三层上下文注入策略

| 层级 | 触发时机 | 注入内容 | 防爆仓机制 |
| :--- | :--- | :--- | :--- |
| **L1 静态核心层** | `SessionStart`；导演模式下是每轮新开的写手会话 | 预设 `chatHistory` 之前启用条目（展开宏） + 角色卡本体 + 蓝灯常驻世界书 | 非 RP 窗口不注入；导演主窗不收写手的完整上下文 |
| **L2 动态世界书层** | 常驻写作会话的 `PreInvocation`，或导演写手的首轮上下文装配 | 扫描近期文本和本轮输入命中的绿灯世界书条目（支持递归与预算截断） | 冷却窗口、递归上限与 token 预算约束 |
| **L3 近因锚点层** | 上下文装配时注入；续聊由 `PreInvocation` 按配置刷新 | 预设 `chatHistory` 之后的规划/文风锚点 + 精简实时状态（时间/地点/好感/物品） | `postHistoryRefreshInterval` 默认 `0`，普通续聊不重复刷同一文风锚点 |

---

## 3. 目录结构

```text
TavernInAGY/
├── docs/
│   └── DESIGN.md                     # 本文档
├── src/
│   ├── core/                         # 纯 TS 核心酒馆引擎（零宿主依赖）
│   │   ├── types.ts                  # 全量数据模型定义
│   │   ├── macro-engine.ts           # 栈式嵌套多行宏求值器
│   │   ├── card-parser.ts            # ST PNG (tEXt chara/ccv3) & JSON 解析器
│   │   ├── card-library.ts           # 角色库索引、20 张分页、跳页与缩略图预算
│   │   ├── user-personas.ts          # 多玩家人设与回合身份快照
│   │   ├── memory-engine.ts          # 滑动窗口与逐楼摘要
│   │   ├── table-db-*.ts / plot-planner.ts / analyzer-*.ts # TableDB、QRF 与 RUBY
│   │   ├── preset-parser.ts          # ST 预设解析、分组提取、静态/近因分层
│   │   ├── lorebook-engine.ts        # ST 世界书扫描 + 递归 + 预算 + 冷却去重
│   │   ├── prompt-assembler.ts       # 统一编排器（输出 L1/L2/L3 文本）
│   │   └── storage.ts                # 本地文件仓储（原子写入、会话状态隔离）
│   ├── agy/                          # AGY 适配层（薄隔离层）
│   │   ├── transcript-reader.ts      # 防御性解析 transcript.jsonl + 降级缓存
│   │   ├── hook-session-start.ts     # SessionStart 钩子可执行入口
│   │   ├── hook-pre-invocation.ts    # PreInvocation 钩子可执行入口
│   │   ├── hook-pre-tool-use.ts      # 已验证写手的提交编号补齐
│   │   ├── im-bridge-sidecar.ts      # 可选 IM 通道收发
│   │   └── mcp-server.ts             # MCP Server & MCP App (ui://story-studio/app.html)
│   └── ui/                           # MCP App 前端（React + Vite 单文件）
│       ├── index.html
│       ├── main.tsx
│       ├── App.tsx
│       ├── CharacterCardLibrary.tsx   # 角色库浏览与收藏
│       ├── UserPersonas.tsx           # 玩家人设管理
│       ├── app-rpc.ts                 # App 单网关封装
│       └── styles.css
├── plugin/                           # Antigravity 插件模板
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── hooks.json
│   ├── assets/logo.svg
│   ├── agents/                       # 导演、写手、分析子体
│   ├── sidecars/im-bridge/sidecar.json
│   └── skills/rp/SKILL.md
├── scripts/
│   └── install-plugin.mjs            # 安装到 ~/.gemini/config/plugins/tavern-in-agy
├── package.json                      # npm run build 编译后端与单文件 UI
└── tests/                            # Vitest 单元测试与真实样本集成测试
```

---

## 4. 核心模块技术契约

### 4.1 嵌套多行宏引擎 (`src/core/macro-engine.ts`)
- **解析算法**：基于 `{{` / `}}` 深度栈的**由内向外（innermost-first）**求值，完美支持多行 `setvar` 与嵌套宏（如 `{{setvar::a::...{{getvar::b}}...}}`）。
- **首批支持宏**：
  - 变量类：`{{setvar::k::v}}`（求值返回空串）、`{{getvar::k}}`、`{{addvar::k::delta}}`
  - 随机类：`{{random::a::b::...}}`（支持上千次高频调用，如 `wave-noise-anchor`）
  - 上下文类：`{{char}}`、`{{user}}`、`{{persona}}`、`{{scenario}}`、`{{time}}`、`{{date}}`
  - 工具类：`{{// 注释}}`（返回空串）、`{{trim}}`

### 4.2 角色卡解析器 (`src/core/card-parser.ts`)
- 支持 PNG 二进制流逐块扫描（跳过 8 字节 PNG Header，解析 `tEXt` chunk，优先读取 `ccv3`，回退 `chara`，Base64 UTF-8 解码）。
- 侧栏一般走 `png-unpack.ts` 本地读取 PNG 元数据并压成约 160px 的缩略图（WebP 或 JPEG），大文本分片上传；后端直读 PNG 的兼容路径可保留 PNG data URL。角色库的普通读取不会整库发送这些图片。
- 支持 Chara Card V1 / V2 (`spec: chara_card_v2`) / V3 (`spec: chara_card_v3`) 归一化为统一 `CharacterCard` 模型，并自动提取内嵌 `character_book`（角色自带世界书）。

### 4.3 社区预设解析器 (`src/core/preset-parser.ts`)
- 读取 `prompt_order`（优先 `character_id === 100001`，否则取最后一条），与 `prompts` 表按 `identifier` 关联。
- **空内容分组识别**：`content.trim() === '' && !marker` 的条目保留为 `section` 分组节点，供侧边栏渲染可折叠手风琴。
- **静态/近因分层**：
  - 按顺序遍历所有启用条目并持续维护同一份 `MacroContext`（确保前半段 `setvar` 对后半段 `getvar` 生效）。
  - `chatHistory` 之前的有效渲染文本 + 8 个标准 `marker` 插槽 → `staticBlocks`（L1）。
  - `chatHistory` 之后或 `injection_position === 1` 的有效渲染文本 → `postHistoryBlocks`（L3）。
- 兼容保留 `extensions.regex_scripts` 列表（区分显示/发送正则，供侧边栏标签解析与清洗参考）。

### 4.4 世界书引擎 (`src/core/lorebook-engine.ts`)
- 支持 SillyTavern World Info JSON（`entries` 对象或数组形式）及角色卡内嵌 `character_book`。
- 扫描流程：
  1. 提取 `constant: true` 的蓝灯常驻条目（L1 注入）；
  2. 取最近 `scanDepth` 轮对话文本，对绿灯条目匹配 `key`（支持普通子串与 `/regex/flags`）及 `keysecondary`（支持 `AND_ANY` / `NOT_ALL` / `NOT_ANY` / `AND_ALL`）；
  3. 开启 `recursive` 时，将命中条目正文拼入扫描缓冲执行递归（受 `maxRecursionSteps` 限制防死循环）；
  4. 按 `order` 降序排序，按 `tokenBudget`（按字符估算）截断；
  5. 过滤掉在当前会话 `cooldownTurns` 轮内已注入过的条目，并更新会话注入记录。

### 4.5 AGY Hooks 与 MCP Server (`src/agy/`)
- **`SessionStart`**：区分 `/rp` 绑定窗口、导演和写手子体。导演主窗不重复接收完整写作上下文；写手领取匹配的派发后再装载当前角色、周目与本轮上下文。
- **`PreInvocation`**：
  - 用会话身份与 transcript 的 `USER_INPUT` 步号/时间戳辨认同一轮，结合侧栏暂存与已提交状态去重，不把重复输入同一文案直接视为同一轮；
  - 防御性读取 `transcriptPath` 最近消息并合并本地缓存；
  - 绑定导演窗口时提升暂存并派发写手；非导演路径按需执行 L2 世界书扫描及 L3 近因组装。注入文本以 UTF-8 20 KiB 分块经 `injectSteps` 交给宿主。
- **`PreToolUse`**：只在宿主信息与插件记录能确认当前写手/会话/轮次时补齐 `turnId`；不猜未知调用归属，也不替换显式传入的冲突编号。
- **MCP Server 工具**：
  - 六个公开工具：`story_open_panel`、`story_commit_turn`、`story_get_state`、`story_update_state`、`story_search_lorebook`、`story_save_snapshot`。
  - 侧栏只用一个 App 专属网关 **`story_app_call({ action, params })`**（`visibility: ["app"]`）。`story_app_bootstrap`、`story_app_import_card`、`story_app_card_avatars`、`story_app_card_favorites` 等是网关动作，不分别注册为模型工具。
  - `story_open_panel` 声明 `ui.resourceUri = "ui://story-studio/app.html"` 与 `aux_pane` / `global` 入口；提交正文与进度通知走 `story_commit_turn` 的单通道。

### 4.6 角色库、玩家与本地持久化
- **角色列表**：`card-library.ts` 先按当前激活卡和导入时间排序，再应用名称/标签与收藏筛选，最后切成 20 张/页。上下翻页与输入页码共用同一页状态。当前激活卡不符合筛选时不会硬插入结果。
- **角色文件与收藏分开**：收藏 ID 单独写入 `card-favorites.json`；浏览、查询或收藏不变更 `activeCardId` 与周目。启动响应以摘要为主，封面按当前页经 App 请求，缓存和批次都有限额。
- **会话隔离**：按角色与周目解析故事键，剧情楼层写在 JSONL；玩家人设在回合开始时确定，切换不会重写旧楼层。TableDB 表格与快照同样以当前存档为边界。
- **可选扩展**：TableDB 结构化记忆、QRF 前置剧情规划、RUBY 周期分析和 IM 收发默认关闭。用户数据走宿主提供的 `${PLUGIN_DATA}` 或本地回退目录，安装更新只替换程序和清单。

---

## 5. 里程碑与版本控制规范

### 里程碑划分
- **M1（v0.1.0）核心引擎与测试**：完成 `src/core/` 全部模块，并通过单元测试及真实社区预设 `我即浪潮` 集成验证。
- **M2（v0.2.0）AGY 适配层与插件骨架**：完成 `src/agy/`（Hooks + MCP Server）与 `plugin/` 配置，打通命令行端到端冒烟测试。
- **M3（v0.3.0）侧边栏 MCP App UI 与一键安装**：完成 React 单文件侧边栏控制台（角色卡、预设手风琴开关、世界书、实时状态栏与快捷选项按钮）及插件安装脚本。
- **后续迭代（至 v0.9.1）**：单窗口导演、按卡区分周目、分层记忆、多玩家人设、IM 桥接与大卡库浏览。现行命令和完整版本沿革见 [开发维护手册](../DEVELOPMENT.md)。

### Git 版本控制规范
- 使用语义化提交信息（Conventional Commits）：
  - `docs: ...` / `chore: ...` / `feat(core): ...` / `feat(agy): ...` / `feat(ui): ...` / `test: ...`
- 每个里程碑完成后打独立 Git Tag（`v0.1.0`、`v0.2.0`、`v0.3.0`）。
- 用户个人隐私角色卡与社区预设文件通过 `.gitignore` 隔离，不提交至版本库。
