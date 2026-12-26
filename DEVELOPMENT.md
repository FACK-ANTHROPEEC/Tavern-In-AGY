# TavernInAGY 开发与维护手册 (`DEVELOPMENT.md`)

> **当前版本**：`v0.11.0`（在上游 v0.10.1 基线上合入：写手/规划子智能体跨轮租约复用、剧情导演（阶段目标生成器）、记忆页与设置页 TAB 重组、IM 过程输出；保留上游 v0.10 的「纯文本直出 + Stop 钩子自动落盘」默认落盘方式与沙箱/兼容增强）。`v0.8.1` 及更早版本的原始改动见下方版本里程碑。
> **定位**：基于 Antigravity 官方原生扩展体系（MCP Apps SEP-1865 + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作侧边栏插件。
> **合规底线**：100% 官方公开扩展路径，不反代 AGY、不抽取 OAuth 凭据、不使用 `Stop`/`PostInvocation` 无人续跑。后台分析和外部通道均为显式启用的功能，不能替代用户主动发起正文创作轮；不承诺任何安全绕过机制。
> **用户核心硬偏好（压缩/换窗绝不可忘）**：
> 1. **永远保留 `story_commit_turn` 侧边栏单通道交付模式**：全部正文与预设显式思维链/规划/选项/状态标签仅通过 `story_commit_turn(narrative)` 提交至右侧暖墨阅读器，主聊天框仅输出 1 行极简楼层索引（如 `✦ 第 #N 楼已落笔至侧边栏`）。
> 2. **公开工具与工作流沿用中性命名**：公开 MCP 工具、Agents 和 Skill 沿用中性命名（`story_*` / `story-director` / `story-writer` / `rp`）；插件标识、数据目录与本地兼容接口中的 `tavern-in-agy`、`TavernHelper` 保持兼容。
> 3. **严禁将私人样本提交进 Git**：`卡片参考/`、`预设参考/`、`我即浪潮-*.json`、`data/`、`*.chara.png` 均已在 `.gitignore` 中排除；公开仓库由 `FACK-ANTHROPEEC` 维护，保留社区贡献者的 Git 署名（开源协议 **Apache-2.0**）。
> 4. **先呈报后执行**：任何关键重构或新功能开发前，先向用户呈报方案，获得认可后再动手；重 Roll 等交互遵循「撤回并填回输入框，由用户手动按 Enter 发送」，绝不替用户自动发送。

---

## 1. 架构分层与目录索引

项目严格执行三层解耦，确保 Antigravity 宿主升级时维护成本最小化：

```text
TavernInAGY/
├── docs/DESIGN.md                 # 初版架构设计文档
├── DEVELOPMENT.md                 # 本文档（权威全量开发手册、防忘提醒与路线图）
├── PROGRESS.md                    # 跨会话接力快照（<120行）
├── src/
│   ├── core/                      # 【零 AGY 依赖】纯 TypeScript 核心酒馆引擎
│   │   ├── types.ts               # 统一数据模型（Card/Lorebook/Preset/RegexScript/StoryTurn/SessionRuntime/TavernConfig）
│   │   ├── regex-engine.ts        # 通用 ST 正则引擎（消息级深度/placement/substituteRegex/单趟 $&/$$/$<name>/<user>/<char>/嵌套 <details> HTML 解包/XSS 消毒）
│   │   ├── macro-engine.ts        # O(N) 栈式嵌套多行宏 + roll/pick/globalvar/incvar/lastUserMessage + JS-Slash-Runner 作用域变量宏
│   │   ├── mvu-engine.ts          # 通用真 MVU（多段 [InitVar]* 深度合并 + JSONC 容错 / stat_data / RFC 6902 / _.set/_.add/_.unset/_.assign/_.insert/_.remove + 括号路径 + _ 只读保护）
│   │   ├── memory-engine.ts       # 记忆插件基础版（~200 字 <memory_summary> 提示词契约、标签提取/剥离、按楼数滑动窗口切分与旧楼摘录降级）
│   │   ├── ejs-engine.ts          # 通用 ST-Prompt-Template (EJS) 渲染引擎（支持 static 与 postHistoryText）
│   │   ├── card-parser.ts         # ST PNG (tEXt ccv3/chara) & JSON 解析 + alternate_greetings + 扩展/图床域名采集 + 内嵌世界书解析
│   │   ├── card-library.ts        # 角色卡索引、分页、跳页校验与缩略图缓存
│   │   ├── user-personas.ts       # 共享玩家人设、旧配置兼容与回合身份快照
│   │   ├── table-db-*.ts / plot-planner.ts / analyzer-*.ts # TableDB、QRF 与 RUBY
│   │   ├── preset-parser.ts       # ST 社区预设解析（prompt_order 单次 EJS+Macro 求值 / 深度排序 / Prefill 软桥接 / 正则与助手脚本提取）
│   │   ├── lorebook-engine.ts     # ST 世界书扫描（主/次关键词、正则、递归、预算 + AGY 冷却去重）
│   │   ├── prompt-assembler.ts    # 严格 ST 顺序拼装器（含多开场白选择、记忆摘要契约与开局 MVU 补丁）+ UTF-8 20KB 分块切分器
│   │   ├── story-log.ts           # 本地 JSONL 剧情楼层读写、编辑、记忆摘要编辑、回滚、无损多周目与滑动窗口/15 万预算续接
│   │   ├── storage.ts             # 原子化本地 JSON 仓储（Windows 并发 EPERM/EBUSY 重试 + 临时文件清理）
│   │   └── update-check.ts        # 插件内更新纯逻辑（SemVer 比较、渠道、仓库 URL 严格校验、资产与下载域白名单、结果类型）
│   ├── agy/                       # 【极薄 AGY 适配层】
│   │   ├── transcript-reader.ts   # 防御性解析 transcript.jsonl + readLastUserInputStamp 同轮步号指纹
│   │   ├── hook-session-start.ts  # SessionStart 钩子（20KB 多块 injectSteps + 非导演隔离与分叉绑定 + 外部世界书 statData 回写 default + 导演 5 分钟 TTL 握手 + [Current Turn User Input] 注入 + isWriterSubagent 标记）
│   │   ├── hook-pre-invocation.ts # PreInvocation 钩子（/rp 会话级 rpModeActive 零污染隔离、/rp off 退出、OOC 去重放行、stagedSidePaneInput 安全提升与三层同轮防重、非导演同轮步号去重）
│   │   ├── hook-pre-tool-use.ts   # 宿主已验证写手绑定时的提交编号补齐
│   │   ├── analyzer-runner.ts / table-db-runner.ts # 周期分析、填表与剧情规划
│   │   ├── im-bridge-sidecar.ts   # 可选 IM 通道子进程
│   │   ├── mcp-server.ts          # 6 个公开工具 + 1 个 App 网关；轻量面板载荷、分片导入、周目与状态同步
│   │   └── update-*.ts            # update-service（检查网络层）/ update-store（update-check.json 缓存）/ update-runtime（lib/*.mjs 动态 import 封装）/ update-activity（进程内任务计数）/ update-lock（锁存活与宽限判定）
│   └── ui/                        # 【侧边栏 MCP App】React + Vite 单文件（暖墨衬线书卷风）
│       ├── App.tsx                # 7 个顶栏入口（正文 / 角色 / 玩家 / 预设 / 世界书 / 记忆 / 设置）；「记忆」与「状态与设置」页内均为顶部横行子 TAB 分组
│       ├── CharacterCardLibrary.tsx # 角色库：20 张分页、搜索、激活置顶、收藏及缩略图
│       ├── UserPersonas.tsx       # 多玩家人设面板
│       ├── TableDatabaseSettings.tsx / PeriodicAnalyzerSettings.tsx # 记忆→结构化数据库栏：表库、剧情导演与并入的周期档案分析（RUBY v3）
│       ├── app-rpc.ts             # App 专用动作统一经 story_app_call 调用
│       ├── png-unpack.ts          # 浏览器端 PNG V2/V3 本地解包（tEXt/iTXt）与 160px Canvas 缩略图压缩
│       ├── FloorRenderer.tsx      # 通用三路楼层渲染器（正则优先 → 未知自定义 XML 标签折叠 → 记忆摘要折叠/隐藏 → iframe 沙箱隔离）
│       ├── sandbox-shim.ts        # 统一 CSP 安全 iframe srcDoc 底座（safeJsonForInlineScript 防 </script> 逃逸、正版 Zod v4 / lodash-es / Mvu / 防 100vh 高度回环）
│       ├── MvuZodRuntimeHost.tsx  # 静默后台沙箱宿主（onLoad 同步与引用稳定化，自动运行助手脚本注册 Zod Schema 并回写 stat_data）
│       ├── MvuTreeView.tsx        # 通用可折叠 stat_data 属性树
│       ├── TavernFrontendHost.tsx # 通用侧边栏卡片前端美化 / 悬浮球舞台（全 iframe 沙箱，无 new Function）
│       ├── UpdatePanel.tsx / update-view.ts # 更新 banner 与「关于与更新」子页（纯展示 + 判定纯函数）
│       └── styles.css             # 暖深墨信纸横纹 + 宋体衬线 + 顶栏布局 + 滑块字号/行距变量绑定
├── plugin/                        # AGY 插件清单模板（由安装器打包复制至全局插件目录并原子替换）
│   ├── plugin.json                # 插件清单（版本与前后端保持一致）
│   ├── mcp_config.json            # 挂载 dist/agy/mcp-server.js
│   ├── hooks.json                 # SessionStart / PreInvocation（20s），另含 PreToolUse（5s）
│   ├── agents/story-writer.md     # 纯净互动小说写手 Agent（内联 story_commit_turn 签名，禁止动笔前查库）
│   ├── agents/story-director.md   # 单窗口导演调度 Agent（中性 Turn Router；写手/规划跨轮复用租约，用满才销毁）
│   ├── agents/story-writer-enhanced.md / story-analyzer*.md # 可选加强写手与周期分析子体
│   ├── agents/story-plot-planner*.md # 剧情导演（阶段目标生成器）子体：维护目标账本并下达本轮推进指令
│   ├── sidecars/im-bridge/sidecar.json # IM sidecar 清单
│   ├── skills/rp/SKILL.md         # `/rp` 一键开玩与 `/rp off` 退出规范（单窗口零污染隔离）
│   └── assets/logo.svg
├── README.md & LICENSE            # 公开安装文档（含 AI 助手自动安装说明、合规叠甲与生态致谢）与 Apache-2.0 协议
├── scripts/install.mjs            # 独立免依赖安装器（源码检出自动 esbuild 打包后端 + 原子替换 + 失败回滚）
├── scripts/install-plugin.mjs     # 兼容入口，直接转发给 scripts/install.mjs
├── scripts/uninstall.mjs          # 卸载并干净注销 config.json / hooks.json（默认保留 plugin_data 用户数据）
├── scripts/build-release.mjs      # 方案 A：esbuild 预打包后端（免 node_modules）并生成 .bundle.gz 与 Release .zip
├── scripts/bump-version.mjs       # 一键同步 package.json / plugin.json / RUNTIME_VERSION / UI_VERSION 版本号
├── scripts/update-worker.mjs      # 独立后台更新进程入口（Node ≥ 20 检查 → runUpdateWorkerCli）
├── lib/                           # 安装生命周期核心（atomic-fs 原子写、package 校验与 Zip 打包、lifecycle 安装/卸载/回滚；另有 update-manager 更新状态机与 worker 启动、activity-probe 更新前任务探测、proxy-detect / proxy-fetch 系统代理探测与经代理 fetch）
└── tests/                         # Vitest 单元与集成测试；使用项目测试样本，不提交私人素材
```

---

## 2. 已实现的核心机制

### 2.1 严格 ST 顺序拼装 + 20 KB UTF-8 分块防截断 & 15 万上下文动态预算
- **`SessionStart` 严格组装顺序**（[prompt-assembler.ts](./src/core/prompt-assembler.ts)）：
  `staticText`（预设前半段 + 角色卡 + 常驻世界书） → `Turn #0 Opening Scene` → `Resumed Story Turns`（按角色与周目续接 `stories/` 中相应的 JSONL，历史不按固定楼层数截断，按 15 万上下文预算从最新楼层倒序填充，并对旧楼层按真实深度执行 `promptOnly` 正则压缩） → `Triggered World Info`（基于最近 6 楼与本轮输入） → `compactState` → `postHistoryText`（如 `[[WAVE_CONTEXT_END]]` / `output_contract`） → `[TavernInAGY Delivery]`。
- **UTF-8 分块防截断**：`splitIntoInjectChunks(text, 20480)` 按 UTF-8 字节数在段落边界安全拆分成多条 `injectSteps`（每条 ≤ 20 KB），在单次 Hook 进程 stdout 内一次性输出，彻底规避 Antigravity 单步 `systemMessage` 的 ~24 KB 截断上限（实测单次 Hook 输出 **25 块 × 20 KB = 500 KB / `187,883` input tokens**，<1 秒完整送达、0 字节截断、前缀缓存全命中）。
- **AGY 缓存优化**：新建配置默认 `postHistoryRefreshInterval = 0`（`postHistoryText` 仅开局钉死一次，普通续聊轮次 `PreInvocation` 零冗余注入）；首轮注入后自动推进 `lastPostHistoryTurn = turnCount + 1`，防止旧配置 `interval = 1` 在第 1 轮双重注入。

### 2.2 单窗口子智能体导演模式（`story-director` + `directorMode`，默认开启）
为在不污染左侧历史会话列表的前提下，实现「上下文始终新鲜且可控（换卡/换人设/改楼层/回滚即时生效，同时把重复的上下文重拼成本压下来）」：
1. **导演主窗口（`story-director`）**：
   - 在 [story-director.md](./plugin/agents/story-director.md) 的 YAML frontmatter 显式声明 `mainAgent: true` 与 `tools: [invoke_subagent, manage_subagents, send_message]`（既获得子智能体调度权，又从源头剥离编程/查库/写作工具）。
   - **`tools:` 的取舍**：导演（主 Agent）必须保留 `call_mcp_tool`，它靠它调 `story_open_panel` / `story_get_state` / `story_save_snapshot`；**子智能体一律不写 `call_mcp_tool`**——宿主会报 `[unknown component: tool "call_mcp_tool" not found in registry]`，而 MCP 工具不走这份白名单，不列时子智能体反而能正常调用 `call_mcp_tool` 与 `story_*` 工具。
   - 主窗口新开时，由于 `shared.pendingDirectorInput` 为空，`SessionStart` 直接返回 `{}`（**0 字节剧情设定注入**），避免导演被长篇设定洗脑成写手。
2. **5 分钟 TTL 握手与防漏传兜底协议**：
   - 用户发送消息 → 主窗口 `PreInvocation` 捕获 `lastUserInput`，写入共享 `default` 会话的 `pendingDirectorInput`、`pendingDirectorInputAt`（5 分钟 TTL）与 `lastUserInputForCommit`（防止 `story_commit_turn` 漏传 `userMessage` 导致丢气泡/重Roll无法填回），仅向主窗口注入 1 行极短调度锚点（优先用会话与 transcript 的用户输入步号辨认同轮，重复输入同一文案仍可以是新的一轮）。
   - 导演立刻调用 `invoke_subagent(TypeName="story-writer", Model="inherit")` → `story-writer` 子智能体启动触发 `SessionStart` → 消费清空 `pendingDirectorInput`，注入完整 20 KB 分块设定（含 Author's Note、15 万上下文预算内的当前周目存档与动态世界书）。
   - `story-writer` 单轮直出调用 `story_commit_turn` 落笔 → 回报 1 行楼层索引，主窗口永远只留 1 行索引（无任何正文残留）。
3. **子智能体租约（lease）：写手与规划跨轮复用，只有分析子体用完即毁**：
   - 写手子智能体**不再每轮销毁重建**。它启动时在共享 `default` 会话登记一条租约（子体会话 id、已服务轮数、上下文占用、故事键、上下文签名、已服务楼层的滚动哈希），导演在下一轮用 `send_message` 唤醒同一个写手，而不是再 `invoke_subagent`。
   - 被唤醒的写手必须先调用 `story_get_state`（新增可选参数 `pullTurnContext: true`，工具总数仍为 7）拉取**本轮增量**：本轮 `turnId`、用户输入、导演剧情指导、**脚本注入提示**、本轮新触发的世界书（含角色卡内嵌世界书）、被规划促成的词条、**被规划点名召回的纪要行**（`<recall>AMxxxx</recall>`，TableDB 世界书里带 `recallCodes` 的常驻条目，`[Recalled Chronicle]` 段，按内容指纹去重只发一次）、TableDB / 档案常驻条目的变化（`[Updated World Info]`）、实时状态；`PreToolUse` 提交闸门会拒绝没拉过增量的复用写手（`writerTurnBinding.requiresDelta`）。
   - **唤醒即注入**：被导演 `send_message` 唤醒的租约子体（写手 / 规划），其本轮材料改由 `PreInvocation` 钩子**注入**（规划子体弹出当轮 plot 任务、写手生成增量并记 `lastDeltaPullTurnId`），走与全新子体 SessionStart 相同的 ≤20 KB 字节分块通道。实测中约 8.6 千字 / 19.7 KB 的工具返回也会被宿主判为过大并落盘成 `output.txt`，子体没有读文件的工具；`story_get_state{pullTurnContext}` 与 `{pullAnalyzerJob}`（过长时按 `jobPart: 2..N` 分片）只作为没收到注入时的兜底。
   - **静态块只补发一次**：Author's Note 与记忆契约随写手首轮启动包下发，租约记下它们的摘要（`staticPromptDigest`），只有摘要变化时增量里才重发这两段；脚本注入提示每轮只随增量交付一次，交付后即从共享会话清空。
   - **退役条件**（任一命中即销毁旧写手并重新派发干净写手）：服务轮数达上限（默认 8 轮）、上下文占用达上限（默认 10 万 token，取子体 transcript 最新一次模型调用的 `input_tokens + cache_read_tokens`）、故事作用域变更（换卡/换存档/换人设/换预设/换模型档位）、**卡 / 预设 / 世界书集合的内容指纹变化**（`computeLeaseContentKey`，只换 id 不换正文不触发）、已服务楼层被编辑或回滚、`/rp off` 或导演模式关闭。
   - **剧情导演（阶段目标生成器）**：原先每轮都跑的 QRF「前置剧情规划」已改造为按楼层周期运行的剧情导演——默认每 20 楼一次（与 RUBY 导演的 `cycleLength` 一致），可开自适应（导演在输出里给「下次刷新: K」，夹到 2–上限），输出改为一个 `<director>` 块（阶段 / 长期 / 中期 / 短期目标 / 下一步 / 本轮推进 / 伏笔 / 禁则）。导演维护每存档的**目标账本**（`director/<storyKey>.json`：目标、指令、调度、历史上限、写手回执），写手每轮都从启动包与增量里拿到 `[Director Ledger]`，本轮指令以 `[Director Plot Guidance]` 下发；写手提交时可用 `plotAdvance` 附一行回执，导演下轮读到。格式不合规时按 `retryLimit`（默认 2，同 RUBY）重试；楼层回滚时按 RUBY 的 `floorShift` 规则顺移调度楼层。**防漂移两条规则（同 RUBY `minSpacing` 思路：数值写进配置与提示词、引擎逐项校验而非只信模型）**：① `minSpacing`（默认 0 = 不限制）为相邻两次导演运行的最低间隔，自适应「下次刷新」与固定间隔都不会低于它，模型给出的 K 低于该值会被提升并在 `history[].warnings` 记一条警告；② `stallFloors`（默认 40 楼，0 = 关闭）为短期目标停滞阈值，账本记 `goalSetFloor`（仅当短期目标文本真正改写时重置），连续 N 楼未改写时提示词出现【停滞告警】且提交契约要求本轮改写短期目标，引擎对原样重复（忽略标点/空白）或省略短期目标的输出直接判为可重试失败（`retryable`），旧账本保持不变。设置项在「记忆 → 剧情导演（阶段目标）」。
   - 前置剧情规划子智能体同样按租约跨轮复用，按增强/纯净/`self` 分别派发到独立定义 `story-plot-planner-enhanced` / `story-plot-planner`（`resolveDirectorSubagentTypes` 的 `plannerType`），不复用后台分析子体的类型；被唤醒的规划子体由 `PreInvocation` 钩子弹出当轮 plot 任务并注入，`story_get_state{pullAnalyzerJob:true}`（过长时按 `jobPart: 2..N` 分片）仅作兜底；任务对复用规划是**增量**的（`【本轮增量任务】`：只列新增或变化的命中词条、变化的表行、新档案条目与上次服务之后的新楼层，世界书索引仅在变化时重发），全新规划仍拿完整版；**后台分析子智能体（`story-analyzer`）仍然用完即毁**，不登记租约。

3. **UI 与交互打磨（v0.7.3）**：
   - 已彻底移除旧版「无状态单轮模式」与旧内置「快捷走法选项」横条，导演模式下自动隐藏多余的「✨ 分支续写」；
   - 新增 **外观与页面尺寸**（缩放 80~130%、正文字号 12~22px、行距 1.4~2.2、阅读版心宽度；滑块本地即时预览+松手防并发写盘）、**作者注释（Author's Note）**、**无损多周目存档（`存档 1 · N轮` / `+ 新存档`）**、以及 **手动填回式 `↻ 重Roll本楼`**；
   - 沙箱 `sandbox-shim.ts` 完整支持 `getCurrentMessageId()`、范围 `getChatMessages(range)`、`/setinput` 填入输入框、`/send` 直接发送与 1600px 自适应高度。

### 2.3 全生态社区预设、正则、MVU、EJS 与侧边栏直聊
- **真·通用无硬编码 ST 正则与三路渲染（`regex-engine.ts` + `FloorRenderer.tsx` + `sandbox-shim.ts`）**：
  - 展示顺序为 `全局展示正则 → 预设展示正则 → 卡片展示正则 → 通用未知自定义标签兜底 (foldUnknownCustomTags) → 三路分流 (splitFloorSegments)`。
  - **不再硬编码任何预设的特定标签或抢跑截胡**：预设自带的选项美化、思维链卡片、以及卡片自带的 `<StatusPlaceHolderImpl/>` 楼层状态栏（`mvu-engine.ts` 已保留占位符供卡片正则消费）全部原汁原味由正则渲染。
  - **未知自定义 XML 标签通用兜底**：正则跑完后，对任何未见过的新预设/卡片自定义标签 `<xxx>...</xxx>`，正文容器词（`content`/`story`/`narrative` 等）自动剥壳、未消费的空自闭合占位符静默隐藏，其余全部自动折叠为原生暖纸 `<details>` 抽屉，绝不裸奔污染正文。
  - **统一 CSP 安全 iframe 沙箱（`sandbox-shim.ts`）**：凡含 `<style>` / `<script>` / `<!DOCTYPE` / `on*=` 的正则输出一律隔离进自适应高度 `<iframe sandbox="allow-scripts" srcDoc>`，彻底杜绝样式串扰与 `new Function` CSP 拦截；内置 `TavernHelper`（含 `replaceVariables`/`insertOrAssignVariables`/`updateVariablesWith`/`getLastMessageId`/`triggerSlash`）、`SillyTavern.getContext()`、轻量 `_`（lodash）与 `toastr`，并支持选项按钮点击直发及 MVU 变量双向回写。
  - 解除底部内置选项条强绑定：`story-writer.md` 不再要求模型拆填 `options`，`story_commit_turn` 若未传 `options` 自动清空 `latestOptions` 避免换预设后残留旧选项。
- **净室 MVU Zod & EJS 引擎现状（`mvu-engine.ts` + `ejs-engine.ts` + `MvuZodRuntimeHost.tsx` + `sandbox-shim.ts`）**：
  - **100% 独立净室重写**，不复制任何第三方社区插件源码，零 AGPL 传染；
  - **EJS（ST-Prompt-Template）**：内置真实 `ejs` 渲染，支持 `<% %>`、`<%- %>`、`@@preprocessing`、`getvar`、`setvar`、`getwi`、`getchar`、`stat_data` 与 `_`；
  - **真·通用 MVU Zod 运行时**：
    - 后端 [mvu-engine.ts](./src/core/mvu-engine.ts) 支持 `[initvar]` 初始化、开场白内嵌 `<update>` 初始补丁、`<json_?patch>`（RFC 6902 `replace`/`add`/`remove`）与 `_.set`/`_.assign`/`_.unset`/`_.add`，全程强制 `_` 前缀只读保护；
    - 前端通过 npm 别名引入正版 **`zod4`（Zod v4）**（与后端 MCP SDK 的 `zod v3` 互不冲突）与正版 **`lodash-es`**，经侧边栏挂载到隔离沙箱 `window.z` 与 `window._`，零外网 CDN 依赖；
    - 静默后台宿主 [MvuZodRuntimeHost.tsx](./src/ui/MvuZodRuntimeHost.tsx) 自动运行当前激活卡/预设的助手脚本（自动剥离外网 CDN `import 'https://...'` 行并支持顶层 `await`），完整支持 `registerMvuSchema(schema | () => schema)`、`Mvu`（`events`/`getMvuData`/`replaceMvuData`/`setMvuVariable`/`getRecordFromMvuData`）、`getAllVariables()`、`setChatMessages`（含 `swipe_id` 与 `data.stat_data` 写回）及 `eventOn` + `document` `CustomEvent` 双发事件生命周期。
- **多开场白、大卡导入与阅读器体验（v0.7.5）**：
  - **大卡本地解包与分片导入**：[png-unpack.ts](./src/ui/png-unpack.ts) 在浏览器本地解包 PNG `tEXt`/`iTXt` 并用 `<canvas>` 压出 `160px` 轻量缩略图，文本超过前端 `384 × 1024` 字符分片阈值时走 `story_app_upload_chunk`；后端 JSON 导入总量上限为 20 MiB。`buildBootstrapPayload()` 只发激活卡完整字段与预算内头像；库中其他封面按页请求；
  - **多开场白与交互跳转**：解析 V2/V3 `alternate_greetings`，`#0` 开场白右下角提供 `‹ 1/N ›` 翻页与点击数字直跳，同时兼容卡片内置 `setChatMessages([{ message_id: 0, swipe_id }])` 与 `/swipes-go N` 跳转；切换开场白时同步应用该开局自带的 MVU `<update>` 初始态并同步到 `SessionStart` 提示词；
  - **外链图床 CSP 放行**：`mcp-server.ts` 在 `resources/read` 的 `contents[0]._meta.ui.csp.resourceDomains` 实时返回过滤后的合法图床域名（自动排除 `https://...` 等占位符），沙箱内置 `<meta name="referrer" content="no-referrer" />`；
  - **编辑与性能**：每层（含 `#0` 开场白与 `#1..#N` 正文）右上角常驻小铅笔编辑按钮；默认仅渲染最近 **10 楼**（可在设置中按 `2~200` 调整），顶部点击按步长懒加载更早楼层；iframe 高度改为按 `body` 实际可见子元素底部计算，折叠动画后零空白残留；侧边栏挂载 `#send_textarea` / `#send_but` 兼容原版选项脚本填入与直发。
- **宽容单通道交付与实时同步**：
  - `story_commit_turn` 的 Zod Schema 兼容常见可选字段差异（如数字/字符串及纯字符串数组 `options`）；正文交接另有独立的 `turnId` 校验，不能用宽容字段规则放行过期或跨窗提交。成功时返回精简 `delta: true` 载荷。
  - `story-writer.md` 与 `story-director.md` 均明文内联 `story_commit_turn` 精确调用签名，并严格禁止动笔前调用 `story_get_state` / `story_search_lorebook` 或读 schema `.json`，大幅压缩单轮延迟；**唯一例外**是被复用的写手，它必须先调用 `story_get_state`（`pullTurnContext: true`）拉取本轮增量，否则提交闸门会拒绝这一轮。
  - 侧边栏等待正文时按故事修订号轻量轮询（前 3 分钟约每 2.5 秒，随后约每 5 秒）；新楼层落盘后自动同步并清除 `pendingSend`。用户可结束侧栏等待，带提交编号的取消会恢复输入，但不等同于停止宿主生成；`#0` 开场白楼层常驻置顶不消失。
- **完整资产管理**：
  - 侧边栏支持导入/切换/删除 PNG/JSON 角色卡、社区预设、外部世界书；
  - 支持内联编辑预设条目内容与 Role、独立开关预设正则、展开查看与独立开关角色卡内嵌世界书（`character_book`）每一条词条。

### 2.4 角色库、多玩家人设与按需加载（v0.9.1）
- **顺序与搜索**：`card-library.ts` 在按导入时间排序的基础上把当前激活卡放到第一位，再按名称/标签与收藏筛选，最后切成每页 20 张。顶部与底部均可翻页或跳页；激活的角色卡符合筛选并升到首位时回第一页，移除末页的最后一张后收敛到有效页。
- **局部请求与缓存**：`CharacterCardLibrary.tsx` 只渲染当前页，通过 App 网关调用 `story_app_card_avatars`。每次最多请求 20 个 ID，封面字符串合计预算为 1,200,000 字符，超预算旧头像会退回占位。近期缓存最多 200 项、9,600,000 字符；切页/搜索忽略旧响应，手动刷新会清缓存并重试。
- **收藏独立持久化**：`story_app_card_favorites` 通过本地仓储原子写入 `card-favorites.json`，只保存 ID，不改卡内容、激活状态、周目或会话文件。删除后不再返回该收藏；重新打开角色页会等前一次收藏写入完成再读取。
- **玩家人设与周目**：「玩家」页共用当前玩家身份，回合快照固定本轮身份，切换人设不改已有楼层。角色、预设与存档切换的状态加载仍走原有 MCP 入口，不能从角色库的搜索或收藏状态推导当前周目。

### 2.5 分层记忆、周期分析与可选 IM（v0.9.0 起）
- **TableDB**：`table-db-*.ts` 与 `table-db-runner.ts` 提供模板、结构化表行、自动/手动填表、行锁和回滚快照。模板可设为新存档默认；要把模板应用至有数据的当前存档，必须显式选择并二次确认清空范围。
- **RUBY 周期分析 / 剧情导演**：周期档案分析（兼容角色卡内嵌的 RUBY v3 配置）是结构化数据库的上层动态档案，配置位于「记忆 → 结构化数据库」栏内（与表库同屏；`SharedExecutorSettings` 提供的共享后台执行器选择 / 子智能体档位 / 外部副模型 API 表单位于上方数据库主卡片的 `executorSection` 插槽，周期分析卡片只保留一行当前执行器指引）；不开结构化数据库时周期分析仍按「底层总结数据源」回退（卡内静态 TavernDB 汇总条目 → 逐楼小总结 → 纯增量原文）；剧情导演（阶段目标生成器，原 QRF）配置位于「记忆 → 剧情导演（阶段目标）」。两者共用共享后台执行器（子智能体或外部 OpenAI-compatible API），默认关闭，不应在未启用时对剧情注入或发请求。「状态与设置」页的其余设置按功能分为 7 个顶部横行子 TAB：状态总览（MVU 前端宿主、脚本异常、变量树、基础状态栏）/ 外观与阅读（外观与页面尺寸、作者注释、渲染与世界书）/ 文本处理（敏感词注音过滤、前置校准语料）/ 运行与存档（运行架构、多周目存档管理）/ 扩展与插件（托管扩展与宿主 DOM 挂载）/ 外部连接（卡片脚本外部模型 API 转发开关、双向 IM 通道）/ 关于与更新（版本信息、渠道切换、插件内更新）。
- **双向 IM**：`im-bridge-sidecar.ts` 与 `plugin/sidecars/im-bridge/sidecar.json` 管理 Telegram、飞书、Discord、Matrix 的收发；通道默认关闭。启用前绑定目标，凭据由用户配置并独立保存在插件数据目录，不能回填到公开样本或普通 bootstrap 载荷。
- **IM 过程输出（`im-progress.ts` / `im-channels.ts` / `im-dispatcher.ts` / `transcript-reader.ts`）**：开关 `imBridge.processOutput`（默认开，UI「过程输出」）。生成期间向 IM 发送一条简短进度行：**优先镜像主窗口中导演自己写的俏皮进度便签**（`readLatestDirectorProgressNote` 从主会话 `transcript.jsonl` 读取本轮 `USER_INPUT` 之后的 `PLANNER_RESPONSE.content`，`normalizeDirectorProgressNote` 只接受不超过 160 字、以 emoji 开头或含「喵」的短句，拒绝楼层索引行 `✦ 第 #N 楼已落笔…`、OOC 回复与含 `[PLOT_READY]` / `story-*` / `jobId` 等内部字样的文本）——例如 `🎨 正在进行剧情规划喵～，请稍等一下下～`、`✍️ 剧情规划好啦，正在努力码字中喵～…`、`📝 故事写好啦，正在整理小本本档案喵～…`；没有便签时回退到固定文案：`🖋️ 正在构思剧情…`（开始占位）→ `🗺️ 剧情规划已完成 · 正在落笔…`（`commitPlotPlanSubagentResult` / `runExternalApiPlotPlan` 成功时）→ 若落笔后有后台整理（`evaluatePostCommitBackgroundWork` 有排队）则 `📚 后台整理中（记忆库 / 动态档案）…` → `📚 后台整理已完成（记忆库 N 组 · 档案 N 项）`（子智能体在最后一次 `story_update_state{analysisCommit}` 且 `remainingCount === 0` 时；外部 API 在 `enqueueStoryWork` 哨兵排空后；早到的完成信号记在 `imRuntime.progressBackgroundDoneAt`，由 settle 直接收尾）。便签更新由 `syncImProgressFromTranscript` 负责（sidecar 1.5s 泵循环与侧栏 `story_app_im_poll_inbox` 轮询各调一次；只在有可编辑进度行且便签变化时才编辑；`progress.noteText` 记录已展示的便签，切到「后台整理中」后旧便签不会回弹，只有更新的便签才会替换）。Discord / Telegram 原地编辑同一条消息（Discord 用 `-# ` 子文本行），无后台时正文送达即删除，有后台时保留「已完成」小字条；飞书 / Matrix 不能廉价编辑，只发完成节点的单条提示（规划节点同样优先用便签文字）。状态存于 `imRuntime.progress`，超过 5 分钟视为过期并清理；`onlyReplyToImTurns` 对本地回合生效时不发。

### 2.6 插件内更新（检查 + 点击更新）

- **检查**：`src/core/update-check.ts`（纯逻辑）+ `src/agy/update-service.ts`（网络，fetcher 可注入）+ `src/agy/update-store.ts`（`<dataDir>/update-check.json` 缓存，TTL 12 小时）。网络只在后端发起，侧栏只渲染快照；钩子不参与；全部 fail-open。
- **系统代理**：`lib/proxy-detect.mjs` 只读系统设置（Windows 注册表 / macOS `scutil --proxy` / Linux `gsettings` + 环境变量），不扫描端口、不做连通性验证；`lib/proxy-fetch.mjs` 的 `createUpdateFetcher()` 提供 fetch 兼容层（HTTP CONNECT / SOCKS5），候选逐个尝试后回退直连。检查与下载共用它。
- **任务检测**：`lib/activity-probe.mjs` 的 `probeActivity(dataDir, now)` 读 `plugin_data` 下的会话与运行时 JSON，只保留 `block`（回合已派发未落盘、回合进行中、暂存输入未消费、Stop 钩子回合未落盘、复用子智能体未落盘、分析器排队/在途、剧情规划待消费、待处理分支、IM 待投递队列）与一种 `warn`（状态文件读不到）。IM / 手机伴侣「在线但空闲」不参与判定。不要复用 `isDirectorBusy()`。后台外部模型任务（`enqueueStoryWork`）落盘后没有磁盘痕迹，由 `src/agy/update-activity.ts` 的进程内 `background-api` 计数在点击时补上。
- **安装**：`lib/update-manager.mjs`（`startUpdate` / `updateStatus` / `runUpdateJob`）+ `scripts/update-worker.mjs`。状态机 `preparing → downloading → verifying → ready → installing → completed / failed / rolled-back`；状态、锁、日志与 job 目录都在 `plugin_data` 下。有拦截项时只下载不安装（`ready`），安装始终需要用户点击；替换前在 `beforePromote` 里再探测一次。
- **worker 启动**：detached node（`spawn(process.execPath, …, { detached: true, windowsHide: true })` + `unref()`）。只有实测发现 worker 被宿主连带杀掉时才加 `explorer.exe` 交接。
- **锁规则**：`update.lock` 只看 worker 进程是否存活 —— 存活就一律不碰（恢复与新任务都等它退出），只有 pid 已死才接管；超过 15 分钟只追加提示，不接管。worker 自带 10 分钟看门狗（超时写 `failed`、释放锁、非零退出）；看门狗管不到被同步代码卡死的 worker，此时需手动结束 `update-worker` 进程。stage 到 `jobs/<uuid>/bootstrap/` 的 10 个文件缺一即报错（任务探测缺失时不能静默放行）。状态查询同样不提前判在途 worker 超时（pid 存活时原样返回，超过 12 分钟才报 `failed`）。锁判定与「本进程自锁 90 秒宽限」在 `src/agy/update-lock.ts`：worker 始终没接管锁时，状态查询把该次尝试结算为 `failed` 并释放锁。
- **中断恢复**：`lib/lifecycle.mjs` 写 `plugin_data/install-recovery.json`（`replacing` / `verifying` / `verified`），`recoverInterruptedInstall()` 在 worker 启动、MCP server 启动与状态查询时尝试回滚。标记里的 `backupComplete` 说明备份是否完整：原位覆盖的备份是拷贝，只有标记为完整才回滚；`replacing` 阶段备份不完整时安装目录还没被动过，只恢复配置登记并清标记，绝不用半份备份覆盖可用安装。
- **检查器依赖资产命名（改发布流程前必读）**：检查器按 `tavern-in-agy-v{version}.bundle.gz` 与同名 `.sha256` 查找资产，优先使用 GitHub API 返回的 `digest`；仓库地址来自随包分发的 `project.json` 的 `githubUrl`（必须是 `https://github.com/{owner}/{repo}`）。改名、去掉 `.sha256` 或改 `project.json` 字段都会让「可安装」判定失效。
- **硬约束**：更新模块禁止 `console.log`（stdio 协议）；后端 TS 不能静态 import `lib/*.mjs`，只能经 `src/agy/update-runtime.ts` 按绝对路径动态 `import()`；新增的 `lib/*.mjs` 与 `scripts/update-worker.mjs` 必须同时列进 `lib/package.mjs` 的 `PACKAGE_ITEMS` 与 `scripts/build-release.mjs` 的 `INSTALLER_COPY_FILES`。

---

## 3. 开发、测试与安装命令

```powershell
# 后端/core 类型检查（UI 交给 Vite 构建与侧栏冒烟测试）
npm run typecheck

# 运行单元与集成测试
npm test

# 编译后端 TypeScript + Vite 单文件 MCP App UI (dist/ui/index.html)
npm run build

# 仅编译后端（未改 src/ui/ 时更快）
npm run build:backend

# 安装/更新插件到 C:\Users\<user>\.gemini\config\plugins\tavern-in-agy
# 内部走与 Release 相同的 esbuild 免 node_modules 预构建包 + staging/备份/原子替换/失败自动回滚，
# 不会再在插件目录创建指向仓库的 node_modules junction；用户数据保存在 plugin_data 目录。
npm run install:plugin

# 卸载并干净注销配置（默认保留角色卡与存档；加 -- --purge-data 才会删除用户数据）
npm run uninstall:plugin

# 生成 GitHub Release 产物（dist-release/tavern-in-agy-v*.zip 与 .bundle.gz 及 .sha256）
npm run build:release

# 修改版本号（同步 4 处版本字段，发布 tag v* 前必须先跑）
npm run bump:version -- 0.11.4

# 从当前分支拉取、同步依赖并安装更新
npm run update
```

> **发行与版本规则**：推送 `v*` tag（如 `v0.11.4` 或预发布 `v0.11.4-beta.1`）会触发 `.github/workflows/release.yml`，先校验 tag 版本与 `package.json` 一致，再跑 typecheck / 全量测试 / `build:release`，最后通过 `gh release` 把 `.zip`、`.bundle.gz` 和 SHA-256 校验文件上传到该 tag 所在仓库的 GitHub Release。安装/卸载的用户侧说明见 [docs/INSTALL_AGENT.md](./docs/INSTALL_AGENT.md)。

> **热更新规则（务必牢记）**：
> - 改了 `src/agy/mcp-server.ts`：构建安装后 **必须在 Antigravity 的 MCP Servers 设置中点击刷新/重启 `tavern-in-agy`**，否则旧 Node 进程会静默剥离新字段（曾导致 `directorMode` 按钮点不亮）。
> - 只改了 `src/ui/`：构建安装后重开右侧边栏即可热加载最新 HTML。
> - 只改了 `src/agy/hook-*.ts` 或仅由 Hook 消费的核心模块：构建安装后下次 Hook 触发即刻生效；若核心模块也被 MCP Server 载入，仍需刷新 `tavern-in-agy`。
> - 改了 `plugin/agents/*.md`：安装后需 **新开对话窗口** 才会加载新 Agent 的 frontmatter（含 `tools:` 白名单）。

---

## 4. 关键避坑与 Antigravity 底层铁律（血泪经验）

1. **单条 Hook `systemMessage` 约 24 KB 截断上限（单脚本 stdout 总长无 24 KB 限制）**：
   - 截断仅作用于 `injectSteps` 数组内单条元素，而非整个 Hook 的 stdout。**统一通过 `splitIntoInjectChunks(text, 20480)` 在单次进程内输出多条 20 KB 分块**（已实测 25 块 / 500 KB / 18.7 万 token 零截断、耗时 <1s）。
2. **Subagent 钩子与工具特性**：
   - `invoke_subagent` 拉起的子智能体 **只触发 `SessionStart`，不触发 `PreInvocation`**，且可直接通过 `call_mcp_tool` 调用 MCP 工具。
   - 插件 Custom Agent 默认**不具备** `invoke_subagent` / `manage_subagents` 工具，必须像 `story-director.md` 一样在 frontmatter 显式声明 `tools: [invoke_subagent, manage_subagents, send_message]`。
   - **开启 RP 模式方式**：Antigravity **不存在 `/agents` 斜杠命令**，AGY 2.0 桌面端主窗口输入框下也没有独立 Agent 下拉框；正确操作是在需要玩 RP 的窗口发送 **`/rp`** 绑定单窗口导演模式并打开侧边栏，退出发送 **`/rp off`**（其他普通编程窗口 100% 零注入）。
3. **Subagent 模型档位限制**：
   - `invoke_subagent.Model` 与 Agent frontmatter 的 `model:` **只接受 4 个抽象枚举**：`inherit` / `flash_lite` / `flash` / `pro`，无法填具体模型代号（如 `4 neon`、`4 hydrogen`）。
   - 若想实现「导演用 `4 hydrogen` + 写手用强模型」，只能主窗口左下角手动选 `4 hydrogen` 并让导演派发时传 `Model: "pro"`（具体 `pro` 档映射哪款模型以客户端实测为准）；若要精确锁定 `4 neon` / `4 carbon`，则主窗口选目标模型并保持 `Model: "inherit"`。
4. **空白欢迎页（Welcome back）无 `message` 能力**：
   - 当左侧还是新窗口欢迎页、未发送过任何消息时，没有 `owning conversation`，宿主下发给侧边栏的 `hostCapabilities` 不含 `message`（输入框会禁用）；先在左侧发第一句建立对话后刷新/重开侧边栏即可解锁。
5. **共享 Session 与 Conversation Session 同步**：
   - MCP Server 写入的 `state` 与 `statData` 存在 `sessions/default.json`，而 Hook 按 `payload.conversationId` 读写。Hook 必须先从 `default` 同步最新 `state` 与 `statData`；且 `PreInvocation` 必须跳过 `/^\/[a-z0-9_-]+(?:\s|$)/i` 斜杠命令，避免输入 `/story-engine` 或 `/compact` 触发全量注入。
6. **AGY 1 MiB 轨迹上限与头像/内嵌世界书元信息**：
   - 模型工具返回体必须调用 `buildBootstrapPayload({ omitAvatars: true })` 控制体积，但**必须保留 `embeddedLorebookEntries` 轻元信息**，否则 UI 合并状态时会把角色卡内嵌世界书冲成 `0/N` 无法展开。
7. **Windows / 环境约束**：
   - Windows PowerShell 5.1 不支持 `&&`，串联命令必须用 `; if ($LASTEXITCODE -eq 0) { ... }`。
   - 复杂一次性脚本避免在 PowerShell 里用 `node -e`（引号会被吞），请写临时 `.mjs` 脚本。
   - MCP App 沙箱禁 `localStorage`/`IndexedDB`，所有持久化必须走 `app.callServerTool()`；UI 有意不调用 `applyHostStyleVariables()`，保持暖墨衬线书卷主题。

8. **v0.7.3 两轮深度自审已彻底修掉的 10 处暗坑（切勿回退）**：
   - 50 楼以后轮询卡死 → 改为比对最新楼层 `turnId`（不再比对 `length`）；
   - 连发相同短句（如“继续”）吞握手信号 → 仅当明确 `invocationNum > 1` 时才同轮去重；
   - Windows 滑块并发写盘锁冲突 → 滑块本地即时预览+松手落盘，`writeJsonAtomic` & `rewrite` 加随机后缀防 rename 冲突；
   - 导演 60s TTL 过短 → 放宽至 5 分钟；模型漏传 `userMessage` → `PreInvocation` 兜底补齐；
   - 沙箱高度 820px 截断 → 放宽至 1600px；删当前激活卡残留状态 → 同步清空 `state`/`statData`；
   - 外层 `<div>` 包裹 `<details>` 被劈断 → `hasUnclosedContainerTag` 保护容器完整性；
   - PowerShell 双引号内 `$1` 会被展开为空变量 → 禁止在 PowerShell 双引号 `node -e` 里写正则 `$1` 替换。

9. **v0.7.5 新增避坑铁律（切勿回退）**：
   - **MCP App CSP 必须挂在 `resources/read` 的 `contents[0]._meta.ui.csp`**，仅挂在 `server.resource()` 注册元数据上会被宿主忽略导致所有外链图床被 `default-src 'none'` 拦截；
   - **大 PNG 角色卡严禁整图 Base64 单次直传**，必须走 `png-unpack.ts` 本地解包 + 缩略图压缩；文本超过前端阈值才走 `story_app_upload_chunk`，`callTool` 必须拦截 `res.isError`，不能假报成功；
   - **iframe 折叠缩高不可用 `document.documentElement.scrollHeight`**（它不会小于当前 iframe 视口高度），必须按 `body` 实际可见子元素的 `getBoundingClientRect().bottom` 计算；
   - **`styles.css` 中 `.story-prose` 不得重复硬编码 `font-size` / `line-height`**，必须统一绑定 `--prose-font-size` 与 `--prose-line-height`。

10. **v0.8.1 新增避坑铁律（切勿回退）**：
    - **侧边栏无回显暂存严禁直接写 `pendingDirectorInput`**：`story_app_stage_director_input` 只写 `stagedSidePaneInput`，必须等 `PreInvocation` 校验当前窗口 `rpModeActive === true` 后才提升为 `pendingDirectorInput`，防止未 `/rp` 或发送失败时留下 5 分钟地雷劫持无关窗口/子智能体；
    - **AGY 同一轮内会多次触发 `PreInvocation` 且未必传 `invocationNum > 1`**：必须依赖 `readLastUserInputStamp`（`transcript.jsonl` 最新 `USER_INPUT` 的 `step_index|created_at`）+ `lastDispatchedStagedAt` + `directorCommittedAt` 三层防重锁，且 `PreInvocation` 绝不可删除 `stagedSidePaneInput`（统一由 `SessionStart` 消费清空）；
    - **关闭的 `<details>` 内嵌 HTML 文档**：Chromium 对关闭 `<details>` 后代元素的 `innerText` 返回 `""`，`splitFloorSegments` 必须解包内嵌 `<!doctype html>...</html>` 文档，且 `memory-engine.ts` 匹配裸 `<summary>` 前必须先剥离 `<details>...</details>`；
    - **MCP 返回载荷剥离每楼 `statData`**：大卡单份 `statData` 可超 125 KB，返回给 UI 的 `storyTurns` / `committedTurn` 必须剥离楼层 `statData`（仅磁盘 JSONL 保留快照用于回滚），避免长局撞爆 1 MiB 轨迹上限；
    - **MVU 宏与 Zod 垫片**：`macro-engine.ts` 与 `ejs-engine.ts` 必须同时展开 `stat_data`/`display_data`/`delta_data`；`sandbox-shim.ts` 的 `runRegisteredSchemas` 必须 `return current;`（不得返回旧 `STAT`）；`applyMvuUpdates` 必须单遍按源码顺序执行 lodash 更新；
    - **前端发送与 iframe 安全**：`App.tsx` 回车发送必须检查 `!e.nativeEvent.isComposing`、`onSetInput` 必须同步 `composerTextRef.current`、`MvuZodRuntimeHost` 必须校验 `cardFrontend.cardId === activeCard.id` 并记录 `bakedStatJsonRef`、三处 `onMessage` 必须校验 `evt.source === iframeRef.current?.contentWindow`；
    - **ST V2/V3 世界书 `entry.extensions` 与槽位落位**：`parseLorebookJson` 必须读取 `entry.extensions` 中的 `prevent_recursion`、`exclude_recursion`、`delay_until_recursion`、`selectiveLogic`、`position`、`depth`、`scan_depth`（不可只读顶层驼峰字段，否则会引发跨角色递归雪崩）；`prompt-assembler.ts` 将常驻蓝灯与动态绿灯统一按 `position`（`before_char` / `after_char` / `in_chat`）、`depth` 降序与 `insertion_order` 升序精确回填对应槽位；
    - **YAML `[initvar]` 与通用正文美化沙箱**：`mvu-engine.ts` 支持 JSON/JSONC + `js-yaml` 双解析（仅当原文以 `{` 开头时才提取 `{...}` 防止误吞 YAML 内联 `{}`）；`sandbox-shim.ts` 内置 `jQuery`/`$`、`errorCatched`、`tavern_events` 与内存 `localStorage`，正文美化走 `liteProseMode: true` 精简垫片；`FloorRenderer.tsx` 对含 `#chat .mes .mes_text` 正文美化脚本的卡片自动启用 `sandbox="allow-scripts"`（不带 `allow-same-origin`），且历史楼层最多仅最新 10 楼（`depth < 10`）挂载沙箱 iframe；
    - **EJS 隔离与存储缓存**：`ejs-engine.ts` 使用真实 `lodash-es` 并暴露 `variables` 全局对象；`prompt-assembler.ts` 逐条渲染世界书 EJS 防止单条报错连坐整块；`storage.ts` 对卡片/预设/世界书启用 `mtimeMs + size` 内存缓存（轮询 0 重复 `JSON.parse`）。

---

## 5. 下一步规划与待办路线图

1. **【v0.8.0 已落地】记忆插件基础版（Memory Plugin · 滑动窗口 + 逐楼小总结）**：
   - 借鉴社区记忆插件（如 `ST-BaiBai-Book`）的消息级叶子摘要与分层压缩思路，采用净室独立实现：
   - **提示词约束（[memory-engine.ts](src/core/memory-engine.ts) + [prompt-assembler.ts](src/core/prompt-assembler.ts)）**：开启总开关后，自动在上下文末尾注入 `[Memory Summary Contract]`，约束模型每轮正文末尾附带约 200 字（可调，支持自定义提示词）的 `<memory_summary>...</memory_summary>` 客观剧情小总结；落盘时自动提取并兼容 `<wave_summary>` / `<summary>` 存入 `StoryTurn.memorySummary`。
   - **精确按楼滑动窗口（[story-log.ts](src/core/story-log.ts)）**：喂给模型时仅保留最新 `recentFullFloors` 楼（默认 10 楼 = 5 轮玩家输入 + 5 轮 AI 正文，支持 6 / 7 / 8 / 10 / 12 等任意奇偶楼数）的完整正文，更早的所有楼层全部替换为 `[Earlier Story Memory]` 逐楼小总结；历史旧楼缺失摘要时自动轻量化摘录降级。
   - **独立「记忆」Tab 与阅读器折叠（[App.tsx](src/ui/App.tsx) + [FloorRenderer.tsx](src/ui/FloorRenderer.tsx)）**：顶部导航单独开设「记忆」栏，提供总开关、实时全量/压缩楼层统计、完整正文窗口配置、摘要字数/显示方式/自定义提示词，以及逐楼记忆时间线（支持手动修改与历史补写）；正文阅读器中默认将 `<memory_summary>` 优雅折叠为小条或隐藏，不干扰沉浸阅读。
2. **【历史路线图，部分已落地】记忆插件进阶演进（Memory Plugin Roadmap · Phase 2–4）**：
   - 当前已上线 TableDB 结构化记忆与 RUBY 的外部 OpenAI-compatible API 执行器；下列原路线保留供追溯，不表示每项实验（例如分层摘要森林、独立 Gemini/Ollama 接入）都已实现。
   - **Phase 2 · 分层滚动大总结（Hierarchical / Rolling Summary）**：当早期逐楼小总结累积超过阈值（例如每 10～20 轮）时，支持归并生成章节级/阶段级「大总结」（摘要森林结构），支持手动锁定、编辑与回滚，让百轮超长局也能稳定控制上下文体积。
   - **Phase 3 · 结构化记忆簿（Structured Memory Book）**：按实体维度独立追踪「人物关系变迁」「角色专属认知与秘密（防止角色跨场景全知）」「重要物品/地点状态」「未完伏笔与故事线」，并结合世界书/关键词触发机制按需召回。
   - **Phase 4 · 外部独立 API / 旁路模型总结（External API Summarizer）**：支持配置独立的 OpenAI 兼容 / Gemini / 本地 Ollama 等外部轻量化模型端点，在后台异步为旧楼批量补齐缺失摘要、提炼结构化记忆或生成阶段大总结，完全不占用主对话模型上下文与额度。
3. **导演与写手异构模型配对实测（按用户需求）**：
   - 若用户需要，可在 `story-director` 配置中增加可切换的派发档位（`inherit` vs `pro`），方便主窗口选轻量模型搭配强推理写手实测路由。

---

## 6. Git 版本里程碑

- `v0.1.0` ~ `v0.7.2`：核心引擎 → AGY Hooks/MCP → 暖墨单文件阅读器 → 真 MVU/EJS → 正则三路渲染 → 单窗口导演模式 + 12 KB 分块防截断
- `v0.7.3`：默认开启导演模式 + 全链路中性命名（`story_*` / `story-director` / `story-writer` / `story-engine`）+ 真·通用无硬编码渲染管线 + `getCurrentMessageId`/范围 `getChatMessages`/`/setinput` 沙箱垫片 + 外观与页面尺寸调节 + Author's Note + 无损多周目存档 + 手动填回式 `↻ 重Roll本楼` + 两轮 10 处深水区修复 + 隐私清洗与公开 `README.md`
- `v0.7.4`：单进程 20 KB 分块（500 KB / 18.7 万 token 实测零截断）+ 15 万上下文动态历史预算 + Apache-2.0 协议与净室独立实现声明
- `v0.7.5`：大卡 PNG 前端解包 + 384 KB 分片上传 + 真·通用 MVU Zod v4 / 完整 `lodash-es` 后台常驻沙箱（`registerMvuSchema` 工厂函数、`Mvu.events` 双发、`getAllVariables`、`setChatMessages`）+ 多开场白翻页/直跳/初始态补丁 + `resources/read` 动态外链图床 CSP + 每层小铅笔编辑 + 10 楼分页懒加载 + 卡片/预设脚本独立开关 + iframe 折叠精准缩高与 `#send_textarea`/`#send_but` 桥接
- `v0.8.0`：记忆插件基础版（顶部独立「记忆」Tab + 总开关 + 提示词约束每轮 ~200 字 `<memory_summary>` + 精确按楼滑动窗口仅喂最新 N 楼完整正文/更早楼层全给小总结 + 逐楼时间线编辑补写 + 正文折叠展示）与 Phase 2–4 进阶记忆/外部 API 规划
- `v0.8.1`：`/rp` & `/rp off` 单窗口零污染隔离 + 导演无回显安全暂存路由与三层同轮防重锁 + 16 项安全加固与 18 项全链路捉虫修复 + ST V2/V3 世界书 `entry.extensions` 递归防雪崩与蓝绿灯按 `position`/`depth`/`order` 精确回填槽位 + YAML `[initvar]` + 通用 `jQuery`/`errorCatched`/`tavern_events` 沙箱与 `#chat .mes .mes_text` 正文美化沙箱 + 65 主流图床/CDN CSP 白名单 + 3 项核心性能优化（最新 10 楼 iframe 上限、`storage.ts` 41x `mtimeMs` 缓存、`liteProseMode` 精简垫片）与 EJS `variables`/`lodash-es`/逐条隔离修复（全量 12 套件 / 63 用例通过）
- `v0.8.8`–`v0.8.9`：双向 IM 桥接（PR #17）、多玩家人设、分轮提交保护、MCP App 单网关、兼容与安全修复。
- `v0.9.0`：TableDB、QRF、周期分析（社区 PR #18）、IM MVU 状态展示，纯净默认子体和可选加强子体并存。
- `v0.9.1`：角色库搜索、按页加载缩略图、激活卡置顶、独立收藏、20 张分页与跳页；补齐构建更新和版本不一致提醒。
