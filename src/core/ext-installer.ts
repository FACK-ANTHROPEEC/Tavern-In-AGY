import { execFile, execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import zlib from 'node:zlib';
import type {
  ManagedExtensionInfo,
  ManagedExtensionSourceMeta,
  ManagedExtensionUpdateCheck,
} from './types.js';

export const EXT_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const EXT_MAX_ARCHIVE_FILES = 1200;
const EXT_DOWNLOAD_TIMEOUT_MS = 45_000;
const EXT_UPDATE_CHECK_TIMEOUT_MS = 15_000;
const EXT_MAX_REDIRECTS = 5;
const EXT_MANIFEST_MAX_BYTES = 1024 * 1024;

export type DnsLookupAllFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface SingleHopHttpResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export type SingleHopHttpsRequestFn = (
  url: URL,
  opts: {
    method: 'GET' | 'HEAD';
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
    pinnedAddress?: string;
    pinnedFamily?: number;
    pinnedAddresses?: Array<{ address: string; family: number }>;
  },
) => Promise<SingleHopHttpResponse>;

export type GitExecFn = (
  args: string[],
  opts: { timeoutMs: number; cwd?: string },
) => Promise<{ stdout: string; stderr: string }>;

export interface RemoteExtensionSafetyOptions {
  dnsLookup?: DnsLookupAllFn;
  /**
   * When true and a valid outbound HTTP/HTTPS proxy is configured in the environment
   * for this target host, skip local `dns.lookup` (which may fail or be poisoned when
   * only a proxy port is active) while still enforcing strict HTTPS, credential,
   * hostname, and literal-IP SSRF checks.
   */
  allowProxyBypassDns?: boolean;
}

export interface ExtensionInstallOptions extends RemoteExtensionSafetyOptions {
  branch?: string;
  httpsRequestOnce?: SingleHopHttpsRequestFn;
  gitExec?: GitExecFn;
  downloadTimeoutMs?: number;
  maxDownloadBytes?: number;
}

export interface ExtensionUpdateCheckOptions extends ExtensionInstallOptions {
  sourceMeta?: ManagedExtensionSourceMeta | null;
  checkTimeoutMs?: number;
}

export interface ParsedExtensionInstallUrl {
  kind: 'git' | 'zip-url' | 'js-url';
  normalizedUrl: string;
  repoUrl?: string;
  cloneUrl?: string;
  downloadUrl?: string;
  branch?: string;
  fallbackName: string;
  github?: {
    owner: string;
    repo: string;
  };
}

export interface DownloadedExtensionPayload {
  files: Array<{ relPath: string; data: Buffer }>;
  fallbackName: string;
  sourceMeta: ManagedExtensionSourceMeta;
}

const GITHUB_RESERVED_OWNERS = new Set([
  'about',
  'account',
  'apps',
  'codespaces',
  'collections',
  'contact',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'readme',
  'search',
  'security',
  'session',
  'settings',
  'signup',
  'site',
  'sponsors',
  'team',
  'topics',
  'trending',
  'users',
  'watching',
]);

const GITHUB_NON_REPO_SUBPATHS = new Set([
  'issues',
  'pulls',
  'pull',
  'discussions',
  'actions',
  'projects',
  'wiki',
  'security',
  'pulse',
  'graphs',
  'settings',
  'commits',
  'commit',
  'compare',
  'stargazers',
  'watchers',
  'network',
  'forks',
  'tags',
  'branches',
]);

const KNOWN_GIT_FORGE_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'gitlab.com',
  'www.gitlab.com',
  'gitee.com',
  'www.gitee.com',
  'codeberg.org',
  'www.codeberg.org',
  'bitbucket.org',
  'www.bitbucket.org',
  'gitgud.io',
  'framagit.org',
  'notabug.org',
  'sr.ht',
  'git.sr.ht',
]);

export function sanitizeGitBranchRef(rawBranch?: string): string | undefined {
  if (rawBranch == null) return undefined;
  const trimmed = String(rawBranch).trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith('-') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.includes('//') ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(trimmed)
  ) {
    throw new Error(`非法的 Git 分支或标签名称: ${trimmed}`);
  }
  return trimmed;
}

function decodeSegmentSafe(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function encodeRefForUrlPath(ref: string): string {
  return ref
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

function isBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  // 0.0.0.0/8 ("this" host / unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (RFC6598 CGNAT / Tailscale)
  if (a === 100 && (b & 0xc0) === 64) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local / Cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (Benchmarking internal network)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Words(ip: string): number[] | null {
  let working = ip.trim().toLowerCase();
  if (!working || working.includes('%')) return null;

  // Expand dotted IPv4 suffix if present (e.g. ::ffff:127.0.0.1)
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.slice(lastColon + 1).includes('.')) {
    const octets = parseIpv4Octets(working.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblParts = working.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const segs = part.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const words = parseSide(dblParts[0]);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSide(dblParts[0]);
  const right = parseSide(dblParts[1]);
  if (!left || !right) return null;
  const fillCount = 8 - (left.length + right.length);
  if (fillCount < 1) return null;
  return [...left, ...Array<number>(fillCount).fill(0), ...right];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const trimmed = String(rawIp || '').trim();
  if (!trimmed || trimmed.includes('%')) return true;
  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  const version = net.isIP(unbracketed);
  if (version === 4) {
    const octets = parseIpv4Octets(unbracketed);
    return !octets || isBlockedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  if (version === 6) {
    const w = parseIpv6Words(unbracketed);
    if (!w || w.length !== 8) return true;
    const allZeroPrefix = (count: number) => w.slice(0, count).every((x) => x === 0);

    // Unspecified ::/128 or Loopback ::1/128
    if (allZeroPrefix(7) && (w[7] === 0 || w[7] === 1)) return true;

    // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96
    if ((allZeroPrefix(5) && w[5] === 0xffff) || allZeroPrefix(6)) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      const c = (w[7] >> 8) & 0xff;
      const d = w[7] & 0xff;
      return isBlockedIpv4Octets(a, b, c, d);
    }

    // IPv4-translated ::ffff:0:0:0/96
    if (allZeroPrefix(4) && w[4] === 0xffff && w[5] === 0) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      const c = (w[7] >> 8) & 0xff;
      const d = w[7] & 0xff;
      return isBlockedIpv4Octets(a, b, c, d);
    }

    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (w[0] === 0x0064 && w[1] === 0xff9b && (w[2] === 0 || w[2] === 1)) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      const c = (w[7] >> 8) & 0xff;
      const d = w[7] & 0xff;
      if (isBlockedIpv4Octets(a, b, c, d)) return true;
    }

    // 6to4 2002::/16 (embeds IPv4 in w[1], w[2])
    if (w[0] === 0x2002) {
      const a = (w[1] >> 8) & 0xff;
      const b = w[1] & 0xff;
      const c = (w[2] >> 8) & 0xff;
      const d = w[2] & 0xff;
      if (isBlockedIpv4Octets(a, b, c, d)) return true;
    }

    // Teredo 2001:0000::/32 (embeds XOR-obfuscated IPv4 in w[6], w[7])
    if (w[0] === 0x2001 && w[1] === 0x0000) {
      const a = (~w[6] >> 8) & 0xff;
      const b = ~w[6] & 0xff;
      const c = (~w[7] >> 8) & 0xff;
      const d = ~w[7] & 0xff;
      if (isBlockedIpv4Octets(a, b, c, d)) return true;
    }

    // Discard-Only 100::/64 & Documentation 2001:db8::/32
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    if (w[0] === 0x2001 && w[1] === 0x0db8) return true;

    // Unique Local Address fc00::/7 (fc00:: - fdff::)
    if ((w[0] & 0xfe00) === 0xfc00) return true;
    // Link-Local Unicast fe80::/10
    if ((w[0] & 0xffc0) === 0xfe80) return true;
    // Deprecated Site-Local fec0::/10
    if ((w[0] & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((w[0] & 0xff00) === 0xff00) return true;

    return false;
  }
  return true;
}

function isClashFakeIpOctets(a: number, b: number): boolean {
  // 198.18.0.0/15 (RFC 2544 benchmarking range, widely used by Clash / Mihomo /
  // Sing-box / Surge TUN Fake-IP pools for public domains).
  return a === 198 && (b === 18 || b === 19);
}

/**
 * Detects Clash / Mihomo / Sing-box TUN Fake-IP addresses (`198.18.0.0/15` or
 * IPv4-mapped `::ffff:198.18.0.0/111`). Used ONLY when a public domain name
 * resolves via DNS; literal IP URLs like `https://198.18.0.1/...` remain blocked.
 */
export function isClashFakeIpAddress(rawIp: string): boolean {
  const trimmed = String(rawIp || '').trim();
  if (!trimmed || trimmed.includes('%')) return false;
  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  const version = net.isIP(unbracketed);
  if (version === 4) {
    const octets = parseIpv4Octets(unbracketed);
    return Boolean(octets && isClashFakeIpOctets(octets[0], octets[1]));
  }
  if (version === 6) {
    const w = parseIpv6Words(unbracketed);
    if (!w || w.length !== 8) return false;
    const allZeroPrefix = (count: number) => w.slice(0, count).every((x) => x === 0);
    if ((allZeroPrefix(5) && w[5] === 0xffff) || allZeroPrefix(6)) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      return isClashFakeIpOctets(a, b);
    }
  }
  return false;
}

function isNoProxyTarget(hostname: string, port: number, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.NO_PROXY || env.no_proxy || '';
  if (!raw.trim()) return false;
  const hostLower = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  for (const token of raw.split(',')) {
    const entry = token.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const colonIdx = entry.lastIndexOf(':');
    let entryHost = entry;
    let entryPort: number | null = null;
    if (colonIdx > 0 && !entry.includes(']') && /^\d+$/.test(entry.slice(colonIdx + 1))) {
      entryHost = entry.slice(0, colonIdx);
      entryPort = Number(entry.slice(colonIdx + 1));
    }
    if (entryPort !== null && entryPort !== port) continue;
    const normalized = entryHost.replace(/^\.+/, '');
    if (!normalized) continue;
    if (hostLower === normalized || hostLower.endsWith(`.${normalized}`)) {
      return true;
    }
  }
  return false;
}

export interface WindowsSystemProxyConfig {
  httpProxyUrl?: string;
  proxyOverride?: string;
}

/**
 * Parses `reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"`
 * output to detect an active Windows System Proxy (e.g. Clash / v2rayN) when the MCP child
 * process does not inherit `HTTPS_PROXY` / `HTTP_PROXY` environment variables.
 */
export function parseWindowsRegistryProxyOutput(stdout: string): WindowsSystemProxyConfig | null {
  const enableMatch = /\bProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(stdout);
  if (!enableMatch) return null;
  const enabledVal = enableMatch[1].toLowerCase().startsWith('0x')
    ? parseInt(enableMatch[1], 16)
    : Number(enableMatch[1]);
  if (!Number.isFinite(enabledVal) || enabledVal === 0) return null;

  const serverMatch = /\bProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
  const rawServer = serverMatch?.[1]?.trim() ?? '';
  if (!rawServer) return null;

  let chosen = '';
  if (rawServer.includes('=')) {
    const map = new Map<string, string>();
    for (const part of rawServer.split(';')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) continue;
      const scheme = part.slice(0, eqIdx).trim().toLowerCase();
      const val = part.slice(eqIdx + 1).trim();
      if (scheme && val) map.set(scheme, val);
    }
    chosen = map.get('https') || map.get('http') || '';
  } else {
    chosen = rawServer;
  }
  if (!chosen) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(chosen) ? chosen : `http://${chosen}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    const overrideMatch = /\bProxyOverride\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
    return {
      httpProxyUrl: parsed.toString(),
      proxyOverride: overrideMatch?.[1]?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

let cachedWinSystemProxy: { expiresAt: number; value: WindowsSystemProxyConfig | null } | null = null;

function readWindowsSystemProxyCached(): WindowsSystemProxyConfig | null {
  if (process.platform !== 'win32' || process.env.VITEST) return null;
  const now = Date.now();
  if (cachedWinSystemProxy && cachedWinSystemProxy.expiresAt > now) {
    return cachedWinSystemProxy.value;
  }
  let value: WindowsSystemProxyConfig | null = null;
  try {
    const stdout = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 1500, windowsHide: true },
    );
    value = parseWindowsRegistryProxyOutput(stdout);
  } catch {
    value = null;
  }
  cachedWinSystemProxy = { expiresAt: now + 10_000, value };
  return value;
}

function isWindowsProxyOverrideTarget(hostname: string, rawOverride?: string): boolean {
  if (!rawOverride || !rawOverride.trim()) return false;
  const hostLower = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  for (const token of rawOverride.split(';')) {
    const entry = token.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '<local>') {
      if (!hostLower.includes('.')) return true;
      continue;
    }
    const escaped = entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    if (new RegExp(`^${escaped}$`, 'i').test(hostLower)) {
      return true;
    }
  }
  return false;
}

export function resolveOutboundHttpsProxyUrl(
  targetUrl: URL,
  env: NodeJS.ProcessEnv = process.env,
): URL | null {
  const host = targetUrl.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const port = targetUrl.port ? Number(targetUrl.port) : 443;
  if (isNoProxyTarget(host, port, env)) return null;
  const raw =
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    '';
  const trimmed = raw.trim();
  if (trimmed) {
    const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (!parsed.hostname) return null;
      return parsed;
    } catch {
      return null;
    }
  }
  // Fallback to Windows System Proxy (Clash / v2rayN) only when querying the real process env.
  if (env === process.env) {
    const sysProxy = readWindowsSystemProxyCached();
    if (sysProxy?.httpProxyUrl && !isWindowsProxyOverrideTarget(host, sysProxy.proxyOverride)) {
      try {
        return new URL(sysProxy.httpProxyUrl);
      } catch {
        return null;
      }
    }
  }
  return null;
}

const defaultDnsLookup: DnsLookupAllFn = async (hostname: string) => {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

export async function assertSafeRemoteExtensionUrl(
  rawUrl: string | URL,
  opts?: RemoteExtensionSafetyOptions,
): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = rawUrl instanceof URL ? new URL(rawUrl.toString()) : new URL(String(rawUrl).trim());
  } catch {
    throw new Error('无效的扩展 URL 格式');
  }

  if (url.protocol !== 'https:') {
    throw new Error('安全拦截：扩展在线下载仅允许 https:// 协议');
  }
  if (url.username || url.password) {
    throw new Error('安全拦截：禁止在扩展 URL 中包含内嵌账号凭据');
  }

  const rawHost = url.hostname.trim().toLowerCase();
  const unbracketedHost =
    rawHost.startsWith('[') && rawHost.endsWith(']')
      ? rawHost.slice(1, -1)
      : rawHost.replace(/\.+$/, '');

  if (!unbracketedHost) {
    throw new Error('扩展 URL 缺少有效主机名');
  }
  if (
    unbracketedHost === 'localhost' ||
    unbracketedHost.endsWith('.localhost') ||
    unbracketedHost === 'local' ||
    unbracketedHost.endsWith('.local') ||
    unbracketedHost.endsWith('.internal') ||
    unbracketedHost === 'instance-data' ||
    /^\d+$/.test(unbracketedHost)
  ) {
    throw new Error(`安全拦截：禁止访问本地或内网主机 (${unbracketedHost})`);
  }

  const ipVersion = net.isIP(unbracketedHost);
  if (ipVersion !== 0) {
    if (isBlockedIpAddress(unbracketedHost)) {
      throw new Error(`安全拦截：禁止访问私网、环回或链路本地 IP (${unbracketedHost})`);
    }
    return { url, addresses: [unbracketedHost] };
  }

  if (!unbracketedHost.includes('.')) {
    throw new Error(`安全拦截：禁止访问非公网单标签主机名 (${unbracketedHost})`);
  }

  if (opts?.allowProxyBypassDns && !opts?.dnsLookup && resolveOutboundHttpsProxyUrl(url)) {
    // Outbound HTTP/HTTPS proxy handles remote DNS resolution over CONNECT tunnel.
    return { url, addresses: [] };
  }

  const lookupFn = opts?.dnsLookup ?? defaultDnsLookup;
  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookupFn(unbracketedHost);
  } catch (err) {
    throw new Error(
      `域名解析失败 (${unbracketedHost}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new Error(`域名解析未返回可用地址 (${unbracketedHost})`);
  }
  const addresses: string[] = [];
  for (const rec of resolved) {
    const addr = String(rec?.address || '').trim();
    if (!addr || (isBlockedIpAddress(addr) && !isClashFakeIpAddress(addr))) {
      throw new Error(`安全拦截：域名 ${unbracketedHost} 解析到了受限内网/环回地址 (${addr || 'empty'})`);
    }
    addresses.push(addr);
  }
  return { url, addresses };
}

export function parseExtensionInstallUrl(
  rawUrl: string,
  explicitBranch?: string,
): ParsedExtensionInstallUrl {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('请输入扩展 GitHub 仓库地址或 .zip / .js 直链');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('无效的扩展 URL（仅支持完整的 https:// 地址）');
  }
  if (url.protocol !== 'https:') {
    throw new Error('安全拦截：扩展在线下载仅允许 https:// 协议');
  }
  if (url.username || url.password) {
    throw new Error('安全拦截：禁止在扩展 URL 中包含内嵌账号凭据');
  }

  const branchOverride = sanitizeGitBranchRef(explicitBranch);
  const hostLower = url.hostname.toLowerCase().replace(/\.+$/, '');
  const cleanPathname = url.pathname.replace(/\/+$/, '');
  const segments = cleanPathname.split('/').filter(Boolean).map(decodeSegmentSafe);

  // 0. Guard against Git forge HTML file-viewer URLs (e.g. github.com/owner/repo/blob/main/index.js)
  // before suffix matching so an HTML viewer page is never downloaded as a raw .js or .zip payload.
  if (
    (hostLower === 'github.com' || hostLower === 'www.github.com') &&
    segments.length >= 3 &&
    segments[2].toLowerCase() === 'blob'
  ) {
    throw new Error(
      '检测到 GitHub 文件预览网页链接 (/blob/)，请改填仓库根地址 https://github.com/<作者>/<仓库名> 或 raw 直链',
    );
  }
  if (
    segments.some((s, idx) => s === '-' && segments[idx + 1]?.toLowerCase() === 'blob') ||
    (/\.(?:js|mjs|zip)$/i.test(cleanPathname) &&
      segments.some(
        (s, idx) =>
          s.toLowerCase() === 'src' &&
          ['branch', 'tag', 'commit'].includes(segments[idx + 1]?.toLowerCase() ?? ''),
      ))
  ) {
    throw new Error('检测到代码托管网页预览链接，请改填 Git 仓库根地址或 raw 下载直链');
  }

  // 1. Direct .js / .mjs script URL
  if (/\.(?:js|mjs)$/i.test(cleanPathname)) {
    const baseFile = segments[segments.length - 1] || 'extension.js';
    const stem = baseFile.replace(/\.(?:js|mjs)$/i, '');
    const isGenericEntryStem = /^(?:index|main|bundle|app|extension|script)$/i.test(stem);
    const genericDirTokens = new Set([
      'main',
      'master',
      'dev',
      'develop',
      'trunk',
      'head',
      'refs',
      'heads',
      'tags',
      'raw',
      'dist',
      'build',
      'out',
      'src',
      'lib',
      'release',
      'releases',
      'latest',
      'assets',
      'js',
      'scripts',
    ]);
    let fallbackName = stem;
    if (isGenericEntryStem) {
      if (hostLower === 'raw.githubusercontent.com' && segments.length >= 3) {
        fallbackName = segments[1].replace(/\.git$/i, '') || stem;
      } else if (
        hostLower === 'cdn.jsdelivr.net' &&
        segments[0]?.toLowerCase() === 'gh' &&
        segments.length >= 3
      ) {
        fallbackName = segments[2].split('@')[0].replace(/\.git$/i, '') || stem;
      } else if (
        (hostLower === 'github.com' || hostLower === 'www.github.com') &&
        segments.length >= 4 &&
        segments[2].toLowerCase() === 'raw'
      ) {
        fallbackName = segments[1].replace(/\.git$/i, '') || stem;
      } else {
        for (let idx = segments.length - 2; idx >= 0; idx -= 1) {
          const cand = segments[idx].replace(/\.git$/i, '');
          if (
            cand &&
            !genericDirTokens.has(cand.toLowerCase()) &&
            !/^v?\d+\.\d+(?:\.\d+)?$/i.test(cand)
          ) {
            fallbackName = cand;
            break;
          }
        }
      }
    }
    return {
      kind: 'js-url',
      normalizedUrl: url.toString(),
      downloadUrl: url.toString(),
      fallbackName: fallbackName || 'custom-extension',
    };
  }

  // 2. Direct .zip URL or codeload.github.com/<owner>/<repo>/zip/<ref>
  if (/\.zip$/i.test(cleanPathname) || (hostLower === 'codeload.github.com' && segments[2] === 'zip')) {
    let fallbackName = (segments[segments.length - 1] || 'extension').replace(/\.zip$/i, '');
    if ((hostLower === 'github.com' || hostLower === 'www.github.com') && segments.length >= 3 && segments[2] === 'archive') {
      fallbackName = segments[1].replace(/\.git$/i, '') || fallbackName;
    } else if (hostLower === 'codeload.github.com' && segments.length >= 2) {
      fallbackName = segments[1].replace(/\.git$/i, '') || fallbackName;
    }
    return {
      kind: 'zip-url',
      normalizedUrl: url.toString(),
      downloadUrl: url.toString(),
      fallbackName: fallbackName || 'extension',
    };
  }

  // 3. GitHub repository URL (`https://github.com/<owner>/<repo>[.git|/tree/<branch>]`)
  if (hostLower === 'github.com' || hostLower === 'www.github.com') {
    if (segments.length < 2) {
      throw new Error('GitHub 扩展地址不完整，应为 https://github.com/<作者>/<仓库名>');
    }
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (
      !owner ||
      !repo ||
      owner === '.' ||
      owner === '..' ||
      repo === '.' ||
      repo === '..' ||
      GITHUB_RESERVED_OWNERS.has(owner.toLowerCase())
    ) {
      throw new Error('无效的 GitHub 仓库地址');
    }
    let parsedBranch: string | undefined;
    if (segments.length > 2) {
      const sub = segments[2].toLowerCase();
      if (sub === 'tree' && segments.length >= 4) {
        parsedBranch = sanitizeGitBranchRef(segments.slice(3).join('/'));
      } else if (sub === 'releases' && segments[3]?.toLowerCase() === 'tag' && segments.length >= 5) {
        parsedBranch = sanitizeGitBranchRef(segments.slice(4).join('/'));
      } else if (GITHUB_NON_REPO_SUBPATHS.has(sub) || sub === 'blob' || sub === 'releases' || sub === 'tree') {
        throw new Error('请填写 GitHub 仓库根地址或 /tree/<分支> 地址，而非具体页面链接');
      }
    }
    const branch = branchOverride ?? parsedBranch;
    const repoUrl = `https://github.com/${owner}/${repo}`;
    const cloneUrl = `${repoUrl}.git`;
    return {
      kind: 'git',
      normalizedUrl: repoUrl,
      repoUrl,
      cloneUrl,
      branch,
      fallbackName: repo,
      github: { owner, repo },
    };
  }

  // 4. Generic HTTPS Git repository (GitLab, Gitee, Codeberg, Bitbucket, self-hosted Gitea, etc.)
  if (segments.length < 2) {
    throw new Error('Git 仓库地址至少需要包含 <组织或作者>/<仓库名> 路径');
  }
  let repoSegments = [...segments];
  let parsedBranch: string | undefined;

  // Handle GitLab `/-/tree/<branch>`, GitHub-like `/tree/<branch>`, Gitea/Codeberg `/src/branch/<branch>`
  const dashTreeIdx = repoSegments.findIndex((s, idx) => s === '-' && repoSegments[idx + 1] === 'tree');
  if (dashTreeIdx >= 2) {
    parsedBranch = sanitizeGitBranchRef(repoSegments.slice(dashTreeIdx + 2).join('/'));
    repoSegments = repoSegments.slice(0, dashTreeIdx);
  } else {
    const srcBranchIdx = repoSegments.findIndex(
      (s, idx) => s === 'src' && (repoSegments[idx + 1] === 'branch' || repoSegments[idx + 1] === 'tag'),
    );
    if (srcBranchIdx >= 2) {
      parsedBranch = sanitizeGitBranchRef(repoSegments.slice(srcBranchIdx + 2).join('/'));
      repoSegments = repoSegments.slice(0, srcBranchIdx);
    } else if (repoSegments.length >= 4 && repoSegments[2] === 'tree') {
      parsedBranch = sanitizeGitBranchRef(repoSegments.slice(3).join('/'));
      repoSegments = repoSegments.slice(0, 2);
    }
  }

  const lastSegRaw = repoSegments[repoSegments.length - 1];
  if (/\.(?:html?|php|aspx?|png|jpe?g|gif|webp|svg|css|json|md|txt)$/i.test(lastSegRaw)) {
    throw new Error(`不支持的扩展安装链接类型: ${lastSegRaw}`);
  }
  const repoName = lastSegRaw.replace(/\.git$/i, '');
  if (!repoName) {
    throw new Error('无法从 URL 解析出有效的仓库名称');
  }
  repoSegments[repoSegments.length - 1] = repoName;

  const encodedPath = repoSegments.map((s) => encodeURIComponent(s)).join('/');
  const origin = `https://${url.host}`;
  const repoUrl = `${origin}/${encodedPath}`;
  const cloneUrl = `${repoUrl}.git`;
  return {
    kind: 'git',
    normalizedUrl: repoUrl,
    repoUrl,
    cloneUrl,
    branch: branchOverride ?? parsedBranch,
    fallbackName: repoName,
  };
}

/**
 * Conservatively extracts a Git repository URL from `manifest.homePage` for
 * locally imported extensions so they can automatically check/pull updates
 * without misclassifying arbitrary websites (Discord, Patreon, docs) as Git repos.
 */
export function extractGitRepoFromHomePage(
  rawHomePage?: string,
): { repoUrl: string; branch?: string } | null {
  if (!rawHomePage || typeof rawHomePage !== 'string') return null;
  const trimmed = rawHomePage.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const hostLower = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostLower || !hostLower.includes('.') || net.isIP(hostLower) !== 0) return null;

  const cleanPath = url.pathname.replace(/\/+$/, '');
  const looksLikeGitForge =
    cleanPath.toLowerCase().endsWith('.git') ||
    KNOWN_GIT_FORGE_HOSTS.has(hostLower) ||
    /^(?:git|gitlab|gitea|forgejo)\./i.test(hostLower);
  if (!looksLikeGitForge) return null;

  try {
    const parsed = parseExtensionInstallUrl(trimmed);
    if (parsed.kind !== 'git' || !parsed.repoUrl) return null;
    return { repoUrl: parsed.repoUrl, branch: parsed.branch };
  } catch {
    return null;
  }
}

function openProxyConnectTunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    let settled = false;
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, '');
    const proxyPort = proxyUrl.port
      ? Number(proxyUrl.port)
      : proxyUrl.protocol === 'https:'
        ? 443
        : 80;
    const authority =
      net.isIP(targetHost) === 6 ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
    const connectHeaders: Record<string, string> = {
      Host: authority,
      'User-Agent': 'TavernInAGY-ExtensionManager/1.0',
    };
    if (proxyUrl.username || proxyUrl.password) {
      const authRaw = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
      connectHeaders['Proxy-Authorization'] = `Basic ${Buffer.from(authRaw, 'utf8').toString('base64')}`;
    }

    const transport = proxyUrl.protocol === 'https:' ? https : http;
    const proxyReq = transport.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      ...(proxyUrl.protocol === 'https:' && net.isIP(proxyHost) === 0
        ? { servername: proxyHost }
        : {}),
    });

    const timer = setTimeout(() => {
      proxyReq.destroy();
      finishErr(new Error(`代理隧道连接超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    proxyReq.on('connect', (res, socket, head) => {
      // Attach an error handler immediately so a post-CONNECT RST before tls.connect attaches
      // can never emit an uncaught 'error' event and crash the MCP server process.
      socket.on('error', () => {
        // Handled downstream by the TLS/HTTPS request error listener or socket teardown.
      });
      if (settled) {
        socket.destroy();
        return;
      }
      clearTimeout(timer);
      const code = res.statusCode ?? 0;
      if (code < 200 || code >= 300) {
        socket.destroy();
        settled = true;
        reject(new Error(`代理服务器拒绝隧道连接 (HTTP ${code})`));
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      settled = true;
      resolve(socket);
    });

    proxyReq.on('response', (res) => {
      res.resume();
      finishErr(new Error(`代理服务器拒绝隧道连接 (HTTP ${res.statusCode ?? 0})`));
    });

    proxyReq.on('close', () => {
      if (!settled) {
        finishErr(new Error('代理隧道连接在握手完成前意外关闭'));
      }
    });

    proxyReq.on('error', (err) => {
      finishErr(new Error(`代理连接失败: ${err instanceof Error ? err.message : String(err)}`));
    });
    proxyReq.end();
  });
}

const defaultHttpsRequestOnce: SingleHopHttpsRequestFn = (url, opts) =>
  new Promise<SingleHopHttpResponse>((resolve, reject) => {
    let settled = false;
    let activeReq: http.ClientRequest | null = null;
    let activeTunnelSocket: net.Socket | null = null;
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeTunnelSocket && !activeTunnelSocket.destroyed) {
        activeTunnelSocket.destroy();
      }
      reject(err);
    };
    const hostUnbracketed =
      url.hostname.startsWith('[') && url.hostname.endsWith(']')
        ? url.hostname.slice(1, -1)
        : url.hostname.replace(/\.+$/, '');
    const targetPort = url.port ? Number(url.port) : 443;
    const proxyUrl = resolveOutboundHttpsProxyUrl(url);
    const pins =
      opts.pinnedAddresses && opts.pinnedAddresses.length > 0
        ? opts.pinnedAddresses
        : opts.pinnedAddress
          ? [
              {
                address: opts.pinnedAddress,
                family: opts.pinnedFamily ?? (net.isIP(opts.pinnedAddress) || 4),
              },
            ]
          : [];

    const timer = setTimeout(() => {
      activeReq?.destroy();
      if (activeTunnelSocket && !activeTunnelSocket.destroyed) {
        activeTunnelSocket.destroy();
      }
      finishErr(new Error(`扩展下载请求超时 (${Math.round(opts.timeoutMs / 1000)}s)`));
    }, opts.timeoutMs);

    const startHttpsRequest = (tunnelSocket?: net.Socket) => {
      if (settled) {
        tunnelSocket?.destroy();
        return;
      }
      const reqOptions: https.RequestOptions = {
        protocol: url.protocol,
        hostname: hostUnbracketed,
        port: targetPort,
        path: `${url.pathname}${url.search}`,
        method: opts.method,
        headers: opts.headers,
        servername: net.isIP(hostUnbracketed) === 0 ? hostUnbracketed : undefined,
        ...(tunnelSocket
          ? {
              agent: false,
              createConnection: () => {
                const tlsSocket = tls.connect({
                  socket: tunnelSocket,
                  servername: net.isIP(hostUnbracketed) === 0 ? hostUnbracketed : undefined,
                });
                tunnelSocket.on('error', (err) => {
                  if (!tlsSocket.destroyed) tlsSocket.destroy(err);
                  finishErr(err instanceof Error ? err : new Error(String(err)));
                });
                tlsSocket.on('error', (err) => {
                  finishErr(err instanceof Error ? err : new Error(String(err)));
                });
                return tlsSocket;
              },
            }
          : pins.length > 0
            ? {
                lookup: (_host, lookupOpts, cb) => {
                  const reqFamily =
                    typeof lookupOpts === 'number'
                      ? lookupOpts
                      : typeof lookupOpts === 'object' && lookupOpts !== null && 'family' in lookupOpts
                        ? Number(lookupOpts.family) || 0
                        : 0;
                  const filtered =
                    reqFamily === 4 || reqFamily === 6
                      ? pins.filter((p) => p.family === reqFamily)
                      : pins;
                  const effectivePins = filtered.length > 0 ? filtered : pins;
                  if (
                    typeof lookupOpts === 'object' &&
                    lookupOpts !== null &&
                    'all' in lookupOpts &&
                    lookupOpts.all
                  ) {
                    cb(null, effectivePins);
                  } else {
                    cb(null, effectivePins[0].address, effectivePins[0].family);
                  }
                },
              }
            : {}),
      };

      const req = https.request(reqOptions, (res) => {
        const statusCode = res.statusCode ?? 0;
        if (opts.method === 'HEAD' || (statusCode >= 300 && statusCode < 400)) {
          res.resume();
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ statusCode, headers: res.headers, body: Buffer.alloc(0) });
          }
          return;
        }
        const contentLenHeader = res.headers['content-length'];
        const declaredLen =
          typeof contentLenHeader === 'string' ? Number(contentLenHeader) : NaN;
        if (Number.isFinite(declaredLen) && declaredLen > opts.maxBytes) {
          res.destroy();
          finishErr(
            new Error(
              `远程扩展文件体积超过 ${Math.round(opts.maxBytes / (1024 * 1024))} MB 安全上限`,
            ),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > opts.maxBytes) {
            req.destroy();
            res.destroy();
            finishErr(
              new Error(
                `远程扩展文件下载体积超过 ${Math.round(opts.maxBytes / (1024 * 1024))} MB 安全上限`,
              ),
            );
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks, total),
          });
        });
        res.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
      });

      activeReq = req;
      req.on('close', () => clearTimeout(timer));
      req.on('error', (err) => {
        finishErr(err instanceof Error ? err : new Error(String(err)));
      });
      req.end();
    };

    if (proxyUrl) {
      openProxyConnectTunnel(proxyUrl, hostUnbracketed, targetPort, opts.timeoutMs)
        .then((socket) => {
          activeTunnelSocket = socket;
          startHttpsRequest(socket);
        })
        .catch((err) => {
          finishErr(err instanceof Error ? err : new Error(String(err)));
        });
    } else {
      startHttpsRequest();
    }
  });

async function fetchSafeHttps(
  initialUrl: string,
  opts: {
    method?: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<SingleHopHttpResponse & { finalUrl: string }> {
  const method = opts.method ?? 'GET';
  const requestFn = opts.httpsRequestOnce ?? defaultHttpsRequestOnce;
  const deadline = Date.now() + opts.timeoutMs;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= EXT_MAX_REDIRECTS; hop += 1) {
    const remainingMs = Math.max(1_000, deadline - Date.now());
    const safe = await assertSafeRemoteExtensionUrl(currentUrl, {
      dnsLookup: opts.dnsLookup,
      allowProxyBypassDns: !opts.dnsLookup && !opts.httpsRequestOnce,
    });
    const pinnedAddresses = safe.addresses.map((address) => ({
      address,
      family: net.isIP(address) || 4,
    }));
    const pinnedAddress = pinnedAddresses[0]?.address;
    const pinnedFamily = pinnedAddresses[0]?.family;
    const res = await requestFn(safe.url, {
      method,
      headers: {
        'User-Agent': 'TavernInAGY-ExtensionManager/1.0',
        Accept: '*/*',
        ...(opts.headers ?? {}),
      },
      timeoutMs: remainingMs,
      maxBytes: opts.maxBytes,
      pinnedAddress,
      pinnedFamily,
      pinnedAddresses,
    });

    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      if (hop >= EXT_MAX_REDIRECTS) {
        throw new Error(`扩展下载重定向次数超过上限 (${EXT_MAX_REDIRECTS})`);
      }
      const rawLoc = res.headers.location;
      const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
      if (!location || !location.trim()) {
        throw new Error(`扩展下载收到重定向 (${res.statusCode}) 但缺少 Location 响应头`);
      }
      currentUrl = new URL(location.trim(), safe.url).toString();
      continue;
    }

    return { ...res, finalUrl: safe.url.toString() };
  }

  throw new Error(`扩展下载重定向次数超过上限 (${EXT_MAX_REDIRECTS})`);
}

const defaultGitExec: GitExecFn = (args, opts) =>
  new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_LFS_SKIP_SMUDGE: '1',
    };
    const hasExplicitProxy = Boolean(
      env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy,
    );
    if (!hasExplicitProxy) {
      const sysProxy = readWindowsSystemProxyCached();
      if (sysProxy?.httpProxyUrl) {
        env.HTTPS_PROXY = sysProxy.httpProxyUrl;
        env.HTTP_PROXY = sysProxy.httpProxyUrl;
      }
    }
    execFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim();
          reject(new Error(detail || 'git 执行失败'));
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });

/**
 * Pure-Node ZIP extractor supporting Store (0) and Deflate (8) with strict
 * path-traversal protection, 50 MB total uncompressed limit, and 1200 file limit.
 */
export function extractZipBufferSafe(
  zipBuf: Buffer,
  limits?: { maxTotalBytes?: number; maxFiles?: number },
): Array<{ relPath: string; data: Buffer }> {
  const MAX_TOTAL_BYTES = limits?.maxTotalBytes ?? EXT_MAX_ARCHIVE_BYTES;
  const MAX_FILES = limits?.maxFiles ?? EXT_MAX_ARCHIVE_FILES;
  const maxMbLabel = Math.round(MAX_TOTAL_BYTES / (1024 * 1024));

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效的 ZIP 扩展压缩包（未找到目录尾）');
  }
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > zipBuf.length) {
    throw new Error('ZIP 目录索引越界');
  }

  const entries: Array<{ relPath: string; data: Buffer }> = [];
  let cursor = cdOffset;
  let totalBytes = 0;
  while (cursor < cdOffset + cdSize) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) break;
    const compression = zipBuf.readUInt16LE(cursor + 10);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const rawName = zipBuf
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/')) continue;
    const parts = rawName.split('/').filter(Boolean);
    if (
      parts.length === 0 ||
      rawName.startsWith('/') ||
      /^[A-Za-z]:/.test(rawName) ||
      parts.some(
        (p) =>
          p === '.' ||
          p === '..' ||
          /^[A-Za-z]:/.test(p) ||
          p === '__MACOSX' ||
          p === '.git' ||
          p === 'node_modules' ||
          p === '.tavern-source.json',
      )
    ) {
      continue;
    }
    if (entries.length >= MAX_FILES) {
      throw new Error(`ZIP 扩展包文件数量超过上限 (${MAX_FILES})`);
    }
    if (
      compSize === 0xffffffff ||
      uncompSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error(`暂不支持 ZIP64 扩展条目: ${rawName}`);
    }
    if (uncompSize > MAX_TOTAL_BYTES || totalBytes + uncompSize > MAX_TOTAL_BYTES) {
      throw new Error(`ZIP 扩展包解压体积超过 ${maxMbLabel} MB 安全上限`);
    }
    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error(`ZIP 条目损坏: ${rawName}`);
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart > zipBuf.length || dataStart + compSize > zipBuf.length) {
      throw new Error(`ZIP 条目数据区越界: ${rawName}`);
    }
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (compression === 0) {
      data = Buffer.from(compSlice);
    } else if (compression === 8) {
      data = zlib.inflateRawSync(compSlice, {
        maxOutputLength: MAX_TOTAL_BYTES - totalBytes + 1,
      });
    } else {
      throw new Error(`暂不支持的 ZIP 压缩算法 (${compression}): ${rawName}`);
    }
    totalBytes += data.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(`ZIP 扩展包解压体积超过 ${maxMbLabel} MB 安全上限`);
    }
    entries.push({ relPath: parts.join('/'), data });
  }
  return entries;
}

export function scopeExtensionArchiveEntries(
  rawEntries: Array<{ relPath: string; data: Buffer }>,
): Array<{ relPath: string; data: Buffer }> {
  if (rawEntries.length === 0) {
    throw new Error('扩展包中未发现可安装的扩展文件');
  }
  const manifestCandidates = rawEntries
    .filter((e) => e.relPath === 'manifest.json' || e.relPath.endsWith('/manifest.json'))
    .sort((a, b) => a.relPath.split('/').length - b.relPath.split('/').length);

  let rootPrefix = '';
  if (manifestCandidates.length > 0) {
    const mRel = manifestCandidates[0].relPath;
    rootPrefix = mRel === 'manifest.json' ? '' : mRel.slice(0, mRel.length - 'manifest.json'.length);
  } else {
    const firstSegs = new Set(rawEntries.map((e) => e.relPath.split('/')[0]));
    if (firstSegs.size === 1 && rawEntries.every((e) => e.relPath.includes('/'))) {
      rootPrefix = `${[...firstSegs][0]}/`;
    }
  }

  const scoped: Array<{ relPath: string; data: Buffer }> = [];
  for (const e of rawEntries) {
    if (rootPrefix && !e.relPath.startsWith(rootPrefix)) continue;
    const stripped = rootPrefix ? e.relPath.slice(rootPrefix.length) : e.relPath;
    if (!stripped || stripped === '.tavern-source.json' || stripped.endsWith('/.tavern-source.json')) {
      continue;
    }
    scoped.push({ relPath: stripped, data: e.data });
  }
  if (scoped.length === 0) {
    throw new Error('扩展包根目录中未发现有效文件');
  }
  return scoped;
}

function collectClonedDirectoryFiles(rootDir: string): Array<{ relPath: string; data: Buffer }> {
  const out: Array<{ relPath: string; data: Buffer }> = [];
  let totalBytes = 0;

  const walk = (absDir: string, relPrefix: string) => {
    const entries = fs.readdirSync(absDir).sort();
    for (const name of entries) {
      if (
        !name ||
        name === '.' ||
        name === '..' ||
        name === '.git' ||
        name === '__MACOSX' ||
        name === 'node_modules' ||
        name === '.tavern-source.json'
      ) {
        continue;
      }
      const absPath = path.join(absDir, name);
      const st = fs.lstatSync(absPath);
      if (st.isSymbolicLink()) {
        continue;
      }
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (st.isDirectory()) {
        walk(absPath, relPath);
      } else if (st.isFile()) {
        if (out.length >= EXT_MAX_ARCHIVE_FILES) {
          throw new Error(`扩展仓库文件数量超过上限 (${EXT_MAX_ARCHIVE_FILES})`);
        }
        if (st.size > EXT_MAX_ARCHIVE_BYTES || totalBytes + st.size > EXT_MAX_ARCHIVE_BYTES) {
          throw new Error('扩展仓库文件总大小超过 50 MB 安全上限');
        }
        const data = fs.readFileSync(absPath);
        totalBytes += data.byteLength;
        if (totalBytes > EXT_MAX_ARCHIVE_BYTES) {
          throw new Error('扩展仓库文件总大小超过 50 MB 安全上限');
        }
        out.push({ relPath, data });
      }
    }
  };

  walk(rootDir, '');
  return scopeExtensionArchiveEntries(out);
}

async function queryGitHubCommitSha(
  owner: string,
  repo: string,
  ref: string | undefined,
  opts: {
    timeoutMs: number;
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<{ commitSha?: string; defaultBranch?: string }> {
  let defaultBranch: string | undefined;
  let effectiveRef = ref;

  if (!effectiveRef) {
    try {
      const repoApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const repoRes = await fetchSafeHttps(repoApiUrl, {
        headers: { Accept: 'application/vnd.github+json' },
        timeoutMs: opts.timeoutMs,
        maxBytes: EXT_MANIFEST_MAX_BYTES,
        dnsLookup: opts.dnsLookup,
        httpsRequestOnce: opts.httpsRequestOnce,
      });
      if (repoRes.statusCode >= 200 && repoRes.statusCode < 300) {
        const parsed = JSON.parse(repoRes.body.toString('utf8')) as { default_branch?: unknown };
        if (typeof parsed.default_branch === 'string' && parsed.default_branch.trim()) {
          defaultBranch = sanitizeGitBranchRef(parsed.default_branch);
          effectiveRef = defaultBranch;
        }
      }
    } catch {
      // Best-effort metadata lookup; codeload HEAD works even if API rate-limits
    }
  }

  try {
    const commitRef = effectiveRef ? encodeRefForUrlPath(effectiveRef) : 'HEAD';
    const commitApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${commitRef}`;
    const commitRes = await fetchSafeHttps(commitApiUrl, {
      headers: { Accept: 'application/vnd.github+json' },
      timeoutMs: opts.timeoutMs,
      maxBytes: EXT_MANIFEST_MAX_BYTES,
      dnsLookup: opts.dnsLookup,
      httpsRequestOnce: opts.httpsRequestOnce,
    });
    if (commitRes.statusCode >= 200 && commitRes.statusCode < 300) {
      const parsed = JSON.parse(commitRes.body.toString('utf8')) as { sha?: unknown };
      if (typeof parsed.sha === 'string' && /^[0-9a-f]{40}$/i.test(parsed.sha.trim())) {
        return { commitSha: parsed.sha.trim().toLowerCase(), defaultBranch };
      }
    }
  } catch {
    // Optional SHA lookup
  }

  return { defaultBranch };
}

async function fetchGitHubRemoteManifestVersion(
  owner: string,
  repo: string,
  refsToTry: string[],
  opts: {
    timeoutMs: number;
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<string | undefined> {
  const seen = new Set<string>();
  for (const rawRef of refsToTry) {
    const ref = rawRef.trim();
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    const manifestUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeRefForUrlPath(ref)}/manifest.json`;
    try {
      const res = await fetchSafeHttps(manifestUrl, {
        headers: { Accept: 'application/json' },
        timeoutMs: opts.timeoutMs,
        maxBytes: EXT_MANIFEST_MAX_BYTES,
        dnsLookup: opts.dnsLookup,
        httpsRequestOnce: opts.httpsRequestOnce,
      });
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const parsed = JSON.parse(res.body.toString('utf8').replace(/^\uFEFF/, '')) as { version?: unknown };
        if (typeof parsed.version === 'string' && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // Try next candidate ref
    }
  }
  return undefined;
}

export async function downloadExtensionPayloadFromUrl(
  rawUrl: string,
  opts?: ExtensionInstallOptions,
): Promise<DownloadedExtensionPayload> {
  const parsed = parseExtensionInstallUrl(rawUrl, opts?.branch);
  const timeoutMs = opts?.downloadTimeoutMs ?? EXT_DOWNLOAD_TIMEOUT_MS;
  const maxBytes = opts?.maxDownloadBytes ?? EXT_MAX_ARCHIVE_BYTES;
  const now = new Date().toISOString();

  if (parsed.kind === 'js-url') {
    const res = await fetchSafeHttps(parsed.downloadUrl!, {
      timeoutMs,
      maxBytes,
      dnsLookup: opts?.dnsLookup,
      httpsRequestOnce: opts?.httpsRequestOnce,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`下载扩展脚本失败 (HTTP ${res.statusCode})`);
    }
    if (res.body.byteLength === 0) {
      throw new Error('下载到的扩展脚本内容为空');
    }
    const ctHeader = res.headers['content-type'];
    const ct = (Array.isArray(ctHeader) ? ctHeader[0] : ctHeader || '').toLowerCase();
    const headSample = res.body
      .subarray(0, 256)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trimStart();
    if (ct.includes('text/html') || /^<(?:!doctype\s+html|html\b)/i.test(headSample)) {
      throw new Error('下载到的内容是 HTML 网页而非 JS 脚本，请检查是否误填了网页预览链接');
    }
    const urlObj = new URL(parsed.downloadUrl!);
    const rawBase = path.posix.basename(urlObj.pathname) || `${parsed.fallbackName}.js`;
    const fileName = /\.(?:js|mjs)$/i.test(rawBase) ? rawBase : `${rawBase}.js`;
    const etagHeader = res.headers.etag;
    const etag = typeof etagHeader === 'string' ? etagHeader : undefined;
    return {
      files: [{ relPath: fileName, data: res.body }],
      fallbackName: parsed.fallbackName,
      sourceMeta: {
        sourceType: 'js-url',
        downloadUrl: parsed.downloadUrl,
        etag,
        installedAt: now,
        updatedAt: now,
      },
    };
  }

  if (parsed.kind === 'zip-url') {
    const res = await fetchSafeHttps(parsed.downloadUrl!, {
      timeoutMs,
      maxBytes,
      dnsLookup: opts?.dnsLookup,
      httpsRequestOnce: opts?.httpsRequestOnce,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`下载扩展压缩包失败 (HTTP ${res.statusCode})`);
    }
    if (res.body.byteLength === 0) {
      throw new Error('下载到的扩展压缩包为空');
    }
    const rawEntries = extractZipBufferSafe(res.body, {
      maxTotalBytes: maxBytes,
      maxFiles: EXT_MAX_ARCHIVE_FILES,
    });
    const files = scopeExtensionArchiveEntries(rawEntries);
    const etagHeader = res.headers.etag;
    const etag = typeof etagHeader === 'string' ? etagHeader : undefined;
    return {
      files,
      fallbackName: parsed.fallbackName,
      sourceMeta: {
        sourceType: 'zip-url',
        downloadUrl: parsed.downloadUrl,
        etag,
        installedAt: now,
        updatedAt: now,
      },
    };
  }

  // Git repository download: validate SSRF on target host first
  await assertSafeRemoteExtensionUrl(parsed.cloneUrl!, {
    dnsLookup: opts?.dnsLookup,
    allowProxyBypassDns: !opts?.dnsLookup && !opts?.httpsRequestOnce,
  });
  const gitExec = opts?.gitExec ?? defaultGitExec;

  // Attempt 1: shallow `git clone --depth=1` (with HTTP redirects & LFS smudge disabled to enforce SSRF checks)
  const runShallowCloneOnce = async (targetCloneUrl: string, targetDir: string) => {
    const cloneArgs = [
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'http.followRedirects=false',
      '-c',
      'core.symlinks=false',
      '-c',
      'filter.lfs.smudge=',
      '-c',
      'filter.lfs.process=',
      '-c',
      'filter.lfs.required=false',
      'clone',
      '--depth=1',
      '--single-branch',
      ...(parsed.branch ? ['--branch', parsed.branch] : []),
      '--',
      targetCloneUrl,
      targetDir,
    ];
    await gitExec(cloneArgs, { timeoutMs });
  };

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-ext-clone-'));
  let cloneDir = path.join(tempRoot, 'repo');
  let gitCloneError: Error | null = null;
  try {
    try {
      await runShallowCloneOnce(parsed.cloneUrl!, cloneDir);
    } catch (firstCloneErr) {
      const errMsg = firstCloneErr instanceof Error ? firstCloneErr.message : String(firstCloneErr);
      if (/redirect/i.test(errMsg)) {
        const redirectedCloneUrl = await resolveSafeGitSmartHttpRedirectUrl(parsed.cloneUrl!, {
          timeoutMs: Math.min(timeoutMs, EXT_UPDATE_CHECK_TIMEOUT_MS),
          dnsLookup: opts?.dnsLookup,
          httpsRequestOnce: opts?.httpsRequestOnce,
        });
        if (redirectedCloneUrl && redirectedCloneUrl !== parsed.cloneUrl) {
          cloneDir = path.join(tempRoot, 'repo-redirected');
          await runShallowCloneOnce(redirectedCloneUrl, cloneDir);
        } else {
          throw firstCloneErr;
        }
      } else {
        throw firstCloneErr;
      }
    }

    let commitSha: string | undefined;
    try {
      const rev = await gitExec(['-C', cloneDir, 'rev-parse', 'HEAD'], { timeoutMs: 10_000 });
      const shaCandidate = rev.stdout.trim();
      if (/^[0-9a-f]{40}$/i.test(shaCandidate)) {
        commitSha = shaCandidate.toLowerCase();
      }
    } catch {
      // keep undefined if git mock or repo didn't return rev-parse
    }

    let resolvedBranch = parsed.branch;
    if (!resolvedBranch) {
      try {
        const br = await gitExec(['-C', cloneDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
          timeoutMs: 10_000,
        });
        const brName = br.stdout.trim();
        if (brName && brName !== 'HEAD') {
          resolvedBranch = sanitizeGitBranchRef(brName);
        }
      } catch {
        // optional
      }
    }

    const files = collectClonedDirectoryFiles(cloneDir);
    return {
      files,
      fallbackName: parsed.fallbackName,
      sourceMeta: {
        sourceType: 'git',
        repoUrl: parsed.repoUrl,
        branch: resolvedBranch,
        commitSha,
        installedAt: now,
        updatedAt: now,
      },
    };
  } catch (err) {
    gitCloneError = err instanceof Error ? err : new Error(String(err));
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  if (gitCloneError && /安全拦截/.test(gitCloneError.message)) {
    throw gitCloneError;
  }

  // Attempt 2: Fallback for GitHub repositories via codeload.github.com ZIP + optional GitHub API SHA
  if (parsed.github) {
    const { owner, repo } = parsed.github;
    const meta = await queryGitHubCommitSha(owner, repo, parsed.branch, {
      timeoutMs: Math.min(timeoutMs, EXT_UPDATE_CHECK_TIMEOUT_MS),
      dnsLookup: opts?.dnsLookup,
      httpsRequestOnce: opts?.httpsRequestOnce,
    });
    const effectiveBranch = parsed.branch ?? meta.defaultBranch;
    const zipRef = effectiveBranch ? encodeRefForUrlPath(effectiveBranch) : 'HEAD';
    const codeloadUrl = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zip/${zipRef}`;
    const res = await fetchSafeHttps(codeloadUrl, {
      timeoutMs,
      maxBytes,
      dnsLookup: opts?.dnsLookup,
      httpsRequestOnce: opts?.httpsRequestOnce,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(
        `GitHub 扩展下载失败 (HTTP ${res.statusCode}${gitCloneError ? `；git clone 原因: ${gitCloneError.message}` : ''})`,
      );
    }
    const rawEntries = extractZipBufferSafe(res.body, {
      maxTotalBytes: maxBytes,
      maxFiles: EXT_MAX_ARCHIVE_FILES,
    });
    const files = scopeExtensionArchiveEntries(rawEntries);
    return {
      files,
      fallbackName: parsed.fallbackName,
      sourceMeta: {
        sourceType: 'git',
        repoUrl: parsed.repoUrl,
        branch: effectiveBranch,
        commitSha: meta.commitSha,
        installedAt: now,
        updatedAt: now,
      },
    };
  }

  throw new Error(`Git 仓库克隆失败: ${gitCloneError?.message ?? '未知错误'}`);
}

export function isRemoteVersionDifferentOrNewer(currentVersion: string, remoteVersion: string): boolean {
  const curClean = String(currentVersion || '').trim().replace(/^[vV]/, '');
  const remClean = String(remoteVersion || '').trim().replace(/^[vV]/, '');
  if (!remClean || curClean === remClean) return false;

  const parseSemverParts = (v: string): { nums: number[]; pre: string } | null => {
    const [core, ...rest] = v.split('-');
    const segs = core.split('.');
    if (segs.some((s) => !/^\d+$/.test(s))) return null;
    return { nums: segs.map((s) => Number(s)), pre: rest.join('-') };
  };

  const curSem = parseSemverParts(curClean);
  const remSem = parseSemverParts(remClean);
  if (curSem && remSem) {
    const len = Math.max(curSem.nums.length, remSem.nums.length);
    for (let i = 0; i < len; i += 1) {
      const a = curSem.nums[i] ?? 0;
      const b = remSem.nums[i] ?? 0;
      if (b > a) return true;
      if (b < a) return false;
    }
    if (curSem.pre && !remSem.pre) return true;
    if (!curSem.pre && remSem.pre) return false;
    return remSem.pre !== curSem.pre;
  }

  return remClean !== curClean;
}

async function resolveSafeGitSmartHttpRedirectUrl(
  cloneUrl: string,
  opts: {
    timeoutMs: number;
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<string | undefined> {
  const probeUrl = `${cloneUrl.replace(/\/+$/, '')}/info/refs?service=git-upload-pack`;
  const res = await fetchSafeHttps(probeUrl, {
    timeoutMs: opts.timeoutMs,
    maxBytes: EXT_MANIFEST_MAX_BYTES,
    dnsLookup: opts.dnsLookup,
    httpsRequestOnce: opts.httpsRequestOnce,
  });
  const finalNoQuery = res.finalUrl.split(/[?#]/, 1)[0];
  if (finalNoQuery.endsWith('/info/refs')) {
    const resolvedRepoUrl = finalNoQuery.slice(0, -'/info/refs'.length);
    await assertSafeRemoteExtensionUrl(resolvedRepoUrl, {
      dnsLookup: opts.dnsLookup,
      allowProxyBypassDns: !opts.dnsLookup && !opts.httpsRequestOnce,
    });
    return resolvedRepoUrl;
  }
  return undefined;
}

async function fetchGenericForgeRemoteManifestVersion(
  repoUrl: string,
  refsToTry: string[],
  opts: {
    timeoutMs: number;
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<string | undefined> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(repoUrl);
  } catch {
    return undefined;
  }
  const hostLower = parsedUrl.hostname.toLowerCase().replace(/\.+$/, '');
  const baseRepo = repoUrl.replace(/\.git$/i, '').replace(/\/+$/, '');
  const seen = new Set<string>();
  for (const rawRef of refsToTry) {
    const ref = rawRef.trim();
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    const encRef = encodeRefForUrlPath(ref);
    const candidateUrls: string[] = [];
    if (hostLower.includes('gitlab')) {
      candidateUrls.push(`${baseRepo}/-/raw/${encRef}/manifest.json`);
    } else if (hostLower === 'gitee.com' || hostLower === 'www.gitee.com') {
      candidateUrls.push(`${baseRepo}/raw/${encRef}/manifest.json`);
    } else if (
      hostLower === 'codeberg.org' ||
      hostLower === 'www.codeberg.org' ||
      /^(?:git|gitea|forgejo)\./i.test(hostLower)
    ) {
      const refKind = /^[0-9a-f]{40}$/i.test(ref) ? 'commit' : 'branch';
      candidateUrls.push(`${baseRepo}/raw/${refKind}/${encRef}/manifest.json`);
    }
    for (const manifestUrl of candidateUrls) {
      try {
        const res = await fetchSafeHttps(manifestUrl, {
          headers: { Accept: 'application/json' },
          timeoutMs: opts.timeoutMs,
          maxBytes: EXT_MANIFEST_MAX_BYTES,
          dnsLookup: opts.dnsLookup,
          httpsRequestOnce: opts.httpsRequestOnce,
        });
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const parsed = JSON.parse(res.body.toString('utf8').replace(/^\uFEFF/, '')) as {
            version?: unknown;
          };
          if (typeof parsed.version === 'string' && parsed.version.trim()) {
            return parsed.version.trim();
          }
        }
      } catch {
        // try next candidate
      }
    }
  }
  return undefined;
}

async function resolveRemoteGitCommitViaLsRemote(
  cloneUrl: string,
  branch: string | undefined,
  gitExec: GitExecFn,
  timeoutMs: number,
  safetyOpts?: {
    dnsLookup?: DnsLookupAllFn;
    httpsRequestOnce?: SingleHopHttpsRequestFn;
  },
): Promise<string | undefined> {
  const refArgs = branch
    ? [`refs/heads/${branch}`, `refs/tags/${branch}`, branch]
    : ['HEAD'];
  const runOnce = (targetUrl: string) =>
    gitExec(
      [
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'http.followRedirects=false',
        'ls-remote',
        '--',
        targetUrl,
        ...refArgs,
      ],
      { timeoutMs },
    );
  let res: { stdout: string; stderr: string };
  try {
    res = await runOnce(cloneUrl);
  } catch (firstErr) {
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (/redirect/i.test(msg)) {
      const redirectedUrl = await resolveSafeGitSmartHttpRedirectUrl(cloneUrl, {
        timeoutMs,
        dnsLookup: safetyOpts?.dnsLookup,
        httpsRequestOnce: safetyOpts?.httpsRequestOnce,
      });
      if (redirectedUrl && redirectedUrl !== cloneUrl) {
        res = await runOnce(redirectedUrl);
      } else {
        throw firstErr;
      }
    } else {
      throw firstErr;
    }
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsedLines: Array<{ sha: string; ref: string }> = [];
  for (const line of lines) {
    const match = /^([0-9a-f]{40})\s+(.+)$/i.exec(line);
    if (match) {
      parsedLines.push({ sha: match[1].toLowerCase(), ref: match[2].trim() });
    }
  }
  if (parsedLines.length === 0) return undefined;
  if (branch) {
    const branchExact = parsedLines.find((r) => r.ref === `refs/heads/${branch}`);
    if (branchExact) return branchExact.sha;
    const peeledTag = parsedLines.find((r) => r.ref === `refs/tags/${branch}^{}`);
    if (peeledTag) return peeledTag.sha;
    const lightTag = parsedLines.find((r) => r.ref === `refs/tags/${branch}`);
    if (lightTag) return lightTag.sha;
  }
  const headExact = parsedLines.find((r) => r.ref === 'HEAD');
  return headExact ? headExact.sha : parsedLines[0].sha;
}

export async function checkRemoteExtensionUpdate(
  info: ManagedExtensionInfo,
  opts?: ExtensionUpdateCheckOptions,
): Promise<ManagedExtensionUpdateCheck> {
  const timeoutMs = opts?.checkTimeoutMs ?? EXT_UPDATE_CHECK_TIMEOUT_MS;
  const isDirectUrlSource =
    info.sourceType === 'zip-url' || info.sourceType === 'js-url';
  const effectiveRepoUrl = isDirectUrlSource
    ? undefined
    : info.repoUrl || extractGitRepoFromHomePage(info.homePage)?.repoUrl;
  const effectiveBranch = isDirectUrlSource
    ? undefined
    : info.branch || extractGitRepoFromHomePage(info.homePage)?.branch;

  if (effectiveRepoUrl) {
    try {
      const parsed = parseExtensionInstallUrl(effectiveRepoUrl, effectiveBranch);
      if (parsed.kind !== 'git' || !parsed.cloneUrl) {
        return {
          id: info.id,
          checkable: false,
          hasUpdate: false,
          currentVersion: info.version,
          currentCommitSha: info.commitSha,
        };
      }
      await assertSafeRemoteExtensionUrl(parsed.cloneUrl, {
        dnsLookup: opts?.dnsLookup,
        allowProxyBypassDns: !opts?.dnsLookup && !opts?.httpsRequestOnce,
      });
      const gitExec = opts?.gitExec ?? defaultGitExec;

      let remoteCommitSha: string | undefined;
      let lsRemoteErr: Error | undefined;
      try {
        remoteCommitSha = await resolveRemoteGitCommitViaLsRemote(
          parsed.cloneUrl,
          parsed.branch,
          gitExec,
          timeoutMs,
          {
            dnsLookup: opts?.dnsLookup,
            httpsRequestOnce: opts?.httpsRequestOnce,
          },
        );
      } catch (err) {
        lsRemoteErr = err instanceof Error ? err : new Error(String(err));
        if (/安全拦截/.test(lsRemoteErr.message)) {
          throw lsRemoteErr;
        }
      }

      if (!remoteCommitSha && parsed.github) {
        const meta = await queryGitHubCommitSha(
          parsed.github.owner,
          parsed.github.repo,
          parsed.branch,
          {
            timeoutMs,
            dnsLookup: opts?.dnsLookup,
            httpsRequestOnce: opts?.httpsRequestOnce,
          },
        );
        remoteCommitSha = meta.commitSha;
      }

      let remoteVersion: string | undefined;
      const needRemoteManifest =
        !info.commitSha ||
        !remoteCommitSha ||
        (Boolean(info.commitSha) &&
          Boolean(remoteCommitSha) &&
          info.commitSha!.toLowerCase() !== remoteCommitSha!.toLowerCase());

      if (needRemoteManifest) {
        const candidateRefs = [
          ...(remoteCommitSha ? [remoteCommitSha] : []),
          ...(parsed.branch ? [parsed.branch] : ['HEAD', 'main', 'master']),
        ];
        if (parsed.github) {
          remoteVersion = await fetchGitHubRemoteManifestVersion(
            parsed.github.owner,
            parsed.github.repo,
            candidateRefs,
            {
              timeoutMs,
              dnsLookup: opts?.dnsLookup,
              httpsRequestOnce: opts?.httpsRequestOnce,
            },
          );
        } else if (parsed.repoUrl) {
          remoteVersion = await fetchGenericForgeRemoteManifestVersion(
            parsed.repoUrl,
            candidateRefs,
            {
              timeoutMs,
              dnsLookup: opts?.dnsLookup,
              httpsRequestOnce: opts?.httpsRequestOnce,
            },
          );
        }
      }

      if (!remoteCommitSha && !remoteVersion) {
        return {
          id: info.id,
          checkable: true,
          hasUpdate: false,
          currentVersion: info.version,
          currentCommitSha: info.commitSha,
          repoUrl: parsed.repoUrl,
          branch: parsed.branch,
          error: lsRemoteErr?.message ?? '无法获取远端仓库提交或 manifest.json 版本信息',
        };
      }

      let hasUpdate = false;
      if (info.commitSha && remoteCommitSha) {
        hasUpdate = info.commitSha.toLowerCase() !== remoteCommitSha.toLowerCase();
      } else if (remoteVersion) {
        hasUpdate = isRemoteVersionDifferentOrNewer(info.version, remoteVersion);
      } else if (!info.commitSha && remoteCommitSha) {
        // Untracked local extension with homePage where remote manifest.json could not be read:
        // mark syncable rather than falsely reporting "up-to-date" without comparing version or SHA.
        hasUpdate = true;
      }

      return {
        id: info.id,
        checkable: true,
        hasUpdate,
        currentVersion: info.version,
        remoteVersion,
        currentCommitSha: info.commitSha,
        remoteCommitSha,
        repoUrl: parsed.repoUrl,
        branch: parsed.branch,
      };
    } catch (err) {
      return {
        id: info.id,
        checkable: true,
        hasUpdate: false,
        currentVersion: info.version,
        currentCommitSha: info.commitSha,
        repoUrl: effectiveRepoUrl,
        branch: effectiveBranch,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (info.downloadUrl) {
    const localEtag = opts?.sourceMeta?.etag;
    if (!localEtag) {
      return {
        id: info.id,
        checkable: false,
        hasUpdate: false,
        currentVersion: info.version,
      };
    }
    try {
      const headRes = await fetchSafeHttps(info.downloadUrl, {
        method: 'HEAD',
        timeoutMs,
        maxBytes: 1024,
        dnsLookup: opts?.dnsLookup,
        httpsRequestOnce: opts?.httpsRequestOnce,
      });
      const remoteEtag =
        typeof headRes.headers.etag === 'string' ? headRes.headers.etag.trim() : '';
      if (!remoteEtag) {
        return {
          id: info.id,
          checkable: false,
          hasUpdate: false,
          currentVersion: info.version,
        };
      }
      return {
        id: info.id,
        checkable: true,
        hasUpdate: remoteEtag !== localEtag,
        currentVersion: info.version,
      };
    } catch (err) {
      return {
        id: info.id,
        checkable: true,
        hasUpdate: false,
        currentVersion: info.version,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    id: info.id,
    checkable: false,
    hasUpdate: false,
    currentVersion: info.version,
    currentCommitSha: info.commitSha,
  };
}
