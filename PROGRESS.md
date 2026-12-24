# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.11.3** — 已完成并发布 `v0.11.3`（编号行动选项提示词解析、历史净化与 MVU 开场白初始化补全、跨窗口 `/rp` 接管清理与同文本重试自愈）。
- **最近完成**：
  - **v0.11.3 提示词净化与租约回归加固（`story-input.ts` / `text-ranges.ts` / `regex-engine.ts` / `memory-engine.ts` / `plot-planner.ts` / `prompt-assembler.ts` / `story-turn-handoff.ts` / `hook-pre-invocation.ts` / `hook-session-start.ts` / `turn-delta.ts` / `commit-turn.ts` / `table-db-runner.ts` / `transcript-reader.ts` / `mcp-server.ts`）**：
    - **编号选择提示词解析**：新增 `src/core/story-input.ts`（`choiceNumber` / `withSelectedAction` / `buildStoryInput`），在历史选项块已剥离的前提下，仅在提示词与世界书扫描副本中将纯编号选择（`2` / `选2` / `第二个` 等）解析追加 `\n【已选行动】...`（零污染磁盘 JSONL；`commit-turn.ts` 防写手回写展开文本并 `.trim()`）；
    - **净化边界与 MVU 开场白修复**：`findNestedTagSpans` 边界由 `\b` 改为 `(?=[\s/>])` 避免误删 `<actions-log>` / `<choices:history>`；补齐 `buildFallbackSummary`、剧情规划师（场景与扫描缓冲）及非导演模式 `transcript`（仅洗助手消息）的选项块净化；开场白 MVU 初始化统一改走 `applyMvuUpdates`，支持带属性 `<update type="...">` 与纯 `<update>` 开场白；
    - **跨窗口接管与僵尸重试闭环**：`PreInvocation` 引入 `newUserStep` 让 `step_index` 推进后的同文本重试（「继续」）不再被 300s/30s 兜底去重吞掉，直接触发 `Router · Replace` 僵尸自愈；新窗口 `/rp` 接管时同步 `clearTurnHandoff` + `clearPlotHandoff`（保留 `lastIssuedCommitId` 拦截旧窗口迟到落盘，不误伤 `table_db`/归档任务）；租约唤醒入口补 `isLeaseOwnedByWindow` 校验，`runExternalApiPlotPlan` 写回前补回合/窗口防竞态校验。
  - **既有底座（v0.10.x–v0.11.2）**：`plain_text_stop_hook` 零工具纯文本直出默认模式 + `mcp_tool` 兼容；写手/剧情导演跨轮租约复用（`rootConversationId` 绑定 + `pendingReuseTurnId` 僵尸自愈 + 内容指纹退役）；提示词历史深度对齐（`depthOffset: 1`）与玩家最新输入提示行；原地更新角色卡（`replaceCardId`）；`excludeDefaultComponents: false`；TableDB + 滑动窗口小总结双层独立记忆；RUBY v3 周期档案分析；双向 IM 桥接；QuickJS WASM EJS、MVU、JS-Slash-Runner 三层正则与脚本沙箱兼容。
- **验证状态**：`npm run typecheck`、严格 UI `tsc`、`npm test`（**50 套件 / 490 用例全绿**，含 `tests/prompt-sanitization.test.ts` 17 例及 `tests/writer-lease.test.ts` 38 例）、`npm run build`、`npm run install:plugin`（`v0.11.3`）全部通过。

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
- `src/core/story-input.ts` / `prompt-assembler.ts` / `story-log.ts` / `regex-engine.ts` / `text-ranges.ts`：编号选择提示词解析、提示词组装、历史深度对齐与净化、行动选项/initvar 剥离及 ST 正则引擎
- `src/core/writer-lease.ts` / `story-turn-handoff.ts` / `src/agy/turn-delta.ts`：写手/导演租约账本、回合/规划交接清理与复用增量组装
- `src/agy/hook-session-start.ts` / `hook-pre-invocation.ts` / `hook-stop.ts` / `commit-turn.ts`：三钩子注入、纯文本 Stop 落盘与回合提交
- `src/agy/mcp-server.ts` / `external-api-client.ts` / `im-*.ts` / `table-db-runner.ts` / `analyzer-runner.ts`：MCP 网关、外部副模型客户端、IM 桥接与后台分析调度
- `src/ui/App.tsx` / `CharacterCardLibrary.tsx` / `sandbox-shim.ts` / `MvuZodRuntimeHost.tsx`：暖墨直聊阅读器、角色卡库（含原地更新）与 MVU/JS-Slash-Runner 沙箱
- `plugin/agents/story-director.md` / `story-writer*.md` / `story-analyzer*.md` / `story-plot-planner*.md`：纯净与可选加强版自定义智能体清单
