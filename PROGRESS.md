# Project Progress & Context Snapshot

## 1. 当前状态与里程碑
- **项目基底**：`TavernInAGY` — 基于 Antigravity 原生插件体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Skill + Custom Agents `story-director`/`story-writer`）打造的本地互动小说与角色扮演创作引擎（Apache-2.0，零反代、零凭据抽取）。
- **当前阶段**：**v0.8.7+ (dev) · 统一侧栏 MCP 网关（48→7 工具收口）+ 三层正则管理 & 世界书编辑（PR #9/#10）+ QuickJS WASM EJS 沙箱**。全量 **27 套件 / 242 用例全绿**。
- **最近完成**：
  - **统一侧栏 MCP 网关与 64 字符上限根治（dev）**：
    - `mcp-server.ts` 将全部 42 个 `APP_ONLY_META` 侧边栏工具收口为唯一网关工具 `story_app_call`（`{ action, params }`，经 `registerAppAction` 路由表保留全部 `zod` 校验与 `AbortSignal` 透传），插件暴露 MCP 工具总数从 **48 个压降至 7 个**，彻底根治 Antigravity 64 字符工具名上限禁用与 100 工具总配额问题；
    - 新增 `src/ui/app-rpc.ts`（`callAppTool`）统一转发 `App.tsx`/`world-info.ts` 全部调用；新增 `tests/helpers/mcp-client.ts` 与工具总数 = 7 / 64 字符上限防回归断言；
  - **社区 PR #9 & #10 合入（`4f6258a`）**：
    - 支持全局 / 预设 / 角色三层正则作用域（`global-regex.json`、全局→预设→角色统一顺序、ST/Tavern Helper 独立正则包追加/覆盖导入、乐观锁 revision 与单条编辑）；
    - 补齐独立世界书与角色卡内嵌世界书的词条可视化编辑与保存（内嵌单条按 `entryKey` 精准锁定、防篡改 UID/ID）。
  - **v0.8.7 安全加固、核心修 Bug 与长对话性能优化**：
    - **QuickJS WASM EJS 沙箱（根治本地 RCE）**：`ejs-engine.ts` 彻底移除宿主 `ejs.render`，将 `lodash.min.js` + `ejs.min.js` 载入 QuickJS WASM 沙箱，走 JSON 单进单出（零宿主回调桥接）、200ms 超时 / 16MB 内存 / 128KB 栈限制与原型链污染递归过滤，未初始化不回退宿主执行；`hook-session-start.ts` / `hook-pre-invocation.ts` 通过 `hasEjsInAssets()` 按需懒加载预热；仅当模板含 `getwi` 时序列化传入 `wiMap` 避免大世界书 OOM；新增 `vitest.config.ts` 预热配置与 `tests/ejs-sandbox-security.test.ts`（9 用例）；
    - **CSP `connectDomains` 收敛 & 插件升级依赖同步**：`mcp-server.ts` 将 `connectDomains` 收敛为静态可信公共 CDN 白名单 `TRUSTED_CONNECT_DOMAINS`（`resourceDomains` 仍保持动态图床）；`scripts/install-plugin.mjs` 修复实目录拷贝模式下旧 `node_modules` 跳过新增依赖的升级坑；
    - **4 项高危状态/数据 Bug 修复**：`App.tsx` 修复 `deleteChatMessages` 误传 `inclusive: true` 导致删楼永远无操作；`mcp-server.ts` / `App.tsx` 修复切卡/切槽位 1.5s 防抖 `scopedVariables` 跨存档覆写（携带源 `cardId`/`chatSlot`/`presetId` 精确落盘）；`MvuZodRuntimeHost.tsx` / `App.tsx` 将 `pendingPreparesRef` 清理移至仅卸载 `useEffect`，修复战前 `prepareGeneration` 被依赖抖动掐断；`floorStatCacheRef` 改为按唯一 `turnId` 缓存并自动裁剪，修复回滚/重 Roll 复活旧分支状态；
    - **长对话 Hook 性能优化**：`transcript-reader.ts` 改为 `openSync`/`readSync` 尾部定长 O(1) 读取（默认 1 MiB，`readLastUserInputStamp` 未命中自动扩至 4 MiB），告别几十 MB 轨迹文件全量双读卡顿。
  - **酒馆助手 P0 兼容（楼层写回 / 脚本补全 / range 解析）**：
    - **楼层写回通道**：`sandbox-shim.ts` 新增 `requestMessageMutation()`（沿用世界书写回 requestId + 15s 兜底 resolve，永不 reject）+ `PENDING_MSG_REQS`；`setChatMessages` 现在把 `message` 文本差异转成 `{kind:'edit'}` 上抛，`createChatMessages`（user→写入输入框、assistant→追加楼层）、`deleteChatMessages`（仅最新楼层，回滚）、`rotateChatMessages`（显式 warn 空实现）全部落地；`triggerSlash` 补齐裸 `/trigger`（回放 `createChatMessages`/`/setinput` 暂存文本为 `/send`，并把同链 `/setinput` 折叠掉以免宿主首个匹配吃掉发送），使「建楼→触发生成」这条卡组主流链路真正闭环；`MvuZodRuntimeHost` / `TavernFrontendHost` / `FloorRenderer` 三处宿主统一 `tavern:mutateMessages` → `normalizeSandboxMessageOps()` 校验（50 op / 20 万字 / 整数 ID）→ 回 `tavern:mutateMessagesResult`；
    - **App 侧解析**：`storedChat` 重构为 `chatView{rows,targets,lastTurnIndex}`，`chatTargetsRef` 把可见楼层号映射到 `greeting | assistant turn | user turn`，`handleMutateMessages` 分别走 `story_app_edit_greeting` / `story_app_edit_turn`（新增 `userMessage` 入参）/ `story_app_append_turn`（新工具）/ `story_app_rollback_turn`；`story-log.ts` 新增 `editTurnUserMessage()`（空串=清除）；失败原因回传脚本侧统一 `console.warn`，不再静默；
    - **`generate` / `generateRaw`**：`runScriptGeneration()` 复用沙箱已包装的 `fetch('/api/backends/chat-completions/generate')` → `story_app_proxy_chat_api`；支持 `ordered_prompts`（`chat_history`/`user_input`/`char_description`/`char_personality`/`scenario`/`{role,content}`）、`max_chat_history`、`custom_api{apiurl,key,model}`、`generate` 的 `injects`（depth=0 落尾部，对齐 ST 语义）、`generation_id` 与 `js_generation_started/ended`、`should_stream` 的 full-token 事件；无 `custom_api` 时明确抛出"需配置外部模型地址"而非返回空串；
    - **`getChatMessages` range**：解析前先展开 `{{lastMessageId}}`/`{{currentMessageId}}`，新增开区间（`0-`、`-5-`）与负深度起止（`-4-{{lastMessageId}}`），修复此前 `{{n}}-{{lastMessageId}}` 静默退化为"返回全部楼层"的问题（其余 `hide_state` / `role` 过滤保持原语义）；
    - **写回链路自查与加固**：`App.tsx` 的 `storedChat` 构建抽成导出纯函数 `buildChatRows()`（rows 与 targets 严格一一对应，新增 `tests/chat-row-alignment.test.ts` 5 用例锁死"楼层号错位"——含无 userMessage 的脚本楼层、无开场白卡、空存档、三层快照回退）；`STAGED_INPUT` 在宿主广播 `MESSAGE_SENT` 时清空，防止用户手动发送后残留文本被下一次裸 `/trigger` 重发；`liteProseMode` 沙箱对 `setChatMessages` 立即降级返回（不再空等 15s 兜底超时）；四处宿主（后台运行时 / 开场白楼层 / 故事楼层 `StoryFloor` / 卡前端）全部核对已注入 `onMutateMessages`。
    - 新增 `tests/helper-message-writeback.test.ts`（16 用例：range 解析 / 写回 op 形状 / 超时降级 / create-delete 映射 / `/trigger` 三种链路 / generate 参数与错误上抛 / op 校验），`tests/story-and-agent.test.ts` 补 2 用例（userMessage 编辑与清除、脚本追加楼层快照）。

  - **酒馆助手（JS-Slash-Runner）P0 兼容适配清零（`st-context.ts` / `sandbox-shim.ts` / `App.tsx` / `MvuZodRuntimeHost.tsx` / `tests/director-hooks-and-sandbox.test.ts`）**：
    - **事件系统逐字对齐**：对照 `N0VI028/JS-Slash-Runner` 源码将 `ST_EVENT_TYPES`/`tavern_events` 扩齐至 82 个官方常量（修正 `CHAT_CHANGED: 'chat_id_changed'`，保留 `GENERATION_AFTER_COMMANDS`/`characterDeleted`/`charManagementDropdown` 等原版特例），`IFRAME_EVENT_TYPES`/`iframe_events` 对齐 9 个官方常量；消息 ID 类事件自动 `parseInt` 归一化并清理双发；补齐 `eventClearListener`/`eventOnButton` 与 `eventSource.makeFirst/makeLast/emitAndWait`；
    - **跨 iframe 事件总线与缺失触发源**：`App.tsx` 新增 `tavern:eventBroadcast` → `tavern:hostEvent` 中转（带 `originWidgetId` 防回环 + 安全序列化），补齐开场白切换（`MESSAGE_SWIPED`/`MESSAGE_UPDATED`/`CHARACTER_FIRST_MESSAGE_SELECTED`）、楼层/开场白编辑（`MESSAGE_EDITED`/`MESSAGE_UPDATED`）、发送中断（`GENERATION_STOPPED`）与全局槽位切换（`CHAT_CHANGED`）；
    - **`triggerSlash` 世界书五指令 + `Mvu.getMvuData` 加固**：支持引号感知 `|` 管道、`{{pipe}}` 与 `/getcharbook` `/findentry` `/getentryfield` `/setentryfield` `/createentry`（复用现有世界书读写链路），静默消化 `/send ... || /trigger` 尾随重复触发；`Mvu.getMvuData` 兼容省略 `type` 只传 `{ message_id }` 的历史楼层查询。
  - **v0.8.6 收尾与安全加固**：
    - 统一 `chat` 作用域变量至 `scopedVariables` 单一数据源（移除冗余 `chat-variables/*.json` 双写与死 CSS，保留删除槽位自动清理）；
    - 移除 `story_commit_turn` 的 `_meta.ui`，彻底消除导演模式子智能体冗余渲染完整前端的开销；
    - `prompt-assembler.ts` 与 `story-writer.md` 加入温和提示（不在思考块里预写正文，正文直接在 `story_commit_turn.narrative` 一次性落笔）；
    - `story_app_save_export` 增加安全扩展名白名单（阻断 `.bat/.exe/.lnk/.ps1/.html` 等危险文件落盘），并补齐单测。
  - **社区 PR #8 融合合入 `dev`**：
    - 解决 9 个核心文件冲突并统一变量同步架构（保留 `v0.8.5` 6 层 `scopedVariables` 隔离/热同步 + 融合历史楼层 MVU 写保护、`story_app_get_earlier_turns` 分页、`story_app_get_turn_stat_data` 按需拉取、`story_app_proxy_chat_api` 可选外部副模型 API 转发、`story_app_save_worldinfo` / `story_app_save_export`、`panel-height.ts`、`st-context.ts` 与 `stagedScriptPrompts`）；
    - 移除私人 `docs/maintenance/*` 日志与 `DiagnosticReader.tsx` / `build:diagnostic`，保留 `UiErrorBoundary` 干净入口。
  - **跨楼层作用域变量热同步与持久化（C-lite，`types.ts` / `mcp-server.ts` / `sandbox-shim.ts` / `App.tsx` / `FloorRenderer.tsx` / `MvuZodRuntimeHost.tsx` / `TavernFrontendHost.tsx`）**：
    - `SessionRuntime.scopedVariables` 在现有 `session.json` 中按 `storyKey`/`cardId`/`presetId` 分桶持久化 `chat`/`script`/`character`/`preset`/`global`，零新增文件、不污染 `stat_data`；`buildBootstrapPayload` 仅下发当前激活槽位快照，新增 `story_app_set_scoped_vars` 工具；
    - `App.tsx` 拦截 `tavern:updateScopedVars` 后 0 延迟向所有已挂载 iframe 广播 `tavern:scopedVarsSync`（带 `originWidgetId` + 单调递增 `rev` 防回环），落盘走 JSON 内容去重 + 1500ms 尾触发 debounce + 卸载/切档 flush；`sandbox-shim.ts` 使用稳定 `name#index` 脚本 key 避免同名脚本冲突；
    - 顺带加固 `App.tsx` + `main.tsx` `UiErrorBoundary`，消除空屏回归风险。
  - **前端/美化渲染通用修复（6 项）**：
    - `card-parser.ts`：`extractTavernHelperScripts` 递归展开 4.x `{ type: 'folder', scripts: [...] }` 脚本树（继承父文件夹启用态、深度上限 10、同步提取外部域名进 CSP）；
    - `regex-engine.ts`：`splitFloorSegments` 升级为 CommonMark 长度配对围栏扫描器（支持裸围栏 ` ```\n<!DOCTYPE html> `、4+ 反引号、3 反引号内嵌 ` ``` ` 不腰斩，且不误伤普通代码块）；`foldUnknownCustomTags` 对非 CoT 自定义标签内仅包完整 HTML 文档的情况安全剥壳，保持 `<custom_note><script>` 依然转义；
    - `mcp-server.ts`：SEP-1865 MCP App `_meta.ui.csp` 补齐 `connectDomains: collectDynamicResourceDomains()`，放行前端合法 `fetch()`；
    - `sandbox-shim.ts` / `FloorRenderer.tsx` / `MvuZodRuntimeHost.tsx` / `TavernFrontendHost.tsx` / `App.tsx`：放宽 `isProseBeautifierScript` 识别 jQuery/样式注入美化脚本；`measureContentHeight` 对纯 `position: fixed`/`100vh` 前端返回非视口依赖固定高度 `520`（防塌陷且免疫高度回环）；`formatAsTavernRegexedString` 透传激活显示正则并真实执行替换；
    - 新增 `tests/frontend-beautifier-compat.test.ts`（6 用例）全覆盖。
  - **酒馆助手（JS-Slash-Runner）兼容性 Phase 1（`sandbox-shim.ts` / `App.tsx` / `FloorRenderer.tsx` / `MvuZodRuntimeHost.tsx` / `TavernFrontendHost.tsx`）**：
    - **变量作用域隔离（P0-2）**：`getVariables`/`replaceVariables`/`insertVariables`/`insertOrAssignVariables`/`deleteVariable`/`updateVariablesWith`/`getVariable` 全面支持 `{ type: 'message' | 'chat' | 'script' | 'character' | 'preset' | 'global', message_id?, script_id? }`，`chat`/`script` 等非 message 作用域独立存储且初始为 `{}`，彻底杜绝冲毁 MVU `stat_data`；
    - **每楼 `statData` 透传（P0-4）**：`App.tsx` 在前端内存维护按 `cardId:slot` 分桶的 `floorStatCacheRef`（0 字节增加 MCP 载荷，严守 1 MiB 轨迹上限），`sandbox-shim.ts` 保留各楼层独立 `data.stat_data` 并补齐 `extra: {}` 与 `getChatMessages(range, { role, hide_state, include_swipes })`；
    - **MVU 事件对齐（P0-3）**：`MVU_EVENTS` 对齐官方 `mag_*` 常量（含 `mag_variable_initiailized`），修正 `VARIABLE_UPDATE_STARTED`（单参 `prevSnap`）与 `BEFORE_MESSAGE_UPDATE`（正文字符串）签名；
    - **`window.YAML` 与 P1 接口（P0-5 + P1）**：复用已装 `js-yaml` 暴露 `window.__TAVERN_YAML__` → `window.YAML`（兼容 `parse`/`stringify`/`load`/`dump`）；补齐 `getTavernHelperVersion`（`4.12.2`）、`getTavernVersion`（`1.12.14`）、`getCharLorebooks`、`getLorebookSettings`、`registerVariableSchema`；未识别斜杠命令输出显式 `console.warn`；
    - `tests/director-hooks-and-sandbox.test.ts` 新增 Phase 1 全链路回归测试。
  - **社区 PR #3–#7 合并同步（`999b14f`）**：嵌套 iframe `ResizeObserver` 防循环、单一后台 helper runtime 与浮动预览、正则多 CoT/代码段保护/`@keyframes` 校验、跨周目 MVU fallback 解锁、SillyTavern `.jsonl` 聊天记录导入（`st-chat-importer.ts` + `story_app_import_chat_history`）。
  - **v0.8.4 · 9 项审计 bug 修复 + 3 道状态作用域防护**：
    - **MVU 重复应用（P0）**：`mvu-engine.ts` 新增 `computeMvuBlockSignature()`（纯 JS FNV-1a，不引入 `node:crypto` 以保持浏览器可打包），只对 `<update>` 块签名；`mcp-server.ts` 在 `story_commit_turn` 记录 `${cardId}#${slotId}|${sig}`，`hook-pre-invocation.ts` 比对后跳过，根治每轮 `_.add` / `_.insert` 重复累加；
    - **跨卡/跨周目隔离**：新增 `scopeSwitched`（`sessionStartCardId` 不匹配即跳过）与 `tailFromOtherScope`（最后一次提交的作用域不是当前作用域即跳过），确保 transcript 尾部属于上一张卡/上一周目时绝不写入当前 statData；签名作用域含 slot，模板化 MVU 卡的相同 payload 不会互相误吞；
    - **世界书槽位与重复注入**：`assembleSessionStart` 新增返回 `triggeredLorebookKeys`，`hook-pre-invocation.ts` fallback 分支补传 `recentTurnTexts: scanMessages`，两个 hook 均写回 `session.injectedLorebookTurns`——关键词词条回到正确 ST 槽位，且与紧随的 PreInvocation 不再重复；
    - **fork 误删**：两个 hook 改为 `peekPendingFork()` 校验 cardId 后再 `consume`，不匹配的 `pending-fork.json` 原样保留；
    - **UI 假成功**：`App.tsx` 写作子智能体下拉框由不存在的 `story_app_save_config` 改为 `story_app_update_config`，并把 `.then()` 换成 `await` + 真检查返回值；
    - **内联 widget 卡数据**：`FloorRenderer.tsx` 补齐 `charData` / `customExtensions` 透传，bootstrap 仅对 activeCard 下发 `charData`（`customExtensions` 走 `story_app_get_card_frontend`，避免 base64 立绘撑爆载荷）；
    - **其余**：`macro-engine.ts` `{{date}}`/`{{isodate}}` 改本地日历日（原 UTC 跨日差一天）；`mvu-engine.ts` JSON Patch 数组 `add` 拒绝负索引；`text-ranges.ts` `mergeSpans` 先过滤再短路并给 `blankSpans` 加长度防御；`story-log.ts` `listSlots` 只列真实存在的存档、`mcp-server.ts` 拒绝未知 slotId 且 bootstrap 的 `activeChatSlot` 加存在性回退；
    - 新增 `tests/regression-v083.test.ts`（16 用例，全部锁上述行为）。
  - **v0.8.3 · AGY 1.5.17+ 1x 标准费率适配（内置 `self` 子智能体默认路由 + Legacy 保留）**：
    - `types.ts` / `mcp-server.ts` 新增 `directorSubagentType?: 'self' | 'story-writer'`（默认 `'self'`），避免 AGY 1.5.17+ 对插件自定义 Agent 的 4 倍额度扣减；
    - `hook-pre-invocation.ts` 与 `plugin/skills/rp/SKILL.md` 默认派发内置 `TypeName="self"`，并按配置支持随时回切 `story-writer`；
    - `prompt-assembler.ts` 将写作提交契约、免 `read_file` 读 schema 文件提示与反编程助手/全局规则串台约束合并进 `[Story Panel Delivery]`；
    - `App.tsx` 在「设置 → 运行架构」新增 `self (1x)` / `story-writer (Legacy 4x)` 切换下拉框；完整保留 `story-writer.md` / `story-director.md` 并在 description 标注 `[Legacy · 4x]`；同步更新 `README.md` 与 `tests/director-hooks-and-sandbox.test.ts`；
    - 社区卡三大通用兼容修复：`regex-engine.ts` 修复正文内轻量 `<style>` 装饰块吞噬后续正文进 iframe 的格式突变；`mvu-engine.ts`/`prompt-assembler.ts`/`mcp-server.ts` 支持解析开场白内 `<initvar>` 并无损补全缺失初始字段；`sandbox-shim.ts` 在 `window.SillyTavern` 顶层暴露 `getCurrentChatId`/`characters`/`characterId`/`isSendPress`。
  - **v0.8.2 P0/P1 五项严审修复 + 沙箱世界书按需零截断拉取**：
    - `hook-pre-invocation.ts`：严格校验 `isSidePanePlaceholder` 才允许提升 `stagedSidePaneInput`，孤立/过期的侧栏占位符直接拦截返回 `{}` 绝不当作正文输入（P0-3），主窗口直接输入及 `/rp` 绑定时清理残留暂存；
    - `sandbox-shim.ts` & `mcp-server.ts`：世界书改为 `story_app_get_worldbook` 按需零截断拉取；`getWorldbook` 失败/超时（12s）改为 `reject`；`replaceWorldbook` 校验数组、已加载缓存与非空保护（服务端同步拒绝无 `allowEmpty` 的空覆盖，根治 P0-1/P0-2）；
    - `sandbox-shim.ts` / `MvuZodRuntimeHost.tsx` / `TavernFrontendHost.tsx`：`statSync` 携带 `latestTurn` 实时更新可变 `CHAT`/`LAST_MESSAGE_ID`（P1-1），本地写入回显去重且 `MESSAGE_RECEIVED` 仅在新楼到达时触发（P1-2），`srcDoc` 依赖锁定原始 `cardId`/`cardName` 防 iframe 重载。
  - **酒馆助手（JS-Slash-Runner）第一/二梯队高性价比 API 补齐**：
    - `sandbox-shim.ts`：补齐 `TavernHelper.tavern_events`/`iframe_events`、`eventMakeFirst`/`eventMakeLast`/`eventClearEvent`/`eventClearAll`、`insertVariables`/`deleteVariable`/`getVariable`/双签名 `insertOrAssignVariables`、`substitudeMacros`/`substituteMacros`、`getScriptId`/`getScriptName`/`getIframeName`/`getCurrentCharacterName`/`getCharData`、`/setvar`/`/addvar`/`/getvar`/`/echo` 本地斜杠执行、完整世界书读写 API（`getWorldbookNames`/`getCharWorldbookNames`/`getWorldbook`/`replaceWorldbook`/`updateWorldbookWith`/`createWorldbookEntries`/`deleteWorldbookEntries` 及 `Lorebook` 别名）与 `tavern:scriptError` 异常上报；
    - `mcp-server.ts` / `MvuZodRuntimeHost.tsx` / `TavernFrontendHost.tsx` / `FloorRenderer.tsx` / `App.tsx`：打通 `story_app_get_card_frontend` 世界书快照下发、`story_app_replace_worldbook_entries` 写回落盘、`GENERATION_ENDED`/`CHARACTER_MESSAGE_RENDERED`/`CHAT_CHANGED` 事件派发，并在状态页新增脚本异常折叠提示条。
  - **写手纯净瘦身与摘要防泄漏**：
    - `story-writer.md` 移除工程/工具禁用说教，精简为无 `tools:` 声明的纯净英文写作说明；`story-director.md`/`hook-pre-invocation.ts` 精简派单文案；`preset-parser.ts` 移除 `[Assistant Continuation Anchor]` 硬包装；
    - `memory-engine.ts`/`prompt-assembler.ts` 温和约定 `<memory_summary>` 写入 `story_commit_turn(narrative)` 内部，主聊仅留一行楼层索引。
  - **SillyTavern 官方精确队尾排序复刻**：
    - `lorebook-engine.ts` / `types.ts` 新增世界书 `role` / `extensions.role` 解析（`0=system, 1=user, 2=assistant`）；
    - `preset-parser.ts` 导出 `compareInChatDepthBlocks`（`depth` 降序 → 同深度 `user → assistant → system` 硬分组 → `order` 升序）并将 `CompiledPreset` 拆出 `depthBlocks` 与 `trailingPostBlocks`；
    - `prompt-assembler.ts` / `hook-session-start.ts` 将 `currentUserInput` 纳入 `assembleSessionStart` 精确落位：`Opening/History` → `Depth>=1` → `[Current Turn User Input]` → `Depth=0 (世界书+预设合并按 Role+Order 排)` → `Chat History 下方 Relative 预设块 (PHI/Prefill)` → `[Story Panel Delivery]`。
  - **性能优化 + EJS 通用补齐**：
    - `storage.ts` 增加 `mtimeMs + size` 内存缓存（实测 `listCards()` 77.88 ms → 1.89 ms，提速 41x）；`FloorRenderer.tsx`/`App.tsx` 限制历史楼层仅最新 10 楼（`depth < 10`）挂载沙箱 iframe；`sandbox-shim.ts` 正文美化启用 `liteProseMode` 跳过全量历史/开场白序列化；
    - `ejs-engine.ts` 接入真实 `lodash-es` 并补齐 ST-Prompt-Template `variables` 全局对象；`prompt-assembler.ts` 改为逐条世界书独立渲染 EJS，彻底杜绝单条报错连坐整块泄漏原始代码。
  - **ST 通用生态底座收口（YAML `[initvar]` + jQuery/正文美化沙箱 + 65 图床白名单）**：
    - `mvu-engine.ts` 引入 `js-yaml` 支持 YAML 格式 `[initvar]` 解析（避免 JSON 正则误吞内联 `{}`）；
    - `sandbox-shim.ts` / `FloorRenderer.tsx` / `App.tsx` 内置通用轻量级 `window.$`/`jQuery`、`errorCatched`、`tavern_events`、安全内存 `localStorage` 与隔离正文美化沙箱（`#chat > .mes > .mes_block > .mes_text`），自动兼容社区所有 `#chat .mes .mes_text` 排版/词条弹窗脚本；
    - `mcp-server.ts` 预置 65 个主流图床/字体/CDN 域名白名单 + 动态 `card.resourceOrigins` 兜底。
  - **ST V2/V3 世界书解析与槽位精确落位修复**：
    - `lorebook-engine.ts` / `types.ts` 完整解析 `entry.extensions` 中的 `prevent_recursion`、`exclude_recursion`、`delay_until_recursion`、`selectiveLogic`、`position`、`depth`、`scan_depth` 等字段，彻底根除多角色大卡世界书递归雪崩；
    - `prompt-assembler.ts` 将常驻蓝灯与动态触发绿灯统一按 ST `position`（`before_char` / `after_char` / `in_chat`）、`depth` 降序与 `insertion_order` 升序精确回填对应槽位并去掉 `[Lore: ...]` 外壳，完整保留作者配对嵌套块。
  - **v0.8.1 导演无回显路由 + 18 项全面捉虫修复 + MVU/状态栏通用兼容性升级**：
    - 导演无回显与防重：`story_app_stage_director_input` 仅写 `stagedSidePaneInput`，经 `hook-pre-invocation.ts` 校验 `rpModeActive` 后提升为 `pendingDirectorInput` 并叠加 `transcript.jsonl` 步号锁 + 暂存时间戳锁 + 提交冷却锁（含 OOC 与非导演模式去重、分叉 `peekPendingFork` 自动绑定）；
    - MVU & 预设 & 记忆：`mvu-engine.ts` 单遍按源码顺序执行 lodash 更新 + 防原型链污染 + 多段 `[InitVar]*` 合并；`macro-engine.ts`/`ejs-engine.ts` 补齐 `display_data`/`delta_data`；`preset-parser.ts` 修复未排入 `prompt_order` 条目误启用；`memory-engine.ts` 避免裸 `<summary>` 劫持 `<details><summary>`；`mcp-server.ts` 统一 `DEFAULT_SESSION_ID`、补扫外部激活世界书 `[initvar]`、返回载荷剥离楼层 `statData` 防撞 1 MiB 上限；
    - 前端与安全：`sandbox-shim.ts` 修复 `runRegisteredSchemas` 返回旧 `STAT`；`regex-engine.ts` 修复 `sanitizeStaticHtml` 脚本体残留与折叠标签内占位符转义；`App.tsx` 补齐中文输入法 `isComposing`、`sendingRef`、草稿恢复、弹窗失败不关窗、切卡防串台与三处 iframe `evt.source` 校验。
  - **`/rp` 快捷入口与单窗口零污染隔离**：技能重命名为 `/rp`（`plugin/skills/rp/SKILL.md`），`SessionRuntime.rpModeActive` 按 `conversationId` 隔离，普通编程窗口 100% 零注入，`/rp off` 随时退出。
  - **v0.8.0 记忆插件基础版 + 16 项高危审计修复**：独立「记忆」Tab + 滑动窗口逐楼小总结；修复导演写手隔离/防重、`</script>` 沙箱逃逸、XSS/正则/高度回环/载荷预算/并发写入等问题。
- **验证状态**：`npm run typecheck` & UI 严格 `tsc` 通过；`npm test` **27 套件 / 242 用例全绿（0 skipped）**；`npm run build`（`dist/ui/index.html` 1,524.66 kB / gzip 416.59 kB）& `npm run install:plugin` 通过。

## 2. 架构约束与关键契约
- **目录与分层红线**：
  - `src/core/` 零 AGY 宿主依赖；`src/agy/` 薄适配层；`src/ui/` 单文件打包（`vite-plugin-singlefile`），暖墨衬线书卷主题固定不随宿主覆盖。
- **核心契约**：
  - `mcp-server.ts`：对外仅暴露 **7 个** MCP 工具（6 个公开工具 + 1 个 `APP_ONLY_META` 统一网关 `story_app_call`），所有工具拼接前缀 `mcp_tavern-in-agy_tavern-in-agy_` 后严守 ≤ 64 字符；外链图床 CSP 挂在 `resources/read` 的 `contents[0]._meta.ui.csp.resourceDomains`，`connectDomains` 收敛为 `TRUSTED_CONNECT_DOMAINS`；`story_open_panel`/`story_commit_turn` 保持轻载荷遵守 1 MiB 轨迹限制；
  - `sandbox-shim.ts` + `MvuZodRuntimeHost.tsx`：前端沙箱使用真实 `zod4`、`lodash-es` 与 `js-yaml`（`window.YAML`），iframe 高度按 `body` 实际可见子元素底部计算以支持折叠缩高；每楼 `statData` 走前端内存缓存，严禁塞回 MCP `storyTurns` 载荷；
  - 严禁提及不存在的 `/agents` 命令；严禁提交私人角色卡/预设文件。
- **环境约束**：Windows PowerShell 5.1 不支持 `&&`（使用 `; if ($LASTEXITCODE -eq 0) { ... }`）。

## 3. 下一步计划（按优先级）
1. 记忆插件进阶路线（已记入 `DEVELOPMENT.md`）：Phase 2 分层滚动大总结（摘要森林）→ Phase 3 结构化记忆簿（人物关系/认知/实体/剧情线）→ Phase 4 外部独立 API / 旁路模型异步总结。
2. 按需实测导演与写手异构模型配对（`inherit` vs `pro`）。

## 4. 核心文件索引
- `DEVELOPMENT.md` & `README.md`：全量开发维护手册与公开安装说明
- `src/core/memory-engine.ts` / `mvu-engine.ts` / `card-parser.ts` / `preset-parser.ts` / `prompt-assembler.ts` / `story-log.ts`：核心记忆滑动窗口/MVU/EJS/多开场白/15 万预算引擎
- `src/agy/mcp-server.ts` & `src/agy/hook-*.ts`：MCP Server（动态 CSP、分片上传、脚本/开场白/记忆摘要工具）与 20 KB 分块钩子
- `src/ui/App.tsx` / `png-unpack.ts` / `FloorRenderer.tsx` / `sandbox-shim.ts` / `MvuZodRuntimeHost.tsx`：暖墨直聊阅读器、记忆管理页与 MVU Zod 沙箱宿主
- `plugin/agents/story-director.md` & `story-writer.md`：单窗口导演调度器与纯净写手子智能体
