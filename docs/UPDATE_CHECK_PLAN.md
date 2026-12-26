# TavernInAGY 插件内更新（检查 + 点击更新）实现方案

> 状态：已实现并通过集成验证（未提交）；宿主实测 3 项见第 7 节（基线 `main` = `v0.14.2` / `22761e0`）
> 参考实现：[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)（`lib/updates.mjs`、`lib/update-manager.mjs`、`scripts/update-worker.mjs`、`scripts/run-update-worker.cmd`）
> 范围：
> - **阶段一 · 检查更新**：插件内检查 GitHub Releases、提示新版本。
> - **阶段二 · 点击更新**：用户点「更新」后，插件在后台下载、校验、安装，完成后提示重启 Antigravity。
> - **不做自动安装**：没有用户点击就不会发生任何安装；不设 `autoInstallUpdates`，不做兼容性自动热更新。
> - **更新前检测「进行中的任务」**：有拦截项时只下载、不安装；任务结束后由用户点「安装」完成更新（不自动安装）。
> - **系统代理**：检测到系统代理时，检查与下载都经系统代理；代理不可用时回退直连。

---

## 1. 现状核查

### 1.1 发布链路（已就绪，无需改动）

| 环节 | 现状 |
| --- | --- |
| 版本号 | `npm run bump:version -- x.y.z` 同步 `package.json`、`plugin/plugin.json`、`src/agy/mcp-server.ts` 的 `RUNTIME_VERSION`、`src/ui/App.tsx` 的 `UI_VERSION`；`tests/version-mismatch.test.ts` 守护四处一致 |
| 触发 | 推送 `v*` tag → `.github/workflows/release.yml`：校验 tag 与 `package.json` 一致 → `npm ci` → typecheck → test → `build:release` |
| 产物 | `tavern-in-agy-v{版本}.zip`、`.zip.sha256`、`.bundle.gz`、`.bundle.gz.sha256`（`scripts/build-release.mjs` + `lib/package.mjs`） |
| 发布 | `gh release create/edit`；tag 含 `-` 时标记 prerelease；notes 由 git log 生成 |

线上实测（2026-12-25，匿名请求）：

- 仓库 `FACK-ANTHROPEEC/Tavern-In-AGY` 为公开仓库。
- `v0.14.1` 有 4 个资产，GitHub API 为每个资产返回 `digest: sha256:…`；`bundle.gz` 约 3.4 MB，`zip` 约 12 MB。
- `HEAD https://github.com/…/releases/latest` → 302 → `/releases/tag/v0.14.1`。
- 资产 URL → 302 → `release-assets.githubusercontent.com`。
- `GET api.github.com/repos/…/releases/latest` 在本机返回 **403**（匿名限流）—— 这是必须做「网页回退」的直接证据。

> 注意：实现基线已同步到 `v0.14.2`（`22761e0`）；本节与 1.2 的现状均按该基线核对。

### 1.2 运行时结构（方案落点）

- **后端**：`src/agy/mcp-server.ts`（esbuild 打成 `dist/agy/mcp-server.js`，免 `node_modules`），对外 7 个 MCP 工具；侧栏动作统一走 `story_app_call` + `registerAppAction('story_app_*', …)`。
- **钩子**：`plugin/hooks.json`（SessionStart / PreToolUse / PreInvocation / Stop），入口 `dist/agy/hook-*.js`。
- **侧栏**：React（`src/ui/App.tsx` → `dist/ui/index.html`），通过 `callAppTool()` 调后端动作；`story_app_bootstrap` 已返回 `versionInfo`。
- **数据目录**：`resolveDataDir()` → `TAVERN_DATA_DIR` / `PLUGIN_DATA` / 指针文件 / 默认 `~/.gemini/antigravity/plugin_data/tavern-in-agy`；`TavernStorage` 读写 `config.json`、`sessions/`、`im-runtime.json`、`pending-fork.json` 等。
- **`project.json`**（含 `githubUrl`）随包分发，位于插件根目录；MCP 进程有 `TAVERN_PLUGIN_ROOT` 环境变量。
- **安装器**：`install.ps1|sh` → `scripts/install.mjs` → `lib/lifecycle.mjs`（维护锁、staging、备份、目录替换或原位覆盖、哈希校验、失败回滚）+ `lib/package.mjs`（`PACKAGE_ITEMS` 白名单、`validatePackage`、`decodePackage(bytes, version, { crossVersion })`）。
- **构建约束**：`tsconfig.json` 的 `rootDir` 是 `src`，后端 TS 不能静态 import `lib/*.mjs`；后端要用 `lib/` 里的模块，只能运行时按绝对路径动态 `import()`。
- **v0.14.2 基线补充**（实现时以此为准）：动作处理器签名是 `(args, extra: { signal })`，结果经 `appResponseChunker.maybeChunk()` 返回，侧栏 `callAppTool()` 自动重组分片；`story_app_update_config` 通过 `storage.saveConfig(mergedPatch)` 落盘，新增字段只需加进 `inputSchema`；`story_app_bootstrap` 在 `knownStoryRevision` 命中时只返回 `{ storyUnchanged: true }`；`stateSubTab` 现有取值为 `'overview' | 'appearance' | 'text' | 'runtime' | 'extensions' | 'connect'`；`installPlugin()` 新增 `forceInPlace` 选项，原位覆盖分支会重写 `.runtime-data-dir` 指针与安装回执；`acquireMaintenanceLock()` 是模块私有函数（未导出），更新流程用自己的 `update.lock`；发布包用 esbuild `format: 'esm'` 打包，`import.meta.url` 可用，现有代码按 `path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../…')` 定位插件根目录文件；`TAVERN_PLUGIN_ROOT` 由 `plugin/mcp_config.json` 注入。

### 1.3 缺口

没有任何更新检查 / 安装代码；配置里没有渠道与自动检查开关；后端没有访问 GitHub 的逻辑（含系统代理）；UI 只有「版本不一致」提示；安装器没有中断恢复标记。

---

## 2. 参考仓库的设计

### 2.1 检查层 `lib/updates.mjs`

| 设计点 | 做法 |
| --- | --- |
| 版本比较 | 自带 SemVer 解析与比较（数值段、前导零拒绝、prerelease 低于正式版、数字/字母标识符排序），非法输入返回 `null` |
| 渠道 | `stable` / `beta`；stable 跳过 prerelease 与 draft，beta 在最近 10 个发布里取最高 SemVer |
| 主路径 | GitHub API：stable → `/releases/latest`；beta → `/releases?per_page=10` |
| 限流回退 | 403/429 时 stable 改 `HEAD /releases/latest`（`redirect: manual`，解析 `Location` 里的 tag）；beta 改 `/releases.atom` 解析链接；两条回退都再取 `.sha256` 并探测资产可达 |
| 资产判定 | 期望文件名 `{id}-v{version}.bundle.gz`；`canInstall` = 资产已上传且（有 API `digest` 或有校验文件） |
| 结果状态 | `available / current / no-release / unsupported-release / rate-limited / unconfigured / invalid-config`，附 `releaseUrl`、`notes`（≤12000 字符）、`asset` |
| 缓存 | `createUpdateCheckStore`：`update-check.json`（渠道、`checkedAtMs`、`dismissedVersion`、`latest`）；TTL 12 小时；有更新但不可安装时 15 分钟复检；限流时约 1 小时后再试且不清空旧缓存；按渠道隔离；文件损坏视为空；原子写 |
| 安全 | 全程 https；仅 `github.com` 与 `*.githubusercontent.com`；API `redirect: 'error'`；逐跳校验 `Location`；响应体大小上限；tag 必须是安全 SemVer；UA 标识插件与版本 |

### 2.2 安装层 `lib/update-manager.mjs` + worker

- `startUpdate`：加 `update.lock`（pid + nonce）→ **重新检查并要求版本与用户确认的一致**（防 TOCTOU）→ 把 worker 所需文件 stage 到 `plugin_data/jobs/<uuid>/bootstrap/` → 写 `plan.json` 与 `update-state.json` → 启动**脱离宿主进程树**的 worker（Windows 走 `explorer.exe run-update-worker.cmd`，失败退回 detached node；握手文件 `worker-ready.json` / `worker-grant.json` + nonce）。
- worker 状态机：`preparing → downloading → verifying → installing → completed / failed / rolled-back / skipped`；下载限时 90 s、限长 16 MB、重试 1 次；sha256 校验；`decodePackage(..., { crossVersion: true })`；`installPlugin({ recoverOnInterrupt: true })`。
- 崩溃恢复：`install-recovery.json`（phase `replacing / verifying / verified`）、`recoverInterruptedInstall`、`updateStatus` 轮询（180 s 超时、worker 进程已死判失败）、detached recovery（30 s 冷却、最多 3 次）。
- 策略闸门：自动安装默认关闭；仅同 major 允许自动装；每个版本最多尝试一次；用户已忽略的版本不装。

### 2.3 UI 与设置

「关于」单行：项目链接 + 版本徽标 + 一个随状态变形的按钮（检查 / 安装 / 进度 / 回滚 / 完成）；没有可安装包时退化为下载链接；浮动 banner；渠道切换；`autoCheckUpdates` / `autoInstallUpdates` / `updateChannel` 三个设置项。

### 2.4 借鉴与裁剪

| 项 | 本方案 |
| --- | --- |
| 检查算法、状态机、缓存语义、安全校验 | 直接复用 |
| detached worker + `plan.json` + `update-state.json` + `update.lock` | 复用（阶段二） |
| `install-recovery.json` 中断恢复 | 复用简化版（无 sidecar / runtime 记录） |
| `explorer.exe` 交接 + 握手文件 | 备用方案：仅在实测发现 worker 被连带杀掉时才加 |
| 系统代理探测 + 经代理请求（HTTP CONNECT / SOCKS5） | 借鉴思路、自行实现（见 3.4.1） |
| 多语言更新说明 | 不做（release notes 只有中文） |
| 自动安装、兼容性自动热更新、跨 major 闸门 | **不做**（用户已确认只保留点击更新） |

架构差异：参考仓库是纯 ESM（`lib/*.mjs`）+ 原生 UI 注入；本仓库是 TypeScript → esbuild 单文件包 + React 侧栏。因此检查逻辑放 `src/core`（纯逻辑）与 `src/agy`（Node 适配），安装、任务探测与代理放 `lib/`（纯 ESM，worker 直接用）。

许可：参考仓库为 MIT，本仓库为 Apache-2.0。只借鉴思路与阈值，不直接复制代码；如确需复制，保留 MIT 版权声明。

---

## 3. 阶段一：检查 + 提示

### 3.1 设计原则

1. **网络只在后端发起**。侧栏只渲染后端给的快照，不新增任何 CSP / `TRUSTED_CONNECT_DOMAINS` 域名，也不改动现有白名单（`v0.14.2` 的 `TRUSTED_CONNECT_DOMAINS` 已含 `https://api.github.com`，本功能不使用侧栏网络）。
2. **钩子不参与**。不在 SessionStart / PreInvocation 注入更新提示，避免污染 RP 上下文与额外 token 开销。
3. **检查永远 fail-open**。超时、限流、断网、配置错误都不得影响 MCP server 启动和侧栏其它功能。
4. **安装只由用户点击触发**（阶段二）。
5. **有系统代理就走系统代理**。检查与下载用同一个 fetcher：检测到系统代理就经代理请求，代理不可用时回退直连（3.4.1）。

### 3.2 文件清单

| 文件 | 动作 | 职责 | 参考对应 |
| --- | --- | --- | --- |
| `src/core/update-check.ts` | 新增 | 纯逻辑：SemVer、渠道、仓库 URL 校验、release 选择、资产 URL、下载域白名单、结果类型 | `lib/updates.mjs` 纯函数部分 |
| `src/agy/update-service.ts` | 新增 | 网络：`checkForUpdates()`（API + 回退 + 校验文件 + 资产探测），`fetcher` 可注入 | `lib/updates.mjs` fetch 部分 |
| `src/agy/update-store.ts` | 新增 | 缓存：`createUpdateCheckStore(dataDir)`，原子写 `update-check.json` | `createUpdateCheckStore` |
| `src/agy/mcp-server.ts` | 修改 | 新 app action、bootstrap 增加 `updateInfo`、启动后台检查、配置字段 | 参考仓库 host 接线 |
| `src/core/types.ts` | 修改 | `TavernConfig` 增加 `updateChannel` / `autoCheckUpdates` 与默认值 | `lib/settings.mjs` |
| `src/ui/update-view.ts` | 新增 | 纯函数：banner 显示判定、状态文案（便于无 DOM 单测） | — |
| `src/ui/UpdatePanel.tsx` | 新增 | 顶部 banner + 「关于与更新」卡片（纯展示） | About / floating banner |
| `src/ui/App.tsx` | 修改 | `BootstrapData.updateInfo`、banner 挂载、状态子页 `about`、接线 | — |
| `lib/proxy-detect.mjs` | 新增 | 系统代理探测（纯 ESM、无依赖）：Windows 注册表 / macOS `scutil` / Linux `gsettings` + 环境变量 | `lib/proxy-detect.mjs`（思路） |
| `lib/proxy-fetch.mjs` | 新增 | 经 HTTP CONNECT / SOCKS5 代理的 fetch 兼容层，候选逐个尝试后回退直连 | `lib/proxy.mjs` 的 `createProxyFetcher`（思路） |
| `src/agy/update-runtime.ts` | 新增 | 运行时按绝对路径动态 `import()` `lib/*.mjs` 的薄封装（带类型声明；import 失败时退回内置 `fetch`） | — |
| `lib/package.mjs`、`scripts/build-release.mjs` | 修改 | 把两个 `lib/` 新文件加入 `PACKAGE_ITEMS` / `INSTALLER_COPY_FILES` | — |
| `tests/proxy-detect.test.ts`、`tests/proxy-fetch.test.ts` | 新增 | 代理解析与经代理请求 | `tests/proxy-detect.test.mjs` |
| `tests/update-check.test.ts` | 新增 | 纯逻辑单测 | `tests/updates.test.mjs` |
| `tests/update-service.test.ts` | 新增 | 注入 fake fetcher 的网络路径单测 | 同上 |
| `tests/update-store.test.ts` | 新增 | 缓存 / TTL / 忽略 / 渠道隔离 | `tests/update-channel.test.mjs` |
| `tests/update-ui.test.ts` | 新增 | banner 判定 + 源码断言（沿用 `settings-layout.test.ts` 风格） | `tests/update-ui.test.mjs` |
| `docs/INSTALL_AGENT.md`、`DEVELOPMENT.md`、`README.md`、`README.en.md` | 修改 | 说明插件内更新、渠道与隐私（只访问 GitHub） | — |

### 3.3 类型与数据结构

```ts
// src/core/update-check.ts
export type UpdateChannel = 'stable' | 'beta';
export type UpdateStatus =
  | 'available' | 'current' | 'no-release' | 'unsupported-release'
  | 'rate-limited' | 'unconfigured' | 'invalid-config' | 'error';

export interface UpdateAsset {
  name: string;        // tavern-in-agy-v{version}.bundle.gz
  url: string;         // https://github.com/{owner}/{repo}/releases/download/{tag}/{name}
  sha256?: string;     // 优先取 API 的 digest（sha256:<hex>），否则来自 .sha256 文件
  checksumUrl?: string;
}

export interface UpdateCheckResult {
  status: UpdateStatus;
  channel: UpdateChannel;
  currentVersion: string;
  version?: string;
  prerelease?: boolean;
  releaseUrl?: string;
  notes?: string;      // ≤ 12000 字符
  canInstall: boolean;
  asset?: UpdateAsset;
}

/** 面向 UI 的稳定形状：缓存命中、手动检查、后台检查都返回它 */
export interface UpdateSnapshot {
  status: 'available' | 'current' | 'idle';
  channel: UpdateChannel;
  currentVersion: string;
  version: string;
  prerelease: boolean;
  releaseUrl: string;
  notes: string;
  canInstall: boolean;
  dismissedVersion: string;
  checkedAtMs: number;
  cached: boolean;
  checkStatus?: UpdateStatus;   // 最近一次真实检查的结果（限流 / 出错时用于提示）
}
```

缓存文件 `<dataDir>/update-check.json`：

```json
{
  "format": 1,
  "channels": {
    "stable": { "checkedAtMs": 0, "dismissedVersion": "", "latest": null },
    "beta":   { "checkedAtMs": 0, "dismissedVersion": "", "latest": null }
  }
}
```

- `latest` 保存 `status / version / prerelease / releaseUrl / notes / canInstall / asset`（`asset` 供阶段二安装用）。
- 两个渠道各存一份，切换渠道不会丢另一边的缓存。
- 配置：`updateChannel?: 'stable' | 'beta'`（默认 `stable`）、`autoCheckUpdates?: boolean`（默认 `true`）。`getConfig()` 以默认值合并旧 `config.json`，老用户无需迁移。

### 3.4 检查流程 `checkForUpdates()`

```ts
export async function checkForUpdates(opts: {
  currentVersion: string;
  channel: UpdateChannel;
  project?: { githubUrl: string };
  fetcher?: FetchLike;      // 注入，测试用
  signal?: AbortSignal;
}): Promise<UpdateCheckResult>
```

网络层：`doFetch = opts.fetcher ?? await createUpdateFetcher()`（`lib/proxy-fetch.mjs`，系统代理优先，见 3.4.1）；后续所有请求都走它，URL 校验与回退逻辑不变。

1. 读 `project.json`（优先 `$TAVERN_PLUGIN_ROOT/project.json`，回退 `new URL('../../project.json', import.meta.url)`）→ `githubRepository(githubUrl)` 严格校验（https、`github.com`、无端口/凭据/query/hash、`owner/repo` 两段）。不合法 → `invalid-config`，**不发任何请求**。
2. 主路径：
   - stable：`GET https://api.github.com/repos/{owner}/{repo}/releases/latest`
   - beta：`GET https://api.github.com/repos/{owner}/{repo}/releases?per_page=10`
   - Headers：`Accept: application/vnd.github+json`、`User-Agent: tavern-in-agy/{currentVersion}`；`redirect: 'error'`；超时 11 s；总预算 18 s。
3. 解析：tag 必须通过 SemVer；stable 遇 draft / prerelease → `unsupported-release`；beta 在非 draft 中取最高版本；无候选 → `no-release`。
4. 比较：`compareVersions(tag, currentVersion)` → `>0` 为 `available`，`≤0` 为 `current`，`null` 为 `unsupported-release`。
   - 例：当前 `0.11.4-beta.2`、最新稳定版 `0.11.3` → `current`（beta 装机不会被降级提示）。
5. 资产：期望 `tavern-in-agy-v{version}.bundle.gz` 与同名 `.sha256`；`canInstall = 资产 state 为 uploaded 且（API `digest` 可解析 或 校验文件存在）`。
6. **403 / 429 → 回退**（本机实测会走到这里）：
   - stable：`HEAD https://github.com/{owner}/{repo}/releases/latest`（`redirect: 'manual'`）。404 或跳到 `/{owner}/{repo}/releases` → `no-release`；5xx / 408 → 放弃；`Location` 必须是 `https://github.com/{owner}/{repo}/releases/tag/{tag}`，tag 必须是安全 SemVer（不含 `/`、`..`）。然后 GET `{tag}/{name}.sha256`（≤ 4 KB，逐跳校验 `Location`），并探测 bundle：HEAD（≤ 4 s），被拒或超时改 `GET` + `Range: bytes=0-0`。
   - beta：`GET https://github.com/{owner}/{repo}/releases.atom`（≤ 512 KB，`redirect: 'error'`，最终 URL 必须是同一地址），提取本仓库 `releases/tag/{tag}` 链接取最高 SemVer，其余同上。
   - 回退也失败 → `rate-limited`（不覆盖已有缓存）。
7. 其它非 200 → 抛错，由 store 记为 `checkStatus: 'error'` 并保留旧缓存。

沿用参考仓库的阈值：

| 项 | 值 |
| --- | --- |
| 单次 API 超时 / 总预算 | 11 s / 18 s |
| 响应体上限 | API 1 MB、atom 512 KB、校验文件 4 KB |
| 更新说明长度 | 12 000 字符 |
| 缓存 TTL | 12 小时 |
| 有更新但不可安装 | 15 分钟复检 |
| 限流退避 | 约 1 小时后再试 |
| 资产 HEAD 预算 | ≤ 4 s |

#### 3.4.1 系统代理

需求：有系统代理就走系统代理；没有就直连。检查（阶段一）与下载（阶段二）共用 `lib/proxy-fetch.mjs` 的 `createUpdateFetcher()`，它返回一个 fetch 兼容函数，调用方现有的 URL 白名单、重定向策略、响应体上限全部不变。

探测来源（`lib/proxy-detect.mjs`，只读系统设置，不扫描端口）：

| 平台 | 来源 | 解析 |
| --- | --- | --- |
| Windows | `reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"`（用 `%SystemRoot%\System32\reg.exe` 全路径） | `ProxyEnable` 必须为 `0x1`；`ProxyServer` 支持单值 `host:port` 与分协议 `http=…;https=…;socks=…`，取 https → http → socks |
| macOS | `/usr/sbin/scutil --proxy` | `HTTPSEnable` / `HTTPEnable` / `SOCKSEnable` 为真时的 `*Proxy` + `*Port` |
| Linux | `gsettings`（仅 manual 模式）+ 环境变量 | `HTTPS_PROXY` / `https_proxy` / `HTTP_PROXY` / `http_proxy` / `ALL_PROXY` / `all_proxy` |
| 通用 | 环境变量 | 同上，作为系统设置之外的补充来源 |

- 候选顺序：系统设置 → 环境变量，去重后逐个尝试；全部失败再直连。
- 时间预算：每个探测命令 750 ms 超时，结果在进程内缓存 30 秒；单次请求至少留一半预算给直连回退（代理卡住时不至于整体超时）。
- 传输：`node:net` 建连 + HTTP `CONNECT` 隧道或 SOCKS5 握手，再用 `node:https` 发请求并包装成标准 `Response`（含 `url`、`headers`、可读流），因此下载的流式限长、HEAD / Range、逐跳重定向校验都沿用现有代码。不引入新依赖（Node 20/22 的 `fetch` 不读 `HTTPS_PROXY`）。
- `redirect: 'follow'` 由该层实现：逐跳校验主机 ∈ {`github.com`, `*.githubusercontent.com`}，超出范围即报错；`redirect: 'manual'` 原样返回 3xx 与 `Location`；`redirect: 'error'` 遇 3xx 抛错。
- 绕过规则：目标为回环 / 局域网地址时直连；遵守 `NO_PROXY` / `no_proxy`。Windows `ProxyOverride` 不解析（与参考仓库一致）。
- 凭据：代理 URL 里的 `user:pass@` 一律剥离，不发送 `Proxy-Authorization`，也不写入任何文件或日志。需要认证的代理会失败并回退直连。
- 回退：代理连接被拒 / 超时 / `CONNECT` 非 2xx → 试下一个候选 → 直连。全部失败才向上抛错。
- 后端通过 `src/agy/update-runtime.ts` 运行时动态 import 这两个 `lib/` 模块；import 失败（文件缺失）时退回内置 `fetch`，不影响检查功能。

### 3.5 缓存与触发

```ts
export function createUpdateCheckStore(dataDir: string, deps?: {
  now?: () => number;
  check?: typeof checkForUpdates;
}) => ({
  snapshot(currentVersion, channel): UpdateSnapshot,                 // 纯读，无网络
  autoCheck({ currentVersion, channel, force, autoEnabled, signal }): Promise<UpdateSnapshot>,
  recordResult(result, { currentVersion, channel }): UpdateSnapshot,
  dismiss(version, currentVersion, channel): UpdateSnapshot,
});
```

规则：

- `load()`：解析失败或字段非法 → 空状态，不抛。
- `save()`：临时文件 + `renameWithRetry` 原子替换，`mode: 0o600`，失败静默。
- `autoCheck`：仅当 `force || (autoEnabled && (从未检查 || 距上次 ≥ TTL))` 才发请求；命中缓存返回 `cached: true`；同进程 in-flight Promise 去重。
- 返回前归一化：若 `currentVersion ≥ latest.version` 则 `available` 降级为 `current`；`dismissedVersion` 在当前版本已追上时自动清空。
- 限流：把 `checkedAtMs` 回拨到「约 1 小时后到期」，**保留**已有 `latest`。

触发点：

1. **MCP server 启动**（`main()` 里 `server.connect()` 之后）：`void store.autoCheck(...).catch(() => {})`，不阻塞、不写 stdout。
2. **侧栏打开 / 切到「关于与更新」**：若 `checkedAtMs` 为 0 或已过期，调一次 `story_app_check_update`（非 force）。
3. **用户点「检查更新」**：`force: true`。
4. 钩子不参与。

### 3.6 MCP 接线（`src/agy/mcp-server.ts`）

```ts
const updateStore = createUpdateCheckStore(storage.rootDir);
const currentChannel = () => normalizeUpdateChannel(storage.getConfig().updateChannel);

registerAppAction('story_app_check_update', {
  title: 'Check for Plugin Updates',
  description: 'Check GitHub Releases for a newer TavernInAGY build (cached unless force).',
  inputSchema: { force: z.boolean().optional() },
  _meta: APP_ONLY_META,
}, async ({ force }, { signal }) => {
  const snapshot = await updateStore.autoCheck({
    currentVersion: RUNTIME_VERSION,
    channel: currentChannel(),
    force: force === true,
    autoEnabled: storage.getConfig().autoCheckUpdates !== false,
    signal,
  });
  return { content: [{ type: 'text', text: snapshot.status }], structuredContent: snapshot };
});

registerAppAction('story_app_dismiss_update', {
  title: 'Dismiss Update Notice',
  description: 'Hide the update banner for one version until a newer release appears.',
  inputSchema: { version: z.string().max(64) },
  _meta: APP_ONLY_META,
}, ({ version }) => ({
  content: [],
  structuredContent: updateStore.dismiss(version, RUNTIME_VERSION, currentChannel()),
}));
```

- `buildBootstrapPayload()` 增加 `updateInfo: updateStore.snapshot(RUNTIME_VERSION, currentChannel())`（纯读，不产生网络请求，不拖慢面板打开）。
- `story_app_update_config` 的 `inputSchema` 增加 `updateChannel: z.enum(['stable', 'beta']).optional()`、`autoCheckUpdates: z.boolean().optional()`。
- `story_app_bootstrap` 在 `knownStoryRevision` 命中时只返回 `{ storyUnchanged: true }`，不带 `updateInfo` —— UI 合并数据时不要用这种响应覆盖已有的 `updateInfo`。
- 阶段二新增 `story_app_check_activity` / `story_app_install_update` / `story_app_update_status`（见 4.3）。

### 3.7 UI

- **顶部 banner**（复用现有 `.resource-notice` 样式，放在「版本不一致」提示旁）：
  - 显示条件：`updateInfo.status === 'available' && updateInfo.version !== updateInfo.dismissedVersion && !companionMode`。
  - 文案：「发现新版本 v{version}（当前 v{current}）」；beta 渠道加 “Beta” 徽标。
  - 按钮：「更新」（`canInstall` 时的主按钮，阶段二接安装流程）、「更新说明」、「前往下载」（`releaseUrl`，无安装包时的主按钮）、「忽略此版本」。
- **「状态与设置」新增子页 `🔄 关于与更新`**（`stateSubTab` 联合类型加 `'about'`）：
  - 当前版本（`UI_VERSION` 与后端 `versionInfo` 并列，沿用现有不一致提示）；
  - 更新渠道：稳定版 / 测试版；
  - 自动检查更新：开关；
  - 「检查更新」按钮：`checking → 已是最新 / 发现新版本 / 检查失败（附原因）`；
  - 「更新」按钮（阶段二）；上次检查时间；「打开 Releases 页面」。
- **更新说明按纯文本渲染**（折叠 + `<pre>`，`white-space: pre-wrap`），不解析 HTML / Markdown 链接，不使用 `dangerouslySetInnerHTML`。
- **外链**：用 `<a href={releaseUrl} target="_blank" rel="noopener noreferrer">`。当前 `src/ui` 没有外链先例，**需要在宿主里实测侧栏能否打开外部链接**；若被拦截，退化为显示 URL 文本供复制。
- **Companion（手机）模式整块隐藏**。

状态文案映射：

| checkStatus / status | 文案 |
| --- | --- |
| `current` | 已是最新版本 v{version} |
| `available` | 发现新版本 v{version}（当前 v{current}） |
| `no-release` | 该仓库暂无发布 |
| `unsupported-release` | 发现新版本，但版本号不符合规范，请手动查看 Releases |
| `rate-limited` | GitHub 接口限流，稍后自动重试 |
| `unconfigured` / `invalid-config` | 未配置有效的 GitHub 仓库地址（project.json） |
| `error` | 检查失败：网络或服务异常，可稍后重试或手动前往 Releases |

### 3.8 安全与健壮性

- 仅 `https:`；主机仅 `github.com` 与 `*.githubusercontent.com`；拒绝带用户名/密码、端口、query、hash 的 URL；tag 必须通过 SemVer 且不含 `/`、`..`；拼接 URL 一律 `encodeURIComponent`。
- API / atom：`redirect: 'error'`；网页 HEAD：`redirect: 'manual'` 并逐跳校验 `Location`。
- 响应体与超时上限见 3.4。
- 不携带任何 token；`User-Agent` 只含插件名与版本；不发送任何用户数据（只访问 `api.github.com` 与 `github.com/{owner}/{repo}/…`）。
- 代理：只用于上述白名单主机；代理 URL 及其凭据不写入 `plan.json`、状态文件或日志；探测只读系统设置（`reg query` / `scutil --proxy` / `gsettings`），不扫描本机端口。
- 缓存文件 `0o600` + 原子写；损坏视为空。
- 更新说明视为不可信文本，只作为文本节点渲染；只允许跳转到后端校验过的 `releaseUrl`。
- 全部路径 try/catch、fail-open；更新模块禁止 `console.log`（stdio 协议）。

### 3.9 测试计划（vitest，`environment: node`）

`tests/update-check.test.ts`（纯函数）：

- SemVer：数值段、前导零拒绝、prerelease 排序（`1.0.0-beta.2 < 1.0.0-beta.10 < 1.0.0`）、build metadata、非法输入返回 `null`。
- 渠道：stable 跳过 prerelease / draft；beta 取最高；beta 装机且 stable 落后 → `current`。
- 资产：文件名匹配、`digest` 解析、缺资产 → `canInstall=false`。
- URL 守卫：非 github 主机、凭据、端口、`..`、重定向到外域 → 拒绝。

`tests/update-service.test.ts`（注入 fake fetcher，不打真网络）：

- 200 正常路径（stable / beta）；
- 403/429 → 网页回退：302 `Location` 正确 / 错误 / 404 / 指向 `/releases`；atom 解析；HEAD 被拒改 Range GET；回退也失败 → `rate-limited`；
- 超时、超大响应体、其它非 200。

`tests/proxy-detect.test.ts`：

- Windows 注册表输出：`ProxyEnable` 为 `0x1` / `0x0`、单值与分协议格式、含凭据时剥离、垃圾输入；
- macOS `scutil --proxy` 输出：启用 / 禁用项、HTTP / HTTPS / SOCKS、去重；
- 环境变量解析与去重；`NO_PROXY` 与回环 / 局域网绕过；
- 命令超时与结果缓存。

`tests/proxy-fetch.test.ts`（本地回环测试代理 + 本地 HTTP 服务，绕过规则可注入）：

- HTTP `CONNECT` 代理与 SOCKS5 代理各成功一次，返回标准 `Response`（`url`、`headers`、流式 body）；
- 代理不可用 → 回退直连；全部失败 → 抛错；
- `redirect: 'follow'` 逐跳主机校验（跳到外域即报错）、`'manual'` 原样返回、`'error'` 抛错；
- 超时与 `AbortSignal` 取消后连接被销毁。

`tests/update-store.test.ts`（临时目录 + 注入 `now` / `check`）：

- TTL 节流、`force` 绕过、15 分钟复检、限流退避且保留旧缓存；
- `dismiss`、渠道隔离、损坏文件、并发去重、原子写不留临时文件。

`tests/update-ui.test.ts`：

- `shouldShowUpdateBanner()` 行为测试（可用 / 已忽略 / 已是最新 / companion 模式）；
- 源码断言（沿用 `tests/settings-layout.test.ts` 风格）：banner 挂载位置、`about` 子页存在、`notes` 不走 `dangerouslySetInnerHTML`、companion 模式隐藏。

### 3.10 文档与发布侧

- 发布流程**无需改动**：资产命名、`.sha256`、prerelease 标记都已满足；fork 用户改 `project.json` 的 `githubUrl` 即可指向自己的仓库。
- `docs/INSTALL_AGENT.md` 增加「插件内更新」一节；`DEVELOPMENT.md` 增加模块说明与「检查器依赖资产命名」的提示；README 简述渠道与隐私。

---

## 4. 阶段二：点击更新（插件后台下载安装）

### 4.1 触发与边界

- **唯一入口**：用户在 banner 或「关于与更新」点「更新」。没有后台自动安装、没有启动时安装、没有兼容性自动热更新。
- 更新前先做任务检测（4.2）：有拦截项时**只下载、不安装**，进入「已下载，待安装」；任务结束后由用户点「安装」完成。安装始终需要用户点击，没有自动安装。
- 安装完成后提示用户重启 Antigravity；**不代为重启**。
- 不做远程 / 多设备安装；不做代理探测。

### 4.2 更新前任务检测

探测逻辑放 `lib/activity-probe.mjs`（纯 ESM、无依赖、直接读 `plugin_data` 下的 JSON），后端运行时按绝对路径动态 `import()` 它，worker 在替换文件前也直接 import 它 —— 只有一份实现。函数签名：

```js
/** @returns {{ busy: boolean, items: Array<{ id: string, level: 'block' | 'warn', label: string }> }} */
export function probeActivity(dataDir, now = Date.now())
```

`level: 'block'` 拦截更新；`'warn'` 只提示（目前只有「状态文件读不到」一种）。默认判定集合：

| 信号 | 判定 | 级别 | 数据来源 |
| --- | --- | --- | --- |
| 剧情回合已派发未落盘 | `directorTurnState === 'dispatched'` | block | `sessions/default.json` |
| 回合进行中 | `lastTurnPersona.startedAt` 存在且 ≤ 10 分钟 | block | `sessions/default.json` |
| 暂存输入未消费 | `pendingDirectorInput` / `stagedSidePaneInput` 存在且对应 `*At` ≤ 5 分钟 | block | `sessions/default.json` |
| 纯文本 Stop 钩子回合未落盘 | 任一 session：`stopHookTurnId` 存在且 `stopHookCommittedTurnId !== stopHookTurnId` | block | `sessions/*.json` |
| 复用子智能体已唤醒未落盘 | `writerLease.pendingReuseTurnId` / `plannerLease.pendingReuseTurnId` 存在 | block | `sessions/default.json` |
| 分析器排队 / 在途 | `pendingAnalyzerQueue` 中 `createdAt` ≤ 30 分钟的条目 > 0；或 `activeAnalyzerJob.createdAt` ≤ 120 秒 | block | `sessions/default.json` |
| 剧情规划待消费 | `pendingPlotPlan` 存在且 ≤ 5 分钟 | block | `sessions/default.json` |
| 待处理分支 | `pending-fork.json` 存在且 `createdAt`（或文件 mtime）≤ 30 分钟 | block | `plugin_data` |
| IM 待投递消息 | `im-runtime.json` 的 `pendingQueue` 里有 30 分钟内收到的消息 | block | `plugin_data` |
| 后台在途任务 | 手动分析器 / 表格数据库 / 剧情规划 / 后台外部模型任务（`enqueueStoryWork`）的异步执行计数 > 0 | block | 仅后端进程内（点击时） |
| 侧栏等待回复 | UI `pendingSend !== null` | block | 仅 UI（点击时） |

说明与实现要求：

- **不要直接复用 `isDirectorBusy()`**：它的兜底项是 `stagedSidePaneInputAt`（5 分钟窗口），一轮已落盘后仍可能判忙。按上表逐项判定。
- 已核对：`lastTurnPersona` 在 `commit-turn.ts` 落盘时清空；`directorTurnState` 由 PreInvocation 置 `dispatched`、落盘置 `committed`、下次 PreInvocation 回到 `idle`；分析器队列 TTL 30 分钟、`hasActiveAnalyzerJobInFlight` 窗口 120 秒。
- **实现时必须逐字段核对「落盘后是否清理」**（尤其 `stagedSidePaneInputAt`、非 default session 上的 `stopHookTurnId`）：不会自动清理的字段只能配合时间窗口使用，避免永久误报。每个信号都要有「进行中 → 拦截」「已结束 → 放行」「过期 → 放行」三个用例。
- 文件缺失 / 解析失败视为「无该信号」，并产出一条 `warn`（不要因为读不到状态而永久禁止更新）。
- IM 桥接 / 手机伴侣「在线但空闲」不参与判定（已确认可放行）；只有 IM 待投递消息队列非空（且消息在 30 分钟内）才拦截。
- 三个不会自动清理的字段（剧情规划、待处理分支、IM 队列）按时间窗口放行：队列非空但全部超过窗口时不拦截，避免手机离线或残留条目让更新永久不可用。要改成严格「非空即拦截」，需在写入侧清理过期条目。
- 进程内与 UI 侧的信号（在途异步任务、`pendingSend`）只在点击时参与；worker 的替换前复查只看磁盘信号。
- 后台外部模型任务（`enqueueStoryWork`）落盘后没有磁盘痕迹，因此在 `src/agy/update-activity.ts` 里加一个进程内 `background-api` 计数，点击时与磁盘信号合并判定。

检测时机：

1. **点击「更新」时**（后端 `story_app_install_update`，`intent: 'update'`）：完整集合。有 `block` → 本次只下载与校验（`mode: 'download'`），不安装；有 `warn` → 照常进入安装流程并在结果里带上提示。
2. **点击「安装」时**（同一动作，`intent: 'install'`）：完整集合。有 `block` → 返回 `{ status: 'busy', items }`，保持「已下载，待安装」，不安装。
3. **替换前复查**（worker 在 `installPlugin` 的 `beforePromote` 回调里）：磁盘信号。有 `block` → 状态置 `ready`（已下载，待安装），旧版本原样保留（此时还没动过安装目录）。这一步覆盖「下载期间新开始的回合」。

### 4.3 安装流程

**后端 `story_app_install_update`**（入参 `{ version }` —— 用户看到并确认的版本）：

1. `probeActivity()` + 进程内信号 → 决定 `mode`：有 `block` 且 `intent === 'update'` → `download`；有 `block` 且 `intent === 'install'` → 返回 `busy`；否则 `install`。
2. `updateStore.autoCheck({ force: true })`：必须 `status === 'available'` 且 `version === 入参 version` 且 `canInstall`；否则返回 `{ status: 'version-changed', updateInfo }`，UI 刷新后让用户重新确认。
3. 取 `update.lock`（`{ pid, nonce, startedAt }`）：**worker 进程存活就一律不碰** —— 恢复与新任务都等它退出，只有 pid 已死才视为过期可接管（避免在 worker 还活着时回滚或双开）。锁被存活 pid 占用时返回 `{ status: 'busy', version, items }`；已运行超过 15 分钟只追加一条 `warn`（不接管）。取锁成功后先 `recoverInterruptedInstall()`。worker 自带 10 分钟看门狗兜底（4.6）。锁刚由本进程拿到、worker 还没接管时（pid 仍是 MCP server 自己）按 90 秒宽限：宽限内视为 worker 正在启动；超过宽限说明 worker 根本没起来（plan 读不到、模块导入失败、Node 版本过低），状态查询把它结算为 `failed` 并释放锁，不会让 `busy` 持续到 MCP server 退出。判定规则在 `src/agy/update-lock.ts`。
4. 建 `plugin_data/jobs/<uuid>/`，把 worker 需要的文件 stage 到 `jobs/<uuid>/bootstrap/`：`package.json`、`project.json`、`scripts/update-worker.mjs`、`lib/{atomic-fs,package,lifecycle,update-manager,activity-probe,proxy-detect,proxy-fetch}.mjs`（方案一不需要 `run-update-worker.cmd`）。
5. 写 `jobs/<uuid>/plan.json`：`{ format: 1, mode, home, expectedRoot, version, asset: { name, url, sha256, checksumUrl }, job, lockNonce, attemptId, nodePath }`。
6. 写 `update-state.json`：`{ status: 'preparing', version, attemptId, at }`。
7. 启动 worker（4.6），返回 `{ status: 'preparing', version, attemptId }`。

**worker `runUpdateJob(plan)`**：

```
downloading  缓存命中（update-cache/<name> 且 sha256 一致）则跳过；否则取 .sha256（plan 里没有 sha256 时）
             → 下载 bundle（经 createUpdateFetcher()，系统代理优先；≤ 32 MB，单次 90 s，失败重试 1 次）
verifying    sha256 比对 → decodePackage(bytes, version, { crossVersion: true })
             → 原子写入 update-cache/<name>（只保留最新版本）
ready        mode === 'download'，或 probeActivity() 有 block：写状态 ready（附 busyItems），退出（未动安装目录）
installing   installPlugin({ home, bundle, crossVersion: true, expectedRoot, recoverOnInterrupt: true,
                             beforePromote: 最后一次 probeActivity()，有 block 则抛错中止 })
completed    写状态、释放锁、清理 job 目录与缓存文件
失败         error.rolledBack ? 'rolled-back' : 'failed'（附 error.message 前 240 字符）
```

**进度查询 `story_app_update_status`**：读 `update-state.json`。

- 在途状态（`preparing / downloading / verifying / installing`）且 `update.lock` 的 pid 存活 → 原样返回：worker 自带 10 分钟看门狗（4.6），提前判超时会把仍在下载 / 安装的更新误报为失败；只有超过 12 分钟（看门狗 + 2 分钟）才 → `failed: 更新超时`。
- 在途状态超过 5 秒且 `update.lock` 的 pid 已死或锁文件缺失 → `failed: 更新进程异常退出`（附 `update-worker.log` 最后一行）。
- `completed` 且 `currentVersion ≥ version` → 清空状态文件，返回 `idle`（重启后 banner 自动消失）。
- `ready` → 原样返回（含 `busyItems`），直到安装完成或被新版本取代；`currentVersion ≥ version` 时清空。
- `failed / rolled-back` → 原样返回，10 分钟后清空。

**动作返回形状（UI 契约，后端与侧栏以此为准）**

| 动作 | 入参 | `structuredContent` |
| --- | --- | --- |
| `story_app_check_update` | `{ force? }` | `UpdateSnapshot` |
| `story_app_dismiss_update` | `{ version }` | `UpdateSnapshot` |
| `story_app_check_activity` | `{}` | `{ busy: boolean, items: Array<{ id: string, level: 'block' \| 'warn', label: string, source: 'disk' \| 'process' }> }` |
| `story_app_install_update` | `{ version, intent?: 'update' \| 'install' }` | `{ status: 'preparing' \| 'busy' \| 'version-changed', version?: string, attemptId?: string, items?: Array<{ id, level, label, source }>, updateInfo?: UpdateSnapshot }` |
| `story_app_update_status` | `{}` | `{ status: 'idle' }`，或 `{ status: 'preparing' \| 'downloading' \| 'verifying' \| 'ready' \| 'installing' \| 'completed' \| 'failed' \| 'rolled-back', version?: string, attemptId?: string, error?: string, busyItems?: Array<{ id, level, label, source }>, at?: number }` |

- `items` / `busyItems` 的 `source` 只用于展示；只有 `level === 'block'` 是拦截项。
- 侧栏自身的 `pendingSend` 不发给后端：点击前由 UI 判断，按钮禁用并在 `ready` 列表里显示「侧栏有消息正在发送」。

状态文件：`plugin_data/update-state.json`、`plugin_data/update.lock`、`plugin_data/update-worker.log`；已校验的安装包缓存：`plugin_data/update-cache/tavern-in-agy-v{version}.bundle.gz`。

### 4.4 文件清单

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `lib/activity-probe.mjs` | 新增 | 任务探测（4.2），后端与 worker 共用 |
| `lib/update-manager.mjs` | 新增 | `startUpdate` / `updateStatus` / `runUpdateJob` / `launchWorker`；锁、plan、状态机、下载与校验 |
| `scripts/update-worker.mjs` | 新增 | worker 入口：Node ≥ 20 检查 → `runUpdateWorkerCli()` |
| `scripts/run-update-worker.cmd` | 暂不新增 | 仅 4.6 方案二启用时才需要 |
| `lib/lifecycle.mjs` | 修改 | `crossVersion` / `expectedRoot` / `recoverOnInterrupt` 选项 + 恢复标记（4.5） |
| `lib/package.mjs` | 修改 | `PACKAGE_ITEMS` 在阶段一的 2 个（`proxy-detect`、`proxy-fetch`）之外，再加入 `lib/activity-probe.mjs`、`lib/update-manager.mjs`、`scripts/update-worker.mjs`（共 5 个新文件） |
| `scripts/build-release.mjs` | 修改 | `INSTALLER_COPY_FILES` 同步加入同样 5 个新文件 |
| `src/agy/mcp-server.ts` | 修改 | `story_app_check_activity` / `story_app_install_update` / `story_app_update_status`；启动时尝试恢复中断安装；在途异步任务计数 |
| `lib/proxy-detect.mjs`、`lib/proxy-fetch.mjs` | 阶段一已建 | worker 下载时直接 import（系统代理优先） |
| `src/ui/UpdatePanel.tsx`、`src/ui/App.tsx` | 修改 | 「更新」按钮、确认框、进度、结果；更新中禁用侧栏发送与任务按钮 |
| `tests/activity-probe.test.ts` | 新增 | 每个信号的拦截 / 放行 / 过期 |
| `tests/update-install.test.ts` | 新增 | 安装流程（临时 HOME + 注入下载器） |
| `tests/update-recovery.test.ts` | 新增 | 中断恢复 |

### 4.5 安装器加固（`lib/lifecycle.mjs`）

现有 `installPlugin` 已有：维护锁、staging、备份、目录替换 / 原位覆盖、哈希校验、失败回滚、`config.json` 注册项恢复。阶段二需要补：

1. **中断恢复标记** `plugin_data/install-recovery.json`：`{ id, previous, replacement: 'directory' | 'in-place', hadInstallation, phase: 'replacing' | 'verifying' | 'verified', backupComplete: boolean }`。
   - `backupComplete`：目录替换的备份来自原子改名（备份存在即完整）；原位覆盖的备份是拷贝，只有 `backupComplete: true` 才算完整。`phase === 'replacing'` 且备份不可用时**不回滚**：安装目录还没被动过，只恢复配置登记、清标记与 staging / 半份备份，绝不用半份备份覆盖可用安装。
   - 进入替换前写 `replacing`；替换完成、开始哈希校验前写 `verifying`；校验通过写 `verified`，随后删除。
   - `recoverInterruptedInstall(paths)`：`phase !== 'verified'` 且备份存在 → 清掉 `installed`，把 `backups/<id>/plugin` 还原（in-place 用同步复制），恢复 `config.json` 注册项，删除标记与 staging。
   - 调用点：worker 启动时、MCP server `main()` 启动时、`story_app_update_status` 查询时（后两者只在 worker 进程不存活时执行，避免打断仍在运行的 worker）。
   - 作用：worker 在替换中途被杀（用户关掉 Antigravity、断电）后，插件目录不会停在「已移走、未换上」的状态。
2. **`expectedRoot` 钉住**：`maintenancePaths(home).root` 的 realpath 与检查时不一致则拒绝安装。
3. **`crossVersion`**：`validatePackage` / `writePackage` 已支持 `{ crossVersion }`（只要求 `package.json`、`plugin.json`、`dist/agy/mcp-server.js`、`dist/ui/index.html`），`installPlugin` 透传，避免未来版本调整文件清单时无法跨版本更新。

### 4.6 worker 启动方式

- **方案一（先实现）**：`spawn(process.execPath, [worker, planPath], { detached: true, windowsHide: true, cwd: tmpdir(), stdio: ['ignore', 'ignore', logFd] })` + `unref()`。worker 独立于 MCP server 的生命周期。
- **方案二（仅在实测发现 worker 被宿主连带杀掉时才加）**：参考仓库的做法 —— Windows 经 `explorer.exe run-update-worker.cmd` 交接，让 worker 脱离宿主的 Job Object，再用 `worker-ready.json` / `worker-grant.json` + nonce 握手确认已启动。`run-update-worker.cmd` 依次尝试：plan 里的 `nodePath`、PATH 里的 `node.exe`、`%ProgramFiles%\nodejs\node.exe`、Antigravity 自带的 `agy-node.exe` / `agy-node.cmd`（顺序对齐现有 `install.ps1`）。
- **看门狗**：`runUpdateWorkerCli()` 启动 10 分钟看门狗（`unref()`），超时写 `failed`、释放锁并以非零码退出，避免 worker 异常时永久占锁。看门狗只能兜底事件循环未被阻塞的情况：若 worker 被同步代码卡死，锁会被存活 pid 一直占用，此时侧栏提示「可结束 `update-worker` 进程后重试」。
- **已确认**：先按方案一实现。仍需在宿主里做一次「更新进行中关闭 Antigravity」的实测确认 worker 能存活；无论哪种，4.5 的恢复标记都保证中断后能回滚。

### 4.7 UI 流程

1. 点「更新」→ 确认框：「将下载 v{version}；没有进行中的任务时直接安装，完成后需重启 Antigravity。」（跨大版本时加一行提示；`warn` 项逐条列出）。
2. 调 `story_app_install_update`（`intent: 'update'`）：
   - `version-changed` → 刷新 `updateInfo` 后回到 banner。
   - `preparing` → 进入进度态。
   - `busy`（已有 worker 持锁）→ 同步一次 `story_app_update_status`：非 `idle` 就接管当前进度（含 `ready`），读不到则先进入进度态，靠 1.5 秒轮询接管。
3. 进度态：每 1.5 秒轮询 `story_app_update_status`，显示「准备中 → 下载中 → 校验中 → 安装中」；期间禁用侧栏发送与手动分析器 / 表格数据库 / 剧情规划按钮。
4. `ready` → 「已下载 v{version}，尚未安装」；有 `busyItems` 时逐条列出「进行中的任务：…」，并每 5 秒调 `story_app_check_activity` 刷新；没有拦截项后显示「任务已结束」与可点的「安装」按钮。
5. 点「安装」→ 调 `story_app_install_update`（`intent: 'install'`）：`busy` → 先同步一次 `story_app_update_status`，在途或已结束（`completed` / `failed` / `rolled-back`）则接管；否则继续留在 `ready` 并刷新任务列表；`preparing` → 回到进度态。
6. `completed` → 「更新完成，请重启 Antigravity 以启用新版本」。
7. `failed` / `rolled-back` → 显示原因 + 「手动下载」链接（`releaseUrl`）。

### 4.8 安全

- 下载地址必须是 `https://github.com/{owner}/{repo}/releases/download/{tag}/{name}`；`redirect: 'follow'` 后校验 `response.url` 主机 ∈ {`github.com`, `*.githubusercontent.com`}。
- 限长 32 MB（当前约 3.4 MB）；sha256 必须匹配（plan 里的 `digest` 或 `.sha256` 文件）；`decodePackage` 逐文件哈希校验；`expectedRoot` 钉住。
- 任何一项失败 → `failed`，不触碰安装目录。
- 传输：检查与下载统一走 `createUpdateFetcher()`（系统代理优先，见 3.4.1），代理不可用时回退直连；不再单独做 `curl` 回退。无论哪种传输方式，sha256 校验都是强制的。
- 权限：`update-state.json` / `plan.json` / `update.lock` / 日志 `0o600`。

### 4.9 测试计划

`tests/activity-probe.test.ts`：

- 每个信号：进行中 → `block`；已结束 / 超过窗口 → 不出现；文件缺失或损坏 → `warn` 且不拦截。

`tests/update-install.test.ts`（临时 HOME，仿 `tests/lifecycle.test.ts`；`runUpdateJob` 注入下载器，不打真网络）：

- 正常安装：状态顺序 `downloading → verifying → installing → completed`，安装目录为新版本，`config.json` 注册项恢复。
- sha256 不匹配 / `decodePackage` 失败 → `failed`，安装目录未变。
- `mode: 'download'` → 停在 `ready`，安装目录未变，缓存文件存在且哈希正确。
- `mode: 'install'` 且 `verifying` 阶段探测到任务 → `ready`，安装目录未变。
- 第二次 `install` 复用缓存（不重新下载）。
- `installing` 失败 → `rolled-back`，旧版本完好。
- `expectedRoot` 不一致 → 拒绝。
- 版本与用户确认不一致 → `version-changed`，不启动 worker。
- 重复点击 → 第二次返回「更新正在进行」。

`tests/update-recovery.test.ts`：

- 模拟在 `replacing` / `verifying` 阶段中断（留下标记与备份）→ `recoverInterruptedInstall` 还原旧版本、恢复注册项、删除标记。
- `verified` 阶段中断 → 不回滚。
- 备份缺失 → 不破坏现状，返回不可恢复。

---

## 5. 工作量、风险与验收

**工作量**

| 阶段 | 内容 | 规模 |
| --- | --- | --- |
| 阶段一 | 3 个后端模块 + 代理探测与代理请求（`lib/` 2 个模块）+ MCP 接线 + 2 个 UI 文件 + 6 个测试 + 文档 | 约 1000 行实现 + 800 行测试 |
| 阶段二 | `lib/` 3 个新模块 + 2 个脚本 + 安装器加固 + 后端 3 个动作 + UI 安装流程 + 3 个测试 | 约 1000 行实现 + 500 行测试 |

**风险**

| 风险 | 应对 |
| --- | --- |
| 匿名 GitHub API 限流（本机已实测 403） | 网页 / atom 回退；回退失败保留旧缓存并退避 |
| 系统代理已开启但代理软件没运行（残留设置） | 代理连接被拒后立即回退直连；两边都不通则给出明确原因与手动下载链接 |
| 系统代理需要认证 | 凭据被剥离，代理不可用 → 回退直连并提示 |
| 代理探测拖慢请求 | 探测结果缓存 30 秒；探测命令 750 ms 超时；单次请求至少留一半预算给直连 |
| 安装期间 `config.json` 被临时禁用，宿主可能重启 / 杀掉 MCP server | 安装在独立 worker 进程里进行；进度与结果落盘，UI 重连后可继续查看 |
| worker 在替换中途被杀 | 恢复标记 + 启动时自动回滚（4.5） |
| Windows 文件占用导致目录重命名失败 | 现有 `installPlugin` 已有「备份后原位覆盖」降级路径 |
| 替换窗口内钩子入口短暂不存在 | 窗口为两次重命名的间隔；任务检测已保证没有回合在进行；钩子保持 fail-open |
| 任务误报导致无法更新 | 每个信号配时间窗口；只对真正在途的任务用 `block`，空闲连接用 `warn` |
| 更新说明含恶意内容 | 纯文本渲染；只允许跳转校验过的 `releaseUrl` |
| stdio 协议被污染 | 更新模块禁止 `console.log` |

**验收标准**

阶段一：

1. 断网 / 限流 / `project.json` 错误时，MCP server 与侧栏功能完全不受影响。
2. 有新稳定版时，banner 与「关于与更新」显示新版本号、更新说明与下载链接。
3. 无新版本时显示「已是最新」。
4. 12 小时内重复打开侧栏不重复请求（`checkedAtMs` 不变）；点「检查更新」立即请求。
5. 切换 beta 渠道能看到 prerelease（若存在）。
6. 「忽略此版本」后 banner 消失；出现更高版本时重新出现。
7. 不点「更新」不会发生任何下载或安装。
8. 系统代理开启时，检查与下载经代理成功；代理不可用时回退直连或给出明确错误。

阶段二：

1. 有进行中的任务时点「更新」→ 下载并校验完成，状态「已下载，待安装」，列出任务；安装目录未变。
2. 任务结束后点「安装」→ 安装完成 → 提示重启；重启后版本号更新、banner 消失。
3. 空闲时点「更新」→ 直接下载并安装。
4. 仍有任务时点「安装」→ 保持「已下载，待安装」，不安装。
5. 下载 / 校验失败 → 旧版本完好，状态为 `failed`，可重试。
6. 下载期间开始新任务 → 替换前复查拦截，停在 `ready`，旧版本完好。
7. 安装中途强制结束进程 → 下次启动自动回滚到旧版本。
8. `npm run typecheck`、`npm test`（含新增测试）、`npm run build:release` 全部通过。

---

## 6. 已确认的决定

1. **任务判定**：IM 桥接 / 手机伴侣「在线但空闲」不影响更新，直接放行；其余信号按 4.2 拦截。
2. **替换前复查**：保留。
3. **worker 启动**：先按 4.6 方案一（detached node）实现。
4. **代理**：加入系统代理探测；有系统代理就走系统代理检查与下载，代理不可用时回退直连（3.4.1）。
5. **有拦截项时**：只下载、不安装；任务结束后由用户点「安装」。

## 7. 实现时需核对 / 实测

1. ~~4.2 各信号的「落盘后是否清理」逐字段核对~~ —— 已完成：每个信号在 `tests/activity-probe.test.ts` 里都有「进行中 → 拦截 / 已结束 → 放行 / 过期 → 放行」用例。结论：派发、回合、Stop 钩子、复用租约用 10 分钟窗口；暂存输入、剧情规划用 5 分钟窗口；分析器队列、待处理分支、IM 待投递队列用 30 分钟窗口；`pending-fork.json` / `im-runtime.json` 缺失不提示，`sessions/default.json` 缺失或损坏产生 `warn` 且不拦截。
2. 「更新进行中关闭 Antigravity」实测：确认方案一的 worker 能存活并写完状态。
3. 侧栏能否打开外部链接（`src/ui` 没有外链先例）；被拦截则退化为显示 URL 文本。
4. 代理：在开着系统代理的机器上实测检查与下载；关闭代理软件后确认能回退直连。本机没有系统代理，已用本地 CONNECT 代理 + 进程级 `HTTPS_PROXY` 做端到端验证（检查、经代理下载并校验 sha256、代理宕机回退直连均通过）；真实系统代理仍待实测。
5. ~~本地 `main` 落后线上~~ —— 已完成：本地 `main` 快进到 `v0.14.2`（`22761e0`），`src/core/types.ts` 的两个配置字段已在该基线上重放。
