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
import {
  buildHelperScriptsStageHtml,
  buildSandboxedSrcDoc,
  ensureHostJQuery,
  installPanelBridge,
  replyToHelperControl,
  sanitizeHelperScriptForInlineStage,
  type SandboxHelperControlHandler,
} from '../src/ui/sandbox-shim';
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

describe('helper script sanitization, macros, ACU/ERA aliases & injectPrompts handle', () => {
  it('strips markdown code fences, minified namespace imports, and export type declarations', () => {
    const fenced = "```javascript\nimport { registerMvuSchema } from 'mvu_zod';\nexport const S = 1;\nexport type S = typeof S;\n```";
    const out1 = sanitizeHelperScriptForInlineStage(fenced, '__imp');
    expect(out1).not.toContain('```');
    expect(out1).not.toContain('export type');
    expect(out1).toContain('const registerMvuSchema = __imp("mvu_zod", "registerMvuSchema");');
    expect(() => new Function(`async function t(){ ${out1} }`)).not.toThrow();

    const minified = "import*as e from'https://testingcf.jsdelivr.net/npm/pinia/+esm';console.log(e);";
    const out2 = sanitizeHelperScriptForInlineStage(minified, '__imp');
    expect(out2).not.toMatch(/\bimport\s*\*/);
    expect(out2).toContain('await window.__tavernImportModule("https://testingcf.jsdelivr.net/npm/pinia/+esm")');
    expect(() => new Function(`async function t(){ ${out2} }`)).not.toThrow();
  });

  it('substitutes {{user}} and {{char}} macros in helper script stage', () => {
    const html = buildHelperScriptsStageHtml(
      [{ id: 's1', name: 'Schema', content: 'const S = { {{user}}: 1, name: "{{char}}" };' }],
      { userName: 'Alice', charName: 'Bob' },
    );
    expect(html).toContain('const S = { Alice: 1, name: "Bob" };');
    expect(html).not.toContain('{{user}}');
    expect(html).not.toContain('{{char}}');
  });

  it('exposes getCurrentCharPrimaryLorebook, registerMacroLike, injectPrompts().uninject, and fallback jQuery helpers', () => {
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-compat',
      charName: 'CharA',
      userName: 'UserA',
      charWorldbookName: 'MainBook',
      worldbookNames: ['MainBook', 'ExtraBook'],
    });
    const script = extractMainShimScript(srcDoc);
    const sandboxWindow: Record<string, unknown> = {
      parent: { postMessage() {} },
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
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
    const ctx = vm.createContext({
      ...sandboxWindow,
      globalThis: sandboxWindow,
      self: sandboxWindow,
      parent: sandboxWindow.parent,
      document: sandboxWindow.document,
    });
    vm.runInContext(script, ctx);

    const th = sandboxWindow.TavernHelper as Record<string, any>;
    expect(th.getCurrentCharPrimaryLorebook()).toBe('MainBook');
    expect((sandboxWindow.getCurrentCharPrimaryLorebook as () => string | null)()).toBe('MainBook');

    const macroHandle = th.registerMacroLike(/\{\{ERA:(.+?)\}\}/g, () => 'ok');
    expect(typeof macroHandle?.unregister).toBe('function');
    expect(() => macroHandle.unregister()).not.toThrow();

    const injectHandle = th.injectPrompts([{ id: 'p1', content: 'hello' }]);
    expect(typeof injectHandle?.uninject).toBe('function');
    expect(() => injectHandle.uninject()).not.toThrow();

    const jq = sandboxWindow.$ as (sel: unknown) => Record<string, any>;
    const wrapped = jq([]);
    expect(typeof wrapped.appendTo).toBe('function');
    expect(typeof wrapped.prependTo).toBe('function');
    expect(typeof wrapped.filter).toBe('function');
  });

  it('bridges regex, worldbook create/delete/rebind, and preset control APIs via tavern:helperControl', async () => {
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-ctrl',
      charName: 'CharA',
      userName: 'UserA',
      charWorldbookName: 'MainBook',
      worldbookNames: ['MainBook'],
      presetNames: ['DefaultPreset'],
      activePresetName: 'DefaultPreset',
    });
    const script = extractMainShimScript(srcDoc);

    const listeners: Array<(evt: unknown) => void> = [];
    const savedRegexes: Record<string, Array<Record<string, unknown>>> = {
      global: [{ id: 'g1', script_name: 'G1', enabled: true, scope: 'global' }],
      preset: [{ id: 'p1', script_name: 'P1', enabled: false, scope: 'preset' }],
      character: [{ id: 'c1', script_name: 'C1', enabled: true, scope: 'character' }],
    };
    const presets: Record<string, Record<string, unknown>> = {
      DefaultPreset: { name: 'DefaultPreset', prompts: [{ identifier: 'main', enabled: true }] },
    };
    let activePreset = 'DefaultPreset';
    const books = new Set<string>(['MainBook']);

    const controlHandler: SandboxHelperControlHandler = async ({ op, payload }) => {
      if (op === 'regexGet') {
        const sc = String(payload.scope || 'character');
        return { ok: true, data: { regexes: savedRegexes[sc] ?? [] } };
      }
      if (op === 'regexReplace') {
        const sc = String(payload.scope || 'character');
        savedRegexes[sc] = Array.isArray(payload.regexes) ? (payload.regexes as Array<Record<string, unknown>>) : [];
        return { ok: true, data: { regexes: savedRegexes[sc] } };
      }
      if (op === 'worldbookCreate') {
        const name = String(payload.name || '');
        const created = !books.has(name);
        books.add(name);
        return { ok: true, data: { created, worldbookNames: [...books] } };
      }
      if (op === 'worldbookDelete') {
        const name = String(payload.name || '');
        const deleted = books.delete(name);
        return { ok: true, data: { deleted, worldbookNames: [...books] } };
      }
      if (op === 'worldbookRebind') {
        const primary = payload.primary === null ? null : String(payload.primary || 'MainBook');
        return { ok: true, data: { primary, worldbookNames: [...books] } };
      }
      if (op === 'presetGet') {
        const name = String(payload.name || 'in_use') === 'in_use' ? activePreset : String(payload.name);
        const found = Boolean(presets[name]);
        return { ok: true, data: { found, preset: found ? presets[name] : null } };
      }
      if (op === 'presetReplace') {
        const name = String(payload.name || 'in_use') === 'in_use' ? activePreset : String(payload.name);
        presets[name] = (payload.preset ?? {}) as Record<string, unknown>;
        return { ok: true, data: { ok: true, presetNames: Object.keys(presets) } };
      }
      if (op === 'presetLoad') {
        activePreset = String(payload.name || '');
        return { ok: true, data: { ok: true, name: activePreset } };
      }
      if (op === 'presetRename') {
        const from = String(payload.oldName || '');
        const to = String(payload.newName || '');
        presets[to] = presets[from];
        delete presets[from];
        if (activePreset === from) activePreset = to;
        return { ok: true, data: { ok: true, presetNames: Object.keys(presets) } };
      }
      if (op === 'presetDelete') {
        const name = String(payload.name || '');
        delete presets[name];
        return { ok: true, data: { ok: true, presetNames: Object.keys(presets) } };
      }
      return { ok: false, error: 'unsupported' };
    };

    const parentWindow: Record<string, unknown> = {
      postMessage(msg: unknown) {
        if (msg && typeof msg === 'object' && (msg as Record<string, unknown>).type === 'tavern:helperControl') {
          replyToHelperControl(
            {
              postMessage(reply: unknown) {
                for (const fn of listeners) fn({ source: parentWindow, data: reply });
              },
            } as unknown as Window,
            msg as Record<string, unknown>,
            controlHandler,
          );
        }
      },
    };

    const sandboxWindow: Record<string, unknown> = {
      parent: parentWindow,
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      addEventListener(type: string, fn: (evt: unknown) => void) {
        if (type === 'message') listeners.push(fn);
      },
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
    const ctx = vm.createContext({
      ...sandboxWindow,
      globalThis: sandboxWindow,
      self: sandboxWindow,
      parent: parentWindow,
      document: sandboxWindow.document,
    });
    vm.runInContext(script, ctx);

    const th = sandboxWindow.TavernHelper as Record<string, any>;
    expect(th.isCharacterTavernRegexesEnabled()).toBe(true);

    // 1. Regex get/update/replace
    const enabledOnly = await th.getTavernRegexes({ scope: 'all', enable_state: 'enabled' });
    expect(enabledOnly).toHaveLength(2);
    const updatedChar = await th.updateTavernRegexesWith(
      (list: Array<Record<string, unknown>>) => [...list, { id: 'c2', script_name: 'C2', enabled: true, scope: 'character' }],
      { scope: 'character' },
    );
    expect(updatedChar).toHaveLength(2);
    expect(savedRegexes.character).toHaveLength(2);

    // 2. Worldbook create / rebind / delete
    expect(await th.createWorldbook('SideLore', [])).toBe(true);
    expect(await th.createWorldbook('SideLore', [])).toBe(false);
    expect(th.getWorldbookNames()).toContain('SideLore');
    await th.rebindCharWorldbooks('current', { primary: 'SideLore', additional: ['MainBook'] });
    expect(th.getCurrentCharPrimaryLorebook()).toBe('SideLore');
    expect(await th.deleteWorldbook('SideLore')).toBe(true);
    expect(th.getCurrentCharPrimaryLorebook()).toBeNull();

    // 3. Preset get / update / create / load / rename / delete
    expect(th.getPresetNames()).toEqual(['DefaultPreset']);
    expect(th.getLoadedPresetName()).toBe('DefaultPreset');
    const updatedPreset = await th.updatePresetWith('in_use', (p: Record<string, unknown>) => ({ ...p, tag: 'v2' }));
    expect(updatedPreset?.tag).toBe('v2');
    expect(await th.createPreset('AltPreset', { name: 'AltPreset' })).toBe(true);
    expect(await th.loadPreset('AltPreset')).toBe(true);
    expect(th.getLoadedPresetName()).toBe('AltPreset');
    expect(await th.renamePreset('AltPreset', 'AltPresetV2')).toBe(true);
    expect(th.getLoadedPresetName()).toBe('AltPresetV2');
    expect(await th.deletePreset('AltPresetV2')).toBe(true);
    expect(th.getPresetNames()).toEqual(['DefaultPreset']);
  });

  it('supports synchronous getTavernRegexes with scopedRegexes, opt.type, live sync messages, and SillyTavern direct properties', async () => {
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-sync-regex-live',
      charName: '明日方舟',
      userName: '博士',
      charWorldbookName: 'MainBook',
      worldbookNames: ['MainBook'],
      scopedRegexes: {
        global: [
          { id: 'g-1', script_name: '全局默认正则', enabled: true, scope: 'global' },
          { id: 'g-2', script_name: '全局禁用正则', enabled: false, scope: 'global' },
        ],
        preset: [{ id: 'p-1', script_name: '预设正则', enabled: true, scope: 'preset' }],
        character: [{ id: 'c-1', script_name: '角色正则', enabled: true, scope: 'character' }],
      },
    });
    const script = extractMainShimScript(srcDoc);

    const listeners: Array<(evt: unknown) => void> = [];
    const savedRegexes: Record<string, Array<Record<string, unknown>>> = {
      global: [
        { id: 'g-1', script_name: '全局默认正则', enabled: true, scope: 'global' },
        { id: 'g-2', script_name: '全局禁用正则', enabled: false, scope: 'global' },
      ],
      preset: [{ id: 'p-1', script_name: '预设正则', enabled: true, scope: 'preset' }],
      character: [{ id: 'c-1', script_name: '角色正则', enabled: true, scope: 'character' }],
    };
    const controlCalls: Array<{ op: string; payload: Record<string, unknown> }> = [];

    const controlHandler: SandboxHelperControlHandler = async ({ op, payload }) => {
      controlCalls.push({ op, payload });
      if (op === 'regexReplace') {
        const sc = String(payload.scope || 'character');
        savedRegexes[sc] = Array.isArray(payload.regexes) ? (payload.regexes as Array<Record<string, unknown>>) : [];
        return { ok: true, data: { regexes: savedRegexes[sc] } };
      }
      return { ok: false, error: `unsupported ${op}` };
    };

    const hostCalls: string[] = [];
    const parentContext = {
      extensionSettings: { regex: [] },
      saveSettingsDebounced() { hostCalls.push('saveSettingsDebounced'); },
      async saveChat() { hostCalls.push('saveChat'); return true; },
      async saveChatConditional() { hostCalls.push('saveChatConditional'); return true; },
      async reloadCurrentChat() { hostCalls.push('reloadCurrentChat'); },
      async getTokenCountAsync(text: unknown) { hostCalls.push(`tokens:${String(text)}`); return String(text).length * 2; },
      async updateWorldInfoList() { hostCalls.push('updateWorldInfoList'); return ['MainBook', 'PlotBook']; },
      chat: [{ name: '明日方舟', is_user: false, mes: 'g0', swipe_id: 0, swipes: ['g0', 'g1'] }],
    };

    const parentWindow: Record<string, unknown> = {
      SillyTavern: { getContext: () => parentContext },
      postMessage(msg: unknown) {
        if (msg && typeof msg === 'object' && (msg as Record<string, unknown>).type === 'tavern:helperControl') {
          replyToHelperControl(
            {
              postMessage(reply: unknown) {
                for (const fn of listeners) fn({ source: parentWindow, data: reply });
              },
            } as unknown as Window,
            msg as Record<string, unknown>,
            controlHandler,
          );
        }
      },
    };

    const sandboxWindow: Record<string, unknown> = {
      parent: parentWindow,
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      addEventListener(type: string, fn: (evt: unknown) => void) {
        if (type === 'message') listeners.push(fn);
      },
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
    const ctx = vm.createContext({
      ...sandboxWindow,
      globalThis: sandboxWindow,
      self: sandboxWindow,
      parent: parentWindow,
      document: sandboxWindow.document,
    });
    vm.runInContext(script, ctx);

    const th = sandboxWindow.TavernHelper as Record<string, any>;
    const st = sandboxWindow.SillyTavern as Record<string, any>;

    // 1. Synchronous getTavernRegexes with opt.type and .find()
    const syncGlobal = th.getTavernRegexes({ type: 'global' });
    expect(Array.isArray(syncGlobal)).toBe(true);
    expect(syncGlobal.find((r: Record<string, unknown>) => r.script_name === '全局默认正则')).toMatchObject({
      id: 'g-1',
      enabled: true,
    });
    expect(th.getTavernRegexes({ type: 'global', enable_state: 'enabled' })).toHaveLength(1);
    expect(th.getTavernRegexes({ type: 'char' })).toHaveLength(1);
    expect(th.getTavernRegexes({ scope: 'all' })).toHaveLength(4);

    // 2. updateTavernRegexesWith({ type: 'global' }) persists with scope:'global' and updates sync cache immediately
    await th.updateTavernRegexesWith(
      (list: Array<Record<string, unknown>>) => [
        ...list,
        { id: 'tri-tag', script_name: '三标签正则', enabled: true, scope: 'global', trim_strings: '' },
      ],
      { type: 'global' },
    );
    expect(controlCalls).toContainEqual(
      expect.objectContaining({ op: 'regexReplace', payload: expect.objectContaining({ scope: 'global' }) }),
    );
    const afterUpdateGlobal = (sandboxWindow.getTavernRegexes as (opt: unknown) => Array<Record<string, unknown>>)({
      type: 'global',
    });
    expect(Array.isArray(afterUpdateGlobal)).toBe(true);
    expect(afterUpdateGlobal.find((r) => r.script_name === '三标签正则')).toMatchObject({ id: 'tri-tag', enabled: true });

    // 3. Live sync messages update regex cache & worldbook names synchronously
    for (const fn of listeners) {
      fn({
        source: parentWindow,
        data: {
          type: 'tavern:regexSync',
          global: [{ id: 'g-sync', script_name: '同步正则', enabled: true, scope: 'global' }],
        },
      });
      fn({
        source: parentWindow,
        data: {
          type: 'tavern:worldbookNamesSync',
          worldbookNames: ['MainBook', 'PlotBook'],
          globalWorldbookNames: ['PlotBook'],
        },
      });
    }
    expect(th.getTavernRegexes({ type: 'global' }).map((r: any) => r.id)).toEqual(['g-sync']);
    expect(th.getWorldbookNames()).toEqual(['MainBook', 'PlotBook']);
    expect(th.getGlobalWorldbookNames()).toEqual(['PlotBook']);

    // 4. SillyTavern direct properties + getContext() delegation
    for (const key of [
      'saveChat',
      'saveChatConditional',
      'deleteLastMessage',
      'executeSlashCommandsWithOptions',
      'eventSource',
      'eventTypes',
      'getRequestHeaders',
      'reloadCurrentChat',
      'getTokenCountAsync',
      'updateWorldInfoList',
    ]) {
      expect(st[key], `SillyTavern.${key} should be defined`).toBeDefined();
    }
    await st.saveChat();
    await st.saveChatConditional();
    await st.reloadCurrentChat();
    expect(await st.getTokenCountAsync('abc')).toBe(6);
    expect(await st.updateWorldInfoList()).toEqual(['MainBook', 'PlotBook']);
    expect(await st.getContext().updateWorldInfoList()).toEqual(['MainBook', 'PlotBook']);
    expect(hostCalls).toEqual([
      'saveChat',
      'saveChatConditional',
      'reloadCurrentChat',
      'tokens:abc',
      'updateWorldInfoList',
      'updateWorldInfoList',
    ]);
  });

  it('exposes Pinia 4 __VUE_* globals only for helperRuntime and dynamically forwards SillyTavern methods including async callGenericPopup', async () => {
    // Non-helperRuntime frames must NOT pollute card widgets with __VUE_* globals
    const nonHelperDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-non-helper-vue',
      charName: '明日方舟',
      userName: '博士',
      statData: {},
    });
    const nonHelperWin: Record<string, unknown> = {
      parent: { postMessage() {} },
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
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
    };
    nonHelperWin.window = nonHelperWin;
    vm.runInContext(
      extractMainShimScript(nonHelperDoc),
      vm.createContext({ ...nonHelperWin, globalThis: nonHelperWin, self: nonHelperWin }),
    );
    expect(nonHelperWin.__VUE_PROD_DEVTOOLS__).toBeUndefined();

    // helperRuntime frames expose Pinia 4 __VUE_* globals and dynamic SillyTavern forwarding
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-vue-and-st-forward',
      charName: '明日方舟',
      userName: '博士',
      statData: {},
      helperRuntime: true,
    });
    const script = extractMainShimScript(srcDoc);

    const popupCalls: Array<{ content: unknown; type?: number; inputValue?: string }> = [];
    const extWrites: Array<{ chid: unknown; key: string; val: unknown }> = [];

    const parentContext = {
      POPUP_TYPE: { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4 },
      POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
      getWorldInfoNames() {
        return ['明日方舟v0.6', '明日方舟剧情世界书'];
      },
      async callGenericPopup(content: unknown, type?: number, inputValue?: string) {
        popupCalls.push({ content, type, inputValue });
        if (type === 3) return `${inputValue ?? ''}-edited`;
        return 1;
      },
      async writeExtensionField(chid: unknown, key: string, val: unknown) {
        extWrites.push({ chid, key, val });
      },
      async writeExtensionFieldBulk(chid: unknown, fields: Record<string, unknown>) {
        for (const [k, v] of Object.entries(fields)) extWrites.push({ chid, key: k, val: v });
      },
    };

    const parentWindow: Record<string, unknown> = {
      origin: 'https://abc.scf.usercontent.goog',
      SillyTavern: { getContext: () => parentContext },
      postMessage() {},
    };

    const sandboxWindow: Record<string, unknown> = {
      parent: parentWindow,
      document: {
        nodeType: 9,
        readyState: 'complete',
        body: { scrollHeight: 100 },
        documentElement: { scrollHeight: 100 },
        createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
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
    };
    sandboxWindow.window = sandboxWindow;
    vm.runInContext(
      script,
      vm.createContext({
        ...sandboxWindow,
        globalThis: sandboxWindow,
        self: sandboxWindow,
        parent: parentWindow,
        document: sandboxWindow.document,
      }),
    );

    // 1. Pinia 4 / Vue 3 runtime flags
    expect(sandboxWindow.__VUE_PROD_DEVTOOLS__).toBe(true);
    expect(sandboxWindow.__VUE_OPTIONS_API__).toBe(true);
    expect(sandboxWindow.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__).toBe(false);

    // 2. Dynamic SillyTavern & SillyTavern.getContext() forwarding
    const st = sandboxWindow.SillyTavern as Record<string, any>;
    expect('getWorldInfoNames' in st).toBe(true);
    expect('callGenericPopup' in st).toBe(true);
    expect('POPUP_RESULT' in st).toBe(true);
    expect(st.getWorldInfoNames()).toEqual(['明日方舟v0.6', '明日方舟剧情世界书']);
    expect(st.getContext().getWorldInfoNames()).toEqual(['明日方舟v0.6', '明日方舟剧情世界书']);
    expect(st.POPUP_RESULT).toEqual({ AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null });
    expect(st.getContext().POPUP_RESULT).toEqual({ AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null });

    expect(await st.callGenericPopup('确认更新世界书？', st.POPUP_TYPE.CONFIRM)).toBe(1);
    expect(await st.getContext().callGenericPopup('输入备份标签', st.POPUP_TYPE.INPUT, 'v1.42')).toBe('v1.42-edited');
    expect(popupCalls).toEqual([
      { content: '确认更新世界书？', type: 2, inputValue: undefined },
      { content: '输入备份标签', type: 3, inputValue: 'v1.42' },
    ]);

    await st.writeExtensionField(0, 'plot_mgr', { ver: '3.23' });
    await st.getContext().writeExtensionFieldBulk(0, { extra_a: 1, extra_b: 2 });
    expect(extWrites).toEqual([
      { chid: 0, key: 'plot_mgr', val: { ver: '3.23' } },
      { chid: 0, key: 'extra_a', val: 1 },
      { chid: 0, key: 'extra_b', val: 2 },
    ]);
  });

  it('supports updateScriptButtonsWith with sync & async updaters, per-script isolation, and host panel bridge forwarding', async () => {
    const stageHtml = buildHelperScriptsStageHtml([
      {
        id: 'btn-script-a',
        name: 'Button Script A',
        button: { enabled: true, buttons: [{ name: '打开面板', visible: true }] },
        content: `
          const afterSync = updateScriptButtonsWith((btns) => [
            ...btns,
            { name: '检查更新', visible: true },
          ]);
          window.results.aAfterSync = afterSync;
          const afterAsync = await TavernHelper.updateScriptButtonsWith(async (btns) => {
            await Promise.resolve();
            return btns.map((b) => (b.name === '打开面板' ? { ...b, visible: false } : b));
          });
          window.results.aAfterAsync = afterAsync;
          window.results.aFinal = getScriptButtons();
        `,
      },
      {
        id: 'btn-script-b',
        name: 'Button Script B',
        button: { enabled: true, buttons: [{ name: '状态栏', visible: false }] },
        content: `
          window.results.bInitial = getScriptButtons();
          window.results.bUpdated = await updateScriptButtonsWith(async (btns) => [
            ...btns.map((b) => ({ ...b, visible: true })),
            { name: 'B专属按钮', visible: true },
          ]);
        `,
      },
    ]);
    const doc = buildSandboxedSrcDoc(stageHtml, {
      widgetId: 'w-script-buttons-with',
      charName: 'Alice',
      userName: 'Master',
      statData: {},
      helperRuntime: true,
    });
    const scriptTags = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const posted: Array<Record<string, unknown>> = [];
    const results: Record<string, unknown> = {};
    const sandboxWindow: Record<string, unknown> = {
      parent: {
        postMessage(msg: Record<string, unknown>) {
          posted.push(msg);
        },
      },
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
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(results).toEqual({
      aAfterSync: [
        { name: '打开面板', visible: true },
        { name: '检查更新', visible: true },
      ],
      aAfterAsync: [
        { name: '打开面板', visible: false },
        { name: '检查更新', visible: true },
      ],
      aFinal: [
        { name: '打开面板', visible: false },
        { name: '检查更新', visible: true },
      ],
      bInitial: [{ name: '状态栏', visible: false }],
      bUpdated: [
        { name: '状态栏', visible: true },
        { name: 'B专属按钮', visible: true },
      ],
    });
    expect(posted.filter((m) => m.type === 'tavern:scriptError')).toEqual([]);
    const buttonSyncPosts = posted.filter((m) => m.type === 'tavern:scriptButtonsSync');
    expect(buttonSyncPosts).toContainEqual({
      widgetId: 'w-script-buttons-with',
      type: 'tavern:scriptButtonsSync',
      scriptId: 'btn-script-a',
      buttons: [
        { name: '打开面板', visible: false },
        { name: '检查更新', visible: true },
      ],
    });
    expect(buttonSyncPosts).toContainEqual({
      widgetId: 'w-script-buttons-with',
      type: 'tavern:scriptButtonsSync',
      scriptId: 'btn-script-b',
      buttons: [
        { name: '状态栏', visible: true },
        { name: 'B专属按钮', visible: true },
      ],
    });

    // Verify installPanelBridge forwards updateScriptButtonsWith to the host window and cleans up
    const fakeHostJQ = Object.assign(() => ({ off() {} }), {
      noConflict: vi.fn(),
      valHooks: {},
      __tavernHostOwned: true,
    });
    const hostWin: Record<string, unknown> = { $: fakeHostJQ, jQuery: fakeHostJQ };
    vi.stubGlobal('window', hostWin);
    vi.stubGlobal('document', { nodeType: 9 });
    try {
      const cleanup = installPanelBridge({ contentWindow: sandboxWindow } as unknown as HTMLIFrameElement);
      expect(typeof hostWin.updateScriptButtonsWith).toBe('function');
      cleanup();
      expect('updateScriptButtonsWith' in hostWin).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('IS_HELPER_RUNTIME host jQuery.valHooks.textarea cross-card & reload anti-leak regression', () => {
  type TextareaHook = {
    get?: (elem: any) => unknown;
    set?: (elem: any, value: unknown) => unknown;
  };

  function createMockHostJQuery(
    textarea: { id: string; value: string; dispatchEvent: (e: any) => boolean; ownerDocument?: any },
    opts: { hostOwned?: boolean; initialTextareaHook?: TextareaHook } = {},
  ) {
    const offCalls: unknown[] = [];
    const valHooks: Record<string, TextareaHook | undefined> = {};
    if (opts.initialTextareaHook) {
      valHooks.textarea = opts.initialTextareaHook;
    }
    const jq = Object.assign(
      function hostJQ(selector: unknown) {
        const matched = selector === '#send_textarea' || selector === textarea ? [textarea] : [];
        return {
          length: matched.length,
          0: matched[0],
          val(next?: unknown) {
            if (arguments.length === 0) return matched[0]?.value ?? '';
            const el = matched[0];
            if (el) {
              const hook = valHooks.textarea;
              const handled = hook && typeof hook.set === 'function' ? hook.set.call(el, el, next) : undefined;
              if (handled === undefined) el.value = next == null ? '' : String(next);
            }
            return this;
          },
          off() {
            offCalls.push(selector);
            return this;
          },
        };
      },
      {
        noConflict: vi.fn(),
        valHooks,
        ...(opts.hostOwned ? { __tavernHostOwned: true } : {}),
      },
    ) as unknown as Record<string, any> & ((sel: unknown) => any);
    return { jq, offCalls };
  }

  function mountHelperRealm(parentWindow: Record<string, unknown>, widgetId: string) {
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId,
      charName: `Char-${widgetId}`,
      userName: 'Doctor',
      statData: {},
      helperRuntime: true,
    });
    const script = extractMainShimScript(srcDoc);
    const windowListeners = new Map<string, Array<(evt: unknown) => void>>();

    const sandboxDoc = {
      nodeType: 9,
      readyState: 'complete',
      body: { scrollHeight: 100 },
      documentElement: { scrollHeight: 100 },
      createElement: () => ({ nodeType: 1, appendChild() {}, insertBefore() {}, setAttribute() {}, addEventListener() {} }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const realmObj: Record<string, unknown> = {
      parent: parentWindow,
      document: sandboxDoc,
      closed: false,
      addEventListener(type: string, fn: (evt: unknown) => void) {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type)!.push(fn);
      },
      removeEventListener(type: string, fn: (evt: unknown) => void) {
        const list = windowListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(evt: { type: string }) {
        for (const fn of [...(windowListeners.get(evt.type) ?? [])]) fn(evt);
        return true;
      },
      setTimeout,
      clearTimeout,
      console,
    };
    realmObj.window = realmObj;
    realmObj.self = realmObj;
    realmObj.globalThis = realmObj;

    const ctx = vm.createContext(realmObj);
    // Define Event inside the child VM realm so we can detect cross-realm execution or dead-realm calls
    vm.runInContext(
      `
      this.__deadTrap = false;
      this.__eventConstructCount = 0;
      this.Event = class ChildRealmEvent {
        constructor(type, init) {
          this.type = type;
          this.bubbles = Boolean(init && init.bubbles);
          globalThis.__eventConstructCount += 1;
          if (globalThis.__deadTrap) {
            globalThis.__deadTrapHit = (globalThis.__deadTrapHit || 0) + 1;
          }
        }
      };
      `,
      ctx,
    );
    vm.runInContext(script, ctx);

    const unmount = () => {
      realmObj.__deadTrap = true;
      (realmObj.dispatchEvent as (e: { type: string }) => void)({ type: 'pagehide' });
      realmObj.closed = true;
    };
    const silentClose = () => {
      realmObj.__deadTrap = true;
      realmObj.closed = true;
    };

    return {
      ctx,
      win: realmObj,
      RealmFunction: vm.runInContext('Function', ctx) as FunctionConstructor,
      getDeadTrapHits: () => Number(realmObj.__deadTrapHit || 0),
      unmount,
      silentClose,
    };
  }

  it('reuses host-Realm valHooks.textarea without iframe closures across card A -> card B -> reload when ensureHostJQuery() or installPanelBridge() is used, and does not override confirm/prompt or expose removed script_trees APIs', () => {
    const dispatched: string[] = [];
    const hostEventCtor = class HostEvent {
      type: string;
      bubbles: boolean;
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type;
        this.bubbles = Boolean(init?.bubbles);
      }
    };
    const hostTextarea = {
      id: 'send_textarea',
      value: '',
      ownerDocument: { defaultView: { Event: hostEventCtor } },
      dispatchEvent(evt: { type: string }) {
        dispatched.push(evt.type);
        return true;
      },
    };

    // --- Path 1: Host has already run ensureHostJQuery() ---
    const { jq: hostJQ } = createMockHostJQuery(hostTextarea, { hostOwned: true });
    let parentConfirmCalls = 0;
    let parentPromptCalls = 0;
    const hostWin: Record<string, unknown> = {
      $: hostJQ,
      jQuery: hostJQ,
      Event: hostEventCtor,
      confirm: () => {
        parentConfirmCalls += 1;
        return true;
      },
      prompt: () => {
        parentPromptCalls += 1;
        return 'from-host';
      },
      document: {
        nodeType: 9,
        defaultView: null as unknown,
        getElementById: (id: string) => (id === 'send_textarea' ? hostTextarea : null),
        querySelectorAll: () => [],
      },
      postMessage() {},
    };
    (hostWin.document as Record<string, unknown>).defaultView = hostWin;
    hostTextarea.ownerDocument = hostWin.document as any;

    vi.stubGlobal('window', hostWin);
    vi.stubGlobal('document', hostWin.document);
    try {
      ensureHostJQuery();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(hostJQ.__tavernComposerValHookInstalled).toBe(true);
    expect(typeof hostWin.__tavernEnsureComposerValHook).toBe('function');
    const hostHook = hostJQ.valHooks.textarea;
    expect(hostHook?.set).toBeTypeOf('function');
    expect(hostHook!.set instanceof Function).toBe(true);

    // Card A mounts
    const cardA = mountHelperRealm(hostWin, 'card-a-stage-1');
    expect(hostJQ.valHooks.textarea).toBe(hostHook);
    expect(hostJQ.__tavernTempValHookState).toBeUndefined();

    // Verify removed APIs are NOT exposed and window.confirm/prompt are NOT forwarded to parent
    const thA = cardA.win.TavernHelper as Record<string, unknown>;
    expect('getScriptTrees' in cardA.win).toBe(false);
    expect('replaceScriptTrees' in cardA.win).toBe(false);
    expect('updateScriptTreesWith' in cardA.win).toBe(false);
    expect('getScriptTrees' in thA).toBe(false);
    expect('replaceScriptTrees' in thA).toBe(false);
    expect('updateScriptTreesWith' in thA).toBe(false);
    expect(cardA.win.confirm).toBeUndefined();
    expect(cardA.win.prompt).toBeUndefined();
    expect(parentConfirmCalls).toBe(0);
    expect(parentPromptCalls).toBe(0);

    (cardA.win.$ as (sel: string) => any)('#send_textarea').val('from-card-a');
    expect(hostTextarea.value).toBe('from-card-a');
    expect(dispatched).toEqual(['input']);

    // Unmount Card A -> switch to Card B -> reload Card B
    cardA.unmount();
    const cardB = mountHelperRealm(hostWin, 'card-b-stage-1');
    expect(hostJQ.valHooks.textarea).toBe(hostHook);
    expect(hostJQ.valHooks.textarea.set instanceof cardA.RealmFunction).toBe(false);

    cardB.unmount();
    const cardBReload = mountHelperRealm(hostWin, 'card-b-stage-2');
    expect(hostJQ.valHooks.textarea).toBe(hostHook);
    expect(hostJQ.__tavernTempValHookState).toBeUndefined();

    (cardBReload.win.$ as (sel: string) => any)('#send_textarea').val('from-card-b-reloaded');
    expect(hostTextarea.value).toBe('from-card-b-reloaded');
    expect(dispatched).toEqual(['input', 'input']);
    expect(cardA.getDeadTrapHits()).toBe(0);
    expect(cardB.getDeadTrapHits()).toBe(0);

    // Unmount Card B Reload -> host hook remains purely in host Realm with zero dead iframe closures
    cardBReload.unmount();
    expect(hostJQ.valHooks.textarea).toBe(hostHook);
    hostJQ('#send_textarea').val('after-all-unmount');
    expect(hostTextarea.value).toBe('after-all-unmount');
    expect(dispatched).toEqual(['input', 'input', 'input']);
    expect(cardA.getDeadTrapHits()).toBe(0);
    expect(cardBReload.getDeadTrapHits()).toBe(0);

    // --- Path 2: Bare host jQuery paired with installPanelBridge() delegates to host Realm ---
    dispatched.length = 0;
    const { jq: bridgedJQ } = createMockHostJQuery(hostTextarea, { hostOwned: false });
    const bridgedHostWin: Record<string, unknown> = {
      $: bridgedJQ,
      jQuery: bridgedJQ,
      Event: hostEventCtor,
      document: {
        nodeType: 9,
        defaultView: null as unknown,
        getElementById: (id: string) => (id === 'send_textarea' ? hostTextarea : null),
        querySelectorAll: () => [],
      },
      postMessage() {},
    };
    (bridgedHostWin.document as Record<string, unknown>).defaultView = bridgedHostWin;
    hostTextarea.ownerDocument = bridgedHostWin.document as any;

    let teardownBridge!: () => void;
    vi.stubGlobal('window', bridgedHostWin);
    vi.stubGlobal('document', bridgedHostWin.document);
    try {
      const dummyFrame = { contentWindow: null } as unknown as HTMLIFrameElement;
      teardownBridge = installPanelBridge(dummyFrame);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(typeof bridgedHostWin.__tavernEnsureComposerValHook).toBe('function');

    const card = mountHelperRealm(bridgedHostWin, 'bridged-card-a');
    expect(bridgedJQ.__tavernComposerValHookInstalled).toBe(true);
    expect(bridgedJQ.__tavernTempValHookState).toBeUndefined();
    expect(bridgedJQ.valHooks.textarea.set instanceof Function).toBe(true);
    expect(bridgedJQ.valHooks.textarea.set instanceof card.RealmFunction).toBe(false);

    (card.win.$ as (sel: string) => any)('#send_textarea').val('via-host-delegation');
    expect(hostTextarea.value).toBe('via-host-delegation');
    expect(dispatched).toEqual(['input']);

    card.unmount();
    vi.stubGlobal('window', bridgedHostWin);
    vi.stubGlobal('document', bridgedHostWin.document);
    try {
      teardownBridge();
    } finally {
      vi.unstubAllGlobals();
    }
    expect('__tavernEnsureComposerValHook' in bridgedHostWin).toBe(false);
  });

  it('uses single-stage reversible temp valHooks on bare parent.jQuery without permanent flags or closure chaining across overlapping card switch, sandbox reload, silent close, and full teardown', () => {
    const dispatched: string[] = [];
    const origSetCalls: Array<{ id: string; value: unknown }> = [];
    const hostEventCtor = class HostEvent {
      type: string;
      bubbles: boolean;
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type;
        this.bubbles = Boolean(init?.bubbles);
      }
    };
    const hostTextarea = {
      id: 'send_textarea',
      value: '',
      ownerDocument: { defaultView: { Event: hostEventCtor } },
      dispatchEvent(evt: { type: string }) {
        dispatched.push(evt.type);
        return true;
      },
    };
    const origTextareaHook: TextareaHook = {
      set(elem: any, value: unknown) {
        origSetCalls.push({ id: elem?.id ?? '', value });
        return undefined;
      },
    };

    // Bare parent.jQuery WITHOUT ensureHostJQuery() and WITHOUT __tavernEnsureComposerValHook
    const { jq: bareJQ } = createMockHostJQuery(hostTextarea, {
      hostOwned: false,
      initialTextareaHook: origTextareaHook,
    });
    const bareHostWin: Record<string, unknown> = {
      $: bareJQ,
      jQuery: bareJQ,
      Event: hostEventCtor,
      document: {
        nodeType: 9,
        defaultView: null as unknown,
        getElementById: (id: string) => (id === 'send_textarea' ? hostTextarea : null),
        querySelectorAll: () => [],
      },
      postMessage() {},
    };
    (bareHostWin.document as Record<string, unknown>).defaultView = bareHostWin;
    hostTextarea.ownerDocument = bareHostWin.document as any;

    // 1. Mount Card A on bare parent.jQuery -> must NOT set permanent __tavernComposerValHookInstalled or state object
    const cardA = mountHelperRealm(bareHostWin, 'bare-card-a');
    expect(bareJQ.__tavernComposerValHookInstalled).toBeUndefined();
    expect('__tavernTempValHookState' in bareJQ).toBe(false);
    expect(bareJQ.valHooks.textarea).not.toBe(origTextareaHook);
    expect(bareJQ.valHooks.textarea.__tavernOrigValHook).toBe(origTextareaHook);

    (cardA.win.$ as (sel: string) => any)('#send_textarea').val('bare-from-a');
    expect(hostTextarea.value).toBe('bare-from-a');
    expect(dispatched).toEqual(['input']);
    expect(origSetCalls).toEqual([{ id: 'send_textarea', value: 'bare-from-a' }]);

    // 2. Overlapping card switch: Card B mounts BEFORE Card A unmounts, directly unwrapping origTextareaHook without chaining Card A
    const cardB = mountHelperRealm(bareHostWin, 'bare-card-b');
    cardA.unmount();

    expect('__tavernTempValHookState' in bareJQ).toBe(false);
    expect(bareJQ.valHooks.textarea.set instanceof cardA.RealmFunction).toBe(false);
    expect(bareJQ.valHooks.textarea.set instanceof cardB.RealmFunction).toBe(true);
    expect(bareJQ.valHooks.textarea.__tavernOrigValHook).toBe(origTextareaHook);

    (cardB.win.$ as (sel: string) => any)('#send_textarea').val('bare-from-b');
    expect(hostTextarea.value).toBe('bare-from-b');
    expect(dispatched).toEqual(['input', 'input']);
    expect(origSetCalls).toEqual([
      { id: 'send_textarea', value: 'bare-from-a' },
      { id: 'send_textarea', value: 'bare-from-b' },
    ]);
    expect(cardA.getDeadTrapHits()).toBe(0);

    // 3. Unmount Card B -> must cleanly restore original valHooks.textarea
    cardB.unmount();
    expect(bareJQ.valHooks.textarea).toBe(origTextareaHook);
    expect('__tavernTempValHookState' in bareJQ).toBe(false);

    // 4. Sandbox reload (Card B2) -> must NOT skip installation due to a stale flag
    const cardBReload = mountHelperRealm(bareHostWin, 'bare-card-b-reload');
    expect(bareJQ.valHooks.textarea).not.toBe(origTextareaHook);
    (cardBReload.win.$ as (sel: string) => any)('#send_textarea').val('bare-from-b-reload');
    expect(hostTextarea.value).toBe('bare-from-b-reload');
    expect(dispatched).toEqual(['input', 'input', 'input']);
    expect(cardA.getDeadTrapHits()).toBe(0);
    expect(cardB.getDeadTrapHits()).toBe(0);

    // Full teardown restores everything cleanly
    cardBReload.unmount();
    expect(bareJQ.valHooks.textarea).toBe(origTextareaHook);
    expect('__tavernTempValHookState' in bareJQ).toBe(false);

    // 5. Bare parent.jQuery with NO original valHooks.textarea + silent close (no pagehide fired)
    const { jq: emptyBareJQ } = createMockHostJQuery(hostTextarea, { hostOwned: false });
    expect('textarea' in emptyBareJQ.valHooks).toBe(false);
    const emptyHostWin: Record<string, unknown> = {
      ...bareHostWin,
      $: emptyBareJQ,
      jQuery: emptyBareJQ,
    };
    const cardC = mountHelperRealm(emptyHostWin, 'bare-card-c');
    expect('textarea' in emptyBareJQ.valHooks).toBe(true);

    // Silently close Card C without firing pagehide; next valHooks call must self-detach and not run dead Card C closure
    cardC.silentClose();
    dispatched.length = 0;
    const silentRes = emptyBareJQ.valHooks.textarea.set(hostTextarea, 'after-silent-close');
    expect(silentRes).toBeUndefined();
    expect('textarea' in emptyBareJQ.valHooks).toBe(false);
    expect('__tavernTempValHookState' in emptyBareJQ).toBe(false);
    expect(dispatched).toEqual([]);
    expect(cardC.getDeadTrapHits()).toBe(0);
  });

  it('keeps shared waitGlobalInitialized pending entry alive for iframe B when iframe A unmounts early, and cleans up once the last waiter exits', async () => {
    const sharedHostWin: Record<string, unknown> = {
      document: {
        nodeType: 9,
        defaultView: null as unknown,
        getElementById: () => null,
        querySelectorAll: () => [],
      },
      postMessage() {},
    };
    (sharedHostWin.document as Record<string, unknown>).defaultView = sharedHostWin;

    const frameA = mountHelperRealm(sharedHostWin, 'wait-global-a');
    const frameB = mountHelperRealm(sharedHostWin, 'wait-global-b');
    const framePublisher = mountHelperRealm(sharedHostWin, 'wait-global-pub');

    const waitA1 = (frameA.win.waitGlobalInitialized as (name: string) => Promise<unknown>)('SharedPlotApi');
    // Duplicate wait on the same name from iframe A must only increment waiters once
    const waitA2 = (frameA.win.waitGlobalInitialized as (name: string) => Promise<unknown>)('SharedPlotApi');
    const waitB = (frameB.win.waitGlobalInitialized as (name: string) => Promise<unknown>)('SharedPlotApi');

    const pendingMap = sharedHostWin.__TAVERN_PENDING_GLOBALS__ as Map<string, { waiters: number }>;
    expect(typeof pendingMap?.get).toBe('function');
    expect(pendingMap.get('SharedPlotApi')?.waiters).toBe(2);

    // Unmount iframe A before SharedPlotApi is initialized: pending entry must survive for iframe B!
    frameA.unmount();
    expect(pendingMap.has('SharedPlotApi')).toBe(true);
    expect(pendingMap.get('SharedPlotApi')?.waiters).toBe(1);

    // Publisher initializes SharedPlotApi -> iframe B must resolve cleanly (not hang!) and dead iframe A must not be written
    const apiPayload = { version: '3.24', ready: true };
    (framePublisher.win.initializeGlobal as (name: string, val: unknown) => void)('SharedPlotApi', apiPayload);

    await expect(waitB).resolves.toEqual(apiPayload);
    await expect(waitA1).resolves.toEqual(apiPayload);
    await expect(waitA2).resolves.toEqual(apiPayload);
    expect(frameB.win.SharedPlotApi).toEqual(apiPayload);
    expect('SharedPlotApi' in frameA.win).toBe(false);
    expect(pendingMap.has('SharedPlotApi')).toBe(false);

    // Unresolved wait: when the last waiter exits, the pending entry and empty bare-host maps are cleaned up
    void (frameB.win.waitGlobalInitialized as (name: string) => Promise<unknown>)('OrphanApi');
    expect(pendingMap.get('OrphanApi')?.waiters).toBe(1);
    frameB.unmount();
    expect(pendingMap.has('OrphanApi')).toBe(false);

    framePublisher.unmount();
    expect('__TAVERN_SHARED_GLOBALS__' in sharedHostWin).toBe(false);
    expect('__TAVERN_PENDING_GLOBALS__' in sharedHostWin).toBe(false);
  });
});
