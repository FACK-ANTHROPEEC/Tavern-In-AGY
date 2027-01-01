export type SandboxProxyMode = 'status' | 'generate' | 'embeddings' | 'rerank' | 'novelai' | 'novelai_get';
export interface SandboxProxyResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}
export type SandboxApiProxy = (
  mode: SandboxProxyMode, payload: Record<string, unknown>, signal?: AbortSignal,
) => Promise<SandboxProxyResult>;

interface CompletionChoice {
  index?: number;
  finish_reason?: string;
  text?: string;
  message?: {
    content?: string | Array<{ text?: string }>;
    tool_calls?: Array<Record<string, unknown>>;
    reasoning_content?: string;
    reasoning?: string;
    function_call?: unknown;
    refusal?: string;
  };
}

interface CompletionBody {
  choices?: CompletionChoice[];
  error?: { message?: string };
  text?: string;
  id?: string;
  model?: string;
  created?: number;
  usage?: unknown;
}

// buildSandboxedSrcDoc 用 createChatApiFetch.toString() 把这个函数单独放进 iframe。
// 提取到模块作用域的函数在面板里可用，在卡片里会找不到。依赖应从参数传入或定义在函数内部。
export function createChatApiFetch(nativeFetch: typeof fetch, proxy: SandboxApiProxy, baseUrl: string): typeof fetch {
  return async function(input, init) {
    const request = typeof input === 'object' && 'url' in input ? input : undefined;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (method !== 'POST' && method !== 'GET') return nativeFetch(input, init);
    const raw = request?.url ?? String(input);
    let localPath: string | undefined;
    let external: URL | undefined;
    try {
      const base = new URL(baseUrl);
      const url = new URL(raw, base);
      if (url.protocol === base.protocol && url.host === base.host) localPath = url.pathname;
      else if (url.protocol === 'https:' || url.protocol === 'http:') external = url;
    } catch {
      // An opaque srcDoc can still use ST's root-relative backend paths.
      if (raw.startsWith('/') && !raw.startsWith('//')) localPath = raw.split(/[?#]/, 1)[0];
    }
    let mode: SandboxProxyMode | undefined;
    if (external) {
      if (method === 'GET' && /\/models\/?$/i.test(external.pathname)) mode = 'status';
      if (method === 'GET' && /\/user\/subscription\/?$/i.test(external.pathname)) mode = 'novelai_get';
      if (method === 'POST' && /\/chat\/completions\/?$/i.test(external.pathname)) mode = 'generate';
      if (method === 'POST' && /\/(?:embeddings|embed)\/?$/i.test(external.pathname)) mode = 'embeddings';
      if (method === 'POST' && /\/rerank\/?$/i.test(external.pathname)) mode = 'rerank';
      if (
        method === 'POST' &&
        (
          /\/ai\/(?:generate-image(?:-stream)?|encode-vibe|augment-image)\/?$/i.test(external.pathname) ||
          (
            !/^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(external.hostname) &&
            typeof init?.body === 'string' &&
            /"nai-[a-z0-9-]+"/i.test(init.body) &&
            /"parameters"\s*:/i.test(init.body)
          )
        )
      ) {
        mode = 'novelai';
      }
    } else if (method === 'POST') {
      if (localPath === '/api/backends/chat-completions/status') mode = 'status';
      if (localPath === '/api/backends/chat-completions/generate') mode = 'generate';
      if (localPath === '/api/backends/embeddings/generate') mode = 'embeddings';
      if (localPath === '/api/backends/rerank/generate') mode = 'rerank';
    }
    if (!mode) return nativeFetch(input, init);
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    let body;
    try {
      body = init?.body != null ? await new Response(init.body).json() : request?.body ? await request.clone().json() : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch {
      signal?.throwIfAborted();
      return Response.json({ error: { message: '请求体必须是 JSON 对象' } }, { status: 400 });
    }
    let payload: Record<string, unknown> = body;
    if (external) {
      if (external.username || external.password) {
        return Response.json({ error: { message: '模型 URL 不能包含账号或密码' } }, { status: 400 });
      }
      external.hash = '';
      const reqHeaders = new Headers(init?.headers ?? request?.headers);
      const authorization = reqHeaders.get('Authorization');
      const bearer = /^Bearer\s+([^\s]+)$/i.exec(authorization ?? '')?.[1];
      payload = { custom_url: external.href };
      if (bearer) {
        payload.proxy_password = bearer;
      } else if (mode === 'embeddings' || mode === 'rerank') {
        const apiKeyHeader = reqHeaders.get('api-key')?.trim();
        const xApiKeyHeader = reqHeaders.get('x-api-key')?.trim();
        if (apiKeyHeader) payload.custom_include_headers = { 'api-key': apiKeyHeader };
        else if (xApiKeyHeader) payload.custom_include_headers = { 'x-api-key': xApiKeyHeader };
      }
      if (mode === 'generate') {
        // Keep provider options in the completion body, separate from the relay's destination and credentials.
        const { model, messages, stream, ...parameters } = body;
        for (const field of ['custom_url', 'reverse_proxy', 'proxy_password', 'custom_include_headers', 'custom_include_body']) {
          delete parameters[field];
        }
        Object.assign(payload, { model, messages, stream, custom_include_body: parameters });
      } else if (mode === 'embeddings' || mode === 'rerank') {
        const parameters = { ...body };
        for (const field of ['custom_url', 'reverse_proxy', 'proxy_password', 'custom_include_headers', 'custom_include_body']) {
          delete parameters[field];
        }
        payload.custom_include_body = parameters;
      } else if (mode === 'novelai') {
        payload.custom_include_body = body;
      }
    }
    const result = await proxy(mode, payload, signal);
    const headers = new Headers(result.headers);
    headers.set('Content-Type', 'application/json');
    const status = result.status;
    if ([204, 205, 304].includes(status)) return new Response(null, { status, headers });
    if (mode === 'generate' && body.stream === true && status >= 200 && status < 300) {
      const completion = result.body as CompletionBody | null;
      const choices = completion?.choices?.length ? completion.choices : completion?.text ? [{ text: completion.text }] : [];
      const deltas = choices.map((choice, index) => {
        const delta = { ...choice.message, content: choice.message?.content ?? choice.text };
        if (Array.isArray(delta.content)) delta.content = delta.content.map(part => part.text ?? '').join('');
        if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((call, i) => ({ index: i, ...call }));
        return { index: choice.index ?? index, finish_reason: choice.finish_reason ?? null, delta };
      });
      if (!deltas.some(({ delta }) => delta.content || delta.tool_calls?.length || delta.function_call ||
        delta.reasoning || delta.reasoning_content || delta.refusal)) {
        return Response.json({ error: { message: completion?.error?.message || '接口返回了空的补全结果' } }, { status: 422, headers });
      }
      const chunk = {
        id: completion?.id,
        object: 'chat.completion.chunk',
        model: completion?.model,
        created: completion?.created,
        usage: completion?.usage,
        choices: deltas,
      };
      headers.set('Content-Type', 'text/event-stream');
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status, headers });
    }
    // Keep binary decoding self-contained so createChatApiFetch.toString() works inside sandboxed iframes.
    if (result.body && typeof result.body === 'object' && typeof (result.body as { __binaryBase64?: unknown }).__binaryBase64 === 'string') {
      const binPayload = result.body as { __binaryBase64: string; contentType?: unknown };
      const binStr = atob(binPayload.__binaryBase64);
      const bytes = new Uint8Array(binStr.length);
      for (let idx = 0; idx < binStr.length; idx++) bytes[idx] = binStr.charCodeAt(idx);
      headers.set('Content-Type', typeof binPayload.contentType === 'string' && binPayload.contentType ? binPayload.contentType : 'application/octet-stream');
      return new Response(bytes, { status, headers });
    }
    return new Response(JSON.stringify(result.body), { status, headers });
  };
}

/** Called only after the host matches the sending frame and its widget ID. */
export async function replyToApiProxy(
  frame: Window, msg: { widgetId: string; requestId?: unknown; mode?: unknown; payload?: unknown }, proxy?: SandboxApiProxy,
) {
  if (
    typeof msg.requestId !== 'string' ||
    (msg.mode !== 'status' && msg.mode !== 'generate' && msg.mode !== 'embeddings' &&
      msg.mode !== 'rerank' && msg.mode !== 'novelai' && msg.mode !== 'novelai_get')
  ) return;
  let result: SandboxProxyResult;
  try {
    if (!proxy) throw new Error();
    result = await proxy(msg.mode, (msg.payload ?? {}) as Record<string, unknown>);
  } catch {
    result = { status: 502, body: { error: { message: '侧栏无法连接模型转发工具' } } };
  }
  frame.postMessage({ type: 'tavern:apiProxyResponse', widgetId: msg.widgetId, requestId: msg.requestId, ...result }, '*');
}
