# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.12.0**（已上线移动端伴侣 PWA + ChaCha20-Poly1305 端到端加密 + Cloudflare Quick Tunnel 免费公网 HTTPS + 独立移动端极简壳 UI）。
- **最近完成**：
  - **移动端伴侣 PWA & 端到端加密 (`v0.12.0`)**：
    - 零依赖 RFC 8439 ChaCha20-Poly1305 + SHA-256/HMAC 模块 `src/core/companion-crypto.ts` 与零依赖 ISO/IEC 18004 QR SVG 编码器 `src/core/qr-svg.ts`；
    - 零依赖 Cloudflare Quick Tunnel 管理 `src/agy/companion-tunnel.ts`：自动检测/下载官方 `cloudflared` 到 `${dataDir}/bin/`、纯出站 HTTP/2 建立免费 `https://*.trycloudflare.com` 真 HTTPS 隧道，退出自动清理子进程；
    - 加密版 HTTP+SSE 伴侣服务 `src/agy/companion-web.ts`：8 位纯数字配对码（`XXXX-XXXX`、`#pair=` 锚点零网络明文传输、30 天免重配）、挑战-响应 HMAC 登录、按 IP（含 `cf-connecting-ip`）+ 全局失败限流、全业务载荷与 SSE 密文传输、安全注入 `<head>` 头部脚本不破坏 Vite 单文件内联 JS、放行本机代理同源校验、gzip HTML 缓存、屏蔽远程高危操作与敏感开关、桌面发话失败回执；
    - 独立移动端壳 `src/ui/CompanionMobileChrome.tsx` + `src/ui/companion-mobile.css`：单行极简顶栏（~44px）+ 弹出双列中文导航抽屉 + 折叠工具底栏（~52px）+ 自动淡出悬浮 Toast，零侵入桌面侧边栏；
    - 同步更新 `README.md` / `README.en.md` 与 4 处 `0.12.0` 版本号。
  - **门面双语焕新（`d4047ef`）**：重写 `README.md` 并新增 `README.en.md`，补全玄黄数据与 RUBY 致谢。
- **验证状态**：`npm run typecheck`、严格 UI `tsc`、`npx vitest run --maxWorkers=4`（51 套件全量测试）、`npm run build`、`npm run install:plugin` 均已验证通过。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），伴侣 4 个动作均走内部 `registerAppAction`；
  - Companion 安全边界：默认关闭；密钥留在 `#pair=` 锚点绝不走网络；挑战-响应登录 + 全流量 ChaCha20-Poly1305 AEAD 加密；拒绝跨站 `Origin`、屏蔽敏感配置项与磁盘写导出；`POST /api/send` 经桌面侧边栏 `app.sendMessage` 串行转发；
  - 版本同步：发版必须同步 4 处版本号（`package.json`、`plugin/plugin.json`、`RUNTIME_VERSION` in `src/agy/mcp-server.ts`、`UI_VERSION` in `src/ui/App.tsx`）；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git 操作按需配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 视日常手机使用反馈持续微调移动端阅读体验（如可选持久化固定域名 Tailscale / Cloudflare Named Tunnel 指南）。
2. 视需求评估外置 API 直连流式写手、脚本绑定提示词或 ERA 变量框架。

## 4. 核心文件索引
- `src/core/companion-crypto.ts` / `qr-svg.ts`：零依赖 RFC 8439 ChaCha20-Poly1305 + SHA-256/HMAC 加密模块与 QR SVG 编码器
- `src/agy/companion-web.ts` / `companion-tunnel.ts`：加密版 Companion Web HTTP/SSE 伴侣服务与 Cloudflare Quick Tunnel 管理模块
- `src/ui/app-rpc.ts` / `companion-client.ts` / `CompanionWebSettings.tsx` / `CompanionMobileChrome.tsx` / `companion-mobile.css`：前端统一 RPC、E2E 加密手机客户端、设置卡与独立移动端壳
- `src/core/story-input.ts` / `prompt-assembler.ts` / `story-log.ts` / `regex-engine.ts`：提示词组装、编号选择解析、历史净化与三层正则
- `src/core/writer-lease.ts` / `story-turn-handoff.ts` / `src/agy/turn-delta.ts`：写手/导演租约账本、跨窗口接管与增量同步
- `src/agy/mcp-server.ts` / `hook-*.ts` / `commit-turn.ts`：MCP 网关、三钩子注入、纯文本 Stop 落盘与回合提交
- `src/ui/App.tsx` / `CharacterCardLibrary.tsx` / `sandbox-shim.ts` / `styles.css`：暖墨阅读器与 MVU/JS-Slash-Runner 沙箱
