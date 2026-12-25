# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.14.0**（已合入 PR #22 并完成 8 项安全与运行时隐性 Bug 加固：140MB+ 双向分片防崩、冷启动提速、QuickJS WASM 修复、原生 ST 生态兼容层与 Veridis-Rewrite 杀八股词汇映射引擎）。
- **最近完成**：
  - **PR #22 合入（重度 ST 生态、分片底座与杀八股引擎）**：`story_app_call` 双向透明分片（>256 KiB 自动按 240 KiB Base64 切片，单帧 ≤350 KiB）；MCP 冷启动按需懒加载 + `createEarlyStdioBridge()` 预握手 + `StoryLogStore` LRU 缓存 + 资产元数据指纹；QuickJS WASM 中断态防断言崩溃 + EJS `getwi`/`*var` 补全；原生 ST REST 路由拦截、托管扩展挂载槽与 `AutoCardUpdaterAPI` 桥接；Veridis-Rewrite v3.6.3 兼容词汇映射（杀八股）引擎。
  - **合并后 8 项安全与隐性运行时加固**：
    1. `storage.ts`：托管扩展清单改用 `path.relative` 严格边界校验，堵住兄弟目录前缀逃逸；
    2. `companion-web.ts`：封禁手机端远程调用托管扩展/本地媒体/扩展配置/卡片属性合并动作，并将分片传输动作排除出 SSE 刷新广播；
    3. `App.tsx`：`Node.prototype` / `Element.prototype` 内联 module 劫持收拢为严格 `allowHostDomHelperMount` Opt-in；修复 `extensionSettings` 异步拉取未就绪前触发保存清空磁盘配置的竞态；隐藏手机端托管扩展卡片并透出操作错误；
    4. `rewrite-engine.ts` / `commit-turn.ts` / `mcp-server.ts`：新增确定性 `createDeterministicRewriteRng(seed)` 保证同楼层 `narrative` 与 `displayNarrative` 随机替换一致；修复 `<update` 保护区遇到 `<UpdateVariable>` 提前 `break` 穿透；修复首次导入规则后后端暗开开关且未回传 `config` 的状态分裂，历史净化补发手机端通知。
- **验证状态**：`npm run typecheck`、严格 UI `tsc`、`npx vitest run --maxWorkers=4`（54/54 套件、529/529 测试）、`npm run build:release`（独立自包含包）与零 `node_modules` 独立包真机烟测全绿。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），内部动作走 `registerAppAction`，大载荷经 `McpResponseChunker` / `McpRequestReassembler` 透明分片；
  - 发行与安装：程序目录 `~/.gemini/config/plugins/tavern-in-agy`（无 `node_modules`），用户数据目录 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`npm run bump:version -- <ver>` 一键同步 4 处版本号；推送 `v*` tag 自动触发 `.github/workflows/release.yml` 构建并发布 Release；
  - Companion 安全边界：默认关闭；密钥留在 `#pair=` 锚点；ChaCha20-Poly1305 AEAD 加密；所有桌面级配置/扩展/媒体写删动作均受 `BLOCKED_COMPANION_ACTIONS` 与 `RESTRICTED_CONFIG_KEYS` 拦截；
  - 重度宿主兼容与词汇映射：托管原生扩展、DOM module 劫持与 Veridis-Rewrite 杀八股均默认关闭、显式 Opt-in；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/`、`dist-release/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git/gh 操作配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 视日常使用反馈微调杀八股词汇映射（Veridis-Rewrite）与移动端伴侣 PWA 体验（如可选固定域名隧道指南）。
2. 视维护节奏按业务域拆分 `mcp-server.ts`（6,350+ 行）与 `App.tsx`（6,440+ 行）瘦身，降低单文件维护复杂度。
3. 视需求评估外置 API 流式写手、脚本绑定提示词或 ERA 变量框架。

## 4. 核心文件索引
- `src/core/mcp-response-chunker.ts` / `src/ui/app-rpc.ts`：双向透明分片（>256 KiB 自动切片重组，单帧 ≤350 KiB）
- `src/core/rewrite-engine.ts` / `src/ui/RewriteSettings.tsx`：Veridis-Rewrite v3.6.3 兼容词汇映射（杀八股）引擎与确定性双文本 RNG
- `src/ui/st-api-proxy.ts` / `ManagedExtensionsSettings.tsx` / `sandbox-shim.ts`：原生 ST 路由桥接、托管扩展加载与沙箱 API
- `src/core/companion-crypto.ts` / `src/agy/companion-web.ts` / `companion-tunnel.ts`：E2E 加密移动端伴侣服务与安全黑名单
- `src/core/storage.ts` / `story-log.ts` / `ejs-engine.ts` / `regex-engine.ts`：资产元数据指纹、LRU 日志缓存、QuickJS 沙箱与三层正则
- `lib/lifecycle.mjs` / `scripts/build-release.mjs` / `.github/workflows/release.yml`：原子装卸、esbuild 免依赖打包与自动发版流水线
