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

  it('supports synchronous getTavernRegexes with scopedRegexes, opt.type, script tree APIs, and SillyTavern direct properties', async () => {
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-sync-regex-trees',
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
    const scriptTrees: Record<string, Array<Record<string, unknown>>> = {
      global: [{ type: 'script', id: 'g-s1', name: 'GlobalHelper', content: 'console.log("g")', enabled: true }],
      preset: [{ type: 'script', id: 'p-s1', name: 'PresetHelper', content: 'console.log("p")', enabled: true }],
      character: [{ type: 'script', id: 'pm-1', name: '剧情管理器', content: '// v2.8', enabled: true }],
    };
    const controlCalls: Array<{ op: string; payload: Record<string, unknown> }> = [];

    const controlHandler: SandboxHelperControlHandler = async ({ op, payload }) => {
      controlCalls.push({ op, payload });
      if (op === 'regexReplace') {
        const sc = String(payload.scope || 'character');
        savedRegexes[sc] = Array.isArray(payload.regexes) ? (payload.regexes as Array<Record<string, unknown>>) : [];
        return { ok: true, data: { regexes: savedRegexes[sc] } };
      }
      if (op === 'scriptTreesGet') {
        const tp = String(payload.type || 'character');
        return { ok: true, data: { ok: true, type: tp, trees: scriptTrees[tp] ?? [] } };
      }
      if (op === 'scriptTreesReplace') {
        const tp = String(payload.type || 'character');
        scriptTrees[tp] = Array.isArray(payload.trees) ? (payload.trees as Array<Record<string, unknown>>) : [];
        return { ok: true, data: { ok: true, changed: true, type: tp, trees: scriptTrees[tp] } };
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

    // 4. getScriptTrees / replaceScriptTrees / updateScriptTreesWith
    expect(typeof sandboxWindow.getScriptTrees).toBe('function');
    expect(typeof sandboxWindow.replaceScriptTrees).toBe('function');
    expect(typeof sandboxWindow.updateScriptTreesWith).toBe('function');
    const charTrees = await th.getScriptTrees({ type: 'character' });
    expect(charTrees).toEqual([{ type: 'script', id: 'pm-1', name: '剧情管理器', content: '// v2.8', enabled: true }]);
    await th.updateScriptTreesWith(
      (trees: Array<Record<string, unknown>>) =>
        trees.map((node) => (node.id === 'pm-1' ? { ...node, content: '// v2.9' } : node)),
      { type: 'character' },
    );
    expect(scriptTrees.character[0].content).toBe('// v2.9');
    expect((await th.getScriptTrees({ type: 'char' }))[0].content).toBe('// v2.9');

    // 5. SillyTavern direct properties + getContext() delegation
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

  it('supports synchronous getScriptTrees().filter() via __tavernGetScriptTreesSync, Pinia 4 __VUE_* globals, and dynamic SillyTavern method forwarding', async () => {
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

    // helperRuntime frames expose Pinia 4 __VUE_* globals, sync getScriptTrees, and dynamic SillyTavern forwarding
    const srcDoc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-sync-trees-st-forward',
      charName: '明日方舟',
      userName: '博士',
      statData: {},
      helperRuntime: true,
    });
    const script = extractMainShimScript(srcDoc);

    const listeners: Array<(evt: unknown) => void> = [];
    const syncTreeCache: Partial<Record<'global' | 'preset' | 'character', Array<Record<string, unknown>>>> = {
      character: [
        { type: 'script', id: 'ark-ui', name: 'ARK_UI v6.1.6', content: '// ark', enabled: true },
        { type: 'script', id: 'pm-v28', name: '剧情管理器v2.8', content: '// v3.23', enabled: true },
        { type: 'script', id: 'old-disabled', name: '旧脚本', content: '// off', enabled: false },
      ],
    };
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

    const controlHandler: SandboxHelperControlHandler = async ({ op, payload }) => {
      if (op === 'scriptTreesGet') {
        const tp = String(payload.type || 'character') as 'global' | 'preset' | 'character';
        return {
          ok: true,
          data: {
            ok: true,
            type: tp,
            trees: syncTreeCache[tp] ?? [{ type: 'script', id: 'p-async', name: 'PresetAsync', enabled: true }],
          },
        };
      }
      if (op === 'scriptTreesReplace') {
        const tp = String(payload.type || 'character') as 'global' | 'preset' | 'character';
        const nextTrees = Array.isArray(payload.trees) ? (payload.trees as Array<Record<string, unknown>>) : [];
        syncTreeCache[tp] = nextTrees;
        return { ok: true, data: { ok: true, changed: true, type: tp, trees: nextTrees } };
      }
      return { ok: false, error: `unsupported ${op}` };
    };

    const parentWindow: Record<string, unknown> = {
      origin: 'https://abc.scf.usercontent.goog',
      SillyTavern: { getContext: () => parentContext },
      __tavernGetScriptTreesSync(type: 'global' | 'preset' | 'character') {
        return syncTreeCache[type] ? JSON.parse(JSON.stringify(syncTreeCache[type])) : undefined;
      },
      __tavernSetScriptTreesSync(type: 'global' | 'preset' | 'character', trees: Array<Record<string, unknown>>) {
        syncTreeCache[type] = JSON.parse(JSON.stringify(trees));
      },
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

    // 2. Synchronous getScriptTrees({ type: 'character' }).filter(...) + updateScriptTreesWith sync write-through
    const th = sandboxWindow.TavernHelper as Record<string, any>;
    const rawSyncTrees = th.getScriptTrees({ type: 'character' });
    expect(Array.isArray(rawSyncTrees)).toBe(true);
    const enabledCharTrees = (sandboxWindow.getScriptTrees as (opt?: unknown) => Array<Record<string, unknown>>)({
      type: 'character',
    }).filter((node) => Boolean(node.enabled));
    expect(enabledCharTrees.map((n) => n.id)).toEqual(['ark-ui', 'pm-v28']);

    // Mutating returned array does not mutate host sync cache
    rawSyncTrees[0].name = 'MUTATED';
    expect(th.getScriptTrees({ type: 'character' })[0].name).toBe('ARK_UI v6.1.6');

    await th.updateScriptTreesWith(
      (trees: Array<Record<string, unknown>>) =>
        trees.map((n) => (n.id === 'pm-v28' ? { ...n, content: '// v3.24' } : n)),
      { type: 'character' },
    );
    expect(
      th.getScriptTrees({ type: 'character' }).find((n: Record<string, unknown>) => n.id === 'pm-v28')?.content,
    ).toBe('// v3.24');

    // Uncached scope ('preset') falls back cleanly to async helperControl
    const presetFallback = th.getScriptTrees({ type: 'preset' });
    expect(typeof presetFallback?.then).toBe('function');
    expect(await presetFallback).toEqual([{ type: 'script', id: 'p-async', name: 'PresetAsync', enabled: true }]);

    // 3. Dynamic SillyTavern & SillyTavern.getContext() forwarding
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
