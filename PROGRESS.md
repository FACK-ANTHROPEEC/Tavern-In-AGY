# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.14.3+dev**（本地 `dev` 已合入 PR #23，并与防多窗口手机/IM 抢单修复、4 项实战隐性 Bug 修复融合完毕，已覆写安装至本地插件目录待实测，尚未推送远程或发版）。
- **最近完成**：
  - **PR #23 合入 + 实战隐性 Bug 加固 (`dev` 本地已提交、未推远端)**：
    1. 合入 PR #23（CarbonAnime）：将大文件分片上传与 ST `.jsonl` 导入上限放宽至 **384 MiB 单次 / 512 MiB 全局在途**（稀疏 `Map` + 5 分钟滑动续期 + `unref()` 自动清扫孤儿分片定时器 + 前端零拷贝超限拦截 + 4 并发 UTF-16 代理对安全上传 + 10 分钟导入超时）；新增原生 ST 风格扩展在线安装（GitHub/Git/ZIP/JS）与一键检查/原位更新；托管扩展执行引擎全面切换为零 `blob:`/`data:`/`eval` 的 CSP 安全内联 `<script type="module">` 图谱执行器（`st-api-proxy.ts` + `export-bridge.ts`）；
    2. `src/core/ext-installer.ts`：补齐 **Clash/Mihomo/Sing-box TUN Fake-IP（`198.18.0.0/15`）域名放行**（字面量裸 IP 依然拦截）与零依赖 **HTTP `CONNECT` 代理隧道**（自动识别 `HTTPS_PROXY`/`HTTP_PROXY` 及 Windows 注册表系统代理并注入 `git` 子进程，遵守 `NO_PROXY`/`ProxyOverride`；裸 Socket 立即挂 `'error'` 防护与 `CONNECT` `response`/`close` 快速失败，杜绝 MCP 进程崩溃）；
    3. `src/ui/App.tsx`：修复停用单个扩展或关闭总开关时残留 `<style>` / 模块图注册表及在途异步竞态；并将 `paneId` / `rpRelayToken` 持久化至单标签页隔离的 `sessionStorage`，避免在 `/rp` 窗口刷新侧边栏导致手机接管断连；
    4. `src/core/storage.ts` + `src/agy/mcp-server.ts`：为 `listManagedExtensions()` 目录树扫描增加基于 `mtimeMs` + 30 秒软 TTL 的内存缓存，`slimForPanelOpen` 跳过扩展扫盘守住秒开；`story_app_upload_chunk` 增设 60 秒 `abortedUploadIds` 防 4 并发超限后僵尸分片重燃；
    5. `src/ui/companion-client.ts`：合并透传 `options.timeout` 与 `options.signal`，防止手机端长操作或半开连接无界挂起。
  - **多窗口接管凭证与防抢单修复 (`dev` 本地已提交)**：
    1. `src/core/relay-lease.ts` + `hook-pre-invocation.ts` + `mcp-server.ts`：`/rp` 签发一次性 `rpRelayToken` 由紧随其后的 `story_open_panel` 专属领走；`story_app_companion_poll_inbox` 与 `story_app_im_poll_inbox` 服务端严格校验 `paneId` / `rpRelayToken`，未开 `/rp` 的开发窗口侧边栏严禁上报在线心跳或拉取手机/IM 消息；重启后在已绑定 `/rp` 窗口发出一楼即自动晋升 `verifiedRelayPaneId`，未绑定窗口误触则自动拉黑并回传手机端失败提示；`/rp off` 立即撤销接管并清零 `desktopRelayOnline`；
    2. 顺手修复 `mcp-server.ts` `buildBootstrapPayload({ slimForPanelOpen: true })` 在 `ensureHeavySubsystems()` 未就绪时访问 `buildSanitizedImBridgeStatus(storage)` 的冷启动竞态；
    3. `App.tsx` / `CompanionWebSettings.tsx` / `CompanionMobileChrome.tsx`：桌面侧边栏生成 `paneId`、捕获 `rpRelayToken` 立即重拉轮询，并在未绑定窗口展示「当前窗口未开 /rp（不抢单）」提示；新增 `tests/relay-lease.test.ts`。
  - **秒开性能优化与隐性修复 (`v0.14.3`)**：
    1. `FloorRenderer.tsx` + `App.tsx`：`useLazyIframeMount` 仅立即渲染最新 2 楼（`depth < 2`），更早楼层延迟两帧待首屏瞬间直达底部（`behavior: 'auto'`）落稳后再挂 `IntersectionObserver`（`rootMargin: '400px 0px'`）懒挂载且未近屏不构建 `srcDoc`；同时为 `hostMountEnabled` 增加 `!data.panelPreview` 门槛消除扩展菜单 `MutationObserver` 抢跑竞态；
    2. `mcp-server.ts`：`story_open_panel` 改为异步预热 `ensureHeavySubsystems()` 不再阻塞开屏；`loadAppHtml()` 增加 `mtimeMs + size` 内存缓存；
    3. `storage.ts`：新增带 `mtimeMs + size` 校验的 `.card-index.json` 卡片摘要磁盘索引（`listCardSummaries()`，经 `readJsonCached` 避免多进程并发写冲突），冷启动 `buildBootstrapPayload()` 与 `collectDynamicResourceDomains()` 免全量解析未激活大卡 JSON。
  - **扩展与插件设置收拢 (`v0.14.2`)**：在「状态与设置」拆分独立桌面端标签 **`🧩 扩展与插件`**（内含一键总开关、功能/性能说明、托管扩展导入槽与 `#extensions_settings*`），`🔌 外部连接` 恢复纯粹网络配置；`allowHostDomHelperMount` 默认改为 `true`（新导入的单个托管扩展仍默认关闭），且通过 `MutationObserver` 在 `#extensionsMenu` 为空时自动隐藏输入栏上方的 `🧩 扩展菜单` 按钮。
  - **PR #22 完整收官 (`v0.14.0` → `v0.14.1`)**：`story_app_call` 双向透明分片（>256 KiB 自动切片重组，单帧 ≤350 KiB）；MCP 冷启动按需懒加载 + 预握手 + `StoryLogStore` LRU 缓存；QuickJS WASM 中断防断言崩溃 + EJS `getwi`/`*var`；Veridis-Rewrite v3.6.3 兼容词汇映射（杀八股）引擎；原生 ST 路由/托管扩展槽（支持 UI 直接导入 `.zip / .js` 与二次确认移除）、`placement=1` 用户气泡美化正则、内联美化 HTML 及 ST 宿主锚点。
  - **全套安全与运行时加固**：
    1. `storage.ts`：托管扩展清单与安装/删除统一采用 `path.relative` 严格边界校验与 `renameWithRetry`；ZIP/文件导入补齐 30 MB / 600 文件上限、Windows 盘符过滤与越界/ZIP64 拦截；
    2. `companion-web.ts`：封禁手机端远程调用托管扩展/本地媒体/扩展配置/卡片属性合并动作，排除分片传输动作出 SSE 刷新广播；
    3. `App.tsx`：内联 module DOM 劫持与宿主扩展锚点严格限定 `!companionMode && allowHostDomHelperMount`；修复 `extensionSettings` 异步拉取未就绪前触发保存清空磁盘配置的竞态；预筛 `userDisplayRegexScripts` 消除打字热路径无效正则开销；
    4. `rewrite-engine.ts` / `commit-turn.ts` / `mcp-server.ts` / `regex-engine.ts`：确定性 `createDeterministicRewriteRng(seed)` 保证双文本随机替换一致；正则边界保护 `<update>` 与 `<UpdateVariable>`；修复导入规则前后端状态同步；兼容含引号分号的 CSS `@import` 剥离。
- **验证状态**：`npm run typecheck`、`npx vitest run --maxWorkers=4`（57/57 套件、552/552 测试，含真实无头 Chrome 严格 CSP 端到端测试与 Fake-IP/代理回归测试）、`npm run build`（`dist/ui/index.html` 1,899.88 kB / gzip 521.08 kB）与本地覆写安装全绿。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），内部动作走 `registerAppAction`，大载荷经 `McpResponseChunker` / `McpRequestReassembler` 透明分片；
  - 发行与安装：程序目录 `~/.gemini/config/plugins/tavern-in-agy`（无 `node_modules`），用户数据目录 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`npm run bump:version -- <ver>` 一键同步 4 处版本号；推送 `v*` tag 自动触发 `.github/workflows/release.yml` 构建并发布 Release；
  - Companion 安全边界：默认关闭；密钥留在 `#pair=` 锚点；ChaCha20-Poly1305 AEAD 加密；桌面级配置/扩展/媒体写删动作全部受 `BLOCKED_COMPANION_ACTIONS` 与 `RESTRICTED_CONFIG_KEYS` 拦截；
  - 重度宿主兼容与词汇映射：宿主挂载总开关 `allowHostDomHelperMount` 桌面端默认开启（手机端强制禁用，单个托管扩展导入默认关闭，空 `#extensionsMenuButton` 自动隐藏）；Veridis-Rewrite 杀八股默认关闭、显式 Opt-in；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/`、`dist-release/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git/gh 操作配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 视日常使用反馈继续微调杀八股词汇映射（Veridis-Rewrite）与移动端伴侣 PWA 体验（如可选固定域名隧道指南）。
2. 视维护节奏按业务域拆分 `mcp-server.ts`（6,400+ 行）与 `App.tsx`（6,760+ 行）瘦身，降低单文件维护复杂度。
3. 视需求评估外置 API 流式写手、脚本绑定提示词或 ERA 变量框架。

## 4. 核心文件索引
- `src/core/mcp-response-chunker.ts` / `src/ui/app-rpc.ts`：双向透明分片（>256 KiB 自动切片重组，单帧 ≤350 KiB）
- `src/core/rewrite-engine.ts` / `src/ui/RewriteSettings.tsx`：Veridis-Rewrite v3.6.3 兼容词汇映射（杀八股）引擎与确定性双文本 RNG
- `src/ui/st-api-proxy.ts` / `ManagedExtensionsSettings.tsx` / `sandbox-shim.ts`：原生 ST 路由桥接、托管扩展 `.zip/.js` 导入加载与沙箱 API
- `src/core/companion-crypto.ts` / `src/agy/companion-web.ts` / `companion-tunnel.ts`：E2E 加密移动端伴侣服务与安全黑名单
- `src/core/storage.ts` / `story-log.ts` / `ejs-engine.ts` / `regex-engine.ts`：ZIP 安全解包、资产指纹、LRU 日志缓存、QuickJS 沙箱与三层正则
- `lib/lifecycle.mjs` / `scripts/build-release.mjs` / `.github/workflows/release.yml`：原子装卸、esbuild 免依赖打包与自动发版流水线
