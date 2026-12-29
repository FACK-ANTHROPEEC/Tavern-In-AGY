// 托管扩展共用宿主页。只清理经宿主登记的资源和扩展槽新增节点，不能整槽清空或移除全局监听器。
type Cleanup = () => void;
interface Owner {
  id: string;
  disposed: boolean;
  cleanups: Set<Cleanup>;
}

const frames: Array<{ owner: Owner }> = [];
const ownedNodes = new WeakSet<Node>();

function runCleanup(owner: Owner, cleanup: Cleanup) {
  try { cleanup(); } catch (error) { console.warn('清理扩展资源失败', owner.id, error); }
}

function register(owner: Owner, cleanup: Cleanup) {
  if (owner.disposed) runCleanup(owner, cleanup);
  else owner.cleanups.add(cleanup);
}

export function trackExtensionEffect(cleanup: Cleanup) {
  const owner = frames.at(-1)?.owner;
  if (owner) register(owner, cleanup);
  return () => { owner?.cleanups.delete(cleanup); };
}

// 监听器可能在脚本初始化很久后才执行，注册时保存归属。
export function capturedExtensionId() {
  return frames.at(-1)?.owner.id;
}

export function hasExtensionCapture() {
  return frames.length > 0;
}

function enter(owner: Owner) {
  const frame = { owner };
  frames.push(frame);
  const slots = typeof document === 'undefined' || !document.getElementById ? [] :
    ['extensions_settings', 'extensions_settings2', 'extensionsMenu']
      .map(id => document.getElementById(id))
      .filter((slot): slot is HTMLElement => Boolean(slot))
      .map(slot => ({ slot, before: new Set(slot.childNodes) }));
  const finish = () => {
    const index = frames.indexOf(frame);
    if (index < 0) return;
    frames.splice(index, 1);
    owner.cleanups.delete(finish);
    for (const { slot, before } of slots) {
      for (const node of [...slot.childNodes]) {
        if (before.has(node) || ownedNodes.has(node)) continue;
        ownedNodes.add(node);
        register(owner, () => {
          if (node.parentNode === slot) node.remove();
          ownedNodes.delete(node);
        });
      }
    }
  };
  owner.cleanups.add(finish);
  return finish;
}

export function beginExtensionCapture(id: string) {
  const owner: Owner = { id, disposed: false, cleanups: new Set() };
  const finish = enter(owner);
  return {
    finish,
    dispose() {
      if (owner.disposed) return;
      owner.disposed = true;
      finish();
      for (const cleanup of [...owner.cleanups].reverse()) runCleanup(owner, cleanup);
      owner.cleanups.clear();
    },
  };
}

// APP_READY 与命令回调可能在入口执行结束后才创建控件或注册新的监听。保留原回调的 this 与同步返回值。
export function captureExtensionCallback<T extends (...args: any[]) => unknown>(callback: T, ready = false): T {
  const owner = frames.at(-1)?.owner;
  if (!owner) return callback;
  return function (this: unknown, ...args: Parameters<T>) {
    if (owner.disposed) return;
    const finish = enter(owner);
    try {
      const result = callback.apply(this, args);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        if (!ready) return Promise.resolve(result).finally(finish);
        // 就绪回调卡住时仍要允许用户停用扩展。普通命令、生成和助手回执不设这个限制。
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('扩展就绪监听超时 ' + owner.id)), 5000);
        });
        return Promise.race([result, timeout]).finally(() => { clearTimeout(timer); finish(); });
      }
      finish();
      return result;
    } catch (error) {
      finish();
      throw error;
    }
  } as T;
}
