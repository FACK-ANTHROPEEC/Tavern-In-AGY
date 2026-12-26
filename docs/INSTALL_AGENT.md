# TavernInAGY 安装 / 更新 / 卸载指南（人类与 AI Agent 通用）

本文面向 **Antigravity 用户** 和 **Antigravity 内的 AI 助手（Agent）**，说明如何安装、覆盖更新、卸载 TavernInAGY，无需源码编译，也无需在插件目录里运行 `npm install`。

## 1. 核心事实（执行前必读）

- **程序目录**：`~/.gemini/config/plugins/tavern-in-agy`（即 `${PLUGIN_ROOT}`）。
  - 由 `install.ps1` / `install.sh`（内部调用 `scripts/install.mjs`）原子替换或原位安全覆盖。
  - **不要手动把 GitHub 源码的 `plugin/` 文件夹直接复制到这里**：源码仓库的 `plugin/` 只有清单，不含 `dist/` 编译产物；只复制清单会导致“版本号变了但代码还是旧版/直接启动失败”。
- **用户数据目录**：`~/.gemini/antigravity/plugin_data/tavern-in-agy`（即 `${PLUGIN_DATA}`）。
  - 存放角色卡、存档、预设、世界书、人设、设置与 IM 配置。
  - 覆盖更新**不会删除或覆盖**此目录；旧版安装目录内的遗留 `data/` 会在首次运行新版安装器时自动迁移过来。
  - 安装器同时在数据目录外层维护指针文件，确保即使程序目录被整体替换，后端与 sidecar 也能定位到同一个数据目录。
- **独立免依赖运行包**：发行包内的后端（`dist/agy/*.js`）已由 esbuild 预打包（含 EJS/lodash 沙箱 vendor 与 QuickJS WASM），**安装后的插件目录不需要 `node_modules`，不会创建指向源码仓库的软链接或 junction**。
- **Node.js 要求**：运行安装/卸载脚本需要 **Node.js >= 20**。入口脚本会优先使用系统 `node`，找不到时自动尝试 Antigravity 自带的 `agy-node`（因此即使系统没装 Node，只要启动过一次 Antigravity 通常也能装上）。
- **不会强制退出 Antigravity**：安装/更新过程只会在必要时短暂把 `config.json` 中的本插件置为禁用，完成后自动恢复用户原本的启用偏好；不会关闭编辑器或调用任何受限 RPC。
- **拒绝危险目录**：如果目标安装目录包含 `.git`（即误把源码仓库克隆进了插件目录），安装器会拒绝覆盖并报错退出。

## 2. 一键复制给 AI 助手的安装提示词

把下面这段话直接发给 Antigravity 助手即可让它自动完成安装：

```text
请帮我安装（或更新）Antigravity 插件 TavernInAGY：
1. 打开 https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases ，找到最新版本，下载名为 tavern-in-agy-v*.zip 的发行压缩包（不要下载 GitHub 自动生成的 "Source code (zip)"，它不含编译产物）。
2. 把该 ZIP 完整解压到一个新的临时目录（例如系统临时目录下的 tavern-in-agy-install-<版本号>/）。解压后根目录应当能看到 plugin.json、install.ps1、install.sh 和 dist/ 目录。
3. 安装：
   - Windows：在该解压目录执行
     powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -- --json
     （若透传参数异常，也可直接执行：powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1）
   - macOS / Linux：在该解压目录执行
     sh ./install.sh
4. 不要覆盖或删除 ~/.gemini/antigravity/plugin_data/tavern-in-agy 里的任何用户数据；不要强制退出 Antigravity。
5. 安装成功后，读取 ~/.gemini/config/plugins/tavern-in-agy/plugin.json 和 .tavern-install.json，核对版本号与刚下载的版本一致。然后告诉我：安装已完成，需要重启 Antigravity 以加载新版本。
```

## 3. 手动安装与覆盖更新

### 步骤 A：下载正确的 ZIP

从 Releases 页面下载 `tavern-in-agy-v<版本>.zip`（例如 `tavern-in-agy-v0.11.4-beta.1.zip`）。
- 可选校验：下载对应的 `.zip.sha256` 文件，与 ZIP 计算出的 SHA-256 比对。
- **不要**下载 `Source code (zip)` / `Source code (tar.gz)`，那是给开发者看的源码快照，没有预编译好的 `dist/`。
- 如果你想用 `.bundle.gz`（自描述离线包）安装，也可以直接运行 `node scripts/install.mjs --bundle <路径>/tavern-in-agy-v<版本>.bundle.gz`。

### 步骤 B：完整解压

ZIP 内顶层目录为 `tavern-in-agy-v<版本>/`。请整个解压到仓库外的临时目录。

### 步骤 C：运行安装器

**Windows（PowerShell）：**
```powershell
cd <解压后的目录 tavern-in-agy-v...>
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
# 需要机器可读输出时：
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -- --json
```

**macOS / Linux（sh）：**
```sh
cd <解压后的目录 tavern-in-agy-v...>
sh ./install.sh
# 需要机器可读输出时：
sh ./install.sh --json
```

安装器行为说明：
1. 加维护锁（自动回收崩溃残留的过期锁），检查目标目录安全性；
2. 把文件写入数据目录下的 `staging/<uuid>` 并逐个校验 SHA-256；
3. 把旧版本程序目录备份到 `plugin_data/tavern-in-agy/backups/<uuid>/plugin`（最多保留最近 3 份）；
4. 替换为新版目录并清理旧版本遗留的多余文件与旧的 `node_modules` 软链接；
5. 再次逐文件校验哈希，失败自动回滚旧版本并输出“已自动回滚”。
   - 如果 Windows 因文件被占用无法重命名目录，会自动降级为“先完整备份、再原位覆盖”策略。

### 步骤 D：重启 Antigravity 加载新版本

安装器输出 `TavernInAGY v<版本> 安装完成，请重启 Antigravity。` 即表示安装成功。当前已加载的 MCP Server 进程仍是旧内存代码，**请重启 Antigravity**，随后打开右侧 TavernInAGY 边栏，确认界面右上角版本号与刚安装的 `plugin.json` 一致（可新开对话输入 `/rp` 验证）。

### 步骤 E：插件内更新（无需重新下载 ZIP）

已安装的插件可以在侧边栏内完成更新，不必再走步骤 A–D：

1. 打开右侧 TavernInAGY 边栏 → 「状态与设置」→「🔄 关于与更新」。
2. 点「检查更新」。插件会读取 GitHub Releases（`api.github.com`，被限流时回退到 `github.com/{owner}/{repo}` 的发布页），只访问 GitHub，不携带任何令牌，也不发送任何用户数据。
3. 发现新版本时点「更新」：
   - 插件在独立后台进程里下载 `tavern-in-agy-v<版本>.bundle.gz`（上限 32 MB），强制校验 SHA-256 与包内逐文件哈希；
   - **没有进行中的任务**时直接安装，完成后提示重启 Antigravity（插件不会代为重启）；
   - **有进行中的任务**（回合已派发未落盘、分析器在途、IM 待投递消息等）时只下载、不安装，进入「已下载，待安装」；任务结束后再点「安装」。
4. 安装失败会自动回滚到旧版本；下载或校验失败不会触碰已安装的插件目录。

补充说明：

- 不点「更新」就不会发生任何下载或安装；没有后台自动安装。
- 检测到系统代理时，检查与下载都经系统代理；代理不可用时回退直连。需要认证的代理不被支持（凭据会被剥离），此时回退直连。
- 可在「关于与更新」里切换 稳定版 / 测试版 渠道，或关闭自动检查（仍可手动点「检查更新」）。
- 手动方式（步骤 A–D）始终可用，作为插件内更新失败时的兜底。

## 4. 卸载

卸载前请先关闭正在使用该插件 MCP Server 的会话（或关闭 Antigravity，至少不要在安装目录内作为当前工作目录）。

**Windows：**
```powershell
# 在解压目录中执行，或者直接用 node 调用已安装目录中的卸载器前先 cd 到别处：
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1
# 连同角色卡、存档等所有用户数据一起删除（不可恢复）：
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -- --purge-data
```

**macOS / Linux：**
```sh
sh ./uninstall.sh
# 连同用户数据一起删除：
sh ./uninstall.sh --purge-data
```

也可以在已安装目录外任意位置直接运行 Node 卸载脚本（脚本会自动把自身工作目录切到系统临时目录再删文件）：
```bash
node ~/.gemini/config/plugins/tavern-in-agy/scripts/uninstall.mjs            # 保留数据
node ~/.gemini/config/plugins/tavern-in-agy/scripts/uninstall.mjs --purge-data  # 清除数据
# 或在源码目录里：npm run uninstall:plugin
```

卸载器具体会做什么：
- 先把 `config.json` 中 `plugins['tavern-in-agy']` 标记为禁用，再移除该插件注册项；
- 移除 `sidecars` 中属于本插件的条目（如 `tavern-in-agy/im-bridge`）；
- 清理全局 `~/.gemini/config/hooks.json` 中本插件写入的 hook 键（**不动**其他插件或你自己的配置、`userSettings` 等字段，并兼容带 UTF-8 BOM 的配置文件）；
- 删除 `~/.gemini/config/plugins/tavern-in-agy` 程序目录（删除目录时**绝不跟随符号链接/junction**）；
- **默认保留** `~/.gemini/antigravity/plugin_data/tavern-in-agy`（角色卡、存档都在里面）；只有显式传入 `--purge-data`（或 `--purge`）才会删除它；
- 若个别文件因被运行中的进程锁定而暂时删不掉，会以 `lockedPaths` 列出并提示稍后手动删除，不会误报全部成功。

## 5. 常用命令行参数汇总

| 命令 | 参数 | 作用 |
| --- | --- | --- |
| `scripts/install.mjs` | `--home <目录>` | 指定模拟用户 HOME（用于隔离测试，默认系统 HOME） |
| | `--bundle <file.gz>` | 直接安装 `.bundle.gz` 离线包 |
| | `--source <目录>` | 指定源码检出目录或已解压包目录（默认脚本上级目录） |
| | `--skip-ui-build` | 源码安装时复用已有 `dist/ui` 不重新跑 Vite |
| | `--json` | 输出单行 JSON 结果，便于脚本解析 |
| `scripts/uninstall.mjs` | `--purge-data` / `--purge` | 连同 `plugin_data` 用户数据一起删除（默认保留） |
| | `--home <目录>` / `--json` | 同上 |

## 6. 源码开发者安装方式（保留仓库开发用）

如果你已经 `git clone` 了仓库并安装了开发依赖，在仓库根目录执行：

```bash
npm install
npm run install:plugin   # 等价于 node scripts/install.mjs：内部自动用 esbuild 打出同样的免依赖发行包再原子安装
```

这条路径同样**不再创建 `node_modules` 软链接/junction** 到安装目录，而是与 Release 完全一致的独立预构建包，因此开发环境自测与正式 Release 运行行为一致。旧命令 `node scripts/install-plugin.mjs` 仍然保留，作为兼容入口直接转发给 `scripts/install.mjs`。
