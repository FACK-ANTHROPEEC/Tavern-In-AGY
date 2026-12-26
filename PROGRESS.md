# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.14.5**（已修复 Node 20 CI、补齐托管 ST 扩展第三方外部模型 API 转发并完成全量验证与本地安装）。
- **最近完成**：
  - **EJS（ST-Prompt-Template）引擎修复与自检兼容 (`v0.14.5`)**：
    1. `src/core/ejs-engine.ts`：QuickJS 沙箱升级支持 `async`/`await`（兼容 `await getwi(...)` 与嵌套 `await getwi`，并带微任务配额与未决 Promise 熔断）；补充 `getmessagevar`/`setmessagevar`/`evalTemplate`/`define`、`extraContext`；`hasEjsInAssets` 补扫 `card.messageExample`、`userPersona`、`authorsNote` 与 `pendingDirectorScriptPrompts`；
    2. `src/agy/mcp-server.ts` + `src/agy/turn-delta.ts` + `src/agy/hook-*.ts`：修复长驻写手 `pullTurnContext -> buildTurnDelta` 从未初始化 EJS 沙箱及漏传 `scopedVariables` 的 Bug；开场白（Floor #0）含 `<%` 时在后端按需渲染 `renderedOpening` 供侧边栏展示（保留原文供编辑）；
    3. `src/ui/App.tsx` + `src/ui/sandbox-shim.ts` + `src/ui/st-api-proxy.ts`：在宿主与 iframe 中补齐轻量 `window.EjsTemplate`、`extension_settings.prompt_template` 默认项与 `SillyTavern.getContext().extensionNames`（含 `third-party/ST-Prompt-Template`），解决角色卡环境自检误报未检测到 EJS；
    4. `tests/ejs-sandbox-security.test.ts`：新增 `await getwi` / 嵌套异步 / 未决 Promise 恢复、`hasEjsInAssets` 扩展与 `sandbox-shim` 自检标识回归测试。
  - **托管 ST 扩展第三方外部 API 转发补齐 (`v0.14.5`)**：
    1. `src/agy/external-api-client.ts` + `src/agy/mcp-server.ts`：`story_app_proxy_chat_api` 与 `proxyChatApi` 扩展支持 `embeddings`（兼容 `/v1/embeddings` 与 Ollama `/api/embed`）与 `rerank`（兼容 SiliconFlow / Cohere / Jina / BGE），复用既有 SSRF 防护、禁止重定向、60s 超时与总开关熔断；
    2. `src/ui/sandbox-api-proxy.ts` + `src/ui/sandbox-shim.ts` + `src/ui/st-api-proxy.ts` + `src/ui/App.tsx`：前端 `createChatApiFetch` 与 `replyToApiProxy` 拦截外部 `POST .../embeddings` / `/embed` / `/rerank` 与同源 `/api/backends/{embeddings,rerank}/generate`，支持 `Bearer` 及 `embeddings`/`rerank` 的 `api-key`/`x-api-key` 头透传并剥离敏感覆写键；主页面 `SillyTavern.getContext()` 与虚拟 `script.js` 补齐 `generateRaw` / `generateQuietPrompt`（直连 `handleApiProxy` 透传 `signal`/生成参数/`prefill` 与多别名，仅走扩展自填外部 API，不消耗 AGY 额度）；更新「外部连接」开关文案，不新增多余副模型配置档；
    3. 新增 `docs/EXTENSION_AGENT_GENERATION_DESIGN.md`：归档未来可选的“AGY 子智能体队列代跑低频文本生成”架构草案与 5 道防刷护栏（暂不实现）；
    4. 扩充 `tests/card-direct-model-fetch.test.ts`（覆盖前端转发、iframe `replyToApiProxy`、后端本地 HTTP server 实测及 403/SSRF 拦截）。
  - **Node 20 CI 兼容性修复 (`v0.14.5`)**：`tests/managed-extensions.test.ts` 增加零依赖 RFC 6455 loopback CDP WebSocket fallback，修复 Node 20 CI 下 `WebSocket is not defined`，Node 20 & 22 双矩阵均通过真实无头 Chrome 严格 CSP E2E。
  - **历史里程碑（已发布至 `v0.14.4`）**：PR #23 合入与实战加固（384 MiB/512 MiB 分片上传安全上限、Git/URL 扩展安装与一键更新、CSP 安全内联 ESM 图谱执行器、Clash TUN Fake-IP 与 HTTP `CONNECT` + Windows 系统代理兼容、扩展扫描缓存与 `sessionStorage` 隔离）；多窗口 `/rp` 接管凭证防抢单；秒开性能优化（`slimForPanelOpen` + `.card-index.json` + 离屏 iframe 懒挂载）；Veridis-Rewrite 杀八股与移动端 Companion Web PWA（ChaCha20-Poly1305 E2E 加密）。
- **验证状态**：`npm run typecheck`、`npx vitest run --maxWorkers=4`（57/57 套件、559/559 用例）、`npm run build`、`npm run build:release` 与本地覆写安装全绿。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），内部动作走 `registerAppAction`，大载荷经 `McpResponseChunker` / `McpRequestReassembler` 透明分片；
  - `createChatApiFetch`（`src/ui/sandbox-api-proxy.ts`）：会被 `sandbox-shim.ts` 通过 `.toString()` 内联到 iframe `srcDoc`，函数体必须 100% 自包含、不得引用顶层外部符号；
  - 发行与安装：程序目录 `~/.gemini/config/plugins/tavern-in-agy`（无 `node_modules`），用户数据目录 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`npm run bump:version -- <ver>` 一键同步 4 处版本号；GitHub Release 标题始终保留 **`TavernInAGY vX.Y.Z`** 前缀；文案禁止出现“推荐”字样；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/`、`dist-release/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git/gh 操作配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 视性能体感拆分 `App.tsx` 输入框与楼层列表为 `React.memo` 独立组件，并按需休眠未开启桥接的后台轮询。
2. 视需求按 `docs/EXTENSION_AGENT_GENERATION_DESIGN.md` 评估是否落地带防刷护栏的 AGY 轻量子智能体代跑。
3. 视日常使用反馈持续微调托管 ST 扩展兼容与移动端 Companion Web PWA 体验。

## 4. 核心文件索引
- `src/agy/external-api-client.ts` / `src/ui/sandbox-api-proxy.ts`：卡片与托管 ST 扩展的外部模型 API 转发（`models` / `chat/completions` / `embeddings` / `rerank`）与 SSRF 防护
- `src/ui/st-api-proxy.ts` / `ManagedExtensionsSettings.tsx` / `sandbox-shim.ts`：原生 ST 路由桥接、CSP 安全内联 ESM 执行器与托管扩展槽
- `src/core/ext-installer.ts` / `src/core/relay-lease.ts`：Git/URL 扩展安装更新（Fake-IP & HTTP CONNECT 代理）与多窗口 `/rp` 接管凭证
- `src/core/companion-crypto.ts` / `src/agy/companion-web.ts` / `companion-tunnel.ts`：E2E 加密移动端伴侣服务与安全黑名单
- `src/core/storage.ts` / `story-log.ts` / `ejs-engine.ts` / `regex-engine.ts`：ZIP 安全解包、资产指纹、`.card-index.json` 索引、QuickJS 沙箱与三层正则
- `docs/EXTENSION_AGENT_GENERATION_DESIGN.md`：未来托管扩展接入 AGY 子智能体代跑的架构与 5 道防刷护栏设计草案
