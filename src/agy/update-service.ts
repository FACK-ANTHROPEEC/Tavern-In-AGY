import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDownloadAsset,
  compactNotes,
  compareVersions,
  extractAtomReleaseNotes,
  extractAtomReleaseTags,
  githubRepository,
  isAllowedDownloadUrl,
  isAssetStorageUrl,
  isPackageVersion,
  normalizeReleaseTag,
  normalizeUpdateChannel,
  parseChecksumFile,
  parseLatestReleaseLocation,
  pickHighestSemverTag,
  releaseBaseUrl,
  releaseTagUrl,
  selectRelease,
  updateAssetName,
  type GithubRepository,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateStatus,
} from '../core/update-check.js';
import {
  createUpdateFetcher,
  type FetchResponseLike,
  type UpdateFetchLike,
} from './update-runtime.js';

export interface CheckForUpdatesOptions {
  currentVersion: string;
  channel: UpdateChannel;
  project?: { githubUrl?: string };
  fetcher?: UpdateFetchLike;
  signal?: AbortSignal;
}

export const TOTAL_CHECK_TIMEOUT_MS = 18_000;
export const API_CHECK_TIMEOUT_MS = 11_000;
export const MAX_API_BYTES = 1024 * 1024;
export const MAX_CHECKSUM_BYTES = 4096;
export const MAX_ATOM_FEED_BYTES = 512 * 1024;
export const ASSET_HEAD_BUDGET_MS = 4000;
const MAX_REDIRECT_HOPS = 3;

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isTransientStatus(status: number): boolean {
  return status === 403 || status === 408 || status === 429 || status >= 500;
}

function headerValue(headers: FetchResponseLike['headers'], name: string): string {
  if (!headers) return '';
  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === 'function') {
    return (maybeGet as (key: string) => string | null | undefined).call(headers, name) || '';
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() !== lower) continue;
    return Array.isArray(value) ? String(value[0] || '') : String(value ?? '');
  }
  return '';
}

async function drainBody(res: FetchResponseLike | null | undefined): Promise<void> {
  try {
    const body = res?.body as { cancel?: () => unknown } | null | undefined;
    await Promise.resolve(body?.cancel?.());
  } catch {
    // ignore body cancel failures
  }
}

async function readTextLimited(res: FetchResponseLike, maxBytes: number): Promise<string | null> {
  const rawLen = headerValue(res.headers, 'content-length').trim();
  if (rawLen) {
    const len = Number(rawLen);
    if (!Number.isFinite(len) || len < 0 || len > maxBytes) {
      await drainBody(res);
      return null;
    }
  }
  const body = res.body as (AsyncIterable<unknown> & { cancel?: () => unknown }) | null | undefined;
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      const buf =
        typeof chunk === 'string'
          ? Buffer.from(chunk, 'utf8')
          : Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk as Uint8Array);
      size += buf.length;
      if (size > maxBytes) {
        await drainBody(res);
        return null;
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = typeof res.text === 'function' ? await res.text() : '';
  return Buffer.byteLength(text, 'utf8') <= maxBytes ? text : null;
}

function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, ms));
  if (!parent) return timeout;
  try {
    const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
    return typeof anyFn === 'function' ? anyFn([parent, timeout]) : timeout;
  } catch {
    return timeout;
  }
}

function shouldRetryAssetProbeWithGet(error: unknown): boolean {
  const e = error as {
    name?: string;
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  } | null;
  const cause = e?.cause;
  const code = cause?.code || e?.code || '';
  const message = `${e?.message || ''} ${cause?.message || ''}`;
  return (
    e?.name === 'TimeoutError' ||
    /^(?:HPE_|ERR_HTTP2_)/.test(code) ||
    ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_NOT_SUPPORTED'].includes(code) ||
    /socket hang up|请求超时|\b(?:405|501)\b|protocol error|method not allowed|not implemented|(?:HEAD|method|protocol).*(?:reject|unsupported|not supported|not allowed)/i.test(
      message,
    )
  );
}

type ProbeState = 'ok' | 'transient' | 'invalid';

async function fetchChecksumText(args: {
  checksumUrl: string;
  headers: Record<string, string>;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
  doFetch: UpdateFetchLike;
  repo: GithubRepository;
}): Promise<{ state: ProbeState; text?: string }> {
  const { checksumUrl, headers, remainingMs, parentSignal, doFetch, repo } = args;
  let url = checksumUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const budget = remainingMs();
    if (budget <= 0) return { state: 'transient' };
    let res: FetchResponseLike;
    try {
      res = await doFetch(url, {
        headers,
        signal: timeoutSignal(budget, parentSignal),
        timeoutMs: budget,
        redirect: 'manual',
      });
    } catch {
      return { state: 'transient' };
    }
    if (isRedirectStatus(res.status)) {
      const location = headerValue(res.headers, 'location');
      await drainBody(res);
      let next = '';
      try {
        next = location ? new URL(location, url).toString() : '';
      } catch {
        return { state: 'invalid' };
      }
      if (!next || !isAllowedDownloadUrl(next, repo)) return { state: 'invalid' };
      url = next;
      continue;
    }
    if (res.status >= 200 && res.status < 300 && (!res.url || isAllowedDownloadUrl(res.url, repo))) {
      const text = await readTextLimited(res, MAX_CHECKSUM_BYTES);
      return typeof text === 'string' ? { state: 'ok', text } : { state: 'invalid' };
    }
    await drainBody(res);
    return { state: isTransientStatus(res.status) ? 'transient' : 'invalid' };
  }
  return { state: 'invalid' };
}

async function probeAssetAvailable(args: {
  assetUrl: string;
  headers: Record<string, string>;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
  doFetch: UpdateFetchLike;
  repo: GithubRepository;
}): Promise<ProbeState> {
  const { assetUrl, headers, remainingMs, parentSignal, doFetch, repo } = args;
  let url = assetUrl;
  let method: 'HEAD' | 'GET' = 'HEAD';
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    let budget = remainingMs();
    if (budget <= 0) return 'transient';
    let res: FetchResponseLike | null = null;
    if (method === 'HEAD') {
      const headBudget = Math.min(ASSET_HEAD_BUDGET_MS, Math.max(1, Math.floor(budget / 2)));
      try {
        res = await doFetch(url, {
          method,
          headers,
          signal: timeoutSignal(headBudget, parentSignal),
          timeoutMs: headBudget,
          redirect: 'manual',
        });
      } catch (error) {
        if (!shouldRetryAssetProbeWithGet(error)) return 'transient';
        method = 'GET';
      }
      if (res) {
        await drainBody(res);
        if (res.url && !isAllowedDownloadUrl(res.url, repo)) return 'invalid';
        if (res.status === 405 || res.status === 501) method = 'GET';
      }
    }
    if (method === 'GET') {
      budget = remainingMs();
      if (budget <= 0) return 'transient';
      try {
        res = await doFetch(url, {
          method,
          headers: { ...headers, Range: 'bytes=0-0' },
          signal: timeoutSignal(budget, parentSignal),
          timeoutMs: budget,
          redirect: 'manual',
        });
      } catch {
        return 'transient';
      }
      await drainBody(res);
      if (res.url && !isAllowedDownloadUrl(res.url, repo)) return 'invalid';
    }
    if (!res) return 'transient';
    if (isTransientStatus(res.status)) return 'transient';
    if (isRedirectStatus(res.status)) {
      const location = headerValue(res.headers, 'location');
      let next = '';
      try {
        next = location ? new URL(location, url).toString() : '';
      } catch {
        return 'invalid';
      }
      if (!next || !isAllowedDownloadUrl(next, repo)) return 'invalid';
      if (method === 'HEAD' && isAssetStorageUrl(next)) return 'ok';
      url = next;
      continue;
    }
    if (res.status === 200 || (method === 'GET' && res.status === 206)) return 'ok';
    return 'invalid';
  }
  return 'invalid';
}

type AtomFetchResult =
  | { status: 'ok'; xml: string }
  | { status: 'not-found' }
  | { status: 'failed' };

async function fetchAtomFeedXml(args: {
  repo: GithubRepository;
  currentVersion: string;
  doFetch: UpdateFetchLike;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
}): Promise<AtomFetchResult> {
  const { repo, currentVersion, doFetch, remainingMs, parentSignal } = args;
  const atomUrl = `https://github.com/${repo.owner}/${repo.repo}/releases.atom`;
  const headers = { 'User-Agent': `tavern-in-agy/${currentVersion}` };
  const budget = remainingMs();
  if (budget <= 0) return { status: 'failed' };
  let res: FetchResponseLike;
  try {
    res = await doFetch(atomUrl, {
      headers: {
        Accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.8',
        ...headers,
      },
      signal: timeoutSignal(budget, parentSignal),
      timeoutMs: budget,
      redirect: 'error',
    });
  } catch {
    return { status: 'failed' };
  }
  if (res.redirected) {
    await drainBody(res);
    return { status: 'failed' };
  }
  if (res.url) {
    let finalUrl: URL;
    try {
      finalUrl = new URL(res.url);
    } catch {
      await drainBody(res);
      return { status: 'failed' };
    }
    if (
      finalUrl.protocol !== 'https:' ||
      finalUrl.hostname !== 'github.com' ||
      finalUrl.port ||
      finalUrl.username ||
      finalUrl.password ||
      finalUrl.search ||
      finalUrl.hash ||
      finalUrl.pathname.toLowerCase() !== `/${repo.owner}/${repo.repo}/releases.atom`.toLowerCase()
    ) {
      await drainBody(res);
      return { status: 'failed' };
    }
  }
  if (res.status === 404) {
    await drainBody(res);
    return { status: 'not-found' };
  }
  const ok = res.status >= 200 && res.status < 300;
  if (!ok || isTransientStatus(res.status)) {
    await drainBody(res);
    return { status: 'failed' };
  }
  const xml = await readTextLimited(res, MAX_ATOM_FEED_BYTES);
  return typeof xml === 'string' ? { status: 'ok', xml } : { status: 'failed' };
}

async function fetchReleaseNotesFromAtom(args: {
  repo: GithubRepository;
  tag: string;
  currentVersion: string;
  doFetch: UpdateFetchLike;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
}): Promise<string> {
  if (args.remainingMs() <= 0) return '';
  try {
    const atom = await fetchAtomFeedXml(args);
    return atom.status === 'ok' ? extractAtomReleaseNotes(atom.xml, args.repo, args.tag) : '';
  } catch {
    return '';
  }
}

async function checkForUpdatesViaWeb(args: {
  repo: GithubRepository;
  currentVersion: string;
  doFetch: UpdateFetchLike;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
}): Promise<Partial<UpdateCheckResult> | null> {
  const { repo, currentVersion, doFetch, remainingMs, parentSignal } = args;
  const latestUrl = `https://github.com/${repo.owner}/${repo.repo}/releases/latest`;
  const headers = { 'User-Agent': `tavern-in-agy/${currentVersion}` };
  const headBudget = remainingMs();
  if (headBudget <= 0) return null;
  let headRes: FetchResponseLike;
  try {
    headRes = await doFetch(latestUrl, {
      method: 'HEAD',
      headers,
      signal: timeoutSignal(headBudget, parentSignal),
      timeoutMs: headBudget,
      redirect: 'manual',
    });
  } catch {
    return null;
  }
  await drainBody(headRes);
  if (headRes.status === 404) return { status: 'no-release' };
  if (isTransientStatus(headRes.status)) return null;
  const rawTarget = isRedirectStatus(headRes.status)
    ? headerValue(headRes.headers, 'location')
    : headRes.status === 200 && headRes.url && headRes.url !== latestUrl
      ? headRes.url
      : '';
  const located = parseLatestReleaseLocation(rawTarget, latestUrl, repo);
  if (!located) return null;
  if (located.kind === 'no-release') return { status: 'no-release' };
  if (located.kind === 'unsupported') return { status: 'unsupported-release' };
  const { tag, version, releaseUrl } = located;
  const comparison = compareVersions(tag, currentVersion);
  if (comparison === null) return { status: 'unsupported-release' };
  if (comparison <= 0) {
    const notes = await fetchReleaseNotesFromAtom({ repo, tag, currentVersion, doFetch, remainingMs, parentSignal });
    return { status: 'current', version, prerelease: false, releaseUrl, notes, canInstall: false };
  }
  const packageName = updateAssetName(version);
  const base = releaseBaseUrl(repo, tag);
  const assetUrl = base + encodeURIComponent(packageName);
  const checksumUrl = base + encodeURIComponent(`${packageName}.sha256`);
  const checksumRes = await fetchChecksumText({ checksumUrl, headers, remainingMs, parentSignal, doFetch, repo });
  if (checksumRes.state === 'transient') return null;
  const digest = checksumRes.state === 'ok' ? parseChecksumFile(checksumRes.text, packageName) : undefined;
  let assetAvailable = false;
  if (digest) {
    const probe = await probeAssetAvailable({ assetUrl, headers, remainingMs, parentSignal, doFetch, repo });
    if (probe === 'transient') return null;
    assetAvailable = probe === 'ok';
  }
  const notes = await fetchReleaseNotesFromAtom({ repo, tag, currentVersion, doFetch, remainingMs, parentSignal });
  const canInstall = Boolean(isPackageVersion(version) && digest && assetAvailable);
  return {
    status: 'available',
    version,
    prerelease: false,
    releaseUrl,
    notes,
    canInstall,
    ...(canInstall ? { asset: { name: packageName, url: assetUrl, sha256: digest, checksumUrl } } : {}),
  };
}

async function checkForBetaUpdatesViaAtom(args: {
  repo: GithubRepository;
  currentVersion: string;
  doFetch: UpdateFetchLike;
  remainingMs: () => number;
  parentSignal?: AbortSignal;
}): Promise<Partial<UpdateCheckResult> | null> {
  const { repo, currentVersion, doFetch, remainingMs, parentSignal } = args;
  const headers = { 'User-Agent': `tavern-in-agy/${currentVersion}` };
  const atom = await fetchAtomFeedXml({ repo, currentVersion, doFetch, remainingMs, parentSignal });
  if (atom.status === 'not-found') return { status: 'no-release' };
  if (atom.status !== 'ok') return null;
  const xml = atom.xml;
  const tags = extractAtomReleaseTags(xml, repo);
  const bestTag = pickHighestSemverTag(tags);
  if (!bestTag) {
    return /<(?:[a-z0-9_-]+:)?feed\b/i.test(xml) ? { status: 'no-release' } : null;
  }
  const normalized = normalizeReleaseTag(bestTag);
  if (!normalized) return { status: 'unsupported-release' };
  const comparison = compareVersions(normalized.tag, currentVersion);
  if (comparison === null) return { status: 'unsupported-release' };
  const { tag, version, prerelease } = normalized;
  const releaseUrl = releaseTagUrl(repo, tag);
  const notes = extractAtomReleaseNotes(xml, repo, tag);
  if (comparison <= 0) {
    return { status: 'current', version, prerelease, releaseUrl, notes, canInstall: false };
  }
  const packageName = updateAssetName(version);
  const base = releaseBaseUrl(repo, tag);
  const assetUrl = base + encodeURIComponent(packageName);
  const checksumUrl = base + encodeURIComponent(`${packageName}.sha256`);
  let digest: string | undefined;
  let assetAvailable = false;
  if (isPackageVersion(version)) {
    const checksumRes = await fetchChecksumText({ checksumUrl, headers, remainingMs, parentSignal, doFetch, repo });
    if (checksumRes.state === 'transient') return null;
    digest = checksumRes.state === 'ok' ? parseChecksumFile(checksumRes.text, packageName) : undefined;
    if (digest) {
      const probe = await probeAssetAvailable({ assetUrl, headers, remainingMs, parentSignal, doFetch, repo });
      if (probe === 'transient') return null;
      assetAvailable = probe === 'ok';
    }
  }
  const canInstall = Boolean(isPackageVersion(version) && digest && assetAvailable);
  return {
    status: 'available',
    version,
    prerelease,
    releaseUrl,
    notes,
    canInstall,
    ...(canInstall ? { asset: { name: packageName, url: assetUrl, sha256: digest, checksumUrl } } : {}),
  };
}

export function readProjectConfig(): { githubUrl: string } | null {
  const candidates: string[] = [];
  const envRoot = (process.env.TAVERN_PLUGIN_ROOT || '').trim();
  if (envRoot) candidates.push(path.join(path.resolve(envRoot), 'project.json'));
  try {
    candidates.push(fileURLToPath(new URL('../../project.json', import.meta.url)));
    candidates.push(fileURLToPath(new URL('../../../project.json', import.meta.url)));
  } catch {
    // ignore URL resolution failure
  }
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      return { githubUrl: typeof record.githubUrl === 'string' ? record.githubUrl : '' };
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export function repoReleasesUrl(repo: GithubRepository): string {
  return `https://github.com/${repo.owner}/${repo.repo}/releases`;
}

export function readDefaultReleasesUrl(): string {
  const project = readProjectConfig();
  const repo = project && typeof project.githubUrl === 'string' ? githubRepository(project.githubUrl) : null;
  return repo ? repoReleasesUrl(repo) : '';
}

export async function checkForUpdates(opts: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
  const channel = normalizeUpdateChannel(opts.channel);
  const currentVersion = typeof opts.currentVersion === 'string' ? opts.currentVersion : '';
  const base = { channel, currentVersion, prerelease: false, canInstall: false };
  const project = opts.project ?? readProjectConfig();
  const githubUrl = project && typeof project.githubUrl === 'string' ? project.githubUrl.trim() : '';
  if (!githubUrl) return { ...base, status: 'unconfigured' as UpdateStatus };
  const repo = githubRepository(githubUrl);
  if (!repo) return { ...base, status: 'invalid-config' as UpdateStatus };
  const fallbackReleasesUrl = repoReleasesUrl(repo);
  const baseWithFallback = { ...base, releaseUrl: fallbackReleasesUrl };
  const doFetch = opts.fetcher ?? (await createUpdateFetcher());
  const deadline = Date.now() + TOTAL_CHECK_TIMEOUT_MS;
  const remainingMs = () => Math.max(0, deadline - Date.now());
  const apiUrl =
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases` +
    (channel === 'beta' ? '?per_page=10' : '/latest');
  const response = await doFetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `tavern-in-agy/${currentVersion}`,
    },
    signal: timeoutSignal(API_CHECK_TIMEOUT_MS, opts.signal),
    timeoutMs: API_CHECK_TIMEOUT_MS,
    redirect: 'error',
  });
  if (response.redirected || (response.url && response.url !== apiUrl)) {
    await drainBody(response);
    throw new Error('更新检查跳转地址无效');
  }
  if (response.status === 404) {
    await drainBody(response);
    return { ...baseWithFallback, status: 'no-release' };
  }
  if (response.status === 403 || response.status === 429) {
    await drainBody(response);
    if (remainingMs() > 0) {
      try {
        const fallback =
          channel === 'beta'
            ? await checkForBetaUpdatesViaAtom({
                repo,
                currentVersion,
                doFetch,
                remainingMs,
                parentSignal: opts.signal,
              })
            : await checkForUpdatesViaWeb({
                repo,
                currentVersion,
                doFetch,
                remainingMs,
                parentSignal: opts.signal,
              });
        if (fallback) {
          return {
            ...baseWithFallback,
            ...fallback,
            releaseUrl: fallback.releaseUrl || fallbackReleasesUrl,
          } as UpdateCheckResult;
        }
      } catch {
        // fall through to rate-limited
      }
    }
    return { ...baseWithFallback, status: 'rate-limited' };
  }
  if (response.status !== 200) {
    await drainBody(response);
    throw new Error('更新服务暂时不可用');
  }
  const content = await readTextLimited(response, MAX_API_BYTES);
  if (content === null) throw new Error('更新信息过大');
  const payload = JSON.parse(content) as unknown;
  if (channel === 'beta' && !Array.isArray(payload)) throw new Error('更新信息格式无效');
  const selection = selectRelease(payload, channel);
  if (selection.kind === 'none') return { ...baseWithFallback, status: 'no-release' };
  if (selection.kind === 'unsupported') return { ...baseWithFallback, status: 'unsupported-release' };
  const candidate = selection.candidate;
  const comparison = compareVersions(candidate.tag, currentVersion);
  if (comparison === null) return { ...baseWithFallback, status: 'unsupported-release' };
  const version = candidate.version;
  const notes = compactNotes(candidate.release.body);
  const { asset, canInstall } = buildDownloadAsset(repo, candidate.tag, version, candidate.release.assets);
  return {
    ...base,
    status: comparison > 0 ? 'available' : 'current',
    version,
    prerelease: candidate.prerelease,
    releaseUrl: releaseTagUrl(repo, candidate.tag),
    notes,
    canInstall: Boolean(isPackageVersion(version) && canInstall),
    ...(asset ? { asset } : {}),
  };
}
