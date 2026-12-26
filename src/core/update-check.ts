export type UpdateChannel = 'stable' | 'beta';

export type UpdateStatus =
  | 'available'
  | 'current'
  | 'no-release'
  | 'unsupported-release'
  | 'rate-limited'
  | 'unconfigured'
  | 'invalid-config'
  | 'error';

export interface UpdateAsset {
  /** tavern-in-agy-v{version}.bundle.gz */
  name: string;
  /** https://github.com/{owner}/{repo}/releases/download/{tag}/{name} */
  url: string;
  /** sha256 hex, from API digest or the .sha256 file */
  sha256?: string;
  checksumUrl?: string;
}

export interface UpdateCheckResult {
  status: UpdateStatus;
  channel: UpdateChannel;
  currentVersion: string;
  version?: string;
  prerelease?: boolean;
  releaseUrl?: string;
  /** ≤ 12000 chars */
  notes?: string;
  canInstall: boolean;
  asset?: UpdateAsset;
}

/** Stable UI-facing shape: cache hits, manual checks and background checks all return it. */
export interface UpdateSnapshot {
  status: 'available' | 'current' | 'idle';
  channel: UpdateChannel;
  currentVersion: string;
  version: string;
  prerelease: boolean;
  releaseUrl: string;
  notes: string;
  canInstall: boolean;
  dismissedVersion: string;
  checkedAtMs: number;
  cached: boolean;
  /** Status of the most recent real check (used for rate-limit / error notices). */
  checkStatus?: UpdateStatus;
}

/** Compact record persisted in update-check.json under channels[<channel>].latest. */
export interface UpdateLatestRecord {
  status: UpdateStatus;
  version?: string;
  prerelease?: boolean;
  releaseUrl?: string;
  notes?: string;
  canInstall: boolean;
  asset?: UpdateAsset;
}

export interface GithubRepository {
  owner: string;
  repo: string;
}

export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  /** Numeric identifiers stay as digit strings to avoid precision loss. */
  prerelease: string[];
  build: string | null;
}

export const PACKAGE_ID = 'tavern-in-agy';
export const MAX_RELEASE_NOTES_CHARS = 12_000;

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const STABLE_TAG_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseSemVer(input: unknown): ParsedSemVer | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > 128) return null;
  const match = SEMVER_RE.exec(input);
  if (!match) return null;
  const prereleaseRaw = match[4];
  const prerelease: string[] = [];
  if (prereleaseRaw) {
    for (const identifier of prereleaseRaw.split('.')) {
      // Leading-zero numeric prerelease identifiers are invalid SemVer.
      if (/^0\d+$/.test(identifier)) return null;
      prerelease.push(identifier);
    }
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build: match[5] ?? null,
  };
}

function compareNumericText(left: string, right: string): number {
  if (left.length !== right.length) return left.length > right.length ? 1 : -1;
  return left === right ? 0 : left > right ? 1 : -1;
}

export function compareVersions(a: unknown, b: unknown): number | null {
  const left = parseSemVer(a);
  const right = parseSemVer(b);
  if (!left || !right) return null;
  const coreOrder =
    compareNumericText(String(left.major), String(right.major)) ||
    compareNumericText(String(left.minor), String(right.minor)) ||
    compareNumericText(String(left.patch), String(right.patch));
  if (coreOrder !== 0) return coreOrder;
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const max = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < max; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) return compareNumericText(l, r);
    if (lNumeric !== rNumeric) return lNumeric ? -1 : 1;
    return l > r ? 1 : -1;
  }
  return 0;
}

/** Release bundles use the package manifest version format, which excludes build metadata. */
export function isPackageVersion(version: unknown): boolean {
  return typeof version === 'string' && /^\d/.test(version) && !version.includes('+') && parseSemVer(version) !== null;
}

export function isSafeSemverTag(tag: unknown): boolean {
  return typeof tag === 'string' && tag.length <= 64 && /^\d/.test(tag) && parseSemVer(tag) !== null;
}

export function normalizeUpdateChannel(value: unknown): UpdateChannel {
  return value === 'beta' ? 'beta' : 'stable';
}

export function githubRepository(githubUrl: unknown): GithubRepository | null {
  if (typeof githubUrl !== 'string') return null;
  const raw = githubUrl.trim();
  if (!raw || raw.includes('?') || raw.includes('#')) return null;
  try {
    const value = new URL(raw);
    const match = value.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)\/?$/);
    const repo = match?.[2].replace(/\.git$/, '');
    if (
      value.protocol === 'https:' &&
      value.hostname === 'github.com' &&
      !value.port &&
      !value.username &&
      !value.password &&
      !value.search &&
      !value.hash &&
      match &&
      repo &&
      match[1] !== '.' &&
      match[1] !== '..' &&
      repo !== '.' &&
      repo !== '..'
    ) {
      return { owner: match[1], repo };
    }
  } catch {
    // invalid URL falls through
  }
  return null;
}

export function isAssetStorageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.hash &&
      u.hostname.endsWith('.githubusercontent.com') &&
      u.hostname.length > '.githubusercontent.com'.length
    );
  } catch {
    return false;
  }
}

/** Download hosts are limited to github.com release paths and GitHub asset storage. */
export function isAllowedDownloadUrl(rawUrl: string, repo: GithubRepository): boolean {
  if (isAssetStorageUrl(rawUrl)) return true;
  try {
    const u = new URL(rawUrl);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.hostname === 'github.com' &&
      u.pathname.toLowerCase().startsWith(`/${repo.owner}/${repo.repo}/releases/download/`.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function normalizeReleaseTag(
  tag: unknown,
): { tag: string; version: string; prerelease: boolean } | null {
  if (typeof tag !== 'string') return null;
  const raw = tag.trim();
  if (!raw || raw.length > 64 || /[\\/]|\.\.|\s/.test(raw)) return null;
  const parsed = parseSemVer(raw);
  if (!parsed) return null;
  const version = raw.startsWith('v') ? raw.slice(1) : raw;
  return { tag: raw, version, prerelease: parsed.prerelease.length > 0 };
}

export interface ReleaseCandidate {
  tag: string;
  version: string;
  prerelease: boolean;
  release: Record<string, unknown>;
}

export type ReleaseSelection =
  | { kind: 'release'; candidate: ReleaseCandidate }
  | { kind: 'unsupported' }
  | { kind: 'none' };

function asReleaseObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function candidateFromRelease(release: Record<string, unknown>): ReleaseCandidate | null {
  const normalized = normalizeReleaseTag(release.tag_name);
  if (!normalized) return null;
  return {
    tag: normalized.tag,
    version: normalized.version,
    prerelease: Boolean(normalized.prerelease || release.prerelease === true),
    release,
  };
}

export function selectRelease(payload: unknown, channel: UpdateChannel): ReleaseSelection {
  if (channel === 'beta') {
    if (!Array.isArray(payload)) return { kind: 'none' };
    let best: ReleaseCandidate | null = null;
    for (const item of payload) {
      const release = asReleaseObject(item);
      if (!release || release.draft === true) continue;
      const candidate = candidateFromRelease(release);
      if (!candidate) continue;
      if (!best || (compareVersions(candidate.tag, best.tag) ?? 0) > 0) best = candidate;
    }
    return best ? { kind: 'release', candidate: best } : { kind: 'none' };
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0) return { kind: 'none' };
    let best: ReleaseCandidate | null = null;
    let sawCandidate = false;
    for (const item of payload) {
      const release = asReleaseObject(item);
      if (!release || release.draft === true) continue;
      const candidate = candidateFromRelease(release);
      if (!candidate) continue;
      sawCandidate = true;
      if (candidate.prerelease || release.prerelease === true) continue;
      if (!best || (compareVersions(candidate.tag, best.tag) ?? 0) > 0) best = candidate;
    }
    if (best) return { kind: 'release', candidate: best };
    return sawCandidate ? { kind: 'unsupported' } : { kind: 'none' };
  }
  const release = asReleaseObject(payload);
  if (!release) return { kind: 'none' };
  const candidate = candidateFromRelease(release);
  if (!candidate) return { kind: 'unsupported' };
  if (release.draft === true || release.prerelease === true || candidate.prerelease) {
    return { kind: 'unsupported' };
  }
  return { kind: 'release', candidate };
}

export function updateAssetName(version: string): string {
  return `${PACKAGE_ID}-v${version}.bundle.gz`;
}

export function releaseBaseUrl(repo: GithubRepository, tag: string): string {
  return `https://github.com/${repo.owner}/${repo.repo}/releases/download/${encodeURIComponent(tag)}/`;
}

export function releaseTagUrl(repo: GithubRepository, tag: string): string {
  return `https://github.com/${repo.owner}/${repo.repo}/releases/tag/${encodeURIComponent(tag)}`;
}

export function parseAssetDigest(digest: unknown): string | undefined {
  if (typeof digest !== 'string') return undefined;
  const match = digest.trim().match(/^sha256:([a-f0-9]{64})$/i);
  return match ? match[1].toLowerCase() : undefined;
}

export function buildDownloadAsset(
  repo: GithubRepository,
  tag: string,
  version: string,
  assetsInput: unknown,
): { asset?: UpdateAsset; canInstall: boolean } {
  const packageName = updateAssetName(version);
  const assets = Array.isArray(assetsInput) ? assetsInput : [];
  const findUploaded = (name: string): Record<string, unknown> | undefined => {
    for (const item of assets) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (entry.name === name && entry.state === 'uploaded') return entry;
    }
    return undefined;
  };
  const bundle = findUploaded(packageName);
  const checksum = findUploaded(`${packageName}.sha256`);
  if (!bundle) return { canInstall: false };
  const digest = parseAssetDigest(bundle.digest);
  const base = releaseBaseUrl(repo, tag);
  const asset: UpdateAsset = {
    name: packageName,
    url: base + encodeURIComponent(packageName),
    ...(digest ? { sha256: digest } : {}),
    ...(checksum ? { checksumUrl: base + encodeURIComponent(`${packageName}.sha256`) } : {}),
  };
  return { asset, canInstall: Boolean(digest || checksum) };
}

export function compactNotes(raw: unknown): string {
  return typeof raw === 'string' ? raw.slice(0, MAX_RELEASE_NOTES_CHARS) : '';
}

export function parseChecksumFile(text: unknown, expectedFileName: string): string | undefined {
  if (typeof text !== 'string') return undefined;
  const match = text.trim().match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)$/i);
  if (!match) return undefined;
  return match[2].trim() === expectedFileName ? match[1].toLowerCase() : undefined;
}

export type LatestLocationResult =
  | { kind: 'no-release' }
  | { kind: 'tag'; tag: string; version: string; prerelease: boolean; releaseUrl: string }
  | { kind: 'unsupported' }
  | null;

export function parseLatestReleaseLocation(
  rawLocation: unknown,
  baseUrl: string,
  repo: GithubRepository,
): LatestLocationResult {
  if (typeof rawLocation !== 'string' || !rawLocation.trim()) return null;
  let target: URL;
  try {
    target = new URL(rawLocation, baseUrl);
  } catch {
    return null;
  }
  if (
    target.protocol !== 'https:' ||
    target.hostname !== 'github.com' ||
    target.port ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    return null;
  }
  const cleanPath = target.pathname.replace(/\/+$/, '');
  const ownerLower = repo.owner.toLowerCase();
  const repoLower = repo.repo.toLowerCase();
  if (cleanPath.toLowerCase() === `/${ownerLower}/${repoLower}/releases`) return { kind: 'no-release' };
  const tagMatch = cleanPath.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/([^/]+)$/);
  if (!tagMatch || tagMatch[1].toLowerCase() !== ownerLower || tagMatch[2].toLowerCase() !== repoLower) {
    return null;
  }
  let tag: string;
  try {
    tag = decodeURIComponent(tagMatch[3]);
  } catch {
    return null;
  }
  if (!tag || /[\\/]|\.\./.test(tag)) return null;
  if (!STABLE_TAG_RE.test(tag)) return { kind: 'unsupported' };
  const parsed = parseSemVer(tag);
  if (!parsed) return { kind: 'unsupported' };
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  return { kind: 'tag', tag, version, prerelease: false, releaseUrl: releaseTagUrl(repo, tag) };
}

function stripCdata(xml: string): string {
  if (!xml.includes('<![CDATA[')) return xml;
  let out = '';
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf('<![CDATA[', pos);
    if (start < 0) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, start);
    const end = xml.indexOf(']]>', start + 9);
    if (end < 0) break;
    pos = end + 3;
  }
  return out;
}

export function extractAtomReleaseTags(xml: unknown, repo: GithubRepository): string[] {
  if (typeof xml !== 'string' || !xml) return [];
  const cleanXml = stripCdata(xml);
  const ownerLower = repo.owner.toLowerCase();
  const repoLower = repo.repo.toLowerCase();
  const tags: string[] = [];
  const linkRe = /<link\b[^<>]*>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRe.exec(cleanXml))) {
    const attrRe = /\s([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch: RegExpExecArray | null;
    let href = '';
    while ((attrMatch = attrRe.exec(linkMatch[0]))) {
      if (attrMatch[1].toLowerCase() === 'href') {
        href = attrMatch[2] ?? attrMatch[3] ?? '';
        break;
      }
    }
    if (!href || /\s/.test(href)) continue;
    let target: URL;
    try {
      target = new URL(href);
    } catch {
      continue;
    }
    if (
      target.protocol !== 'https:' ||
      target.hostname !== 'github.com' ||
      target.port ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    ) {
      continue;
    }
    const tagMatch = target.pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/([^/]+)$/);
    if (!tagMatch || tagMatch[1].toLowerCase() !== ownerLower || tagMatch[2].toLowerCase() !== repoLower) {
      continue;
    }
    let tag: string;
    try {
      tag = decodeURIComponent(tagMatch[3]);
    } catch {
      continue;
    }
    if (!tag || /[\\/]|\.\./.test(tag)) continue;
    tags.push(tag);
  }
  return tags;
}

export function pickHighestSemverTag(tags: unknown): string | null {
  if (!Array.isArray(tags)) return null;
  let best: string | null = null;
  for (const tag of tags) {
    if (typeof tag !== 'string' || !parseSemVer(tag)) continue;
    if (!best || (compareVersions(tag, best) ?? 0) > 0) best = tag;
  }
  return best;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_match, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&');
}

function atomContentToPlainText(rawContent: string): string {
  const trimmed = rawContent.trim();
  let decoded: string;
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    decoded = trimmed.slice(9, -3);
  } else {
    decoded = decodeHtmlEntities(trimmed);
  }
  const withBreaks = decoded
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|div|li|ul|ol|h[1-6]|pre|blockquote|tr|section|article)>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  const plain = decodeHtmlEntities(withBreaks)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!plain || plain === 'No content.') return '';
  return compactNotes(plain);
}

/** Extracts plain-text release notes for `tag` from a GitHub releases.atom feed (ReDoS-safe indexOf scan). */
export function extractAtomReleaseNotes(xml: unknown, repo: GithubRepository, tag: string): string {
  if (typeof xml !== 'string' || !xml || typeof tag !== 'string' || !tag) return '';
  let cursor = 0;
  while (cursor < xml.length) {
    const entryStart = xml.indexOf('<entry', cursor);
    if (entryStart < 0) break;
    const nextChar = xml[entryStart + 6];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\r' && nextChar !== '\n') {
      cursor = entryStart + 6;
      continue;
    }
    const entryEnd = xml.indexOf('</entry>', entryStart);
    if (entryEnd < 0) break;
    const entryXml = xml.slice(entryStart, entryEnd + 8);
    cursor = entryEnd + 8;
    const entryTags = extractAtomReleaseTags(entryXml, repo);
    if (!entryTags.includes(tag)) continue;
    const contentStart = entryXml.indexOf('<content');
    if (contentStart < 0) return '';
    const contentOpenEnd = entryXml.indexOf('>', contentStart);
    if (contentOpenEnd < 0) return '';
    if (entryXml[contentOpenEnd - 1] === '/') return '';
    const contentClose = entryXml.indexOf('</content>', contentOpenEnd + 1);
    if (contentClose < 0) return '';
    const inner = entryXml.slice(contentOpenEnd + 1, contentClose);
    return atomContentToPlainText(inner);
  }
  return '';
}
