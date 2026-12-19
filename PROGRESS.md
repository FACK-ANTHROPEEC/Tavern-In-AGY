# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，不反代 AGY，不抽取账号凭据）。
- **当前阶段**：**v0.9.1** — `dev` / `main` 的代码基线为 `bb1e869`：角色库支持搜索、激活项置顶、收藏、20 张分页与跳页；保留 v0.9.0 的 TableDB / RUBY / QRF、双向 IM、纯净/加强双子智能体与多轮审计加固。
- **最近完成**：
  - **IM 过程输出 + 剩余开关统一（`src/agy/im-progress.ts` / `im-channels.ts` / `im-dispatcher.ts` / `im-bridge-sidecar.ts` / `mcp-server.ts` / `table-db-runner.ts` / `src/ui/ImBridgeSettings.tsx` / `App.tsx` / `SensitiveFilterSettings.tsx` / `PromptPaddingSettings.tsx`）**：
    - **外部 IM 过程输出**：新增 `imBridge.processOutput`（默认开）与 IM 设置页「过程输出」开关。一轮演绎进行中在 IM 渠道显示一条简短进度：`🖋️ 正在构思剧情…`（sidecar `pumpOnce` 唤醒成功后 / 侧栏中继 `story_app_stage_director_input`）→ `🗺️ 剧情规划已完成 · 正在落笔…`（导演提交规划成功：`commitPlotPlanSubagentResult` / `runExternalApiPlotPlan`）→ `📚 后台整理中（记忆库 / 动态档案）…`（`story_commit_turn` 把 `evaluatePostCommitBackgroundWork` 的结果 `backgroundPending` 交给 `dispatchImTurnOutput`）→ `📚 后台整理已完成（记忆库 N 组 · 档案 N 项）`（子智能体最后一个 `analysisCommit` 且 `remainingCount === 0`；外部 API 在 `enqueueStoryWork` 排空后；早到信号用 `imRuntime.progressBackgroundDoneAt` 交给 settle 收尾）。Discord / Telegram 原地编辑同一条消息（Discord 用 `-# ` 子文本行；无后台时正文送达即删除，有后台保留「已完成」小字条），飞书 / Matrix 只发完成节点的单条提示；`renderImProcessText` / `resolveImProgressTarget`（优先本轮来源会话，否则默认目标，受 `onlyReplyToImTurns` 约束），状态存于 `imRuntime.progress`，5 分钟过期清理；新增 `sendImProgressMessage` / `editImProgressMessage` / `deleteImProgressMessage` / `imProgressEditable`（`im-channels.ts`）。
    - **剩余开关统一为胶囊开关**：「记忆 → 滑动窗口与摘要」的「窗口开关」大按钮改为标题行右侧 `st-switch`；「状态与设置 → 文本处理」下敏感词过滤 3 项（启用过滤 / 内置词库 / 注音提示）与前置校准语料 2 项（启用注入 / 内置语料池）由普通复选行改为「说明 + `st-switch`」行。新增 `tests/im-progress.test.ts`（9 例）与 settings-layout 2 条断言。
  - **页面排版优化：周期档案分析并入「记忆 → 结构化数据库」，设置页改为顶部 TAB 分组（`src/ui/App.tsx` / `TableDatabaseSettings.tsx` / `PeriodicAnalyzerSettings.tsx` / `mcp-server.ts`）**：
    - 原在「状态与设置」的 `<PeriodicAnalyzerSettings>`（周期档案分析，兼容 RUBY v3 配置）移入「记忆 → 结构化数据库」栏，经 `TableDatabaseSettings` 新增的 `afterOverview` 插槽渲染在主数据库卡片与表格编辑卡片之间，与表库同屏、共用共享执行器与状态刷新；`story_app_get_table_db_status` 同步返回 `analyzerStatus`，切到该栏即刷新；「结构化数据库」标签的 `●` 同时反映表库或周期分析已启用。相关提示文案（`external-api-proxy.ts`、TableDatabaseSettings 两处指引、`App.tsx` 前端加载失败提示）改为新位置。
    - **共享后台执行器上移到数据库主卡片**：把「分析执行器」选择、「子智能体档位」选择与外部副模型 API 表单抽成 `SharedExecutorSettings`（`PeriodicAnalyzerSettings.tsx` 导出），经 `TableDatabaseSettings` 的 `executorSection` 插槽渲染在「结构化记忆数据库」主卡片内（统计栏/警告下方、操作按钮上方）；周期档案分析卡片里只保留一行当前执行器与位置指引。并补充说明：不开结构化数据库时周期档案分析照常运行，数据源按 `summarySource` 回退（卡内静态 TavernDB 汇总条目 → 逐楼小总结 → 纯增量原文，20 楼窗口可被「无字符上限」解除）。执行器与子智能体档位各占一行（`.row` 标签 + 下拉，不再挤在同一样式行里换行）；「文本处理」下敏感词配置与前置语料配置的 `<textarea>` / `<select>` 统一改用 `.textarea` / `.input`（与作者注释一致的主题样式，去掉无类名的原生控件与内联字号/等宽样式）。
    - **控件样式统一（对照「剧情渲染与世界书设置」：开关 / 选择 / 数字，每项一行）**：「结构化数据库」与「剧情导演（阶段目标）」两栏里的所有复选开关（剧情导演启用、自适应间隔、附带表库概览、自动解析 recall、表库总开关、纪要 AM 编码顺延保护、导入时同时应用并重置表格、周期档案分析启用 / 反八股清洗 / 沿用卡片任务格式 / 无字符上限、外部 API 的 DeepSeek 思考）统一改为 `.st-switch` 胶囊开关；数值按钮组（触发间隔 6/10/20/30/50、最低间隔、停滞阈值、参考近几轮）改为 `input[type=number]` 并在失焦/回车时夹取保存（`commitPlotNumber`）；自适应间隔、自适应上限、格式重试次数、各开关与下拉各自独占一行（左标题+说明、右控件）；表库「填表与蓝灯参数」折叠区与周期分析的开关也摊平成逐行设置；外部 API 的 Temperature / Max Tokens / 思考强度 / DeepSeek 思考拆成逐行。自定义提示词与模板 JSON 文本框统一用 `.textarea`。
    - 「状态与设置」页其余设置按功能分为 5 个顶部横行子 TAB（`stateSubTab`，与「记忆」页同款按钮行）：📊 状态总览（MVU 前端宿主、脚本异常、MVU 变量树、基础状态栏）/ 🎨 外观与阅读（外观与页面尺寸、作者注释、剧情渲染与世界书设置）/ 🧹 文本处理（敏感词注音过滤、前置校准语料注入，启用时带 `●`）/ 🧠 运行与存档（多周目存档管理、运行架构）/ 🔌 外部连接（卡片脚本外部模型 API 转发开关、双向 IM 通道，IM 启用时带 `●`）。新增 `tests/settings-layout.test.ts`（5 例）锁定分组归属与合并位置。
  - **提示词去身份句精简与规范化（`src/core/prompt-assembler.ts` / `plot-planner.ts` / `table-db-engine.ts` / `analyzer-engine.ts`）**：删去与 Agent 定义重复的「你是谁」身份句——写手交付块第 1 条不再以「当前处于纯净互动小说创作模式」开头，TableDB 不再自称「结构化剧情记忆数据库整理助手」，规划不再自称「前置剧情规划导演（QRF Plot Planner）」；移除 `[Story Panel Delivery]` 标签，四段规则块统一为 `[System Rule]` 置顶 + 一行置顶文案 + 编号列表项（子项 `-`），角色设定统一交给 `plugin/agents/*.md`。导演定义新增 Progress notes（主窗口的等待提示用「表情 + 可爱尾音」且不出现 id / 工具名 / 标签），并由每轮的调度标记附带同一条规则（`PROGRESS_NOTE_HINT`），这样在定义安装之前就已打开的窗口也立即生效。
  - **子智能体租约：写手与规划跨轮复用，分析子体仍用完即毁（`src/core/writer-lease.ts` / `src/agy/turn-delta.ts` / `hook-pre-invocation.ts` / `hook-session-start.ts` / `hook-pre-tool-use.ts` / `mcp-server.ts` / `App.tsx`）**：
    - 写手子智能体不再每轮销毁重建：启动时在共享 `default` 会话登记租约（子体会话 id、已服务轮数、上下文占用、故事键、上下文签名、已服务楼层滚动哈希），导演下一轮用 `send_message` 唤醒同一个写手。
    - 复用写手必须先调用 `story_get_state`（新增可选参数 `pullTurnContext: true`，MCP 工具总数仍为 7）拉取本轮增量（本轮 `turnId`、用户输入、剧情指导、脚本注入提示、新触发世界书（含角色卡内嵌世界书）、被促成词条、被规划点名召回的纪要行（`[Recalled Chronicle]`，常驻条目按已见词条去重只发一次）、实时状态）；`PreToolUse` 闸门拒绝未拉增量的复用写手。
    - 静态块（Author's Note + 记忆契约）随首轮启动包下发，租约记摘要（`staticPromptDigest`），仅在变化时随增量重发；脚本注入提示每轮只交付一次，交付后清空共享会话。
    - 退役条件：服务轮数（默认 8）、上下文占用（默认 10 万 token，取子体 transcript 最新模型调用的 `input_tokens + cache_read_tokens`）、换卡/换存档/换人设/换预设/换模型档位、**卡 / 预设 / 世界书内容指纹变化**（`computeLeaseContentKey`）、已服务楼层被编辑或回滚、`/rp off`、导演模式关闭。前置剧情规划子智能体同样按租约复用；后台分析子智能体不登记租约、用完即毁。
    - 设置页新增「写手复用上限（轮 / 上下文）」两档下拉；Agent 定义改写在 `welcome-vault/agent` 副本目录，待统一迁移。
    - **导演模式 `turnCount` 归位**：`shared.turnCount` 改为锚定剧情日志的已提交楼层数（派发时按下发楼层取值、`story_commit_turn` / `story_app_append_turn` 提交后同步、回滚/切档/导入/删档/IM 撤回经 `syncSessionToStoryKey` 等同步；写手 SessionStart 也按已提交楼层初始化）——导演模式下 `{{lastMessageId}}`、`currentTurn` 与 `story_get_state.turnCount` 不再是 0/1，且重复派发或未提交不会虚增。
    - **规划租约轮数计数**：`story_update_state{analysisCommit}` 成功提交 `plot_plan` 时递增 `plannerLease.turnsServed`（与写手提交落楼对等），此前该字段从不递增、`plannerLeaseMaxTurns` 的规划退役阈值形同虚设。
    - **规划子体独立类型**：两阶段标记 Step 1 改派 `story-plot-planner` / `story-plot-planner-enhanced`（`resolveDirectorSubagentTypes` 新增 `plannerType`，随增强/纯净/`self` 切换），不再借用 `story-analyzer*` 的定义。
    - **复用任务的提示词分片**：`story_get_state{pullAnalyzerJob:true}` 返回的当轮任务提示词超过 20 KB 字节时按行切分为多片（`[Task instructions · Part k/N]`，`activeAnalyzerJobParts` 暂存，提交或清队时删除），模型按 `jobPart: 2..N` 续拉。实测发现宿主工具返回的内联上限低于 20 KB（8.6 千字 / 19.7 KB 的第 1 片仍被落盘成 `output.txt`），因此**唤醒路径改为钩子注入**：被 `send_message` 唤醒的租约子体在 `PreInvocation` 里直接注入当轮材料（规划弹出 plot 任务、写手生成增量并记 `lastDeltaPullTurnId`），走 SessionStart 同款 ≤20 KB 字节分块；`pullTurnContext` / `pullAnalyzerJob`（含 `jobPart` 分片）降为没收到注入时的兜底。规划/写手定义与唤醒消息已同步。
    - **QRF 改造为剧情导演（阶段目标生成器）**：导演不再每轮写场景提纲，而是按楼层周期运行（`plotPlanner.interval` 默认 20，同 RUBY 导演 `cycleLength`；`adaptive` 开启时导演可自定「下次刷新: K」，夹到 2–`maxInterval`），输出改为 `<director>` 块（阶段 / 长期 / 中期 / 短期目标 / 下一步 / 本轮推进 / 伏笔 / 禁则）；每存档新增 `director/<storyKey>.json` 目标账本（目标、指令、调度、历史上限、写手回执），写手每轮在启动包与增量里收到 `[Director Ledger]`，本轮指令仍走 `[Director Plot Guidance]`；写手提交可带 `plotAdvance` 回执，导演下轮读它。格式不合规按 `retryLimit`（默认 2）重试，楼层回滚按 RUBY `floorShift` 顺移调度。设置项从「前置剧情规划 (QRF)」改为「剧情导演（阶段目标）」，新增触发间隔 / 自适应上限 / 重试次数。
    - **导演防漂移：`minSpacing` + 短期目标停滞阈值（同 RUBY `minSpacing` 思路）**：`plotPlanner.minSpacing`（默认 0 = 不限制）限制相邻两次导演运行的最低间隔，自适应「下次刷新」与固定间隔都被抬到不低于它，K 低于下限时提升并写入 `history[].warnings`（对应 RUBY `validateSchedule` 的 minSpacing 警告）；`plotPlanner.stallFloors`（默认 40 楼，0 = 关闭）配合账本新字段 `goalSetFloor`（仅当短期目标文本真正变化时重置）判定停滞：连续 N 楼未改写时提示词注入【停滞告警】、契约要求改写，`parseDirectorOutput` 把「原样重复（忽略标点空白）或省略短期目标」判为 `retryable` 失败（`applyDirectorFailure`，旧账本不动，可同 `jobId` 重交，超 `retryLimit` 则下轮再试）。设置页新增「导演最低间隔」「短期目标停滞阈值」两行。
    - **复用规划任务改增量（`plot-planner.ts` / `table-db-worldbook.ts` / `table-db-runner.ts` / `analyzer-runner.ts` / `mcp-server.ts`）**：复用规划子体的当轮任务不再重发整份提示词，而是 `【本轮增量任务】`——只含新增或变化的命中词条全文（按 `bookId:uid#内容指纹` 去重）、TableDB 视图里新增或变化的行（按表标题 + 行内容指纹）、新增或更新的动态档案条目、上次服务楼层之后的新楼层、实时状态、本轮玩家输入与交付契约；世界书索引仅在摘要变化时重发，角色基础信息与输出规范沿用首次任务。全新规划与外部 API 仍用完整版；仅当任务确实交给该租约对应的会话时才走增量（`popAndBuildNextSubagentJob` 传 `conversationId`）。本轮已见状态随任务暂存，提交 `plot_plan` 成功后写入 `plannerLease.seenLorebookKeys / plannerPromptDigests / servedFloor`。
    - **实测修复：写手租约在真实宿主下从未登记**：宿主把导演的 `invoke_subagent Prompt` 以 `[Message]` 系统注记投递（`SessionStart` 的 `lastUserInput` 不含 `[Tavern RP dispatch: …]` 标记），`hostBoundWriter` 恒为 false → 无 `writerTurnBinding`、无 `writerLease`，写手每轮都被重新派发；改为由 root 元数据判定（`rootConversationId === directorOriginConversationId` 且 `convId ≠ root`），带过期标记的迟到子体仍被拒绝。同时 `PreToolUse` 兼容宿主以 JSON 字符串传入的工具参数（如 `"\"story_commit_turn\""`、字符串化的 `Arguments`），提交闸门在真实宿主下才真正生效。
    - **闭环审查修复（`turn-delta.ts` / `hook-session-start.ts` / `hook-pre-invocation.ts` / `transcript-reader.ts` / `mcp-server.ts` / `plugin/agents/*.md`）**：增量关键词扫描改为与启动包同一缓冲（最近 6 轮 + 本轮输入）；TableDB 世界书与周期分析档案的常驻条目按内容指纹跟踪，新增或变化时以 `[Updated World Info]` 随增量补发（`constantEntryToken`）；促成词条与点名召回纪要行按内容指纹去重只发一次（`recalledEntryToken`，不再依赖会随插入位移的行 uid）；规划租约补上会话存活判定并沿用 transcript 布局回退（`hasConversationTranscriptLayout`），规划关闭 / 外部 API 执行或规划租约退役时标记会带 kill 指令；`story_app_append_turn` 与超出已服务楼层的 `story_app_edit_turn_summary` 会退役写手租约；各 Agent 定义同步租约流程（导演 Reuse/Replace 标记与条件 kill、写手唤醒后先 `story_get_state{pullTurnContext}`、规划唤醒后先 `pullAnalyzerJob`，并把分析子体的规划契约条目移除）。
  - **角色库与更新流程（`CharacterCardLibrary.tsx` / `card-library.ts` / `storage.ts` / `install-plugin.mjs`）**：
    - 按名称/标签搜索；当前激活卡符合筛选时排到第一页首位；收藏单独落盘到 `card-favorites.json`。20 张/页，顶部和底部均可翻页或跳页；移除末页的最后一张后回到有效页。
    - 角色摘要随 bootstrap 加载，非激活卡缩略图按页分批拉取；近期缓存有条数和体积上限。切换筛选或页码会忽略过期响应；收藏不改角色激活项、周目或剧情状态。
    - `npm run update` 串联拉取、依赖、构建与安装；安装脚本会检测缺失或陈旧的 `dist/`，侧栏会提示清单版本与运行时不一致。
  - **PR #18 周期分析合入与同期记忆功能加固（`table-db-*` / `analyzer-*` / `TableDatabaseSettings.tsx` / `PeriodicAnalyzerSettings.tsx`）**：
    - 集成结构化表格记忆数据库（TableDB，支持模板导入/导出、自动/手动填表、行锁与回滚快照；与滑动窗口小总结并列为独立的第二层记忆，不再接管第一层）、周期后台档案分析器（RUBY，默认关闭 `enabled: false`）、QRF 生成前剧情规划（支持子体与外部 OpenAI-compatible API 双执行器）及 IM 桥接 MVU 状态嵌入；
    - 加固 TableDB 模板导入/恢复默认 8 表：增加“同时应用并重置当前存档”勾选（当前存档有数据时默认取消）及二次确认弹窗展示将被清除的行数/行锁/快照数；
    - 补齐默认 Agent + `/rp` 模式下落笔后 `[PENDING_ANALYSIS:...]` 路由指令、`hook-session-start.ts` 跨窗口 `rootConversationId` 防劫持、及 `pendingSend` 期间锁定手动填表/分析触发。
  - **纯净默认 + 可选加强破甲双子智能体套件（`plugin/agents/*.md` / `types.ts` / `hook-pre-invocation.ts` / `mcp-server.ts` / `App.tsx`）**：
    - 默认保持纯净无破甲 `story-director` / `story-writer` / `story-analyzer`；新增可选 `story-writer-enhanced` + `story-analyzer-enhanced`（同步联动），首次选取弹出「风险提示 / 我已知晓」确认弹窗（`enhancedSubagentAcknowledged` 持久化）；移除可绕过弹窗的 `story-director-enhanced.md`。
  - **侧边栏前端打磨（`App.tsx` / `styles.css`）**：
    - 统一底部操作栏全排控件高度（26px 像素级对齐）；在 `正则：开/关` 左侧新增子智能体快捷下拉（`纯净子体` / `加强破甲` / `内置 self`），与设置页共用防并发切换函数；简化输入框提示为「请在本框内直接输入发送」并刷新过时文案。
  - **v0.8.9 及前期核心底座**：
    - 敏感词台湾注音过滤（`bopomofo-filter.ts`，默认关闭）与前置校准语料注入（`prompt-padding.ts`，默认关闭）；
    - 双向 IM 桥接（PR #17，默认关闭零写盘）；玩家人设管理（`user-personas.ts`）；每轮 `turnId` 交接与 `PreToolUse` 精确匹配；QuickJS WASM EJS 沙箱（零宿主 RCE）；MCP 工具总数 7 个，侧栏动作经 `story_app_call`（工具名含前缀 ≤ 64 字符）；JS-Slash-Runner / MVU / 作用域变量热同步 / 全局+预设+角色三层正则全兼容。
- **验证状态**：`tests/writer-lease.test.ts` 共 31 用例、`tests/director-cycle.test.ts` 共 15 用例（导演输出解析 / 楼层周期调度 / 自适应间隔夹取 / 同楼不重跑 / 回滚顺移 / 账本渲染 / minSpacing 提升与警告 / 停滞判定与时钟重置 / 停滞原样重复与缺省拒绝、改写放行 / 停滞时任务提示含【停滞告警】与契约、提交端到端拒绝后改写通过 / 端到端：导演运行 → 写手收到账本与指令 → 写手回执 → 下轮导演读到回执）、`tests/settings-layout.test.ts` 共 11 用例（周期分析仅从记忆 table_db 分支渲染并经 `afterOverview` 插槽合并 / 切换该栏同时刷新表库与分析状态 / 共享执行器控件位于数据库主卡片 `executorSection` 且周期分析卡片只留指引 / 执行器与档位各占一行 / 文本处理 textarea 与 select 使用 `.textarea` / `.input` / 复选框全部为 `st-switch`、数值按钮组已改为数字输入、自适应三项各占一行 / 文本处理与滑动窗口开关亦为 `st-switch` / 设置页 5 个顶部子 TAB 及归属）、`tests/im-progress.test.ts` 共 9 用例（配置默认与文案 / Discord 原地占位→编辑→删除 / 后台整理中→已完成带计数 / 早到完成信号 / Telegram send→edit→delete / Matrix 仅完成节点 / processOutput 关闭与 onlyReplyToImTurns 门控 / dispatchImTurnOutput 带 backgroundPending 的生命周期），`npm run typecheck` 通过，`npm run build` 通过，`npm test`（**46 套件 / 432 用例通过**）。另用临时调试脚本对真实数据副本跑了 16 轮 + RUBY 手动触发的提示词覆盖矩阵（转储在 `.debug-prompts/`，已 gitignore）。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定不随宿主覆盖。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 个公开工具 + 1 个 `APP_ONLY_META` 网关 `story_app_call`），所有工具名加前缀后严守 ≤ 64 字符；`connectDomains` 收敛为静态 `TRUSTED_CONNECT_DOMAINS`，`resourceDomains` 动态扫描图床；
  - `hook-pre-invocation.ts` / `hook-session-start.ts` / `hook-pre-tool-use.ts`：所有可选后台引擎（`periodicAnalyzer` / `tableDatabase` / `plotPlanner` / `imBridge` / `bopomofo` / `promptPadding`）均默认关闭，关闭时不运行各自的工作流；空队列手动触发占位符保持静默（`injectSteps: undefined`）；
  - `sandbox-shim.ts` + `MvuZodRuntimeHost.tsx`：前端沙箱使用真实 `zod4`、`lodash-es` 与 `js-yaml`；每楼 `statData` 走前端内存缓存，严禁塞回 MCP `storyTurns` 载荷；
  - 严禁提交工作区未跟踪目录 `台账内容/` 及私人角色卡/预设文件；严禁提及不存在的 `/agents` 命令。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&`（拆行执行并检查 `$LASTEXITCODE`）；网络与 Git 凭据沿用本机配置，仓库不要求固定的代理地址。

## 3. 下一步计划（按优先级）
1. 评估并按需实现「混合上下文注入模式」（指令留 Agent/System，剧情与世界书走分页 MCP 工具 `story_load_context` 拉取，作为可切换实验开关）。
2. 跟进 GitHub PR #18 状态回复/收尾与社区反馈。
3. 按需实测导演与写手异构模型配对及长程 TableDB 500 楼稳定性。

## 4. 核心文件索引
- `src/core/prompt-assembler.ts` / `memory-engine.ts` / `table-db-engine.ts` / `analyzer-engine.ts` / `mvu-engine.ts` / `ejs-engine.ts`：提示词组装、分层记忆、TableDB、周期分析、MVU 与 QuickJS EJS 沙箱
- `src/core/writer-lease.ts` / `src/agy/turn-delta.ts`：子智能体租约账本（轮数/上下文/作用域签名/内容指纹/已服务楼层哈希）与复用写手的本轮增量组装
- `src/agy/mcp-server.ts` & `src/agy/hook-*.ts` & `src/agy/table-db-runner.ts` / `analyzer-runner.ts`：MCP 工具与 App 网关、三钩子生命周期与后台分析/填表调度
- `src/ui/App.tsx` / `styles.css` / `TableDatabaseSettings.tsx` / `PeriodicAnalyzerSettings.tsx` / `sandbox-shim.ts` / `MvuZodRuntimeHost.tsx`：暖墨直聊阅读器、快捷子体栏、记忆/分析设置面板与 MVU 沙箱宿主
- `src/ui/CharacterCardLibrary.tsx` / `src/core/card-library.ts` / `src/core/storage.ts`：置顶、搜索/收藏筛选、20 张分页、缩略图预算和收藏文件
- `plugin/agents/story-director.md` / `story-writer*.md` / `story-analyzer*.md`：纯净与可选加强破甲双套子智能体清单
