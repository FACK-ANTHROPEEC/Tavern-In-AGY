# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：`v0.14.5` 已发布在 `main`；当前 **`dev`** 已集成 PR #24 / #25 / #27 / #28 并完成跨 PR 隐藏 Bug 修复、全量测试与本地安装（`main` 暂未动）。
- **最近完成（`dev` 集成批次）**：
  - **PR #24（原生 ST & 酒馆助手运行时兼容）**：`about:srcdoc` 虚拟 `Location`/`localStorage`、宿主 `jQuery`/`parentProxy` 无泄漏桥接、纯异步 `callGenericPopup` Top-Layer `<dialog>`、超 10 楼 `#chat > .mes[mesid="0"] .mes_text` 持久化挂载槽、世界书 `createIfMissing`/`uploadId` 分片/`list|delete`、`saveChat` 同步 `chat[0].swipe_id`、`release-assets` 域名与公网只读 CDN 503 重试、`trim_strings` 容错。
  - **PR #27（后台助手 `/trigger` 转发与回执）**：`MvuZodRuntimeHost` 接管 `tavern:slash` 并保留含 `||` 的 `triggerText`、等待宿主 `tavern:slashResult` 确认、修复 Companion SSE 早到 `send_failed` 竞态；合入后修复了与 PR #24 的 `window.parent` 代理冲突（统一 `originalParent` 收发并补 `onStageImmediateTeardown` 清理）、未知普通斜杠指令不再误弹提示。
  - **PR #25（正文左右方向键导航与候选重 Roll）**：空输入框/阅读区 `←`/`→` 切换开场白、浏览末楼候选（`.jsonl.swipes` sidecar）与末楼 `→` 直接重 Roll + `← 恢复原回复`；合入后融合 `handleSelectGreeting` 与防连点锁、补 `updateFlowLocked` 守卫与 `keydown` 稳定 ref 监听。
  - **PR #28（插件内检查更新与一键安装更新器）**：独立 `lib/update-manager.mjs`、`lib/proxy-detect.mjs`、`lib/proxy-fetch.mjs`、`lib/activity-probe.mjs`、`scripts/update-worker.mjs` 与 `UpdatePanel.tsx`（5 个 `registerAppAction`，严格保持 7 个暴露 MCP 工具、Companion 远程全隔离、SHA-256 逐文件校验与中断恢复）；合入后修复 Windows `in-place` 失败回滚清理残留新文件、`writePackage`/`copyTree` 瞬时锁重试、`project.json` `{owner}/{repo}` 仓库归属强制校验、降级 fetch 手动逐跳重定向校验、worker 早退立即释放锁、及打包 3 层 `chunks/` 路径容错。
  - **基线（已发布至 `v0.14.5`）**：EJS（ST-Prompt-Template）QuickJS 异步 `getwi` 与自检兼容；托管 ST 扩展第三方 `chat/completions` / `embeddings` / `rerank` API 转发；Node 20 CI CDP fallback；384/512 MiB 分片上传与多窗口 `/rp` 接管凭证；秒开优化与移动端 Companion Web PWA（ChaCha20-Poly1305 E2E 加密）。
- **验证状态**：`npm run typecheck`、全量 `vitest`（71/71 套件、796/796 用例，含真实 Chrome E2E）、`npm run build`、`npm run build:release` 与本地安装全绿，`dev` 已推送至 `origin/dev`。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），内部动作走 `registerAppAction`，大载荷经 `McpResponseChunker` / `McpRequestReassembler` 透明分片；
  - `sandbox-shim.ts`：`IS_HELPER_RUNTIME` 下 `window.parent` 被代理为 `parentProxy`，凡涉及 `postMessage` 或 `evt.source` 校验必须使用 `originalParent`（或同时匹配 `originalParent || window.parent`）；`createChatApiFetch`（`src/ui/sandbox-api-proxy.ts`）必须保持 100% 自包含；
  - 发行与安装：程序目录 `~/.gemini/config/plugins/tavern-in-agy`（无 `node_modules`），用户数据目录 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`npm run bump:version -- <ver>` 同步 4 处版本号；GitHub Release 标题始终保留 **`TavernInAGY vX.Y.Z`** 前缀；文案不写“推荐”；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/`、`dist-release/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git/gh 操作配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 在本地 Antigravity 重启验证 `dev` 集成版（方向键重 Roll、后台助手 `/trigger`、超 10 楼挂载与插件内检查更新），确认无误后择机合并 `dev → main` 并发布下一版本。
2. 视性能体感拆分 `App.tsx` 输入框与楼层列表为 `React.memo` 独立组件，逐步瘦身核心大文件。
3. 视需求按 `docs/EXTENSION_AGENT_GENERATION_DESIGN.md` 评估是否落地带防刷护栏的 AGY 轻量子智能体代跑。

## 4. 核心文件索引
- `lib/update-manager.mjs` / `lib/lifecycle.mjs` / `lib/proxy-detect.mjs` / `lib/proxy-fetch.mjs` / `lib/activity-probe.mjs`：插件内自更新引擎、原位恢复、跨平台系统代理栈与活动探针
- `src/agy/update-service.ts` / `update-store.ts` / `update-runtime.ts` / `src/ui/UpdatePanel.tsx`：后端更新检查/缓存/运行时桥接与更新 UI
- `src/ui/sandbox-shim.ts` / `MvuZodRuntimeHost.tsx` / `st-api-proxy.ts`：ST 兼容桥、helperRuntime 虚拟环境、`/trigger` 回执与 CSP 安全内联 ESM 执行器
- `src/core/story-log.ts` / `src/ui/reader-arrows.ts`：剧情 JSONL 与 `.jsonl.swipes` 候选回复管理、正文方向键导航
- `src/agy/external-api-client.ts` / `src/ui/sandbox-api-proxy.ts`：卡片与托管 ST 扩展的外部模型 API 转发与 SSRF 防护
- `src/core/companion-crypto.ts` / `src/agy/companion-web.ts` / `companion-tunnel.ts`：E2E 加密移动端伴侣服务与安全黑名单
