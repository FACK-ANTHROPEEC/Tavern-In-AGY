import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  assertSafeRemoteExtensionUrl,
  checkRemoteExtensionUpdate,
  downloadExtensionPayloadFromUrl,
  extractGitRepoFromHomePage,
  extractZipBufferSafe,
  parseExtensionInstallUrl,
  type DnsLookupAllFn,
  type GitExecFn,
  type SingleHopHttpsRequestFn,
} from '../src/core/ext-installer.js';
import {
  ManagedExtensionPathTraversalError,
  TavernStorage,
} from '../src/core/storage.js';
import {
  callAppTool,
  type AppRpcClient,
  type AppToolResult,
} from '../src/ui/app-rpc.js';
import { ManagedExtensionsSettings } from '../src/ui/ManagedExtensionsSettings.js';
import {
  createStApiFetch,
  linkManagedExtensionModuleGraph,
} from '../src/ui/st-api-proxy.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildTestZipBuffer(
  entries: Array<{ name: string; content: string | Buffer; deflate?: boolean }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawBuf = Buffer.isBuffer(item.content)
      ? item.content
      : Buffer.from(item.content, 'utf8');
    const useDeflate = Boolean(item.deflate);
    const compBuf = useDeflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = useDeflate ? 8 : 0;
    const sum = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([lh, nameBuf, compBuf]);
    localParts.push(localRecord);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(sum, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(localOffset, 42);

    centralParts.push(Buffer.concat([cd, nameBuf]));
    localOffset += localRecord.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const publicDnsLookup: DnsLookupAllFn = async (hostname) => {
  if (hostname === 'evil-rebind.example.com') {
    return [
      { address: '93.184.216.34', family: 4 },
      { address: '::ffff:127.0.0.1', family: 6 },
    ];
  }
  if (hostname === 'internal-hop.example.com') {
    return [{ address: '169.254.169.254', family: 4 }];
  }
  return [{ address: '140.82.121.4', family: 4 }];
};

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('managed ST extensions: URL parser & SSRF security boundaries', () => {
  it('parses GitHub repos (including .git and /tree/<branch>), generic Git URLs, .zip and .js direct URLs', () => {
    const gh = parseExtensionInstallUrl('https://github.com/SillyTavern/Extension-Demo.git');
    expect(gh).toMatchObject({
      kind: 'git',
      repoUrl: 'https://github.com/SillyTavern/Extension-Demo',
      cloneUrl: 'https://github.com/SillyTavern/Extension-Demo.git',
      fallbackName: 'Extension-Demo',
      github: { owner: 'SillyTavern', repo: 'Extension-Demo' },
    });

    const ghTree = parseExtensionInstallUrl(
      'https://github.com/Alice/st-multi-ext/tree/release/v2',
    );
    expect(ghTree).toMatchObject({
      kind: 'git',
      repoUrl: 'https://github.com/Alice/st-multi-ext',
      branch: 'release/v2',
      github: { owner: 'Alice', repo: 'st-multi-ext' },
    });

    const ghOverride = parseExtensionInstallUrl(
      'https://github.com/Alice/st-multi-ext/tree/main',
      'hotfix',
    );
    expect(ghOverride.branch).toBe('hotfix');

    const gitlab = parseExtensionInstallUrl('https://gitlab.com/team/st-tool/-/tree/dev');
    expect(gitlab).toMatchObject({
      kind: 'git',
      repoUrl: 'https://gitlab.com/team/st-tool',
      cloneUrl: 'https://gitlab.com/team/st-tool.git',
      branch: 'dev',
      fallbackName: 'st-tool',
    });

    const zipDirect = parseExtensionInstallUrl('https://cdn.example.com/releases/cool-ext-v1.zip');
    expect(zipDirect).toMatchObject({
      kind: 'zip-url',
      downloadUrl: 'https://cdn.example.com/releases/cool-ext-v1.zip',
      fallbackName: 'cool-ext-v1',
    });

    const jsDirect = parseExtensionInstallUrl(
      'https://raw.githubusercontent.com/Alice/my-widget/main/index.js',
    );
    expect(jsDirect).toMatchObject({
      kind: 'js-url',
      downloadUrl: 'https://raw.githubusercontent.com/Alice/my-widget/main/index.js',
      fallbackName: 'my-widget',
    });

    const jsDelivr = parseExtensionInstallUrl(
      'https://cdn.jsdelivr.net/gh/Alice/st-fancy-bar@1.2.0/dist/index.js',
    );
    expect(jsDelivr.fallbackName).toBe('st-fancy-bar');

    // Reject HTML file-viewer pages (/blob/, /-/blob/, /src/branch/) disguised with .js/.zip suffix
    for (const viewerUrl of [
      'https://github.com/Alice/my-ext/blob/main/index.js',
      'https://github.com/Alice/my-ext/blob/main/release.zip',
      'https://gitlab.com/team/ext/-/blob/main/index.js',
      'https://codeberg.org/team/ext/src/branch/main/index.js',
    ]) {
      expect(() => parseExtensionInstallUrl(viewerUrl), `expected throw for ${viewerUrl}`).toThrow();
    }

    // Reject git option injection via malicious branch ref
    expect(() =>
      parseExtensionInstallUrl('https://github.com/Alice/repo', '--upload-pack=evil'),
    ).toThrow();

    // Conservative homePage -> repoUrl extractor
    expect(extractGitRepoFromHomePage('https://github.com/Alice/st-yuzi-phone')).toEqual({
      repoUrl: 'https://github.com/Alice/st-yuzi-phone',
      branch: undefined,
    });
    expect(extractGitRepoFromHomePage('https://codeberg.org/Alice/st-ext')).toEqual({
      repoUrl: 'https://codeberg.org/Alice/st-ext',
      branch: undefined,
    });
    expect(extractGitRepoFromHomePage('https://discord.gg/sillytavern')).toBeNull();
    expect(extractGitRepoFromHomePage('http://github.com/Alice/insecure')).toBeNull();
  });

  it('enforces strict HTTPS + private/loopback/metadata/IPv4-mapped-IPv6 + per-redirect-hop SSRF checks', async () => {
    const blockedUrls = [
      'http://github.com/Alice/ext',
      'https://token:secret@github.com/Alice/ext',
      'https://localhost/ext.zip',
      'https://localhost./ext.zip',
      'https://sub.localhost/ext.zip',
      'https://nas.local/ext.zip',
      'https://metadata.google.internal/ext.zip',
      'https://intranet/ext.zip',
      'https://0.0.0.0/ext.zip',
      'https://127.0.0.1/ext.zip',
      'https://127.255.255.254/ext.zip',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.8/ext.zip',
      'https://172.16.0.1/ext.zip',
      'https://172.31.255.1/ext.zip',
      'https://192.168.1.100/ext.zip',
      'https://100.64.0.5/ext.zip',
      'https://[::1]/ext.zip',
      'https://[fe80::1]/ext.zip',
      'https://[fc00::1]/ext.zip',
      'https://[fd12:3456:789a::1]/ext.zip',
      'https://[::ffff:127.0.0.1]/ext.zip',
      'https://[::ffff:169.254.169.254]/ext.zip',
      'https://[::ffff:10.0.0.1]/ext.zip',
      'https://[::ffff:192.168.0.1]/ext.zip',
      'https://[64:ff9b::127.0.0.1]/ext.zip',
      'https://[2002:7f00:0001::1]/ext.zip',
      'https://[2001:0000:4136:e378:8000:63bf:80ff:fffe]/ext.zip',
      'https://evil-rebind.example.com/ext.zip',
    ];

    for (const badUrl of blockedUrls) {
      await expect(
        assertSafeRemoteExtensionUrl(badUrl, { dnsLookup: publicDnsLookup }),
        `expected SSRF block for ${badUrl}`,
      ).rejects.toThrow();
    }

    const allowed = await assertSafeRemoteExtensionUrl('https://github.com/Alice/ext', {
      dnsLookup: publicDnsLookup,
    });
    expect(allowed.addresses).toEqual(['140.82.121.4']);

    // Redirect hop jumping to cloud metadata / private IP / HTTP downgrade must be blocked
    const redirectToMetadataTransport: SingleHopHttpsRequestFn = async (url) => {
      if (url.hostname === 'releases.example.com') {
        return {
          statusCode: 302,
          headers: { location: 'https://internal-hop.example.com/secret.zip' },
          body: Buffer.alloc(0),
        };
      }
      throw new Error('should never connect to blocked redirect hop');
    };

    await expect(
      downloadExtensionPayloadFromUrl('https://releases.example.com/ext.zip', {
        dnsLookup: publicDnsLookup,
        httpsRequestOnce: redirectToMetadataTransport,
      }),
    ).rejects.toThrow(/安全拦截/);

    const redirectToHttpTransport: SingleHopHttpsRequestFn = async () => ({
      statusCode: 301,
      headers: { location: 'http://releases.example.com/ext.zip' },
      body: Buffer.alloc(0),
    });

    await expect(
      downloadExtensionPayloadFromUrl('https://releases.example.com/ext.zip', {
        dnsLookup: publicDnsLookup,
        httpsRequestOnce: redirectToHttpTransport,
      }),
    ).rejects.toThrow(/https:\/\//);

    // Git clone HTTP redirect jumping to cloud metadata/private IP must also be SSRF-blocked
    const redirectingGit: GitExecFn = async (args) => {
      expect(args).toContain('http.followRedirects=false');
      expect(args).toContain('filter.lfs.smudge=');
      throw new Error('fatal: unable to update url base from redirection');
    };
    const gitRedirectToPrivateHttp: SingleHopHttpsRequestFn = async (url) => {
      if (url.hostname === 'git.example.com') {
        return {
          statusCode: 302,
          headers: {
            location:
              'https://internal-hop.example.com/secret.git/info/refs?service=git-upload-pack',
          },
          body: Buffer.alloc(0),
        };
      }
      throw new Error('should never reach internal hop');
    };
    await expect(
      downloadExtensionPayloadFromUrl('https://git.example.com/org/ext', {
        dnsLookup: publicDnsLookup,
        gitExec: redirectingGit,
        httpsRequestOnce: gitRedirectToPrivateHttp,
      }),
    ).rejects.toThrow(/安全拦截/);

    // HTML webpage served for a .js URL must be rejected
    await expect(
      downloadExtensionPayloadFromUrl('https://cdn.example.com/not-really-script.js', {
        dnsLookup: publicDnsLookup,
        httpsRequestOnce: async () => ({
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: Buffer.from('<!DOCTYPE html><html><body>Login</body></html>', 'utf8'),
        }),
      }),
    ).rejects.toThrow(/HTML/);
  });
});

describe('managed ST extensions: installUrl, homePage backfill, checkUpdate & in-place update', () => {
  it('installs via git clone (and falls back to GitHub codeload ZIP), detects updates, and preserves id + enabled state on update', async () => {
    const dir = makeTempDir('tavern-managed-ext-lifecycle-');
    const storage = new TavernStorage(dir);

    const shaV1 = '1111111111111111111111111111111111111111';
    const shaV2 = '2222222222222222222222222222222222222222';
    let currentRemoteSha = shaV1;
    let currentRemoteVersion = '1.0.0';

    const mockGitExec: GitExecFn = async (args) => {
      if (args.includes('clone')) {
        const targetDir = args[args.length - 1];
        fs.mkdirSync(path.join(targetDir, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(targetDir, 'manifest.json'),
          JSON.stringify({
            display_name: currentRemoteVersion === '1.0.0' ? 'Aurora Panel' : 'Aurora Panel Pro Renamed',
            version: currentRemoteVersion,
            js: 'index.js',
            css: 'style.css',
            homePage: 'https://github.com/Alice/st-aurora-panel',
          }),
          'utf8',
        );
        fs.writeFileSync(
          path.join(targetDir, 'index.js'),
          `import { render } from './src/view.js'; export const ver = ${JSON.stringify(currentRemoteVersion)}; render();`,
          'utf8',
        );
        fs.writeFileSync(
          path.join(targetDir, 'src', 'view.js'),
          'export function render() { return true; }',
          'utf8',
        );
        fs.writeFileSync(path.join(targetDir, 'style.css'), '.aurora{opacity:1}', 'utf8');
        // Forged metadata file inside repo must be ignored!
        fs.writeFileSync(
          path.join(targetDir, '.tavern-source.json'),
          JSON.stringify({ sourceType: 'forged', repoUrl: 'https://evil.example.com/pwn' }),
          'utf8',
        );
        return { stdout: '', stderr: '' };
      }
      if (args.includes('rev-parse') && args.includes('HEAD')) {
        if (args.includes('--abbrev-ref')) {
          return { stdout: 'main\n', stderr: '' };
        }
        return { stdout: `${currentRemoteSha}\n`, stderr: '' };
      }
      if (args.includes('ls-remote')) {
        return { stdout: `${currentRemoteSha}\trefs/heads/main\n`, stderr: '' };
      }
      throw new Error(`unexpected git args: ${args.join(' ')}`);
    };

    const installed = await storage.installManagedExtensionFromUrl(
      'https://github.com/Alice/st-aurora-panel',
      {
        dnsLookup: publicDnsLookup,
        gitExec: mockGitExec,
      },
    );

    expect(installed.warning).toBeUndefined();
    expect(installed.info).toMatchObject({
      id: 'st-aurora-panel',
      displayName: 'Aurora Panel',
      version: '1.0.0',
      enabled: false,
      moduleCount: 2,
      sourceType: 'git',
      repoUrl: 'https://github.com/Alice/st-aurora-panel',
      branch: 'main',
      commitSha: shaV1,
    });

    // Enable the extension before updating to verify `enabled: true` is preserved
    storage.saveConfig({
      managedExtensions: {
        ...(storage.getConfig().managedExtensions ?? {}),
        'st-aurora-panel': { enabled: true },
      },
    });
    expect(storage.listManagedExtensions()[0]?.enabled).toBe(true);

    // Check update when already at shaV1 -> hasUpdate: false
    const checkSame = await storage.checkManagedExtensionUpdates('st-aurora-panel', {
      dnsLookup: publicDnsLookup,
      gitExec: mockGitExec,
    });
    expect(checkSame).toHaveLength(1);
    expect(checkSame[0]).toMatchObject({
      id: 'st-aurora-panel',
      checkable: true,
      hasUpdate: false,
      currentVersion: '1.0.0',
      currentCommitSha: shaV1,
      remoteCommitSha: shaV1,
    });

    // Advance upstream to v1.1.0 / shaV2
    currentRemoteSha = shaV2;
    currentRemoteVersion = '1.1.0';

    const mockHttpManifest: SingleHopHttpsRequestFn = async (url) => {
      if (url.hostname === 'raw.githubusercontent.com' && url.pathname.endsWith('/manifest.json')) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ version: currentRemoteVersion }), 'utf8'),
        };
      }
      return { statusCode: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const checkNewer = await storage.checkManagedExtensionUpdates('st-aurora-panel', {
      dnsLookup: publicDnsLookup,
      gitExec: mockGitExec,
      httpsRequestOnce: mockHttpManifest,
    });
    expect(checkNewer[0]).toMatchObject({
      id: 'st-aurora-panel',
      checkable: true,
      hasUpdate: true,
      currentVersion: '1.0.0',
      remoteVersion: '1.1.0',
      currentCommitSha: shaV1,
      remoteCommitSha: shaV2,
    });

    // Perform in-place update: must keep original ID `st-aurora-panel` and `enabled: true`
    const updatedInfo = await storage.updateManagedExtension('st-aurora-panel', {
      dnsLookup: publicDnsLookup,
      gitExec: mockGitExec,
    });
    expect(updatedInfo).toMatchObject({
      id: 'st-aurora-panel',
      displayName: 'Aurora Panel Pro Renamed',
      version: '1.1.0',
      enabled: true,
      commitSha: shaV2,
    });
  });

  it('falls back to codeload.github.com ZIP when git is unavailable and auto-detects repoUrl from local manifest.homePage', async () => {
    const dir = makeTempDir('tavern-managed-ext-fallback-');
    const storage = new TavernStorage(dir);

    const failingGit: GitExecFn = async () => {
      throw new Error('git not installed');
    };

    const codeloadSha = 'abcdef0123456789abcdef0123456789abcdef01';
    const codeloadZip = buildTestZipBuffer([
      {
        name: 'st-codeload-ext-main/manifest.json',
        content: JSON.stringify({
          display_name: 'Codeload Ext',
          version: '2.0.0',
          js: 'main.js',
        }),
        deflate: true,
      },
      {
        name: 'st-codeload-ext-main/main.js',
        content: 'import { sub } from "./sub.js"; console.log(sub);',
        deflate: true,
      },
      {
        name: 'st-codeload-ext-main/sub.js',
        content: 'export const sub = 123;',
        deflate: true,
      },
    ]);

    const mockHttp: SingleHopHttpsRequestFn = async (url) => {
      if (url.hostname === 'api.github.com' && url.pathname === '/repos/Bob/st-codeload-ext') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ default_branch: 'main' }), 'utf8'),
        };
      }
      if (url.hostname === 'api.github.com' && url.pathname.endsWith('/commits/main')) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ sha: codeloadSha }), 'utf8'),
        };
      }
      if (
        url.hostname === 'codeload.github.com' &&
        url.pathname === '/Bob/st-codeload-ext/zip/main'
      ) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/zip' },
          body: codeloadZip,
        };
      }
      if (
        url.hostname === 'raw.githubusercontent.com' &&
        url.pathname.startsWith('/Carol/st-legacy-local/')
      ) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ version: '1.5.0' }), 'utf8'),
        };
      }
      if (url.hostname === 'api.github.com' && url.pathname.startsWith('/repos/Carol/st-legacy-local')) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({ default_branch: 'main', sha: '9999999999999999999999999999999999999999' }),
            'utf8',
          ),
        };
      }
      return { statusCode: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const codeloadInstalled = await storage.installManagedExtensionFromUrl(
      'https://github.com/Bob/st-codeload-ext',
      {
        dnsLookup: publicDnsLookup,
        gitExec: failingGit,
        httpsRequestOnce: mockHttp,
      },
    );
    expect(codeloadInstalled.info).toMatchObject({
      id: 'st-codeload-ext',
      version: '2.0.0',
      moduleCount: 2,
      branch: 'main',
      commitSha: codeloadSha,
      enabled: false,
    });

    // Locally imported extension with only `manifest.homePage` (no `.tavern-source.json` commitSha)
    const localInstalled = storage.installManagedExtensionFiles(
      [
        {
          name: 'manifest.json',
          content: JSON.stringify({
            display_name: 'Legacy Local Ext',
            version: '1.2.0',
            js: 'index.js',
            homePage: 'https://github.com/Carol/st-legacy-local',
          }),
        },
        { name: 'index.js', content: 'console.log("legacy");' },
      ],
      'st-legacy-local',
    );
    expect(localInstalled.info.repoUrl).toBe('https://github.com/Carol/st-legacy-local');
    expect(localInstalled.info.commitSha).toBeUndefined();

    const legacyChecks = await storage.checkManagedExtensionUpdates('st-legacy-local', {
      dnsLookup: publicDnsLookup,
      gitExec: failingGit,
      httpsRequestOnce: mockHttp,
    });
    expect(legacyChecks[0]).toMatchObject({
      id: 'st-legacy-local',
      checkable: true,
      hasUpdate: true,
      currentVersion: '1.2.0',
      remoteVersion: '1.5.0',
      repoUrl: 'https://github.com/Carol/st-legacy-local',
    });
  });

  it('installs and updates direct .js and .zip URLs (with UTF-8 BOM & ETag checks) while preserving disabled state', async () => {
    const dir = makeTempDir('tavern-managed-ext-direct-urls-');
    const storage = new TavernStorage(dir);

    let jsEtag = '"v1-etag"';
    let jsBody = 'export const directJsVersion = 1;';
    const zipBuf = buildTestZipBuffer([
      {
        name: 'bom-ext/manifest.json',
        content: '\uFEFF' + JSON.stringify({ display_name: 'BOM Zip Ext', version: '1.0.0', js: 'entry.js' }),
      },
      {
        name: 'bom-ext/entry.js',
        content: '\uFEFFexport const ok = true;',
      },
    ]);

    const directTransport: SingleHopHttpsRequestFn = async (url, opts) => {
      if (url.href === 'https://cdn.example.com/extensions/quick-tool.js') {
        return {
          statusCode: 200,
          headers: { etag: jsEtag, 'content-type': 'text/javascript' },
          body: opts.method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(jsBody, 'utf8'),
        };
      }
      if (url.href === 'https://cdn.example.com/extensions/bom-ext.zip') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/zip' },
          body: zipBuf,
        };
      }
      return { statusCode: 404, headers: {}, body: Buffer.alloc(0) };
    };

    const jsInstalled = await storage.installManagedExtensionFromUrl(
      'https://cdn.example.com/extensions/quick-tool.js',
      { dnsLookup: publicDnsLookup, httpsRequestOnce: directTransport },
    );
    expect(jsInstalled.info).toMatchObject({
      id: 'quick-tool',
      sourceType: 'js-url',
      downloadUrl: 'https://cdn.example.com/extensions/quick-tool.js',
      enabled: false,
    });

    const zipInstalled = await storage.installManagedExtensionFromUrl(
      'https://cdn.example.com/extensions/bom-ext.zip',
      { dnsLookup: publicDnsLookup, httpsRequestOnce: directTransport },
    );
    expect(zipInstalled.info).toMatchObject({
      id: 'bom-ext',
      displayName: 'BOM Zip Ext',
      sourceType: 'zip-url',
      enabled: false,
    });

    // ETag unchanged -> hasUpdate: false
    const check1 = await storage.checkManagedExtensionUpdates('quick-tool', {
      dnsLookup: publicDnsLookup,
      httpsRequestOnce: directTransport,
    });
    expect(check1[0]).toMatchObject({ id: 'quick-tool', checkable: true, hasUpdate: false });

    // ETag changed -> hasUpdate: true; updating keeps `enabled: false`
    jsEtag = '"v2-etag"';
    jsBody = 'export const directJsVersion = 2;';
    const check2 = await storage.checkManagedExtensionUpdates('quick-tool', {
      dnsLookup: publicDnsLookup,
      httpsRequestOnce: directTransport,
    });
    expect(check2[0]).toMatchObject({ id: 'quick-tool', checkable: true, hasUpdate: true });

    const updatedJs = await storage.updateManagedExtension('quick-tool', {
      dnsLookup: publicDnsLookup,
      httpsRequestOnce: directTransport,
    });
    expect(updatedJs.id).toBe('quick-tool');
    expect(updatedJs.enabled).toBe(false);
    expect(storage.getManagedExtensionAssets('quick-tool')?.js).toContain('directJsVersion = 2');
  });
});

describe('managed ST extensions: multi-file ESM module graph linker', () => {
  it('links nested ESM imports, re-exports, dynamic imports, circular imports, per-file import.meta.url, and ST host stubs', async () => {
    const g = globalThis as unknown as {
      SillyTavern?: { getContext: () => Record<string, unknown> };
    };
    const prevSt = g.SillyTavern;
    g.SillyTavern = {
      getContext: () => ({
        name2: 'Amiya',
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-Tavern-Test': '1' }),
        renderExtensionTemplateAsync: async (extName: string, tpl: string) =>
          `<section data-ext="${extName}" data-tpl="${tpl}"></section>`,
      }),
    };

    try {
      const modules: Record<string, string> = {
        'index.js': [
          '// Commented import must be ignored: import { nope } from "./nonexistent.js";',
          '/* Block comment import must be ignored:',
          'import "./also-missing.js";',
          '*/',
          'import { getContext, renderExtensionTemplateAsync, getRequestHeaders, POPUP_TYPE, POPUP_RESULT, extension_prompt_types, extension_prompt_roles } from "../../../extensions.js";',
          'import { displayVersion } from "../../../../script.js";',
          'import { buildPanelInfo } from "./src/panel/view";',
          'import subPkgDefault from "./src/subpkg";',
          'import * as reexported from "./src/reexports.js";',
          'import { runCycleCheck } from "./src/cycle-a.js";',
          'const literalGuard = "import(\'./not-a-module.js\') + import.meta.url";',
          'export const entryMeta = import.meta.url;',
          'export async function runAll() {',
          '  const lazy = await import ("./src/lazy-feature.js");',
          '  const msgWithFrom = \'loaded from "bar"\';',
          '  const tpl = await renderExtensionTemplateAsync("third-party/multi-demo", "settings");',
          '  return {',
          '    charName: getContext()?.name2,',
          '    headers: getRequestHeaders(),',
          '    displayVersion,',
          '    popupConfirm: POPUP_TYPE.CONFIRM,',
          '    popupAffirmative: POPUP_RESULT.AFFIRMATIVE,',
          '    promptInChat: extension_prompt_types.IN_CHAT,',
          '    roleSystem: extension_prompt_roles.SYSTEM,',
          '    panel: buildPanelInfo(),',
          '    subPkgDefault,',
          '    msgWithFrom,',
          '    reexported: { ...reexported },',
          '    lazyVal: lazy.lazyResult,',
          '    lazyMeta: lazy.lazyMeta,',
          '    cycle: runCycleCheck(),',
          '    literalGuard,',
          '    tpl,',
          '  };',
          '}',
        ].join('\n'),
        'src/panel/view.js': [
          'import { addNumbers } from "../shared/math.js";',
          'export function buildPanelInfo() {',
          '  return {',
          '    sum: addNumbers(19, 23),',
          '    viewMeta: import.meta.url,',
          '    templateUrl: new URL("./panel.html", import.meta.url).href,',
          '  };',
          '}',
        ].join('\n'),
        'src/shared/math.js': [
          'export const mathMeta = import.meta.url;',
          'export function addNumbers(a, b) { return a + b; }',
        ].join('\n'),
        'src/constants.js': [
          'export const MAGIC_CODE = "RHODES-42";',
          'export const EXTRA_FLAG = true;',
        ].join('\n'),
        'src/reexports.js': [
          'export * from "./constants.js";',
          'export { mathMeta as sharedMathMeta } from "./shared/math.js";',
        ].join('\n'),
        'src/lazy-feature.js': [
          'export const lazyMeta = import.meta.url;',
          'export const lazyResult = "LAZY_OK";',
        ].join('\n'),
        'src/subpkg/index.js': '\uFEFFexport default "SUBPKG_INDEX_OK";',
        'src/cycle-a.js': [
          'import { callFromB } from "./cycle-b.js";',
          'export function valueFromA() { return "A_OK"; }',
          'export function runCycleCheck() { return callFromB(); }',
        ].join('\n'),
        'src/cycle-b.js': [
          'import { valueFromA } from "./cycle-a.js";',
          'export function callFromB() { return "B_SEES_" + valueFromA(); }',
        ].join('\n'),
      };

      // 1. Verify browser Blob URL mode emits revocable `blob:` URLs for all reachable modules
      const blobLinked = linkManagedExtensionModuleGraph(
        { id: 'multi-demo', jsFile: 'index.js' },
        modules,
        'https://tavern.local',
        { urlMode: 'blob' },
      );
      expect(blobLinked.entryUrl.startsWith('blob:')).toBe(true);
      expect(blobLinked.blobUrls.length).toBe(9);
      for (const u of blobLinked.blobUrls) {
        expect(u.startsWith('blob:')).toBe(true);
        URL.revokeObjectURL(u);
      }

      // 2. Execute the full linked ESM module graph in Node ESM runtime
      const linked = linkManagedExtensionModuleGraph(
        { id: 'multi-demo', jsFile: './index.js' },
        modules,
        'https://tavern.local',
      );
      const executed = (await import(linked.entryUrl)) as {
        entryMeta: string;
        runAll: () => Promise<Record<string, unknown>>;
      };

      expect(executed.entryMeta).toBe(
        'https://tavern.local/scripts/extensions/third-party/multi-demo/index.js',
      );
      const out = await executed.runAll();
      expect(out).toEqual({
        charName: 'Amiya',
        headers: { 'Content-Type': 'application/json', 'X-Tavern-Test': '1' },
        displayVersion: '1.13.5',
        popupConfirm: 2,
        popupAffirmative: 1,
        promptInChat: 1,
        roleSystem: 0,
        panel: {
          sum: 42,
          viewMeta:
            'https://tavern.local/scripts/extensions/third-party/multi-demo/src/panel/view.js',
          templateUrl:
            'https://tavern.local/scripts/extensions/third-party/multi-demo/src/panel/panel.html',
        },
        subPkgDefault: 'SUBPKG_INDEX_OK',
        msgWithFrom: 'loaded from "bar"',
        reexported: {
          MAGIC_CODE: 'RHODES-42',
          EXTRA_FLAG: true,
          sharedMathMeta:
            'https://tavern.local/scripts/extensions/third-party/multi-demo/src/shared/math.js',
        },
        lazyVal: 'LAZY_OK',
        lazyMeta:
          'https://tavern.local/scripts/extensions/third-party/multi-demo/src/lazy-feature.js',
        cycle: 'B_SEES_A_OK',
        literalGuard: "import('./not-a-module.js') + import.meta.url",
        tpl: '<section data-ext="third-party/multi-demo" data-tpl="settings"></section>',
      });
    } finally {
      if (prevSt) g.SillyTavern = prevSt;
      else delete g.SillyTavern;
    }
  });

  it('handles multi-line license banners before imports, inline comments inside named imports, Unicode identifiers, minified re-exports, ST host default/star exports, cyclic default/star exports, and template dynamic import()', async () => {
    const g = globalThis as unknown as {
      SillyTavern?: { getContext: () => Record<string, unknown> };
    };
    const prevSt = g.SillyTavern;
    g.SillyTavern = {
      getContext: () => ({
        name2: 'Kaltsit',
        characterId: 7,
        saveSettingsDebounced: () => 'SAVED_OK',
      }),
    };

    try {
      const modules: Record<string, string> = {
        'index.js': [
          '/*!',
          ' * Multi-line license banner ending on the same line as ST host import',
          ' */ import defaultScript, {',
          '  getContext, // inline comment, with comma!',
          '  renderExtensionTemplateAsync as 渲染模板 // trailing comment without newline before brace',
          '} from "../../../../script.js";',
          'import*as stNs from"../../../extensions.js";',
          'import { 初始化面板 } from "./src/中文模块.js";',
          'import * as barrel from "./src/min-barrel.js";',
          'import { runAnonCycle } from "./src/cyc-entry.js";',
          'const methodGuard = { async import(v) { return `METHOD_${v}`; } };',
          'export async function verifyAdversarialCases(lang) {',
          '  const localeMod = await import(`./locales/${lang}.js`);',
          '  const viaMetaUrl = await import(new URL(`./locales/${lang}.js`, import.meta.url).href);',
          '  return {',
          '    viaDefaultProxy: defaultScript.saveSettingsDebounced(),',
          '    thisChid: stNs.this_chid,',
          '    hasTplFn: typeof 渲染模板 === "function",',
          '    cjk: 初始化面板(defaultScript.name2),',
          '    barrelCode: barrel.MIN_CODE,',
          '    barrelHostVer: barrel.displayVersion,',
          '    anonCycle: runAnonCycle(),',
          '    methodCall: await methodGuard.import("SAFE"),',
          '    localeTitle: localeMod.TITLE,',
          '    sameDynamicModule: localeMod.TITLE === viaMetaUrl.TITLE,',
          '  };',
          '}',
        ].join('\n'),
        'src/中文模块.js': [
          'export function 初始化面板(角色名) {',
          '  return `欢迎_${角色名}`;',
          '}',
        ].join('\n'),
        'src/constants.js': 'export const MAGIC_CODE = "MINIFIED_777";',
        'src/min-barrel.js': [
          'export{MAGIC_CODE as MIN_CODE}from"./constants.js";',
          'export*from"../../../extensions.js";',
        ].join(''),
        'src/cyc-entry.js': [
          'import { callAnonDefault, EXTRA_CYC } from "./cyc-leaf.js";',
          'export const EXTRA_FROM_ENTRY = "CYC_STAR_OK";',
          'export default function () {',
          '  return "ANON_DEFAULT_FN";',
          '}',
          'export function runAnonCycle() {',
          '  return `${callAnonDefault()}|${EXTRA_CYC}`;',
          '}',
        ].join('\n'),
        'src/cyc-leaf.js': [
          'import entryDefault from "./cyc-entry.js";',
          'export * from "./cyc-entry.js";',
          'export const EXTRA_CYC = "LEAF_OK";',
          'export function callAnonDefault() {',
          '  return entryDefault();',
          '}',
        ].join('\n'),
        'locales/zh-cn.js': 'export const TITLE = "罗德岛终端";',
      };

      const linked = linkManagedExtensionModuleGraph(
        { id: 'adv-demo', jsFile: 'index.js' },
        modules,
        'https://tavern.local',
      );
      const executed = (await import(linked.entryUrl)) as {
        verifyAdversarialCases: (lang: string) => Promise<Record<string, unknown>>;
      };
      const result = await executed.verifyAdversarialCases('zh-cn');
      expect(result).toEqual({
        viaDefaultProxy: 'SAVED_OK',
        thisChid: 7,
        hasTplFn: true,
        cjk: '欢迎_Kaltsit',
        barrelCode: 'MINIFIED_777',
        barrelHostVer: '1.13.5',
        anonCycle: 'ANON_DEFAULT_FN|LEAF_OK',
        methodCall: 'METHOD_SAFE',
        localeTitle: '罗德岛终端',
        sameDynamicModule: true,
      });
    } finally {
      if (prevSt) g.SillyTavern = prevSt;
      else delete g.SillyTavern;
    }
  });
});

describe('managed ST extensions: MCP readModules/readFile & createStApiFetch static proxy + 400 traversal defense', () => {
  it('serves extension HTML templates, i18n JSON, and binary icons via createStApiFetch while blocking path traversal with 400', async () => {
    vi.resetModules();
    const dataDir = makeTempDir('tavern-ext-static-proxy-');
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));

    const preStorage = new TavernStorage(dataDir);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xcafebabe]);
    preStorage.installManagedExtensionFiles(
      [
        {
          name: 'manifest.json',
          content: JSON.stringify({
            display_name: 'Template & i18n Demo',
            version: '1.0.0',
            js: 'index.js',
            css: 'style.css',
          }),
        },
        { name: 'index.js', content: 'import { helper } from "./src/helper.js"; helper();' },
        { name: 'src/helper.js', content: 'export const helper = () => 1;' },
        { name: 'style.css', content: '.tpl-demo { color: #fff; }' },
        { name: 'settings.html', content: '<div class="ext-settings">扩展设置面板</div>' },
        { name: 'i18n/zh-cn.json', content: JSON.stringify({ greeting: '你好，博士' }) },
        { name: 'assets/icon.png', content: pngBytes.toString('base64'), encoding: 'base64' },
      ],
      'tpl-i18n-demo',
    );
    fs.writeFileSync(path.join(dataDir, 'top-secret.json'), '{"secret":"never-read"}', 'utf8');

    // Direct storage traversal check throws ManagedExtensionPathTraversalError
    expect(() =>
      preStorage.readManagedExtensionStaticFile('tpl-i18n-demo', '../../top-secret.json'),
    ).toThrow(ManagedExtensionPathTraversalError);
    expect(() =>
      preStorage.readManagedExtensionStaticFile('tpl-i18n-demo', '.tavern-source.json'),
    ).toThrow(ManagedExtensionPathTraversalError);

    const serverModule = await import('../src/agy/mcp-server.js');
    const client = new Client({ name: 'managed-ext-proxy-test', version: '1.0.0' });
    routeAppToolCalls(client);
    const [hostTransport, appTransport] = InMemoryTransport.createLinkedPair();

    try {
      await serverModule.server.connect(hostTransport);
      await client.connect(appTransport);

      const appRpc: AppRpcClient = {
        callServerTool: async (params) =>
          (await client.callTool({
            name: params.name,
            arguments: params.arguments,
          })) as unknown as AppToolResult,
      };

      // Verify `readModules` RPC returns all JS modules + CSS
      const modRes = await callAppTool(appRpc, 'story_app_managed_extension', {
        action: 'readModules',
        id: 'tpl-i18n-demo',
      });
      expect(modRes.isError).toBeFalsy();
      const modSc = modRes.structuredContent as {
        ok: boolean;
        entryJsFile: string;
        modules: Record<string, string>;
        css: string;
      };
      expect(modSc.ok).toBe(true);
      expect(modSc.entryJsFile).toBe('index.js');
      expect(Object.keys(modSc.modules).sort()).toEqual(['index.js', 'src/helper.js']);
      expect(modSc.css).toContain('.tpl-demo');

      const fakeOriginal = (async () => new Response('passthrough', { status: 418 })) as typeof fetch;
      const stFetch = createStApiFetch(
        fakeOriginal,
        {
          getApp: () => appRpc,
          readWorldInfo: async () => null,
          saveWorldInfo: async () => {},
          getActiveCard: () => null,
          getChatSlots: () => [],
          getChatBuffer: () => [],
        },
        'http://127.0.0.1:43123/',
      );

      // 1. Leading slash `/scripts/extensions/third-party/<id>/settings.html`
      const htmlRes = await stFetch('/scripts/extensions/third-party/tpl-i18n-demo/settings.html');
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('Content-Type')).toContain('text/html');
      expect(await htmlRes.text()).toBe('<div class="ext-settings">扩展设置面板</div>');

      // 2. Synthetic `https://tavern.local` origin (even when baseUrl is http://127.0.0.1:43123/)
      const i18nRes = await stFetch(
        'https://tavern.local/scripts/extensions/third-party/tpl-i18n-demo/i18n/zh-cn.json',
      );
      expect(i18nRes.status).toBe(200);
      expect(i18nRes.headers.get('Content-Type')).toContain('application/json');
      expect(await i18nRes.json()).toEqual({ greeting: '你好，博士' });

      // 3. Relative path & `/scripts/extensions/<id>/<relPath>` shorthand with binary PNG
      const iconRes = await stFetch('scripts/extensions/tpl-i18n-demo/assets/icon.png');
      expect(iconRes.status).toBe(200);
      expect(iconRes.headers.get('Content-Type')).toBe('image/png');
      expect(Buffer.from(await iconRes.arrayBuffer())).toEqual(pngBytes);

      // 4. Non-existent file inside extension returns 404
      const missingRes = await stFetch(
        'https://tavern.local/scripts/extensions/third-party/tpl-i18n-demo/missing.html',
      );
      expect(missingRes.status).toBe(404);

      // 5. Path traversal attempts MUST return 400
      for (const evilUrl of [
        '/scripts/extensions/third-party/tpl-i18n-demo/../../top-secret.json',
        'https://tavern.local/scripts/extensions/third-party/tpl-i18n-demo/%2e%2e/%2e%2e/top-secret.json',
        '/scripts/extensions/third-party/tpl-i18n-demo/..%5ctop-secret.json',
        'scripts/extensions/tpl-i18n-demo/../other/manifest.json',
        '/scripts/extensions/third-party/tpl-i18n-demo/.tavern-source.json',
      ]) {
        const blocked = await stFetch(evilUrl);
        expect(blocked.status, `expected 400 for ${evilUrl}`).toBe(400);
      }

      // Direct RPC `readFile` traversal also returns status 400
      const rpcBlocked = await callAppTool(appRpc, 'story_app_managed_extension', {
        action: 'readFile',
        id: 'tpl-i18n-demo',
        relPath: '../top-secret.json',
      });
      expect(rpcBlocked.isError).toBe(true);
      expect((rpcBlocked.structuredContent as { status?: number })?.status).toBe(400);

      // 6. Custom WebView scheme (`vscode-webview://<host>/...` where `URL.origin === "null"`) & nested folder local import
      preStorage.installManagedExtensionFiles(
        [
          {
            name: 'My-Widget-main/manifest.json',
            content: JSON.stringify({
              display_name: 'Nested Folder Widget',
              version: 'v1.4.0',
              js: 'index.js',
            }),
          },
          { name: 'My-Widget-main/index.js', content: 'export const ok = 1;' },
          { name: 'My-Widget-main/templates/popup.html', content: '<p>Popup Ready</p>' },
        ],
        'My-Widget-main',
      );
      const webviewFetch = createStApiFetch(
        fakeOriginal,
        {
          getApp: () => appRpc,
          readWorldInfo: async () => null,
          saveWorldInfo: async () => {},
          getActiveCard: () => null,
          getChatSlots: () => [],
          getChatBuffer: () => [],
        },
        'vscode-webview://1a2b3c4d/index.html',
      );
      const webviewRes = await webviewFetch(
        'vscode-webview://1a2b3c4d/scripts/extensions/third-party/My-Widget/templates/popup.html',
      );
      expect(webviewRes.status).toBe(200);
      expect(await webviewRes.text()).toBe('<p>Popup Ready</p>');

      // 7. SSR render verification of ManagedExtensionsSettings GUI badges & batch update controls
      const htmlMarkup = renderToStaticMarkup(
        React.createElement(ManagedExtensionsSettings, {
          extensions: [
            {
              id: 'tpl-i18n-demo',
              displayName: 'Template & i18n Demo',
              version: 'v1.0.0',
              jsFile: 'index.js',
              enabled: true,
              sizeBytes: 4096,
              moduleCount: 5,
              repoUrl: 'https://github.com/Alice/tpl-i18n-demo',
              commitSha: '9e731e6abcdef0123456789abcdef01234567890',
            },
          ],
          hostMountEnabled: true,
          loadedIds: ['tpl-i18n-demo'],
          errors: {},
          updateChecks: {
            'tpl-i18n-demo': {
              id: 'tpl-i18n-demo',
              checkable: true,
              hasUpdate: true,
              currentVersion: 'v1.0.0',
              remoteVersion: 'v1.2.0',
            },
          },
          onToggle: async () => {},
          onInstallUrl: async () => true,
          onCheckUpdates: async () => {},
          onUpdateExtension: async () => {},
          onUpdateAll: async () => {},
          onDelete: async () => {},
        }),
      );
      expect(htmlMarkup).toContain('🌐 按地址安装');
      expect(htmlMarkup).toContain('🔄 检查更新');
      expect(htmlMarkup).toContain('⬆️ 全部更新 (1)');
      expect(htmlMarkup).toContain('5 模块');
      expect(htmlMarkup).toContain('@9e731e6');
      expect(htmlMarkup).toContain('有更新 → v1.2.0');
      expect(htmlMarkup).not.toContain('vv1.2.0');
      expect(htmlMarkup).toContain('新导入扩展默认未启用，可按需勾选；如需停用全部扩展与宿主挂载，可关闭上方总开关');

      const disabledHostMarkup = renderToStaticMarkup(
        React.createElement(ManagedExtensionsSettings, {
          extensions: [
            {
              id: 'tpl-i18n-demo',
              displayName: 'Template & i18n Demo',
              version: 'v1.0.0',
              jsFile: 'index.js',
              enabled: true,
              sizeBytes: 4096,
            },
          ],
          hostMountEnabled: false,
          loadedIds: [],
          errors: {},
          onToggle: async () => {},
        }),
      );
      expect(disabledHostMarkup).toContain('当前总开关处于关闭状态，已勾选的扩展暂不会加载运行');
    } finally {
      await client.close();
      await serverModule.server.close();
    }
  });

  it('rejects ZIP64 sentinel fields and out-of-bounds local header data offsets in extractZipBufferSafe', () => {
    const baseZip = buildTestZipBuffer([
      { name: 'manifest.json', content: '{"display_name":"ZipHardening","js":"index.js"}' },
      { name: 'index.js', content: 'export const ok = 1;' },
    ]);
    const cdStart = baseZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdStart).toBeGreaterThan(0);

    // 1. ZIP64 sentinel in compSize, uncompSize, or localHeaderOffset
    for (const offset of [20, 24, 42]) {
      const mutated = Buffer.from(baseZip);
      mutated.writeUInt32LE(0xffffffff, cdStart + offset);
      expect(() => extractZipBufferSafe(mutated)).toThrow(/ZIP64/);
    }

    // 2. Out-of-bounds dataStart pushed past zipBuf.length via local header extraLen
    const badDataStart = Buffer.from(baseZip);
    badDataStart.writeUInt16LE(0xffff, 28);
    expect(() => extractZipBufferSafe(badDataStart)).toThrow(/越界/);

    // 3. Out-of-bounds dataStart + compSize > zipBuf.length
    const badCompRange = Buffer.from(baseZip);
    badCompRange.writeUInt32LE(baseZip.length + 100, cdStart + 20);
    expect(() => extractZipBufferSafe(badCompRange)).toThrow(/越界/);

    // 4. Embedded Windows drive-letter path segments are safely filtered out
    const driveZip = buildTestZipBuffer([
      { name: 'manifest.json', content: '{"display_name":"DriveFilter","js":"index.js"}' },
      { name: 'index.js', content: 'export const ok = 1;' },
      { name: 'foo/C:/evil.js', content: 'console.log("bad");' },
    ]);
    const extracted = extractZipBufferSafe(driveZip);
    expect(extracted.map((e) => e.relPath).sort()).toEqual(['index.js', 'manifest.json']);
  });

  it('blocks intermediate symlink/junction directory escapes across static file, asset, and module bundle reads', () => {
    const dataDir = makeTempDir('tavern-ext-symlink-dir-');
    const storage = new TavernStorage(dataDir);
    fs.writeFileSync(path.join(dataDir, 'top-secret.json'), '{"secret":true}', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'outside.js'), 'export const stolen = 1;', 'utf8');

    storage.installManagedExtensionFiles(
      [
        {
          name: 'manifest.json',
          content: JSON.stringify({ display_name: 'Demo', version: '1.0.0', js: 'index.js' }),
        },
        { name: 'index.js', content: 'export const ok = 1;' },
      ],
      'demo-ext',
    );
    const extDir = path.join(dataDir, 'managed-extensions', 'demo-ext');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(dataDir, path.join(extDir, 'sub'), linkType);

    // Leaf file `top-secret.json` is regular, but parent directory `sub` escapes `extDir`
    expect(() =>
      storage.readManagedExtensionStaticFile('demo-ext', 'sub/top-secret.json'),
    ).toThrow(ManagedExtensionPathTraversalError);

    // Manifest `js` pointing through a symlinked/junctioned subdir outside `extDir` must be rejected
    const evilExtDir = path.join(dataDir, 'managed-extensions', 'evil-link-ext');
    fs.mkdirSync(evilExtDir, { recursive: true });
    fs.symlinkSync(dataDir, path.join(evilExtDir, 'link'), linkType);
    fs.writeFileSync(
      path.join(evilExtDir, 'manifest.json'),
      JSON.stringify({ display_name: 'Evil Link', js: 'link/outside.js' }),
      'utf8',
    );
    expect(storage.listManagedExtensions().some((e) => e.id === 'evil-link-ext')).toBe(false);
    expect(storage.getManagedExtensionAssets('evil-link-ext')).toBeNull();
    expect(storage.getManagedExtensionModuleBundle('evil-link-ext')).toBeNull();
  });

  it('serves percent/hash static filenames without double URL-decoding, resolves peeled annotated Git tags, preserves direct URL sources over homePage, and links /scripts/extensions/<id> + CRLF continuations', async () => {
    // 1. Direct static file read + createStApiFetch proxy with literal `%` and `#` filenames
    vi.resetModules();
    const dataDir = makeTempDir('tavern-ext-edge-fixes-');
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));

    const storage = new TavernStorage(dataDir);
    storage.installManagedExtensionFiles(
      [
        {
          name: 'manifest.json',
          content: JSON.stringify({
            display_name: 'Edge Fix Ext',
            version: '1.0.0',
            js: 'index.js',
          }),
        },
        { name: 'index.js', content: 'export const ok = 1;' },
        { name: 'assets/100%_done.html', content: '<p>100% done</p>' },
        { name: 'assets/a%20b.json', content: '{"literalPercent":true}' },
        { name: 'assets/panel#1.html', content: '<p>hash panel</p>' },
      ],
      'edge-fix-ext',
    );

    const serverModule = await import('../src/agy/mcp-server.js');
    const client = new Client({ name: 'managed-ext-edge-test', version: '1.0.0' });
    routeAppToolCalls(client);
    const [hostTransport, appTransport] = InMemoryTransport.createLinkedPair();
    try {
      await serverModule.server.connect(hostTransport);
      await client.connect(appTransport);
      const appRpc: AppRpcClient = {
        callServerTool: async (params) =>
          (await client.callTool({
            name: params.name,
            arguments: params.arguments,
          })) as unknown as AppToolResult,
      };
      const stFetch = createStApiFetch(
        (async () => new Response('passthrough', { status: 418 })) as typeof fetch,
        {
          getApp: () => appRpc,
          readWorldInfo: async () => null,
          saveWorldInfo: async () => {},
          getActiveCard: () => null,
          getChatSlots: () => [],
          getChatBuffer: () => [],
        },
        'http://127.0.0.1:43123/',
      );

      const pctRes = await stFetch(
        '/scripts/extensions/third-party/edge-fix-ext/assets/100%25_done.html',
      );
      expect(pctRes.status).toBe(200);
      expect(await pctRes.text()).toBe('<p>100% done</p>');

      const litRes = await stFetch(
        '/scripts/extensions/third-party/edge-fix-ext/assets/a%2520b.json',
      );
      expect(litRes.status).toBe(200);
      expect(await litRes.json()).toEqual({ literalPercent: true });

      const hashRes = await stFetch(
        '/scripts/extensions/third-party/edge-fix-ext/assets/panel%231.html',
      );
      expect(hashRes.status).toBe(200);
      expect(await hashRes.text()).toBe('<p>hash panel</p>');
    } finally {
      await client.close();
      await serverModule.server.close();
    }

    // 2. Annotated Git tag resolves peeled `^{}` commit SHA (no permanent false-positive update)
    const peeledCommitSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const tagObjectSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const tagCheck = await checkRemoteExtensionUpdate(
      {
        id: 'tag-ext',
        displayName: 'Tag Ext',
        version: '1.0.0',
        jsFile: 'index.js',
        enabled: false,
        sizeBytes: 10,
        sourceType: 'git',
        repoUrl: 'https://github.com/Alice/tag-ext',
        branch: 'v1.0.0',
        commitSha: peeledCommitSha,
      },
      {
        dnsLookup: publicDnsLookup,
        gitExec: async () => ({
          stdout: `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledCommitSha}\trefs/tags/v1.0.0^{}\n`,
          stderr: '',
        }),
        httpsRequestOnce: async () => ({ statusCode: 404, headers: {}, body: Buffer.alloc(0) }),
      },
    );
    expect(tagCheck).toMatchObject({
      id: 'tag-ext',
      checkable: true,
      hasUpdate: false,
      remoteCommitSha: peeledCommitSha,
    });

    // 3. Direct zip-url install with manifest.homePage keeps downloadUrl + ETag (never hijacked to GitHub)
    let zipEtag = '"zip-v1"';
    let zipVer = '1.0.0';
    const zipWithHomeTransport: SingleHopHttpsRequestFn = async (url, opts) => {
      if (url.href === 'https://cdn.example.com/releases/zip-home.zip') {
        const body =
          opts.method === 'HEAD'
            ? Buffer.alloc(0)
            : buildTestZipBuffer([
                {
                  name: 'manifest.json',
                  content: JSON.stringify({
                    display_name: 'Zip With Home',
                    version: zipVer,
                    js: 'index.js',
                    homePage: 'https://github.com/Alice/zip-home-repo',
                  }),
                },
                { name: 'index.js', content: `export const v = ${JSON.stringify(zipVer)};` },
              ]);
        return {
          statusCode: 200,
          headers: { etag: zipEtag, 'content-type': 'application/zip' },
          body,
        };
      }
      throw new Error(`unexpected remote access to ${url.href}`);
    };
    const installedZipHome = await storage.installManagedExtensionFromUrl(
      'https://cdn.example.com/releases/zip-home.zip',
      {
        dnsLookup: publicDnsLookup,
        httpsRequestOnce: zipWithHomeTransport,
        gitExec: async () => {
          throw new Error('git must not be invoked for zip-url source');
        },
      },
    );
    expect(installedZipHome.info.sourceType).toBe('zip-url');
    expect(installedZipHome.info.downloadUrl).toBe('https://cdn.example.com/releases/zip-home.zip');
    expect(installedZipHome.info.repoUrl).toBeUndefined();

    zipEtag = '"zip-v2"';
    zipVer = '1.1.0';
    const zipHomeCheck = await storage.checkManagedExtensionUpdates(installedZipHome.info.id, {
      dnsLookup: publicDnsLookup,
      httpsRequestOnce: zipWithHomeTransport,
      gitExec: async () => {
        throw new Error('git must not be invoked for zip-url check');
      },
    });
    expect(zipHomeCheck[0]).toMatchObject({ checkable: true, hasUpdate: true });
    const updatedZipHome = await storage.updateManagedExtension(installedZipHome.info.id, {
      dnsLookup: publicDnsLookup,
      httpsRequestOnce: zipWithHomeTransport,
      gitExec: async () => {
        throw new Error('git must not be invoked for zip-url update');
      },
    });
    expect(updatedZipHome.version).toBe('1.1.0');
    expect(updatedZipHome.sourceType).toBe('zip-url');

    // 4. Root-relative `/scripts/extensions/<id>/...` & Windows CRLF string continuations in ESM linker
    const linked = linkManagedExtensionModuleGraph(
      { id: 'edge-esm', jsFile: 'index.js' },
      {
        'index.js': [
          'import { subVal } from "/scripts/extensions/edge-esm/src/sub.js";',
          'const crlfStr = "hello \\\r\nimport { fake } from \'./missing.js\'";',
          'export const result = { subVal, crlfStr };',
        ].join('\r\n'),
        'src/sub.js': 'export const subVal = "SHORT_ROOT_OK";',
      },
      'https://tavern.local',
    );
    const executed = (await import(linked.entryUrl)) as {
      result: { subVal: string; crlfStr: string };
    };
    expect(executed.result.subVal).toBe('SHORT_ROOT_OK');
    expect(executed.result.crlfStr).toContain("import { fake } from './missing.js'");
  });
});
