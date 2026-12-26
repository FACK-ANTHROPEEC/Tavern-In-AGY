import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { normalizeHost, readSystemProxyCandidates, shouldBypassProxy } from './proxy-detect.mjs';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 10;
const DEFAULT_ALLOWED_REDIRECT_HOSTS = ['github.com', '*.githubusercontent.com'];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_PROXY_RESPONSE_HEADER_BYTES = 16 * 1024;

function abortError(reason) {
  if (reason && typeof reason === 'object' && typeof reason.name === 'string') return reason;
  const error = new Error(typeof reason === 'string' && reason ? reason : 'The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function timeoutError() {
  const error = new Error('request timed out');
  error.name = 'TimeoutError';
  error.code = 'ETIMEDOUT';
  return error;
}

function stripBrackets(host) {
  const value = String(host ?? '');
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function formatHostPort(host, port) {
  const clean = stripBrackets(host);
  const hostPart = clean.includes(':') ? '[' + clean + ']' : clean;
  return hostPart + ':' + port;
}

function isRedirectHostAllowed(hostname, allowedHosts) {
  const host = normalizeHost(hostname);
  if (!host) return false;
  for (const entry of allowedHosts || []) {
    const pattern = String(entry || '').trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2);
      if (suffix && host.endsWith('.' + suffix) && host.length > suffix.length + 1) return true;
    } else if (host === pattern) {
      return true;
    }
  }
  return false;
}

function validateRedirectTarget(targetUrl, ctx) {
  const protocol = targetUrl.protocol;
  if (protocol !== 'https:' && !(ctx.allowHttpRedirects && protocol === 'http:')) {
    throw new Error('redirect protocol not allowed: ' + protocol);
  }
  if (targetUrl.username || targetUrl.password) {
    throw new Error('redirect URL must not include credentials');
  }
  if (targetUrl.hash) {
    throw new Error('redirect URL must not include hash');
  }
  if (targetUrl.port && !(ctx.allowHttpRedirects && protocol === 'http:')) {
    throw new Error('redirect URL must not include custom port');
  }
  if (!isRedirectHostAllowed(targetUrl.hostname, ctx.allowedRedirectHosts)) {
    throw new Error('redirect host not allowed: ' + normalizeHost(targetUrl.hostname));
  }
}

function parseProxyCandidate(candidate) {
  if (typeof candidate !== 'string') return null;
  let raw = candidate.trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'http://' + raw;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.toLowerCase();
  let type;
  if (scheme === 'http:' || scheme === 'https:') type = 'http';
  else if (scheme === 'socks5:' || scheme === 'socks:' || scheme === 'socks5h:') type = 'socks5';
  else return null;
  const host = stripBrackets(parsed.hostname);
  if (!host) return null;
  const port = parsed.port ? Number(parsed.port) : type === 'socks5' ? 1080 : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  // parsed.username / parsed.password are intentionally ignored and never sent.
  return { type, host, port };
}

function ensureResponseMeta(response, { url, redirected } = {}) {
  if (typeof url === 'string' && url && response.url !== url) {
    try {
      Object.defineProperty(response, 'url', { value: url, configurable: true, enumerable: true });
    } catch {
      // best-effort: url already set by the underlying Response
    }
  }
  if (redirected === true && response.redirected !== true) {
    try {
      Object.defineProperty(response, 'redirected', { value: true, configurable: true, enumerable: true });
    } catch {
      // best-effort
    }
  }
  return response;
}

function headersToObject(headers) {
  const out = {};
  if (!headers) return out;
  const normalized = headers instanceof Headers ? headers : new Headers(headers);
  for (const [key, value] of normalized) {
    if (key.toLowerCase() === 'proxy-authorization') continue;
    out[key.toLowerCase()] = value;
  }
  return out;
}

function buildNodeHeaders(headers, url, method, body) {
  const out = {};
  for (const [key, value] of headers) {
    const lower = key.toLowerCase();
    if (lower === 'proxy-authorization' || lower === 'connection' || lower === 'host' || lower === 'content-length') {
      continue;
    }
    out[lower] = value;
  }
  out.host = url.host;
  out.connection = 'close';
  if (body && body.length > 0 && method !== 'GET' && method !== 'HEAD') {
    out['content-length'] = String(body.length);
  }
  return out;
}

function toBufferBody(body, method) {
  if (body === undefined || body === null) return undefined;
  let buffer;
  if (typeof body === 'string') {
    buffer = Buffer.from(body, 'utf8');
  } else if (Buffer.isBuffer(body)) {
    buffer = body;
  } else if (body instanceof ArrayBuffer) {
    buffer = Buffer.from(body);
  } else if (ArrayBuffer.isView(body)) {
    buffer = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  } else {
    throw new TypeError('unsupported request body');
  }
  if (method === 'GET' || method === 'HEAD') {
    throw new TypeError('Request with GET/HEAD method cannot have body');
  }
  return buffer;
}

function createAttemptSignal(proxyPhaseEnd, callerSignal) {
  const controller = new AbortController();
  let timer = null;
  let cleaned = false;
  const onCallerAbort = () => controller.abort(callerSignal.reason ?? abortError());
  if (callerSignal) {
    if (callerSignal.aborted) onCallerAbort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const remaining = proxyPhaseEnd - Date.now();
  if (remaining <= 0) {
    controller.abort(timeoutError());
  } else {
    timer = setTimeout(() => controller.abort(timeoutError()), remaining);
    timer.unref?.();
  }
  return {
    signal: controller.signal,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
}

function createDeadlineSignal(deadline, callerSignal) {
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;
  let cleaned = false;
  const onCallerAbort = () => controller.abort(callerSignal.reason ?? abortError());
  if (callerSignal) {
    if (callerSignal.aborted) onCallerAbort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    timedOut = true;
    controller.abort(timeoutError());
  } else {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(timeoutError());
    }, remaining);
    timer.unref?.();
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    clearTimeout() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
}

function encodeSocks5DomainOrIp(host) {
  const clean = stripBrackets(host);
  const family = net.isIP(clean);
  if (family === 4) {
    return { atyp: Buffer.from([0x01]), bytes: Buffer.from(clean.split('.').map((n) => Number(n))) };
  }
  if (family === 6) {
    const bytes = ipv6ToBytes(clean);
    if (!bytes) return null;
    return { atyp: Buffer.from([0x04]), bytes };
  }
  const name = Buffer.from(clean, 'utf8');
  if (name.length === 0 || name.length > 255) return null;
  return { atyp: Buffer.from([0x03]), bytes: Buffer.concat([Buffer.from([name.length]), name]) };
}

function ipv6ToBytes(address) {
  let text = String(address).split('%')[0];
  const lastColon = text.lastIndexOf(':');
  if (lastColon >= 0 && text.slice(lastColon + 1).includes('.')) {
    const v4 = text.slice(lastColon + 1).split('.').map((n) => Number(n));
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = text.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseSegment = (segment) =>
    segment ? segment.split(':').filter((part) => part.length > 0).map((part) => Number.parseInt(part, 16)) : [];
  let groups;
  if (halves.length === 2) {
    const left = parseSegment(halves[0]);
    const right = parseSegment(halves[1]);
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array(missing).fill(0), ...right];
  } else {
    groups = parseSegment(text);
  }
  if (groups.length !== 8 || groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  const buffer = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) buffer.writeUInt16BE(groups[i], i * 2);
  return buffer;
}

function connectViaHttpProxy(proxy, targetHost, targetPort, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? timeoutError());
      return;
    }
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let settled = false;
    let headerBuffer = Buffer.alloc(0);
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      socket.removeListener('data', onData);
      socket.removeListener('error', onSocketError);
      socket.removeListener('close', onClose);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const onAbort = () => fail(signal?.reason ?? timeoutError());
    const onSocketError = (error) => fail(error);
    const onClose = () => fail(new Error('proxy connection closed before CONNECT response'));
    const onData = (chunk) => {
      headerBuffer = Buffer.concat([headerBuffer, chunk]);
      const marker = headerBuffer.indexOf('\r\n\r\n');
      if (marker < 0) {
        if (headerBuffer.length > MAX_PROXY_RESPONSE_HEADER_BYTES) {
          fail(new Error('proxy CONNECT response too large'));
        }
        return;
      }
      const head = headerBuffer.subarray(0, marker).toString('latin1');
      const leftover = headerBuffer.subarray(marker + 4);
      const statusLine = (head.split('\r\n')[0] || '').trim();
      const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(statusLine);
      const status = match ? Number(match[1]) : 0;
      if (status < 200 || status >= 300) {
        fail(new Error('proxy CONNECT rejected with HTTP ' + (status || 'invalid') + ' response'));
        return;
      }
      settled = true;
      cleanup();
      socket.on('error', () => {});
      if (leftover.length > 0) socket.unshift(leftover);
      resolve(socket);
    };
    socket.once('connect', () => {
      const authority = formatHostPort(targetHost, targetPort);
      socket.write(
        'CONNECT ' + authority + ' HTTP/1.1\r\n' +
          'Host: ' + authority + '\r\n' +
          'Proxy-Connection: keep-alive\r\n\r\n',
      );
    });
    socket.on('data', onData);
    socket.once('error', onSocketError);
    socket.once('close', onClose);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function connectViaSocks5Proxy(proxy, targetHost, targetPort, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? timeoutError());
      return;
    }
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let settled = false;
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      socket.removeListener('data', onData);
      socket.removeListener('error', onSocketError);
      socket.removeListener('close', onClose);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const onAbort = () => fail(signal?.reason ?? timeoutError());
    const onSocketError = (error) => fail(error);
    const onClose = () => fail(new Error('SOCKS5 proxy closed connection'));
    const processBuffer = () => {
      if (settled) return;
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const version = buffer[0];
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (version !== 0x05) {
          fail(new Error('invalid SOCKS5 greeting version'));
          return;
        }
        if (method !== 0x00) {
          fail(new Error('SOCKS5 proxy requires unsupported authentication'));
          return;
        }
        stage = 'connect';
        const address = encodeSocks5DomainOrIp(targetHost);
        if (!address) {
          fail(new Error('unsupported SOCKS5 target host'));
          return;
        }
        const portBytes = Buffer.alloc(2);
        portBytes.writeUInt16BE(targetPort, 0);
        socket.write(
          Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), address.atyp, address.bytes, portBytes]),
        );
      }
      if (stage === 'connect') {
        if (buffer.length < 4) return;
        const version = buffer[0];
        const reply = buffer[1];
        const atyp = buffer[3];
        if (version !== 0x05) {
          fail(new Error('invalid SOCKS5 reply version'));
          return;
        }
        if (reply !== 0x00) {
          fail(new Error('SOCKS5 connect failed with code ' + reply));
          return;
        }
        let addressEnd;
        if (atyp === 0x01) {
          addressEnd = 4 + 4;
        } else if (atyp === 0x04) {
          addressEnd = 4 + 16;
        } else if (atyp === 0x03) {
          if (buffer.length < 5) return;
          addressEnd = 4 + 1 + buffer[4];
        } else {
          fail(new Error('invalid SOCKS5 reply address type'));
          return;
        }
        const totalLength = addressEnd + 2;
        if (buffer.length < totalLength) return;
        const leftover = buffer.subarray(totalLength);
        settled = true;
        cleanup();
        socket.on('error', () => {});
        if (leftover.length > 0) socket.unshift(leftover);
        resolve(socket);
        return;
      }
    };
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      processBuffer();
    };
    socket.once('connect', () => {
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });
    socket.on('data', onData);
    socket.once('error', onSocketError);
    socket.once('close', onClose);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function startTls(rawSocket, targetHost, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      rawSocket.destroy();
      reject(signal.reason ?? timeoutError());
      return;
    }
    const servername = net.isIP(stripBrackets(targetHost)) ? undefined : stripBrackets(targetHost);
    const tlsSocket = tls.connect({
      socket: rawSocket,
      ...(servername ? { servername } : {}),
      rejectUnauthorized: true,
      ALPNProtocols: ['http/1.1'],
    });
    let settled = false;
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      tlsSocket.removeListener('secureConnect', onConnect);
      tlsSocket.removeListener('error', onError);
    };
    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(tlsSocket);
    };
    const onError = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      tlsSocket.destroy();
      rawSocket.destroy();
      reject(error);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      tlsSocket.destroy();
      rawSocket.destroy();
      reject(signal?.reason ?? timeoutError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    tlsSocket.once('secureConnect', onConnect);
    tlsSocket.once('error', onError);
  });
}

function sendRequestOverSocket(transportSocket, url, req, streamController) {
  return new Promise((resolve, reject) => {
    const headers = buildNodeHeaders(req.headers, url, req.method, req.body);
    const path = (url.pathname || '/') + (url.search || '');
    const isHttps = url.protocol === 'https:';
    const common = {
      host: stripBrackets(url.hostname),
      port: Number(url.port) || (isHttps ? 443 : 80),
      path,
      method: req.method,
      headers,
      signal: streamController.signal,
    };
    let requestFn;
    let options;
    if (isHttps) {
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => transportSocket;
      requestFn = https.request;
      options = { ...common, agent };
    } else {
      requestFn = http.request;
      options = { ...common, agent: false, createConnection: () => transportSocket };
    }
    const nodeReq = requestFn(options, (nodeRes) => {
      const status = nodeRes.statusCode || 0;
      const statusText = nodeRes.statusMessage || '';
      const resHeaders = new Headers();
      for (const [key, value] of Object.entries(nodeRes.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) resHeaders.append(key, String(item));
        } else if (value !== undefined) {
          resHeaders.set(key, String(value));
        }
      }
      const nullBody = req.method === 'HEAD' || status === 204 || status === 205 || status === 304;
      let bodyStream = null;
      if (nullBody) {
        nodeRes.resume();
      } else {
        bodyStream = Readable.toWeb(nodeRes);
      }
      let response;
      try {
        response = new Response(bodyStream, { status, statusText, headers: resHeaders });
      } catch (error) {
        nodeRes.destroy();
        reject(error);
        return;
      }
      resolve({ response, nodeRes });
    });
    nodeReq.on('error', (error) => reject(error));
    if (req.body && req.body.length > 0) nodeReq.write(req.body);
    nodeReq.end();
  });
}

async function sendViaProxy(proxy, req, { attemptSignal, callerSignal }) {
  const url = req.url;
  const targetHost = stripBrackets(url.hostname);
  const targetPort = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  let rawSocket = null;
  let transportSocket = null;
  const destroySockets = () => {
    try {
      if (transportSocket && transportSocket !== rawSocket) transportSocket.destroy();
    } catch {
      // ignore
    }
    try {
      if (rawSocket) rawSocket.destroy();
    } catch {
      // ignore
    }
  };
  try {
    if (proxy.type === 'http') {
      rawSocket = await connectViaHttpProxy(proxy, targetHost, targetPort, attemptSignal);
    } else {
      rawSocket = await connectViaSocks5Proxy(proxy, targetHost, targetPort, attemptSignal);
    }
    if (attemptSignal.aborted) throw attemptSignal.reason ?? timeoutError();
    transportSocket = rawSocket;
    if (url.protocol === 'https:') {
      transportSocket = await startTls(rawSocket, targetHost, attemptSignal);
    }
  } catch (error) {
    destroySockets();
    throw error;
  }

  const streamController = new AbortController();
  let callerAbortHandler = null;
  let attemptAbortHandler = null;
  let cleaned = false;
  const detachAttempt = () => {
    if (attemptAbortHandler && attemptSignal) {
      attemptSignal.removeEventListener('abort', attemptAbortHandler);
    }
    attemptAbortHandler = null;
  };
  const cleanupStream = () => {
    if (cleaned) return;
    cleaned = true;
    detachAttempt();
    if (callerAbortHandler && callerSignal) {
      callerSignal.removeEventListener('abort', callerAbortHandler);
    }
    callerAbortHandler = null;
    destroySockets();
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      destroySockets();
      throw abortError(callerSignal.reason);
    }
    callerAbortHandler = () => streamController.abort(callerSignal.reason ?? abortError());
    callerSignal.addEventListener('abort', callerAbortHandler, { once: true });
  }
  if (attemptSignal) {
    if (attemptSignal.aborted) {
      cleanupStream();
      throw attemptSignal.reason ?? timeoutError();
    }
    attemptAbortHandler = () => streamController.abort(attemptSignal.reason ?? timeoutError());
    attemptSignal.addEventListener('abort', attemptAbortHandler, { once: true });
  }

  try {
    const pending = await sendRequestOverSocket(transportSocket, url, req, streamController);
    detachAttempt();
    const { response, nodeRes } = pending;
    ensureResponseMeta(response, { url: url.href, redirected: false });
    nodeRes.once('end', cleanupStream);
    nodeRes.once('close', cleanupStream);
    nodeRes.once('error', cleanupStream);
    return { response, cleanup: cleanupStream };
  } catch (error) {
    cleanupStream();
    if (callerSignal?.aborted) throw abortError(callerSignal.reason);
    if (attemptSignal?.aborted) throw attemptSignal.reason ?? timeoutError();
    throw error;
  }
}

async function directRequest(req, deadline, callerSignal, ctx) {
  if (callerSignal?.aborted) throw abortError(callerSignal.reason);
  if (deadline - Date.now() <= 0) throw timeoutError();
  const gate = createDeadlineSignal(deadline, callerSignal);
  try {
    const response = await ctx.fallback(req.url.href, {
      method: req.method,
      headers: headersToObject(req.headers),
      body: req.body === undefined ? undefined : req.body,
      redirect: 'manual',
      signal: gate.signal,
    });
    gate.clearTimeout();
    if (!response.body) gate.cleanup();
    ensureResponseMeta(response, { url: response.url || req.url.href });
    return { response, cleanup: () => gate.cleanup() };
  } catch (error) {
    const timedOut = gate.timedOut();
    gate.cleanup();
    if (callerSignal?.aborted) throw abortError(callerSignal.reason);
    if (timedOut) throw timeoutError();
    throw error instanceof Error ? error : new Error(String(error));
  }
}

async function requestHop(req, deadline, callerSignal, ctx) {
  if (callerSignal?.aborted) throw abortError(callerSignal.reason);
  let bypassed = false;
  try {
    bypassed = Boolean(ctx.bypass(req.url.href, ctx.env));
  } catch {
    bypassed = false;
  }
  if (bypassed) return directRequest(req, deadline, callerSignal, ctx);

  if (deadline - Date.now() <= 0) throw timeoutError();
  let candidates = [];
  try {
    const found = await ctx.getCandidates();
    candidates = Array.isArray(found) ? found : [];
  } catch {
    candidates = [];
  }
  if (callerSignal?.aborted) throw abortError(callerSignal.reason);
  if (deadline - Date.now() <= 0) throw timeoutError();

  const phaseStart = Date.now();
  const phaseRemaining = deadline - phaseStart;
  const proxyPhaseEnd = phaseStart + Math.floor(phaseRemaining / 2);

  for (const candidate of candidates) {
    if (callerSignal?.aborted) throw abortError(callerSignal.reason);
    if (deadline - Date.now() <= 0) throw timeoutError();
    if (Date.now() >= proxyPhaseEnd) break;
    const proxy = parseProxyCandidate(candidate);
    if (!proxy) continue;
    const attempt = createAttemptSignal(proxyPhaseEnd, callerSignal);
    try {
      const result = await sendViaProxy(proxy, req, {
        attemptSignal: attempt.signal,
        callerSignal,
      });
      attempt.cleanup();
      return result;
    } catch {
      attempt.cleanup();
      if (callerSignal?.aborted) throw abortError(callerSignal.reason);
      // Proxy failure (refused, timeout, non-2xx CONNECT, SOCKS5 error): try next candidate.
    }
  }
  return directRequest(req, deadline, callerSignal, ctx);
}

async function discardResponse(response, cleanup) {
  try {
    if (response && response.body) await response.body.cancel();
  } catch {
    // ignore cancellation errors
  }
  try {
    if (cleanup) cleanup();
  } catch {
    // ignore cleanup errors
  }
}

function resolveInputUrl(input) {
  if (input instanceof URL) return new URL(input.href);
  if (typeof input === 'string') return new URL(input);
  if (input && typeof input === 'object' && typeof input.url === 'string') return new URL(input.url);
  return new URL(String(input));
}

async function performFetch(input, init, ctx) {
  const options = init && typeof init === 'object' ? init : {};
  const url = resolveInputUrl(input);
  const requestLike = input && typeof input === 'object' ? input : null;
  let method = String(options.method ?? requestLike?.method ?? 'GET').toUpperCase();
  const signal = options.signal ?? requestLike?.signal ?? undefined;
  const redirectMode = options.redirect ?? 'follow';
  if (redirectMode !== 'follow' && redirectMode !== 'manual' && redirectMode !== 'error') {
    throw new TypeError('invalid redirect mode: ' + String(redirectMode));
  }
  if (signal?.aborted) throw abortError(signal.reason);

  let headers = new Headers(options.headers ?? requestLike?.headers ?? undefined);
  let body = toBufferBody(options.body, method);
  const rawTimeout = Number(options.timeoutMs);
  const totalTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : ctx.timeoutMs;
  const deadline = Date.now() + Math.max(1, Number(totalTimeout) || DEFAULT_TIMEOUT_MS);

  let currentUrl = url;
  let redirects = 0;
  let redirected = false;
  while (true) {
    const hop = await requestHop(
      { url: currentUrl, method, headers, body },
      deadline,
      signal,
      ctx,
    );
    const response = hop.response;
    const status = response.status;
    if (!REDIRECT_STATUSES.has(status)) {
      ensureResponseMeta(response, { url: currentUrl.href, redirected: Boolean(redirected) });
      return response;
    }
    if (redirectMode === 'manual') {
      ensureResponseMeta(response, { url: currentUrl.href, redirected: Boolean(redirected) });
      return response;
    }
    if (redirectMode === 'error') {
      await discardResponse(response, hop.cleanup);
      throw new Error('redirect not allowed (HTTP ' + status + ')');
    }
    const location = response.headers.get('location');
    if (!location) {
      ensureResponseMeta(response, { url: currentUrl.href, redirected: Boolean(redirected) });
      return response;
    }
    await discardResponse(response, hop.cleanup);
    redirects += 1;
    if (redirects > ctx.maxRedirects) throw new Error('too many redirects');
    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new Error('invalid redirect location');
    }
    validateRedirectTarget(nextUrl, ctx);
    if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
      if (method !== 'HEAD') method = 'GET';
      else method = 'HEAD';
      body = undefined;
      headers = new Headers(headers);
      headers.delete('content-length');
      headers.delete('content-type');
    }
    currentUrl = nextUrl;
    redirected = true;
  }
}

/**
 * Creates a fetch-compatible function for plugin update traffic.
 *
 * Candidates (system settings -> env) are tried in order over HTTP CONNECT or SOCKS5;
 * each proxy attempt may use at most half of the per-hop budget, leaving at least half
 * for direct fallback via `fallback` (default: global fetch). Redirects are handled
 * here so every hop's host can be validated against `allowedRedirectHosts`.
 *
 * `timeoutMs` bounds connection/request/redirect resolution through response headers;
 * an AbortSignal passed to the fetcher continues to bound response body streaming.
 */
export function createUpdateFetcher({
  env = process.env,
  fallback = globalThis.fetch,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  probeTimeoutMs = 750,
  bypass = (url, envValue) => shouldBypassProxy(url, envValue),
  readCandidates,
  allowedRedirectHosts = DEFAULT_ALLOWED_REDIRECT_HOSTS,
  allowHttpRedirects = false,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
} = {}) {
  const fallbackFetch = typeof fallback === 'function' ? fallback : globalThis.fetch;
  const resolveCandidates =
    typeof readCandidates === 'function'
      ? readCandidates
      : () => readSystemProxyCandidates({ platform, env, timeoutMs: probeTimeoutMs });
  const ctx = {
    env,
    fallback: fallbackFetch,
    timeoutMs: Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS),
    bypass,
    getCandidates: resolveCandidates,
    allowedRedirectHosts,
    allowHttpRedirects: Boolean(allowHttpRedirects),
    maxRedirects: Number.isInteger(maxRedirects) && maxRedirects >= 0 ? maxRedirects : DEFAULT_MAX_REDIRECTS,
  };
  return async function updateFetch(input, init = {}) {
    return performFetch(input, init, ctx);
  };
}
