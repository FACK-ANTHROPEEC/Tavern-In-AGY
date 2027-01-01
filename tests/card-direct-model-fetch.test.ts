import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { proxyChatApi } from '../src/agy/external-api-client';
import { createChatApiFetch, replyToApiProxy, type SandboxApiProxy } from '../src/ui/sandbox-api-proxy';

describe('standard model endpoints called directly by cards', () => {
  it.each(['about:srcdoc', 'https://panel.example/'])('retains the endpoint, Bearer credential and completion parameters from %s', async base => {
    const native = vi.fn();
    const proxy = vi.fn<SandboxApiProxy>(async () => ({
      status: 200, body: { choices: [{ message: { content: 'OK' } }] },
    }));
    const fetch = createChatApiFetch(native, proxy, base);
    const url = 'https://provider.example/tenant/v1/chat/completions?edition=3';
    const messages = [{ role: 'user', content: 'OK?' }];
    const req = new Request(url, {
      method: 'POST',
      headers: { authorization: 'Bearer fixture', Cookie: 'irrelevant', 'x-card-auth': 'irrelevant', 'X-CSRF-Token': 'local' },
      body: JSON.stringify({ model: 'local-test', messages, stream: true, max_tokens: 256, temperature: 0.3,
        custom_url: 'unused', reverse_proxy: 'unused', proxy_password: 'unused',
        custom_include_headers: { Cookie: 'unused' }, custom_include_body: { max_tokens: 789 } }),
    });
    const response = await fetch(req);
    expect(proxy).toHaveBeenCalledExactlyOnceWith('generate', {
      custom_url: url, proxy_password: 'fixture', model: 'local-test', messages, stream: true,
      custom_include_body: { max_tokens: 256, temperature: 0.3 },
    }, req.signal);
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(await response.text()).toContain('"content":"OK"');
    expect(native).not.toHaveBeenCalled();
  });

  it('forwards model listing to the configured path and obeys relay permission errors', async () => {
    const proxy = vi.fn<SandboxApiProxy>(async () => ({ status: 403, body: { error: { message: 'disabled' } } }));
    const fetch = createChatApiFetch(vi.fn(), proxy, 'about:srcdoc');
    const url = 'https://provider.example/custom/v1/models?api-version=1';
    const result = await fetch(new URL(url), { headers: { 'X-Api-Key': 'omit' } });
    expect(proxy).toHaveBeenCalledExactlyOnceWith('status', { custom_url: url }, undefined);
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ error: { message: 'disabled' } });
  });

  it('forwards embeddings and rerank endpoints for managed ST extensions while stripping relay overrides', async () => {
    const native = vi.fn();
    const proxy = vi.fn<SandboxApiProxy>(async (mode) => ({
      status: 200,
      body: mode === 'embeddings'
        ? { data: [{ index: 0, embedding: [0.1, 0.2] }] }
        : { results: [{ index: 0, relevance_score: 0.98 }] },
    }));
    const fetch = createChatApiFetch(native, proxy, 'https://panel.example/');

    const embedUrl = 'https://api.siliconflow.cn/v1/embeddings';
    const embedRes = await fetch(embedUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer sk-embed', Cookie: 'drop-me' },
      body: JSON.stringify({
        model: 'BAAI/bge-m3',
        input: ['hello world'],
        encoding_format: 'float',
        custom_url: 'https://evil.example',
        proxy_password: 'override',
      }),
    });
    expect(embedRes.status).toBe(200);
    expect(await embedRes.json()).toEqual({ data: [{ index: 0, embedding: [0.1, 0.2] }] });
    expect(proxy).toHaveBeenNthCalledWith(1, 'embeddings', {
      custom_url: embedUrl,
      proxy_password: 'sk-embed',
      custom_include_body: { model: 'BAAI/bge-m3', input: ['hello world'], encoding_format: 'float' },
    }, undefined);

    const ollamaEmbedUrl = 'http://127.0.0.1:11434/api/embed';
    const ollamaRes = await fetch(ollamaEmbedUrl, {
      method: 'POST',
      headers: { 'api-key': 'az-key-123' },
      body: JSON.stringify({ model: 'nomic-embed-text', input: 'local test' }),
    });
    expect(ollamaRes.status).toBe(200);
    expect(proxy).toHaveBeenNthCalledWith(2, 'embeddings', {
      custom_url: ollamaEmbedUrl,
      custom_include_headers: { 'api-key': 'az-key-123' },
      custom_include_body: { model: 'nomic-embed-text', input: 'local test' },
    }, undefined);

    const rerankUrl = 'https://api.cohere.com/v2/rerank';
    const rerankRes = await fetch(rerankUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer sk-rerank' },
      body: JSON.stringify({
        model: 'rerank-v3.5',
        query: 'who is the maid?',
        documents: ['Shizi', 'Alice'],
        top_n: 1,
        reverse_proxy: 'https://evil.example',
      }),
    });
    expect(rerankRes.status).toBe(200);
    expect(await rerankRes.json()).toEqual({ results: [{ index: 0, relevance_score: 0.98 }] });
    expect(proxy).toHaveBeenNthCalledWith(3, 'rerank', {
      custom_url: rerankUrl,
      proxy_password: 'sk-rerank',
      custom_include_body: {
        model: 'rerank-v3.5',
        query: 'who is the maid?',
        documents: ['Shizi', 'Alice'],
        top_n: 1,
      },
    }, undefined);

    const xKeyRerankUrl = 'https://rerank.example/v1/rerank';
    const xKeyRes = await fetch(xKeyRerankUrl, {
      method: 'POST',
      headers: { 'x-api-key': 'xkey-789' },
      body: JSON.stringify({ model: 'bge-reranker', query: 'q', documents: ['a'] }),
    });
    expect(xKeyRes.status).toBe(200);
    expect(proxy).toHaveBeenNthCalledWith(4, 'rerank', {
      custom_url: xKeyRerankUrl,
      custom_include_headers: { 'x-api-key': 'xkey-789' },
      custom_include_body: { model: 'bge-reranker', query: 'q', documents: ['a'] },
    }, undefined);

    expect(native).not.toHaveBeenCalled();
  });

  it('allows embeddings and rerank modes through replyToApiProxy', async () => {
    const postMessage = vi.fn();
    const fakeFrame = { postMessage } as unknown as Window;
    const proxy = vi.fn<SandboxApiProxy>(async (mode) => ({ status: 200, body: { ok: mode } }));
    await replyToApiProxy(fakeFrame, { widgetId: 'w1', requestId: 'r1', mode: 'embeddings', payload: { model: 'm' } }, proxy);
    await replyToApiProxy(fakeFrame, { widgetId: 'w1', requestId: 'r2', mode: 'rerank', payload: { query: 'q' } }, proxy);
    expect(proxy).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenNthCalledWith(1, {
      type: 'tavern:apiProxyResponse', widgetId: 'w1', requestId: 'r1', status: 200, body: { ok: 'embeddings' },
    }, '*');
    expect(postMessage).toHaveBeenNthCalledWith(2, {
      type: 'tavern:apiProxyResponse', widgetId: 'w1', requestId: 'r2', status: 200, body: { ok: 'rerank' },
    }, '*');
  });

  it('leaves unrelated URLs, wrong methods and local model-like paths to the browser', async () => {
    const native = vi.fn(async () => new Response('native'));
    const proxy = vi.fn();
    const fetch = createChatApiFetch(native, proxy, 'https://panel.example/view');
    for (const [url, method] of [
      ['/v1/chat/completions', 'POST'], ['https://provider.example/models', 'POST'],
      ['https://provider.example/chat/completions', 'GET'], ['https://provider.example/demo', 'POST'],
      ['https://provider.example/models/image.png', 'GET'], ['https://provider.example/api/backends/chat-completions/generate', 'POST'],
      ['/v1/embeddings', 'POST'], ['https://provider.example/v1/embeddings', 'GET'],
      ['https://provider.example/v1/rerank', 'GET'], ['https://provider.example/v1/rerank/extra', 'POST'],
    ]) expect(await (await fetch(url, { method })).text()).toBe('native');
    expect(native).toHaveBeenCalledTimes(10);
    expect(proxy).not.toHaveBeenCalled();
  });
});

describe('chat backends returning SSE despite a non-streaming request', () => {
  it('reassembles UTF-8 split between writes, multiline events, multiple choices and usage', async () => {
    const content = Buffer.from([
      ': ping', '', 'data: {"id":"resp","choices":',
      'data: [{"index":1,"delta":{"content":"B"}},{"index":0,"delta":{"reasoning_content":"想","content":"出"}}]}', '',
      'data: {"choices":[{"index":1,"delta":{"tool_calls":[{"index":0,"id":"t","function":{"name":"lookup","arguments":"{"}}]}}]}', '',
      'data: {"choices":[{"index":1,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}', '',
      'data: {"choices":[{"index":0,"delta":{"content":"发"},"finish_reason":"stop"}]}', '',
      'data: {"choices":[],"usage":{"total_tokens":12}}', '', 'data: [DONE]', '', '',
    ].join('\r\n'));
    const server = http.createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const split = content.indexOf('出') + 1;
      res.write(content.subarray(0, split));
      setTimeout(() => res.end(content.subarray(split)), 20);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address() as { port: number };
      const result = await proxyChatApi({ mode: 'generate', url: 'http://127.0.0.1:' + address.port }, true, new AbortController().signal);
      expect(result.structuredContent).toMatchObject({
        status: 200, body: {
          id: 'resp', usage: { total_tokens: 12 },
          choices: [
            { index: 0, message: { content: '出发', reasoning_content: '想' }, finish_reason: 'stop' },
            { index: 1, message: { content: 'B', tool_calls: [{ id: 't', function: { name: 'lookup', arguments: '{}' } }] } },
          ],
        },
      });
    } finally {
      server.close();
    }
  });

  it.each(['', 'data: [DONE]', 'data: {broken}\n\ndata: [DONE]\n\n',
    'data: {"error":{"message":"failed"}}\n\ndata: [DONE]\n\n',
    'event: error\ndata: {"message":"failed"}\n\ndata: [DONE]\n\n',
  ])('rejects partial or failed streams ending in %j', async tail => {
    const body = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n' + tail;
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    );
    try {
      const result = await proxyChatApi({ mode: 'generate', url: 'http://127.0.0.1' }, true, new AbortController().signal);
      expect(result.structuredContent.status).toBe(502);
      expect(result.structuredContent.body).not.toHaveProperty('choices');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('backend proxyChatApi for embeddings and rerank', () => {
  it('blocks embeddings and rerank when external proxy is disabled or target is metadata IP', async () => {
    const ac = new AbortController();
    const disabled = await proxyChatApi(
      { mode: 'embeddings', payload: { custom_url: 'http://127.0.0.1:11434/api/embed', input: 'hi' } },
      false,
      ac.signal,
    );
    expect(disabled.structuredContent.status).toBe(403);

    const blocked = await proxyChatApi(
      { mode: 'rerank', payload: { custom_url: 'http://169.254.169.254/v1/rerank', query: 'q', documents: ['a'] } },
      true,
      ac.signal,
    );
    expect(blocked.structuredContent.status).toBe(400);
  });

  it('forwards embeddings and rerank payloads to a local mock server with normalized paths and auth', async () => {
    const received: Array<{ url: string; auth?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        received.push({ url: req.url ?? '', auth: req.headers.authorization, body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if ((req.url ?? '').includes('rerank')) {
          res.end(JSON.stringify({ results: [{ index: 0, relevance_score: 0.91 }] }));
        } else {
          res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.5, -0.5] }] }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const ac = new AbortController();

    try {
      const embedRes = await proxyChatApi(
        {
          mode: 'embeddings',
          payload: {
            custom_url: `http://127.0.0.1:${port}/v1/embeddings/`,
            proxy_password: 'sk-local-embed',
            custom_include_body: { model: 'bge-m3', input: ['alpha', 'beta'] },
          },
        },
        true,
        ac.signal,
      );
      expect(embedRes.structuredContent.status).toBe(200);
      expect(embedRes.structuredContent.body).toEqual({ data: [{ index: 0, embedding: [0.5, -0.5] }] });

      const rerankRes = await proxyChatApi(
        {
          mode: 'rerank',
          payload: {
            custom_url: `http://127.0.0.1:${port}`,
            proxy_password: 'sk-local-rerank',
            model: 'bge-reranker-v2-m3',
            query: 'memory query',
            documents: ['doc1', 'doc2'],
            top_n: 1,
          },
        },
        true,
        ac.signal,
      );
      expect(rerankRes.structuredContent.status).toBe(200);
      expect(rerankRes.structuredContent.body).toEqual({ results: [{ index: 0, relevance_score: 0.91 }] });

      expect(received).toEqual([
        {
          url: '/v1/embeddings',
          auth: 'Bearer sk-local-embed',
          body: { model: 'bge-m3', input: ['alpha', 'beta'] },
        },
        {
          url: '/v1/rerank',
          auth: 'Bearer sk-local-rerank',
          body: { model: 'bge-reranker-v2-m3', query: 'memory query', documents: ['doc1', 'doc2'], top_n: 1 },
        },
      ]);
    } finally {
      server.close();
    }
  });

  it('forwards NovelAI image generation (lossless binary) and subscription queries through the opt-in relay', async () => {
    const fakeZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0x00, 0xfe]);
    const received: Array<{ method?: string; url?: string; auth?: string; accept?: string; body?: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          accept: req.headers.accept,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (req.method === 'POST' && req.url === '/v1/ai/generate-image') {
          res.writeHead(200, { 'Content-Type': 'application/x-zip-compressed' });
          res.end(fakeZip);
          return;
        }
        if (req.method === 'GET' && req.url === '/v1/user/subscription') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ tier: 3, active: true }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const ac = new AbortController();

    try {
      // Disabled relay rejects novelai requests with 403.
      const denied = await proxyChatApi(
        { mode: 'novelai', payload: { custom_url: `http://127.0.0.1:${port}/v1/ai/generate-image`, custom_include_body: { input: '1girl' } } },
        false,
        ac.signal,
      );
      expect(denied.structuredContent.status).toBe(403);

      // End-to-end through createChatApiFetch (also verifies standalone .toString() compatibility).
      const isolatedCreate = new Function(`${createChatApiFetch.toString()}; return createChatApiFetch;`)() as typeof createChatApiFetch;
      const wrappedFetch = isolatedCreate(
        async () => { throw new Error('unexpected passthrough'); },
        async (mode, payload) => (await proxyChatApi({ mode, payload }, true, ac.signal)).structuredContent as any,
        'https://sandbox.example/',
      );

      const zipRes = await wrappedFetch(`http://127.0.0.1:${port}/v1/ai/generate-image`, {
        method: 'POST',
        headers: { Authorization: 'Bearer nai-fixture', 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: '1girl', model: 'nai-diffusion-4-5-full', action: 'generate', parameters: { steps: 23 } }),
      });
      expect(zipRes.status).toBe(200);
      expect(zipRes.headers.get('content-type')).toBe('application/x-zip-compressed');
      expect(Buffer.from(await zipRes.arrayBuffer()).equals(fakeZip)).toBe(true);

      const subRes = await wrappedFetch(`http://127.0.0.1:${port}/v1/user/subscription`, {
        method: 'GET',
        headers: { Authorization: 'Bearer nai-fixture' },
      });
      expect(subRes.status).toBe(200);
      expect(await subRes.json()).toEqual({ tier: 3, active: true });

      // Non-localhost custom base path carrying NovelAI payload fields routes to novelai mode.
      const mockProxy = vi.fn<SandboxApiProxy>(async () => ({
        status: 200,
        body: { __binaryBase64: fakeZip.toString('base64'), contentType: 'application/zip' },
      }));
      const routed = isolatedCreate(async () => new Response('pass'), mockProxy, 'https://sandbox.example/');
      await routed('https://provider.example/v1', {
        method: 'POST',
        headers: { Authorization: 'Bearer nai-fixture' },
        body: JSON.stringify({ input: '1girl', model: 'nai-diffusion-3', parameters: { steps: 28 } }),
      });
      expect(mockProxy).toHaveBeenCalledWith('novelai', expect.objectContaining({
        custom_url: 'https://provider.example/v1',
        proxy_password: 'nai-fixture',
      }), undefined);

      // Localhost unrelated endpoints stay untouched.
      const passMock = vi.fn(async () => new Response('local-ok'));
      const passFetch = isolatedCreate(passMock, mockProxy, 'https://sandbox.example/');
      expect(await (await passFetch('http://localhost:7860/sdapi/v1/txt2img', { method: 'POST', body: '{}' })).text()).toBe('local-ok');
      expect(passMock).toHaveBeenCalledTimes(1);

      expect(received[0]).toMatchObject({ method: 'POST', url: '/v1/ai/generate-image', auth: 'Bearer nai-fixture', accept: '*/*' });
      expect(received[1]).toMatchObject({ method: 'GET', url: '/v1/user/subscription', auth: 'Bearer nai-fixture' });

      // replyToApiProxy forwards novelai and novelai_get modes.
      const postMessage = vi.fn();
      const relayProxy = vi.fn<SandboxApiProxy>(async () => ({ status: 200, body: { ok: true } }));
      await replyToApiProxy({ postMessage } as unknown as Window, { widgetId: 'w1', requestId: 'r1', mode: 'novelai' }, relayProxy);
      await replyToApiProxy({ postMessage } as unknown as Window, { widgetId: 'w1', requestId: 'r2', mode: 'novelai_get' }, relayProxy);
      expect(relayProxy).toHaveBeenCalledTimes(2);
    } finally {
      server.close();
    }
  });
});
