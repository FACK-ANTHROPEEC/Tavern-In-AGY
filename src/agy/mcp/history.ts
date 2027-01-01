import { z } from 'zod';
import { shiftDirectorStateOnRollback } from '../../core/story-director.js';
import { storyTurnText } from '../../core/story-log.js';
import { mergeNarrativeIntoDisplayNarrative, splitMvuNarrative } from '../../core/mvu-engine.js';
import { clearTurnHandoff } from '../../core/story-turn-handoff.js';
import type { TableReplySnapshot, TavernConfig } from '../../core/types.js';
import { DEFAULT_SESSION_ID, getActiveStoryKey, type ActionContext } from './context.js';
import { APP_ONLY_META } from './registry.js';

type Dependencies = Pick<
  ActionContext,
  'registerAppAction' | 'storage' | 'storyLog' | 'getHeavySubsystems' | 'buildBootstrapPayload' | 'syncSessionToStoryKey'
>;

// 所有回滚与候选切换结束后共用 syncAfterHistoryChange，确保 MVU、记忆和表格跟随正文。
export function registerHistoryActions(deps: Dependencies) {
  const {
    registerAppAction,
    storage,
    storyLog,
    getHeavySubsystems,
    buildBootstrapPayload,
    syncSessionToStoryKey,
  } = deps;

  registerAppAction(
    'story_app_edit_turn',
    {
      title: 'Edit Story Turn Narrative',
      description: 'Edit a committed turn narrative and/or its user message in the local JSONL story log.',
      inputSchema: {
        turnId: z.string(),
        narrative: z.string().optional(),
        userMessage: z.string().optional(),
        expected: z.object({
          cardId: z.string().min(1), chatSlot: z.string().min(1), revision: z.string().min(1),
          index: z.number().int().positive(), previous: z.string(),
        }).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ turnId, narrative, userMessage, expected }) => {
      const config = storage.getConfig();
      const storyKey = getActiveStoryKey(config);
      if (narrative === undefined && userMessage === undefined) {
        throw new Error('narrative 与 userMessage 至少需要提供一个');
      }
      // REST 只持有局部历史。旧侧栏即使还显示原候选，也不能把它写进已切换的存档。
      // 原有编辑器和助手没有 expected，仍使用原来的正文解析和用户消息清理逻辑。
      if (expected) {
        const stale = () => ({ content: [], structuredContent: { saved: false, conflict: true } });
        if (config.activeCardId !== expected.cardId ||
            (config.activeChatSlots?.[expected.cardId] || 'default') !== expected.chatSlot ||
            storyLog.getFileRevision(storyKey)?.revision !== expected.revision ||
            getHeavySubsystems().imDispatcher.isDirectorBusy(storage)) return stale();
        const matches = storyLog.readTurns(storyKey, true).filter(t => t.turnId === turnId);
        if (matches.length !== 1) return stale();
        const [turn] = matches;
        if (!turn || turn.index !== expected.index ||
            (narrative !== undefined ? turn.narrative : turn.userMessage) !== expected.previous) return stale();
        // REST 行不含隐藏的 MVU 显示块，不能用纯正文抹掉它，也不能悄悄解析掉新标签。
        // 新正文若只修改可见文本（不含新 MVU 块或新摘要标签），则无损合并回原 displayNarrative。
        const unsupported = { content: [], structuredContent: { saved: false, unsupported: true } };
        let mergedDisplay: string | undefined;
        if (narrative !== undefined) {
          const text = storyTurnText(narrative);
          const previousText = storyTurnText(turn.narrative);
          if (userMessage !== undefined || turn.userOnly ||
              splitMvuNarrative(narrative).displayText !== undefined || text.narrative !== narrative ||
              text.memorySummary !== previousText.memorySummary) return unsupported;
          if (turn.displayNarrative !== undefined) {
            mergedDisplay = mergeNarrativeIntoDisplayNarrative(turn.narrative, narrative, turn.displayNarrative);
            if (mergedDisplay === undefined) return unsupported;
          }
        } else if (!userMessage || userMessage.trim() !== userMessage) return unsupported;
        if (storyLog.getFileRevision(storyKey)?.revision !== expected.revision) return stale();
        if (narrative !== undefined) {
          storyLog.editTurn(storyKey, turnId, mergedDisplay ?? narrative, expected.revision, { preserveMemorySummary: true });
        }
        if (userMessage !== undefined) {
          storyLog.editTurnUserMessage(storyKey, turnId, userMessage, expected.revision);
        }
        return {
          content: [{ type: 'text', text: 'turn edited' }],
          structuredContent: { ...buildBootstrapPayload(), saved: true },
        };
      }
      if (narrative !== undefined) {
        storyLog.editTurn(storyKey, turnId, narrative);
      }
      if (userMessage !== undefined) {
        storyLog.editTurnUserMessage(storyKey, turnId, userMessage);
      }
      return {
        content: [{ type: 'text', text: 'turn edited' }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_append_turn',
    {
      title: 'Append Assistant Floor',
      description: 'Append an assistant floor from script-supplied text without a model round-trip (TavernHelper.createChatMessages).',
      inputSchema: {
        narrative: z.string(),
        userMessage: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ narrative, userMessage }) => {
      const config = storage.getConfig();
      const storyKey = getActiveStoryKey(config);
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const text = storyTurnText(narrative);
      const turn = storyLog.appendTurn(storyKey, {
        narrative: text.narrative,
        userName: config.userName || 'User',
        ...(text.displayNarrative !== undefined ? { displayNarrative: text.displayNarrative } : {}),
        ...(text.memorySummary ? { memorySummary: text.memorySummary } : {}),
        ...(userMessage?.trim() ? { userMessage: userMessage.trim() } : {}),
        statData: session.statData,
      });
      session.turnCount = storyLog.readTurns(storyKey).length;
      // The leased writer never saw this floor and the delta carries no floors, so its cached story
      // is stale: retire it; the next turn starts a fresh writer whose bundle resumes the log.
      if (session.writerLease) session.writerLease = undefined;
      storage.saveSession(session);
      return {
        content: [{ type: 'text', text: `appended turn #${turn.index}` }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_edit_turn_summary',
    {
      title: 'Edit Story Turn Memory Summary',
      description: 'Edit or backfill the concise memorySummary for a specific turn in the JSONL story log.',
      inputSchema: {
        turnId: z.string(),
        memorySummary: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ turnId, memorySummary }) => {
      const config = storage.getConfig();
      const storyKey = getActiveStoryKey(config);
      storyLog.editTurnSummary(storyKey, turnId, memorySummary);
      // Editing a floor the leased writer already served is caught by the served-floors hash at the
      // next PreInvocation; a floor beyond it was never in the writer's context at all, so retire it.
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const edited = storyLog.readTurns(storyKey).find((t) => t.turnId === turnId);
      if (session.writerLease && edited && edited.index > (session.writerLease.servedFloor ?? 0)) {
        session.writerLease = undefined;
        storage.saveSession(session);
      }
      return {
        content: [{ type: 'text', text: 'turn memory summary updated' }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_set_hidden_turns',
    {
      title: 'Hide or Unhide Story Turns',
      description: 'Mark specified turns (by turnIds or 1-based range like "1-10") as hidden from prompt context without deleting them.',
      inputSchema: {
        turnIds: z.array(z.string().min(1)).optional(),
        range: z.string().max(256, '楼层范围过长，请分批操作').optional(),
        hidden: z.boolean(),
        expected: z.object({
          cardId: z.string().min(1), chatSlot: z.string().min(1), revision: z.string().min(1),
        }),
      },
      _meta: APP_ONLY_META,
    },
    ({ expected, ...selection }) => {
      const config = storage.getConfig();
      if (config.activeCardId !== expected.cardId ||
          (config.activeChatSlots?.[expected.cardId] || 'default') !== expected.chatSlot ||
          getHeavySubsystems().imDispatcher.isDirectorBusy(storage)) {
        throw new Error('当前存档已切换或正在生成，请稍后刷新');
      }
      const storyKey = getActiveStoryKey(config);
      const changed = storyLog.setTurnsHidden(storyKey, expected.revision, selection);
      if (changed.length) {
        // 保留旧租约 ID，导演下轮会按 epoch 退役写手和规划器。这里不能回滚 MVU 或表格。
        const session = storage.getSession(DEFAULT_SESSION_ID);
        session.storyContextEpoch = (session.storyContextEpoch ?? 0) + 1;
        if (!session.pendingPlotPlan?.storyKey || session.pendingPlotPlan.storyKey === storyKey) {
          session.pendingPlotPlan = undefined;
        }
        storage.saveSession(session);
        // 已预约的分支持有独立快照，仅同步相同回复的可见性。
        const fork = storage.peekPendingFork();
        if (fork?.cardId === expected.cardId && (!fork.storyKey || fork.storyKey === storyKey)) {
          const ids = new Set(changed.map(t => t.turnId));
          if (fork.turns.some(t => ids.has(t.turnId))) {
            for (const t of fork.turns) if (ids.has(t.turnId)) t.hidden = selection.hidden || undefined;
            storage.setPendingFork(fork);
          }
        }
      }
      return {
        content: [{ type: 'text', text: selection.hidden ? `已隐藏 ${changed.length} 楼` : `已恢复 ${changed.length} 楼` }],
        structuredContent: {
          ...buildBootstrapPayload(),
          hiddenChangedCount: changed.length,
          hiddenChangedIndices: changed.map(turn => turn.index),
        },
      };
    },
  );

  // 回滚和切换候选都会经过这里。新增随剧情恢复的状态时，先区分删楼、同楼换回复和等待新候选。
  // 例如等待新候选时旧回复已暂时移出正文，取消生成还得恢复它。验证见 story-turn-integrity.test.ts。
  function syncAfterHistoryChange(
    config: TavernConfig, storyKey: string,
    beforeRollback: ReturnType<typeof storyLog.readTurns>, remainingAfterRollback: ReturnType<typeof storyLog.readTurns>,
    swipe?: { generating: boolean; tables?: TableReplySnapshot },
  ) {
    // Only dropped floors shift the director schedule. Switching candidates preserves floor numbers.
    const survivingIds = new Set(remainingAfterRollback.map((t) => t.turnId));
    const deletedOldIndexes = beforeRollback.filter((t) => t.index > remainingAfterRollback.length && !survivingIds.has(t.turnId)).map((t) => t.index);
    const directorStateBeforeRollback = storage.getStoryDirectorState(storyKey);
    if (directorStateBeforeRollback && deletedOldIndexes.length > 0) {
      storage.saveStoryDirectorState(
        storyKey,
        shiftDirectorStateOnRollback(directorStateBeforeRollback, deletedOldIndexes, remainingAfterRollback.length),
      );
    }
    const activeCardForRollback = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    getHeavySubsystems().analyzerRunner.syncAnalyzerOnHistoryMutation(storage, activeCardForRollback, storyKey, remainingAfterRollback);
    getHeavySubsystems().tableDbRunner.syncTableDbAfterRollback(storage, storyKey, remainingAfterRollback, activeCardForRollback, swipe);

    // Restore MVU stat_data (including alternate greeting index), live state, and latestOptions atomically
    syncSessionToStoryKey(config, storyKey);
    const shared = storage.getSession(DEFAULT_SESSION_ID);
    clearTurnHandoff(shared);
    shared.directorTurnState = 'idle';
    shared.stagedSidePaneInput = undefined;
    shared.stagedSidePaneInputAt = undefined;
    shared.pendingDirectorInput = undefined;
    shared.pendingDirectorInputAt = undefined;
    shared.stagedScriptPrompts = undefined;
    shared.stagedScriptPromptsAt = undefined;
    shared.pendingDirectorScriptPrompts = undefined;
    shared.pendingAnalyzerQueue = undefined;
    shared.activeAnalyzerJob = undefined;
    shared.analyzerDispatchCount = 0;
    storage.saveSession(shared);
  }

  registerAppAction(
    'story_app_swipe_reply',
    {
      title: 'Select or regenerate the latest reply',
      inputSchema: {
        cardId: z.string(), chatSlot: z.string(), turnId: z.string().nullable(),
        direction: z.enum(['left', 'right', 'restore']), restoreId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    ({ cardId, chatSlot, turnId, direction, restoreId }) => {
      const config = storage.getConfig();
      if (!cardId || config.activeCardId !== cardId || (config.activeChatSlots?.[cardId] || 'default') !== chatSlot ||
          getHeavySubsystems().imDispatcher.isDirectorBusy(storage)) {
        throw new Error('当前存档已切换或正在生成，请稍后刷新');
      }
      const storyKey = getActiveStoryKey(config);
      const before = storyLog.readTurns(storyKey);
      const currentTables = direction === 'restore' ? undefined
        : getHeavySubsystems().tableDbRunner.snapshotReplyTables(storage, storyKey);
      const { tables, ...swipe } = storyLog.swipeReply(storyKey, turnId, direction, restoreId, currentTables);
      if (swipe.changed) {
        syncAfterHistoryChange(config, storyKey, before, storyLog.readTurns(storyKey), {
          generating: Boolean(swipe.prompt), tables,
        });
      }
      return { content: [], structuredContent: { ...buildBootstrapPayload(), swipe } };
    },
  );

  registerAppAction(
    'story_app_rollback_turn',
    {
      title: 'Rollback or Delete Story Turn (with MVU stat_data restore)',
      description:
        'Roll back JSONL story log to a specific turn and automatically restore MVU stat_data to that exact floor.',
      inputSchema: {
        turnId: z.string(),
        inclusive: z.boolean(),
        expected: z.object({
          cardId: z.string(),
          chatSlot: z.string(),
          lastTurnId: z.string(),
          revision: z.string().optional(),
          userMessage: z.string(),
        }).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ turnId, inclusive, expected }) => {
      const config = storage.getConfig();
      const storyKey = getActiveStoryKey(config);
      const beforeRollback = storyLog.readTurns(storyKey);
      if (expected) {
        const target = beforeRollback.find(turn => turn.turnId === turnId);
        const activeCardId = config.activeCardId ?? '';
        const activeChatSlot = config.activeCardId ? (config.activeChatSlots?.[config.activeCardId] || 'default') : 'default';
        if (activeCardId !== expected.cardId ||
            activeChatSlot !== expected.chatSlot ||
            (expected.revision !== undefined && storyLog.getFileRevision(storyKey)?.revision !== expected.revision) ||
            !target || (target.userMessage ?? '') !== expected.userMessage ||
            beforeRollback.at(-1)?.turnId !== expected.lastTurnId ||
            Boolean(storyLog.pendingSwipe(storyKey, beforeRollback)) ||
            !storyLog.checkLatestSnapshot(storyKey, expected.lastTurnId) ||
            getHeavySubsystems().imDispatcher.isDirectorBusy(storage)) {
          throw new Error('存档已变化或正在生成，请刷新后再操作。');
        }
      }
      storyLog.rollbackToTurn(storyKey, turnId, inclusive);
      const remainingAfterRollback = storyLog.readTurns(storyKey);
      syncAfterHistoryChange(config, storyKey, beforeRollback, remainingAfterRollback);

      return {
        content: [{ type: 'text', text: 'story and stat_data rolled back' }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_prepare_fork',
    {
      title: 'Prepare Branched Session Fork',
      description: 'Stage the current edited/rolled-back JSONL story log and MVU stat_data so the next new conversation resumes seamlessly.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      const config = storage.getConfig();
      const cardId = config.activeCardId || 'default';
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const storyKey = getActiveStoryKey(config);
      const turns = storyLog.readTurns(storyKey);
      storage.setPendingFork({
        cardId,
        storyKey,
        turns,
        state: { ...session.state },
        statData: session.statData ?? {},
        createdAt: new Date().toISOString(),
      });
      return {
        content: [{ type: 'text', text: 'pending fork staged' }],
        structuredContent: {
          ...buildBootstrapPayload(),
          forkReady: true,
          turnCount: turns.length,
        },
      };
    },
  );
}
