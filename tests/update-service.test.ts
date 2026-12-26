import { describe, expect, it } from 'vitest';
import { checkForUpdates } from '../src/agy/update-service.js';
import type { FetchResponseLike, UpdateFetchInit, UpdateFetchLike } from '../src/agy/update-runtime.js';

const HEX = 'a'.repeat(64);
const PROJECT = { githubUrl: 'https://github.com/o/r' };

class FakeHeaders {
  private readonly map = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(init)) this.map.set(key.toLowerCase(), value);
  }
  get(name: string): string | null {
    return this.map.get(name.toLowerCase()) ?? null;
  }
}

interface FakeResponseInit {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  url?: string;
  redirected?: boolean;
}

function fakeResponse(init: FakeResponseInit = {}): FetchResponseLike {
  const status = init.status ?? 200;
  const bodyText = init.body ?? '';
  return {
    status,
    ok: status >= 200 && status < 300,
    url: init.url,
    redirected: init.redirected === true,
    headers: new FakeHeaders(init.headers ?? {}),
    body: (async function* () {
      if (bodyText) yield Buffer.from(bodyText, 'utf8');
    })(),
    text: async () => bodyText,
  };
}

function jsonResponse(value: unknown, init: FakeResponseInit = {}): FetchResponseLike {
  return fakeResponse({ ...init, body: JSON.stringify(value) });
}

interface Route {
  match: (url: string, init: UpdateFetchInit) => boolean;
  handler: (url: string, init: UpdateFetchInit) => FetchResponseLike | Promise<FetchResponseLike>;
}

function createFetcher(routes: Route[]) {
  const calls: Array<{ url: string; init: UpdateFetchInit }> = [];
  const fetcher: UpdateFetchLike = async (url, init = {}) => {
    calls.push({ url, init });
    for (const route of routes) {
      if (route.match(url, init)) return route.handler(url, init);
    }
    throw new Error(`unexpected fetch: ${init.method ?? 'GET'} ${url}`);
  };
  return { fetcher, calls };
}

function isApi(url: string): boolean {
  return url.startsWith('https://api.github.com/');
}

function releasePayload(
  version: string,
  opts: { prerelease?: boolean; digest?: string | null; checksum?: boolean; includeBundle?: boolean; notes?: string } = {},
) {
  const name = `tavern-in-agy-v${version}.bundle.gz`;
  const assets: Array<Record<string, unknown>> = [];
  if (opts.includeBundle !== false) {
    const digest = opts.digest === undefined ? HEX : opts.digest;
    assets.push({ name, state: 'uploaded', ...(digest ? { digest: `sha256:${digest}` } : {}) });
  }
  if (opts.checksum !== false) assets.push({ name: `${name}.sha256`, state: 'uploaded' });
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: opts.prerelease === true,
    body: opts.notes ?? `notes for ${version}`,
    assets,
  };
}

const CHECKSUM_OK = `${HEX}  tavern-in-agy-v0.15.0.bundle.gz\n`;
const CHECKSUM_URL_015 = 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz.sha256';
const ASSET_URL_015 = 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz';
const LATEST_URL = 'https://github.com/o/r/releases/latest';
const ATOM_URL = 'https://github.com/o/r/releases.atom';

describe('update-service: GitHub API main path', () => {
  it('returns an installable available update for stable 200', async () => {
    const release = releasePayload('0.15.0', { notes: 'Big release notes' });
    const { fetcher, calls } = createFetcher([
      { match: (url) => url === 'https://api.github.com/repos/o/r/releases/latest', handler: () => jsonResponse(release) },
    ]);
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(result).toMatchObject({
      status: 'available',
      channel: 'stable',
      currentVersion: '0.14.2',
      version: '0.15.0',
      prerelease: false,
      releaseUrl: 'https://github.com/o/r/releases/tag/v0.15.0',
      notes: 'Big release notes',
      canInstall: true,
    });
    expect(result.asset).toEqual({
      name: 'tavern-in-agy-v0.15.0.bundle.gz',
      url: ASSET_URL_015,
      sha256: HEX,
      checksumUrl: CHECKSUM_URL_015,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/repos/o/r/releases/latest');
    expect(calls[0].init.headers).toMatchObject({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'tavern-in-agy/0.14.2',
    });
    expect(calls[0].init.redirect).toBe('error');
  });

  it('truncates long notes and reports current for older releases', async () => {
    const longNotes = 'x'.repeat(13_000);
    const { fetcher } = createFetcher([
      { match: isApi, handler: () => jsonResponse(releasePayload('0.15.0', { notes: longNotes })) },
    ]);
    const available = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(available.notes).toHaveLength(12_000);

    const older = createFetcher([
      { match: isApi, handler: () => jsonResponse(releasePayload('0.14.1', { includeBundle: false, checksum: false })) },
    ]);
    const current = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: older.fetcher,
    });
    expect(current.status).toBe('current');
    expect(current.version).toBe('0.14.1');
    expect(current.canInstall).toBe(false);

    const betaInstalled = createFetcher([{ match: isApi, handler: () => jsonResponse(releasePayload('0.11.3')) }]);
    const notDowngraded = await checkForUpdates({
      currentVersion: '0.11.4-beta.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: betaInstalled.fetcher,
    });
    expect(notDowngraded.status).toBe('current');
  });

  it('maps draft / prerelease stable payloads and invalid tags to unsupported-release', async () => {
    for (const release of [
      releasePayload('0.15.0', { prerelease: true }),
      { ...releasePayload('0.15.0'), draft: true },
      releasePayload('0.15.0-beta.1', { prerelease: true }),
      releasePayload('nightly'),
    ]) {
      const { fetcher } = createFetcher([{ match: isApi, handler: () => jsonResponse(release) }]);
      const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
      expect(result.status).toBe('unsupported-release');
    }
  });

  it('handles missing assets, missing digest and missing checksum', async () => {
    const missing = createFetcher([
      {
        match: isApi,
        handler: () => jsonResponse(releasePayload('0.15.0', { includeBundle: false, checksum: false })),
      },
    ]);
    const missingResult = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: missing.fetcher,
    });
    expect(missingResult.status).toBe('available');
    expect(missingResult.canInstall).toBe(false);
    expect(missingResult.asset).toBeUndefined();

    const checksumOnly = createFetcher([
      { match: isApi, handler: () => jsonResponse(releasePayload('0.15.0', { digest: null })) },
    ]);
    const checksumResult = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: checksumOnly.fetcher,
    });
    expect(checksumResult.canInstall).toBe(true);
    expect(checksumResult.asset?.sha256).toBeUndefined();
    expect(checksumResult.asset?.checksumUrl).toBe(CHECKSUM_URL_015);
  });

  it('handles beta 200 arrays, prioritizing the highest non-draft SemVer', async () => {
    const payload = [
      { ...releasePayload('9.0.0'), draft: true },
      releasePayload('0.14.2'),
      { tag_name: 'nightly', draft: false, prerelease: false, assets: [] },
      releasePayload('0.16.0-beta.1', { prerelease: true }),
    ];
    const { fetcher, calls } = createFetcher([
      { match: (url) => url === 'https://api.github.com/repos/o/r/releases?per_page=10', handler: () => jsonResponse(payload) },
    ]);
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher });
    expect(result).toMatchObject({
      status: 'available',
      channel: 'beta',
      version: '0.16.0-beta.1',
      prerelease: true,
      canInstall: true,
    });
    expect(result.asset?.name).toBe('tavern-in-agy-v0.16.0-beta.1.bundle.gz');
    expect(calls[0].url).toBe('https://api.github.com/repos/o/r/releases?per_page=10');

    const empty = createFetcher([{ match: isApi, handler: () => jsonResponse([]) }]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: empty.fetcher })).status,
    ).toBe('no-release');

    const drafts = createFetcher([
      { match: isApi, handler: () => jsonResponse([{ ...releasePayload('0.16.0'), draft: true }]) },
    ]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: drafts.fetcher })).status,
    ).toBe('no-release');

    const notArray = createFetcher([{ match: isApi, handler: () => jsonResponse(releasePayload('0.16.0')) }]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: notArray.fetcher }),
    ).rejects.toThrow('更新信息格式无效');
  });

  it('returns unconfigured / invalid-config without issuing any request', async () => {
    const { fetcher, calls } = createFetcher([]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: { githubUrl: '' }, fetcher })).status,
    ).toBe('unconfigured');
    const invalidCfg = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: { githubUrl: 'https://gitlab.com/o/r' },
      fetcher,
    });
    expect(invalidCfg.status).toBe('invalid-config');
    expect(invalidCfg.releaseUrl).toBeUndefined();
    expect(
      (
        await checkForUpdates({
          currentVersion: '0.14.2',
          channel: 'stable',
          project: { githubUrl: 'https://github.com/o/r?x=1' },
          fetcher,
        })
      ).status,
    ).toBe('invalid-config');
    expect(calls).toHaveLength(0);
  });
});

describe('update-service: stable web fallback', () => {
  const stableAtomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v0.15.0"/>
      <content type="html">&lt;p&gt;Web fallback notes&lt;/p&gt;</content>
    </entry>
    <entry>
      <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v0.14.2"/>
      <content type="html">&lt;p&gt;Current release notes&lt;/p&gt;</content>
    </entry>
  </feed>`;

  function fallbackRoutes(
    overrides: Partial<Record<'api' | 'head' | 'checksum' | 'assetHead' | 'assetGet' | 'atom', Route>> = {},
  ) {
    const routes: Route[] = [
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      {
        match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
        handler: () => fakeResponse({ status: 302, headers: { location: 'https://github.com/o/r/releases/tag/v0.15.0' } }),
      },
      { match: (url, init) => url === CHECKSUM_URL_015 && init.method !== 'HEAD', handler: () => fakeResponse({ body: CHECKSUM_OK }) },
      {
        match: (url, init) => url === ASSET_URL_015 && init.method === 'HEAD',
        handler: () =>
          fakeResponse({ status: 302, headers: { location: 'https://release-assets.githubusercontent.com/assets/1?token=abc' } }),
      },
    ];
    const merged = routes.map((route, index) => {
      const key = (['api', 'head', 'checksum', 'assetHead'] as const)[index];
      return overrides[key] ?? route;
    });
    if (overrides.assetGet) merged.push(overrides.assetGet);
    merged.push(
      overrides.atom ?? { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: stableAtomXml }) },
    );
    return merged;
  }

  it('recovers via HEAD Location, checksum file and asset probe on 403', async () => {
    const { fetcher, calls } = createFetcher(fallbackRoutes());
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(result).toMatchObject({
      status: 'available',
      version: '0.15.0',
      prerelease: false,
      releaseUrl: 'https://github.com/o/r/releases/tag/v0.15.0',
      canInstall: true,
      notes: 'Web fallback notes',
    });
    expect(result.asset).toEqual({
      name: 'tavern-in-agy-v0.15.0.bundle.gz',
      url: ASSET_URL_015,
      sha256: HEX,
      checksumUrl: CHECKSUM_URL_015,
    });
    const resolved = calls.map((call) => `${call.init.method ?? 'GET'} ${call.url}`);
    expect(resolved).toContain(`HEAD ${LATEST_URL}`);
    expect(resolved).toContain(`GET ${CHECKSUM_URL_015}`);
    expect(resolved).toContain(`HEAD ${ASSET_URL_015}`);
    expect(resolved).toContain(`GET ${ATOM_URL}`);
    expect(resolved.some((entry) => entry.startsWith('GET https://release-assets'))).toBe(false);
    const headCall = calls.find((call) => call.url === LATEST_URL);
    expect(headCall?.init.redirect).toBe('manual');
    const checksumCall = calls.find((call) => call.url === CHECKSUM_URL_015);
    expect(checksumCall?.init.redirect).toBe('manual');
  });

  it('fails open with empty notes when releases.atom fails during stable web fallback', async () => {
    const { fetcher } = createFetcher(
      fallbackRoutes({
        atom: { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ status: 500 }) },
      }),
    );
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(result.status).toBe('available');
    expect(result.canInstall).toBe(true);
    expect(result.notes).toBe('');
  });

  it('maps 404 and /releases redirects to no-release', async () => {
    const notFound = createFetcher(
      fallbackRoutes({
        head: {
          match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
          handler: () => fakeResponse({ status: 404 }),
        },
      }),
    );
    const r1 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: notFound.fetcher,
    });
    expect(r1.status).toBe('no-release');
    expect(r1.releaseUrl).toBe('https://github.com/o/r/releases');
    expect(notFound.calls).toHaveLength(2);

    const releasesRedirect = createFetcher(
      fallbackRoutes({
        head: {
          match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
          handler: () => fakeResponse({ status: 302, headers: { location: 'https://github.com/o/r/releases' } }),
        },
      }),
    );
    const r2 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: releasesRedirect.fetcher,
    });
    expect(r2.status).toBe('no-release');
  });

  it('rejects unsafe or foreign redirect targets', async () => {
    for (const location of [
      'https://evil.com/o/r/releases/tag/v0.15.0',
      'https://user:pass@github.com/o/r/releases/tag/v0.15.0',
      'https://github.com:8443/o/r/releases/tag/v0.15.0',
      'https://github.com/other/r/releases/tag/v0.15.0',
      'https://github.com/o/r/releases/tag/v1..2',
      'http://github.com/o/r/releases/tag/v0.15.0',
    ]) {
      const { fetcher } = createFetcher(
        fallbackRoutes({
          api: { match: isApi, handler: () => fakeResponse({ status: 429 }) },
          head: {
            match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
            handler: () => fakeResponse({ status: 302, headers: { location } }),
          },
        }),
      );
      const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
      expect(result.status, location).toBe('rate-limited');
    }
  });

  it('reports unsupported-release for non-stable tags and rate-limited for 5xx / transient errors', async () => {
    for (const tag of ['vnext', 'v0.15.0-beta.1']) {
      const { fetcher } = createFetcher(
        fallbackRoutes({
          head: {
            match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
            handler: () => fakeResponse({ status: 302, headers: { location: `https://github.com/o/r/releases/tag/${tag}` } }),
          },
        }),
      );
      const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
      expect(result.status, tag).toBe('unsupported-release');
    }

    for (const status of [408, 500, 503]) {
      const { fetcher } = createFetcher(
        fallbackRoutes({
          head: {
            match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
            handler: () => fakeResponse({ status }),
          },
        }),
      );
      const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
      expect(result.status, String(status)).toBe('rate-limited');
    }
  });

  it('returns current when the web fallback tag is not newer', async () => {
    const { fetcher, calls } = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      {
        match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
        handler: () => fakeResponse({ status: 302, headers: { location: 'https://github.com/o/r/releases/tag/v0.14.2' } }),
      },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: stableAtomXml }) },
    ]);
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(result.status).toBe('current');
    expect(result.version).toBe('0.14.2');
    expect(result.prerelease).toBe(false);
    expect(result.notes).toBe('Current release notes');
    expect(calls).toHaveLength(3);
  });

  it('falls back to Range GET when asset HEAD is rejected or times out', async () => {
    const rejected = createFetcher(
      fallbackRoutes({
        assetHead: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'HEAD',
          handler: () => fakeResponse({ status: 405 }),
        },
        assetGet: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'GET',
          handler: () => fakeResponse({ status: 206 }),
        },
      }),
    );
    const r1 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: rejected.fetcher,
    });
    expect(r1.canInstall).toBe(true);
    const getCall = rejected.calls.find((call) => call.url === ASSET_URL_015 && call.init.method === 'GET');
    expect(getCall?.init.headers?.Range).toBe('bytes=0-0');

    const timedOut = createFetcher(
      fallbackRoutes({
        assetHead: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'HEAD',
          handler: () => {
            const error = new Error('timeout');
            error.name = 'TimeoutError';
            throw error;
          },
        },
        assetGet: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'GET',
          handler: () => fakeResponse({ status: 206 }),
        },
      }),
    );
    const r2 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: timedOut.fetcher,
    });
    expect(r2.canInstall).toBe(true);
  });

  it('reports available but not installable when checksum or probe fails', async () => {
    const checksumMissing = createFetcher(
      fallbackRoutes({
        checksum: { match: (url) => url === CHECKSUM_URL_015, handler: () => fakeResponse({ status: 404 }) },
      }),
    );
    const r1 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: checksumMissing.fetcher,
    });
    expect(r1.status).toBe('available');
    expect(r1.canInstall).toBe(false);
    expect(r1.asset).toBeUndefined();

    const checksumTransient = createFetcher(
      fallbackRoutes({
        checksum: { match: (url) => url === CHECKSUM_URL_015, handler: () => fakeResponse({ status: 500 }) },
      }),
    );
    const r2 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: checksumTransient.fetcher,
    });
    expect(r2.status).toBe('rate-limited');

    const checksumExternal = createFetcher(
      fallbackRoutes({
        checksum: {
          match: (url) => url === CHECKSUM_URL_015,
          handler: () => fakeResponse({ status: 302, headers: { location: 'https://evil.com/checksum.txt' } }),
        },
      }),
    );
    const r3 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: checksumExternal.fetcher,
    });
    expect(r3.status).toBe('available');
    expect(r3.canInstall).toBe(false);
    expect(checksumExternal.calls.some((call) => call.url.includes('evil.com'))).toBe(false);

    const checksumStorage = createFetcher([
      ...fallbackRoutes({
        checksum: {
          match: (url) => url === CHECKSUM_URL_015,
          handler: () =>
            fakeResponse({ status: 302, headers: { location: 'https://release-assets.githubusercontent.com/assets/c?token=1' } }),
        },
      }),
      {
        match: (url) => url.startsWith('https://release-assets.githubusercontent.com/'),
        handler: () => fakeResponse({ body: CHECKSUM_OK }),
      },
    ]);
    const r4 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: checksumStorage.fetcher,
    });
    expect(r4.canInstall).toBe(true);

    const probeMissing = createFetcher(
      fallbackRoutes({
        assetHead: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'HEAD',
          handler: () => fakeResponse({ status: 404 }),
        },
      }),
    );
    const r5 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: probeMissing.fetcher,
    });
    expect(r5.status).toBe('available');
    expect(r5.canInstall).toBe(false);

    const probeForeign = createFetcher(
      fallbackRoutes({
        assetHead: {
          match: (url, init) => url === ASSET_URL_015 && init.method === 'HEAD',
          handler: () => fakeResponse({ status: 302, headers: { location: 'https://evil.com/asset' } }),
        },
      }),
    );
    const r6 = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: probeForeign.fetcher,
    });
    expect(r6.canInstall).toBe(false);
    expect(probeForeign.calls.some((call) => call.url.includes('evil.com'))).toBe(false);
  });

  it('returns rate-limited when the web fallback itself throws or stalls', async () => {
    const headThrows = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      {
        match: (url, init) => url === LATEST_URL && init.method === 'HEAD',
        handler: () => {
          throw new Error('network down');
        },
      },
    ]);
    const result = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'stable',
      project: PROJECT,
      fetcher: headThrows.fetcher,
    });
    expect(result.status).toBe('rate-limited');
    expect(result.releaseUrl).toBe('https://github.com/o/r/releases');
  });
});

describe('update-service: beta atom fallback', () => {
  const betaXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry><link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v0.16.0-beta.1"/></entry>
    <entry>
      <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v0.16.0-beta.2"/>
      <content type="html">&lt;p&gt;Beta release notes&lt;/p&gt;</content>
    </entry>
    <entry><link rel="alternate" type="text/html" href="https://github.com/other/r/releases/tag/v9.9.9"/></entry>
  </feed>`;
  const betaName = 'tavern-in-agy-v0.16.0-beta.2.bundle.gz';
  const betaChecksumUrl = `https://github.com/o/r/releases/download/v0.16.0-beta.2/${betaName}.sha256`;
  const betaAssetUrl = `https://github.com/o/r/releases/download/v0.16.0-beta.2/${betaName}`;

  it('parses atom tags, checksum and probes the asset on 403', async () => {
    const { fetcher, calls } = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: betaXml }) },
      {
        match: (url) => url === betaChecksumUrl,
        handler: () => fakeResponse({ body: `${HEX}  ${betaName}\n` }),
      },
      {
        match: (url, init) => url === betaAssetUrl && init.method === 'HEAD',
        handler: () =>
          fakeResponse({ status: 302, headers: { location: 'https://release-assets.githubusercontent.com/assets/2?token=xyz' } }),
      },
    ]);
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher });
    expect(result).toMatchObject({
      status: 'available',
      channel: 'beta',
      version: '0.16.0-beta.2',
      prerelease: true,
      canInstall: true,
      notes: 'Beta release notes',
      releaseUrl: 'https://github.com/o/r/releases/tag/v0.16.0-beta.2',
    });
    expect(result.asset).toEqual({
      name: betaName,
      url: betaAssetUrl,
      sha256: HEX,
      checksumUrl: betaChecksumUrl,
    });
    const atomCall = calls.find((call) => call.url === ATOM_URL);
    expect(atomCall?.init.redirect).toBe('error');
    expect(atomCall?.init.headers?.Accept).toContain('application/atom+xml');
  });

  it('handles atom 404, empty feeds, errors and already-current tags', async () => {
    const notFound = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 429 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ status: 404 }) },
    ]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: notFound.fetcher })).status,
    ).toBe('no-release');

    const emptyFeed = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: '<feed xmlns="x"></feed>' }) },
    ]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: emptyFeed.fetcher })).status,
    ).toBe('no-release');

    const broken = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ status: 500 }) },
    ]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: broken.fetcher })).status,
    ).toBe('rate-limited');

    const noFeed = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: 'garbage' }) },
    ]);
    expect(
      (await checkForUpdates({ currentVersion: '0.14.2', channel: 'beta', project: PROJECT, fetcher: noFeed.fetcher })).status,
    ).toBe('rate-limited');

    const currentXml =
      '<feed><entry><link href="https://github.com/o/r/releases/tag/v0.14.2"/><content type="html">&lt;p&gt;Beta current notes&lt;/p&gt;</content></entry></feed>';
    const current = createFetcher([
      { match: isApi, handler: () => fakeResponse({ status: 403 }) },
      { match: (url) => url === ATOM_URL, handler: () => fakeResponse({ body: currentXml }) },
    ]);
    const currentResult = await checkForUpdates({
      currentVersion: '0.14.2',
      channel: 'beta',
      project: PROJECT,
      fetcher: current.fetcher,
    });
    expect(currentResult.status).toBe('current');
    expect(currentResult.version).toBe('0.14.2');
    expect(currentResult.notes).toBe('Beta current notes');
  });
});

describe('update-service: errors, oversized bodies and response guards', () => {
  it('throws on non-200 API responses', async () => {
    const { fetcher } = createFetcher([{ match: isApi, handler: () => fakeResponse({ status: 500 }) }]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher }),
    ).rejects.toThrow('更新服务暂时不可用');
  });

  it('maps API 404 to no-release', async () => {
    const { fetcher } = createFetcher([{ match: isApi, handler: () => fakeResponse({ status: 404 }) }]);
    const result = await checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher });
    expect(result.status).toBe('no-release');
    expect(result.releaseUrl).toBe('https://github.com/o/r/releases');
  });

  it('rejects oversized API bodies by header and by stream length', async () => {
    const byHeader = createFetcher([
      { match: isApi, handler: () => fakeResponse({ headers: { 'content-length': '2000000' }, body: '{}' }) },
    ]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: byHeader.fetcher }),
    ).rejects.toThrow('更新信息过大');

    const byStream = createFetcher([
      { match: isApi, handler: () => fakeResponse({ body: 'x'.repeat(1024 * 1024 + 10) }) },
    ]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: byStream.fetcher }),
    ).rejects.toThrow('更新信息过大');
  });

  it('rejects redirected API responses and propagates network errors', async () => {
    const redirected = createFetcher([
      { match: isApi, handler: () => jsonResponse(releasePayload('0.15.0'), { redirected: true }) },
    ]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: redirected.fetcher }),
    ).rejects.toThrow('更新检查跳转地址无效');

    const wrongUrl = createFetcher([
      { match: isApi, handler: () => jsonResponse(releasePayload('0.15.0'), { url: 'https://evil.com/latest' }) },
    ]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: wrongUrl.fetcher }),
    ).rejects.toThrow('更新检查跳转地址无效');

    const timeout = createFetcher([
      {
        match: isApi,
        handler: () => {
          throw Object.assign(new Error('network timeout'), { name: 'TimeoutError' });
        },
      },
    ]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: timeout.fetcher }),
    ).rejects.toThrow('network timeout');

    const badJson = createFetcher([{ match: isApi, handler: () => fakeResponse({ body: '{not json' }) }]);
    await expect(
      checkForUpdates({ currentVersion: '0.14.2', channel: 'stable', project: PROJECT, fetcher: badJson.fetcher }),
    ).rejects.toThrow();
  });
});
