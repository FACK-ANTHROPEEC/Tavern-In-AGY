import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { RuntimeDiagnostics } from '../src/ui/settings/RuntimeDiagnostics';
import { recordDiagnostic, updateDiagnosticInventory } from '../src/ui/runtime-diagnostics';
import type { AppRpcClient } from '../src/ui/app-rpc';
import type { SandboxExportPayload } from '../src/ui/export-bridge';
import styles from '../src/ui/styles.css?inline';
import mobile from '../src/ui/companion-mobile.css?inline';

const find = (text: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent === text)!;
const log = () => document.querySelector<HTMLTextAreaElement>('[aria-label="脱敏诊断日志"]')?.value ?? '';
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('Diagnostic panel did not settle: ' + check);
}

async function run() {
  const root = createRoot(document.getElementById('root')!);
  const exports: SandboxExportPayload[] = [];
  const hostCopies: string[] = [];
  let reads = 0;
  let offline = false;
  const host: AppRpcClient = {
    async callServerTool(request) {
      if (request.name !== 'story_app_call') throw Error('RPC dispatcher skipped');
      const args = request.arguments!;
      if (args.action === 'story_app_copy_clipboard') {
        hostCopies.push((args.params as { text: string }).text);
        return { content: [], structuredContent: { ok: true } };
      }
      if (args.action !== 'story_app_get_runtime_diagnostics') throw Error('Unexpected RPC');
      reads++;
      if (offline) throw Error('PRIVATE_RPC_FAILURE');
      return { content: [], structuredContent: { entries: [
        { at: 100, source: 'mcp', level: 'warn', event: 'call.failed', message: 'PRIVATE_REQUEST',
          name: 'secret=PRIVATE_KEY', stack: ['PRIVATE_STACK', '72:5'] },
        { at: 200, source: 'hook', level: 'info', event: 'hook.start' },
      ] } };
    },
  };
  const render = (companionMode: boolean, width: number) => flushSync(() => root.render(
    <div className={companionMode ? 'app-shell is-companion-web' : 'app-shell'} style={{ width }}>
      <style>{styles + mobile}</style>
      <div className="main-scroll">
        <RuntimeDiagnostics key={String(companionMode)} appRef={{ current: host }} companionMode={companionMode}
          onExportFile={file => { exports.push(file); }} />
      </div>
    </div>,
  ));
  function checkWidth() {
    const panel = document.querySelector('.main-scroll')!;
    if (panel.scrollWidth > panel.clientWidth + 1) throw Error('Diagnostic panel overflow');
  }
  // Simulate a sandbox denying both browser clipboard paths without touching the system clipboard.
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  document.execCommand = () => false;
  updateDiagnosticInventory(undefined, [{ name: 'Example Helper', enabled: true, index: 0, charLength: 1 }]);
  recordDiagnostic({ source: 'ui', level: 'error', event: 'load.failed', error: Error('PRIVATE_BODY') });
  render(false, 300);
  if (reads !== 0) throw Error('Read diagnostics before user interaction');
  find('查看日志').click();
  await until(() => !!log());
  const first = log();
  if (!first.includes('Example Helper') || !first.includes('load.failed') || !first.includes('72:5') ||
      first.includes('PRIVATE') || first.indexOf('hook.start') < 0 || first.indexOf('hook.start') >= first.indexOf('call.failed')) {
    throw Error('Incorrect event order or unsafe snapshot');
  }
  checkWidth();
  recordDiagnostic({ source: 'ui', event: 'later' });
  find('复制日志').click();
  await until(() => document.body.innerText.includes('已复制诊断日志'));
  find('导出日志').click();
  await until(() => exports.length === 1 && !document.querySelector('[role="status"]'));
  if (hostCopies[0] !== first || exports[0].content !== first || !exports[0].filename.endsWith('.log') ||
      Number(reads) !== 1) throw Error('Copy or export re-read a different snapshot');
  offline = true;
  find('刷新日志').click();
  await until(() => log().includes('later'));
  if (!document.body.innerText.includes('未取得后台日志') || log().includes('call.failed') ||
      /PRIVATE/.test(log() + document.body.innerText)) throw Error('Unsafe or stale offline log');

  let download: Promise<string> | undefined;
  document.addEventListener('click', event => {
    if (event.target instanceof HTMLAnchorElement) {
      event.preventDefault();
      if (event.target.download.endsWith('.log')) download = fetch(event.target.href).then(r => r.text());
    }
  });
  offline = false;
  render(true, 300);
  find('导出日志').click();
  await until(() => !!download && !!log() && !find('复制日志').disabled);
  checkWidth();
  if ((await download) !== log() || !log().includes('hook.start') || exports.length !== 1) throw Error('Wrong mobile export');
  find('复制日志').click();
  await until(() => document.body.innerText.includes('全选复制'));
  if (hostCopies.length !== 1) throw Error('Phone touched desktop clipboard');
  render(true, 960);
  checkWidth();
  find('收起').click();
  await until(() => !log());
  root.unmount();
}

const report = (body: string) => fetch('/result', { method: 'POST', body });
run().then(() => report('ok'), error => report(String(error)));
