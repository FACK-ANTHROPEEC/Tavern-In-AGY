import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildSandboxedSrcDoc } from '../src/ui/sandbox-shim.js';

function createFakeElement(tag: string) {
  const listeners = new Map<string, Array<(ev: any) => void>>();
  const attrs = new Map<string, string>();
  const children: any[] = [];
  const el: any = {
    tagName: tag.toUpperCase(),
    textContent: '',
    type: '',
    style: { cssText: '', marginTop: '' },
    isConnected: true,
    parentElement: null,
    children,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    appendChild: (c: any) => { c.parentElement = el; children.push(c); return c; },
    remove: () => {
      if (!el.parentElement) return;
      const idx = el.parentElement.children.indexOf(el);
      if (idx >= 0) el.parentElement.children.splice(idx, 1);
      el.parentElement = null;
    },
    contains: (target: any) => target === el || children.some(c => c.contains?.(target)),
    getBoundingClientRect: () => ({ top: 40, left: 0, right: 100, bottom: 70, width: 100, height: 30 }),
    scrollIntoView: () => {},
    focus: () => {},
    addEventListener: (type: string, fn: (ev: any) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      listeners.set(type, (listeners.get(type) ?? []).filter(f => f !== fn));
    },
    dispatch: (type: string, ev: any = {}) => {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ target: el, preventDefault() {}, stopPropagation() {}, ...ev });
      }
    },
    click: () => el.dispatch('click'),
  };
  return el;
}

describe('non-helper widget confirm/alert/toastr compatibility shim', () => {
  it('opens an inline confirmation dialog when native confirm() is silently suppressed and replays the click', () => {
    const doc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'w-confirm',
      charName: 'Alice',
      userName: 'User',
      statData: {},
      currentMessageId: 0,
      storyTurns: [],
      helperRuntime: false,
    });
    const shimJs = doc.slice(doc.indexOf('<script>') + '<script>'.length, doc.indexOf('</script>'));
    const body = createFakeElement('body');
    const docListeners = new Map<string, Array<(ev: any) => void>>();
    const posted: any[] = [];
    const fakeDocument: any = {
      readyState: 'complete',
      body,
      documentElement: { clientHeight: 600 },
      createElement: createFakeElement,
      querySelectorAll: () => [],
      dispatchEvent: () => {},
      addEventListener: (type: string, fn: (ev: any) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: (ev: any) => void) => {
        docListeners.set(type, (docListeners.get(type) ?? []).filter(f => f !== fn));
      },
    };
    const fakeWindow: any = {
      parent: { postMessage: (msg: any) => posted.push(msg) },
      addEventListener: () => {},
      confirm: () => false,
      alert: () => {},
      innerHeight: 600,
      scrollY: 0,
      getComputedStyle: () => ({ paddingBottom: '0', marginBottom: '0', position: 'static', display: 'block', getPropertyValue: () => '' }),
    };

    const ctx = vm.createContext({
      window: fakeWindow,
      document: fakeDocument,
      Element: class {},
      performance: { now: () => 0 },
      console, setTimeout, clearTimeout, Promise, Map, Set, Symbol, JSON, Object, Array, Number, String, Boolean, Math, Date, RegExp, Error, TextEncoder,
    });
    // Attach fake button inside Element hierarchy so instanceof Element passes.
    const btn = createFakeElement('button');
    Object.setPrototypeOf(btn, ctx.Element.prototype);
    body.appendChild(btn);

    vm.runInContext(shimJs, ctx);

    let confirmedCount = 0;
    btn.addEventListener('click', () => {
      if (fakeWindow.confirm('Proceed with action?')) confirmedCount += 1;
    });

    // Simulate user click -> capture listener records click target -> suppressed confirm() returns false & mounts modal.
    for (const fn of docListeners.get('click') ?? []) fn({ target: btn });
    btn.click();
    expect(confirmedCount).toBe(0);
    const modal = body.children.find((c: any) => c.getAttribute('role') === 'dialog');
    expect(modal).toBeTruthy();

    // Clicking the modal's confirm button replays the original button click with approval.
    const okBtn = modal.children[0].children[2].children[1];
    okBtn.click();
    expect(confirmedCount).toBe(1);
    expect(body.children.some((c: any) => c.getAttribute('role') === 'dialog')).toBe(false);

    // Non-helper alert() falls back to visible toast notification when native alert() returns immediately.
    fakeWindow.alert('Done');
    expect(body.children.some((c: any) => c.getAttribute('role') === 'status' && c.textContent === 'Done')).toBe(true);
    expect(posted.some((m: any) => m.type === 'tavern:toast' && m.text === 'Done')).toBe(true);
  });
});
