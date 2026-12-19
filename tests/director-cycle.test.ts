import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { formatWriterDispatch } from '../src/core/story-turn-handoff.js';
import { formatLeaseWakeUp } from '../src/core/writer-lease.js';
import {
  applyDirectorFailure,
  applyDirectorSuccess,
  clampDirectorInterval,
  createDirectorState,
  directorFloorShift,
  ensureDirectorState,
  formatDirectorLedgerText,
  isDirectorDue,
  parseDirectorOutput,
  shiftDirectorStateOnRollback,
} from '../src/core/story-director.js';

describe('story director: output parsing', () => {
  it('reads the goal ledger and the directive out of a <director> block', () => {
    const parsed = parseDirectorOutput(
      [
        '<director>',
        '阶段: 切换中期',
        '长期目标: 查清钟楼的真相',
        '中期目标: 拿到钟楼钥匙',
        '短期目标: 潜入钟楼',
        '下一步: 林雾用旧铜钥匙打开侧门，保安正在换班',
        '本轮推进: 侧门被打开一半，林雾听到楼上的脚步声',
        '伏笔: 埋 钟楼旧照片',
        '禁则: 不让林雾直接上楼',
        '</director>',
      ].join('\n'),
      { enableChronicleRecall: true, adaptive: true, maxInterval: 30 },
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.phase).toBe('切换中期');
    expect(parsed.goals).toEqual({
      long: '查清钟楼的真相',
      mid: '拿到钟楼钥匙',
      short: '潜入钟楼',
      next: '林雾用旧铜钥匙打开侧门，保安正在换班',
    });
    expect(parsed.directive).toContain('【本轮推进】侧门被打开一半');
    expect(parsed.directive).toContain('【伏笔】埋 钟楼旧照片');
    expect(parsed.directive).toContain('【禁则】不让林雾直接上楼');
  });

  it('accepts a legacy <plot> block and flags a missing block as retryable', () => {
    const legacy = parseDirectorOutput('<plot>先写雨声。</plot>', { enableChronicleRecall: false });
    expect(legacy.ok).toBe(true);
    expect(legacy.directive).toBe('先写雨声。');

    const broken = parseDirectorOutput('我先随便聊聊。', { enableChronicleRecall: false });
    expect(broken.ok).toBe(false);
    expect(broken.retryable).toBe(true);
  });

  it('clamps the adaptive interval and ignores it when adaptive scheduling is off', () => {
    expect(clampDirectorInterval(5, 60)).toBe(5);
    expect(clampDirectorInterval(999, 60)).toBe(60);
    expect(clampDirectorInterval(1, 60)).toBe(2);
    const parsed = parseDirectorOutput('<director>\n下次刷新: 7\n本轮推进: 推进一点\n</director>', {
      enableChronicleRecall: false,
      adaptive: true,
      maxInterval: 30,
    });
    expect(parsed.nextRefresh).toBe(7);
    const fixed = parseDirectorOutput('<director>\n下次刷新: 7\n本轮推进: 推进一点\n</director>', {
      enableChronicleRecall: false,
      adaptive: false,
      maxInterval: 30,
    });
    expect(fixed.nextRefresh).toBeUndefined();
  });
});

describe('story director: scheduling', () => {
  it('runs on a floor cycle and never twice for the same floor', () => {
    const state = createDirectorState(0);
    expect(isDirectorDue(state, 0)).toBe(true);
    const afterRun = applyDirectorSuccess(state, {
      runFloor: 0,
      goals: { long: 'L', mid: 'M', short: 'S', next: 'N' },
      directive: '【本轮推进】做点什么',
      interval: 20,
      adaptive: false,
      maxInterval: 60,
    });
    expect(afterRun.nextDirectorFloor).toBe(20);
    expect(isDirectorDue(afterRun, 0)).toBe(false);
    expect(isDirectorDue(afterRun, 19)).toBe(false);
    expect(isDirectorDue(afterRun, 20)).toBe(true);
  });

  it('uses the adaptive interval when the director picks one', () => {
    const state = createDirectorState(0);
    const afterRun = applyDirectorSuccess(state, {
      runFloor: 4,
      goals: undefined,
      directive: '【本轮推进】推进',
      nextRefresh: 6,
      interval: 20,
      adaptive: true,
      maxInterval: 60,
    });
    expect(afterRun.nextDirectorFloor).toBe(10);
  });

  it('keeps the schedule after a failed run so the next floor retries', () => {
    const state = createDirectorState(0);
    const failed = applyDirectorFailure(state, { runFloor: 0, reason: '缺少 <director> 块' });
    expect(failed.lastDirectorFloor).toBe(0);
    expect(failed.nextDirectorFloor).toBe(0);
    expect(isDirectorDue(failed, 1)).toBe(true);
  });

  it('shifts floors after a rollback (RUBY floorShift rule)', () => {
    expect(directorFloorShift([2, 3], 5, 4)).toBe(3);
    expect(directorFloorShift([2, 3], 2, 4)).toBe(2);
    const state = ensureDirectorState(
      { ...createDirectorState(0), nextDirectorFloor: 8, lastDirectorFloor: 4 },
      0,
    );
    const shifted = shiftDirectorStateOnRollback(state, [1, 2], 3);
    expect(shifted.nextDirectorFloor).toBe(6);
    expect(shifted.lastDirectorFloor).toBe(2);
  });

  it('renders the ledger block for the writer', () => {
    const state = applyDirectorSuccess(createDirectorState(0), {
      runFloor: 0,
      goals: { long: '长期目标', mid: '中期目标', short: '短期目标', next: '下一步' },
      directive: '【本轮推进】做点什么',
      interval: 20,
      adaptive: false,
      maxInterval: 60,
    });
    const text = formatDirectorLedgerText(state);
    expect(text).toContain('[Director Ledger]');
    expect(text).toContain('短期目标: 短期目标');
    expect(text).toContain('下一步: 下一步');
    expect(formatDirectorLedgerText(null)).toBe('');
  });
});

describe('story director: end-to-end loop', () => {
  let dataDir: string;
  let homeDir: string;
  let storage: TavernStorage;
  let client: Client;
  let server: (typeof import('../src/agy/mcp-server.js'))['server'];

  const mainWindow = 'rp-window';
  const plannerConv = 'sub-plot-1';
  const writerConv = 'sub-writer-1';

  const markerOf = (input: string) => {
    const out = handlePreInvocation(
      { conversationId: mainWindow, lastUserInput: input, invocationNum: 1 },
      storage,
    );
    return out.injectSteps?.map((s) => s.systemMessage.systemMessage).join('\n') ?? '';
  };

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-director-data-'));
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-director-home-'));
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', path.resolve('src/ui/index.html'));
    vi.stubEnv('USERPROFILE', homeDir);
    vi.stubEnv('HOME', homeDir);
    for (const conv of [mainWindow, plannerConv, writerConv]) {
      const dir = path.join(homeDir, '.gemini', 'antigravity', 'brain', conv, '.system_generated', 'logs');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'transcript.jsonl'),
        JSON.stringify({ type: 'GENERIC', input_tokens: 1200, cache_read_tokens: 300 }) + '\n',
      );
    }
    storage = new TavernStorage(dataDir);
    storage.saveCard({
      id: 'hero',
      name: '林雾',
      description: '海港书店店主。',
      personality: '沉稳。',
      scenario: '雨夜书店。',
      firstMessage: '雨。',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      tags: [],
      importedAt: new Date().toISOString(),
    });
    storage.saveConfig({
      activeCardId: 'hero',
      directorMode: true,
      plotPlanner: {
        enabled: true,
        contextTurns: 6,
        includeTableDbContext: false,
        enableChronicleRecall: false,
        customPrompt: '',
        interval: 2,
      },
    });
    ({ server } = await import('../src/agy/mcp-server.js'));
    client = new Client({ name: 'director-test', version: '1' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
    const conv = storage.getSession(mainWindow);
    conv.rpModeActive = true;
    storage.saveSession(conv);
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent as Record<string, any>;
  };

  it('runs the director, hands the ledger to the writer and reads the writer receipt next round', async () => {
    // Turn 1: the director is due (no schedule yet) → two-stage marker.
    const first = markerOf('第一句');
    expect(first).toContain('[Story Director · Two-Stage Plot + Turn Router]');

    const boot = handleSessionStart(
      {
        conversationId: plannerConv,
        rootConversationId: mainWindow,
        lastUserInput: '[STORY_PLOT_JOB] 执行前置剧情规划并通过 story_update_state 提交结果。',
      },
      storage,
    );
    const bootText = boot.injectSteps?.map((s) => s.systemMessage.systemMessage).join('\n') ?? '';
    expect(bootText).toContain('[Pre-Generation Plot Plan Delivery Contract]');
    const jobId = bootText.match(/- jobId:\s*(\S+)/)?.[1] ?? '';
    expect(jobId).toBeTruthy();

    const committed = await call('story_update_state', {
      analysisCommit: {
        jobId,
        content: [
          '<director>',
          '阶段: 继续中期',
          '长期目标: 查清钟楼真相',
          '中期目标: 拿到钟楼钥匙',
          '短期目标: 潜入钟楼',
          '下一步: 用旧铜钥匙开侧门',
          '本轮推进: 侧门被打开一半',
          '</director>',
        ].join('\n'),
      },
    });
    expect(committed.analysisCommit.ok).toBe(true);

    // The writer receives the ledger and the directive in its SessionStart bundle.
    const shared = storage.getSession('default');
    const turnId = shared.lastIssuedCommitId ?? 'turn-1';
    const writerBoot = handleSessionStart(
      {
        conversationId: writerConv,
        rootConversationId: mainWindow,
        lastUserInput: formatWriterDispatch(turnId),
      },
      storage,
    );
    const writerText = writerBoot.injectSteps?.map((s) => s.systemMessage.systemMessage).join('\n') ?? '';
    expect(writerText).toContain('[Director Ledger]');
    expect(writerText).toContain('短期目标: 潜入钟楼');
    expect(writerText).toContain('[Director Plot Guidance]');
    expect(writerText).toContain('侧门被打开一半');

    // The writer commits a floor and leaves a receipt for the director.
    const commit = await call('story_commit_turn', {
      turnId,
      narrative: '第一层正文。',
      plotAdvance: '侧门打开了一半，保安还没发现。',
    });
    expect(commit.committedTurn.index).toBe(1);

    // The next floor is not due yet (interval 2): the director keeps its ledger, no new run.
    const second = markerOf('第二句');
    expect(second).not.toContain('Two-Stage Plot');
    expect(storage.getStoryDirectorState('hero')?.goals?.short).toBe('潜入钟楼');

    // One more floor → the director runs again and sees the writer's receipt.
    new StoryLogStore(dataDir).appendTurn('hero', { userMessage: '第三句', narrative: '第二层正文。' });
    const third = markerOf('第三句');
    expect(third).toContain('[Story Director · Two-Stage Plot + Turn Router]');
    const thirdTurnId = storage.getSession('default').lastIssuedCommitId ?? '';
    const boot3 = handlePreInvocation(
      {
        conversationId: plannerConv,
        rootConversationId: mainWindow,
        lastUserInput: formatLeaseWakeUp('planner', thirdTurnId),
        invocationNum: 1,
      },
      storage,
    );
    const prompt3 = boot3.injectSteps?.map((s) => s.systemMessage.systemMessage).join('\n') ?? '';
    expect(prompt3).toContain('写手回执');
    expect(prompt3).toContain('侧门打开了一半');
  });
});
