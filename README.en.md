<div align="center">

<img src="./plugin/assets/logo.svg" alt="TavernInAGY Logo" width="76" height="76" />

# TavernInAGY

**A Local Interactive Fiction & Character-Card Roleplay Studio Built Natively for Google Antigravity**

[![Release](https://img.shields.io/github/v/release/FACK-ANTHROPEEC/Tavern-In-AGY?style=flat-square&color=8b5e3c)](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases)
[![License](https://img.shields.io/badge/License-Apache_2.0-5c7a67?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-4a6b82?style=flat-square)](https://nodejs.org/)
[![Antigravity](https://img.shields.io/badge/Antigravity-Native_Plugin-a36a43?style=flat-square)](#)

[简体中文](./README.md) | **English**

</div>

---

**TavernInAGY** is a local-first interactive fiction and character-card roleplay studio built 100% on Google Antigravity's official native plugin architecture (`MCP Apps` + `Local MCP Server` + `Lifecycle Hooks` + `Custom Agents` + `Skills`). It brings rich compatibility with SillyTavern character cards, multi-section presets, World Info / Lorebooks, regex pipelines, MVU variables, EJS templates, and interactive HTML/JS status cards into a warm serif side-pane reader—while keeping all your regular coding windows **100% untouched**.

> **UI Language Note**: The side-pane UI is currently in Simplified Chinese, while the engine natively supports English character cards, presets, World Info, and English roleplay sessions.

---

## ⚠️ Compliance & Disclaimer (Read Before Use)

Before using, modifying, or distributing this project, please read and follow these terms:

1. **100% Official Native Extension Surface (No Client Patching, No AGY Proxy, No Credential Extraction)**
   - Built strictly on Antigravity's documented plugin surfaces (`plugin.json`, `mcp_config.json`, `hooks.json`, SEP-1865 MCP Apps `ui://`, Custom Agents, and Skills).
   - Contains **no** reverse engineering, memory injection, traffic interception, AGY API reverse proxying, OAuth/Cookie/Token extraction, binary patching, or undocumented private API calls. Any optional external auxiliary-model API or IM bridge configured by the user is completely independent of Antigravity credentials.
2. **Strictly Non-Relay / Non-Harness**
   - This project is **not** a relay, wrapper, or compute harness for external third-party coding agents or automation scripts.
   - It uses **no** unattended auto-continuation loops, background farming, concurrency bursts, or GUI click automation. Story turns are initiated directly by the user (or by the user's own bound IM chat when optionally enabled); auxiliary memory/archive routines run only alongside active story turns when explicitly enabled.
3. **No Built-In Content or Safety Bypass**
   - This is purely a **local interactive fiction reader, character card parser, lorebook retriever, state tracker, and multi-save manager**.
   - This repository ships **no bundled character cards, presets, or lorebooks**, and does **not** provide, endorse, or facilitate any safety bypass, jailbreak, or system-instruction override.
4. **User Responsibility & Terms of Service**
   - Users are solely responsible for ensuring that all locally imported cards, presets, and lorebooks comply with applicable laws and **Google Antigravity's Terms of Service**.
   - Provided "AS-IS" under Apache-2.0. The authors assume no liability for any account restrictions or losses resulting from third-party prompts, prohibited content, or abusive usage.

---

## ✨ Highlights at a Glance

| Area | Capabilities |
| :--- | :--- |
| **Warm Ink Side-Pane Reader** | Dedicated MCP App serif reader; minimal 1-line turn index in main chat; adjustable zoom (80%–130%), font size, line height, content width, and multi-persona switching |
| **Single-Window Director Engine** | `/rp` scopes RP strictly to the active window; defaults to **zero-tool plain-text generation** + **cross-turn writer lease reuse** (one-click switch back to fresh per-turn rebuilds), with cross-window takeover & stall recovery |
| **Deep SillyTavern Compatibility** | PNG (V2/V3) & JSON character cards (including **in-place non-destructive updates**), multi-section presets, external/embedded World Info, 3-tier regex, QuickJS WASM EJS, MVU (+ Zod), JS-Slash-Runner / `TavernHelper` runtime APIs, and CSP-safe `iframe` sandboxing |
| **Layered Long-Term Memory (Optional)** | **Independently toggleable** sliding-window turn summaries & per-save structured TableDB, plus optional RUBY v3 periodic profile analyzer, plot director, and external OpenAI-compatible auxiliary models |
| **Multi-Save & Cross-Device (Optional)** | Non-destructive branching saves per card, SillyTavern JSONL chat import, **Mobile Companion PWA (QR E2E encrypted reader + optional Cloudflare Quick Tunnel HTTPS)**, and optional bidirectional IM bridges (Telegram, Feishu/Lark, Discord, Matrix) |

---

### 📖 1. Warm Ink Side-Pane Reader (MCP App)
- **Clean Main Chat, Immersive Reader**: The main Antigravity chat only shows a compact 1-line floor index, while prose, collapsible reasoning blocks, status panels, and interactive card widgets render inside the side pane.
- **Customizable Typography**: Freely adjust **page zoom (80%–130%)**, **font size**, **line height**, and **centered book column width**.
- **Full Turn Controls & Write Guards**: Send messages directly from the reader, edit floors, regenerate/rollback turns, or switch saves and cards. Destructive state actions are safely locked while a turn is generating.
- **Reader shortcuts**: In a writable chat with an empty composer, ← / → cycle through openings or browse replies to the latest prompt. Press → on the last reply to request one more immediately. The original replay button still lets you edit the prompt before resending.
- **User Personas**: Create, edit, and switch multiple player personas (`{{user}}` / `{{persona}}`) shared across your card library; changes take effect from the next turn without rewriting history.

### 🎬 2. Single-Window Director & Writer Scheduling
- **Zero Pollution Across Windows**: Type **`/rp`** in any chat window to open the reader and bind *only that window* to Director Mode. Type **`/rp off`** anytime to leave RP mode. All other coding and research windows stay 100% clean.
- **Zero-Tool Plain-Text Output (Default)**: Under `plain_text_stop_hook`, the writer focuses purely on prose while the Stop hook handles turn commit, variable updates, and memory persistence automatically (classic `mcp_tool` mode remains available).
- **Optional writer model selection**. Enter the display name and thinking level shown in the host picker. The standard and enhanced writers request that model on their next fresh dispatch. Check which model was assigned, since availability depends on the client, account, and main conversation. The built-in `self` writer follows the main window.
- **Optional single MCP submission**. Select `mcp_once` in the runtime delivery settings. The standard writer saves with `story_commit_turn`. After verifying the input, writer, and saved floor, the plugin passes the floor number and any pending analysis marker to the director. The host may ask you to approve the tool. Unverified saves, enhanced writers, and `self` use normal MCP confirmation. Switching into or out of this mode starts a fresh standard writer.
  - Simple dispatches use shorter instructions. The director skips one idle call only when the current transcript confirms a successful handoff. When replacing a writer, the same dispatch must confirm both retirement and creation. After the save, the director still receives the writer notification and replies with the floor number. Plot planning, pending background work and incomplete transcripts keep normal waiting behavior.
- **Cross-Turn Writer Reuse (Default, Toggleable)**: Reuse an active writer subagent across turns for better context efficiency and lower overhead, backed by cross-window `/rp` takeover, content-fingerprint retirement, and stalled-turn self-healing—or toggle back to fresh per-turn context assembly in one click.
- **Flexible Subagent Modes**: Runs the clean `story-writer` subagent by default, with optional switches to enhanced variants or built-in `self`.

### 🃏 3. Deep SillyTavern & Interactive Card Compatibility
- **Card Library & In-Place Card Updates**:
  - Import standard **PNG (V2/V3 metadata)** and **JSON** character cards with pagination (20/page), name/tag search, and persistent ☆ favorites.
  - **Update cards in-place**: refresh cover art, character fields, embedded World Info, regex rules, and helper scripts while **preserving all existing save slots and favorites**.
- **Presets, World Info & 3-Tier Regex**:
  - Supports multi-section presets, external and character-embedded World Info (primary/secondary keys, regex triggers, recursive scanning, cooldowns), and **Author's Note**.
  - Runs Global, Preset, and Character-scoped regex rules separately for display rendering vs. prompt assembly.
- **Variables, Templates & Helper Scripts**:
  - Powered by a **QuickJS WASM sandboxed EJS engine**, nested macros, and **MVU variable trees** (`[initvar]` + RFC 6902 JSON Patch + Zod runtime support).
  - Compatible with popular **JS-Slash-Runner (`TavernHelper`)** APIs—including variable/message manipulation, regex/World Info/preset script APIs, and event bridges.
  - Interactive `<style>` / `<script>` cards are automatically isolated inside CSP-hardened auto-sizing `iframe` sandboxes; unmatched custom tags collapse neatly without cluttering prose.
- **Clean Prompt Assembly**:
  - Aligns chat history depth with SillyTavern conventions and strips stale choice blocks and initialization tags from prompt copies only (never mutating stored JSONL or reader display);
  - Highlights the latest player turn clearly and cleanly resolves bare numeric option picks in prompts without polluting saved history.

### 🧠 4. Layered Memory, Plot Director & Auxiliary Models (Optional, Off by Default)
- **Two Independent Memory Layers**:
  - **Sliding-Window Turn Summaries** and **TableDB Structured Memory** are completely decoupled and can be toggled independently or combined.
  - **Reuse existing chapter summaries** is off by default. Enable it with sliding-window memory before importing a JSONL file with BaiBai Book summaries. To pair an existing save, select the matching file in the save menu. Pairing leaves the story untouched. Export includes valid chapters while the option is enabled.
  - When rebuilding context, the plugin keeps recent prose and eight recent turn summaries. Older turns can use shorter verified chapters. Editing, switching replies, or hiding turns invalidates the affected chapters. Reuse makes no model requests. BaiBai Book still uses its configured channel to fill gaps or merge summaries.
  - Some custom editions also offer a preset-summary preference. With this preference, summary-only mode, and automatic summaries enabled for the current character, normal sends supply existing turn summaries to empty extension entries. Existing entries and manual edits are preserved. Official 1.3.7 lacks this preference.
  - Table data, row locks, and snapshots are isolated per save slot; importing a template never wipes existing saves without explicit confirmation.
- **Periodic Archive & Plot Director**:
  - Optional RUBY v3–compatible periodic profile analyzer to synthesize evolving lorebook dossiers;
  - Optional Plot Director maintaining long-, mid-, and short-term arc ledgers.
- **External Auxiliary Model API (OpenAI-Compatible)**:
  - Offload background summarization, TableDB extraction, periodic analysis, and plot planning to any OpenAI-compatible lightweight model—completely separate from your Antigravity session quota and credentials.

### 💾 5. Branching Saves, Mobile Companion PWA & Optional IM Bridges
- **Non-Destructive Multi-Saves**: Maintain unlimited independent playthroughs per character card (`+ New Save`) and import standard SillyTavern JSONL chat logs.
- **Mobile Companion Reader (PWA, Optional, Off by Default)**:
  - Toggle on under **State & Settings → External Connections**, scan the QR code or enter the 8-digit pairing code to read and continue stories from your phone with a dedicated compact mobile layout (single-row header, slide-down menu drawer, collapsible composer toolbar).
  - All payloads and SSE updates are protected with **ChaCha20-Poly1305 end-to-end encryption** (the pairing code stays inside the URL `#fragment`), with an optional one-click **Cloudflare Quick Tunnel HTTPS** mode that requires no firewall setup. Turns relay serially through your active desktop side pane with zero Antigravity credential access.
- **Bidirectional IM Bridge (Optional, Off by Default)**: Connect **Telegram, Feishu (Lark), Discord, or Matrix** when desired; zero external connections are made when disabled.

---

## 🚀 Quick Start

### Prerequisites

- **Google Antigravity** (latest)
- **Node.js 20+** (the installer/uninstaller uses system `node` first and automatically falls back to Antigravity's bundled `agy-node`)

### Option 1: Antigravity Agent Auto-Install

Paste the following prompt into any Antigravity chat window to download, install, and verify automatically (works for both fresh installs and updates):

```text
Install (or update) the Antigravity plugin TavernInAGY for me:
1. Download the latest tavern-in-agy-v*.zip from https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases (do not download the Source code archive) and extract it to a temporary directory.
2. Run the installer from the extracted directory:
   - Windows: powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   - macOS / Linux: sh ./install.sh
3. Do not modify or delete ~/.gemini/antigravity/plugin_data/tavern-in-agy, and do not force-quit Antigravity.
4. Verify that the version in ~/.gemini/config/plugins/tavern-in-agy/plugin.json matches .tavern-install.json, then let me know to restart Antigravity.
```

See [docs/INSTALL_AGENT.md](./docs/INSTALL_AGENT.md) for automation flags (`--json`, offline `.bundle.gz`) and troubleshooting.

### Option 2: Manual Prebuilt Release Install

Zero compilation and zero `node_modules` inside the plugin directory:

1. Download **`tavern-in-agy-v<version>.zip`** from [Releases](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases) and extract it into a temporary folder.
2. Run the installer from the extracted folder:

```powershell
# Windows (PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

```bash
# macOS / Linux
sh ./install.sh
```

> [!IMPORTANT]
> Download the prebuilt **`tavern-in-agy-v*.zip`** archive—**not** GitHub's auto-generated `Source code` archive, and never copy the source `plugin/` directory alone (it does not include compiled `dist/` files).

### Option 3: Build from Source (Developers)

```bash
git clone https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY.git
cd Tavern-In-AGY
npm install
npm run install:plugin
```

`npm run install:plugin` builds the same self-contained bundle as GitHub Releases and installs it atomically (no separate `npm run build` required, and no `node_modules` symlinks created).

### Directories & Data Safety

| Directory | Path | Behavior |
| :--- | :--- | :--- |
| **Plugin Dir** | `~/.gemini/config/plugins/tavern-in-agy` | Self-contained runtime; atomic swap with SHA-256 verification, automatic backup, and rollback on failure; auto-discovered by Antigravity |
| **Data Dir** | `~/.gemini/antigravity/plugin_data/tavern-in-agy` | Stores cards, saves, presets, World Info, personas, and settings; never overwritten on updates, and legacy in-dir `data/` migrates automatically |

### First Run

1. **Restart Antigravity** after installation.
2. Open any new chat window and send **`/rp`** to open the side-pane reader bound strictly to that window.
3. Import and activate your Character Card, Preset, and World Info in the side pane, then start chatting.
4. Send **`/rp off`** anytime to leave RP mode for that window.

---

### Windows panel fullscreen (experimental)

**Restart the TavernInAGY MCP server after updating the plugin.** In Antigravity, open Plugins → Installed → TavernInAGY → MCP, then choose More actions → Restart next to `tavern-in-agy`. Refreshing the panel alone leaves the old server running and can cause `Unknown app action: story_app_toggle_fullscreen`.

In the desktop plugin, choose **Status & Settings → Appearance & Reading → Panel Fullscreen**. Use the toggle button or select a shortcut (off by default). Shortcuts work outside text fields in the reader unless intercepted by the host. Press Esc or switch windows to exit.

On demand, Windows PowerShell 5.1 and UI Automation resize, clip and temporarily pin the foreground Antigravity window to fit its display. Split view hides the floating host composer. The plugin attempts to restore the previous layout on exit. If fitting fails, restore the panel and widen it before retrying. Companion Web cannot invoke this action.

## 🔄 Updating & Uninstalling

### Update

- **In-plugin update**: Open **Status & Settings → 🔄 About & Updates** in the side pane to check for a newer release. Clicking **Update** downloads, verifies, and installs it in the background; restart Antigravity afterwards. If a story turn or background job is still running, the plugin only downloads and waits — click **Install** once the work finishes. Nothing is ever downloaded or installed without your click.
- **Agent auto-update**: Re-send the Option 1 prompt in Antigravity to upgrade in place.
- **Release users**: Download the newer `tavern-in-agy-v*.zip`, extract it, and run `install.ps1` / `install.sh` again.
- **Source users**: Run `npm run update` (`git pull && npm install && npm run install:plugin`).

Updates replace only program files and clean up stale artifacts while **preserving all cards, saves, and settings**. Restart Antigravity to load the new version.

The in-plugin updater only talks to GitHub (`api.github.com` and the `github.com/{owner}/{repo}` release pages and assets). It carries no tokens and sends no user data; when a system proxy is configured it goes through it and falls back to a direct connection if the proxy is unavailable. You can switch between the **Stable / Beta** channel or turn off automatic checks (manual **Check for updates** still works) on the same page.

### Uninstall

Uninstalling cleanly deregisters the plugin, sidecar, and plugin-owned hooks and removes the program directory. **User data is preserved by default**; pass `--purge-data` only if you want to permanently delete cards and saves as well.

**Windows (PowerShell):**
```powershell
# From the extracted package folder (keeps user data)
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1
# Also permanently delete cards and saves
powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -- --purge-data

# Or invoke directly from the installed directory if the ZIP was removed
node "$HOME\.gemini\config\plugins\tavern-in-agy\scripts\uninstall.mjs"
```

**macOS / Linux:**
```bash
# From the extracted package folder (keeps user data)
sh ./uninstall.sh
# Also permanently delete cards and saves
sh ./uninstall.sh --purge-data

# Or invoke directly from the installed directory if the ZIP was removed
node ~/.gemini/config/plugins/tavern-in-agy/scripts/uninstall.mjs
```

> Source checkouts also support `npm run uninstall:plugin` (add `-- --purge-data` to purge data). See [docs/INSTALL_AGENT.md](./docs/INSTALL_AGENT.md) for advanced flags (`.bundle.gz`, `--json`, `--home`) and troubleshooting.

---

## 🧪 Development & Testing

For AI-assisted changes, have your coding assistant read the [contributor guide](./AGENTS.md) first. It maps features to entry points, state ownership and regression tests.

```bash
npm run typecheck   # Type-check the backend and sidebar
npm test            # Run full Vitest suite
npm run build       # Build backend TypeScript + single-file UI bundle
npm run install:plugin
```

Additional documentation (currently in Chinese):
- [Install / Update / Uninstall Guide (with Agent prompt)](./docs/INSTALL_AGENT.md)
- [Development Guide](./DEVELOPMENT.md)
- [Architecture and extension points](./ARCHITECTURE.md)
- [Original design](./docs/DESIGN.md)
- [Progress Snapshot](./PROGRESS.md)

---

## 🙏 Credits & Ecosystem Compatibility

TavernInAGY's core engine is an independent clean-room implementation compatible with open community data formats and conventions. Thanks to:

- **SillyTavern**
- **MagVarUpdate (MVU)**
- **ST-Prompt-Template (EJS)**
- **JS-Slash-Runner**
- **[Xuanhuang Database (shujuku)](https://github.com/AlbusKen/shujuku)** — Structured table memory design reference
- **[RUBY](https://github.com/xm212617-code/RUBY)** — Periodic dossier analysis & plot director design reference
- **Model Context Protocol (MCP / MCP Apps)**

---

## 📄 License & Trademarks

Licensed under the [Apache License 2.0](./LICENSE).

This project is an independent clean-room implementation compatible with publicly documented character card, preset, JSON Patch, and template formats. It contains no third-party source code and is not affiliated with or endorsed by Google Antigravity or any third-party community project. All third-party names and trademarks belong to their respective owners.
