// 诊断只记录调用点提供的固定事件代码与元数据。禁止把消息、请求载荷、错误正文或路径当作字段写入。
const sources = ['ui', 'helper', 'extension', 'mcp', 'hook', 'proxy'] as const;
const levels = ['info', 'warn', 'error'] as const;

export interface RuntimeDiagnostic {
  at: number;
  source: typeof sources[number];
  level: typeof levels[number];
  event: string;
  action?: string;
  reason?: string;
  count?: number;
  beforeCount?: number;
  durationMs?: number;
  status?: number;
  name?: string;
  errorType?: string;
  stack?: string[];
}

export type DiagnosticInput = Omit<RuntimeDiagnostic, 'at' | 'level' | 'errorType' | 'stack'> & {
  level?: RuntimeDiagnostic['level'];
  error?: unknown;
};

const errorTypes = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError',
  'AggregateError', 'AbortError', 'TimeoutError', 'NetworkError', 'SecurityError', 'DOMException',
  'ZodError', 'McpError', 'DataCloneError', 'NotAllowedError', 'QuotaExceededError',
]);

// 不能把整个 Error.stack 做字符串替换后导出。内联脚本、函数名、URL、首行都可能带原文。
function stackPositions(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const frames: string[] = [];
  for (const line of value.slice(0, 4096).split('\n')) {
    const match = /^\s*at\s+.*?:(\d{1,9}:\d{1,9})\)?\s*$/.exec(line);
    if (match) frames.push(match[1]);
    if (frames.length === 5) break;
  }
  return frames;
}

function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return;
  if (value.length > 72 || !/^[\p{L}\p{N}\p{M} ._()（）【】\[\]·+\-]+$/u.test(value) ||
      /(?:key|secret|password|token|bearer|authorization|pairing|密钥|密码|配对码|令牌|sk[-_]|gh[pousr]_|github_pat_|AIza|[A-Za-z0-9_-]{28}|\d{6})/i.test(value)) {
    return '[redacted]';
  }
  return value.trim();
}

function code(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,71}$/.test(value) &&
    !/^(?:sk[-_]|gh[pousr]_|github_pat_|AIza)|[A-Za-z0-9]{32}/i.test(value);
}

function fields(input: DiagnosticInput, at: number): RuntimeDiagnostic {
  const entry: RuntimeDiagnostic = {
    at, source: input.source, level: input.level ?? 'info',
    event: code(input.event) ? input.event : 'unknown',
  };
  if (code(input.action)) entry.action = input.action;
  if (code(input.reason)) entry.reason = input.reason;
  for (const key of ['count', 'beforeCount', 'durationMs', 'status'] as const) {
    const n = input[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 2_147_483_647) entry[key] = Math.round(n);
  }
  const name = label(input.name);
  if (name) entry.name = name;
  return entry;
}

export function createDiagnostic(input: DiagnosticInput): RuntimeDiagnostic {
  const entry = fields(input, Date.now());
  if (input.error != null) {
    entry.errorType = 'Error';
    try {
      // 第三方可以抛出任意值，甚至带有会再次抛错的 getter。
      const err = input.error as { name?: unknown; stack?: unknown };
      const name = err.name;
      if (typeof name === 'string' && errorTypes.has(name)) entry.errorType = name;
      const stack = stackPositions(err.stack);
      if (stack.length) entry.stack = stack;
    } catch { /* 诊断失败不影响原调用 */ }
  }
  return entry;
}

// 磁盘记录、旧服务响应均重新构造，避免透传未列出的字段。
export function sanitizeDiagnostic(value: unknown): RuntimeDiagnostic | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as RuntimeDiagnostic;
  if (!sources.includes(row.source) || !levels.includes(row.level) || !code(row.event) ||
      !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 8.64e15) return;
  const entry = fields(row, row.at);
  if (row.errorType && errorTypes.has(row.errorType)) entry.errorType = row.errorType;
  const stack = Array.isArray(row.stack) && row.stack.slice(0, 5).filter(v => typeof v === 'string' && /^\d{1,9}:\d{1,9}$/.test(v));
  if (stack && stack.length) entry.stack = stack;
  return entry;
}
