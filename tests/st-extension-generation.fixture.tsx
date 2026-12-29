import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@modelcontextprotocol/ext-apps';
import { AppView } from '../src/ui/App';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const context = () => (window as any).SillyTavern.getContext();
const input = () => document.getElementById('send_textarea') as HTMLTextAreaElement;
const helper = () => document.querySelector<HTMLIFrameElement>('iframe[title="MVU Zod Background Sandbox"]')?.contentWindow as any;
let client: any;
let boot: any;
let mode = '';
let release: () => void;
let state: any;
const extension = `
  import { setExtensionPrompt, extension_prompt_types, chat, messageFormatting } from '../../../../script.js';
  import * as script from '../../../../script.js';
  import { getContext } from '../../../../scripts/extensions.js';
  const p = window.generationProbe;
  p.formatters = [messageFormatting, script.messageFormatting];
  p.uploadHeaders = () => script.getRequestHeaders({ omitContentType: true });
  const ctx = getContext();
  p.saveReply = ctx.saveChat;
  p.bindBooks = () => {
    const api = window.TavernHelper;
    p.deleteEntries = api.deleteLorebookEntries.bind(api);
    p.replaceBook = api.replaceWorldbook.bind(api);
    return api === window.TavernHelper && api.getWorldbook === api.getWorldbook;
  };
  const on = (name, fn) => ctx.eventSource.on(ctx.eventTypes[name], fn);
  on('APP_READY', () => { p.ready = true; });
  on('GENERATION_STARTED', async (type, options, dryRun) => {
    p.events.push(type);
    if (dryRun || !options.signal) p.badOptions = true;
    await Promise.resolve();
    setExtensionPrompt('test', 'native {{char}}', extension_prompt_types.IN_CHAT, 1, true, 2);
  });
  on('MESSAGE_SENT', id => { p.events.push('user' + id); p.sentRow = chat[id]?.mes; });
  on('CHAT_CHANGED', () => {
    p.switchedRow = chat[0]?.mes;
    (p.switches ??= []).push([getContext().chatId, typeof window.TavernHelper?.getWorldbook]);
  });
  on('CHAT_COMPLETION_PROMPT_READY', payload => {
    p.events.push('prompt');
    p.chat = structuredClone(payload.chat);
    payload.chat.push({role:'system',content:'from-prompt'});
  });
  on('CHAT_COMPLETION_SETTINGS_READY', request => {
    p.events.push('settings');
    request.messages = structuredClone(request.messages);
  });
  on('MESSAGE_RECEIVED', (id, type) => {
    p.events.push('reply' + id + type);
    p.receivedRow = chat[id]?.mes;
  });
  on('GENERATION_ENDED', length => p.events.push('end' + length));
  on('GENERATION_STOPPED', () => p.events.push('stopped'));
  window.probeInterceptor = (chat, size, abort, type) => {
    p.events.push('intercept');
    if (p.abort) return abort(true);
    chat.push({role:'system',content:'from-interceptor'});
  };
`;
const activeHelper = `
  window.installRequestHook = () => {
    const previous = parent.fetch;
    const hook = (...args) => {
      window.requestCount++;
      return previous(...args);
    };
    window.requestCount = 0;
    parent.fetch = hook;
    return parent.fetch === hook;
  };
  window.starts = 0;
  eventOn(tavern_events.GENERATION_STARTED, () => {
    window.starts++;
    injectPrompts([{id:'local',content:'from-helper'}]);
  });`;

const mixedHelper = `
  eventOn(tavern_events.CHAT_COMPLETION_PROMPT_READY, payload => {
    payload.chat[0].content = payload.chat[0].content.slice(1);
    payload.chat.splice(1, 0, {role:'system',content:'local addition'});
  });
  eventOn(tavern_events.CHAT_COMPLETION_SETTINGS_READY, request => {
    window.helperRows = request.messages.map(m => m.content);
    request.messages = request.messages.map(m => ({...m}));
    request.messages[2].content = 'before input ' + request.messages[2].content;
  });`;

Object.assign(App.prototype, {
  async connect() { client = this; }, async close() {}, getHostCapabilities() { return { message: {} }; },
  getHostContext() { return {}; }, async sendSizeChanged() {},
  async sendMessage(message: any) {
    state.sends.push(message.content[0].text);
    return { isError: mode === 'failure' };
  },
  async callServerTool(req: any) {
    const { action, params } = req.arguments;
    let result = boot;
    if (action === 'story_app_get_extension_settings') {
      if (mode === 'cold') await wait(750);
      result = { settings: {} };
    }
    if (action === 'story_app_save_extension_settings') result = { ok: true };
    if (action === 'story_app_edit_turn') {
      state.edit = params;
      result = { ...boot, saved: true, storyRevision: 'changed',
        storyTurns: [{ index: 1, turnId: 'new', userMessage: 'probe', narrative: params.narrative }] };
    }
    if (action === 'story_app_get_card_frontend') result = {
      cardId: 'A', cardName: 'Test', customExtensions: {}, charData: { name: 'Test' },
      helperScripts: boot.cards[0].helperScripts, htmlTemplates: [],
      worldbooks: mode === 'switch' ? [{ name: 'Test book', entries: [{ uid: 1, name: 'keep' }, { uid: 2, name: 'remove' }] }] : [],
      worldbookNames: [],
    };
    if (action === 'story_app_managed_extension') result = {
      ok: true, entryJsFile: 'index.js', modules: { 'index.js': extension },
    };
    if (action === 'story_app_stage_director_input') {
      state.stages.push(params);
      if (mode === 'switch' || mode === 'cancel') await new Promise<void>(resolve => { release = resolve; });
      result = { ok: true, nextTurnIndex: 1 };
    }
    if (action === 'story_app_set_chat_variables') {
      state.beforeSwitch = params;
      result = { saved: true };
    }
    if (action === 'story_app_new_chat_slot') {
      state.receivedBeforeSwitch = Boolean(state.beforeSwitch);
      result = { ...boot, activeChatSlot: 'other' };
    }
    if (action === 'story_app_cancel_submission') {
      state.cancels.push(params.submissionId);
      result = { canceled: true };
    }
    return { structuredContent: result };
  },
});
function check(value: unknown, label: string) {
  if (!value) throw Error(mode + ': ' + label + ' ' + JSON.stringify(state) + ' ' + document.body.innerText.slice(-300));
}
async function until(test: () => unknown) {
  for (let i = 0; i < 160; ++i) { if (test()) return; await wait(25); }
  check(false, 'timeout ' + String(test));
}

async function scenario(name: string) {
  mode = name;
  (window as any).generationProbe = state = { events: [], stages: [], sends: [], cancels: [], abort: mode === 'abort' };
  const scripts = ['empty', 'both', 'legacy'].includes(mode) ? [{
    id: 'example', name: 'example', enabled: true,
    content: (mode !== 'empty' ? activeHelper : '') + (mode === 'both' ? mixedHelper : '') + 'window.loadedProbe=true;',
  }] : [];
  if (mode === 'switch') scripts.push({ id: 'global', name: 'global', enabled: true, content: 'window.loadedProbe=true;' });
  const directorMode = mode === 'both';
  boot = {
    config: { enabled: true, directorMode, activeCardId: 'A', userName: 'User', allowHostDomHelperMount: true },
    cards: [{ id: 'A', name: 'Test', hasFrontendHtml: true, hasHelperScripts: !!scripts.length, helperScripts: scripts, firstMessage: 'Start' }],
    sessionState: { affection: 0, inventory: [] }, latestOptions: [], presets: [], lorebooks: [], storyTurns: [],
    statData: {}, scopedVariables: { chat: {} }, activeChatSlot: 'slot', activeDisplayRegexScripts: [],
    globalHelperScripts: mode === 'switch' ? scripts : [],
    managedExtensions: mode === 'legacy' ? [] : [{ id: 'probe', enabled: true, version: '1.0.0', jsFile: 'index.js',
      generateInterceptor: 'probeInterceptor', sizeBytes: 100, displayName: 'Probe' }],
  };
  const root = createRoot(document.getElementById('root')!);
  root.render(<AppView />);
  await until(() => (state.ready || mode === 'legacy' || mode === 'cold') && input() && (!scripts.length || helper()?.loadedProbe));
  await wait(125);
  if (mode === 'switch') check(state.bindBooks(), 'unstable helper references');
  if (mode === 'both') {
    const original = window.fetch;
    try {
      check(helper().installRequestHook(), 'helper cannot recognize its own request hook');
      const inner = window.fetch;
      window.fetch = (...args) => inner(...args);
      const res = await window.fetch('/csrf-token');
      check(res.ok && helper().requestCount === 1, 'layered request failed to reach host exactly once');
      const { token } = await res.json();
      const headers = state.uploadHeaders();
      check(token && headers['X-CSRF-Token'] === token && !('Content-Type' in headers), 'invalid upload headers');
      check(context().getRequestHeaders()['X-CSRF-Token'] === token &&
        helper().getRequestHeaders()['X-CSRF-Token'] === token, 'inconsistent local token');
    } finally {
      window.fetch = original;
    }
  }
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'probe');
  input().dispatchEvent(new Event('input', { bubbles: true }));
  await wait(65);
  document.getElementById('send_but')!.click();
  if (mode === 'abort') {
    await until(() => state.events.includes('stopped') && input()?.value === 'probe');
    check(!state.stages.length && !state.sends.length, 'aborted send escaped');
  } else {
    await until(() => state.stages.length || state.sends.length);
    check(state.stages.length === 1, 'sent without waiting for extension activation');
    const stage = state.stages[0];
    check(stage.expected.cardId === 'A' && stage.expected.chatSlot === 'slot' && stage.expected.turnId === null, 'wrong scope');
    if (mode === 'switch' || mode === 'cancel') {
      if (mode === 'switch') {
        boot = { ...boot, activeChatSlot: 'different' };
        await client.ontoolresult({ structuredContent: boot });
        await until(() => context().chatId === 'different');
        await until(() => input() && helper()?.loadedProbe && (window as any).EjsTemplate?.enabled);
        await until(() => state.switches?.length);
        check(state.switches.length === 1 && state.switches[0].join() === 'different,function',
          'the new chat must expose its helper APIs at CHAT_CHANGED');
        await state.deleteEntries('Test book', [2]);
        const entries = await helper().TavernHelper.getWorldbook('Test book');
        check(entries.length === 1 && entries[0].name === 'keep', 'cached edit reached a detached worldbook cache');
        let rejected = false;
        try { await state.replaceBook('', [{ uid: 1, name: 'wrong target' }]); } catch { rejected = true; }
        check(rejected, 'cached implicit worldbook write crossed chat');
        check(!Object.keys(context().extensionPrompts).length, 'native prompt crossed chat');
      } else {
        const cancel = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === '取消等待并恢复输入');
        await until(cancel);
        cancel()!.click();
      }
      release();
    }
    if (mode === 'legacy') {
      await until(() => state.sends.length);
      check(stage.injectedPrompts.length === 1 && stage.injectedPrompts[0].content === 'from-helper' &&
        !stage.injectedPrompts[0].native && helper().starts === 1 && state.sends[0] === 'probe', 'legacy helper changed');
    } else if (mode === 'switchAfterSend') {
      await until(() => state.sends.length);
      boot = { ...boot, config: { ...boot.config, activeCardId: 'B' }, cards: [{ id: 'B', name: 'Other', firstMessage: 'New greeting' }] };
      await client.ontoolresult({ structuredContent: boot });
      await until(() => state.cancels.length);
      await until(() => state.switchedRow === 'New greeting');
      check(state.cancels[0] === stage.submissionId && !Object.keys(context().extensionPrompts).length &&
        !state.events.includes('end3'), 'pending turn crossed card');
    } else if (['switch', 'cancel', 'failure'].includes(mode)) {
      await until(() => state.cancels.length);
      check(state.sends.length === (mode === 'failure' ? 1 : 0) && state.cancels[0] === stage.submissionId, 'stale stage');
      if (mode !== 'switch') await until(() => input()?.value === 'probe');
      else check(!input()?.value, 'draft crossed chat');
    } else {
      await until(() => state.sends.length);
      check(!state.badOptions && state.events.join() === 'normal,user1,intercept,prompt,settings', 'dispatch order');
      check(state.chat.map((m: any) => m.content).join() === 'Start,probe,from-interceptor', 'request messages');
      const expected = ['native Test', 'from-interceptor', 'from-prompt'];
      if (mode === 'both') {
        check(helper().starts === 1, 'duplicate iframe events');
        check(helper().helperRows.join() === 'tart,local addition,probe,from-interceptor', 'shared completion messages');
        expected.push('from-helper', 'local addition', 'before input');
      }
      check(stage.injectedPrompts.map((p: any) => p.content).sort().join() === expected.sort().join(), 'prompt count');
      check(state.stages.length === 1 && state.sends.length === 1 && stage.text === 'probe' &&
        (directorMode ? state.sends[0].includes(stage.submissionId) : stage.promptsOnly && state.sends[0] === 'probe'), 'delivery');
      const committedTurn = { index: 1, turnId: 'new', userMessage: 'probe', narrative: 'answer' };
      await client.ontoolresult({ structuredContent: { delta: true, committedTurn } });
      await until(() => state.events.includes('end3'));
      check(document.querySelectorAll('#chat').length === 1 &&
        document.querySelector('#chat > .mes[mesid="1"][is_user="true"] > .mes_block > .mes_text')?.textContent === 'probe' &&
        document.querySelector('#chat > .mes[mesid="2"][is_user="false"] > .mes_block > .mes_text')?.textContent?.includes('answer'),
        'reader message ids differ from the extension chat');
      check(context().extensionSettings.sd?.prompts, 'missing built-in image settings');
      check(state.sentRow === 'probe' && state.receivedRow === 'answer', 'imported chat is stale at message events');
      await client.ontoolresult({ structuredContent: { delta: true, committedTurn } });
      await wait(50);
      check(state.events.slice(5).join() === 'reply2normal,end3' && context().chat.at(-1).mes === 'answer', 'commit events');
      if (mode === 'cold') {
        // 插件可能只在初始化时读取一次上下文。后续的 chat 引用与保存方法必须看到同一条回复。
        await client.ontoolresult({ structuredContent: { ...boot, storyRevision: 'committed', storyTurns: [committedTurn] } });
        await until(() => context().chat.at(-1)?.mes === 'answer');
        await wait(50);
        context().chat.at(-1).mes = 'changed by extension';
        check(await state.saveReply() && state.edit?.turnId === 'new' &&
          state.edit?.expected?.previous === 'answer' && state.edit?.expected?.revision === 'committed' &&
          state.edit?.narrative === 'changed by extension', 'cached save silently skipped the new turn');
      }
      if (mode === 'both') {
        const ctx = context();
        const id = 2;
        const row = ctx.chat[id];
        const target = () => document.querySelector('#chat > .mes[mesid="2"] .mes_text');
        const user = document.querySelector('#chat > .mes[mesid="1"] .mes_text');
        check(row.swipes[row.swipe_id] === row.mes, 'current reply missing from swipes');
        for (const format of [...state.formatters, ctx.messageFormatting]) {
          const element = document.createElement('div');
          element.innerHTML = format('**preview** <img src=x onerror="alert(1)">', row.name, false, false, id);
          check(element.querySelector('strong')?.textContent === 'preview' && !element.querySelector('img'),
            'extension formatter returned unsafe or unformatted text');
        }
        ctx.updateMessageBlock(id, { ...row, extra: { display_text: 'preview' } });
        check(target()?.textContent?.includes('preview') && row.mes === 'answer', 'display update changed saved text');
        ctx.updateMessageBlock(id, row, { rerenderMessage: false });
        check(target()?.textContent?.includes('preview'), 'rerenderMessage false ignored');
        ctx.updateMessageBlock(id, row);
        check(target()?.textContent?.includes('answer') &&
          document.querySelector('#chat > .mes[mesid="1"] .mes_text') === user, 'unexpected adjacent row remount');
        const deletions: number[][] = [];
        ctx.eventSource.on(ctx.eventTypes.MESSAGE_DELETED, (count: number) => deletions.push([count, ctx.chat.length]));
        await client.ontoolresult({ structuredContent: { ...boot, earlierFloorCount: 2 } });
        await until(() => ctx.chat.length === 1);
        check(!deletions.length, 'paged history treated as deletion');
        await client.ontoolresult({ structuredContent: { ...boot, storyTurns: [committedTurn] } });
        await until(() => ctx.chat.length === 3);
        await client.ontoolresult({ structuredContent: { ...boot } });
        await until(() => deletions.length);
        check(JSON.stringify(deletions) === '[[1,1]]', 'deletion event fired against stale rows');
        await client.ontoolresult({ structuredContent: { ...boot, storyTurns: [committedTurn] } });
        await until(() => ctx.chat.length === 3);
        ctx.chat.at(-1).extra = { unsaved: 'note' };
        ctx.chat.at(-1).mes = 'temporary display';
        const newSlot = document.querySelector<HTMLButtonElement>('button[title*="新建一个干净存档"]');
        check(newSlot && !newSlot.disabled, 'slot action missing');
        newSlot!.click();
        await until(() => context().chatId === 'other');
        check(state.receivedBeforeSwitch && state.beforeSwitch.chatSlot === 'slot' &&
          state.beforeSwitch.messages[0].value.extra.unsaved === 'note' &&
          !('mes' in state.beforeSwitch.messages[0].value) && !context().chat[0].extra, 'switch lost message data');
        ctx.updateMessageBlock(0, { mes: 'old slot' });
        check(deletions.length === 1 && !document.querySelector('#chat')?.textContent?.includes('old slot'), 'slot change leaked');
      }
    }
  }
  root.unmount();
  await wait(35);
}
async function run() {
  for (const name of ['cold', 'none', 'empty', 'both', 'legacy', 'abort', 'cancel', 'switch', 'switchAfterSend', 'failure']) await scenario(name);
}
const report = (body: string) => fetch('/result', { method: 'POST', body });
run().then(() => report('ok'), error => report(String(error)));
