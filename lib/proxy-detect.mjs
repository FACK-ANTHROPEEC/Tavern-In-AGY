import { execFile } from 'node:child_process';
import path from 'node:path';
import net from 'node:net';

const DEFAULT_PROBE_TIMEOUT_MS = 750;
const PROBE_CACHE_TTL_MS = 30_000;
const WINDOWS_INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
];

const probeCache = new Map();

export function clearProxyDetectCache() {
  probeCache.clear();
}

function normalizeProxyScheme(raw) {
  const scheme = String(raw || '').toLowerCase();
  if (scheme === 'http' || scheme === 'https') return 'http';
  if (scheme === 'socks' || scheme === 'socks5' || scheme === 'socks5h') return 'socks5';
  return null;
}

/**
 * Normalizes a proxy URL to `http://host:port` (HTTP CONNECT proxy) or
 * `socks5://host:port`. Any userinfo (`user:pass@`) is stripped and never
 * included in the returned URL.
 */
export function normalizeProxyUrl(input, fallbackScheme = 'http') {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  let scheme = normalizeProxyScheme(fallbackScheme);
  if (!scheme) return null;
  let rest = trimmed;
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(rest);
  if (schemeMatch) {
    const parsedScheme = normalizeProxyScheme(schemeMatch[1]);
    if (!parsedScheme) return null;
    scheme = parsedScheme;
    rest = rest.slice(schemeMatch[0].length);
  }
  const authorityEnd = rest.search(/[/?#]/);
  let authority = authorityEnd >= 0 ? rest.slice(0, authorityEnd) : rest;
  if (!authority || /\s/.test(authority)) return null;
  // Credentials are always removed, including when the password itself contains '@'.
  const atIndex = authority.lastIndexOf('@');
  if (atIndex >= 0) authority = authority.slice(atIndex + 1);
  if (!authority) return null;

  let hostPart;
  let portPart;
  if (authority.startsWith('[')) {
    const closeIndex = authority.indexOf(']');
    if (closeIndex < 0) return null;
    hostPart = authority.slice(0, closeIndex + 1);
    if (hostPart.length <= 2) return null;
    const after = authority.slice(closeIndex + 1);
    if (after) {
      if (!after.startsWith(':')) return null;
      portPart = after.slice(1);
    }
  } else {
    const firstColon = authority.indexOf(':');
    if (firstColon >= 0) {
      if (firstColon !== authority.lastIndexOf(':')) return null;
      hostPart = authority.slice(0, firstColon);
      portPart = authority.slice(firstColon + 1);
    } else {
      hostPart = authority;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(hostPart)) return null;
  }
  if (portPart !== undefined) {
    if (!/^\d{1,5}$/.test(portPart)) return null;
    const portNumber = Number(portPart);
    if (portNumber <= 0 || portNumber > 65535) return null;
  }
  const netloc = portPart !== undefined ? `${hostPart}:${portPart}` : hostPart;
  return `${scheme}://${netloc}`;
}

function isDwordOne(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return false;
  if (!raw.startsWith('0x')) return raw === '1';
  const parsed = Number.parseInt(raw.slice(2), 16);
  return parsed === 1;
}

function formatAuthority(host, port) {
  let hostPart = String(host ?? '').trim();
  if (hostPart.includes('@')) hostPart = hostPart.slice(hostPart.lastIndexOf('@') + 1);
  if (!hostPart) return '';
  if (hostPart.includes(':') && !hostPart.startsWith('[')) hostPart = `[${hostPart}]`;
  return `${hostPart}:${String(port ?? '').trim()}`;
}

/**
 * Parses `reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"`.
 * Returns ordered, de-duplicated candidates: https -> http -> socks.
 */
export function parseWindowsRegProxy(output) {
  if (typeof output !== 'string' || !output) return [];
  const values = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+(REG_[A-Z0-9_]+)(?:\s+(.*))?$/i.exec(line);
    if (!match) continue;
    values.set(match[1].toLowerCase(), {
      type: match[2].toUpperCase(),
      value: String(match[3] ?? '').trim(),
    });
  }
  const enabled = values.get('proxyenable');
  if (!enabled || !isDwordOne(enabled.value)) return [];
  const serverEntry = values.get('proxyserver');
  if (!serverEntry || !serverEntry.value) return [];

  const server = serverEntry.value;
  const out = [];
  const push = (url) => {
    if (url && !out.includes(url)) out.push(url);
  };

  if (server.includes('=')) {
    const byProtocol = new Map();
    for (const part of server.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const protocol = part.slice(0, eq).trim().toLowerCase();
      const value = part.slice(eq + 1).trim();
      if (!protocol || !value) continue;
      byProtocol.set(protocol, value);
    }
    const order = [
      ['https', 'http'],
      ['http', 'http'],
      ['socks', 'socks5'],
    ];
    for (const [protocol, scheme] of order) {
      const value = byProtocol.get(protocol);
      if (!value) continue;
      push(normalizeProxyUrl(value, scheme));
    }
    return out;
  }

  const single = server.trim();
  const scheme = /^socks/i.test(single) ? 'socks5' : 'http';
  push(normalizeProxyUrl(single, scheme));
  return out;
}

/**
 * Parses `scutil --proxy` output. Returns enabled proxies in HTTPS -> HTTP -> SOCKS order.
 */
export function parseMacScutilProxy(output) {
  if (typeof output !== 'string' || !output) return [];
  const values = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  const defs = [
    { enable: 'HTTPSEnable', host: 'HTTPSProxy', port: 'HTTPSPort', scheme: 'http' },
    { enable: 'HTTPEnable', host: 'HTTPProxy', port: 'HTTPPort', scheme: 'http' },
    { enable: 'SOCKSEnable', host: 'SOCKSProxy', port: 'SOCKSPort', scheme: 'socks5' },
  ];
  const out = [];
  for (const def of defs) {
    if (values.get(def.enable) !== '1') continue;
    const host = values.get(def.host);
    const port = values.get(def.port);
    if (!host || !port) continue;
    const authority = formatAuthority(host, port);
    if (!authority) continue;
    const url = normalizeProxyUrl(authority, def.scheme);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function stripGVariantString(value) {
  let text = String(value ?? '').trim();
  text = text.replace(/^(?:string|uint32|int32)\s+/i, '').trim();
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"'))) {
    text = text.slice(1, -1);
  }
  return text.trim();
}

/**
 * Parses `gsettings list-recursively org.gnome.system.proxy` output.
 */
export function parseGsettingsProxy(output) {
  if (typeof output !== 'string' || !output) return [];
  const values = new Map();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(org\.gnome\.system\.proxy\.(https|http|socks))\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    values.set(`${match[2]}.${match[3]}`, stripGVariantString(match[4]));
  }
  const defs = [
    ['https', 'http'],
    ['http', 'http'],
    ['socks', 'socks5'],
  ];
  const out = [];
  for (const [protocol, scheme] of defs) {
    const host = values.get(`${protocol}.host`);
    const port = values.get(`${protocol}.port`);
    if (!host || !/^\d{1,5}$/.test(port || '')) continue;
    const url = normalizeProxyUrl(formatAuthority(host, port), scheme);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * Reads proxy candidates from HTTPS_PROXY / https_proxy / HTTP_PROXY / http_proxy /
 * ALL_PROXY / all_proxy in that order, stripping credentials and de-duplicating.
 */
export function readEnvProxyCandidates(env = process.env) {
  const out = [];
  if (!env || typeof env !== 'object') return out;
  for (const key of PROXY_ENV_KEYS) {
    const raw = env[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const scheme = /^socks/i.test(raw.trim()) ? 'socks5' : 'http';
    const url = normalizeProxyUrl(raw, scheme);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function defaultRunCommand(file, args, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFile(
        file,
        args,
        {
          encoding: 'utf8',
          timeout: Math.max(1, timeoutMs),
          maxBuffer: 256 * 1024,
          windowsHide: true,
          signal,
        },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(typeof stdout === 'string' ? stdout : '');
        },
      );
    } catch (error) {
      reject(error);
    }
  });
}

async function runCommandWithTimeout(runCommand, file, args, timeoutMs, signal) {
  if (signal?.aborted) throw new Error('proxy probe aborted');
  const controller = new AbortController();
  let timer = null;
  let outerAbortHandler = null;
  if (signal) {
    outerAbortHandler = () => controller.abort(signal.reason);
    signal.addEventListener('abort', outerAbortHandler, { once: true });
  }
  const effectiveTimeout = Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS);
  const commandPromise = Promise.resolve().then(() => runCommand(file, args, {
    timeoutMs: effectiveTimeout,
    signal: controller.signal,
  }));
  commandPromise.catch(() => {});
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error('proxy probe command timeout'));
      reject(new Error('proxy probe command timeout'));
    }, effectiveTimeout);
    timer.unref?.();
  });
  try {
    return await Promise.race([commandPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && outerAbortHandler) signal.removeEventListener('abort', outerAbortHandler);
  }
}

async function probeWindowsCandidates(env, timeoutMs, signal, runCommand) {
  const systemRoot = env?.SystemRoot || env?.windir || 'C:\\Windows';
  const regExe = path.win32.join(String(systemRoot), 'System32', 'reg.exe');
  const stdout = await runCommandWithTimeout(
    runCommand,
    regExe,
    ['query', WINDOWS_INTERNET_SETTINGS_KEY],
    timeoutMs,
    signal,
  );
  return parseWindowsRegProxy(stdout);
}

async function probeMacCandidates(timeoutMs, signal, runCommand) {
  const stdout = await runCommandWithTimeout(runCommand, '/usr/sbin/scutil', ['--proxy'], timeoutMs, signal);
  return parseMacScutilProxy(stdout);
}

async function probeLinuxCandidates(timeoutMs, signal, runCommand) {
  const modeOut = await runCommandWithTimeout(
    runCommand,
    'gsettings',
    ['get', 'org.gnome.system.proxy', 'mode'],
    timeoutMs,
    signal,
  );
  if (stripGVariantString(modeOut) !== 'manual') return [];
  const listOut = await runCommandWithTimeout(
    runCommand,
    'gsettings',
    ['list-recursively', 'org.gnome.system.proxy'],
    timeoutMs,
    signal,
  );
  return parseGsettingsProxy(listOut);
}

async function readSystemCandidates({
  platform,
  env,
  timeoutMs,
  signal,
  runCommand,
  now,
  cache,
  cacheTtlMs,
}) {
  const cacheKey = `${platform}|${env?.SystemRoot ?? ''}|${env?.windir ?? ''}`;
  if (cache) {
    const hit = probeCache.get(cacheKey);
    if (hit && now() < hit.expiresAt) return [...hit.candidates];
  }
  let candidates = [];
  try {
    if (platform === 'win32') {
      candidates = await probeWindowsCandidates(env, timeoutMs, signal, runCommand);
    } else if (platform === 'darwin') {
      candidates = await probeMacCandidates(timeoutMs, signal, runCommand);
    } else {
      candidates = await probeLinuxCandidates(timeoutMs, signal, runCommand);
    }
  } catch {
    candidates = [];
  }
  if (cache && !signal?.aborted) {
    probeCache.set(cacheKey, {
      expiresAt: now() + cacheTtlMs,
      candidates: [...candidates],
    });
  }
  return candidates;
}

/**
 * Probes system proxy settings (read-only) and combines them with environment candidates:
 * system settings first, then env, de-duplicated. Each command is bounded by `timeoutMs`
 * (default 750 ms) and the detected system result is cached in-process for 30 seconds.
 */
export async function readSystemProxyCandidates(options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    signal,
    runCommand = defaultRunCommand,
    now = Date.now,
    cache = true,
    cacheTtlMs = PROBE_CACHE_TTL_MS,
  } = options || {};
  const envCandidates = readEnvProxyCandidates(env);
  let systemCandidates = [];
  try {
    systemCandidates = await readSystemCandidates({
      platform,
      env,
      timeoutMs,
      signal,
      runCommand,
      now,
      cache,
      cacheTtlMs,
    });
  } catch {
    systemCandidates = [];
  }
  const combined = [];
  for (const candidate of [...systemCandidates, ...envCandidates]) {
    if (!combined.includes(candidate)) combined.push(candidate);
  }
  return combined;
}

export function normalizeHost(host) {
  let value = String(host ?? '').trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (value.endsWith('.') && value.length > 1) value = value.slice(0, -1);
  return value;
}

export function isLocalOrLanHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local')
  ) {
    return true;
  }
  const family = net.isIP(normalized);
  if (family === 4) {
    const parts = normalized.split('.').map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    const [a, b] = parts;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (family === 6) {
    if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
    if (mapped) return isLocalOrLanHost(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isLocalOrLanHost(v4);
    }
    return false;
  }
  return false;
}

export function readNoProxyRules(env = process.env) {
  if (!env || typeof env !== 'object') return [];
  const raw = [];
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const value = env[key];
    if (typeof value === 'string' && value.trim()) raw.push(value);
  }
  return raw
    .flatMap((value) => value.split(/[,\s]+/))
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}

function ipv4InCidr(ip, base, bits) {
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

function matchesNoProxyRule(host, port, rule) {
  let entry = String(rule || '').trim().toLowerCase();
  if (!entry || entry === '<local>') return false;
  if (entry === '*') return true;
  if (entry.includes('://')) {
    try {
      const parsed = new URL(entry);
      entry = `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}`.toLowerCase();
    } catch {
      return false;
    }
  }
  if (entry.includes('/') && net.isIP(host) === 4) {
    const [base, bitsRaw] = entry.split('/');
    const bits = Number(bitsRaw);
    if (net.isIP(base) !== 4 || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    return ipv4InCidr(host, base, bits);
  }
  let ruleHost = entry;
  let rulePort;
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']');
    if (close < 0) return false;
    ruleHost = entry.slice(0, close + 1);
    const rest = entry.slice(close + 1);
    if (rest.startsWith(':')) rulePort = rest.slice(1);
  } else {
    const colon = entry.indexOf(':');
    if (colon >= 0 && entry.indexOf(':', colon + 1) < 0) {
      const portPart = entry.slice(colon + 1);
      if (/^\d+$/.test(portPart)) {
        ruleHost = entry.slice(0, colon);
        rulePort = portPart;
      }
    }
  }
  ruleHost = normalizeHost(ruleHost);
  if (!ruleHost) return false;
  if (rulePort !== undefined && Number(rulePort) !== port) return false;
  if (ruleHost.startsWith('*.') || ruleHost.startsWith('.')) {
    const suffix = ruleHost.startsWith('*.') ? ruleHost.slice(2) : ruleHost.slice(1);
    if (!suffix) return false;
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === ruleHost;
}

/**
 * Returns true when a target should bypass configured proxies: loopback/LAN hosts,
 * entries matching NO_PROXY / no_proxy, or non-HTTP(S) URLs.
 */
export function shouldBypassProxy(targetUrl, env = process.env) {
  let parsed;
  try {
    parsed = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
  const host = normalizeHost(parsed.hostname);
  if (!host) return true;
  if (isLocalOrLanHost(host)) return true;
  const port = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;
  for (const rule of readNoProxyRules(env)) {
    if (matchesNoProxyRule(host, port, rule)) return true;
  }
  return false;
}
