import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { resolveActiveGreetingIndex } from '../../core/analyzer-engine.js';
import { countStoryFloors, splitTurnsByRecentFloors } from '../../core/memory-engine.js';
import { readableMvuData } from '../../core/mvu-data.js';
import { resolveStoryKey } from '../../core/story-log.js';
import { DEFAULT_SESSION_ID, getActiveStoryKey, type ActionContext } from './context.js';
import { APP_ONLY_META } from './registry.js';

type Dependencies = Pick<ActionContext, 'registerAppAction' | 'storage' | 'storyLog' | 'buildBootstrapPayload'>;

// 角色、存档、楼层和脚本变量的作用域不同。新增写回时保留对应的存档标识和快照校验。
export function registerVariableActions(deps: Dependencies) {
  const { registerAppAction, storage, storyLog, buildBootstrapPayload } = deps;

  /** Keep in sync with MAX_SCOPED_VARS_JSON_CHARS in src/ui/App.tsx (front-end pre-check). */
  const MAX_SCOPED_VARS_JSON_CHARS = 256_000;

  registerAppAction(
    'story_app_set_chat_variables',
    {
      title: 'Save Playthrough Chat Variables',
      description: 'Replace the active chat metadata variables if the previous value still matches.',
      inputSchema: {
        cardId: z.string(), chatSlot: z.string(), previous: z.record(z.unknown()), variables: z.record(z.unknown()),
        revision: z.string().min(1).optional(),
        messages: z.array(z.object({
          key: z.string().min(1).max(300), previous: z.record(z.unknown()).nullable(), value: z.record(z.unknown()).nullable(),
        })).optional(),
        metadata: z.object({ previous: z.record(z.unknown()), value: z.record(z.unknown()) }).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ cardId, chatSlot, previous, variables, revision, metadata, messages }) => {
      const config = storage.getConfig();
      if (cardId !== config.activeCardId || chatSlot !== (config.activeChatSlots?.[cardId] || 'default')) {
        throw new Error('聊天存档已切换');
      }
      const key = getActiveStoryKey(config);
      if (revision && (storyLog.getFileRevision(key)?.revision !== revision ||
          JSON.stringify(variables).length > MAX_SCOPED_VARS_JSON_CHARS)) {
        return { content: [], structuredContent: { saved: false } };
      }
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const current = session.scopedVariables?.chatByStoryKey?.[key] ?? {};
      const oldMeta = session.scopedVariables?.metadataByStoryKey?.[key] ?? {};
      const writeVars = !isDeepStrictEqual(current, variables);
      const writeMeta = metadata && !isDeepStrictEqual(oldMeta, metadata.value);
      if (writeVars && !isDeepStrictEqual(current, previous)) throw new Error('聊天变量已变更，请刷新后重试');
      if (writeMeta && !isDeepStrictEqual(oldMeta, metadata.previous)) throw new Error('聊天元数据已变更，请刷新后重试');
      if (metadata && ('variables' in metadata.value || JSON.stringify(metadata.value).length > MAX_SCOPED_VARS_JSON_CHARS ||
          JSON.stringify(variables).length > MAX_SCOPED_VARS_JSON_CHARS)) throw new Error('聊天元数据格式或大小超限');
      // 转换为独立副本，所有消息的旧值都核对成功后才连同元数据一次落盘。
      let nextMessages: Record<string, Record<string, unknown>> | undefined;
      if (messages?.length) {
        const rows = new Map(Object.entries(session.scopedVariables?.messageFieldsByStoryKey?.[key] ?? {}));
        for (const change of messages) {
          const target = JSON.parse(change.key);
          if (!Array.isArray(target) || target.length !== 2 ||
              !(target[0] === 'greeting' ? Number.isSafeInteger(target[1]) && target[1] >= 0 :
                (target[0] === 'user' || target[0] === 'assistant') && typeof target[1] === 'string' && target[1])) {
            throw new Error('聊天消息标识无效');
          }
          const before = rows.get(change.key) ?? null;
          if (isDeepStrictEqual(before, change.value)) continue;
          if (!isDeepStrictEqual(before, change.previous)) throw new Error('聊天消息附加数据已变更，请刷新后重试');
          if (change.value) rows.set(change.key, change.value);
          else rows.delete(change.key);
        }
        nextMessages = Object.fromEntries(rows);
        if (JSON.stringify(nextMessages).length > MAX_SCOPED_VARS_JSON_CHARS) throw new Error('聊天消息附加数据大小超限');
      }
      if (writeVars || writeMeta || nextMessages) {
        const buckets = session.scopedVariables ??= {};
        if (nextMessages) (buckets.messageFieldsByStoryKey ??= {})[key] = nextMessages;
        if (writeVars) (buckets.chatByStoryKey ??= {})[key] = variables;
        if (writeMeta) (buckets.metadataByStoryKey ??= {})[key] = metadata.value;
        storage.saveSession(session);
      }
      return { content: [], structuredContent: { saved: true } };
    },
  );

  registerAppAction(
    'story_app_set_stat_data',
    {
      title: 'Update MVU stat_data from Side-Pane Shim',
      description: 'Persist stat_data changes triggered by a card frontend or TavernHelper shim.',
      inputSchema: {
        statData: z.record(z.unknown()),
        expected: z.object({
          cardId: z.string(), chatSlot: z.string(), turnId: z.string().nullable(), greetingIndex: z.number().int().min(0),
        }).optional(),
        messageVariables: z.boolean().optional(),
        receiptOnly: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ statData, expected, messageVariables, receiptOnly }) => {
      if (messageVariables && !expected) {
        return { isError: true, content: [{ type: 'text', text: 'Message writes require the active card, slot and turn.' }] };
      }
      let revisions: { previousRevision: string; storyRevision: string } | undefined;
      if (expected) {
        const config = storage.getConfig();
        const cardId = config.activeCardId || 'default';
        const chatSlot = config.activeChatSlots?.[cardId] || 'default';
        const storyKey = getActiveStoryKey(config);
        const previousRevision = receiptOnly && messageVariables && expected.turnId
          ? storyLog.getFileRevision(storyKey)?.revision : undefined;
        const card = config.activeCardId ? storage.getCard(config.activeCardId) : undefined;
        const greetingIndex = card ? resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[storyKey]) : 0;
        if (cardId !== expected.cardId || chatSlot !== expected.chatSlot || greetingIndex !== expected.greetingIndex ||
            !storyLog.checkLatestSnapshot(storyKey, expected.turnId, messageVariables ? statData : undefined)) {
          return { isError: true, content: [{ type: 'text', text: '楼层或存档已切换，已取消过期的变量写入' }] };
        }
        if (previousRevision) {
          const storyRevision = storyLog.getFileRevision(storyKey)?.revision;
          if (storyRevision && storyRevision !== previousRevision) revisions = { previousRevision, storyRevision };
        }
      }
      const session = storage.getSession(DEFAULT_SESSION_ID);
      if (!isDeepStrictEqual(session.statData ?? {}, statData)) {
        session.statData = statData;
        storage.saveSession(session);
      }
      return {
        content: [{ type: 'text', text: 'stat_data saved' }],
        structuredContent: receiptOnly ? { statData: readableMvuData(statData), ...revisions } : buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_get_earlier_turns',
    {
      title: 'Read Earlier Story Floors',
      description: 'Page backwards from a saved turn in the active chat without sending MVU snapshots.',
      inputSchema: { cardId: z.string(), chatSlot: z.string(), beforeTurnId: z.string(), floorCount: z.number().int().min(1).max(200) },
      _meta: APP_ONLY_META,
    },
    async ({ cardId, chatSlot, beforeTurnId, floorCount }) => {
      const config = storage.getConfig();
      if (config.activeCardId !== cardId || (config.activeChatSlots?.[cardId] || 'default') !== chatSlot) {
        throw new Error('聊天存档已切换');
      }
      const history = storyLog.readTurns(getActiveStoryKey(config));
      const end = history.findIndex(turn => turn.turnId === beforeTurnId);
      if (end < 0) throw new Error('历史楼层已变更，请刷新后重试');
      const page = splitTurnsByRecentFloors(history.slice(0, end), floorCount);
      return { content: [], structuredContent: {
        turns: page.fullEntries.map(({ turn: { statData, mvuCommands, ...text } }) => text),
        earlierFloorCount: countStoryFloors(page.summarizedTurns),
      } };
    },
  );

  registerAppAction(
    'story_app_get_turn_stat_data',
    {
      title: 'Read Floor MVU Snapshot',
      description: 'Read a saved MVU snapshot by turnId, or preload a batch of floor snapshots by turnIds.',
      inputSchema: {
        cardId: z.string(), chatSlot: z.string(),
        turnId: z.string().optional(), turnIds: z.array(z.string()).min(1).max(16).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ cardId, chatSlot, turnId, turnIds }) => {
      if ((turnId === undefined) === (turnIds === undefined)) {
        return { isError: true, content: [{ type: 'text', text: 'Supply either turnId or turnIds.' }] };
      }
      const config = storage.getConfig();
      const activeId = config.activeCardId || 'default';
      const slot = config.activeChatSlots?.[activeId] || 'default';
      const byId = cardId === activeId && chatSlot === slot
        ? storyLog.readSnapshots(getActiveStoryKey(config), turnIds ?? [turnId!])
        : undefined;
      if (turnIds) {
        const snapshots: Record<string, Record<string, unknown> | null> = Object.create(null);
        let bytes = 0;
        for (const id of turnIds) {
          const raw = byId?.get(id);
          const snapshot = raw == null ? null : readableMvuData(raw);
          const size = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
          // Always return one snapshot, even if it exceeds the usual batch size.
          if (bytes && bytes + size > 256 * 1024) break;
          snapshots[id] = snapshot;
          bytes += size;
        }
        return { content: [], structuredContent: { snapshots } };
      }
      const statData = byId?.get(turnId!);
      return {
        content: [],
        structuredContent: statData === undefined ? { found: false } : { found: true, statData: readableMvuData(statData) },
      };
    },
  );

  registerAppAction(
    'story_app_set_scoped_vars',
    {
      title: 'Update Isolated Scoped Variables from Side-Pane Shim',
      description:
        'Persist non-message TavernHelper variable scopes (chat/script/character/preset/global) cleanly separate from MVU stat_data.',
      inputSchema: {
        scope: z.enum(['chat', 'character', 'preset', 'global', 'script']),
        scriptId: z.string().optional(),
        cardId: z.string().optional(),
        chatSlot: z.string().optional(),
        presetId: z.string().optional(),
        data: z.record(z.unknown()),
      },
      _meta: APP_ONLY_META,
    },
    async ({ scope, scriptId, cardId: targetCardId, chatSlot: targetChatSlot, presetId: targetPresetId, data }) => {
      // Defence in depth: the side-pane drops oversized payloads before calling, but any other
      // caller could still hand us something that would bloat sessions/default.json.
      let serializedChars = 0;
      try {
        serializedChars = JSON.stringify(data ?? {}).length;
      } catch {
        return {
          content: [{ type: 'text', text: `scoped_vars(${scope}) rejected: payload is not serializable` }],
          isError: true,
        };
      }
      if (serializedChars > MAX_SCOPED_VARS_JSON_CHARS) {
        return {
          content: [
            {
              type: 'text',
              text: `scoped_vars(${scope}) rejected: ${serializedChars} chars exceeds limit ${MAX_SCOPED_VARS_JSON_CHARS}`,
            },
          ],
          isError: true,
        };
      }
      const config = storage.getConfig();
      const cardId = targetCardId?.trim() || config.activeCardId || 'default';
      const slotId = targetChatSlot?.trim() || config.activeChatSlots?.[cardId] || 'default';
      const presetId = targetPresetId?.trim() || config.activePresetId || 'default';
      const storyKey = resolveStoryKey(cardId, slotId);
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const buckets = (session.scopedVariables ??= {});
      if (scope === 'chat') {
        (buckets.chatByStoryKey ??= {})[storyKey] = data;
      } else if (scope === 'character') {
        (buckets.characterByCardId ??= {})[cardId] = data;
      } else if (scope === 'preset') {
        (buckets.presetById ??= {})[presetId] = data;
      } else if (scope === 'global') {
        buckets.global = data;
      } else if (scope === 'script') {
        const key = (scriptId && scriptId.trim()) || '__default__';
        const byStory = (buckets.scriptByStoryKey ??= {});
        (byStory[storyKey] ??= {})[key] = data;
      }
      storage.saveSession(session);
      return {
        content: [{ type: 'text', text: `scoped_vars(${scope}) saved` }],
      };
    },
  );
}
