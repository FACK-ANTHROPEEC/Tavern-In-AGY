# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，纯本地官方协议，零反代、零凭据抽取）。
- **当前阶段**：**v0.13.0**（已合入 PR #21 并修复 4 项审计真 Bug：独立免依赖发行包、原子安装/卸载与自动 Release 流水线、删卡级联确认、沙箱桥接与导演进度去重）。
- **最近完成**：
  - **独立免依赖发行与原子生命周期 (`v0.13.0`)**：`esbuild` 预打包后端（内联 EJS/lodash 与 QuickJS WASM，零 `node_modules` junction），提供 `.zip` + `.bundle.gz` + `.sha256` 自包含发行包、`lib/lifecycle.mjs` 原子替换/备份/回滚/卸载（默认保留 `plugin_data`）、`scripts/bump-version.mjs` 与 `.github/workflows/release.yml` 自动发版流水线。
  - **角色卡级联清理与沙箱增强 (`v0.13.0`)**：删卡级联移除存档槽/聊天世界书/分析器/导演/结构化数据库及 session 引用并增加 UI 二次确认；补齐 `getScriptInfo` / `replaceScriptInfo`、错误堆栈详情、`#world_info_sort_order` 与 `displayIndex` 排序桥接；收紧导演单次进度提示去重（保留 `喵～` 规则）。
  - **合并后审计修复**：修复 Windows `inPlace` 原位覆盖分支漏写 `.tavern-install.json` 与 `.runtime-data-dir` 并补回归测试；修复切卡/禁用助手脚本后 `scriptWorldInfoSort` 未重置导致排序锁死；修复独立发行包内 `loadAppIconSvg()` 查找 `../../assets/logo.svg` 路径；恢复 `package-lock.json` 中 13 处 `@rollup/rollup-linux-*` 的 `libc` 约束；兼容 `--skip-build` 并移除中英文 README 中「推荐」字样。
  - **移动端伴侣 PWA (`v0.12.0`)**：ChaCha20-Poly1305 端到端加密、Cloudflare Quick Tunnel 免费公网 HTTPS、独立移动端极简壳 UI。
- **验证状态**：`npm run typecheck`、严格 UI `tsc`、`npx vitest run --maxWorkers=4`（**53/53 套件、510/510 测试通过**）、`npm run build:release`（47 文件自包含包）、本机 Windows `in-place` 真实升级安装均已验证通过。

## 2. 架构约束与关键契约
- **目录与分层红线**：`src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定，移动端专属 UI/CSS 独立放在 `CompanionMobileChrome.tsx` + `companion-mobile.css`。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 公开 + 1 `APP_ONLY_META` 网关 `story_app_call`），内部动作走 `registerAppAction`；
  - 发行与安装：程序目录 `~/.gemini/config/plugins/tavern-in-agy`（无 `node_modules`），用户数据目录 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`npm run bump:version -- <ver>` 一键同步 4 处版本号；推送 `v*` tag 自动触发 `.github/workflows/release.yml` 构建并发布 Release；
  - Companion 安全边界：默认关闭；密钥留在 `#pair=` 锚点绝不走网络；挑战-响应登录 + 全流量 ChaCha20-Poly1305 AEAD 加密；`POST /api/send` 经桌面侧边栏 `app.sendMessage` 串行转发；
  - 智能体清单：7 个 `plugin/agents/*.md` 保持 `excludeDefaultComponents: false`；加强版保留 `1o-11`；导演俏皮 `喵～` 进度便签规则不可误删；
  - 严禁提交未跟踪目录 `台账内容/`、`dist-release/` 及私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&` / `||`（用 `;` 并检查 `$LASTEXITCODE`）；远端 git 操作按需配置 `$env:HTTPS_PROXY` / `$env:HTTP_PROXY`（`http://127.0.0.1:7897`）。

## 3. 下一步计划（按优先级）
1. 推送 `dev`、`main` 与 `v0.13.0` tag，确认 GitHub Actions `Release` 流水线成功发布 `tavern-in-agy-v0.13.0.zip` 与 `.bundle.gz`。
2. 视日常手机使用反馈持续微调移动端阅读体验（如可选持久化固定域名 Tailscale / Cloudflare Named Tunnel 指南）。
3. 视需求评估外置 API 直连流式写手、脚本绑定提示词或 ERA 变量框架。

## 4. 核心文件索引
- `lib/lifecycle.mjs` / `lib/package.mjs` / `lib/atomic-fs.mjs`：原子安装、备份回滚、卸载清理、旧数据迁移与发行包编码/校验
- `scripts/build-release.mjs` / `install.mjs` / `uninstall.mjs` / `bump-version.mjs`：esbuild 免依赖打包、安装卸载入口与版本号同步
- `.github/workflows/release.yml` / `docs/INSTALL_AGENT.md`：`v*` tag 自动发版工作流与 Agent/人类通用装卸文档
- `src/core/companion-crypto.ts` / `qr-svg.ts` / `src/agy/companion-web.ts` / `companion-tunnel.ts`：E2E 加密移动端伴侣服务与 Cloudflare Quick Tunnel
- `src/core/story-input.ts` / `prompt-assembler.ts` / `story-log.ts` / `storage.ts` / `regex-engine.ts`：提示词组装、存档日志、级联清理与三层正则
- `src/agy/mcp-server.ts` / `hook-*.ts` / `commit-turn.ts`：MCP 网关、钩子注入、纯文本 Stop 落盘与回合提交
- `src/ui/App.tsx` / `CharacterCardLibrary.tsx` / `sandbox-shim.ts` / `world-info.ts` / `CompanionMobileChrome.tsx`：暖墨阅读器、沙箱桥接与独立移动端壳
