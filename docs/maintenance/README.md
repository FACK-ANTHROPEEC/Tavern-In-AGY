# 维护日志

这里记录每次兼容修复所用的分支、对照源码、离线验证和宿主验收状态。表中提交号是当次核查的快照，可用于还原当时的代码。

## 仓库与分支

| 名称 | 用途 | 核查记录 |
| --- | --- | --- |
| `origin/main` | [上游仓库](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY) | `e3a2c22`，已合入 [#3 嵌套框尺寸更新](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/pull/3) 和 [#4 常驻助手与浮球](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/pull/4) |
| `fork/main` | [eriribot 的 fork](https://github.com/eriribot/Tavern-In-AGY) | `96451a2`，与上游分别跟踪 |
| `codex/local-development` | 本地集成和打包 | 本轮从已合并两项修复的 `63f2e42` 开始 |
| `codex/card-runtime-compat` | 正文卡片的 jQuery 和楼层变量兼容 | 基于 `63f2e42`，具体实现与验收见下方记录 |
| `codex/panel-input-responsiveness` | 面板尺寸与启动通知顺序 | 从 `da72264` 分出，修复提交 `dc061c1` |
| `codex/backup-before-upstream-20261201` | 合并上游前的本地检查点 | `275ec2b` |

## 修复记录

- [2026-12-01 · 正文状态栏、历史楼层变量与日历](2026-12-01-card-runtime.md)
- [2026-12-01 · AGY 实机上「浪潮·状态面板」无法关闭](2026-12-01-wave-panel-input.md)
- [2026-12-02 · 内嵌面板高度、启动时的楼层回退与鼠标验收](2026-12-02-panel-input.md)

后续记录沿用日期和主题命名，写明复现动作、修复前后结果、实现提交和安装版本。同一版本号存在多个本地构建时，用提交号和界面产物的 SHA-256 区分。
