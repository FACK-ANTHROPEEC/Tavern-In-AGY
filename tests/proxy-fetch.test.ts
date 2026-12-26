import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createUpdateFetcher } from '../lib/proxy-fetch.mjs';

const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    try {
      await close();
    } catch {
      // ignore cleanup errors
    }
  }
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('waitFor timed out');
}

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('server has no port'));
    });
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    try {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    } catch {
      // ignore
    }
    server.close(() => resolve());
  });
}

async function trackServer(server: net.Server, sockets: Set<net.Socket>): Promise<number> {
  const port = await listen(server);
  closers.push(async () => {
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    await closeServer(server);
  });
  return port;
}

function createTargetServer() {
  const stats = {
    requests: [] as Array<{ method: string; url: string; body: string; headers: http.IncomingHttpHeaders }>,
    slowSockets: [] as net.Socket[],
    slowClosed: 0,
  };
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      stats.requests.push({ method: req.method || '', url: req.url || '', body, headers: req.headers });
      if (req.url === '/ok') {
        res.writeHead(200, { 'content-type': 'text/plain', 'x-target': 'yes' });
        res.end('hello world');
      } else if (req.url === '/final') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('final');
      } else if (req.url === '/redirect') {
        res.writeHead(302, { location: '/final' });
        res.end('redirect-body');
      } else if (req.url === '/redirect-303') {
        res.writeHead(303, { location: '/final' });
        res.end('see other');
      } else if (req.url === '/redirect-out') {
        res.writeHead(302, { location: 'https://evil.example/steal' });
        res.end('redirect-out');
      } else if (req.url === '/echo') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, headers: req.headers, body }));
      } else if (req.url === '/slow') {
        stats.slowSockets.push(req.socket);
        req.socket.once('close', () => {
          stats.slowClosed += 1;
        });
      } else {
        res.writeHead(404);
        res.end('not found');
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return { server, sockets, stats };
}

function createConnectProxy(options: { rejectStatus?: number } = {}) {
  const stats = {
    connects: [] as Array<{ url: string; headers: http.IncomingHttpHeaders }>,
    sockets: new Set<net.Socket>(),
    closed: 0,
  };
  const server = http.createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  server.on('connection', (socket) => {
    stats.sockets.add(socket);
    socket.on('close', () => {
      stats.sockets.delete(socket);
      stats.closed += 1;
    });
  });
  server.on('connect', (req, clientSocket, head) => {
    stats.connects.push({ url: req.url || '', headers: req.headers });
    stats.sockets.add(clientSocket);
    clientSocket.on('error', () => {});
    if (options.rejectStatus) {
      clientSocket.write(
        'HTTP/1.1 ' + options.rejectStatus + ' Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n',
      );
      clientSocket.end();
      return;
    }
    const parts = String(req.url || '').split(':');
    const host = parts[0];
    const port = Number(parts[1]);
    const upstream = net.connect(port, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    clientSocket.on('close', () => upstream.destroy());
    upstream.on('error', () => clientSocket.destroy());
    upstream.on('close', () => clientSocket.destroy());
  });
  return { server, sockets: stats.sockets, stats };
}

function createHangingProxy() {
  const stats = { connections: 0, closed: 0, received: [] as string[] };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    stats.connections += 1;
    sockets.add(socket);
    socket.on('data', (chunk: Buffer) => stats.received.push(chunk.toString('latin1')));
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      stats.closed += 1;
    });
  });
  return { server, sockets, stats };
}

function createSocks5Proxy() {
  const stats = {
    requests: [] as Array<{ host: string; port: number }>,
    sockets: new Set<net.Socket>(),
    closed: 0,
  };
  const server = net.createServer((client) => {
    stats.sockets.add(client);
    client.on('error', () => {});
    client.on('close', () => {
      stats.sockets.delete(client);
      stats.closed += 1;
    });
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    client.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const version = buffer[0];
        const methodCount = buffer[1];
        if (buffer.length < 2 + methodCount) return;
        const methods = Array.from(buffer.subarray(2, 2 + methodCount));
        buffer = buffer.subarray(2 + methodCount);
        if (version !== 5 || !methods.includes(0)) {
          client.destroy();
          return;
        }
        client.write(Buffer.from([5, 0]));
        stage = 'request';
      }
      if (stage === 'request') {
        if (buffer.length < 4) return;
        const atyp = buffer[3];
        let host = '';
        let addressEnd = 4;
        if (atyp === 1) {
          if (buffer.length < 8) return;
          host = Array.from(buffer.subarray(4, 8)).join('.');
          addressEnd = 8;
        } else if (atyp === 3) {
          if (buffer.length < 5) return;
          const length = buffer[4];
          if (buffer.length < 5 + length + 2) return;
          host = buffer.subarray(5, 5 + length).toString('utf8');
          addressEnd = 5 + length;
        } else {
          client.destroy();
          return;
        }
        if (buffer.length < addressEnd + 2) return;
        const port = buffer.readUInt16BE(addressEnd);
        buffer = buffer.subarray(addressEnd + 2);
        stage = 'connected';
        stats.requests.push({ host, port });
        const upstream = net.connect(port, host, () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (buffer.length > 0) upstream.write(buffer);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
        upstream.on('close', () => client.destroy());
        client.on('close', () => upstream.destroy());
      }
    });
  });
  return { server, sockets: stats.sockets, stats };
}

async function getClosedPort(): Promise<number> {
  const server = net.createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

async function startTarget() {
  const target = createTargetServer();
  const port = await trackServer(target.server, target.sockets);
  return {
    ...target,
    port,
    url: (pathname: string) => 'http://127.0.0.1:' + port + pathname,
  };
}

function makeFetcher(overrides: Record<string, unknown> = {}) {
  return createUpdateFetcher({
    env: {},
    readCandidates: async () => [],
    bypass: () => true,
    timeoutMs: 2000,
    ...overrides,
  });
}

describe('proxy-fetch transports', () => {
  it('succeeds through an HTTP CONNECT proxy with a standard Response and strips credentials', async () => {
    const target = await startTarget();
    const proxy = createConnectProxy();
    const proxyPort = await trackServer(proxy.server, proxy.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://alice:secret@127.0.0.1:' + proxyPort],
      bypass: () => false,
    });
    const targetUrl = target.url('/ok');
    const response = await fetcher(targetUrl);
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.url).toBe(targetUrl);
    expect(response.headers.get('x-target')).toBe('yes');
    expect(response.body).toBeTruthy();
    expect(await response.text()).toBe('hello world');

    expect(proxy.stats.connects.length).toBe(1);
    expect(proxy.stats.connects[0].url).toBe('127.0.0.1:' + target.port);
    expect(proxy.stats.connects[0].headers['proxy-authorization']).toBeUndefined();
    expect(target.stats.requests[0].headers['proxy-authorization']).toBeUndefined();
  });

  it('succeeds through a SOCKS5 proxy', async () => {
    const target = await startTarget();
    const socks = createSocks5Proxy();
    const socksPort = await trackServer(socks.server, socks.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['socks5://127.0.0.1:' + socksPort],
      bypass: () => false,
    });
    const targetUrl = target.url('/ok');
    const response = await fetcher(targetUrl);
    expect(response.status).toBe(200);
    expect(response.url).toBe(targetUrl);
    expect(await response.text()).toBe('hello world');
    expect(socks.stats.requests).toEqual([{ host: '127.0.0.1', port: target.port }]);
  });

  it('passes method, headers and body through the proxy tunnel', async () => {
    const target = await startTarget();
    const proxy = createConnectProxy();
    const proxyPort = await trackServer(proxy.server, proxy.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + proxyPort],
      bypass: () => false,
    });
    const response = await fetcher(target.url('/echo'), {
      method: 'POST',
      headers: { 'x-test': 'abc', 'content-type': 'text/plain' },
      body: 'payload',
    });
    expect(response.status).toBe(200);
    const echoed = await response.json();
    expect(echoed.method).toBe('POST');
    expect(echoed.body).toBe('payload');
    expect(echoed.headers['x-test']).toBe('abc');
    expect(echoed.headers.host).toBe('127.0.0.1:' + target.port);
    expect(echoed.headers['content-length']).toBe('7');
  });

  it('tries the next candidate after a rejected CONNECT', async () => {
    const target = await startTarget();
    const rejecting = createConnectProxy({ rejectStatus: 407 });
    const rejectingPort = await trackServer(rejecting.server, rejecting.sockets);
    const working = createConnectProxy();
    const workingPort = await trackServer(working.server, working.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => [
        'http://127.0.0.1:' + rejectingPort,
        'http://127.0.0.1:' + workingPort,
      ],
      bypass: () => false,
    });
    const response = await fetcher(target.url('/ok'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello world');
    expect(rejecting.stats.connects.length).toBe(1);
    expect(working.stats.connects.length).toBe(1);
  });
});

describe('proxy-fetch fallback', () => {
  it('falls back to direct when the configured proxy is unavailable', async () => {
    const target = await startTarget();
    const closedPort = await getClosedPort();
    const directCalls: string[] = [];
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + closedPort],
      bypass: () => false,
      fallback: async (input: string, init: RequestInit) => {
        directCalls.push(String(input));
        return fetch(input, init);
      },
    });
    const response = await fetcher(target.url('/ok'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello world');
    expect(directCalls).toEqual([target.url('/ok')]);
  });

  it('throws when every proxy and the direct fallback fail', async () => {
    const closedPort = await getClosedPort();
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + closedPort],
      bypass: () => false,
      fallback: async () => {
        throw new Error('direct-boom');
      },
    });
    await expect(fetcher('http://update.invalid/file')).rejects.toThrow('direct-boom');
  });

  it('leaves at least half the budget for direct fallback when a proxy hangs', async () => {
    const target = await startTarget();
    const hanging = createHangingProxy();
    const hangingPort = await trackServer(hanging.server, hanging.sockets);
    let directCalledAt = 0;
    const startedAt = Date.now();
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + hangingPort],
      bypass: () => false,
      timeoutMs: 800,
      fallback: async (input: string, init: RequestInit) => {
        directCalledAt = Date.now();
        return fetch(input, init);
      },
    });
    const response = await fetcher(target.url('/ok'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello world');
    expect(directCalledAt).toBeGreaterThan(0);
    const directDelay = directCalledAt - startedAt;
    expect(directDelay).toBeGreaterThanOrEqual(200);
    expect(directDelay).toBeLessThan(750);
    expect(hanging.stats.connections).toBe(1);
    await waitFor(() => hanging.stats.closed >= 1);
  });
});

describe('proxy-fetch redirects', () => {
  it("returns 3xx and Location untouched for redirect: 'manual'", async () => {
    const target = await startTarget();
    const fetcher = makeFetcher();
    const response = await fetcher(target.url('/redirect'), { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/final');
    expect(response.url).toBe(target.url('/redirect'));
    expect(target.stats.requests.some((request) => request.url === '/final')).toBe(false);
    await response.body?.cancel();
  });

  it("throws on 3xx for redirect: 'error'", async () => {
    const target = await startTarget();
    const fetcher = makeFetcher();
    await expect(fetcher(target.url('/redirect'), { redirect: 'error' })).rejects.toThrow(/redirect not allowed/);
  });

  it("follows same-host redirects with redirect: 'follow' when allowed", async () => {
    const target = await startTarget();
    const fetcher = makeFetcher({
      allowedRedirectHosts: ['127.0.0.1'],
      allowHttpRedirects: true,
    });
    const response = await fetcher(target.url('/redirect'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('final');
    expect(response.url).toBe(target.url('/final'));
    expect(response.redirected).toBe(true);
    expect(target.stats.requests.some((request) => request.url === '/final')).toBe(true);
  });

  it("rejects redirect: 'follow' hops whose host is outside the allowed set", async () => {
    const target = await startTarget();
    const fetcher = makeFetcher();
    await expect(fetcher(target.url('/redirect-out'))).rejects.toThrow(/redirect host not allowed/);
  });

  it('follows redirects between github.com and *.githubusercontent.com', async () => {
    const seen: string[] = [];
    const fakeFallback = async (input: string) => {
      const url = String(input);
      seen.push(url);
      if (url === 'https://github.com/owner/repo/releases/latest') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/owner/repo/releases/tag/v1.2.3' },
        });
      }
      if (url === 'https://github.com/owner/repo/releases/tag/v1.2.3') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/assets/file.bin' },
        });
      }
      return new Response('asset-bytes', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    };
    const fetcher = makeFetcher({ fallback: fakeFallback });
    const response = await fetcher('https://github.com/owner/repo/releases/latest');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('asset-bytes');
    expect(response.url).toBe('https://release-assets.githubusercontent.com/assets/file.bin');
    expect(response.redirected).toBe(true);
    expect(seen).toEqual([
      'https://github.com/owner/repo/releases/latest',
      'https://github.com/owner/repo/releases/tag/v1.2.3',
      'https://release-assets.githubusercontent.com/assets/file.bin',
    ]);
  });

  it('rejects follow redirects to external hosts without issuing the second request', async () => {
    const seen: string[] = [];
    const fakeFallback = async (input: string) => {
      seen.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/steal' },
      });
    };
    const fetcher = makeFetcher({ fallback: fakeFallback });
    await expect(fetcher('https://github.com/owner/repo/releases/latest')).rejects.toThrow(/host not allowed/);
    expect(seen).toEqual(['https://github.com/owner/repo/releases/latest']);
  });

  it('rejects the apex githubusercontent.com host (only *.githubusercontent.com is allowed)', async () => {
    const fakeFallback = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://githubusercontent.com/assets/file.bin' },
      });
    const fetcher = makeFetcher({ fallback: fakeFallback });
    await expect(fetcher('https://github.com/owner/repo/releases/latest')).rejects.toThrow(/host not allowed/);
  });

  it('follows HTTP 303 redirects for both GET and POST by switching POST to GET', async () => {
    const target = await startTarget();
    const fetcher = makeFetcher({
      allowHttpRedirects: true,
      allowedRedirectHosts: ['127.0.0.1'],
    });
    const getRes = await fetcher(target.url('/redirect-303'), { method: 'GET' });
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toBe('final');

    const postRes = await fetcher(target.url('/redirect-303'), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'payload',
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toBe('final');
    const finalRequests = target.stats.requests.filter((r) => r.url === '/final');
    expect(finalRequests.map((r) => r.method)).toEqual(['GET', 'GET']);
  });

  it('rejects follow redirects with custom HTTPS ports or fragments', async () => {
    const customPort = makeFetcher({
      fallback: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com:8443/owner/repo/releases/tag/v1.0.0' },
        }),
    });
    await expect(customPort('https://github.com/owner/repo/releases/latest')).rejects.toThrow(/custom port/);

    const withHash = makeFetcher({
      fallback: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/owner/repo/releases/tag/v1.0.0#frag' },
        }),
    });
    await expect(withHash('https://github.com/owner/repo/releases/latest')).rejects.toThrow(/hash/);
  });
});

describe('proxy-fetch bypass rules', () => {
  it('connects loopback targets directly without probing candidates', async () => {
    const target = await startTarget();
    const proxy = createConnectProxy();
    const proxyPort = await trackServer(proxy.server, proxy.sockets);
    let probeCalls = 0;
    const fetcher = createUpdateFetcher({
      env: {},
      readCandidates: async () => {
        probeCalls += 1;
        return ['http://127.0.0.1:' + proxyPort];
      },
      timeoutMs: 2000,
    });
    const response = await fetcher(target.url('/ok'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello world');
    expect(probeCalls).toBe(0);
    expect(proxy.stats.connects.length).toBe(0);
  });

  it('honors NO_PROXY for non-local targets', async () => {
    let directCalls = 0;
    const fetcher = createUpdateFetcher({
      env: { NO_PROXY: 'github.com' },
      readCandidates: async () => ['http://127.0.0.1:1'],
      fallback: async () => {
        directCalls += 1;
        return new Response('direct-ok', { status: 200 });
      },
      timeoutMs: 2000,
    });
    const response = await fetcher('https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/latest');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('direct-ok');
    expect(directCalls).toBe(1);
  });
});

describe('proxy-fetch timeouts and cancellation', () => {
  it('times out, destroys the proxy connection and fails with TimeoutError', async () => {
    const hanging = createHangingProxy();
    const hangingPort = await trackServer(hanging.server, hanging.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + hangingPort],
      bypass: () => false,
      timeoutMs: 160,
      fallback: (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal?.aborted) {
            reject(signal.reason);
            return;
          }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    });
    await expect(fetcher('http://update.invalid/file')).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(hanging.stats.connections).toBe(1);
    await waitFor(() => hanging.stats.closed >= 1);
  });

  it('destroys the proxy connection when AbortSignal is cancelled', async () => {
    const hanging = createHangingProxy();
    const hangingPort = await trackServer(hanging.server, hanging.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + hangingPort],
      bypass: () => false,
      timeoutMs: 5000,
      fallback: (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal?.aborted) {
            reject(signal.reason);
            return;
          }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    });
    const controller = new AbortController();
    const pending = fetcher('http://update.invalid/file', { signal: controller.signal });
    setTimeout(() => controller.abort(), 40);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(hanging.stats.connections).toBe(1);
    await waitFor(() => hanging.stats.closed >= 1);
  });

  it('destroys the tunnelled socket when a response hangs until the timeout', async () => {
    const target = await startTarget();
    const proxy = createConnectProxy();
    const proxyPort = await trackServer(proxy.server, proxy.sockets);
    const fetcher = makeFetcher({
      readCandidates: async () => ['http://127.0.0.1:' + proxyPort],
      bypass: () => false,
      timeoutMs: 400,
    });
    await expect(fetcher(target.url('/slow'))).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(proxy.stats.connects.length).toBeGreaterThanOrEqual(1);
    await waitFor(
      () =>
        target.stats.slowSockets.length > 0 &&
        target.stats.slowClosed >= target.stats.slowSockets.length &&
        proxy.stats.sockets.size === 0,
    );
  });
});
