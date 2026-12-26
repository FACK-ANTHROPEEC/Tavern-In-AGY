import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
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
  isClashFakeIpAddress,
  parseExtensionInstallUrl,
  parseWindowsRegistryProxyOutput,
  resolveOutboundHttpsProxyUrl,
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
  disposeManagedExtensionGraph,
  executeManagedExtensionModuleGraph,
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

    // Literal 198.18.0.0/15 IP remains blocked, while public domain DNS resolving to Clash/Mihomo
    // TUN Fake-IP (198.18.0.0/15) is permitted unless mixed with a real private/loopback IP.
    expect(isClashFakeIpAddress('198.18.0.42')).toBe(true);
    expect(isClashFakeIpAddress('::ffff:198.19.1.5')).toBe(true);
    expect(isClashFakeIpAddress('127.0.0.1')).toBe(false);
    await expect(
      assertSafeRemoteExtensionUrl('https://198.18.0.1/ext.zip', { dnsLookup: publicDnsLookup }),
    ).rejects.toThrow(/安全拦截/);
    const fakeIpAllowed = await assertSafeRemoteExtensionUrl('https://github.com/Alice/ext', {
      dnsLookup: async () => [{ address: '198.18.0.42', family: 4 }],
    });
    expect(fakeIpAllowed.addresses).toEqual(['198.18.0.42']);
    await expect(
      assertSafeRemoteExtensionUrl('https://mixed-fakeip.example.com/ext.zip', {
        dnsLookup: async () => [
          { address: '198.18.0.42', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
      }),
    ).rejects.toThrow(/安全拦截/);

    // Outbound HTTP/HTTPS proxy resolution respects NO_PROXY and allows skipping local DNS only
    // for validated public HTTPS hostnames (still blocking localhost & literal private IPs).
    expect(
      resolveOutboundHttpsProxyUrl(new URL('https://github.com/Alice/ext'), {
        HTTPS_PROXY: 'http://127.0.0.1:7897',
        NO_PROXY: 'localhost,127.0.0.1,.internal.corp',
      })?.toString(),
    ).toBe('http://127.0.0.1:7897/');
    expect(
      resolveOutboundHttpsProxyUrl(new URL('https://git.internal.corp/a/b'), {
        HTTPS_PROXY: 'http://127.0.0.1:7897',
        NO_PROXY: 'localhost,.internal.corp',
      }),
    ).toBeNull();
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7897');
    vi.stubEnv('NO_PROXY', 'localhost,127.0.0.1');
    const proxyBypass = await assertSafeRemoteExtensionUrl('https://github.com/Alice/ext', {
      allowProxyBypassDns: true,
    });
    expect(proxyBypass.addresses).toEqual([]);
    await expect(
      assertSafeRemoteExtensionUrl('https://localhost/ext.zip', { allowProxyBypassDns: true }),
    ).rejects.toThrow(/安全拦截/);
    await expect(
      assertSafeRemoteExtensionUrl('https://127.0.0.1/ext.zip', { allowProxyBypassDns: true }),
    ).rejects.toThrow(/安全拦截/);
    vi.unstubAllEnvs();

    // Windows System Proxy registry output parser (Clash / v2rayN)
    expect(
      parseWindowsRegistryProxyOutput(
        [
          'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
          '    ProxyEnable    REG_DWORD    0x1',
          '    ProxyServer    REG_SZ    127.0.0.1:7897',
          '    ProxyOverride    REG_SZ    localhost;127.*;<local>',
        ].join('\r\n'),
      ),
    ).toEqual({
      httpProxyUrl: 'http://127.0.0.1:7897/',
      proxyOverride: 'localhost;127.*;<local>',
    });
    expect(
      parseWindowsRegistryProxyOutput(
        [
          '    ProxyEnable    REG_DWORD    0x1',
          '    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080',
        ].join('\r\n'),
      ),
    ).toEqual({
      httpProxyUrl: 'http://127.0.0.1:8443/',
      proxyOverride: undefined,
    });
    expect(
      parseWindowsRegistryProxyOutput(
        [
          '    ProxyEnable    REG_DWORD    0x0',
          '    ProxyServer    REG_SZ    127.0.0.1:7897',
        ].join('\r\n'),
      ),
    ).toBeNull();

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

describe('managed ST extensions: ES2024 inline-script export rewriter, lazy dynamic imports & UI overflow safety', () => {
  it('rewrites all ES2024 top-level export forms strictly at braceDepth === 0, strips sourceMappingURL comments, and keeps dynamic imports strictly lazy', async () => {
    const modules: Record<string, string> = {
      'index.js': [
        '// export const fakeInLineComment = 1;',
        '/* export default "fakeInBlockComment"; */',
        'const strGuard = "export const fakeInStr = 1; //# sourceMappingURL=keep-in-string.map";',
        'const tmplGuard = `export default ${1 + 2} export const fakeInTmpl = 3;`;',
        'const reGuard = /export const fakeInRegex/;',
        'const objProp = { export: 1, nested() { return this.export; } };',
        'const dotRead = objProp.export + (objProp?.export ?? 0);',
        'import*as depNs from"./dep.js";',
        'import { "kebab-exp" as kebabFromDep } from "./dep.js";',
        'export const single = 10;',
        'export const multiA = 1, multiB = (x, y) => ({ x, y }), multiC = /a,b/g;',
        'export let uninitLet, initLet = 2;',
        'export var { a: renamedA, b = 3, nested: [arrFirst, , [arrDeep, ...arrRest] = [4, 5, 6]], ["comp-k"]: compVal, ...objRest } = { a: 10, nested: [7, 8, [9, 10, 11]], "comp-k": 12, extra: 13 };',
        'export const{minA,minB}={minA:100,minB:200};',
        'export let[minArr0,,...minArrRest]=[1,2,3,4];',
        'export function syncFn() { return single; }',
        'export async function asyncFn() { return initLet; }',
        'export function* genFn() { yield 1; }',
        'export async function* asyncGenFn() { yield 2; }',
        'export class MyWidget { ok() { return true; } }',
        'export * from "./dep.js";',
        'export*as minStarNs from"./dep.js";',
        'export { depVal as aliasedDepVal, default as depDefaultVal } from "./dep.js";',
        'const locA = 55, locB = 66;',
        'export{locA as minLocA,locB};',
        'export default async () => ({ dotRead, strGuard, tmplGuard, reGuard: reGuard.source, kebabFromDep, depNs });',
        'export async function loadLazy(name) {',
        '  const m1 = await import("./lazy-only.js");',
        '  const m2 = await import(`./locales/${name}.js`);',
        '  return { m1, m2 };',
        '}',
        '//# sourceMappingURL=index.js.map',
      ].join('\n'),
      'dep.js': [
        'export const depVal = "DEP_VAL";',
        'const k = "KEBAB_VAL";',
        'export { k as "kebab-exp" };',
        'export default class extends Array {}',
      ].join('\n'),
      'lazy-only.js': 'export const lazyFlag = "LAZY_LOADED";',
      'locales/en.js': 'export const locale = "EN";',
      // Unrelated broken repo file (missing import + syntax error) must NEVER break boot!
      'tests/broken.test.js': 'import { nope } from "./definitely-missing-dep.js";\nconst broken = {{{;',
    };

    const inlineLinked = linkManagedExtensionModuleGraph(
      { id: 'es2024-check', jsFile: 'index.js' },
      modules,
      'https://tavern.local',
      { urlMode: 'inline-script' },
    );
    try {
      expect(inlineLinked.urlMode).toBe('inline-script');
      expect(inlineLinked.blobUrls).toEqual([]);
      expect(inlineLinked.eagerPostOrder).toEqual(['dep.js', 'index.js']);
      expect(inlineLinked.rewrittenModules['lazy-only.js']).toBeUndefined();
      expect(inlineLinked.rewrittenModules['locales/en.js']).toBeUndefined();
      expect(inlineLinked.rewrittenModules['tests/broken.test.js']).toBeUndefined();

      const indexCode = inlineLinked.rewrittenModules['index.js'];
      const depCode = inlineLinked.rewrittenModules['dep.js'];

      // Trailing sourceMappingURL comment stripped, string literal preserved, unique sourceURL appended
      expect(indexCode).not.toContain('//# sourceMappingURL=index.js.map');
      expect(indexCode).toContain('//# sourceMappingURL=keep-in-string.map');
      expect(indexCode).toContain('//# sourceURL=tavern-ext://es2024-check/index.js?run=');

      // Non-code and member-access `export` occurrences must remain intact
      expect(indexCode).toContain('const objProp = { export: 1');
      expect(indexCode).toContain('objProp.export + (objProp?.export ?? 0)');
      expect(indexCode).toContain('fakeInStr = 1');

      // Verify live getters were registered for every top-level export (including destructuring & multi-declarators)
      for (const expectedExport of [
        'single',
        'multiA',
        'multiB',
        'multiC',
        'uninitLet',
        'initLet',
        'renamedA',
        'b',
        'arrFirst',
        'arrDeep',
        'arrRest',
        'compVal',
        'objRest',
        'minA',
        'minB',
        'minArr0',
        'minArrRest',
        'syncFn',
        'asyncFn',
        'genFn',
        'asyncGenFn',
        'MyWidget',
        'minStarNs',
        'aliasedDepVal',
        'depDefaultVal',
        'minLocA',
        'locB',
        'default',
        'loadLazy',
      ]) {
        expect(indexCode, `missing getter for ${expectedExport}`).toContain(
          `__TAVERN_EXPORT_GET__(${JSON.stringify(expectedExport)},`,
        );
      }

      // Property key names (`a`, `nested`) in `{ a: renamedA, nested: [...] }` must NOT be exported
      expect(indexCode).not.toContain('__TAVERN_EXPORT_GET__("a",');
      expect(indexCode).not.toContain('__TAVERN_EXPORT_GET__("nested",');

      // Anonymous subclass `export default class extends Array {}` must get synthetic class name
      expect(depCode).toContain('class __tavern_default_export__ extends Array {}');
      expect(depCode).toContain('__TAVERN_EXPORT_GET__("default", () => __tavern_default_export__)');
      expect(depCode).toContain('__TAVERN_EXPORT_GET__("kebab-exp", () => k)');

      // Rewritten modules must have valid JS syntax (no stray `export`/`import` declarations inside `try {}`)
      expect(() => new Function(`async () => {\n${depCode}\n}`)).not.toThrow();
      expect(() => new Function(`async () => {\n${indexCode}\n}`)).not.toThrow();
    } finally {
      disposeManagedExtensionGraph(inlineLinked.graphId);
    }

    // Also verify Node `data` mode stays strictly lazy with `tests/broken.test.js` present and memoizes lazy imports
    let lazyEvalCount = 0;
    const g = globalThis as unknown as { __tavernNodeLazyCounter__?: () => number };
    g.__tavernNodeLazyCounter__ = () => ++lazyEvalCount;
    const nodeExec = await executeManagedExtensionModuleGraph(
      { id: 'node-lazy-check', jsFile: 'index.js' },
      {
        'index.js': [
          'export const booted = true;',
          'export async function loadTwice(lang) {',
          '  const [a, b] = await Promise.all([import("./lazy.js"), import("./lazy.js")]);',
          '  const l1 = await import(`./locales/${lang}.js`);',
          '  const l2 = await import(`./locales/${lang}.js`);',
          '  return { sameLazy: a === b, count: a.count, sameLocale: l1 === l2, title: l1.title };',
          '}',
        ].join('\n'),
        'lazy.js': 'export const count = globalThis.__tavernNodeLazyCounter__();',
        'locales/zh.js': 'export const title = "中文界面";',
        'tests/broken.test.js': 'import "./nonexistent.js"; const broken = {{{;',
      },
      'https://tavern.local',
    );
    try {
      expect(nodeExec.urlMode).toBe('data');
      expect(nodeExec.namespace.booted).toBe(true);
      expect(lazyEvalCount).toBe(0);
      const loadTwice = nodeExec.namespace.loadTwice as (lang: string) => Promise<Record<string, unknown>>;
      const lazyRes = await loadTwice('zh');
      expect(lazyRes).toEqual({
        sameLazy: true,
        count: 1,
        sameLocale: true,
        title: '中文界面',
      });
      expect(lazyEvalCount).toBe(1);
    } finally {
      nodeExec.dispose();
      delete g.__tavernNodeLazyCounter__;
    }

    // Verify ManagedExtensionsSettings applies word-break / overflow-wrap styles to long unbreakable error URLs
    const longUrlErr = `TypeError: Failed to fetch dynamically imported module: blob:https://aaaaaaaaaaaa.scf.usercontent.goog/${'f'.repeat(160)}`;
    const errMarkup = renderToStaticMarkup(
      React.createElement(ManagedExtensionsSettings, {
        extensions: [
          {
            id: 'yuzi-demo',
            displayName: 'Yuzi Phone',
            version: '1.0.0',
            jsFile: 'dist/yuzi-phone.bundle.js',
            enabled: true,
            sizeBytes: 2048000,
          },
        ],
        hostMountEnabled: true,
        loadedIds: [],
        errors: { 'yuzi-demo': longUrlErr },
        onToggle: async () => {},
      }),
    );
    expect(errMarkup).toContain('overflow-wrap:anywhere');
    expect(errMarkup).toContain('word-break:break-word');
    expect(errMarkup).toContain('max-width:100%');
    expect(errMarkup).toContain('min-width:0');
  });

  it('guards $import/Unicode identifiers, keyword-named member ASI, prefix ++/-- ASI, float/exponent destructuring keys, and ES2022 quoted re-export names in both inline-script and data modes', async () => {
    const modules: Record<string, string> = {
      'index.js': [
        'function $import(v) { return `DOLLAR_${v}`; }',
        'function foo$import(v) { return `FOO_DOLLAR_${v}`; }',
        'function 中文import(v) { return `CJK_${v}`; }',
        'const obj = { import: { meta: { url: "OBJ_META_URL" } } };',
        'const urlHolder = { import: { meta: { url$foo: "SUFFIX_OK" } } };',
        'const map = new Map();',
        'export const del = map.delete',
        'let privateA = 1, privateB = 2',
        'let counter = 0;',
        'function sideFn() { return 1; }',
        'export const beforeIncStmt = 1',
        '++counter, sideFn()',
        'const numObj = { "0.5": "HALF", "100": "HUNDRED", tail: "TAIL" };',
        'export const { .5: half, 1e+2: hundred, tail } = numObj;',
        'const arg = "val";',
        'export const guardResults = {',
        '  r1: $import(arg),',
        '  r2: foo$import(arg),',
        '  r3: 中文import(arg),',
        '  r4: $import("./sub.js"),',
        '  r5: obj.import.meta.url,',
        '  r6: urlHolder.import.meta.url$foo,',
        '  sum: privateA + privateB + counter,',
        '};',
        'export { "kebab-in" as "kebab-out" } from "./sub.js";',
        'export * as "ns-kebab" from "./sub.js";',
      ].join('\n'),
      'sub.js': 'const k = "KEBAB_OK"; export { k as "kebab-in" }; export const subVal = 7;',
    };

    // 1. Check inline-script compilation output
    const inlineLinked = linkManagedExtensionModuleGraph(
      { id: 'adv-syntax-guard', jsFile: 'index.js' },
      modules,
      'https://tavern.local',
      { urlMode: 'inline-script' },
    );
    try {
      const code = inlineLinked.rewrittenModules['index.js'];
      expect(code).not.toContain('__TAVERN_DYN_IMPORT__');
      expect(code).toContain('r5: obj.import.meta.url,');
      expect(code).toContain('r6: urlHolder.import.meta.url$foo,');
      expect(code).not.toContain('__TAVERN_EXPORT_GET__("privateB",');
      expect(code).not.toContain('__TAVERN_EXPORT_GET__("sideFn",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("del",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("beforeIncStmt",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("half",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("hundred",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("tail",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("kebab-out",');
      expect(code).toContain('__TAVERN_EXPORT_GET__("ns-kebab",');
      expect(() => new Function(`async () => {\n${code}\n}`)).not.toThrow();
    } finally {
      disposeManagedExtensionGraph(inlineLinked.graphId);
    }

    // 2. Execute in Node `data` mode to verify runtime parity (including cyclic quoted re-exports)
    const nodeExec = await executeManagedExtensionModuleGraph(
      { id: 'adv-syntax-data', jsFile: 'index.js' },
      modules,
      'https://tavern.local',
    );
    try {
      expect(nodeExec.namespace.guardResults).toEqual({
        r1: 'DOLLAR_val',
        r2: 'FOO_DOLLAR_val',
        r3: 'CJK_val',
        r4: 'DOLLAR_./sub.js',
        r5: 'OBJ_META_URL',
        r6: 'SUFFIX_OK',
        sum: 4,
      });
      expect(nodeExec.namespace.half).toBe('HALF');
      expect(nodeExec.namespace.hundred).toBe('HUNDRED');
      expect(nodeExec.namespace.tail).toBe('TAIL');
      expect(nodeExec.namespace['kebab-out']).toBe('KEBAB_OK');
      expect((nodeExec.namespace['ns-kebab'] as Record<string, unknown>).subVal).toBe(7);
      expect('privateB' in nodeExec.namespace).toBe(false);
      expect('sideFn' in nodeExec.namespace).toBe(false);
    } finally {
      nodeExec.dispose();
    }
  });
});

function findLocalChromeBinary(): string | null {
  const candidates: string[] = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LocalAppData || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localApp ? [path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  return null;
}

interface MinimalCdpSocket {
  send(text: string): void;
  close(): void;
}

function encodeMaskedWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;

  const maskKey = crypto.randomBytes(4);
  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  maskKey.copy(frame, headerLen);
  for (let i = 0; i < len; i += 1) {
    frame[headerLen + 4 + i] = payload[i] ^ maskKey[i & 3];
  }
  return frame;
}

/**
 * Zero-dependency RFC 6455 loopback client fallback for Node 20 CI where
 * globalThis.WebSocket is not exposed by default.
 */
function openRawCdpSocket(
  wsUrl: string,
  onMessage: (text: string) => void,
): Promise<MinimalCdpSocket> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');

    let settled = false;
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
      },
    });

    req.on('response', (res) => {
      res.resume();
      if (!settled) {
        settled = true;
        reject(new Error(`CDP WS handshake rejected with HTTP ${res.statusCode ?? 0}`));
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(new Error(`CDP WS error: ${err.message}`));
      }
    });

    req.on('upgrade', (res, socket, head) => {
      socket.on('error', () => {
        // Prevent unhandled error crashes during teardown / close.
      });

      const accept = String(res.headers['sec-websocket-accept'] ?? '');
      if (accept !== expectedAccept) {
        socket.destroy();
        if (!settled) {
          settled = true;
          reject(new Error('CDP WS invalid Sec-WebSocket-Accept header'));
        }
        return;
      }

      let closed = false;
      let buf = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      let fragChunks: Buffer[] = [];

      const drainFrames = () => {
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (buf.length < 4) return;
            payloadLen = buf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (buf.length < 10) return;
            payloadLen = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }

          const maskBytes = masked ? 4 : 0;
          if (buf.length < offset + maskBytes + payloadLen) return;

          let payload = buf.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
          if (masked) {
            const maskKey = buf.subarray(offset, offset + 4);
            const unmasked = Buffer.allocUnsafe(payloadLen);
            for (let i = 0; i < payloadLen; i += 1) {
              unmasked[i] = payload[i] ^ maskKey[i & 3];
            }
            payload = unmasked;
          } else {
            payload = Buffer.from(payload);
          }

          buf = buf.subarray(offset + maskBytes + payloadLen);

          if (opcode === 0x1 || opcode === 0x0) {
            fragChunks.push(payload);
            if (fin) {
              const text = Buffer.concat(fragChunks).toString('utf8');
              fragChunks = [];
              onMessage(text);
            }
          } else if (opcode === 0x9) {
            if (!closed && !socket.destroyed) {
              socket.write(encodeMaskedWsFrame(0x0a, payload));
            }
          } else if (opcode === 0x8) {
            if (!closed && !socket.destroyed) {
              closed = true;
              socket.write(encodeMaskedWsFrame(0x08, Buffer.alloc(0)));
              socket.end();
            }
            return;
          }
        }
      };

      socket.on('data', (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        drainFrames();
      });

      const handle: MinimalCdpSocket = {
        send(text: string) {
          if (closed || socket.destroyed) return;
          socket.write(encodeMaskedWsFrame(0x01, Buffer.from(text, 'utf8')));
        },
        close() {
          if (closed) return;
          closed = true;
          try {
            if (!socket.destroyed) {
              socket.write(encodeMaskedWsFrame(0x08, Buffer.alloc(0)));
              socket.end();
            }
          } catch {
            socket.destroy();
          }
        },
      };

      settled = true;
      resolve(handle);
      if (buf.length > 0) drainFrames();
    });

    req.end();
  });
}

function openCdpSocket(
  wsUrl: string,
  onMessage: (text: string) => void,
  forceRawFallback = false,
): Promise<MinimalCdpSocket> {
  if (!forceRawFallback && typeof globalThis.WebSocket === 'function') {
    return new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(wsUrl);
      let settled = false;
      ws.onmessage = (ev) => {
        onMessage(String(ev.data));
      };
      ws.onopen = () => {
        if (!settled) {
          settled = true;
          resolve({
            send: (text) => ws.send(text),
            close: () => ws.close(),
          });
        }
      };
      ws.onerror = (e) => {
        if (!settled) {
          settled = true;
          reject(new Error(`CDP WS error: ${String(e)}`));
        }
      };
    });
  }
  return openRawCdpSocket(wsUrl, onMessage);
}

describe('managed ST extensions: real headless Chrome strict-CSP E2E', () => {
  const chromeBin = findLocalChromeBinary();
  const itWithChrome = chromeBin ? it : it.skip;

  itWithChrome(
    'executes yuzi-like bundle (with blob: theme import), full ES2024 multi-file ESM graph with cycles & lazy imports, and error/SyntaxError cases under exact Antigravity strict CSP',
    async () => {
      const repoRoot = fileURLToPath(new URL('..', import.meta.url));
      const esbuild = await import('esbuild');
      const bundled = await esbuild.build({
        stdin: {
          contents: [
            "export { executeManagedExtensionModuleGraph } from './src/ui/st-api-proxy.ts';",
            "export { installWindowExportBridge } from './src/ui/export-bridge.ts';",
          ].join('\n'),
          resolveDir: repoRoot,
          loader: 'ts',
        },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
      });
      const runtimeJs = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
      const uiStylesCss = fs
        .readFileSync(path.join(repoRoot, 'src', 'ui', 'styles.css'), 'utf8')
        .replace(/<\/style/gi, '<\\/style');
      const narrowUiMarkup = renderToStaticMarkup(
        React.createElement(ManagedExtensionsSettings, {
          extensions: [
            {
              id: 'yuzi-phone',
              displayName: 'Yuzi Phone',
              version: '1.0.0',
              jsFile: 'dist/yuzi-phone.bundle.js',
              enabled: true,
              sizeBytes: 2048000,
              repoUrl: 'https://github.com/Alice/st-yuzi-phone',
              commitSha: '1234567890abcdef',
            },
          ],
          hostMountEnabled: true,
          loadedIds: [],
          errors: {
            'yuzi-phone': `TypeError: Failed to fetch dynamically imported module: blob:https://aaaaaaaaaaaa.scf.usercontent.goog/${'f'.repeat(180)}`,
          },
          onToggle: async () => {},
          onInstallUrl: async () => true,
          onCheckUpdates: async () => {},
          onUpdateExtension: async () => {},
          onDelete: async () => {},
        }),
      );

      const strictCsp =
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:;";

      const e2eFixtures = {
        narrowUiMarkup,
        yuziModules: {
          'dist/yuzi-phone.bundle.js': [
            'const hi = { E_OK: 0 }, se = { name: "YuziLogger" };',
            'const meta = import.meta.url;',
            'const hostMod = await import("../../../script.js");',
            'async function loadCustomTheme(code) {',
            '  const importer = (s) => import(s);',
            '  const blob = new Blob([code], { type: "text/javascript" });',
            '  const url = URL.createObjectURL(blob);',
            '  try { return await importer(url); } finally { URL.revokeObjectURL(url); }',
            '}',
            'const themeMod = await loadCustomTheme(`export const themeId = "cyber-yuzi"; export default function() { return "THEME_READY"; }`);',
            'export{hi as ErrorCodes,se as Logger,meta as bundleMeta,hostMod,themeMod};',
            '//# sourceMappingURL=yuzi-phone.bundle.js.map',
          ].join('\n'),
        },
        multiModules: {
          'index.js': [
            'import*as vars from"./src/vars.js";',
            'import { count, inc } from "./src/live.js";',
            'import * as liveNs from "./src/live.js";',
            'import defExpr from "./src/def-expr.js";',
            'import defNull from "./src/def-null.js";',
            'import defAnonFn from "./src/def-anon-fn.js";',
            'import DefAnonSub from "./src/def-anon-class.js";',
            'import { runCycle, EXTRA_FROM_A } from "./src/cyc-b.js";',
            'import * as barrel from "./src/barrel.js";',
            'export const beforeInc = liveNs.count;',
            'inc();',
            'export const afterInc = liveNs.count;',
            'export const snapshotCount = count;',
            'export const destructured = { renamed: vars.renamed, defVal: vars.defVal, arr2: vars.arr2, restLen: vars.rest.length, multi2: vars.multi2 };',
            'export const defaults = { exprVal: defExpr.ok, isNull: defNull === null, anonFn: defAnonFn(), anonSub: new DefAnonSub().tag() };',
            'export const cycleOut = { res: runCycle(), starExtra: EXTRA_FROM_A };',
            'export const barrelOut = { a: barrel.renamed, nsVal: barrel.varsNs.multi2, liveAfter: barrel.liveCount };',
            'export async function testLazy(lang) {',
            '  const bootBefore = window.__lazyBootRuns;',
            '  const [l1, l2] = await Promise.all([import("./src/lazy.js"), import("./src/lazy.js")]);',
            '  const loc1 = await import(`./locales/${lang}.js`);',
            '  const loc2 = await import(`./locales/${lang}.js`);',
            '  return { bootBefore, bootAfter: window.__lazyBootRuns, sameLazy: l1 === l2, lazyVal: l1.lazyVal, sameLoc: loc1 === loc2, locTitle: loc1.TITLE };',
            '}',
          ].join('\n'),
          'src/vars.js': [
            'export const { x: renamed, defVal = 99 } = { x: "RENAMED_OK" }, [arr1, , arr2, ...rest] = [1, 2, 3, 4, 5], multi2 = "MULTI_OK";',
            'export function helper() { return arr1; }',
          ].join('\n'),
          'src/live.js': [
            'export let count = 1;',
            'export function inc() { count += 1; }',
          ].join('\n'),
          'src/def-expr.js': 'export default { ok: "EXPR_OK" }',
          'src/def-null.js': 'export default null;',
          'src/def-anon-fn.js': 'export default function () { return "ANON_FN_OK"; }',
          'src/def-anon-class.js':
            'class Base { baseTag() { return "BASE"; } }\nexport default class extends Base { tag() { return this.baseTag() + "_SUB"; } }',
          'src/cyc-a.js': [
            'import { fromB } from "./cyc-b.js";',
            'export const EXTRA_FROM_A = "STAR_CYC_A";',
            'export default function () { return "CYC_DEFAULT_A"; }',
            'export function valueA() { return "VAL_A|" + fromB(); }',
          ].join('\n'),
          'src/cyc-b.js': [
            'import defaultA, { valueA } from "./cyc-a.js";',
            'export * from "./cyc-a.js";',
            'export function fromB() { return "B_" + defaultA(); }',
            'export function runCycle() { return valueA(); }',
          ].join('\n'),
          'src/barrel.js': [
            'export * from "./vars.js";',
            'export * as varsNs from "./vars.js";',
            'export { count as liveCount } from "./live.js";',
          ].join('\n'),
          'src/lazy.js': 'window.__lazyBootRuns += 1; export const lazyVal = "LAZY_V8_OK";',
          'locales/zh-cn.js': 'export const TITLE = "玉子终端";',
          'tests/broken.test.js': 'import { nope } from "./nonexistent.js"; const broken = {{{;',
        },
      };
      const serializedFixtures = JSON.stringify(e2eFixtures).replace(/<\/script/gi, '<\\/script');

      const testHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${uiStylesCss}</style>
<script id="e2e-fixtures" type="application/json">${serializedFixtures}</script>
<script type="module">
${runtimeJs}

const fixtures = JSON.parse(document.getElementById('e2e-fixtures').textContent);

let activePhase = 'control';
const controlCspViolations = [];
const managedCspViolations = [];
const unhandledRejections = [];

window.addEventListener('unhandledrejection', (ev) => {
  unhandledRejections.push(String(ev.reason?.message || ev.reason || 'unknown'));
});

document.addEventListener('securitypolicyviolation', (ev) => {
  const rec = {
    directive: ev.effectiveDirective || ev.violatedDirective,
    blockedURI: ev.blockedURI,
  };
  if (activePhase === 'control') controlCspViolations.push(rec);
  else managedCspViolations.push(rec);
}, true);

window.SillyTavern = {
  getContext: () => ({
    name2: 'Amiya',
    characterId: 42,
    getRequestHeaders: () => ({ 'X-CSP-Test': 'ok' }),
    eventTypes: { APP_READY: 'app_ready' },
  }),
};

const uninstallExportBridge = installWindowExportBridge(window, () => {});

window.__E2E_RESULT__ = (async () => {
  // 0. Control proof: raw native import(blobUrl) MUST be blocked by strict CSP
  let rawBlobImportBlocked = false;
  const rawBlobUrl = URL.createObjectURL(new Blob(['export const blocked = 1;'], { type: 'text/javascript' }));
  try {
    await import(rawBlobUrl);
  } catch (err) {
    rawBlobImportBlocked = true;
  } finally {
    URL.revokeObjectURL(rawBlobUrl);
  }

  // Wait one tick so control CSP violation event drains before switching phase
  await new Promise((r) => setTimeout(r, 50));
  activePhase = 'managed';

  // 1. Scenario A: Yuzi-phone-like single bundle with minified export{}, import.meta.url,
  //    dynamic import('../../../script.js'), sourceMappingURL, and internal blob: dynamic theme import
  const yuziLike = await executeManagedExtensionModuleGraph(
    { id: 'st-yuzi-sim', jsFile: 'dist/yuzi-phone.bundle.js' },
    fixtures.yuziModules,
    'https://tavern.local',
  );
  const scenarioA = {
    urlMode: yuziLike.urlMode,
    blobUrlsCount: yuziLike.blobUrls.length,
    errorCodeOk: yuziLike.namespace.ErrorCodes?.E_OK === 0,
    loggerName: yuziLike.namespace.Logger?.name,
    bundleMeta: yuziLike.namespace.bundleMeta,
    hostCharName: yuziLike.namespace.hostMod?.getContext?.()?.name2,
    themeId: yuziLike.namespace.themeMod?.themeId,
    themeDefault: yuziLike.namespace.themeMod?.default?.(),
    remainingScripts: document.querySelectorAll('script[data-tavern-managed-ext-module="1"]').length,
  };
  yuziLike.dispose();

  // 2. Scenario B: Full ES2024 multi-file ESM graph + live bindings + cycles + strictly lazy imports + broken unrelated file
  window.__lazyBootRuns = 0;
  const multi = await executeManagedExtensionModuleGraph(
    { id: 'es2024-e2e', jsFile: 'index.js' },
    fixtures.multiModules,
    'https://tavern.local',
  );
  const lazyBeforeCall = window.__lazyBootRuns;
  const lazyRes = await multi.namespace.testLazy('zh-cn');
  const scenarioB = {
    beforeInc: multi.namespace.beforeInc,
    afterInc: multi.namespace.afterInc,
    snapshotCount: multi.namespace.snapshotCount,
    destructured: multi.namespace.destructured,
    defaults: multi.namespace.defaults,
    cycleOut: multi.namespace.cycleOut,
    barrelOut: multi.namespace.barrelOut,
    lazyBeforeCall,
    lazyRes,
    remainingScripts: document.querySelectorAll('script[data-tavern-managed-ext-module="1"]').length,
  };
  multi.dispose();

  // 3. Scenario C: Error handling (sync throw, top-level await reject, compile-time SyntaxError) — zero hangs & clean DOM
  const catchErr = async (fn) => {
    try {
      await fn();
      return { rejected: false };
    } catch (e) {
      return { rejected: true, name: e?.name || '', message: e?.message || String(e) };
    }
  };
  const syncErr = await catchErr(() =>
    executeManagedExtensionModuleGraph(
      { id: 'err-sync', jsFile: 'index.js' },
      { 'index.js': 'throw new Error("SYNC_EXPLODE");' },
      'https://tavern.local',
    ),
  );
  const tlaErr = await catchErr(() =>
    executeManagedExtensionModuleGraph(
      { id: 'err-tla', jsFile: 'index.js' },
      { 'index.js': 'await Promise.reject(new Error("TLA_EXPLODE"));' },
      'https://tavern.local',
    ),
  );
  const syntaxErr = await catchErr(() =>
    executeManagedExtensionModuleGraph(
      { id: 'err-syntax', jsFile: 'index.js' },
      { 'index.js': 'const broken = (((;' },
      'https://tavern.local',
    ),
  );
  // Prove compile-start mutex & error listeners recover cleanly after a SyntaxError
  const afterSyntaxOk = await executeManagedExtensionModuleGraph(
    { id: 'after-syntax-ok', jsFile: 'index.js' },
    { 'index.js': 'export const recovered = "RECOVERED_OK";' },
    'https://tavern.local',
  );
  const recoveredVal = afterSyntaxOk.namespace.recovered;
  afterSyntaxOk.dispose();
  const scenarioC = {
    syncErr,
    tlaErr,
    syntaxErr,
    recoveredVal,
    remainingScripts: document.querySelectorAll('script[data-tavern-managed-ext-module="1"]').length,
  };

  // 4. Scenario D: Adversarial CSP & graph regressions
  //    (TLA dynamic->static cycle back to entry, 2-hop cycle, static data:/blob: import & export*,
  //     blob:#fragment dynamic import, cyclic Map/object method binding, $import/ASI/float destructuring, falsy defaults)
  const tlaCycle = await executeManagedExtensionModuleGraph(
    { id: 'tla-dyn-cycle', jsFile: 'index.js' },
    {
      'index.js': [
        'export const CONFIG = { theme: "dark" };',
        'const mid = await import("./mid.js");',
        'export const out = mid.fromLeaf();',
      ].join('\\n'),
      'mid.js': [
        'const leaf = await import("./leaf.js");',
        'export function fromLeaf() { return leaf.readRoot(); }',
      ].join('\\n'),
      'leaf.js': [
        'import * as root from "./index.js";',
        'export function readRoot() { return "LEAF_" + root.CONFIG.theme; }',
      ].join('\\n'),
    },
    'https://tavern.local',
  );
  const tlaCycleOut = tlaCycle.namespace.out;
  tlaCycle.dispose();

  const staticBlobUrl = URL.createObjectURL(
    new Blob(['export const fromStaticBlob = "STATIC_BLOB_OK";'], { type: 'text/javascript' }),
  );
  let staticDataBlobOut;
  try {
    const staticDataBlob = await executeManagedExtensionModuleGraph(
      { id: 'static-data-blob', jsFile: 'index.js' },
      {
        'index.js': [
          'import { fromData } from "data:text/javascript,export%20const%20fromData%20%3D%20%22STATIC_DATA_OK%22%3B";',
          'import { fromStaticBlob } from ' + JSON.stringify(staticBlobUrl) + ';',
          'import * as starData from "./star-data.js";',
          'const fragUrl = URL.createObjectURL(new Blob(["export const fragVal = 77;"], { type: "text/javascript" }));',
          'const dynImp = (s) => import(s);',
          'const fragMod = await dynImp(fragUrl + "#v=1");',
          'URL.revokeObjectURL(fragUrl);',
          'export const out = { fromData, fromStaticBlob, starVal: starData.starDataVal, fragVal: fragMod.fragVal };',
        ].join('\\n'),
        'star-data.js':
          'export * from "data:text/javascript,export%20const%20starDataVal%20%3D%20%22STAR_DATA_OK%22%3B";',
      },
      'https://tavern.local',
    );
    staticDataBlobOut = staticDataBlob.namespace.out;
    staticDataBlob.dispose();
  } finally {
    URL.revokeObjectURL(staticBlobUrl);
  }

  const cyclicMap = await executeManagedExtensionModuleGraph(
    { id: 'cyc-map', jsFile: 'a.js' },
    {
      'a.js': [
        'import { mutate } from "./b.js";',
        'export const myMap = new Map([["k1", "v1"]]);',
        'export const store = { items: [], add(x) { this.items.push(x); return this.items.length; } };',
        'export const out = mutate();',
      ].join('\\n'),
      'b.js': [
        'import { myMap, store } from "./a.js";',
        'export function mutate() {',
        '  myMap.set("k2", "v2");',
        '  const len = store.add("ok");',
        '  return { mapVal: myMap.get("k2"), len, hasItems: "items" in store, keys: Object.keys(store).sort() };',
        '}',
      ].join('\\n'),
    },
    'https://tavern.local',
  );
  const cyclicMapOut = cyclicMap.namespace.out;
  cyclicMap.dispose();

  const syntaxGuards = await executeManagedExtensionModuleGraph(
    { id: 'syntax-guards', jsFile: 'index.js' },
    {
      'index.js': [
        'import defFalse from "./f.js";',
        'import defZero from "./z.js";',
        'import defEmpty from "./e.js";',
        'import * as starNoDef from "./star-nodef.js";',
        'function $import(v) { return "DOLLAR_" + v; }',
        'const obj = { import: { meta: { url: "OBJ_META" } } };',
        'const m = new Map();',
        'export const del = m.delete',
        'let p1 = 1, p2 = 2',
        'let c = 0;',
        'function side() { return 1; }',
        'export const beforePP = 1',
        '++c, side()',
        'export const { .5: half, 1e+2: hundred, tail } = { "0.5": "H", "100": "C", tail: "T" };',
        'const arg = "x";',
        'export const out = { dollar: $import(arg), objMeta: obj.import.meta.url, defFalse, defZero, defEmpty, hasStarDef: "default" in starNoDef, half, hundred, tail, sum: p1 + p2 + c };',
      ].join('\\n'),
      'f.js': 'export default false;',
      'z.js': 'export default 0;',
      'e.js': 'export default "";',
      'star-src.js': 'export const ok = 1; export default "NO_REEXPORT";',
      'star-nodef.js': 'export * from "./star-src.js";',
    },
    'https://tavern.local',
  );
  const syntaxGuardOut = {
    out: syntaxGuards.namespace.out,
    leakedP2: 'p2' in syntaxGuards.namespace,
    leakedSide: 'side' in syntaxGuards.namespace,
  };
  syntaxGuards.dispose();

  const scenarioD = {
    tlaCycleOut,
    staticDataBlobOut,
    cyclicMapOut,
    syntaxGuardOut,
    remainingScripts: document.querySelectorAll('script[data-tavern-managed-ext-module="1"]').length,
  };

  // 5. Scenario E: Real narrow-viewport (300px) DOM layout measurement for ManagedExtensionsSettings
  const uiContainer = document.createElement('div');
  uiContainer.style.width = '300px';
  uiContainer.style.boxSizing = 'border-box';
  uiContainer.style.overflowX = 'auto';
  uiContainer.innerHTML = fixtures.narrowUiMarkup;
  document.body.appendChild(uiContainer);
  const cRect = uiContainer.getBoundingClientRect();
  const cardRect = uiContainer.querySelector('.card-box').getBoundingClientRect();
  const rowEl = uiContainer.querySelector('.st-prompt-row');
  const rightRect = rowEl.querySelector('.st-prompt-right').getBoundingClientRect();
  const headerMaxRightOverflow = Math.max(
    ...Array.from(uiContainer.querySelectorAll('.card-box > .row button')).map((b) =>
      Math.round(b.getBoundingClientRect().right - cRect.right),
    ),
  );
  const scenarioE = {
    noHorizontalScroll: uiContainer.scrollWidth <= uiContainer.clientWidth,
    cardFits: Math.round(cardRect.right - cRect.right) <= 0,
    rowFits: rowEl.scrollWidth <= rowEl.clientWidth,
    rightButtonsFit: Math.round(rightRect.right - cRect.right) <= 0,
    headerButtonsFit: headerMaxRightOverflow <= 0,
  };
  uiContainer.remove();

  uninstallExportBridge();
  return {
    rawBlobImportBlocked,
    controlCspCount: controlCspViolations.length,
    managedCspViolations,
    unhandledRejections,
    scenarioA,
    scenarioB,
    scenarioC,
    scenarioD,
    scenarioE,
  };
})();
</script>
</head>
<body></body>
</html>`;

      const server = http.createServer((_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': strictCsp,
        });
        res.end(testHtml);
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;

      const chrome = spawn(
        chromeBin!,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--remote-debugging-port=0',
          'about:blank',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );

      let result: Record<string, unknown> | undefined;
      try {
        result = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Headless Chrome E2E timed out')), 30_000);
          let stderr = '';
          let connected = false;
          chrome.on('error', (err) => {
            clearTimeout(timeout);
            reject(err);
          });
          chrome.stderr.on('data', async (chunk: Buffer) => {
            stderr += chunk.toString('utf8');
            const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
            if (!m || connected) return;
            connected = true;
            try {
              const httpBase = m[1].replace(/^ws:/, 'http:').replace(/\/devtools\/.*/, '');
              const targets = (await (await fetch(`${httpBase}/json/list`)).json()) as Array<{
                type: string;
                webSocketDebuggerUrl: string;
              }>;
              const pageTarget = targets.find((t) => t.type === 'page');
              if (!pageTarget) throw new Error('No page target in headless Chrome');

              let seq = 0;
              const pending = new Map<number, (msg: Record<string, unknown>) => void>();
              const ws = await openCdpSocket(
                pageTarget.webSocketDebuggerUrl,
                (rawData) => {
                  const msg = JSON.parse(rawData) as Record<string, unknown>;
                  const id = typeof msg.id === 'number' ? msg.id : 0;
                  if (id && pending.has(id)) {
                    pending.get(id)!(msg);
                    pending.delete(id);
                  }
                },
                process.env.TAVERN_FORCE_RAW_CDP_WS === '1',
              );
              const send = (method: string, params: Record<string, unknown> = {}) =>
                new Promise<Record<string, unknown>>((res) => {
                  const id = ++seq;
                  pending.set(id, res);
                  ws.send(JSON.stringify({ id, method, params }));
                });

              await send('Page.enable');
              await send('Runtime.enable');
              await send('Page.navigate', { url: `http://127.0.0.1:${port}/e2e.html` });

              for (let k = 0; k < 60; k += 1) {
                const check = await send('Runtime.evaluate', {
                  expression: 'Boolean(window.__E2E_RESULT__)',
                  returnByValue: true,
                });
                const val = (check.result as { result?: { value?: boolean } } | undefined)?.result
                  ?.value;
                if (val) break;
                await new Promise((r) => setTimeout(r, 100));
              }

              const evalRes = await send('Runtime.evaluate', {
                expression: 'window.__E2E_RESULT__',
                awaitPromise: true,
                returnByValue: true,
              });
              ws.close();
              clearTimeout(timeout);

              const val = (
                evalRes.result as {
                  result?: { value?: Record<string, unknown> };
                  exceptionDetails?: unknown;
                }
              );
              if (val.exceptionDetails) {
                reject(new Error(`Page exception: ${JSON.stringify(val.exceptionDetails)}`));
                return;
              }
              resolve(val.result?.value ?? {});
            } catch (err) {
              clearTimeout(timeout);
              reject(err);
            }
          });
        });
      } finally {
        try {
          chrome.kill();
        } catch {
          // ignore
        }
        server.close();
      }

      expect(result.rawBlobImportBlocked).toBe(true);
      expect(result.managedCspViolations).toEqual([]);
      expect(result.unhandledRejections).toEqual([]);

      expect(result.scenarioA).toEqual({
        urlMode: 'inline-script',
        blobUrlsCount: 0,
        errorCodeOk: true,
        loggerName: 'YuziLogger',
        bundleMeta: 'https://tavern.local/scripts/extensions/third-party/st-yuzi-sim/dist/yuzi-phone.bundle.js',
        hostCharName: 'Amiya',
        themeId: 'cyber-yuzi',
        themeDefault: 'THEME_READY',
        remainingScripts: 0,
      });

      expect(result.scenarioB).toEqual({
        beforeInc: 1,
        afterInc: 2,
        snapshotCount: 1,
        destructured: {
          renamed: 'RENAMED_OK',
          defVal: 99,
          arr2: 3,
          restLen: 2,
          multi2: 'MULTI_OK',
        },
        defaults: {
          exprVal: 'EXPR_OK',
          isNull: true,
          anonFn: 'ANON_FN_OK',
          anonSub: 'BASE_SUB',
        },
        cycleOut: {
          res: 'VAL_A|B_CYC_DEFAULT_A',
          starExtra: 'STAR_CYC_A',
        },
        barrelOut: {
          a: 'RENAMED_OK',
          nsVal: 'MULTI_OK',
          liveAfter: 2,
        },
        lazyBeforeCall: 0,
        lazyRes: {
          bootBefore: 0,
          bootAfter: 1,
          sameLazy: true,
          lazyVal: 'LAZY_V8_OK',
          sameLoc: true,
          locTitle: '玉子终端',
        },
        remainingScripts: 0,
      });

      const scenarioC = result.scenarioC as {
        syncErr: { rejected: boolean; message?: string };
        tlaErr: { rejected: boolean; message?: string };
        syntaxErr: { rejected: boolean; name?: string; message?: string };
        recoveredVal: string;
        remainingScripts: number;
      };
      expect(scenarioC.syncErr.rejected).toBe(true);
      expect(scenarioC.syncErr.message).toContain('SYNC_EXPLODE');
      expect(scenarioC.tlaErr.rejected).toBe(true);
      expect(scenarioC.tlaErr.message).toContain('TLA_EXPLODE');
      expect(scenarioC.syntaxErr.rejected).toBe(true);
      expect(scenarioC.syntaxErr.name).toBe('SyntaxError');
      expect(scenarioC.recoveredVal).toBe('RECOVERED_OK');
      expect(scenarioC.remainingScripts).toBe(0);

      expect(result.scenarioD).toEqual({
        tlaCycleOut: 'LEAF_dark',
        staticDataBlobOut: {
          fromData: 'STATIC_DATA_OK',
          fromStaticBlob: 'STATIC_BLOB_OK',
          starVal: 'STAR_DATA_OK',
          fragVal: 77,
        },
        cyclicMapOut: {
          mapVal: 'v2',
          len: 1,
          hasItems: true,
          keys: ['add', 'items'],
        },
        syntaxGuardOut: {
          out: {
            dollar: 'DOLLAR_x',
            objMeta: 'OBJ_META',
            defFalse: false,
            defZero: 0,
            defEmpty: '',
            hasStarDef: false,
            half: 'H',
            hundred: 'C',
            tail: 'T',
            sum: 4,
          },
          leakedP2: false,
          leakedSide: false,
        },
        remainingScripts: 0,
      });

      expect(result.scenarioE).toEqual({
        noHorizontalScroll: true,
        cardFits: true,
        rowFits: true,
        rightButtonsFit: true,
        headerButtonsFit: true,
      });
    },
    60_000,
  );
});
