# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.11.2** — 已完成并发布 `v0.11.2`（提示词历史净化 + 玩家最新输入提示行 + 跨窗口子体租约防卡死 & 僵尸自愈）。
- **最近完成**：
  - **跨窗口子体租约防卡死与僵尸自愈（`types.ts` / `writer-lease.ts` / `hook-pre-invocation.ts` / `hook-session-start.ts` / `commit-turn.ts` / `mcp-server.ts` / `plugin/agents/story-director.md`）**：
    - `isLeaseOwnedByWindow` + `evaluateLease` 强校验 `rootConversationId`（`writerLease` 与 `plannerLease` 同步覆盖）；换新窗口时判 `different-root-window` 静默丢弃旧租约，**不跨窗 `send_message` 也不跨窗 `kill`**，直接新开子体；
    - 新窗口 `/rp` 绑定时立即清理不属于当前窗口的旧租约（同窗口重复 `/rp` 不误清）；`plannerLease` 登记补充 `directorOriginConversationId` 回退；
    - 新增 `pendingReuseTurnId` / `pendingReuseFloorCount` 确定性自愈：正常提交时清零，若上一轮复用未落盘（如重启 AGY 后子体在内存销毁导致 `undelivered`）且楼层未增长，下一轮自动判 `previous-reuse-uncommitted` 退役重建，彻底杜绝死循环卡死；`story-director.md` 补 `kill` 找不到旧子体时直接忽略并新建的容错。
  - **提示词历史净化与玩家最新输入提示行（`text-ranges.ts` / `regex-engine.ts` / `story-log.ts` / `prompt-assembler.ts` / `turn-delta.ts` / `hook-session-start.ts` / `hook-pre-invocation.ts`）**：
    - `formatForForkResume` 新增 `depthOffset`（新回合传入 `1`），使上一楼 AI 深度对齐 SillyTavern 的 `depth = 1`，让 `minDepth: 1` 的 ST `promptOnly` 正则精准生效；
    - 历史楼层（记忆插件开/关双分支）与开场白 `selectedGreeting` 统一净化：先执行 `<memory_summary>` 与开场白 `<initvar>`/`<update>` 剥离，再按准确深度跑 `placement: 2, target: 'prompt'` 正则，最后经 `stripPromptOptionBlocks` 兜底剥离 `<wave_options>` / `<options>` / `<choices>` / `<actions>` 等行动选项块（跳过代码块与行内代码，不改动磁盘原文）；
    - 世界书关键词扫描缓冲区（`hook-session-start.ts` / `hook-pre-invocation.ts` / `turn-delta.ts`）同步剥离历史选项块与 `<memory_summary>`，防止未选中选项里的关键词误触发世界书；
    - 保持 `[Current Turn User Input]`（新开写手）与 `[User Input]`（复用写手增量）原位置不变，在其正前方统一添加提示行 `【本段为用户最新输入内容，故事后续发展以本段为基础：】`。
  - **v0.11.1 原地更新角色卡 & 反封号合规加固**：`story_app_import_card` 支持 `replaceCardId` 原地覆盖角色卡（保留聊天/多存档/MVU/收藏及无图 JSON 头像回退，内联确认栏避免 iframe `window.confirm`）；`external-api-proxy.ts` 重命名为 `external-api-client.ts`；7 个 `plugin/agents/*.md` 统一设为 `excludeDefaultComponents: false`。
  - **既有底座（v0.10.x–v0.11.0）**：`plain_text_stop_hook` 零工具纯文本直出默认模式 + `mcp_tool` 兼容；写手/剧情导演跨轮租约复用（增量投递、内容指纹退役、开关可控）；TableDB 结构化数据库与滑动窗口小总结双层独立记忆；周期档案分析（RUBY v3）；双向 IM 桥接与俏皮进度便签镜像；QuickJS WASM EJS、MVU、JS-Slash-Runner 三层正则与脚本沙箱兼容。
- **验证状态**：`npm run typecheck`、严格 UI `tsc`、`npm test`（**50 套件 / 473 用例全绿**，含 `tests/prompt-sanitization.test.ts` 4 例及 `tests/writer-lease.test.ts` 36 例）、`npm run build`、`npm run install:plugin`（`v0.11.2`）全部通过。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），工具名含前缀严守 ≤ 64 字符；
  - 版本同步：发版必须同步 4 处版本号（`package.json`、`plugin/plugin.json`、`RUNTIME_VERSION` in `src/agy/mcp-server.ts`、`UI_VERSION` in `src/ui/App.tsx`）；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 提示词净化：仅洗进提示词与世界书扫描的副本，绝不修改 JSONL 原文与侧边栏显示；`CURRENT_USER_INPUT_NOTICE` 放在 `[Current Turn User Input]` / `[User Input]` 之前保持原有结构位置；
  - 严禁提交未跟踪目录 `台账内容/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git 操作按需配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 视主人需求评估可选「外部 API 直连流式写手模式」或社区旧卡「脚本绑定提示词」兼容。
2. 视需求补齐 ERA 变量框架、剩余世界书高级规则（`probability` / `sticky` / `group` / `matchWholeWords`）或 Prompt Inspector。

## 4. 核心文件索引
- `src/core/prompt-assembler.ts` / `story-log.ts` / `regex-engine.ts` / `text-ranges.ts`：提示词组装、历史深度对齐与净化、行动选项/initvar 剥离及 ST 正则引擎
- `src/core/writer-lease.ts` / `src/agy/turn-delta.ts`：写手/导演租约账本与复用增量组装
- `src/agy/hook-session-start.ts` / `hook-pre-invocation.ts` / `hook-stop.ts` / `commit-turn.ts`：三钩子注入、纯文本 Stop 落盘与回合提交
- `src/agy/mcp-server.ts` / `external-api-client.ts` / `im-*.ts` / `table-db-runner.ts` / `analyzer-runner.ts`：MCP 网关、外部副模型客户端、IM 桥接与后台分析调度
- `src/ui/App.tsx` / `CharacterCardLibrary.tsx` / `sandbox-shim.ts` / `MvuZodRuntimeHost.tsx`：暖墨直聊阅读器、角色卡库（含原地更新）与 MVU/JS-Slash-Runner 沙箱
- `plugin/agents/story-director.md` / `story-writer*.md` / `story-analyzer*.md` / `story-plot-planner*.md`：纯净与可选加强版自定义智能体清单
