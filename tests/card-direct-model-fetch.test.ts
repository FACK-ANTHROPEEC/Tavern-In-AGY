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
      headers: { authorization: 'Bearer fixture', Cookie: 'irrelevant', 'x-card-auth': 'irrelevant' },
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
});
