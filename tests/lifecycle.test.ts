import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installPlugin,
  uninstallPlugin,
  installationPaths,
  RECEIPT_NAME,
} from '../lib/lifecycle.mjs';
import {
  collectPackage,
  validatePackage,
  encodePackage,
  decodePackage,
  safePackagePath,
  encodeZip,
} from '../lib/package.mjs';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function makePrebuiltSource(version: string, extraFiles: Record<string, string> = {}): string {
  const dir = makeTempDir('tavern-pkg-src-');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'tavern-in-agy', version, private: true, type: 'module' }),
    'plugin.json': JSON.stringify({ name: 'tavern-in-agy', version }),
    'mcp_config.json': '{"mcpServers":{}}',
    'hooks.json': '{"tavern-rp-context":{}}',
    'dist/agy/mcp-server.js': `export const v = '${version}';`,
    'dist/ui/index.html': `<html>${version}</html>`,
    ...extraFiles,
  };
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  // A data directory inside source must never be packaged.
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'should-not-package.json'), '{}', 'utf8');
  return dir;
}

describe('package validation & encoding', () => {
  it('collects only whitelisted program files and roundtrips gzip bundle', () => {
    const src = makePrebuiltSource('1.2.3', { 'agents/a.md': 'hello' });
    const bundle = collectPackage(src);
    const paths = bundle.files.map((f: { path: string }) => f.path);
    expect(paths).toContain('agents/a.md');
    expect(paths).not.toContain('data/should-not-package.json');

    const encoded = encodePackage(bundle);
    const decoded = decodePackage(encoded, '1.2.3');
    expect(decoded.version).toBe('1.2.3');
    expect(decoded.files.length).toBe(bundle.files.length);

    const zip = encodeZip(bundle, 'tavern-in-agy-v1.2.3');
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  });

  it('rejects unsafe paths, duplicate case-insensitive entries and mismatched versions', () => {
    expect(safePackagePath('../escape.js')).toBe(false);
    expect(safePackagePath('/abs.js')).toBe(false);
    expect(safePackagePath('a/C:evil.js')).toBe(false);
    expect(safePackagePath('.hidden/file.js')).toBe(false);
    expect(safePackagePath('con')).toBe(false);
    expect(safePackagePath('dist/agy/mcp-server.js')).toBe(true);

    const src = makePrebuiltSource('1.0.0');
    const base = collectPackage(src);

    const withBadPath = structuredClone(base);
    withBadPath.files[0].path = '../evil.js';
    expect(() => validatePackage(withBadPath)).toThrow();

    const withDup = structuredClone(base);
    withDup.files.push({ ...withDup.files[0], path: withDup.files[0].path.toUpperCase() });
    expect(() => validatePackage(withDup)).toThrow();

    const corrupt = structuredClone(base);
    corrupt.files[0].data = Buffer.from('tampered').toString('base64');
    expect(() => validatePackage(corrupt)).toThrow('校验失败');

    const wrongVersionSrc = makePrebuiltSource('2.0.0');
    fs.writeFileSync(path.join(wrongVersionSrc, 'plugin.json'), JSON.stringify({ name: 'tavern-in-agy', version: '1.9.0' }));
    expect(() => collectPackage(wrongVersionSrc)).toThrow('不一致');
  });
});

describe('lifecycle install / update / rollback / uninstall', () => {
  it('installs standalone without node_modules, replaces updates atomically and removes stale files', async () => {
    const home = makeTempDir('tavern-home-');
    const p1 = installationPaths(home);
    const v1Dir = makePrebuiltSource('1.0.0', { 'agents/old.md': 'old agent' });
    const r1 = await installPlugin({ source: v1Dir, home });
    expect(r1.version).toBe('1.0.0');
    expect(r1.backup).toBeNull();
    expect(fs.existsSync(path.join(p1.installed, RECEIPT_NAME))).toBe(true);
    expect(fs.existsSync(path.join(p1.installed, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(p1.installed, 'agents', 'old.md'))).toBe(true);

    // Simulate user data in both plugin_data and legacy <installed>/data plus user custom config.
    fs.mkdirSync(path.join(p1.data, 'cards'), { recursive: true });
    fs.writeFileSync(path.join(p1.data, 'cards', 'user-card.json'), '{"keep":1}');
    fs.mkdirSync(path.join(p1.installed, 'data'), { recursive: true });
    fs.writeFileSync(path.join(p1.installed, 'data', 'legacy-story.txt'), 'legacy save');
    fs.writeFileSync(
      p1.config,
      JSON.stringify({ plugins: { 'tavern-in-agy': { enabled: true }, other: { enabled: true } }, userSettings: { lang: 'zh' } }),
    );

    const v2Dir = makePrebuiltSource('1.1.0', { 'agents/new.md': 'new agent' });
    const r2 = await installPlugin({ source: v2Dir, home });
    expect(r2.version).toBe('1.1.0');
    expect(r2.backup && fs.existsSync(r2.backup)).toBe(true);
    expect(fs.readFileSync(path.join(p1.installed, 'dist/agy/mcp-server.js'), 'utf8')).toContain('1.1.0');
    // Stale file from v1 receipt removed.
    expect(fs.existsSync(path.join(p1.installed, 'agents', 'old.md'))).toBe(false);
    expect(fs.existsSync(path.join(p1.installed, 'agents', 'new.md'))).toBe(true);
    // User data preserved in plugin_data AND legacy in-install data migrated without deleting source config.
    expect(fs.readFileSync(path.join(p1.data, 'cards', 'user-card.json'), 'utf8')).toBe('{"keep":1}');
    expect(fs.existsSync(path.join(p1.data, 'legacy-story.txt'))).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(p1.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy'].enabled).toBe(true);
    expect(cfg.plugins.other.enabled).toBe(true);
    expect(cfg.userSettings.lang).toBe('zh');
  });

  it('rolls back files and config when failure happens after promotion or before promotion', async () => {
    const home = makeTempDir('tavern-rollback-');
    const p = installationPaths(home);
    await installPlugin({ source: makePrebuiltSource('1.0.0'), home });
    fs.writeFileSync(p.config, JSON.stringify({ plugins: { 'tavern-in-agy': { enabled: false } } }));

    await expect(
      installPlugin({
        source: makePrebuiltSource('2.0.0'),
        home,
        afterPromote: () => {
          throw new Error('simulated failure after promotion');
        },
      }),
    ).rejects.toThrow('simulated failure after promotion');

    expect(fs.readFileSync(path.join(p.installed, 'dist/agy/mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(JSON.parse(fs.readFileSync(p.config, 'utf8')).plugins['tavern-in-agy'].enabled).toBe(false);

    // Pre-promotion failure leaves everything untouched.
    await expect(
      installPlugin({
        source: makePrebuiltSource('3.0.0'),
        home,
        beforePromote: () => {
          throw new Error('simulated pre-promote failure');
        },
      }),
    ).rejects.toThrow('simulated pre-promote failure');
    expect(fs.readFileSync(path.join(p.installed, 'dist/agy/mcp-server.js'), 'utf8')).toContain('1.0.0');
  });

  it('recovers stale maintenance locks and refuses installing into a git repo directory', async () => {
    const home = makeTempDir('tavern-safety-');
    const p = installationPaths(home);
    const lockDir = path.join(p.root, 'antigravity', '.tavern-in-agy-maintenance.lock');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: 99999999, token: 'dead', at: Date.now() }));
    await installPlugin({ source: makePrebuiltSource('1.0.0'), home });
    expect(fs.existsSync(lockDir)).toBe(false);

    // Simulate a git repo inside the installed target.
    fs.mkdirSync(path.join(p.installed, '.git'), { recursive: true });
    await expect(installPlugin({ source: makePrebuiltSource('2.0.0'), home })).rejects.toThrow('Git');
  });

  it('uninstalls by deregistering config first, handling BOM, and keeping user data by default', async () => {
    const home = makeTempDir('tavern-uninstall-');
    const p = installationPaths(home);
    await installPlugin({ source: makePrebuiltSource('1.0.0'), home });

    fs.mkdirSync(path.join(p.data, 'stories'), { recursive: true });
    fs.writeFileSync(path.join(p.data, 'stories', 'save.jsonl'), '{"floor":1}\n');
    // Seed BOM-prefixed config.json (common when edited via Windows PowerShell Set-Content -Encoding utf8).
    fs.writeFileSync(
      p.config,
      '\uFEFF' + JSON.stringify({
        plugins: { 'tavern-in-agy': { enabled: true }, 'agy-powertools': { enabled: true } },
        sidecars: {
          'tavern-in-agy/im-bridge': { enabled: true },
          'tavern-in-agy': { enabled: true },
          'agy-powertools/inspector': { enabled: true },
        },
        userSettings: { theme: 'dark' },
      }),
      'utf8',
    );
    fs.writeFileSync(
      p.hooksConfig,
      JSON.stringify({
        'tavern-rp-context': { SessionStart: [{ command: 'node ./dist/agy/hook-session-start.js' }] },
        unrelated: { SessionStart: [{ command: 'node other.js' }] },
      }),
    );

    const res = await uninstallPlugin({ home, purge: false });
    expect(res.removed).toBe(true);
    expect(res.dataPreserved).toBe(true);
    expect(fs.existsSync(p.installed)).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'stories', 'save.jsonl'))).toBe(true);

    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toBeUndefined();
    expect(cfg.plugins['agy-powertools'].enabled).toBe(true);
    expect(cfg.sidecars['tavern-in-agy/im-bridge']).toBeUndefined();
    expect(cfg.sidecars['tavern-in-agy']).toBeUndefined();
    expect(cfg.sidecars['agy-powertools/inspector'].enabled).toBe(true);
    expect(cfg.userSettings.theme).toBe('dark');

    const hooks = JSON.parse(fs.readFileSync(p.hooksConfig, 'utf8'));
    expect(hooks['tavern-rp-context']).toBeUndefined();
    expect(hooks.unrelated).toBeDefined();

    // Explicit --purge-data removes plugin_data.
    await installPlugin({ source: makePrebuiltSource('1.0.0'), home });
    fs.writeFileSync(path.join(p.data, 'stories', 'save.jsonl'), '{"floor":2}\n');
    const purgeRes = await uninstallPlugin({ home, purge: true });
    expect(purgeRes.purged).toBe(true);
    expect(fs.existsSync(p.data)).toBe(false);
  });

  it('writes updated receipt and data-dir pointer during in-place upgrade and rolls back cleanly', async () => {
    const home = makeTempDir('tavern-inplace-');
    const p = installationPaths(home);
    await installPlugin({ source: makePrebuiltSource('1.0.0', { 'agents/legacy.md': 'old' }), home });

    const r2 = await installPlugin({
      source: makePrebuiltSource('1.2.0', { 'agents/fresh.md': 'new' }),
      home,
      forceInPlace: true,
    });
    expect(r2.replacement).toBe('in-place');
    expect(r2.version).toBe('1.2.0');
    const receipt = JSON.parse(fs.readFileSync(path.join(p.installed, RECEIPT_NAME), 'utf8'));
    expect(receipt.version).toBe('1.2.0');
    const pointerDir = fs.readFileSync(path.join(p.installed, '.runtime-data-dir'), 'utf8').trim();
    const samePointer = fs.realpathSync.native(pointerDir).toLowerCase() === fs.realpathSync.native(p.data).toLowerCase();
    expect(samePointer).toBe(true);
    expect(fs.existsSync(path.join(p.installed, 'agents', 'legacy.md'))).toBe(false);
    expect(fs.existsSync(path.join(p.installed, 'agents', 'fresh.md'))).toBe(true);

    // Rollback on post-promote failure during in-place upgrade restores receipt and old files.
    await expect(
      installPlugin({
        source: makePrebuiltSource('2.0.0', { 'agents/v2.md': 'v2' }),
        home,
        forceInPlace: true,
        afterPromote: () => {
          throw new Error('simulated in-place failure');
        },
      }),
    ).rejects.toThrow('simulated in-place failure');
    const restoredReceipt = JSON.parse(fs.readFileSync(path.join(p.installed, RECEIPT_NAME), 'utf8'));
    expect(restoredReceipt.version).toBe('1.2.0');
    expect(fs.existsSync(path.join(p.installed, 'agents', 'fresh.md'))).toBe(true);
    expect(fs.existsSync(path.join(p.installed, 'agents', 'v2.md'))).toBe(false);
  });
});
