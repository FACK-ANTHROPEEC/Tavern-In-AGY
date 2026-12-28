import { z } from 'zod';
import { resolveMemoryPluginConfig } from '../../core/memory-engine.js';
import { buildPromptPaddingBlock, resolvePromptPaddingConfig } from '../../core/prompt-padding.js';
import {
  applyRewriteText,
  compileRewritePlan,
  createDeterministicRewriteRng,
  normalizeRewriteDocument,
  summarizeRewriteDocument,
} from '../../core/rewrite-engine.js';
import { clearPlotHandoff, clearTurnHandoff } from '../../core/story-turn-handoff.js';
import {
  MAX_LOREBOOK_BUDGET_FLOOR, READING_WIDTH_PERCENTAGES,
  createDefaultState,
  resolveDirectorWriterModel,
  type TavernConfig,
} from '../../core/types.js';
import { changeUserPersona, personaRevision, readUserPersonas } from '../../core/user-personas.js';
import { clearAllLeases } from '../../core/writer-lease.js';
import { DEFAULT_SESSION_ID, getActiveStoryKey, type ActionContext } from './context.js';
import { APP_ONLY_META } from './registry.js';
import { assertJsonTextByteLimit, type ConsumeUpload } from './uploads.js';

type Dependencies = Pick<
  ActionContext,
  'registerAppAction' | 'storage' | 'storyLog' | 'getHeavySubsystems' | 'buildBootstrapPayload' | 'syncSessionToStoryKey' | 'ensureEjsReadyForActiveOpening'
>;

// 保存设置时保留既有配置和旧存档兼容。新增字段需同时核对核心默认值、这里的 schema 和 UI。
export function registerSettingsActions(deps: Dependencies, consumeUploadPayload: ConsumeUpload) {
  const {
    registerAppAction,
    storage,
    storyLog,
    getHeavySubsystems,
    buildBootstrapPayload,
    syncSessionToStoryKey,
    ensureEjsReadyForActiveOpening,
  } = deps;

  registerAppAction(
    'story_app_update_config',
    {
      title: 'Update Tavern Config',
      description: 'Update active card, preset, lorebooks, user persona, or injection settings.',
      inputSchema: {
        enabled: z.boolean().optional(),
        allowExternalApiProxy: z.boolean().optional(),
        allowHostDomHelperMount: z.boolean().optional(),
        updateChannel: z.enum(['stable', 'beta']).optional(),
        autoCheckUpdates: z.boolean().optional(),
        userName: z.string().optional(),
        userPersona: z.string().optional(),
        activeCardId: z.string().nullable().optional(),
        activePresetId: z.string().nullable().optional(),
        activeLorebookIds: z.array(z.string()).optional(),
        cooldownTurns: z.number().optional(),
        lorebookBudgetFloor: z.number().int().min(0).max(MAX_LOREBOOK_BUDGET_FLOOR).optional(),
        postHistoryRefreshInterval: z.number().optional(),
        enablePostHistoryInjection: z.boolean().optional(),
        statelessPerTurn: z.boolean().optional(),
        directorMode: z.boolean().optional(),
        directorSubagentType: z.enum(['self', 'story-writer', 'story-writer-enhanced']).optional(),
        writerCommitMode: z.enum(['mcp_tool', 'plain_text_stop_hook']).optional(),
        writerModel: z.enum(['flash', 'flash_lite', 'pro', 'inherit']).optional(),
        writerLeaseMaxTurns: z.number().int().min(0).max(200).optional(),
        writerLeaseMaxContextTokens: z.number().int().min(0).max(1_000_000).optional(),
        plannerLeaseMaxTurns: z.number().int().min(0).max(200).optional(),
        plannerLeaseMaxContextTokens: z.number().int().min(0).max(1_000_000).optional(),
        enhancedSubagentAcknowledged: z.boolean().optional(),
        uiScale: z.number().min(80).max(130).optional(),
        uiTheme: z.enum(['classic', 'day', 'agy']).optional(),
        proseFontSize: z.number().min(12).max(22).optional(),
        proseLineHeight: z.number().min(1.4).max(2.2).optional(),
        maxReadingWidth: z.union([z.enum(READING_WIDTH_PERCENTAGES), z.number().min(0).max(1400)]).optional(),
        panelFullscreenShortcut: z.string().max(64).optional(),
        enableRegexBeautify: z.boolean().optional(),
        unknownTagMode: z.enum(['fold', 'keep', 'hide']).optional(),
        authorsNote: z.string().optional(),
        authorsNoteEnabled: z.boolean().optional(),
        visibleFloorLimit: z.number().int().min(2).max(200).optional(),
        memoryPlugin: z
          .object({
            enabled: z.boolean().optional(),
            usePresetSummary: z.boolean().optional(),
            recentFullFloors: z.number().int().min(1).max(200).optional(),
            summaryLengthHint: z.number().int().min(50).max(800).optional(),
            customPrompt: z.string().optional(),
            summaryDisplayMode: z.enum(['fold', 'hide']).optional(),
          })
          .optional(),
        sensitiveWordFilter: z
          .object({
            enabled: z.boolean().optional(),
            useBuiltInWords: z.boolean().optional(),
            customWordsText: z.string().max(200_000).optional(),
            excludeWordsText: z.string().max(100_000).optional(),
            injectHint: z.boolean().optional(),
          })
          .optional(),
        promptPadding: z
          .object({
            enabled: z.boolean().optional(),
            mode: z.enum(['random', 'fixed']).optional(),
            fixedEntryId: z.string().max(120).optional(),
            useBuiltInPool: z.boolean().optional(),
            customCorpusText: z.string().max(500_000).optional(),
            customIgnoreInstruction: z.string().max(2_000).optional(),
          })
          .optional(),
        rewriteEngine: z
          .object({
            enabled: z.boolean().optional(),
            activePreset: z.string().max(200).optional(),
            applyOnCommit: z.boolean().optional(),
            applyOnDisplay: z.boolean().optional(),
            skipUserMessages: z.boolean().optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (patch) => {
      const prev = storage.getConfig();
      const mergedPatch: Partial<TavernConfig> = { ...patch } as Partial<TavernConfig>;
      if (patch.memoryPlugin) {
        mergedPatch.memoryPlugin = resolveMemoryPluginConfig({
          ...prev.memoryPlugin,
          ...patch.memoryPlugin,
        });
      }
      if (patch.sensitiveWordFilter) {
        mergedPatch.sensitiveWordFilter = getHeavySubsystems().bopomofoFilter.resolveSensitiveWordFilterConfig({
          ...prev.sensitiveWordFilter,
          ...patch.sensitiveWordFilter,
        });
      }
      if (patch.promptPadding) {
        mergedPatch.promptPadding = resolvePromptPaddingConfig({
          ...prev.promptPadding,
          ...patch.promptPadding,
        });
      }
      if (patch.rewriteEngine) {
        mergedPatch.rewriteEngine = {
          enabled: prev.rewriteEngine?.enabled ?? false,
          applyOnCommit: prev.rewriteEngine?.applyOnCommit ?? true,
          applyOnDisplay: prev.rewriteEngine?.applyOnDisplay ?? false,
          skipUserMessages: prev.rewriteEngine?.skipUserMessages ?? true,
          ...prev.rewriteEngine,
          ...patch.rewriteEngine,
        };
      }
      if (patch.writerModel !== undefined) {
        mergedPatch.writerModel = resolveDirectorWriterModel(patch.writerModel);
      }
      if (patch.panelFullscreenShortcut !== undefined) {
        mergedPatch.panelFullscreenShortcut = patch.panelFullscreenShortcut.trim();
      }
      const next = storage.saveConfig(mergedPatch);
      if ((patch.enabled === false && prev.enabled) ||
          (patch.directorMode !== undefined && patch.directorMode !== prev.directorMode)) {
        const session = storage.getSession(DEFAULT_SESSION_ID);
        clearTurnHandoff(session);
        storage.saveSession(session);
      }
      if (patch.directorMode === false) {
        const shared = storage.getSession(DEFAULT_SESSION_ID);
        clearPlotHandoff(shared);
        clearAllLeases(shared);
        storage.saveSession(shared);
      }
      // When switching active card, restore active chat slot's statData or card [initvar]
      if (patch.activeCardId !== undefined && patch.activeCardId !== prev.activeCardId) {
        if (patch.activeCardId) {
          syncSessionToStoryKey(next, getActiveStoryKey(next));
        } else {
          const session = storage.getSession(DEFAULT_SESSION_ID);
          session.statData = {};
          session.state = createDefaultState();
          session.latestOptions = [];
          session.storyContextEpoch = (session.storyContextEpoch ?? 0) + 1;
          clearTurnHandoff(session);
          storage.saveSession(session);
        }
      }
      await ensureEjsReadyForActiveOpening();
      return {
        content: [{ type: 'text', text: 'config updated' }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_preview_sensitive_filter',
    {
      title: 'Preview Sensitive Word Bopomofo Filter',
      description: 'Preview how text is converted to Taiwan Bopomofo using the current or draft filter config.',
      inputSchema: {
        text: z.string().max(20_000),
        config: z
          .object({
            enabled: z.boolean().optional(),
            useBuiltInWords: z.boolean().optional(),
            customWordsText: z.string().max(200_000).optional(),
            excludeWordsText: z.string().max(100_000).optional(),
            injectHint: z.boolean().optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ text, config: draftConfig }) => {
      const current = getHeavySubsystems().bopomofoFilter.resolveSensitiveWordFilterConfig(storage.getConfig().sensitiveWordFilter);
      const effective = getHeavySubsystems().bopomofoFilter.resolveSensitiveWordFilterConfig({
        ...current,
        ...draftConfig,
      });
      const result = getHeavySubsystems().bopomofoFilter.filterSensitiveWordsToBopomofo(text, effective, { forceEnable: true });
      return {
        content: [{ type: 'text', text: result.text }],
        structuredContent: {
          filteredText: result.text,
          hitCount: result.hitCount,
          matchedWords: result.matchedWords,
          activeWordCount: result.activeWordCount,
          builtInCount: getHeavySubsystems().bopomofoFilter.BUILTIN_SENSITIVE_WORDS.length,
        },
      };
    },
  );

  registerAppAction(
    'story_app_preview_prompt_padding',
    {
      title: 'Preview Random Prompt Prefix Padding',
      description: 'Randomly draws one entry from the active calibration corpus pool and returns the wrapped block.',
      inputSchema: {
        config: z
          .object({
            enabled: z.boolean().optional(),
            mode: z.enum(['random', 'fixed']).optional(),
            fixedEntryId: z.string().max(120).optional(),
            useBuiltInPool: z.boolean().optional(),
            customCorpusText: z.string().max(500_000).optional(),
            customIgnoreInstruction: z.string().max(2_000).optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ config: draftConfig }) => {
      const current = resolvePromptPaddingConfig(storage.getConfig().promptPadding);
      const effective = resolvePromptPaddingConfig({
        ...current,
        ...draftConfig,
      });
      const res = buildPromptPaddingBlock(effective, { forceEnable: true });
      return {
        content: [{ type: 'text', text: res.block }],
        structuredContent: {
          block: res.block,
          title: res.entry?.title ?? '',
          charLength: res.entry?.content.length ?? 0,
          poolSize: res.poolSize,
          builtInCount: res.builtInCount,
        },
      };
    },
  );

  registerAppAction(
    'story_app_user_personas',
    {
      title: 'Manage Player Personas',
      inputSchema: {
        revision: z.string().optional(),
        change: z.discriminatedUnion('type', [
          z.object({ type: z.literal('create'), name: z.string(), description: z.string() }),
          z.object({ type: z.literal('edit'), id: z.string(), name: z.string(), description: z.string() }),
          z.object({ type: z.literal('activate'), id: z.string() }),
          z.object({ type: z.literal('delete'), id: z.string() }),
        ]).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ change, revision }) => {
      const current = storage.getConfig();
      const next = change ? storage.saveConfig(changeUserPersona(current, change, revision)) : current;
      const library = readUserPersonas(next);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ...library, revision: personaRevision(library), legacyUserName: next.legacyUserName,
        },
      };
    },
  );

  registerAppAction(
    'story_app_rewrite_control',
    {
      title: 'Manage Veridis-Rewrite Vocabulary Mapping Engine',
      description: 'Inspect, toggle, import, or immediately run Veridis-Rewrite programmatic vocabulary purification rules.',
      inputSchema: {
        action: z.enum(['status', 'updateConfig', 'importRules', 'applyLatestFloor', 'applyAllFloors']),
        enabled: z.boolean().optional(),
        activePreset: z.string().optional(),
        applyOnCommit: z.boolean().optional(),
        jsonText: z.string().optional(),
        uploadId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ action, enabled, activePreset, applyOnCommit, jsonText, uploadId }) => {
      const cfg = storage.getConfig();
      if (action === 'status') {
        const doc = storage.getRewriteDocument();
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            ok: true,
            config: cfg.rewriteEngine ?? { enabled: false, applyOnCommit: true, applyOnDisplay: false, skipUserMessages: true },
            summary: summarizeRewriteDocument(doc, cfg.rewriteEngine?.activePreset),
          },
        };
      }
      if (action === 'updateConfig') {
        const nextRewrite = {
          enabled: enabled ?? cfg.rewriteEngine?.enabled ?? false,
          activePreset: activePreset !== undefined ? activePreset : cfg.rewriteEngine?.activePreset,
          applyOnCommit: applyOnCommit ?? cfg.rewriteEngine?.applyOnCommit ?? true,
          applyOnDisplay: cfg.rewriteEngine?.applyOnDisplay ?? false,
          skipUserMessages: cfg.rewriteEngine?.skipUserMessages ?? true,
        };
        storage.saveConfig({ rewriteEngine: nextRewrite });
        return {
          content: [{ type: 'text', text: `rewrite engine ${nextRewrite.enabled ? 'enabled' : 'disabled'}` }],
          structuredContent: {
            ok: true,
            config: nextRewrite,
            summary: summarizeRewriteDocument(storage.getRewriteDocument(), nextRewrite.activePreset),
          },
        };
      }
      if (action === 'importRules') {
        const raw = uploadId ? consumeUploadPayload(uploadId) : assertJsonTextByteLimit(jsonText ?? '');
        const parsed = normalizeRewriteDocument(JSON.parse(raw), {
          existing: storage.getRewriteDocument(),
          presetName: activePreset,
        });
        storage.saveRewriteDocument(parsed);
        const summary = summarizeRewriteDocument(parsed, parsed.activePreset);
        const nextRewrite = {
          enabled: cfg.rewriteEngine?.enabled ?? false,
          activePreset: summary.activePreset || cfg.rewriteEngine?.activePreset,
          applyOnCommit: cfg.rewriteEngine?.applyOnCommit ?? true,
          applyOnDisplay: cfg.rewriteEngine?.applyOnDisplay ?? false,
          skipUserMessages: cfg.rewriteEngine?.skipUserMessages ?? true,
        };
        storage.saveConfig({ rewriteEngine: nextRewrite });
        return {
          content: [{ type: 'text', text: `imported rewrite rules (${summary.processorCount} processors)` }],
          structuredContent: { ok: true, config: nextRewrite, summary },
        };
      }
      // applyLatestFloor / applyAllFloors
      const doc = storage.getRewriteDocument();
      if (!doc) return { isError: true, content: [{ type: 'text', text: '尚未导入词汇映射规则集' }] };
      const plan = compileRewritePlan(doc, { presetName: activePreset ?? cfg.rewriteEngine?.activePreset });
      const storyKey = getActiveStoryKey(cfg);
      const turns = storyLog.readTurns(storyKey);
      if (turns.length === 0) {
        return { content: [{ type: 'text', text: '当前存档暂无楼层' }], structuredContent: { ok: true, touchedFloors: 0, totalReplacements: 0 } };
      }
      let touchedFloors = 0;
      let totalReplacements = 0;
      const startIdx = action === 'applyLatestFloor' ? turns.length - 1 : 0;
      const nextTurns = turns.map((turn, idx) => {
        if (idx < startIdx || turn.userOnly) return turn;
        const seed = Math.floor(Math.random() * 0xffffffff) >>> 0;
        const r1 = applyRewriteText(turn.narrative, plan, {
          rng: createDeterministicRewriteRng(seed),
        });
        const r2 =
          turn.displayNarrative === undefined
            ? null
            : turn.displayNarrative === turn.narrative
              ? r1
              : applyRewriteText(turn.displayNarrative, plan, {
                  rng: createDeterministicRewriteRng(seed),
                });
        const hits = Math.max(r1.replacements, r2?.replacements ?? 0);
        if (hits === 0) return turn;
        touchedFloors += 1;
        totalReplacements += hits;
        return {
          ...turn,
          narrative: r1.text,
          ...(r2 ? { displayNarrative: r2.text } : {}),
        };
      });
      if (touchedFloors > 0) {
        storyLog.replaceTurns(storyKey, nextTurns);
        getHeavySubsystems().companionWebManager.notifyStateChanged();
      }
      return {
        content: [{ type: 'text', text: `已净化 ${touchedFloors} 层，替换 ${totalReplacements} 处` }],
        structuredContent: { ok: true, touchedFloors, totalReplacements },
      };
    },
  );
}
