import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from '@modelcontextprotocol/ext-apps';
import { AppView } from '../src/ui/App';
import { ReaderToolbar } from '../src/ui/reader/ReaderToolbar';
import styles from '../src/ui/styles.css?inline';
import mobile from '../src/ui/companion-mobile.css?inline';

const boot = {
  config: { enabled: true, activeCardId: 'hero', userName: 'User' },
  cards: [{ id: 'hero', name: 'Test', firstMessage: 'Start' }],
  sessionState: { affection: 0 }, latestOptions: [], presets: [], lorebooks: [], statData: {},
  scopedVariables: { chat: { count: 42 } },
  chatMetadata: { note: 'from old chat' },
  chatSlots: [{ slotId: 'default', label: '存档 1 · 2轮', storyKey: 'hero', revision: 'v1' }],
  activeChatSlot: 'default', storyRevision: 'v1',
  storyTurns: [1, 2].map(index => ({
    index, turnId: 't' + index, userMessage: 'input ' + index, narrative: 'reply ' + index,
  })),
};
const calls: any[] = [];
const visibility: any[] = [];
const slotOps: any[] = [];
let releaseWrite: () => void;
const variableGate = new Promise<void>(resolve => { releaseWrite = resolve; });
let client: App;
const host = {
  async connect(this: App) { client = this; }, async close() {}, getHostCapabilities() { return { message: {} }; },
  getHostContext() { return {}; }, async sendSizeChanged() {},
  async callServerTool(req: any) {
    const { action, params } = req.arguments;
    if (action === 'story_app_pair_history') {
      calls.push({ action, ...params });
      return { structuredContent: { matched: 1 } };
    }
    if (action === 'story_app_rename_chat_slot' || action === 'story_app_duplicate_chat_slot') {
      slotOps.push({ action, ...params });
      const current = { ...boot.chatSlots[0], customName: params.name ?? params.expectedName, label: '夜航 · 2轮' };
      const copy = { ...current, slotId: 'copy', storyKey: 'hero__slot_copy', label: '夜航 副本 · 2轮' };
      const duplicate = action === 'story_app_duplicate_chat_slot';
      return { structuredContent: {
        ...boot, duplicatedSlotId: duplicate ? copy.slotId : undefined, chatSlots: duplicate ? [current, copy] : [current],
      } };
    }
    if (action === 'story_app_set_scoped_vars' && params.data?.count === 44) {
      slotOps.push({ action, ...params });
      await variableGate;
      return { content: [] };
    }
    if (action === 'story_app_set_hidden_turns') {
      visibility.push(params);
      const hidden = params.hidden;
      return { structuredContent: {
        ...boot, hiddenTurnCount: hidden ? 1 : 0, hiddenChangedCount: 1, hiddenChangedIndices: [1],
        storyRevision: hidden ? 'hidden' : 'v1',
        storyTurns: boot.storyTurns.map(turn => ({ ...turn, hidden: hidden && turn.index === 1 })),
      } };
    }
    if (['story_app_set_scoped_vars', 'story_app_set_chat_variables', 'story_app_delete_chat_slot', 'story_app_rollback_turn', 'story_app_save_chat_history',
      'story_app_export_chat_history'].includes(action)) calls.push({ action, ...params });
    if (action === 'story_app_save_chat_history') return { structuredContent: { savedPath: 'Downloads/test.jsonl' } };
    if (action === 'story_app_export_chat_history') return { structuredContent: { filename: 'test.jsonl', jsonl: '{"mes":"ok"}' } };
    if (action === 'story_app_delete_chat_slot') return { structuredContent: {
      ...boot, storyTurns: [], chatMetadata: {}, scopedVariables: { chat: {} }, storyRevision: undefined,
    } };
    return { structuredContent: boot };
  },
};
Object.assign(App.prototype, host);

async function until(test: () => unknown) {
  for (let i = 0; i < 150; i++) {
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error('timeout: ' + test);
}
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text)!;

async function run() {
  document.head.appendChild(document.createElement('style')).textContent = styles + mobile;
  const root = createRoot(document.getElementById('root')!);
  root.render(<AppView />);
  await until(() => button('清空记录') && button('删除本楼及之后'));
  const picker = () => document.querySelector<HTMLInputElement>('.composer-toolbar input[type=file]')!;
  if (document.querySelector('[title^="从 ST 导出文件匹配"]')) throw Error('pairing enabled by default');
  if (!picker().accept.includes('.jsonl')) throw Error('desktop file filter missing');
  const menu = document.querySelector<HTMLButtonElement>('.composer-toolbar .reader-menu-trigger')!;
  menu.click();
  const range = document.querySelector<HTMLInputElement>('[aria-label="隐藏楼层范围"]')!;
  for (const value of ['1', '1-', '1-1']) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, value);
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => !button('隐藏').disabled);
    if (!range.closest(':popover-open')) throw Error('typing dismissed the save menu');
  }
  button('隐藏').click();
  await until(() => button('取消隐藏') && document.querySelector('.story-paper[data-hidden-turn]'));
  const batch = visibility[0];
  if (!batch.hidden || batch.range !== '1-1' || batch.expected.cardId !== 'hero' ||
      batch.expected.chatSlot !== 'default' || batch.expected.revision !== 'v1') throw Error('wrong hide target');
  document.querySelector<HTMLButtonElement>('.story-paper[data-hidden-turn] .reader-menu-trigger')!.click();
  button('取消隐藏').click();
  await until(() => !button('取消隐藏'));
  if (visibility[1].turnIds[0] !== 't1' || visibility[1].hidden || visibility[1].expected.revision !== 'hidden') {
    throw Error('restore missed the selected turn or used a stale revision');
  }
  menu.click();
  button('清空记录').click();
  await until(() => document.querySelector('dialog[open]'));
  if (calls.length) throw Error('cleared before confirmation');
  document.querySelector<HTMLButtonElement>('dialog[open] button')!.click();
  await until(() => !document.querySelector('dialog[open]'));
  if (calls.length) throw Error('cancel cleared slot');
  button('删除本楼及之后').click();
  await until(() => button('确认删除本楼及之后'));
  button('确认删除本楼及之后').click();
  await until(() => calls.length === 1 && !document.querySelector('dialog[open]'));
  if (calls[0].turnId !== 't1' || calls[0].inclusive !== false || calls[0].expected.lastTurnId !== 't2') throw Error('wrong rollback');
  const context = () => (window as any).SillyTavern.getContext();
  const old = context();
  if (old.chatMetadata.note !== 'from old chat') throw Error('missing metadata');
  menu.click();
  button('重命名').click();
  await until(() => document.querySelector('dialog[open] input'));
  const name = document.querySelector<HTMLInputElement>('dialog[open] input')!;
  const typeName = (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, text);
    name.dispatchEvent(new Event('input', { bubbles: true }));
  };
  typeName('字'.repeat(61));
  await until(() => button('保存名称').disabled);
  typeName(' 夜航 ');
  await until(() => !button('保存名称').disabled);
  button('保存名称').click();
  await until(() => !document.querySelector('dialog[open]') && menu.textContent?.includes('夜航'));
  if (slotOps[0].name !== '夜航' || slotOps[0].expectedStoryKey !== 'hero' || slotOps[0].expectedName !== '') throw Error('rename target');
  for (const scope of ['chat', 'script']) {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'tavern:updateScopedVars', scope, data: { count: 44 } } }));
  }
  menu.click();
  button('复制存档').click();
  await until(() => slotOps.length >= 3);
  await new Promise(resolve => setTimeout(resolve, 50));
  if (slotOps.length !== 3 || slotOps.slice(1).some(op => op.action !== 'story_app_set_scoped_vars')) throw Error('copied before variable writes');
  releaseWrite();
  await until(() => document.querySelectorAll('[aria-label="当前存档"] option').length === 2);
  if (slotOps[3].action !== 'story_app_duplicate_chat_slot' || slotOps[3].expectedName !== '夜航' ||
      slotOps[3].expectedRevision !== 'v1' || !menu.textContent?.includes('夜航 · 2轮')) throw Error('copy switched current slot');
  // 正文提交只回传增量，清空对话前也应看到最新轮数和版本。
  await client.ontoolresult!({ structuredContent: {
    delta: true, storyScope: { cardId: 'hero', chatSlot: 'default', previousRevision: 'v1' },
    storyRevision: 'v2', committedTurn: { index: 3, turnId: 't3', userMessage: 'input 3', narrative: 'reply 3' },
  } });
  await until(() => document.body.innerText.includes('reply 3'));
  menu.click();
  button('清空记录').click();
  await until(() => button('确认清空记录'));
  if (!document.querySelector('dialog[open]')?.textContent?.includes('夜航 · 3轮')) throw Error('slot count stayed stale');
  for (const scope of ['chat', 'script']) {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'tavern:updateScopedVars', scope, data: { count: 43 } } }));
  }
  if (context().chatMetadata.variables.count !== 43) throw Error('pending variable missing');
  button('确认清空记录').click();
  await until(() => calls.length === 2 && !document.body.innerText.includes('reply 3'));
  if (calls[1].slotId !== 'default' || calls[1].expectedRevision !== 'v2') throw Error('wrong slot');
  if (context().chatMetadata.note || context().chatMetadata.variables.count) throw Error('cleared slot kept old metadata');
  old.chatMetadata.note = 'late write';
  if (await old.saveMetadata() !== false) throw Error('accepted stale metadata');
  window.dispatchEvent(new Event('pagehide'));
  if (calls.length !== 2) throw Error('restored pending data after clearing slot');
  button('导出 ST 记录').click();
  await until(() => document.querySelector('.composer-status')?.textContent?.includes('Downloads/test.jsonl'));
  if (calls[2].action !== 'story_app_save_chat_history') throw Error('wrong desktop export');

  // A missing option silently selects the first tier even when the trigger shows the pinned model.
  for (const writerModel of ['Gemini Carbon (Low)', 'Gemini Hydrogen (Medium)']) {
    flushSync(() => root.render(<ReaderToolbar {...{
      data: { ...boot, config: { ...boot.config, writerModel } },
      appRef: { current: host }, hasCard: true, companionMode: false, controls: {},
    } as any} />));
    const trigger = document.querySelector<HTMLButtonElement>('.reader-menu-trigger[aria-label="写手 · ' + writerModel + '"]')!;
    trigger.click();
    const select = document.querySelector<HTMLSelectElement>('.reader-menu-writer:popover-open select[aria-label="写手模型档位"]')!;
    if (select.value !== writerModel || select.selectedOptions[0].text !== writerModel) {
      throw Error('writer menu shows ' + select.selectedOptions[0].text + ' for ' + writerModel);
    }
    const text = document.createElement('span');
    text.style.cssText = 'position:absolute; white-space:nowrap';
    const style = getComputedStyle(select);
    text.style.font = style.font;
    text.textContent = writerModel;
    select.after(text);
    const labelWidth = text.getBoundingClientRect().width;
    text.remove();
    // Reserve space for the native dropdown arrow.
    const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 16;
    if (labelWidth > available) throw Error('clipped ' + writerModel + ': ' + labelWidth + ' > ' + available);
    trigger.click();
  }

  let downloaded = '';
  document.addEventListener('click', event => {
    if (event.target instanceof HTMLAnchorElement) {
      event.preventDefault();
      downloaded = event.target.download;
    }
  }, true);
  const longName = 'Gemini ' + 'X'.repeat(60) + ' (High)';
  for (const [width, extensionMenu] of [[370, false], [500, true], [680, true]] as const) {
    flushSync(() => root.render(<div style={{ width }} className="desktop-composer">
      <ReaderToolbar {...{
        data: { ...boot, config: { ...boot.config, writerModel: longName } },
        appRef: { current: host }, statusMsg: '已同步', extensionMenu, hasCard: true, companionMode: false, controls: {},
      } as any} />
    </div>));
    const bar = document.querySelector<HTMLElement>('.composer-toolbar')!;
    const save = bar.querySelector<HTMLElement>('.reader-menu-trigger')!;
    const status = bar.querySelector<HTMLElement>('.composer-status')!;
    if (bar.scrollWidth > bar.clientWidth + 1 || save.offsetWidth < 54 || status.offsetWidth < 75) {
      throw Error('long model hid toolbar controls at ' + width + ': ' + [bar.scrollWidth, save.offsetWidth, status.offsetWidth]);
    }
  }
  const choice = 'Gemini 4 Neon (Extra High)';
  const modelPicker = () => document.querySelector<HTMLSelectElement>('select[aria-label="写手模型档位"]')!;
  flushSync(() => root.render(<ReaderToolbar {...{
    data: { ...boot, config: { ...boot.config, writerModel: choice, directorSubagentType: 'self' } },
    appRef: { current: host }, hasCard: true, companionMode: true, controls: {},
  } as any} />));
  if (!modelPicker().disabled || modelPicker().value !== 'inherit') throw Error('self should follow the main model');
  const models: string[] = [];
  flushSync(() => root.render(<ReaderToolbar {...{
    data: { ...boot, config: { ...boot.config, writerModel: choice } },
    callTool: async (_action: string, params: { writerModel: string }) => { models.push(params.writerModel); },
    appRef: { current: host }, hasCard: true, companionMode: true, controls: {}, setStatusMsg() {},
  } as any} />));
  await until(() => picker() && !picker().hasAttribute('accept'));
  const writer = modelPicker();
  if (writer.value !== choice) throw Error('custom writer missing in toolbar');
  writer.value = 'Gemini Neon (Low)';
  writer.dispatchEvent(new Event('change', { bubbles: true }));
  if (models[0] !== 'Gemini Neon (Low)') throw Error('toolbar writer change lost');
  button('导出 ST 记录').click();
  await until(() => downloaded === 'test.jsonl');
  if (calls[3].action !== 'story_app_export_chat_history' || calls[3].storyKey !== 'hero') throw Error('wrong mobile export');
  const config = { ...boot.config, memoryPlugin: { enabled: true, pairedHistory: true } };
  root.render(<ReaderToolbar {...{
    data: { ...boot, config }, appRef: { current: host }, hasCard: true, companionMode: true, controls: {}, setStatusMsg() {},
  } as any} />);
  const pair = () => document.querySelector<HTMLInputElement>('[title^="从 ST 导出文件匹配"] input');
  await until(pair);
  const files = new DataTransfer();
  files.items.add(new File(['{}'], 'paired.jsonl'));
  pair()!.files = files.files;
  pair()!.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => calls.length === 5);
  if (calls[4].action !== 'story_app_pair_history' || calls[4].storyKey !== 'hero' ||
      calls[4].revision !== 'v1' || calls[4].jsonText !== '{}') throw Error('wrong pairing target');
}

const report = (body: string) => fetch('/result', { method: 'POST', body });
run().then(() => report('ok'), error => report(String(error)));
