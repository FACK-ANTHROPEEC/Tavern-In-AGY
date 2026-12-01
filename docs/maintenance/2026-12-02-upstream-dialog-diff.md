# 2026-12-02 · 用干净上游复核浪潮面板的关闭问题

维护者在安装 `dc061c1` 的机器上再次遇到 × 无法关闭。全高弹窗的实机验收仍未通过。上一轮修复覆盖了内嵌高度和楼层数据到达顺序。[上一次验收记录](2026-12-02-panel-input.md)

## 分支与比较范围

| 用途 | 分支或提交 |
| --- | --- |
| 官方上游的干净基线 | `codex/upstream-main-dialog-baseline`，从本次拉取的 `origin/main` 新建，指向 `56a1207` |
| 已安装程序对应的本地代码 | `codex/local-development` 在本次审查开始时为 `aee70f7`，最后一次程序修改为 `dc061c1` |
| 共同祖先 | `e3a2c22` |

本地相对共同祖先修改 42 个文件，增加 4,686 行，删除 615 行。上游自己的两项改动涉及跨存档的 MVU 回退签名、正则对多段思维链及行内代码和 CSS 的处理。上游这批变更涉及两个程序文件和两个测试文件。[上游 #5](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/pull/5) · [上游 #6](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/pull/6)

```sh
git diff --stat e3a2c22 aee70f7
git diff e3a2c22 aee70f7 -- src/ui/sandbox-shim.ts src/ui/App.tsx src/ui/world-info.ts src/agy/mcp-server.ts
git diff --stat e3a2c22 56a1207
```

## 同一份大凉卡、浪潮预设和两层正文

在离线 Chromium `152.0.7977.8` 中加载打包的 UI，以同一套嵌套 iframe、CSP 和本地 MCP 客户端交换真实工具结果。每次启动使用新的存档副本。模型请求未执行。用鼠标检查 `dialog[open]`、关闭按钮中心命中的元素、点击后弹窗是否消失，以及正文标签能否操作。

| UI | MCP 后端 | 加载浪潮预设后的结果 |
| --- | --- | --- |
| 上游 `56a1207` | 上游 | 正文出现。「我即浪潮」报 `Unexpected token '<'`，「变量结构.js」报 `Unexpected token 'export'`。页面中有 0 个打开的浪潮面板 |
| 上游 `56a1207` | 本地 | 同样两个语法错误，浪潮面板数为 0 |
| 本地 `dc061c1` | 上游 | 出现 1 个浪潮面板，展开诊断、鼠标关闭、切回正文均通过。这组仅比较面板输入 |
| 本地 `dc061c1` | 本地 | 出现 1 个浪潮面板，鼠标命中 ×，面板数从 1 降到 0，正文可操作 |

换用最小助手脚本，在父文档创建原生 `dialog`，鼠标关闭与随后切页在纯上游和纯本地都通过。上一版 `02bb228` 的真实备份也能在离线全高窗口中关闭浪潮面板。在当前本地版上另测了助手运行时重载、强制启用 Chromium 无障碍支持和滚轮输入。启用卡片自带的「大凉前端」停靠模式时，浪潮 × 也能关，此时酒馆原生状态标签仍被卡片前端遮挡。

## 三处代码差异

1. **上游把运行时代码插入了预设脚本文本。** 上游在整段 HTML 里寻找第一个 `<head>`。从实际 iframe 的 `srcdoc` 取样，插入位置位于「我即浪潮」脚本内部。本地 `275ec2b` 起只在文档开头识别 `<head>`，并处理助手模块里的顶层 `export`。实测本地的运行时位于脚本之前，预设可以启动。直接回退这部分会同时失去可用的助手脚本。[本地沙箱构建代码](../../src/ui/sandbox-shim.ts)
2. **浪潮自动弹窗的原因是上下文缺少工具注册能力。** 本地 `App.tsx` 提供了 `SillyTavern.getContext()` 和 `chatCompletionSettings`。预设寻找上下文时还要求 `registerFunctionTool`，失败就打开诊断面板。F 盘 SillyTavern 的 `public/scripts/st-context.js` 导出了 `registerFunctionTool`、`unregisterFunctionTool`、`canPerformToolCalls` 和 `ToolManager`。预设的 × 另行监听 `click`，随后调用原生 `dialog.close()`。这两条路径可独立观察。[本地上下文](../../src/ui/App.tsx)
3. **世界书分页会反复处理整本书。** `275ec2b` 添加了两种格式和分页读取。本例启动各读取 22 页原生格式、23 页助手格式。后端每页都重新转换整本书、序列化并计算 SHA-256，最后截取最多 96 Ki 个 UTF-16 码元。人为延长每页等待时间后，在第 2 次请求发出时点击，到第 5 次请求时弹窗已经关闭，分页仍在继续。重复计算是可复现的性能开销，单凭这批调用数不能解释实机冻结。[分页客户端](../../src/ui/world-info.ts) · [分页服务端](../../src/agy/mcp-server.ts)

## 验收与定位边界

纯上游生产构建通过，101 项测试通过。本地 165 项测试通过。当前安装 UI 的 SHA-256 与本地 `dc061c1` 发行包一致。离线对照没有记录到实机上 × 失效的事件。最有区分度的下一份证据是同一次实机点击时，酒馆文档是否收到 `pointerdown` 和 `click`、事件循环能否按时响应，以及是否触发 `close`。宿主最终验收仍以在同一个 AGY 面板展开诊断、用鼠标关闭、再操作正文为准。
