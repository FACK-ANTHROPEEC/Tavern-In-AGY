# 托管 ST 扩展接入 AGY 工具链代跑生成 — 架构设计草案（暂未实现）

> **状态**：设计归档（暂不实现）。
> **当前默认方案**：托管 SillyTavern 扩展的对话副模型、向量化（`embeddings`）与重排（`rerank`）请求，统一通过用户自填的第三方外部模型 API（或本机 Ollama）经由 `story_app_proxy_chat_api` 转发，不消耗 AGY 额度、不占用主对话窗上下文。
> 本文档仅记录未来如需支持“无第三方 API 时，由 AGY 原生子智能体代跑低频文本生成类扩展请求”时的合规架构、数据流与防刷护栏设计。

---

## 1. 设计目标与边界红线

1. **100% 合规的 AGY 原生机制**：
   - 不抓包、不抽取 OAuth 凭据、不架设任何本地/远程 AGY 反代接口；
   - 严格沿用宿主原生对话与 `invoke_subagent` 工具链，仅在单机单用户主动游玩的侧边栏交互链路内运作。
2. **明确的能力边界**：
   - **仅支持文本生成类调用**：`SillyTavern.getContext().generateRaw(...)` 与 `generateQuietPrompt(...)`（以及从虚拟 `script.js` 导出的同名函数）；
   - **严禁用于 `embeddings`（向量化）与 `rerank`（重排）**：向量计算与重排模型必须继续走第三方外部 API 或本机 Ollama，不可交给聊天模型模拟；
   - **严禁突破 MCP 工具上限**：保持对外暴露 MCP 工具数量严格为 **7 个**，所有队列读写均通过内部 `registerAppAction` 或复用现有状态工具通道完成，不新增顶层 MCP 工具。
3. **默认关闭、显式授权**：
   - 即使未来实现，总开关 `config.allowExtensionAgentGeneration` 也必须默认为 `false`，并明确提示用户：开启后会消耗 AGY 额度、单次延迟约 5~15 秒，且会唤醒主对话窗派发轻量无状态子智能体。

---

## 2. 路由优先级与总体架构

当托管 ST 扩展调用 `generateRaw` 或 `generateQuietPrompt` 时，按以下优先级路由：

1. **优先外部第三方 API**：若调用参数包含扩展自填的 `custom_api` / `custom_url` / `reverse_proxy`，直接走现有的 `/api/backends/chat-completions/generate` → `story_app_proxy_chat_api` → `proxyChatApi`，不触发 AGY 工具链；
2. **按需回落 AGY 工具链（未来可选）**：仅当未提供外部 API、且 `config.allowExtensionAgentGeneration === true`、且通过所有防刷护栏校验时，才进入 AGY 异步任务队列。

```mermaid
flowchart TD
    Ext["托管 ST 扩展调用 generateRaw / generateQuietPrompt"] --> HasCustom{"是否填写了外部 API 地址?"}
    HasCustom -- 是 --> ExtProxy["现有外部 API 转发 (external-api-client.ts)"]
    HasCustom -- 否 --> Enabled{"allowExtensionAgentGeneration 已开启?"}
    Enabled -- 否 --> ErrDisabled["抛出清晰错误提示：请填写第三方 API"]
    Enabled -- 是 --> Guard{"防刷护栏校验\n(并发/频次/活动窗口/字节上限)"}
    Guard -- 拦截 --> Err429["立即返回 429 / 熔断错误"]
    Guard -- 通过 --> Enqueue["内部 Action 入队 (ext-llm-jobs.json)"]
    Enqueue --> Signal["侧边栏通过既有消息通道发送短触发指令"]
    Signal --> MainChat["AGY 主窗收到指令并派发无状态轻量子智能体"]
    MainChat --> Subagent["轻量子智能体读取 jobId 对应 Prompt 并生成纯文本"]
    Subagent --> WriteBack["通过既有状态工具回写 jobId 结果"]
    WriteBack --> Poll["侧边栏拿到回写结果，resolve 原 Promise"]
```

---

## 3. 任务队列与生命周期契约

### 3.1 队列持久化结构（`${PLUGIN_DATA}/ext-llm-jobs.json`）

```ts
export interface ExtensionAgentJob {
  jobId: string;                 // UUID
  extensionId?: string;          // 调用来源扩展标识（用于日志与按扩展熔断）
  createdAt: string;             // ISO 时间戳
  expiresAt: string;             // 超时截止（默认 120s）
  status: 'queued' | 'running' | 'completed' | 'failed' | 'expired';
  systemPrompt?: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
  resultText?: string;
  errorMessage?: string;
}
```

### 3.2 关键约束
- **只留最近 20 条记录**，过期（> 120s）或已完成超 10 分钟的任务自动清理，防止文件膨胀；
- **独立无状态子智能体**：不向主窗粘贴完整长 Prompt（避免污染剧情上下文），只传极短触发信令（如 `[扩展静默生成 #jobId]`），由子智能体自行拉取该 `jobId` 的输入并回写纯文本结果，用完即毁；
- **前端取消（`AbortSignal`）**：若扩展主动取消或关闭侧边栏，前端标记任务作废，避免滞后回写误用。

---

## 4. 防刷与风控护栏（核心必选）

为避免第三方 ST 扩展因解析失败无限重试、或后台定时器空转导致异常高频并发和额度流失，落地时必须硬编码以下 5 道护栏（不可在 UI 中关闭）：

| 护栏项 | 建议阈值 | 触发后的行为 |
| --- | --- | --- |
| **最大同时并发数** | `<= 2`（同一时刻仅允许最多 2 个 `queued`/`running` 任务） | 拒绝入队并返回 `429 Too Many Requests` |
| **滑动时间窗频次上限** | 每分钟 `<= 3` 次、每 10 分钟 `<= 12` 次 | 拒绝入队并返回 `429` + 剩余冷却秒数 |
| **同楼层预算上限** | 同一剧情楼层周期内 `<= 2` 次（新楼层提交后重置） | 防止单个扩展在同楼层反复刷请求 |
| **禁止无人值守定时空转** | 仅在用户主动点击/发消息或新楼层结算后的 **120 秒活动窗口**内放行 | 超过窗口无用户交互时拒绝后台静默调用 |
| **输入体积与单次超时** | 单次总 Prompt `<= 64 KB`，执行超时 `120s` | 超限直接拒收；超时自动标 `expired` 并释放并发槽 |

补充防护：
- **连续失败熔断**：同一扩展 5 分钟内连续失败 3 次时，自动暂停该扩展的 AGY 代跑权限 10 分钟，防止“解析失败 → 重试 → 再失败”死循环；
- **显著状态提示**：侧边栏顶部/状态栏明确显示“扩展正在借用 AGY 子智能体生成（1/2）”，让用户始终知情且可一键中止。

---

## 5. 未来落地时的分阶段改动清单（参考）

若后续决定启用该能力，按以下最小改动范围推进即可，且可随时通过单一配置开关完整回滚：

1. **核心队列模块**：新增 `src/core/ext-agent-jobs.ts`（队列 CRUD、TTL 清理、5 道防刷护栏与连续失败熔断器，附完整单测）；
2. **MCP 内部动作**：在 `src/agy/mcp-server.ts` 注册内部 `registerAppAction`（入队、查询状态、取消），并在既有状态读写工具上扩展 `extJobId` 字段（保持对外暴露 MCP 工具数为 7）；
3. **无状态工具子智能体**：在 `plugin/agents/` 下新增专用轻量执行代理（极简指令、无剧情记忆加载、生成完即退出），并同步设置 `excludeDefaultComponents: false`；
4. **前端路由接入**：在 `src/ui/App.tsx` 的 `SillyTavern.getContext().generateRaw` 中增加回落分支，并在「状态与设置 → 外部连接」新增默认关闭的独立开关与额度/延迟说明。
