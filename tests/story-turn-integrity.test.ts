import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { resolveImBridgeConfig } from '../src/core/types.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { handlePreToolUse } from '../src/agy/hook-pre-tool-use.js';
import { beginTurnHandoff, formatWriterDispatch } from '../src/core/story-turn-handoff.js';
import { enqueueInboundImMessage, isDirectorBusy, popNextReadyInboundMessage } from '../src/agy/im-dispatcher.js';

describe('turn and save integrity across the host hooks', () => {
  let dataDir: string;
  let storage: TavernStorage;
  let log: StoryLogStore;
  let client: Client;
  let server: (typeof import('../src/agy/mcp-server.js'))['server'];
  const conversationId = 'role';
  const pre = (lastUserInput: string, transcriptPath?: string) =>
    handlePreInvocation({ conversationId, lastUserInput, invocationNum: 1, transcriptPath }, storage);
  const hookTurnId = (prompt: { injectSteps?: Array<{systemMessage: {systemMessage: string}}> }) => {
    return JSON.stringify(prompt).match(/turnId: ([0-9a-f-]{36})/)?.[1];
  };
  const tool = (name: string, args: Record<string, unknown> = {}) => client.callTool(name.startsWith('story_app_')
    ? {name: 'story_app_call', arguments:{action: name, params: args}} : {name, arguments: args});
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await tool(name, args);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  };

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-integrity-'));
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', path.resolve('src/ui/index.html'));
    storage = new TavernStorage(dataDir);
    log = new StoryLogStore(dataDir);
    storage.saveCard({
      id: 'hero', name: '图书馆', description: '描述', personality: '', scenario: '',
      firstMessage: '欢迎来到图书馆', messageExample: '', systemPrompt: '', postHistoryInstructions: '',
      creatorNotes: '', tags: [], importedAt: new Date().toISOString(),
    });
    storage.saveConfig({userName:'小品', activeCardId:'hero', enabled:true, directorMode:false});
    ({server} = await import('../src/agy/mcp-server.js'));
    client = new Client({name:'turn-integrity-test', version:'1'});
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
    pre('/rp');
    handleSessionStart({conversationId}, storage);
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, {recursive: true, force: true});
  });

  it('cycles saved replies with their snapshots and requests generation only past the last one', async () => {
    const first = log.appendTurn('hero', { userMessage: 'look', narrative: 'one', statData: { n: 1 } });
    const swipe = (turnId: string, direction: string) =>
      call('story_app_swipe_reply', { cardId: 'hero', chatSlot: 'default', turnId, direction });
    expect((await swipe(first.turnId, 'left')).swipe.changed).toBe(false);
    const replay = await swipe(first.turnId, 'right');
    expect(replay.swipe.prompt).toBe('look');
    expect(replay.storyTurns).toEqual([]);
    expect(replay.pendingSwipe).toBe(first.turnId);
    const second = log.appendTurn('hero', { userMessage: 'look', narrative: 'two', statData: { n: 2 } });
    const left = await swipe(second.turnId, 'left');
    expect(left.statData.n).toBe(1);
    expect(left.storyTurns.map((t: any) => t.narrative)).toEqual(['one']);
    expect(left.swipe).toEqual({ changed: true, index: 0, count: 2 });
    const right = await swipe(first.turnId, 'right');
    expect(right.statData.n).toBe(2);
    expect(right.swipe.prompt).toBeUndefined();
    expect(right.storyTurns[0].turnId).toBe(second.turnId);
    await swipe(second.turnId, 'left');
    expect((await swipe(first.turnId, 'left')).storyTurns[0].turnId).toBe(second.turnId);
    await swipe(second.turnId, 'right');
    const restored = await call('story_app_swipe_reply', {
      cardId: 'hero', chatSlot: 'default', turnId: null, direction: 'restore', restoreId: second.turnId,
    });
    expect(restored.storyTurns[0].turnId).toBe(second.turnId);
    expect(restored.pendingSwipe).toBeUndefined();
  });

  it('rejects stale and busy reply swipes without removing a floor', async () => {
    const first = log.appendTurn('hero', { userMessage: 'look', narrative: 'one' });
    const args = { cardId: 'hero', chatSlot: 'default', turnId: first.turnId, direction: 'right' };
    for (const stale of [{ cardId: 'other' }, { chatSlot: 'other' }, { turnId: 'other' }]) {
      expect((await tool('story_app_swipe_reply', { ...args, ...stale })).isError).toBe(true);
    }
    await call('story_app_stage_director_input', { text: 'busy' });
    expect((await tool('story_app_swipe_reply', args)).isError).toBe(true);
    expect(log.readTurns('hero')).toEqual([first]);
  });

  it('saves the original numeric selection even if the writer echoes its annotated prompt', async () => {
    await call('story_commit_turn', { narrative: '来到路口。', options: ['上山', '返回驿站'] });
    const prompt = pre('选2');
    expect(JSON.stringify(prompt)).toContain('返回驿站');
    expect(JSON.stringify(prompt)).not.toContain('上山');
    await call('story_commit_turn', {
      turnId: hookTurnId(prompt), narrative: '到达了。', userMessage: '选2\n【已选行动】返回驿站',
    });
    expect(log.readTurns('hero').at(-1)?.userMessage).toBe('选2');
    storage.saveConfig({ directorMode: true });
    pre('打听消息');
    const resume = handleSessionStart({ conversationId: 'fresh', rootConversationId: conversationId }, storage);
    expect(JSON.stringify(resume)).toContain('返回驿站');
    expect(JSON.stringify(resume)).not.toContain('上山');
  });

  it('initializes attributed MVU updates once across new slot, writer startup and commit', async () => {
    storage.saveCard({
      ...storage.getCard('hero')!,
      firstMessage: '<initvar>{"gold":50}</initvar><UpdateVariable type="change">_.add("gold", 25);</UpdateVariable>',
    });
    const slot = await call('story_app_new_chat_slot');
    expect(slot.statData.gold).toBe(75);
    const turnId = hookTurnId(pre('查看金币'));
    expect(storage.getSession(conversationId).statData.gold).toBe(75);
    await call('story_commit_turn', { turnId, narrative: '数清了。' });
    expect((await call('story_app_bootstrap')).statData.gold).toBe(75);
  });

  it('commits three-argument MVU updates through the real tool and persists new values', async () => {
    await call('story_commit_turn', { narrative: '学徒初到。<UpdateVariable>_.set("hp", 8);</UpdateVariable>' });
    const turnId = hookTurnId(pre('请学徒继续练习'));
    expect(turnId).toBeDefined();
    const committed = await call('story_commit_turn', {
      turnId, narrative: '学徒进步了。<UpdateVariable>_.set("hp", 8, 11);</UpdateVariable>',
    });
    expect(committed.committedTurn.narrative).toBe('学徒进步了。');
    expect(storage.getSession('default').statData).toMatchObject({ hp: 11 });
    expect(log.readTurns('hero').at(-1)?.statData).toMatchObject({ hp: 11 });
    expect((await call('story_app_bootstrap')).statData).toMatchObject({ hp: 11 });
  });

  it('rejects stale, duplicate and untagged replies without disturbing a newer turn', async () => {
    const stale = hookTurnId(pre('请求A'));
    expect(stale).toBeDefined();
    const newSlot = await call('story_app_new_chat_slot');
    const pending = hookTurnId(pre('请求B'));
    expect(pending).toBeDefined();
    expect(pending).not.toBe(stale);
    for (const turnId of [stale, undefined]) {
      expect((await tool('story_commit_turn', {turnId, narrative:'串档内容', affectionDelta:9})).isError).toBe(true);
    }
    await call('story_commit_turn', {turnId:pending, narrative:'正确回复B'});
    expect((await tool('story_commit_turn', {turnId:pending, narrative:'重复写入'})).isError).toBe(true);
    const current = await call('story_app_bootstrap');
    expect(current.activeChatSlot).toBe(newSlot.activeChatSlot);
    expect(current.storyTurns).toHaveLength(1);
    expect(current.storyTurns[0]).toMatchObject({userMessage:'请求B', narrative:'正确回复B', statsSnapshot:{affection:0}});
    expect(log.readTurns('hero')).toEqual([]);
    await call('story_app_switch_chat_slot', {slotId:'default'});
    expect((await tool('story_commit_turn', {turnId:stale, narrative:'切回后仍不能入档'})).isError).toBe(true);
  });

  it('restores all persisted RP state on switching back and on rolling back', async () => {
    const original = {location:'藏书室',inventory:['钥匙'],activeGoals:['找书'],customFields:{天气:'晴'},summary:'抵达图书馆'};
    const first = await call('story_commit_turn',{narrative:'第一轮',...original});
    await call('story_commit_turn',{narrative:'第二轮',inventory:['借书证'],activeGoals:[],summary:''});
    await call('story_app_rollback_turn',{turnId:first.committedTurn.turnId,inclusive:true});
    expect((await call('story_get_state')).state).toMatchObject(original);
    await call('story_app_new_chat_slot');
    await call('story_app_switch_chat_slot',{slotId:'default'});
    expect((await call('story_get_state')).state).toMatchObject(original);
  });

  it('reloads the correct same-card playthrough and does not run the old transcript MVU tail', async () => {
    await call('story_commit_turn',{narrative:'仅A存档记得薰衣草'});
    await call('story_app_new_chat_slot');
    const transcriptPath = path.join(dataDir,'transcript.jsonl');
    fs.writeFileSync(transcriptPath,JSON.stringify({type:'MODEL_OUTPUT',step_index:1,text:'<update>_.set("oldScope", 99);</update>'})+'\n');
    const newTurn = pre('开场B',transcriptPath);
    expect(JSON.stringify(newTurn)).not.toContain('仅A存档记得薰衣草');
    const turnId = hookTurnId(newTurn);
    expect(turnId).toBeDefined();
    expect(storage.getSession(conversationId).statData).not.toHaveProperty('oldScope');
    await call('story_commit_turn',{turnId,narrative:'仅B存档记得玫瑰'});
    await call('story_app_switch_chat_slot',{slotId:'default'});
    const back = JSON.stringify(pre('返回A',transcriptPath));
    expect(back).toContain('仅A存档记得薰衣草');
    expect(back).not.toContain('仅B存档记得玫瑰');
    expect(storage.getSession(conversationId).statData).not.toHaveProperty('oldScope');
  });

  it.each(['self', 'story-writer'] as const)('automatically routes a confirmed %s writer without trusting the latest global handoff', async (writerType) => {
    storage.saveConfig({directorMode:true,directorSubagentType:writerType});
    const dispatch = pre('现代宿主一轮');
    const turnId = storage.getSession('default').lastIssuedCommitId!;
    const lastUserInput = formatWriterDispatch(turnId);
    expect(JSON.stringify(dispatch)).toContain(turnId);
    expect(JSON.stringify(dispatch)).toContain(writerType);
    expect(handleSessionStart({conversationId:'coding',rootConversationId:'coding'},storage)).toEqual({});
    const binding = {conversationId:'known-child',rootConversationId:conversationId};
    expect(JSON.stringify(handleSessionStart({...binding,lastUserInput},storage))).toContain('现代宿主一轮');
    const argumentsForTool = {narrative:'自动绑定写入',mood:'轻松'};
    const lazy = {name:'call_mcp_tool',args:{
      ServerName:'tavern-in-agy_tavern-in-agy',ToolName:'story_commit_turn',Arguments:argumentsForTool,
    }};
    expect(handlePreToolUse({conversationId,toolCall:{name:'call_mcp_tool',args:{ServerName:'tavern-in-agy_tavern-in-agy',ToolName:'story_open_panel',Arguments:{}}}},storage)).toEqual({decision:'allow'});
    expect(handlePreToolUse({conversationId:'unknown-child',rootConversationId:conversationId,toolCall:lazy},storage)).toEqual({decision:'allow'});
    expect(handlePreToolUse({...binding,toolCall:{...lazy,args:{...lazy.args,ToolName:'story_get_state'}}},storage)).toEqual({decision:'allow'});
    const eager = {name:'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn',args:argumentsForTool};
    expect(handlePreToolUse({...binding,toolCall:eager},storage)).toEqual({decision:'allow',overwrite:{turnId}});
    const result = handlePreToolUse({...binding,toolCall:lazy},storage);
    expect(result).toEqual({decision:'allow',overwrite:{Arguments:{...argumentsForTool,turnId}}});
    await call('story_commit_turn',result.overwrite!.Arguments as Record<string,unknown>);
    pre('下一轮，不应被旧稿占用');
    expect(handlePreToolUse({...binding,toolCall:lazy},storage).decision).toBe('deny');
    expect((await tool('story_commit_turn',{turnId,narrative:'迟来的旧稿'})).isError).toBe(true);
    expect(log.readTurns('hero')).toHaveLength(1);
    expect(log.readTurns('hero')[0].narrative).toBe('自动绑定写入');
  });

  it('cancels only its own sidebar submission and prevents late wakeups or commits from taking the retry', async () => {
    storage.saveConfig({directorMode:true});
    const first = 'aa9d8b03-f83a-49fa-9690-57c013c1686f';
    const next = 'bd8765bd-0101-4d5f-9dff-74066ef004cd';
    const signal = (submissionId: string) => `第 #1 楼 · 开始演绎 [${submissionId}]`;
    await call('story_app_stage_director_input',{submissionId:first,text:'重复文本'});
    pre(signal(first));
    const staleTurnId = storage.getSession('default').lastIssuedCommitId!;
    const oldChild = {conversationId:'old-writer',rootConversationId:conversationId};
    handleSessionStart({...oldChild,lastUserInput:formatWriterDispatch(staleTurnId)},storage);
    expect((await call('story_app_cancel_submission',{submissionId:first})).canceled).toBe(true);
    expect((await tool('story_commit_turn',{turnId:staleTurnId,narrative:'已取消旧稿'})).isError).toBe(true);
    await call('story_app_stage_director_input',{submissionId:next,text:'重复文本'});
    expect(pre(signal(first))).toEqual({});
    expect((await call('story_app_cancel_submission',{submissionId:first})).canceled).toBe(false);
    pre(signal(next));
    const newTurnId = storage.getSession('default').lastIssuedCommitId!;
    expect(newTurnId).not.toBe(staleTurnId);
    expect(handleSessionStart({
      conversationId:'delayed-old-child',rootConversationId:conversationId,lastUserInput:formatWriterDispatch(staleTurnId),
    },storage)).toEqual({});
    const child = {conversationId:'new-writer',rootConversationId:conversationId};
    handleSessionStart({...child,lastUserInput:formatWriterDispatch(newTurnId)},storage);
    const toolCall = {name:'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn',args:{narrative:'重发成功'}};
    expect(handlePreToolUse({...oldChild,toolCall},storage).decision).toBe('deny');
    const result = handlePreToolUse({...child,toolCall},storage);
    await call('story_commit_turn',{...toolCall.args,...result.overwrite});
    expect(log.readTurns('hero').map(turn=>turn.narrative)).toEqual(['重发成功']);
  });

  it('numbers the sidebar trigger signal from the whole story log, not the 200-turn window', async () => {
    const submissionId = 'aa9d8b03-f83a-49fa-9690-57c013c1686f';
    expect((await call('story_app_stage_director_input', { submissionId, text: '第一句' })).nextTurnIndex).toBe(1);
    for (let i = 1; i <= 205; i++) log.appendTurn('hero', { narrative: `第${i}轮` });

    const boot = await call('story_app_bootstrap');
    expect(boot.storyTurns).toHaveLength(200);
    expect(boot.storyTurns.at(-1).index).toBe(205);

    const staged = await call('story_app_stage_director_input', { submissionId, text: '继续' });
    expect(staged.nextTurnIndex).toBe(206);
    // The number must agree with the index the next commit actually gets.
    const turnId = hookTurnId(pre(`第 #${staged.nextTurnIndex} 楼 · 开始演绎 [${submissionId}]`));
    const committed = await call('story_commit_turn', { turnId, narrative: '第206轮' });
    expect(committed.committedTurn.index).toBe(206);

    // Prompt-only staging carries no input and needs no floor number.
    expect((await call('story_app_stage_director_input', { promptsOnly: true })).nextTurnIndex).toBeUndefined();
  });

  it('answers [BUDGET_EXHAUSTED] instead of another job once the turn dispatch budget is spent', async () => {
    const shared = storage.getSession('default');
    shared.pendingAnalyzerQueue = [1, 2, 3].map((i) => ({
      jobId: `anl-manual-${i}`, storyKey: 'hero', cardId: 'hero', presetId: 'default', taskKey: 'task_1',
      displayName: `任务${i}`, source: 'manual' as const, endOrdinal: 1, createdAt: Date.now(),
    }));
    shared.analyzerDispatchCount = 6;
    storage.saveSession(shared);

    const pulled = await tool('story_get_state', { pullAnalyzerJob: true });
    expect(pulled.isError).not.toBe(true);
    const text = (pulled.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(text).toContain('[REMAINING:3]');
    expect(text).toContain('[BUDGET_EXHAUSTED]');
    expect((pulled.structuredContent as Record<string, unknown>).analyzerJob).toBeNull();
    // Nothing is lost: the jobs wait for the next turn.
    expect(storage.getSession('default').pendingAnalyzerQueue).toHaveLength(3);

    // The commit reply carries the same tag, so the director stops without one more dispatch.
    const commitReply = await tool('story_update_state', { analysisCommit: { jobId: 'anl-manual-1', content: 'x' } });
    expect((commitReply.content as Array<{ text?: string }>)[0]?.text ?? '').toContain('[REMAINING:3] [BUDGET_EXHAUSTED]');

    // A new turn clears the budget, so the same pull no longer reports the cap.
    const next = storage.getSession('default');
    beginTurnHandoff(next, storage.getConfig(), 'hero', '下一轮输入');
    storage.saveSession(next);
    const again = await tool('story_get_state', { pullAnalyzerJob: true });
    const againText = (again.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(againText).not.toContain('[BUDGET_EXHAUSTED]');
    expect((again.structuredContent as Record<string, any>).dispatchBudget).toMatchObject({ used: 0, limit: 6, exhausted: false });
  });

  it('leaves the second IM message queued while the director writer owns its first turn', async () => {
    storage.saveConfig({directorMode:true, writerCommitMode:'mcp_tool', imBridge:resolveImBridgeConfig({
      enabled:true, inboundEnabled:true, inboundMode:'relay', outboundEnabled:false,
    })});
    pre('导演中的一轮');
    const writer = handleSessionStart({conversationId:'writer'}, storage);
    expect(JSON.stringify(writer)).toContain('导演中的一轮');
    enqueueInboundImMessage(storage,{id:'fixture',provider:'telegram',chatId:'demo', messageId:'1',text:'第二句话',receivedAt:Date.now()});
    expect(isDirectorBusy(storage)).toBe(true);
    expect(popNextReadyInboundMessage(storage)).toBeNull();
    expect((await call('story_app_im_poll_inbox',{takeMessage:true})).message).toBeNull();
    await call('story_commit_turn',{turnId:hookTurnId(writer),narrative:'已完成第一轮'});
    expect((await call('story_app_im_poll_inbox',{takeMessage:false})).message).toBeNull();
    expect(storage.getImRuntime().pendingQueue).toHaveLength(1);
    expect((await call('story_app_im_poll_inbox',{takeMessage:true})).message?.text).toBe('第二句话');
    expect(popNextReadyInboundMessage(storage)).toBeNull();
  });
});
