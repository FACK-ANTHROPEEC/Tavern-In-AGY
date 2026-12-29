import { recordDiagnostic } from '../runtime-diagnostics';
import { ST_COMPAT_VERSION, type ManagedExtensionInfo } from '../../core/types';
import { ExtensionResources } from './extension-resources';
import { stableStringify } from '../stable-json';
import { executeManagedExtensionModuleGraph, type ExecutedManagedExtensionGraph } from './extension-graph';
import { captureGenerationInterceptor, runGenerationInterceptors, type GenerationInterceptor } from './extension-interceptors';

export const BUILTIN_EXTENSION_NAMES = [
  'third-party/ST-Prompt-Template', 'third-party/JS-Slash-Runner', 'third-party/MagVarUpdate',
];

export interface ManagedExtensionStatus {
  state: 'loading' | 'ready' | 'missing' | 'failed' | 'reload';
  message?: string;
}

interface ExtensionBundle {
  info?: ManagedExtensionInfo;
  entryJsFile?: string;
  modules: Record<string, string>;
  css?: string;
}

export interface ExtensionHost {
  readModules(id: string, signal: AbortSignal): Promise<ExtensionBundle>;
  beginExtensionCapture(id: string): { finish(): void; dispose(): void };
  publish(statuses: Record<string, ManagedExtensionStatus>, loaded: string[]): void;
  ready(): Promise<void>;
  origin: string;
}

type Extension = ManagedExtensionInfo;
const normalize = (name: string) => name.replace(/^third-party\//, '');
const builtinIds = new Set(BUILTIN_EXTENSION_NAMES.map(normalize));
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

export function extensionRevision(ext: Extension) {
  return stableStringify([ext.id, ext.version, ext.sizeBytes, ext.commitSha, ext.updatedAt, ext.jsFile,
    ext.cssFile, ext.loadingOrder, ext.dependencies, ext.requires, ext.minimumClientVersion, ext.hooks, ext.generateInterceptor]);
}

// ST 的 requires 是 Extras 服务模块，dependencies 才是前端扩展。
// 先按清单顺序排队，再让必要的供应方先完成异步激活。环和缺项只阻断受影响的插件。
export function planExtensionActivation(list: Extension[]) {
  const blocked = new Map<string, string>();
  const ordered: Extension[] = [];
  const dependencies = new Map<string, string[]>();
  const enabled = list.filter(ext => ext.enabled).sort((a, b) =>
    (a.loadingOrder ?? 0) - (b.loadingOrder ?? 0) || a.displayName.localeCompare(b.displayName));
  const ids = new Set(enabled.map(ext => ext.id));
  for (const ext of enabled) {
    const deps = (ext.dependencies ?? []).map(normalize).filter(id => !builtinIds.has(id));
    dependencies.set(ext.id, deps);
    const missing = deps.filter(id => !ids.has(id));
    const minimum = ext.minimumClientVersion;
    if (minimum && ST_COMPAT_VERSION.localeCompare(minimum, undefined, { numeric: true, sensitivity: 'base' }) < 0) {
      blocked.set(ext.id, `需要 SillyTavern ${minimum}，当前兼容版本为 ${ST_COMPAT_VERSION}`);
    } else if (ext.requires?.length) {
      blocked.set(ext.id, `缺少 Extras 模块：${ext.requires.join('、')}`);
    } else if (missing.length) {
      blocked.set(ext.id, `依赖未安装或未启用：${missing.join('、')}`);
    }
  }
  const pending = new Map(enabled.filter(ext => !blocked.has(ext.id)).map(ext => [ext.id, ext]));
  while (pending.size) {
    const next = Array.from(pending.values()).find(ext => !dependencies.get(ext.id)!.some(id => pending.has(id)));
    if (!next) {
      for (const id of pending.keys()) blocked.set(id, '扩展依赖存在循环，请检查清单');
      break;
    }
    pending.delete(next.id);
    const unavailable = dependencies.get(next.id)!.filter(id => blocked.has(id));
    if (unavailable.length) blocked.set(next.id, `依赖不可用：${unavailable.join('、')}`);
    else ordered.push(next);
  }
  return { ordered, dependencies, blocked };
}

async function timed<T>(label: string, promise: Promise<T>, timeout: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时，请重开侧栏`)), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function invoke(graph: ExecutedManagedExtensionGraph, name?: string) {
  if (!name) return;
  const fn = graph.namespace[name];
  if (!Object.hasOwn(graph.namespace, name) || typeof fn !== 'function') throw new Error(`入口未导出函数 ${name}`);
  await timed(`扩展钩子 ${name} `, Promise.resolve(fn.call(graph.namespace)), 5000);
}

interface RunningExtension {
  manifest: Extension;
  graph: ExecutedManagedExtensionGraph;
  interceptor?: GenerationInterceptor;
  dispose(): void;
}

// 一个侧栏只允许一个插件进入执行和副作用捕获阶段。清单在读包期间变化时，
// 旧批次不能继续运行已停用的代码，也不要重跑仍然启用的旧式顶层脚本。
export class ManagedExtensionRuntime {
  readonly resources = new ExtensionResources();
  private active = new Map<string, RunningExtension>();
  private failed = new Map<string, { revision: string; message: string }>();
  private needsReload = new Set<string>();
  private disabled = new Set<string>();
  private initialized = false;
  private generation = 0;
  private queue = Promise.resolve();
  private pendingRead?: AbortController;
  private desired = new Map<string, string>();

  // 分片下载和入口执行共用队列。取消时让 RPC 停止读后续分片，
  // 即使宿主没有回执，也不能把下一次启停和发送堵在旧请求后面。
  private async readBundle(host: ExtensionHost, id: string) {
    const controller = new AbortController();
    this.pendingRead = controller;
    const { signal } = controller;
    try {
      const read = host.readModules(id, signal);
      const canceled = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return await timed('读取扩展模块', Promise.race([read, canceled]), 30000);
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      this.pendingRead = undefined;
    }
  }

  private generationInterceptors() {
    const interceptors: GenerationInterceptor[] = [];
    for (const [id, { interceptor }] of this.active) {
      if (this.desired.has(id) && interceptor) interceptors.push(interceptor);
    }
    return interceptors;
  }

  hasGenerationInterceptors() {
    return this.generationInterceptors().some(item => item.ready());
  }

  runGenerationInterceptors(
    rows: readonly Record<string, unknown>[], contextSize: number, type: string, signal?: AbortSignal,
    onError?: (id: string, error: unknown) => void,
  ) {
    return runGenerationInterceptors(this.generationInterceptors(), rows, contextSize, type, signal, onError);
  }

  reconcile(list: Extension[], enabled: boolean, host: ExtensionHost) {
    const current = ++this.generation;
    this.pendingRead?.abort();
    const { ordered, blocked, dependencies } = planExtensionActivation(enabled ? list : []);
    const wanted = new Map(ordered.map(ext => [ext.id, extensionRevision(ext)]));
    this.desired = wanted;
    const run = this.queue.then(async () => {
      if (current !== this.generation) return;
      const installed = new Set(list.map(ext => ext.id));
      const statuses = new Map<string, ManagedExtensionStatus>();
      const publish = () => {
        if (current === this.generation) host.publish(Object.fromEntries(statuses), [...this.active.keys()]);
      };
      for (const id of this.failed.keys()) if (!wanted.has(id)) this.failed.delete(id);
      for (const [id, instance] of [...this.active].reverse()) {
        if (wanted.has(id)) continue;
        this.active.delete(id);
        const error = await this.stop(instance, !installed.has(id));
        if (error) statuses.set(id, { state: 'reload', message: error });
        if (current !== this.generation) return;
      }
      for (const [id, message] of blocked) {
        recordDiagnostic({ source: 'extension', event: 'load.blocked', level: 'warn', name: id });
        statuses.set(id, { state: 'missing', message });
      }
      for (const id of this.needsReload) {
        if (installed.has(id) && !statuses.has(id)) {
          statuses.set(id, { state: 'reload', message: '请关闭并重新打开侧栏以完成切换。右上角「刷新」仅同步数据。' });
        }
      }
      for (const ext of ordered) {
        const running = this.active.get(ext.id);
        if (running) {
          statuses.set(ext.id, extensionRevision(running.manifest) === extensionRevision(ext)
            ? { state: 'ready' } : { state: 'reload', message: '当前仍运行旧版，请重开侧栏加载新版' });
        } else if (!this.needsReload.has(ext.id)) {
          const last = this.failed.get(ext.id);
          statuses.set(ext.id, last?.revision === extensionRevision(ext)
            ? { state: 'failed', message: last.message } : { state: 'loading' });
        }
      }
      publish();
      for (const ext of ordered) {
        const id = ext.id;
        if (current !== this.generation) return;
        if (statuses.get(id)?.state !== 'loading') continue;
        const missing = dependencies.get(id)!.filter(dep => !this.active.has(dep));
        if (missing.length) {
          recordDiagnostic({ source: 'extension', event: 'load.blocked', level: 'warn', name: id, count: missing.length });
          statuses.set(id, { state: 'missing', message: `依赖未激活：${missing.join('、')}` });
        } else {
          let executing = false;
          try {
            recordDiagnostic({ source: 'extension', event: 'loading', name: id });
            const bundle = await this.readBundle(host, id);
            if (current !== this.generation) return;
            if (bundle.info && (!bundle.info.enabled || extensionRevision(bundle.info) !== extensionRevision(ext))) {
              throw new Error('扩展清单已变化，请刷新侧栏');
            }
            executing = true;
            const instance = await this.activate(ext, bundle, host);
            if (this.desired.get(id) !== wanted.get(id)) {
              await this.stop(instance, false);
              return;
            }
            this.active.set(id, instance);
            recordDiagnostic({ source: 'extension', event: 'loaded', name: id });
            this.failed.delete(id);
            this.disabled.delete(id);
            statuses.set(id, { state: 'ready' });
          } catch (error) {
            if (current !== this.generation && (!executing || !this.desired.has(id))) return;
            recordDiagnostic({ source: 'extension', event: 'load.failed', name: id, level: 'error', error });
            const message = describe(error);
            this.failed.set(id, { revision: extensionRevision(ext), message });
            statuses.set(id, { state: 'failed', message });
          }
        }
        publish();
      }
      if (enabled && current === this.generation && !this.initialized) {
        this.initialized = true;
        try {
          await host.ready();
        } finally {
          // 有些 ST 扩展等 APP_READY 才挂载全局函数。即使一次都没发送过，也要能清理它。
          for (const { interceptor } of this.active.values()) interceptor?.activated();
        }
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async stop(instance: RunningExtension, deleted: boolean) {
    instance.interceptor?.controller.abort();
    const { id, hooks } = instance.manifest;
    const hook = deleted && hooks?.delete ? hooks.delete : hooks?.disable;
    try {
      await invoke(instance.graph, hook);
      // 宿主无法知道旧式脚本还绑定了哪些全局事件或计时器。禁止在同一文档重复执行入口。
      if (!hook) this.needsReload.add(id);
      else if (!deleted) this.disabled.add(id);
    } catch (error) {
      this.needsReload.add(id);
      recordDiagnostic({ source: 'extension', event: 'unload.failed', name: id, level: 'error', error });
      return `卸载异常，请重开侧栏：${describe(error)}`;
    } finally {
      instance.dispose();
      recordDiagnostic({ source: 'extension', event: 'unloaded', name: id });
    }
  }

  private async activate(ext: Extension, bundle: ExtensionBundle, host: ExtensionHost): Promise<RunningExtension> {
    const capture = host.beginExtensionCapture(ext.id);
    const interceptor = captureGenerationInterceptor(ext);
    const { dispose: releaseResources, libraries } = this.resources.register(ext.id, bundle.modules);
    let style: HTMLStyleElement | undefined;
    let graph: ExecutedManagedExtensionGraph | undefined;
    let success = false;
    const dispose = () => {
      try { capture.dispose(); } finally {
        releaseResources();
        interceptor?.dispose();
        style?.remove();
        graph?.dispose();
      }
    };
    try {
      if (bundle.css) {
        style = document.createElement('style');
        style.dataset.tavernManagedExt = ext.id;
        style.textContent = await timed('扩展样式加载', this.resources.stylesheet(ext.id, ext.cssFile ?? '', bundle.css), 15000);
        document.head.appendChild(style);
      }
      const execution = executeManagedExtensionModuleGraph(
        { id: ext.id, jsFile: bundle.entryJsFile || ext.jsFile }, bundle.modules, host.origin, { libraries });
      try {
        graph = await timed('扩展入口加载', execution, 15000);
      } catch (error) {
        // 顶层 await 可能晚于超时才结束。迟到的图也必须释放，不能再调用激活钩子。
        void execution.then(late => late.dispose(), () => {});
        throw error;
      }
      if (this.desired.get(ext.id) !== extensionRevision(ext)) {
        this.needsReload.add(ext.id);
        throw new Error('加载期间扩展已停用或更新');
      }
      if (this.disabled.has(ext.id)) await invoke(graph, ext.hooks?.enable);
      await invoke(graph, ext.hooks?.activate);
      success = true;
      return { manifest: ext, graph, interceptor, dispose };
    } finally {
      interceptor?.activated();
      capture.finish();
      if (!success) dispose();
    }
  }

  dispose() {
    ++this.generation;
    this.pendingRead?.abort();
    this.desired.clear();
    for (const instance of this.active.values()) instance.dispose();
    this.active.clear();
    this.failed.clear();
    this.disabled.clear();
    this.needsReload.clear();
    this.initialized = false;
  }
}
