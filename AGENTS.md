# TavernInAGY 贡献指南

模块化结构已合入 `main`，已发布行为可对照最新 Release 标签（如 `v0.15.0`）。动手前用 `git status -sb` 确认分支和已有改动。模块分工和扩展示例见 [ARCHITECTURE.md](./ARCHITECTURE.md)，当前进度见 [PROGRESS.md](./PROGRESS.md)。

先从用户操作追到负责写入状态的代码，再看现有测试。提交结构调整时，说明哪些入口仍共用原实现，哪些行为已经对照验证。若文档与实现有出入，沿调用链核实。

## 新增功能前先找归属

先看哪个模块持有要改的数据，再找一个行为相近的现有功能，顺着它的调用路径接入。已有模块能自然容纳的改动就放在那里。功能有独立状态、生命周期或业务规则时，可以单独建组件、Hook 或业务模块。不要因为入口文件里已经有相关变量，就把整段实现接在后面。

| 核心入口负责什么 | 新功能优先放在哪里 | 可参考的实现 |
|---|---|---|
| [App.tsx](src/ui/App.tsx) 初始化侧栏、组合页面、协调跨页状态 | 页面组件处理交互，跨页保留的草稿由根部调用的 Hook 管理 | [外观设置](src/ui/settings/AppearanceSettings.tsx) 与 [设置草稿](src/ui/settings/useSettingsDrafts.ts) |
| [mcp-server.ts](src/agy/mcp-server.ts) 启动服务、处理协议、注册模块 | 先查 [动作索引](src/agy/mcp/actions.ts)，在对应业务模块注册侧栏动作 | [角色卡收藏](src/agy/mcp/cards.ts) 的 `story_app_card_favorites` |
| [sandbox-shim.ts](src/ui/sandbox-shim.ts) 组装 iframe 和运行环境 | 消息定义放在 [沙箱协议](src/ui/compat/sandbox-protocol.ts)，脚本生成放在相应的兼容模块 | [助手脚本](src/ui/compat/helper-scripts.ts) 的 `buildInlineHelperTags` |
| [st-api-proxy.ts](src/ui/st-api-proxy.ts) 识别请求、适配参数和响应、分发路由 | 复用现有宿主回调或侧栏动作，业务规则跟着实际读写数据的模块走 | `/api/worldinfo/edit` 将保存交给 [useWorldbookBridge](src/ui/useWorldbookBridge.ts) 中的 `saveWorldInfo` |

例如，加一个阅读版心选项时，先查 `READING_WIDTH_PERCENTAGES` 和 `story_app_update_config`。如果只是扩充已有选项，沿用现有设置组件、校验和保存路径即可，四个入口都可以保持不变。

## 从哪个入口开始

表中列出可搜索的符号和代表性测试。路径相对仓库根目录，测试文件位于 `tests/`。文件移动后先按符号搜索。

| 要改的行为 | 从这里追到实际实现 | 先读的测试 |
|---|---|---|
| 阅读器、外观、键盘操作 | `src/ui/ReaderMenu.tsx`、`readerArrowAction`、`themes.css`。交互锁查 `readerControls`，阅读设置沿 `story_app_update_config` 追到 `src/core/types.ts` | `reader-arrows.test.ts`、`story-turn-integrity.test.ts` |
| 新增侧栏操作 | UI 用 `callAppTool`，经 `story_app_call` 到 `src/agy/mcp/` 下的业务注册模块，入口索引为 `actions.ts`。已有网关处理参数校验和分片 | `card-library-mcp.test.ts`、`st-migration-compat.test.ts` |
| 发送、生成、提交正文 | `sendTextToChat` 发起发送。`story_commit_turn` 和 `hook-stop.ts` 共用 `commitStoryTurn` 写入生成结果 | `stop-hook-commit.test.ts`、`story-turn-integrity.test.ts` |
| 存档、回滚、切换候选回复 | `resolveStoryKey` 定位存档。`StoryLogStore.swipeReply` 管候选，`syncAfterHistoryChange` 协调恢复，`syncTableDbAfterRollback` 处理表格 | `story-log-swipes.test.ts`、`story-turn-integrity.test.ts`、`table-database.test.ts` |
| 助手命令与消息修改 | `sandbox-shim.ts` 中的 `triggerSlash` → `MvuZodRuntimeHost` → 宿主回调。脚本消息编号由 `buildChatRows` 映射到写回目标 | `helper-message-writeback.test.ts`、`chat-row-alignment.test.ts` |
| 世界书写入与提示词 | 助手批量替换查 `createWorldbookWriteQueue`。提示词注入查 `assembleSessionStart` 和 `assemblePreInvocation` | `worldbook-write-coalescing.test.ts`、`lorebook-engine.test.ts`、`prompt-sanitization.test.ts` |
| ST 扩展与网络请求 | REST 兼容查 `createStApiFetch`，模型请求查 `createChatApiFetch`，扩展模块加载查 `src/ui/compat/extension-graph.ts` | `managed-extensions.test.ts`、`card-direct-model-fetch.test.ts` |
| 手机端与 IM | `CompanionAppClient` 和 `src/agy/companion-web.ts` 处理手机通信。IM 监听查 `im-dispatcher.ts`，队列与投递查 `im-delivery.ts`，共用的中转租约查 `src/core/relay-lease.ts` | `companion-web.test.ts`、`im-bridge.test.ts`、`relay-lease.test.ts` |
| 插件更新 | `checkForUpdates` 负责检查，`lib/update-manager.mjs` 负责安装与恢复，展示逻辑查 `src/ui/update-view.ts` | `update-service.test.ts`、`update-recovery.test.ts`、`update-ui.test.ts` |

## 模块分工和状态归属

- **界面交互**放在对应的 `src/ui` 组件或 Hook。局部状态跟着使用它的组件走。在 `App.tsx` 接入新页面时，尽量只组合组件、传入数据和回调。
- **可独立计算的业务规则**放在 `src/core` 对应模块。保持核心层独立于 React、AGY 和 MCP。核心需要宿主信息时，由调用方传入所需数据。
- **宿主调用、生命周期和跨模块协调**放在 `src/agy`。新增侧栏动作先查现有动作，复用已有处理函数。涉及多个入口的新规则放在它们共用的业务函数里。
- **新增状态**先确定它属于全局、角色卡、存档、楼层还是某条候选回复。找到实际写入点，考虑切档和恢复。相同楼层号可以有不同的 `turnId`。
- **跨层字段**检查核心类型、默认值、动作参数校验、返回载荷和 UI 消费处。UI 只需要部分字段时，优先从已有类型选取，避免独立维护同一组选项。
- **兼容逻辑**保留在对应适配层。遇到特殊卡片或脚本，先用最小样例复现，再按协议或可观测行为处理。避免把卡名、变量名或私人样本写进通用实现和测试。

## 注释写给下一位修改者

能从函数名看懂的步骤可省略注释。跨模块入口、异步回写、兼容分支和容易误删的判断，优先讲清以下相关项。

1. 谁持有真实状态，其他入口该复用哪个函数。
2. 哪个看似合理的改法会出错，用户会观察到什么。
3. 怎样重现或验证，优先引用稳定的符号、测试文件或最短操作序列。

例如在候选快照索引处写下

```ts
// A、B 两条回复共享楼层号。按楼层存表格会让 B 覆盖 A 的手改数据。
// 同步新增的候选状态时沿用 turnId。验证 A → B → A 后手改内容和行锁都能恢复。
```

注释放在能解释该决定的最近位置。已有注释准确就保留。改动协议或移动职责时，同步更新相关指引。不要在每个文件重复粘贴架构规范。

## 交付前如何自查

- 如果改到了核心入口，回看差异，确认新增内容属于上表的职责。若能把一整段业务判断、数据保存或页面布局放回对应模块，优先在那里实现。简单的局部操作无需额外封装。
- 先跑相关用例，例如 `npm test -- tests/story-turn-integrity.test.ts`。修复回归时，尽量让新增用例先复现旧行为，再验证修复。测试断言用户结果、写入数据或事件顺序。
- 改动跨入口行为时，用同一输入检查相关入口。重构和有意改变行为的修改分开审查。移动代码导致源码匹配测试失效时，保留原有行为的验证。
- 分层与静态循环检查见 `tests/architecture.test.ts`。UI 与 AGY 通过应用协议交互，双方需要的纯类型和规则可以放在核心模块中。遇到反向依赖先找状态归属，避免用转导出绕过检查。
- 完整检查使用 `npm run typecheck`、`npm test` 和 `npm run build`。类型检查覆盖 `tsconfig.json` 与 `tsconfig.ui.json`。只查前端可用 `npm run typecheck:ui`。
- 界面改动看窄栏和横屏。涉及真实 AGY、旧存档或第三方卡片时，使用副本验证并注明哪些环境尚未实测。仅改动前端 UI 并在本地重装插件后，重开插件小窗即可加载新构建并清掉旧页残留的宿主事件监听；改动后端 MCP Server 或 Hooks 时再重启 Antigravity。不要提交私人卡片、预设或存档。
- 说明修改了哪个行为、复用了哪个入口、实际验证了什么。若某处只能靠注释提醒才能避免严重回归，优先补一条能捕获它的行为测试。
