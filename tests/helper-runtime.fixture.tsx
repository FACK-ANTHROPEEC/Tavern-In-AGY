import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppView } from '../src/ui/App';
import { CompanionAppClient } from '../src/ui/companion-client';

const script = { id: 'test', name: 'Test', enabled: true, content: 'window.helperLoaded = true;' };
const boot = {
  config: { enabled: true, activeCardId: 'test', userName: 'User' },
  cards: [{ id: 'test', name: 'Test', hasHelperScripts: true, helperScripts: [script], firstMessage: 'Start' }],
  sessionState: { affection: 0 }, latestOptions: [], presets: [], lorebooks: [], storyTurns: [],
  statData: {}, activeChatSlot: 'slot',
};
const frontend = {
  cardId: 'test', cardName: 'Test', helperScripts: [script], htmlTemplates: [], worldbooks: [], worldbookNames: [],
};
const sends: string[] = [];
let client: CompanionAppClient;

// Keep AppView, the React iframe host, postMessage and the generated shim real.
window.__TAVERN_COMPANION__ = { version: 'test', authenticated: true, desktopRelayOnline: true, e2e: true };
Object.assign(CompanionAppClient.prototype, {
  hasReadyCredentials: () => true,
  async connect(this: CompanionAppClient) { client = this; },
  async callServerTool(req: { arguments: { action: string } }) {
    return { structuredContent: req.arguments.action === 'story_app_get_card_frontend' ? frontend : boot };
  },
  async sendCompanionInput(text: string) {
    sends.push(text);
    if (sends.length === 1) return { ok: false, error: 'busy' };
    if (sends.length === 2) {
      client.onRemoteEvent?.({ type: 'send_failed', id: 'early', error: 'early rejection' });
      return { ok: true, id: 'early' };
    }
    return { ok: true, id: 'queued' };
  },
});

function check(value: unknown, reason: string) {
  if (!value) throw new Error(reason);
}
async function until(test: () => unknown, reason: string) {
  for (let i = 0; i < 250; i++) {
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(reason);
}

async function run() {
  createRoot(document.querySelector('#root')!).render(<AppView />);
  const frame = () => document.querySelector<HTMLIFrameElement>('iframe[title="MVU Zod Background Sandbox"]');
  await until(() => (frame()?.contentWindow as any)?.helperLoaded, 'helper not mounted');
  const helper = (frame()!.contentWindow as any).TavernHelper;
  const input = document.querySelector<HTMLTextAreaElement>('#send_textarea')!;
  const button = document.querySelector<HTMLButtonElement>('#send_but')!;
  const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
  await helper.triggerSlash('/setinput draft');
  await until(() => input.value === 'draft', 'host did not receive /setinput');
  check(!sends.length, 'draft was sent');

  for (const reason of ['busy', 'early rejection']) {
    await helper.createChatMessages([{ role: 'user', message: 'A || B' }]);
    const result = await helper.triggerSlash('/trigger');
    check(result === undefined, 'false success on ' + reason);
    await until(() => dialog()?.innerText.includes(reason) && !button.disabled, 'missing failure: ' + reason);
    check(input.value === 'A || B', 'lost rejected input');
    const notice = dialog()!;
    notice.close();
    await until(() => !notice.isConnected, 'dialog still mounted');
  }

  check(await helper.triggerSlash('/setinput next || /trigger') === '', 'queue rejected');
  await until(() => button.disabled, 'no pending state');
  client.onRemoteEvent?.({ type: 'send_failed', id: 'other', error: 'unrelated' });
  await new Promise(resolve => setTimeout(resolve, 50));
  check(button.disabled && !dialog(), 'unrelated failure reset the pending send');
  client.onRemoteEvent?.({ type: 'send_failed', id: 'queued', error: 'late rejection' });
  await until(() => dialog()?.innerText.includes('late rejection') && !button.disabled, 'relay failure hidden');
  check(input.value === 'next', 'lost queued input');
  check(JSON.stringify(sends) === JSON.stringify(['A || B', 'A || B', 'next']), 'unexpected sends: ' + sends);
}

const report = (message: string) => fetch('/result', { method: 'POST', body: message });
run().then(() => report('ok'), error => report(String(error)));
