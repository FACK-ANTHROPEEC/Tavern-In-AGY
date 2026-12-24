import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_USER_INPUT_NOTICE,
  assembleSessionStart,
} from '../src/core/prompt-assembler.js';
import { stripInitVarBlocks, stripPromptOptionBlocks } from '../src/core/regex-engine.js';
import { StoryLogStore, countHistoryMessages } from '../src/core/story-log.js';
import { TavernStorage } from '../src/core/storage.js';
import {
  createDefaultConfig,
  createDefaultState,
  type CharacterCard,
  type Lorebook,
  type RegexScript,
  type SessionRuntime,
  type StoryTurn,
} from '../src/core/types.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { buildTurnDelta } from '../src/agy/turn-delta.js';

function makeSession(overrides: Partial<SessionRuntime> = {}): SessionRuntime {
  return {
    conversationId: 'test-prompt-sanitization',
    turnCount: 0,
    lastUserInputHash: '',
    injectedLorebookTurns: {},
    lastStateInjectedHash: '',
    lastPostHistoryTurn: 0,
    recentMessages: [],
    variables: {},
    statData: {},
    state: createDefaultState(),
    latestOptions: [],
    ...overrides,
  };
}

function makeCard(overrides: Partial<CharacterCard> = {}): CharacterCard {
  return {
    id: 'card-sanitize',
    name: '诗子',
    description: '温柔严谨的专属执事女仆。',
    personality: '优雅沉稳',
    scenario: '午后书房',
    firstMessage: '主人，茶已经泡好了。',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '保持细腻文风。',
    tags: [],
    importedAt: '',
    ...overrides,
  };
}

describe('Prompt history sanitization and current user input notice', () => {
  it('strips paired action-option and initvar blocks while preserving code spans and self-closing tags', () => {
    const raw = [
      '正文开始。',
      '代码引用 `<options>inline</options>` 应保留。',
      '```xml',
      '<wave_options>fenced</wave_options>',
      '```',
      '<options/>',
      '<wave_options>\n1. **进攻**：拔剑\n2. **撤退**：离开\n</wave_options>',
      '<choices type="branch"><choice>选项A</choice></choices>',
      '<actions>动作提示</actions>',
      '正文结尾。',
    ].join('\n\n');

    const cleaned = stripPromptOptionBlocks(raw);
    expect(cleaned).toContain('正文开始。');
    expect(cleaned).toContain('正文结尾。');
    expect(cleaned).toContain('`<options>inline</options>`');
    expect(cleaned).toContain('<wave_options>fenced</wave_options>');
    expect(cleaned).toContain('<options/>');
    expect(cleaned).not.toContain('拔剑');
    expect(cleaned).not.toContain('选项A');
    expect(cleaned).not.toContain('动作提示');

    const withInitVar = '开场正文。<initvar>{"hp": 100}</initvar>后续。';
    expect(stripInitVarBlocks(withInitVar)).toBe('开场正文。后续。');
  });

  it('strips options and <memory_summary> in both standard and memory-plugin resume modes, and honors depthOffset', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-sanitize-'));
    try {
      const store = new StoryLogStore(tmpDir);
      const turns: StoryTurn[] = [
        {
          turnId: 't1',
          index: 1,
          userMessage: '推开书房门',
          narrative:
            '<think>旧思考</think>书房里飘着红茶香。<wave_options>1. 坐下 2. 离开</wave_options><memory_summary>进了书房。</memory_summary>',
          createdAt: '',
        },
        {
          turnId: 't2',
          index: 2,
          userMessage: '坐到桌边',
          narrative:
            '<think>上一楼思考</think>她为你斟上一杯红茶。<options>1. 喝茶 2. 询问近况</options><memory_summary>喝了红茶。</memory_summary>',
          createdAt: '',
        },
      ];
      expect(countHistoryMessages(turns)).toBe(4);

      const stripOldThink: RegexScript = {
        scriptName: 'Strip think at minDepth 1',
        findRegex: '/<think>[\\s\\S]*?<\\/think>/g',
        replaceString: '',
        disabled: false,
        placement: [2],
        markdownOnly: false,
        promptOnly: true,
        minDepth: 1,
        maxDepth: null,
      };

      // With depthOffset=1 (current user input follows), t2 AI is at depth=1 -> minDepth=1 strips <think>
      const standardOut = store.formatForForkResume(
        turns,
        '诗子',
        '主人',
        { depthOffset: 1 },
        [stripOldThink],
      );
      expect(standardOut).toContain('书房里飘着红茶香。');
      expect(standardOut).toContain('她为你斟上一杯红茶。');
      expect(standardOut).not.toContain('上一楼思考');
      expect(standardOut).not.toContain('旧思考');
      expect(standardOut).not.toContain('<wave_options>');
      expect(standardOut).not.toContain('<options>');
      expect(standardOut).not.toContain('询问近况');
      expect(standardOut).not.toContain('<memory_summary>');
      expect(standardOut).not.toContain('喝了红茶。');

      // Memory-plugin mode also honors depthOffset=1 and strips options
      const memoryOut = store.formatForForkResume(
        turns,
        '诗子',
        '主人',
        { memoryPlugin: { enabled: true, recentFullFloors: 4 }, depthOffset: 1 },
        [stripOldThink],
      );
      expect(memoryOut).not.toContain('上一楼思考');
      expect(memoryOut).not.toContain('<options>');
      expect(memoryOut).not.toContain('<wave_options>');
      expect(memoryOut).not.toContain('<memory_summary>');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sanitizes opening greeting with promptOnly regex, MVU/initvar/memory/options cleanup, and prefixes current user input notice in place', () => {
    const openingCleanupRegex: RegexScript = {
      scriptName: 'Hide opening hint from prompt',
      findRegex: '/<opening_hint>[\\s\\S]*?<\\/opening_hint>/g',
      replaceString: '',
      disabled: false,
      placement: [2],
      markdownOnly: false,
      promptOnly: true,
      minDepth: 1,
      maxDepth: null,
    };

    const card = makeCard({
      firstMessage: [
        '清晨的阳光洒进大厅。',
        '<initvar>{"gold": 50}</initvar>',
        '<update>_.add("gold", 10);</update>',
        '<opening_hint>开场提示不应进入模型上下文</opening_hint>',
        '<wave_options>1. 出门冒险 2. 继续睡觉</wave_options>',
        '<memory_summary>清晨大厅开场。</memory_summary>',
      ].join('\n'),
      regexScripts: [openingCleanupRegex],
    });

    const bundle = assembleSessionStart({
      config: createDefaultConfig(),
      card,
      preset: null,
      lorebooks: [],
      session: makeSession(),
      currentUserInput: '先检查一下行囊里的金币。',
    });

    // MVU initialization from greeting still works
    expect(bundle.stats.initializedMvu).toBe(true);
    expect(bundle.statData.gold).toBe(60);

    // Non-narrative blocks are stripped from Turn #0 in the prompt (check content before [System Rule])
    const bodyBeforeSystemRule = bundle.systemMessage.split('[System Rule]')[0];
    expect(bodyBeforeSystemRule).toContain('清晨的阳光洒进大厅。');
    expect(bodyBeforeSystemRule).not.toContain('<initvar>');
    expect(bodyBeforeSystemRule).not.toContain('<update>');
    expect(bodyBeforeSystemRule).not.toContain('_.add("gold", 10)');
    expect(bodyBeforeSystemRule).not.toContain('<opening_hint>');
    expect(bodyBeforeSystemRule).not.toContain('<wave_options>');
    expect(bodyBeforeSystemRule).not.toContain('出门冒险');
    expect(bodyBeforeSystemRule).not.toContain('<memory_summary>');
    expect(bodyBeforeSystemRule).not.toContain('清晨大厅开场。');

    // Current user input stays in its original slot (before post-history) with the leading notice line
    const expectedBlock = `${CURRENT_USER_INPUT_NOTICE}\n[Current Turn User Input]\n先检查一下行囊里的金币。`;
    expect(bundle.systemMessage).toContain(expectedBlock);
    expect(bundle.systemMessage.indexOf(expectedBlock)).toBeLessThan(
      bundle.systemMessage.indexOf('保持细腻文风。'),
    );
  });

  it('adds leading notice before [User Input] in buildTurnDelta and prevents unselected option keywords from triggering lorebooks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-delta-sanitize-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const lorebook: Lorebook = {
        id: 'lb-secret',
        name: '机密世界书',
        scanDepth: 4,
        tokenBudget: 2048,
        recursiveScanning: false,
        maxRecursionSteps: 2,
        importedAt: '',
        entries: [
          {
            uid: '1',
            comment: '禁忌地下城',
            keys: ['禁忌地下城'],
            secondaryKeys: [],
            selective: false,
            selectiveLogic: 0,
            constant: false,
            enabled: true,
            order: 10,
            position: 'after_char',
            content: '禁忌地下城深处沉睡着古龙。',
          },
        ],
      };
      storage.saveLorebook(lorebook);

      const card = makeCard({
        id: 'card-delta',
        regexScripts: [
          {
            scriptName: 'Clean last-turn think',
            findRegex: '/<think>[\\s\\S]*?<\\/think>/g',
            replaceString: '',
            disabled: false,
            placement: [2],
            markdownOnly: false,
            promptOnly: true,
            minDepth: 1,
            maxDepth: null,
          },
        ],
      });
      storage.saveCard(card);
      storage.saveConfig({
        ...storage.getConfig(),
        enabled: true,
        directorMode: true,
        activeCardId: card.id,
        activeLorebookIds: [lorebook.id],
      });

      const storyLog = new StoryLogStore(tmpDir);
      storyLog.appendTurn(card.id, {
        userMessage: '在酒馆喝一杯',
        narrative:
          '<think>内部推演</think>酒馆壁炉噼啪作响。<wave_options>1. 前往禁忌地下城 2. 留在壁炉边</wave_options><memory_summary>壁炉边休息。</memory_summary>',
      });

      // 1. Verify fresh writer SessionStart via Director Mode
      handlePreInvocation({ conversationId: 'conv-main', lastUserInput: '/rp' }, storage);
      handlePreInvocation({ conversationId: 'conv-main', lastUserInput: '我点了一杯热麦酒。' }, storage);
      const writerStart = handleSessionStart({ conversationId: 'conv-writer-fresh' }, storage);
      const writerPrompt = (writerStart.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n');

      const writerBodyBeforeRule = writerPrompt.split('[System Rule]')[0];
      expect(writerBodyBeforeRule).toContain(`${CURRENT_USER_INPUT_NOTICE}\n[Current Turn User Input]\n我点了一杯热麦酒。`);
      expect(writerBodyBeforeRule).toContain('酒馆壁炉噼啪作响。');
      expect(writerBodyBeforeRule).not.toContain('内部推演');
      expect(writerBodyBeforeRule).not.toContain('<wave_options>');
      expect(writerBodyBeforeRule).not.toContain('<memory_summary>');
      expect(writerBodyBeforeRule).not.toContain('壁炉边休息。');
      // Keyword "禁忌地下城" only appeared inside unselected <wave_options>, so the lorebook MUST NOT trigger
      expect(writerPrompt).not.toContain('禁忌地下城深处沉睡着古龙。');

      // 2. Verify reused writer buildTurnDelta keeps [User Input] in place with the leading notice and avoids option-keyword lore triggers
      const shared = storage.getSession('default');
      shared.lastIssuedCommitId = '11111111-1111-1111-1111-111111111111';
      shared.lastUserInputForCommit = '继续烤火听吟游诗人唱歌。';
      storage.saveSession(shared);

      const delta = buildTurnDelta({
        storage,
        storyKey: card.id,
        seenLorebookKeys: [],
      });
      expect(delta).not.toBeNull();
      expect(delta!.text).toContain(
        `[Current Story Turn · Delta]\nturnId: 11111111-1111-1111-1111-111111111111\n\n${CURRENT_USER_INPUT_NOTICE}\n[User Input]\n继续烤火听吟游诗人唱歌。`,
      );
      expect(delta!.triggeredLoreText).toBeUndefined();
      expect(delta!.text).not.toContain('禁忌地下城深处沉睡着古龙。');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
