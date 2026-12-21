import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractExtensionTavernHelperScripts,
  extractTavernHelperScripts,
  parseCharacterCardJson,
} from '../src/core/card-parser';
import { TavernStorage } from '../src/core/storage';
import { buildHelperScriptsStageHtml, buildSandboxedSrcDoc, installPanelBridge } from '../src/ui/sandbox-shim';
import { extractWorldInfoDisplayIndex, normalizeWorldInfoSortOrder, sortWorldInfoItems } from '../src/ui/world-info';

function extractMainShimScript(doc: string): string {
  const start = doc.indexOf('<script>');
  const end = doc.indexOf('</script>', start);
  return doc.slice(start + 8, end);
}

describe('extensions.TavernHelper_scripts parsing and legacy hydration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extracts direct array TavernHelper_scripts with type/value wrapper and top-level buttons array', () => {
    const raw = [
      {
        type: 'script',
        value: {
          id: 'mvu-beta-id',
          name: 'MVU Beta',
          content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js'",
          enabled: true,
          buttons: [
            { name: '重新处理变量', visible: true },
            { name: '隐藏按钮', visible: false },
          ],
        },
      },
      {
        id: 'plain-script-id',
        name: 'Plain Script',
        content: 'console.log("ok")',
        enabled: true,
        buttons: [{ name: '刷新', visible: true }],
      },
    ];

    const origins = new Set<string>();
    const scripts = extractTavernHelperScripts(raw, origins);
    expect(scripts).toHaveLength(2);
    expect(scripts[0].id).toBe('mvu-beta-id');
    expect(scripts[0].name).toBe('MVU Beta');
    expect(scripts[0].button).toEqual({
      enabled: true,
      buttons: [
        { name: '重新处理变量', visible: true },
        { name: '隐藏按钮', visible: false },
      ],
    });
    expect(scripts[1].id).toBe('plain-script-id');
    expect(scripts[1].button?.buttons).toEqual([{ name: '刷新', visible: true }]);
    expect(origins.has('https://testingcf.jsdelivr.net')).toBe(true);
  });

  it('merges complementary tavern_helper and TavernHelper_scripts without duplicates and strips from customExtensions', () => {
    const card = parseCharacterCardJson({
      spec: 'chara_card_v2',
      data: {
        name: 'Dual Helper Card',
        extensions: {
          tavern_helper: {
            scripts: [
              { id: 'shared-1', name: 'Shared', content: 'console.log(1)', enabled: true },
              { id: 'only-th', name: 'OnlyTH', content: 'console.log(2)', enabled: true },
            ],
          },
          TavernHelper_scripts: [
            { type: 'script', value: { id: 'shared-1', name: 'Shared', content: 'console.log(1)', enabled: true } },
            { type: 'script', value: { id: 'only-ths', name: 'OnlyTHS', content: 'console.log(3)', enabled: true } },
          ],
          odysseia_trace: { keep: true },
        },
      },
    });

    expect(card.tavernHelperScripts?.map((s) => s.id)).toEqual(['shared-1', 'only-th', 'only-ths']);
    expect(card.customExtensions).toEqual({ odysseia_trace: { keep: true } });
  });

  it('hydrates legacy saved cards that still keep TavernHelper_scripts inside customExtensions', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-legacy-ths-'));
    tempDirs.push(tmp);
    const storage = new TavernStorage(tmp);

    storage.saveCard({
      id: 'legacy-card',
      name: 'Legacy Card',
      description: '',
      personality: '',
      scenario: '',
      firstMessage: '',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: [],
      customExtensions: {
        TavernHelper_scripts: [
          {
            type: 'script',
            value: {
              id: 'legacy-mvu',
              name: 'MVU Beta',
              content: "import 'https://cdn.example.com/mvu.js'",
              enabled: true,
              buttons: [{ name: '重算', visible: true }],
            },
          },
        ],
      },
      importedAt: new Date().toISOString(),
    });

    const loaded = storage.getCard('legacy-card');
    expect(loaded?.tavernHelperScripts).toHaveLength(1);
    expect(loaded?.tavernHelperScripts?.[0].id).toBe('legacy-mvu');
    expect(loaded?.tavernHelperScripts?.[0].button?.buttons).toEqual([{ name: '重算', visible: true }]);
    expect(loaded?.resourceOrigins).toContain('https://cdn.example.com');
    expect(loaded?.customExtensions).toBeUndefined();

    // Clearing or saving hydrated card must not resurrect deleted legacy scripts
    storage.saveCard({ ...loaded!, tavernHelperScripts: [] });
    const reloaded = storage.getCard('legacy-card');
    expect(reloaded?.tavernHelperScripts).toEqual([]);
    expect(reloaded?.customExtensions).toBeUndefined();

    const listed = storage.listCards();
    expect(listed[0].tavernHelperScripts).toEqual([]);
  });

  it('handles empty tuple-map tavern_helper arrays cleanly without misinterpreting them as scripts', () => {
    const scripts = extractExtensionTavernHelperScripts({
      tavern_helper: [['variables', { foo: 1 }]],
    });
    expect(scripts).toEqual([]);
  });
});

describe('sandbox #send_textarea and #send_but DOM/jQuery bridge', () => {
  function runShimInVm(opts: { sameOriginHost?: boolean; hostComposerMounted?: boolean }) {
    const posted: unknown[] = [];
    const doc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-composer-test',
      charName: 'Alice',
      userName: 'Master',
      statData: {},
    });
    const script = extractMainShimScript(doc);

    const hostInput = { id: 'send_textarea', value: '', focus() {} };
    let hostClicked = 0;
    const hostBtn = { id: 'send_but', click() { hostClicked++; } };
    const hostMounted = opts.hostComposerMounted !== false;

    const parentWindow = opts.sameOriginHost
      ? {
          postMessage(msg: unknown) { posted.push(msg); },
          document: {
            nodeType: 9,
            getElementById(id: string) {
              if (!hostMounted) return null;
              if (id === 'send_textarea') return hostInput;
              if (id === 'send_but') return hostBtn;
              return null;
            },
            querySelectorAll() {
              return [];
            },
          },
        }
      : {
          postMessage(msg: unknown) { posted.push(msg); },
          get document() {
            throw new Error('Blocked cross-origin parent.document access');
          },
        };

    const nativeValues = new WeakMap<object, string>();
    class MockHTMLTextAreaElement {
      get value() {
        return nativeValues.get(this) ?? '';
      }
      set value(v: string) {
        nativeValues.set(this, String(v ?? ''));
      }
    }

    const mockDocument = {
      nodeType: 9,
      readyState: 'complete',
      body: { scrollHeight: 100 },
      documentElement: { scrollHeight: 100 },
      createElement(tag: string) {
        if (tag.toLowerCase() === 'textarea') {
          const el = new MockHTMLTextAreaElement() as unknown as Record<string, unknown>;
          const listeners = new Map<string, Array<(e: unknown) => void>>();
          Object.assign(el, {
            id: '',
            tagName: 'TEXTAREA',
            nodeType: 1,
            setAttribute() {},
            addEventListener(type: string, fn: (e: unknown) => void) {
              if (!listeners.has(type)) listeners.set(type, []);
              listeners.get(type)!.push(fn);
            },
            dispatchEvent(evt: { type: string }) {
              for (const fn of listeners.get(evt.type) ?? []) fn(evt);
              return true;
            },
          });
          return el;
        }
        const listeners = new Map<string, Array<(e: unknown) => void>>();
        return {
          id: '',
          tagName: tag.toUpperCase(),
          nodeType: 1,
          type: 'button',
          setAttribute() {},
          click() {},
          addEventListener(type: string, fn: (e: unknown) => void) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type)!.push(fn);
          },
          dispatchEvent(evt: { type: string }) {
            for (const fn of listeners.get(evt.type) ?? []) fn(evt);
            return true;
          },
        };
      },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };

    const sandboxWindow: Record<string, unknown> = {
      parent: parentWindow,
      document: mockDocument,
      HTMLTextAreaElement: MockHTMLTextAreaElement,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout,
      clearTimeout,
      Event: class MockEvent {
        type: string;
        constructor(type: string) { this.type = type; }
      },
      console,
    };
    sandboxWindow.window = sandboxWindow;
    sandboxWindow.self = sandboxWindow;

    vm.runInNewContext(script, sandboxWindow);
    return { sandboxWindow, mockDocument, posted, hostInput, hostBtn, getHostClicked: () => hostClicked };
  }

  it('bridges opaque iframe document.querySelector and $() #send_textarea/#send_but to /setinput and /trigger', () => {
    const { sandboxWindow, mockDocument, posted } = runShimInVm({ sameOriginHost: false });
    const $ = sandboxWindow.$ as (sel: string) => any;

    const input = (mockDocument.querySelector as (s: string) => any)('#send_textarea');
    expect(input).toBeTruthy();
    input.value = '继续下一段剧情';
    expect(input.value).toBe('继续下一段剧情');

    expect(posted).toContainEqual({
      widgetId: 'w-composer-test',
      type: 'tavern:slash',
      cmd: '/setinput 继续下一段剧情',
    });

    const $btn = $('#send_but');
    expect($btn.length).toBe(1);
    $btn.click();

    expect(posted).toContainEqual({
      widgetId: 'w-composer-test',
      type: 'tavern:slash',
      cmd: '/send 继续下一段剧情',
    });

    // Duplicate click after send must not double-send empty staged input
    const beforeCount = posted.length;
    $btn.click();
    expect(posted.length).toBe(beforeCount);
  });

  it('bridges same-origin iframe #send_textarea/#send_but directly to real host composer elements and supports /trigger fallback', async () => {
    const { sandboxWindow, mockDocument, hostInput, posted, getHostClicked } = runShimInVm({ sameOriginHost: true });
    const input = (mockDocument.getElementById as (id: string) => any)('send_textarea');
    const btn = (mockDocument.querySelector as (sel: string) => any)('#send_but');
    expect(input).toBe(hostInput);
    input.value = '直达宿主输入框';
    expect(hostInput.value).toBe('直达宿主输入框');
    btn.click();
    expect(getHostClicked()).toBe(1);

    // Writing host #send_textarea directly then invoking triggerSlash('/trigger') must fall back to hostInput.value
    const triggerSlash = sandboxWindow.triggerSlash as (cmd: string) => Promise<string>;
    await triggerSlash('/trigger');
    expect(posted).toContainEqual({
      widgetId: 'w-composer-test',
      type: 'tavern:slash',
      cmd: '/send 直达宿主输入框',
    });
  });

  it('installs textarea valHook for #send_textarea to notify React via input event and cleans host-owned jQuery listeners on teardown', () => {
    const offCalls: unknown[] = [];
    const dispatched: string[] = [];
    const fakeHostJQ = Object.assign(
      (target: unknown) => ({
        off() {
          offCalls.push(target);
        },
      }),
      {
        noConflict: vi.fn(),
        valHooks: {} as Record<string, { set?: (elem: any, value: unknown) => unknown }>,
        __tavernHostOwned: true,
      },
    );
    const host: Record<string, unknown> = { $: fakeHostJQ, jQuery: fakeHostJQ };
    vi.stubGlobal('window', host);
    vi.stubGlobal('document', { nodeType: 9 });

    const frame = { contentWindow: { Mvu: { ok: 1 }, TavernHelper: {} } };
    const remove = installPanelBridge(frame as unknown as HTMLIFrameElement);

    const textarea = {
      id: 'send_textarea',
      value: '',
      dispatchEvent(evt: { type: string }) {
        dispatched.push(evt.type);
      },
    };
    const otherTextarea = {
      id: 'other_box',
      value: '',
      dispatchEvent(evt: { type: string }) {
        dispatched.push('other:' + evt.type);
      },
    };
    const hookSet = fakeHostJQ.valHooks.textarea?.set;
    expect(hookSet).toBeTypeOf('function');
    hookSet!(textarea, '同步到React');
    expect(textarea.value).toBe('同步到React');
    expect(dispatched).toEqual(['input']);

    // Non-composer textarea must fall through untouched without dispatching input
    expect(hookSet!(otherTextarea, 'ignored')).toBeUndefined();
    expect(dispatched).toEqual(['input']);

    remove();
    expect(offCalls).toHaveLength(2);
    expect(fakeHostJQ.noConflict).not.toHaveBeenCalled();
    expect(host.$).toBe(fakeHostJQ);
    expect(host.jQuery).toBe(fakeHostJQ);
    vi.unstubAllGlobals();
  });

  it('bridges querySelectorAll, $(sel, parent.document), and $(parent.document).find() when host composer is unmounted', () => {
    const { sandboxWindow, mockDocument } = runShimInVm({ sameOriginHost: true, hostComposerMounted: false });
    const $ = sandboxWindow.$ as (sel: unknown, ctx?: unknown) => any;
    const parentDoc = (sandboxWindow.parent as { document: unknown }).document;
    const EventCtor = sandboxWindow.Event as new (type: string) => unknown;

    const all = (mockDocument.querySelectorAll as (s: string) => any[])('#send_textarea');
    expect(all).toHaveLength(1);
    expect(() => all[0].dispatchEvent(new EventCtor('input'))).not.toThrow();

    const withParentCtx = $('#send_textarea', parentDoc);
    expect(withParentCtx.length).toBe(1);
    expect(() => withParentCtx[0].dispatchEvent(new EventCtor('input'))).not.toThrow();

    const foundBtn = $(parentDoc).find('#send_but');
    expect(foundBtn.length).toBe(1);
    expect(() => foundBtn[0].dispatchEvent(new EventCtor('click'))).not.toThrow();
  });

  it('provides a virtual #world_info_sort_order select for ST world-info sort scripts and bridges changes to the host', () => {
    const { sandboxWindow, posted } = runShimInVm({ sameOriginHost: true, hostComposerMounted: true });
    const $ = sandboxWindow.$ as (sel: unknown) => any;
    const EventCtor = sandboxWindow.Event as new (type: string) => unknown;

    const d = $('#world_info_sort_order');
    expect(d.length).toBe(1);
    let changeCount = 0;
    d[0].addEventListener('change', () => { changeCount++; });
    $(() => {
      d.val('13');
      d[0].dispatchEvent(new EventCtor('change'));
      d.prop('disabled', true);
    });
    expect(d.val()).toBe('13');
    expect(changeCount).toBe(1);
    expect(d.prop('disabled')).toBe(true);
    expect(posted).toContainEqual({
      widgetId: 'w-composer-test',
      type: 'tavern:worldInfoSortSync',
      value: '13',
      disabled: true,
    });

    d.prop('disabled', false);
    expect(posted).toContainEqual({
      widgetId: 'w-composer-test',
      type: 'tavern:worldInfoSortSync',
      value: '13',
      disabled: false,
    });
    expect(posted.filter((m: any) => m.type === 'tavern:scriptError')).toEqual([]);
  });

  it('sorts worldbook entries according to bridged sort modes including displayIndex (13)', () => {
    const items = [
      { uid: '10', comment: 'Gamma', order: 50, raw: { extensions: { display_index: 2 } } },
      { uid: '2', comment: 'Alpha', order: 200, raw: { displayIndex: 0 } },
      { uid: '5', comment: 'Beta', order: 100, raw: {} },
      { uid: '1', comment: 'Delta', order: 100, raw: { displayIndex: 1 } },
    ];
    const getMeta = (item: (typeof items)[number]) => ({
      uid: item.uid,
      comment: item.comment,
      order: item.order,
      displayIndex: extractWorldInfoDisplayIndex(item.raw),
    });

    expect(normalizeWorldInfoSortOrder('13')).toBe('13');
    expect(normalizeWorldInfoSortOrder('unknown')).toBe('default');
    expect(sortWorldInfoItems(items, 'default', getMeta).map((i) => i.uid)).toEqual(['10', '2', '5', '1']);
    expect(sortWorldInfoItems(items, '13', getMeta).map((i) => i.uid)).toEqual(['2', '1', '10', '5']);
    expect(sortWorldInfoItems(items, 'order_desc', getMeta).map((i) => i.uid)).toEqual(['2', '5', '1', '10']);
    expect(sortWorldInfoItems(items, 'order_asc', getMeta).map((i) => i.uid)).toEqual(['10', '5', '1', '2']);
    expect(sortWorldInfoItems(items, 'title', getMeta).map((i) => i.uid)).toEqual(['2', '5', '1', '10']);
    expect(sortWorldInfoItems(items, 'uid', getMeta).map((i) => i.uid)).toEqual(['1', '2', '5', '10']);
  });
});

describe('getScriptInfo and replaceScriptInfo per-script isolation', () => {
  it('exposes getScriptInfo and replaceScriptInfo lexically, on TavernHelper, and on window', async () => {
    const stageHtml = buildHelperScriptsStageHtml([
      {
        id: 'script-a',
        name: 'Script A',
        info: 'initial-a',
        content: `
          window.results.aBefore = getScriptInfo();
          await Promise.resolve();
          replaceScriptInfo('updated-a');
          window.results.aAfter = TavernHelper.getScriptInfo();
          TavernHelper.replaceScriptInfo('updated-a-2');
          window.results.aFinal = getScriptInfo();
        `,
      },
      {
        id: 'script-b',
        name: 'Script B',
        info: 'initial-b',
        content: `
          window.results.bBefore = getScriptInfo();
          replaceScriptInfo('updated-b');
          window.results.bAfter = getScriptInfo();
        `,
      },
    ]);
    const doc = buildSandboxedSrcDoc(stageHtml, {
      widgetId: 'w-script-info',
      charName: 'Alice',
      userName: 'Master',
      statData: {},
      helperRuntime: true,
    });
    const scriptTags = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const posted: Array<Record<string, unknown>> = [];
    const results: Record<string, unknown> = {};
    const sandboxWindow: Record<string, unknown> = {
      parent: { postMessage(msg: Record<string, unknown>) { posted.push(msg); } },
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout,
      clearTimeout,
      console,
      results,
    };
    sandboxWindow.window = sandboxWindow;
    sandboxWindow.self = sandboxWindow;
    const context = vm.createContext(sandboxWindow);
    for (const code of scriptTags) vm.runInContext(code, context);
    await Promise.resolve();
    await Promise.resolve();

    expect(results).toEqual({
      aBefore: 'initial-a',
      aAfter: 'updated-a',
      aFinal: 'updated-a-2',
      bBefore: 'initial-b',
      bAfter: 'updated-b',
    });
    expect(typeof sandboxWindow.getScriptInfo).toBe('function');
    expect(typeof sandboxWindow.replaceScriptInfo).toBe('function');
    expect(posted.filter((m) => m.type === 'tavern:scriptError')).toEqual([]);
  });

  it('includes stack and location detail on tavern:scriptError without altering message', () => {
    const doc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-err-detail',
      charName: 'Alice',
      userName: 'Master',
      statData: {},
    });
    const script = extractMainShimScript(doc);
    const posted: Array<Record<string, unknown>> = [];
    const sandboxWindow: Record<string, unknown> = {
      parent: { postMessage(msg: Record<string, unknown>) { posted.push(msg); } },
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout,
      clearTimeout,
      console: { ...console, error: () => {} },
    };
    sandboxWindow.window = sandboxWindow;
    sandboxWindow.self = sandboxWindow;
    vm.runInNewContext(script, sandboxWindow);

    const report = sandboxWindow.__tavernReportScriptError as (name: string, err: unknown, loc?: string) => void;
    const err = new TypeError("Cannot read properties of undefined (reading 'dispatchEvent')");
    report('runtime', err, 'about:srcdoc:42:7');

    const errorMsg = posted.find((m) => m.type === 'tavern:scriptError');
    expect(errorMsg).toBeDefined();
    expect(errorMsg?.scriptName).toBe('runtime');
    expect(errorMsg?.message).toBe("Cannot read properties of undefined (reading 'dispatchEvent')");
    expect(String(errorMsg?.detail)).toContain('about:srcdoc:42:7');
    expect(String(errorMsg?.detail)).toContain('dispatchEvent');
  });
});
