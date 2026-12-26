import { describe, expect, it } from 'vitest';
import {
  buildDownloadAsset,
  compareVersions,
  extractAtomReleaseNotes,
  extractAtomReleaseTags,
  githubRepository,
  isAllowedDownloadUrl,
  isPackageVersion,
  isSafeSemverTag,
  normalizeReleaseTag,
  normalizeUpdateChannel,
  parseAssetDigest,
  parseChecksumFile,
  parseLatestReleaseLocation,
  parseSemVer,
  pickHighestSemverTag,
  selectRelease,
  updateAssetName,
  type GithubRepository,
} from '../src/core/update-check.js';

const repo: GithubRepository = { owner: 'o', repo: 'r' };
const HEX = 'a'.repeat(64);

describe('update-check: SemVer', () => {
  it('parses core, prerelease and build metadata', () => {
    expect(parseSemVer('1.0.0')).toMatchObject({ major: 1, minor: 0, patch: 0, prerelease: [], build: null });
    expect(parseSemVer('v1.2.3-beta.2+build.5')).toMatchObject({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '2'],
      build: 'build.5',
    });
    expect(parseSemVer('0.14.2')).not.toBeNull();
  });

  it('rejects invalid input and leading zeros', () => {
    expect(parseSemVer('01.0.0')).toBeNull();
    expect(parseSemVer('1.0')).toBeNull();
    expect(parseSemVer('1.0.0-01')).toBeNull();
    expect(parseSemVer('1.0.0-beta.02')).toBeNull();
    expect(parseSemVer('not-a-version')).toBeNull();
    expect(parseSemVer('')).toBeNull();
    expect(parseSemVer(null)).toBeNull();
    expect(parseSemVer(123)).toBeNull();
  });

  it('orders prereleases below stable releases and compares identifiers numerically', () => {
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1);
    expect(compareVersions('1.0.0-beta.10', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBe(1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-beta')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersions('0.11.3', '0.11.4-beta.2')).toBe(-1);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('bad', '1.0.0')).toBeNull();
  });

  it('ignores build metadata and rejects invalid comparisons', () => {
    expect(compareVersions('1.0.0+build.1', '1.0.0+build.2')).toBe(0);
    expect(compareVersions('1.0.01', '1.0.0')).toBeNull();
    expect(compareVersions('1.0.0', null)).toBeNull();
  });
});

describe('update-check: channel and package version', () => {
  it('normalizes channels', () => {
    expect(normalizeUpdateChannel('beta')).toBe('beta');
    expect(normalizeUpdateChannel('stable')).toBe('stable');
    expect(normalizeUpdateChannel('BETA')).toBe('stable');
    expect(normalizeUpdateChannel(undefined)).toBe('stable');
    expect(normalizeUpdateChannel('')).toBe('stable');
  });

  it('recognizes package versions', () => {
    expect(isPackageVersion('0.14.2')).toBe(true);
    expect(isPackageVersion('0.14.2-beta.1')).toBe(true);
    expect(isPackageVersion('v0.14.2')).toBe(false);
    expect(isPackageVersion('0.14.2+build.1')).toBe(false);
    expect(isPackageVersion('01.2.3')).toBe(false);
    expect(isPackageVersion('')).toBe(false);
    expect(isPackageVersion('abc')).toBe(false);
    expect(isSafeSemverTag('0.14.2')).toBe(true);
    expect(isSafeSemverTag('v0.14.2')).toBe(false);
    expect(isSafeSemverTag('0.14.2-beta.1')).toBe(true);
  });
});

describe('update-check: github repository guard', () => {
  it('accepts strict https github repository URLs', () => {
    expect(githubRepository('https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY')).toEqual({
      owner: 'FACK-ANTHROPEEC',
      repo: 'Tavern-In-AGY',
    });
    expect(githubRepository('https://github.com/owner/repo/')).toEqual({ owner: 'owner', repo: 'repo' });
    expect(githubRepository('https://github.com/owner/repo.git')).toEqual({ owner: 'owner', repo: 'repo' });
  });

  it('rejects other hosts, credentials, ports, queries, fragments and malformed paths', () => {
    expect(githubRepository('http://github.com/o/r')).toBeNull();
    expect(githubRepository('https://gitlab.com/o/r')).toBeNull();
    expect(githubRepository('https://user:pass@github.com/o/r')).toBeNull();
    expect(githubRepository('https://github.com:8443/o/r')).toBeNull();
    expect(githubRepository('https://github.com/o/r?ref=main')).toBeNull();
    expect(githubRepository('https://github.com/o/r#readme')).toBeNull();
    expect(githubRepository('https://github.com/o')).toBeNull();
    expect(githubRepository('https://github.com/o/r/extra')).toBeNull();
    expect(githubRepository('https://github.com/../etc')).toBeNull();
    expect(githubRepository('')).toBeNull();
    expect(githubRepository(null)).toBeNull();
  });
});

describe('update-check: URL guards', () => {
  it('allows github release paths and githubusercontent asset storage', () => {
    expect(
      isAllowedDownloadUrl(
        'https://github.com/o/r/releases/download/v1.0.0/tavern-in-agy-v1.0.0.bundle.gz',
        repo,
      ),
    ).toBe(true);
    expect(isAllowedDownloadUrl('https://release-assets.githubusercontent.com/assets/1?token=abc', repo)).toBe(true);
    expect(isAllowedDownloadUrl('https://objects.githubusercontent.com/x?y=1', repo)).toBe(true);
  });

  it('rejects foreign hosts, credentials, ports, queries on github.com and other repos', () => {
    expect(isAllowedDownloadUrl('http://github.com/o/r/releases/download/v1.0.0/x', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com.evil.com/o/r/releases/download/v1.0.0/x', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://evilgithubusercontent.com/assets/1', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://user@github.com/o/r/releases/download/v1/x', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com:444/o/r/releases/download/v1/x', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com/other/repo/releases/download/v1/x', repo)).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com/o/r/releases/download/v1/x?y=1', repo)).toBe(false);
    expect(isAllowedDownloadUrl('not a url', repo)).toBe(false);
  });
});

describe('update-check: release selection', () => {
  const release = (tag: string, extra: Record<string, unknown> = {}) => ({
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: `notes ${tag}`,
    assets: [],
    ...extra,
  });

  it('selects stable releases and rejects draft / prerelease payloads', () => {
    const stable = selectRelease(release('v0.15.0'), 'stable');
    expect(stable.kind).toBe('release');
    if (stable.kind === 'release') {
      expect(stable.candidate.version).toBe('0.15.0');
      expect(stable.candidate.prerelease).toBe(false);
    }
    expect(selectRelease(release('v0.15.0', { prerelease: true }), 'stable')).toEqual({ kind: 'unsupported' });
    expect(selectRelease(release('v0.15.0-beta.1', { prerelease: true }), 'stable')).toEqual({ kind: 'unsupported' });
    expect(selectRelease(release('v0.15.0', { draft: true }), 'stable')).toEqual({ kind: 'unsupported' });
    expect(selectRelease(release('nightly'), 'stable')).toEqual({ kind: 'unsupported' });
  });

  it('picks the highest SemVer on beta and skips drafts', () => {
    const selected = selectRelease(
      [
        release('v0.16.0-beta.1', { prerelease: true }),
        release('v9.0.0', { draft: true }),
        release('v0.14.2'),
        release('v0.15.0-beta.2', { prerelease: true }),
        release('not-semver'),
      ],
      'beta',
    );
    expect(selected.kind).toBe('release');
    if (selected.kind === 'release') {
      expect(selected.candidate.tag).toBe('v0.16.0-beta.1');
      expect(selected.candidate.version).toBe('0.16.0-beta.1');
      expect(selected.candidate.prerelease).toBe(true);
    }
    expect(selectRelease([release('v9.0.0', { draft: true })], 'beta')).toEqual({ kind: 'none' });
    expect(selectRelease([], 'beta')).toEqual({ kind: 'none' });
    expect(selectRelease(release('v0.15.0'), 'beta')).toEqual({ kind: 'none' });
  });
});

describe('update-check: assets and checksums', () => {
  it('parses digests and checksum files', () => {
    expect(parseAssetDigest(`sha256:${HEX}`)).toBe(HEX);
    expect(parseAssetDigest(`sha256:${HEX.toUpperCase()}`)).toBe(HEX);
    expect(parseAssetDigest('sha256:short')).toBeUndefined();
    expect(parseAssetDigest('md5:abc')).toBeUndefined();
    expect(parseAssetDigest(undefined)).toBeUndefined();
    expect(parseChecksumFile(`${HEX}  tavern-in-agy-v0.15.0.bundle.gz\n`, 'tavern-in-agy-v0.15.0.bundle.gz')).toBe(HEX);
    expect(parseChecksumFile(`*${HEX}  other-file.bundle.gz`, 'tavern-in-agy-v0.15.0.bundle.gz')).toBeUndefined();
    expect(parseChecksumFile('not-a-checksum', 'tavern-in-agy-v0.15.0.bundle.gz')).toBeUndefined();
  });

  it('builds the expected asset from uploaded bundles and checksums', () => {
    const name = updateAssetName('0.15.0');
    expect(name).toBe('tavern-in-agy-v0.15.0.bundle.gz');
    const full = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', [
      { name, state: 'uploaded', digest: `sha256:${HEX}` },
      { name: `${name}.sha256`, state: 'uploaded' },
    ]);
    expect(full.canInstall).toBe(true);
    expect(full.asset).toEqual({
      name,
      url: 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz',
      sha256: HEX,
      checksumUrl: 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz.sha256',
    });

    const checksumOnly = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', [
      { name, state: 'uploaded' },
      { name: `${name}.sha256`, state: 'uploaded' },
    ]);
    expect(checksumOnly.canInstall).toBe(true);
    expect(checksumOnly.asset?.sha256).toBeUndefined();
    expect(checksumOnly.asset?.checksumUrl).toContain('.bundle.gz.sha256');

    const digestOnly = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', [
      { name, state: 'uploaded', digest: `sha256:${HEX}` },
    ]);
    expect(digestOnly.canInstall).toBe(true);
    expect(digestOnly.asset?.checksumUrl).toBeUndefined();

    const notUploaded = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', [
      { name, state: 'starter', digest: `sha256:${HEX}` },
    ]);
    expect(notUploaded.canInstall).toBe(false);
    expect(notUploaded.asset).toBeUndefined();

    const missing = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', []);
    expect(missing.canInstall).toBe(false);
    expect(missing.asset).toBeUndefined();

    const badDigest = buildDownloadAsset(repo, 'v0.15.0', '0.15.0', [
      { name, state: 'uploaded', digest: 'sha256:nope' },
    ]);
    expect(badDigest.canInstall).toBe(false);
    expect(badDigest.asset?.sha256).toBeUndefined();
  });
});

describe('update-check: fallback location and atom parsing', () => {
  const latestUrl = 'https://github.com/o/r/releases/latest';

  it('accepts only safe github tag redirects and recognizes no-release', () => {
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases/tag/v1.2.3', latestUrl, repo)).toEqual({
      kind: 'tag',
      tag: 'v1.2.3',
      version: '1.2.3',
      prerelease: false,
      releaseUrl: 'https://github.com/o/r/releases/tag/v1.2.3',
    });
    expect(parseLatestReleaseLocation('/o/r/releases/tag/v1.2.3', latestUrl, repo)).toMatchObject({
      kind: 'tag',
      version: '1.2.3',
    });
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases', latestUrl, repo)).toEqual({
      kind: 'no-release',
    });
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases/tag/v1.2.3-beta.1', latestUrl, repo)).toEqual({
      kind: 'unsupported',
    });
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases/tag/nightly', latestUrl, repo)).toEqual({
      kind: 'unsupported',
    });
  });

  it('rejects external hosts, credentials, ports and traversal tags', () => {
    expect(parseLatestReleaseLocation('https://evil.com/o/r/releases/tag/v1.2.3', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('https://user:pass@github.com/o/r/releases/tag/v1.2.3', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('https://github.com:8443/o/r/releases/tag/v1.2.3', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases/tag/v1.2.3?x=1', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('https://github.com/other/r/releases/tag/v1.2.3', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('https://github.com/o/r/releases/tag/v1..2', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation('', latestUrl, repo)).toBeNull();
    expect(parseLatestReleaseLocation(null, latestUrl, repo)).toBeNull();
  });

  it('extracts this repository tags from atom and picks the highest SemVer', () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry><link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v0.15.0-beta.2"/></entry>
      <entry><link href="https://github.com/o/r/releases/tag/v0.15.0-beta.10"/></entry>
      <entry><link href="https://github.com/other/r/releases/tag/v9.9.9"/></entry>
      <entry><link href="https://evil.com/o/r/releases/tag/v9.9.9"/></entry>
      <entry><link href="https://github.com/o/r/releases/tag/v0.15.0-beta.1"/></entry>
      <entry><link href="https://github.com/o/r/releases.atom"/></entry>
    </feed>`;
    const tags = extractAtomReleaseTags(xml, repo);
    expect(tags).toEqual(['v0.15.0-beta.2', 'v0.15.0-beta.10', 'v0.15.0-beta.1']);
    expect(pickHighestSemverTag(tags)).toBe('v0.15.0-beta.10');
    expect(pickHighestSemverTag(['not-semver'])).toBeNull();
  });

  it('normalizes safe release tags and rejects unsafe ones', () => {
    expect(normalizeReleaseTag('v1.2.3')).toEqual({ tag: 'v1.2.3', version: '1.2.3', prerelease: false });
    expect(normalizeReleaseTag('1.2.3-beta.1')).toMatchObject({ version: '1.2.3-beta.1', prerelease: true });
    expect(normalizeReleaseTag('v1.2.3..4')).toBeNull();
    expect(normalizeReleaseTag('v1/2/3')).toBeNull();
    expect(normalizeReleaseTag('')).toBeNull();
  });

  it('extracts plain-text release notes from atom entries', () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <link href="https://github.com/other/r/releases/tag/v0.15.0"/>
        <content type="html">&lt;p&gt;Wrong repo notes&lt;/p&gt;</content>
      </entry>
      <entry>
        <link href="https://github.com/o/r/releases/tag/v0.15.0"/>
        <content type="html">&lt;h2&gt;What&#39;s Changed&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;Fix A &amp;amp; B&lt;/li&gt;&lt;li&gt;Line 1&lt;br/&gt;Line 2&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;Done.&lt;/p&gt;</content>
      </entry>
      <entry>
        <link href="https://github.com/o/r/releases/tag/v0.14.9"/>
        <content type="html"><![CDATA[<p>CDATA notes</p>]]></content>
      </entry>
      <entry>
        <link href="https://github.com/o/r/releases/tag/v0.14.8"/>
        <content type="html">No content.</content>
      </entry>
    </feed>`;
    expect(extractAtomReleaseNotes(xml, repo, 'v0.15.0')).toBe("What's Changed\n\n- Fix A & B\n\n- Line 1\nLine 2\n\nDone.");
    expect(extractAtomReleaseNotes(xml, repo, 'v0.14.9')).toBe('CDATA notes');
    expect(extractAtomReleaseNotes(xml, repo, 'v0.14.8')).toBe('');
    expect(extractAtomReleaseNotes(xml, repo, 'v9.9.9')).toBe('');

    const longXml = `<feed><entry><link href="https://github.com/o/r/releases/tag/v1.0.0"/><content type="html">${'x'.repeat(13_000)}</content></entry></feed>`;
    expect(extractAtomReleaseNotes(longXml, repo, 'v1.0.0')).toHaveLength(12_000);
  });
});
