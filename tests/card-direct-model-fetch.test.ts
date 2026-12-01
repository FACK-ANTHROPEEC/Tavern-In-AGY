import { describe, expect, it, vi } from 'vitest';
import { createChatApiFetch, type SandboxApiProxy } from '../src/ui/sandbox-api-proxy';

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

  it('leaves unrelated URLs, wrong methods and local model-like paths to the browser', async () => {
    const native = vi.fn(async () => new Response('native'));
    const proxy = vi.fn();
    const fetch = createChatApiFetch(native, proxy, 'https://panel.example/view');
    for (const [url, method] of [
      ['/v1/chat/completions', 'POST'], ['https://provider.example/models', 'POST'],
      ['https://provider.example/chat/completions', 'GET'], ['https://provider.example/demo', 'POST'],
      ['https://provider.example/models/image.png', 'GET'], ['https://provider.example/api/backends/chat-completions/generate', 'POST'],
    ]) expect(await (await fetch(url, { method })).text()).toBe('native');
    expect(native).toHaveBeenCalledTimes(6);
    expect(proxy).not.toHaveBeenCalled();
  });
});
