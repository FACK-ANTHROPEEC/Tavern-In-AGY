import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { resolvePeriodicAnalyzerConfig, resolvePlotPlannerConfig, resolveTableDatabaseConfig } from '../src/core/types.js';
import { prose, root, story, writer, writerFixture } from './mcp-once.fixture.js';

const restart = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n' +
  '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-01-01T10:00:02Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] ' +
  'All your subagents and background tasks have been stopped due to server restart. ' +
  'If you want a subagent to continue working, it needs to be revived by sending it a new message. ' +
  'If resuming work, please check on status and restart as needed.\n</SYSTEM_MESSAGE>';

const desktopInput = (text: string) => '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>\n' +
  '<ADDITIONAL_METADATA>\nThe current local time is: 2026-01-01T18:00:00+08:00.\n</ADDITIONAL_METADATA>';
const desktopHook = (text: string) =>
  'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n' +
  '<SYSTEM_MESSAGE>\nThe following system message was injected by a PreInvocation hook:\n' + text + '\n</SYSTEM_MESSAGE>';

// Simulate the host by performing the action in the actual router message, not by
// sharing its implementation with the parser. Desktop JSON-quotes string arguments.
function afterDispatch(marker: string, step = 1, desktop = false, notice = '') {
  const reuse = marker.includes('Turn Router · Reuse');
  const name = reuse ? 'send_message' : 'invoke_subagent';
  const args: Record<string, string> = {};
  for (const [, key, value] of marker.matchAll(/(TypeName|Role|Model|Prompt|Recipient|Message)=("(?:[^"\\]|\\.)*")/g)) {
    args[key] = desktop ? value : JSON.parse(value);
  }
  const call: { name: string; args: Record<string, unknown> } = { name, args };
  const body = reuse ? `Message sent to "${writer}".` :
    'Created the following subagent:\n' + JSON.stringify({ conversationId: writer }) +
    '\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.';
  const router = { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', status: 'DONE', step_index: ++step, content: marker };
  const extra = notice ? [{ ...router, source: 'SYSTEM', step_index: ++step, content: notice }] : [];
  const plan = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: ++step, tool_calls: [call] };
  const result = { type: 'GENERIC', source: 'MODEL', status: 'DONE', step_index: ++step,
    content: 'Created At: 10:00\nCompleted At: 10:01\n' + body };
  return { router, plan, result, args, rows: [router, ...extra, plan, result] };
}

describe('director after a single MCP dispatch', () => {
  const f = writerFixture();

  it('lets the desktop deliver idle after the receipt hook and dispatch the next sidebar turn', async () => {
    for (const [floor, step] of [[1, 1], [2, 8]]) {
      const submissionId = randomUUID();
      const text = '走到灯塔旁，数到 ' + floor;
      const staged = await f.call('story_app_call', { action: 'story_app_stage_director_input', params: {
        text, submissionId, paneId: 'test-pane', source: 'ui',
        expected: { cardId: story, chatSlot: 'default', turnId: f.log.readTurns(story).at(-1)?.turnId ?? null },
      } });
      expect(staged.isError).not.toBe(true);
      const signal = '第 #' + floor + ' 楼 · 开始演绎 [' + submissionId + ']';
      f.append(f.user(step, desktopInput(signal)));
      const marker = f.pre(root, signal).injectSteps![0].systemMessage.systemMessage;
      expect(marker).toContain(floor === 1 ? 'invoke_subagent' : 'send_message');
      const event = afterDispatch(marker, step, true);
      event.router.content = desktopHook(marker);
      f.append(...event.rows);
      expect(f.pre(root, signal)).toEqual({ terminationBehavior: 'terminate' });
      if (floor === 1) f.boot();
      else expect(JSON.stringify(f.pre(writer))).toContain('Current Story Turn');
      await f.commit();
      expect(f.pre(writer)).toEqual({ terminationBehavior: 'terminate' });

      // On desktop 2.43.1 the host publishes idle AFTER PreInvocation. The
      // transcript still ends in the dispatch result when the parent wakes.
      const done = f.pre(root, signal);
      expect(done.terminationBehavior).toBeUndefined();
      const note = done.injectSteps![0].systemMessage.systemMessage;
      expect(note).toContain('第 #' + floor + ' 楼已保存');
      expect(note).not.toContain(prose);
      f.append({ ...event.router, step_index: step + 4, content: desktopHook(note) },
        { ...event.router, step_index: step + 5, source: 'SYSTEM', content: 'Subagent ' + writer + ' went idle' },
        { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: step + 6, content: '已保存' });
      expect(f.log.readTurns(story).at(-1)?.userMessage).toBe(text);
      expect(f.pre()).toEqual({});
    }
    expect(f.log.readTurns(story)).toHaveLength(2);
  });

  it('skips the same dispatch at most once if the commit beats the parent callback', async () => {
    for (const step of [1, 11]) {
      const event = afterDispatch(f.dispatch(step), step, true);
      f.append(...event.rows);
      if (step === 1) f.boot();
      else expect(JSON.stringify(f.pre(writer))).toContain('Current Story Turn');
      await f.commit();
      expect(f.pre()).toEqual({ terminationBehavior: 'terminate' });
      expect(f.pre()).toEqual({});
      const command = step === 1 ? event.args.Prompt : event.args.Message;
      expect(f.pre(writer, command)).toEqual({ terminationBehavior: 'terminate' });
      const done = f.pre();
      expect(done.terminationBehavior).toBeUndefined();
      expect(JSON.stringify(done)).toContain(step === 1 ? '第 #1 楼已保存' : '第 #2 楼已保存');
      expect(f.pre()).toEqual({});
    }
  });

  it('allows failure delivery on an unchanged transcript after a rejected save', () => {
    f.append(...afterDispatch(f.dispatch()).rows);
    expect(f.pre().terminationBehavior).toBe('terminate');
    f.boot();
    expect(f.tool({ narrative: ' ' }).decision).toBe('deny');
    expect(f.pre()).toEqual({});
    expect(f.pre()).toEqual({});
    expect(f.log.readTurns(story)).toHaveLength(0);
  });

  it.each(['wrapped', 'mismatched input', 'extra metadata', 'extra instruction', 'tool error', 'extra call'])(
    'checks the complete desktop record when lastUserInput is empty (%s)', variant => {
      const input = '等一等\n继续';
      const request = desktopInput(variant === 'mismatched input' ? '停止' : input);
      const content = variant === 'extra metadata' ? request.replace('</ADDITIONAL_METADATA>', 'stop\n</ADDITIONAL_METADATA>') : request;
      f.append(f.user(1, content.replaceAll('\n', '\r\n')));
      const marker = f.pre(root, input).injectSteps![0].systemMessage.systemMessage;
      const event = afterDispatch(marker, 1, true, restart);
      event.router.content = desktopHook(variant === 'extra instruction' ? marker + '\nstop' : marker).replaceAll('\n', '\r\n');
      if (variant === 'tool error') Object.assign(event.plan.tool_calls[0], { is_error: true });
      if (variant === 'extra call') event.plan.tool_calls.push(event.plan.tool_calls[0]);
      f.append(...event.rows);
      expect(f.pre().terminationBehavior).toBe(variant === 'wrapped' ? 'terminate' : undefined);
    },
  );

  it.each(['CLI', 'desktop', 'restart'])('ends one empty %s parent call, then delivers the saved floor across reuse', async transport => {
    f.storage.saveConfig({ writerModel: 'pro' });
    for (const step of [1, 11]) {
      const marker = f.dispatch(step);
      const event = afterDispatch(marker, step, transport !== 'CLI', transport === 'restart' ? restart : '');
      expect(marker).toContain(step === 1 ? 'Model="pro"' : `Recipient="${writer}"`);
      expect(marker).toContain('story_commit_turn');
      expect(marker).not.toContain('Story Background Analyzer');
      expect(marker.length).toBeLessThan(420);
      f.append(...event.rows);
      if (step === 1 && transport === 'desktop') f.boot();
      const before = f.shared();
      expect(f.pre(root, '继续')).toEqual({ terminationBehavior: 'terminate' });
      expect(f.shared()).toEqual(before);
      expect(f.pre().terminationBehavior).toBeUndefined();
      if (step === 1 && transport !== 'desktop') f.boot();
      const command = step === 1 ? event.args.Prompt : event.args.Message;
      const childInput = transport === 'CLI' ? command : JSON.parse(command);
      if (step !== 1) expect(JSON.stringify(f.pre(writer, childInput))).toContain('Current Story Turn');
      await f.commit();
      expect(f.pre(writer, childInput)).toEqual({ terminationBehavior: 'terminate' });
      expect(JSON.stringify(f.pre())).toContain(step === 1 ? '第 #1 楼已保存' : '第 #2 楼已保存');
      expect(f.pre()).toEqual({});
    }
    expect(f.shared().writerLease?.turnsServed).toBe(2);
    expect(f.log.readTurns(story)).toHaveLength(2);
  });

  it.each([true, false])('checks the side-pane submission before the writer consumes it, current=%s', async current => {
    const submissionId = randomUUID();
    const staged = await f.call('story_app_call', { action: 'story_app_stage_director_input', params: {
      text: '走到灯塔旁', submissionId, paneId: 'test-pane', source: 'ui',
      expected: { cardId: story, chatSlot: 'default', turnId: null },
    } });
    expect(staged.isError).not.toBe(true);
    const marker = f.dispatch(1, `第 #1 楼 · 开始演绎 [${submissionId}]`);
    f.append(...afterDispatch(marker).rows);
    if (!current) f.storage.saveSession({ ...f.shared(), stagedSubmissionId: randomUUID() });
    expect(f.pre().terminationBehavior).toBe(current ? 'terminate' : undefined);
    expect(f.shared().stagedSidePaneInput).toBe('走到灯塔旁');
  });

  it.each(['batch', 'error', 'flagged error', 'unrecognized reply', 'wrong model', 'wrong turn', 'gap', 'changed router',
    'new input', 'new slot', 'unknown notice', 'bad JSON', 'different root', 'stale stamp', 'command',
    'different writer', 'new job', 'wrong tool', 'changed mode', 'oversize tail', 'wrong input hash', 'flagged tool'])(
    'keeps the normal parent invocation for %s', change => {
      const marker = f.dispatch();
      const e = afterDispatch(marker, 1, false, change === 'unknown notice' ? restart + ' changed' : '');
      if (change === 'batch') e.plan.tool_calls.push(e.plan.tool_calls[0]);
      if (change === 'flagged error') Object.assign(e.result, { isError: true });
      if (change === 'flagged tool') Object.assign(e.plan.tool_calls[0], { isError: true });
      if (change === 'wrong input hash') f.storage.saveSession({ ...f.storage.getSession(root), lastUserInputHash: 'stale' });
      if (change === 'error') e.result.status = 'ERROR';
      if (change === 'unrecognized reply') e.result.content += ' failed';
      if (change === 'wrong model') e.args.Model = 'flash_lite';
      if (change === 'wrong tool') e.plan.tool_calls[0].name = 'other_tool';
      if (change === 'different writer') {
        f.boot();
        e.result.content = e.result.content.replace(writer, randomUUID());
      }
      if (change === 'oversize tail') e.result.content = e.result.content.replace('10:00', 'a'.repeat(65536));
      if (change === 'wrong turn') e.args.Prompt = e.args.Prompt.replace(f.turn(), randomUUID());
      if (change === 'gap') e.result.step_index++;
      if (change === 'changed router') e.router.content = 'unrelated';
      f.append(...e.rows);
      if (change === 'new input') f.append(f.user(6));
      if (change === 'new slot') f.storage.saveConfig({ activeChatSlots: { [story]: 'elsewhere' } });
      if (change === 'changed mode') f.storage.saveConfig({ writerCommitMode: 'mcp_tool' });
      if (change === 'new job') f.storage.saveSession({ ...f.shared(), pendingAnalyzerQueue: [{
        storyKey: story, cardId: story, presetId: '', jobId: 'job', taskKey: 'archive', source: 'manual',
        displayName: 'Archive', endOrdinal: 1, createdAt: Date.now(),
      }] });
      if (change === 'bad JSON') fs.appendFileSync(f.transcript(), '{');
      if (change === 'stale stamp') f.storage.saveSession({ ...f.storage.getSession(root), lastDispatchedUserStep: '99|old' });
      const output = handlePreInvocation({
        conversationId: root, rootConversationId: change === 'different root' ? 'foreign' : root,
        transcriptPath: f.transcript(), lastUserInput: change === 'command' ? '/rp off' : '',
      }, f.storage);
      expect(output.terminationBehavior).toBeUndefined();
      expect(f.log.readTurns(story)).toHaveLength(0);
    },
  );

  it.each(['request', 'reply'])('never skips on a mismatched send_message %s', async part => {
    f.dispatch();
    f.boot();
    await f.commit();
    f.pre(writer);
    f.pre();
    const event = afterDispatch(f.dispatch(11), 11);
    expect(event.args.Recipient).toBe(writer);
    if (part === 'request') event.args.Recipient = randomUUID();
    else event.result.content = event.result.content.replace(writer, randomUUID());
    f.append(...event.rows);
    expect(f.pre()).toEqual({});
  });

  it('gives a fast save priority over the empty wait and dispatches only a real analysis job', async () => {
    f.storage.saveConfig({
      tableDatabase: resolveTableDatabaseConfig({ enabled: true, autoUpdateFrequency: 1 }),
      periodicAnalyzer: resolvePeriodicAnalyzerConfig({ executor: 'subagent', subagentModel: 'flash_lite' }),
    });
    const marker = f.dispatch();
    f.append(...afterDispatch(marker).rows);
    f.boot();
    await f.commit();
    expect(f.pre()).toEqual({});
    expect(f.pre(writer)).toEqual({ terminationBehavior: 'terminate' });
    const receipt = f.pre().injectSteps?.[0]?.systemMessage.systemMessage;
    expect(receipt).toContain('第 #1 楼已保存');
    expect(receipt).toContain('TypeName="story-analyzer"');
    expect(receipt).toContain('Model="flash_lite"');
    expect(receipt).toContain('[STORY_BG_JOB]');
    expect(receipt).toContain('[BUDGET_EXHAUSTED]');
    expect(f.pre()).toEqual({});
    expect(f.shared().pendingAnalyzerQueue?.length).toBeGreaterThan(0);
  });

  it.each(['desktop', 'plain', 'wrong writer', 'extra target', 'missing result', 'failed retirement',
    'failed creation', 'old id', 'out of order', 'wrong action'])('checks both writer replacement results (%s)', async variant => {
    f.storage.saveConfig({ writerLeaseMaxTurns: 1 });
    f.dispatch();
    f.boot();
    await f.commit();
    f.pre(writer);
    f.pre();
    const desktop = variant !== 'plain';
    f.append(f.user(11, desktop ? desktopInput('继续') : '继续'));
    const marker = f.pre(root, '继续').injectSteps![0].systemMessage.systemMessage;
    expect(marker).toContain('Turn Router · Replace');
    expect(marker).toContain('ConversationIds=["' + writer + '"]');
    const e = afterDispatch(marker, 11, desktop, desktop ? restart : '');
    if (desktop) e.router.content = desktopHook(marker);
    const ids = [variant === 'wrong writer' ? randomUUID() : writer];
    if (variant === 'extra target') ids.push(randomUUID());
    const action = variant === 'wrong action' ? 'list' : 'kill';
    const retire = { name: 'manage_subagents', args: {
      Action: desktop ? JSON.stringify(action) : action, ConversationIds: desktop ? JSON.stringify(ids) : ids,
    } };
    e.plan.tool_calls.unshift(retire);
    if (variant === 'out of order') e.plan.tool_calls.reverse();
    const retired = { ...e.result, content: 'Created At: 10:00\nCompleted At: 10:01\n' +
      'Successfully killed 1 subagent(s) and their descendants.\nKilled roles: Story Turn Writer' };
    if (variant === 'failed retirement') retired.content = 'Failed to kill subagent';
    if (variant === 'failed creation') e.result.content = 'Failed to create subagent';
    if (variant !== 'old id') e.result.content = e.result.content.replace(writer, randomUUID());
    e.result.step_index++;
    f.append(...e.rows.slice(0, -1), retired);
    if (variant !== 'missing result') f.append(e.result);
    const success = variant === 'desktop' || variant === 'plain';
    expect(f.pre().terminationBehavior).toBe(success ? 'terminate' : undefined);
    expect(f.pre().terminationBehavior).toBeUndefined();
  });

  it('keeps normal waiting when the planned retirement is missing', async () => {
    f.storage.saveConfig({ writerLeaseMaxTurns: 1 });
    f.dispatch();
    f.boot();
    await f.commit();
    f.pre(writer);
    f.pre();
    const marker = f.dispatch(11);
    expect(marker).toContain('Turn Router · Replace');
    expect(marker).toContain(`manage_subagents(Action="kill", ConversationIds=["${writer}"])`);
    f.append(...afterDispatch(marker, 11).rows);
    expect(f.pre()).toEqual({});
  });

  it('keeps the full router on a planning turn', () => {
    f.storage.saveConfig({ plotPlanner: resolvePlotPlannerConfig({ enabled: true }) });
    expect(f.dispatch()).toContain('Two-Stage Plot');
  });

  it.each(['mcp_tool', 'plain_text_stop_hook'] as const)('leaves %s untouched', writerCommitMode => {
    f.storage.saveConfig({ writerCommitMode });
    const marker = f.dispatch();
    expect(marker).toContain('wait for completion');
    f.append(...afterDispatch(marker).rows);
    expect(f.pre()).toEqual({});
  });
});
