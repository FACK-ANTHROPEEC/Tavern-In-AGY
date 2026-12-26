import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installPlugin,
  maintenancePaths,
  recoverInterruptedInstall,
  RECEIPT_NAME,
  RECOVERY_NAME,
} from '../lib/lifecycle.mjs';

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

function makeSource(version: string): string {
  const dir = makeTempDir('tavern-rec-src-');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'tavern-in-agy', version, private: true, type: 'module' }),
    'plugin.json': JSON.stringify({ name: 'tavern-in-agy', version }),
    'mcp_config.json': '{"mcpServers":{}}',
    'hooks.json': '{"tavern-rp-context":{}}',
    'dist/agy/mcp-server.js': "export const v = '" + version + "';",
    'dist/ui/index.html': '<html>' + version + '</html>',
  };
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  return dir;
}

function setupInterrupted(
  home: string,
  phase: string,
  replacement: string,
  mutate: (paths: any) => void,
) {
  const p = maintenancePaths(home);
  const id = 'recovery-' + phase + '-' + replacement;
  const backupDir = path.join(p.data, 'backups', id);
  const backupPlugin = path.join(backupDir, 'plugin');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.cpSync(p.installed, backupPlugin, { recursive: true });
  fs.writeFileSync(
    p.config,
    JSON.stringify({
      plugins: { 'tavern-in-agy': { enabled: false, note: 'keep' }, other: { enabled: true } },
      userSettings: { theme: 'dark' },
    }),
    'utf8',
  );
  const stageDir = path.join(p.data, 'staging', id);
  fs.mkdirSync(stageDir, { recursive: true });
  fs.writeFileSync(path.join(stageDir, 'partial.txt'), 'partial', 'utf8');
  mutate(p);
  fs.writeFileSync(
    path.join(p.data, RECOVERY_NAME),
    JSON.stringify({
      id,
      previous: { enabled: true, note: 'keep' },
      replacement,
      hadInstallation: true,
      phase,
    }),
    'utf8',
  );
  return { p, id, backupDir, backupPlugin, stageDir };
}

describe('recoverInterruptedInstall', () => {
  it('rolls back an interrupted directory replacement and restores config registration', async () => {
    const home = makeTempDir('tavern-rec-dir-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p, backupDir, stageDir } = setupInterrupted(home, 'replacing', 'directory', (paths) => {
      fs.rmSync(paths.installed, { recursive: true, force: true });
    });
    expect(fs.existsSync(p.installed)).toBe(false);

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(true);
    expect(result.replacement).toBe('directory');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, RECEIPT_NAME))).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toEqual({ enabled: true, note: 'keep' });
    expect(cfg.plugins.other.enabled).toBe(true);
    expect(cfg.userSettings.theme).toBe('dark');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(fs.existsSync(stageDir)).toBe(false);
    expect(fs.existsSync(backupDir)).toBe(false);
  });

  it('rolls back an interrupted in-place upgrade with a synchronous copy', async () => {
    const home = makeTempDir('tavern-rec-inplace-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p, backupDir, stageDir } = setupInterrupted(home, 'verifying', 'in-place', (paths) => {
      fs.writeFileSync(
        path.join(paths.installed, 'dist', 'agy', 'mcp-server.js'),
        "export const v = '2.0.0';",
        'utf8',
      );
      fs.mkdirSync(path.join(paths.installed, 'agents'), { recursive: true });
      fs.writeFileSync(path.join(paths.installed, 'agents', 'v2-only.md'), 'v2 only', 'utf8');
      fs.rmSync(path.join(paths.installed, 'dist', 'ui', 'index.html'), { force: true });
    });

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(true);
    expect(result.replacement).toBe('in-place');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, 'dist', 'ui', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(p.installed, 'agents', 'v2-only.md'))).toBe(false);
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toEqual({ enabled: true, note: 'keep' });
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(fs.existsSync(stageDir)).toBe(false);
    expect(fs.existsSync(backupDir)).toBe(false);
  });

  it('does not roll back an install interrupted after verification', async () => {
    const home = makeTempDir('tavern-rec-verified-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p, stageDir } = setupInterrupted(home, 'verified', 'directory', (paths) => {
      fs.writeFileSync(
        path.join(paths.installed, 'dist', 'agy', 'mcp-server.js'),
        "export const v = '2.0.0';",
        'utf8',
      );
      fs.writeFileSync(path.join(paths.installed, 'agents-v2.txt'), 'v2', 'utf8');
    });

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(false);
    expect(result.reason).toBe('verified');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('2.0.0');
    expect(fs.existsSync(path.join(p.installed, 'agents-v2.txt'))).toBe(true);
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(fs.existsSync(stageDir)).toBe(false);
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toEqual({ enabled: true, note: 'keep' });
  });

  it('leaves the current installation untouched when the backup is missing', async () => {
    const home = makeTempDir('tavern-rec-missing-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    fs.writeFileSync(
      p.config,
      JSON.stringify({ plugins: { 'tavern-in-agy': { enabled: false }, other: { enabled: true } } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(p.data, RECOVERY_NAME),
      JSON.stringify({
        id: 'missing-backup-id',
        previous: { enabled: true },
        replacement: 'directory',
        hadInstallation: true,
        phase: 'replacing',
      }),
      'utf8',
    );
    const before = fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8');

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(false);
    expect(result.reason).toBe('backup-missing');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toBe(before);
    // The rename never happened, so nothing was replaced: registration is restored and the stale
    // marker is dropped instead of leaving the plugin disabled forever.
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toEqual({ enabled: true });
    expect(cfg.plugins.other.enabled).toBe(true);
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
  });

  it('never replaces an intact installation with a half-copied in-place backup', async () => {
    const home = makeTempDir('tavern-rec-partial-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    const id = 'recovery-partial-inplace';
    const backupDir = path.join(p.data, 'backups', id);
    const backupPlugin = path.join(backupDir, 'plugin');
    fs.mkdirSync(path.join(backupPlugin, 'dist', 'agy'), { recursive: true });
    // Only part of the old tree made it into the backup before the worker died.
    fs.writeFileSync(path.join(backupPlugin, 'package.json'), '{"name":"tavern-in-agy","version":"1.0.0"}', 'utf8');
    fs.writeFileSync(
      p.config,
      JSON.stringify({ plugins: { 'tavern-in-agy': { enabled: false, note: 'keep' }, other: { enabled: true } } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(p.data, RECOVERY_NAME),
      JSON.stringify({
        id,
        previous: { enabled: true, note: 'keep' },
        replacement: 'in-place',
        hadInstallation: true,
        phase: 'replacing',
        backupComplete: false,
      }),
      'utf8',
    );

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(false);
    expect(result.reason).toBe('backup-incomplete');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, 'dist', 'ui', 'index.html'))).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy']).toEqual({ enabled: true, note: 'keep' });
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(fs.existsSync(backupDir)).toBe(false);
  });

  it('restores from a completed in-place backup when the marker says so', async () => {
    const home = makeTempDir('tavern-rec-inplace-done-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p, backupDir } = setupInterrupted(home, 'replacing', 'in-place', (paths) => {
      fs.writeFileSync(
        path.join(paths.installed, 'dist', 'agy', 'mcp-server.js'),
        "export const v = '2.0.0';",
        'utf8',
      );
      fs.rmSync(path.join(paths.installed, 'dist', 'ui', 'index.html'), { force: true });
    });
    // The in-place overwrite had already started, so the backup copy had finished.
    const markerPath = path.join(p.data, RECOVERY_NAME);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    fs.writeFileSync(markerPath, JSON.stringify({ ...marker, backupComplete: true }), 'utf8');

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(true);
    expect(result.replacement).toBe('in-place');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, 'dist', 'ui', 'index.html'))).toBe(true);
    expect(fs.existsSync(backupDir)).toBe(false);
  });

  it('returns none when no recovery marker exists', async () => {
    const home = makeTempDir('tavern-rec-none-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(false);
    expect(result.reason).toBe('none');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
  });
});

describe('installPlugin recovery marker lifecycle', () => {
  it('writes the verifying marker before hash verification and clears it on success', async () => {
    const home = makeTempDir('tavern-rec-marker-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    let verifyingMarker: any = null;

    const res = await installPlugin({
      source: makeSource('1.1.0'),
      home,
      afterPromote: () => {
        verifyingMarker = JSON.parse(fs.readFileSync(path.join(p.data, RECOVERY_NAME), 'utf8'));
      },
    });

    expect(res.version).toBe('1.1.0');
    expect(verifyingMarker).toBeTruthy();
    expect(verifyingMarker.phase).toBe('verifying');
    expect(verifyingMarker.replacement).toBe('directory');
    expect(verifyingMarker.hadInstallation).toBe(true);
    expect(verifyingMarker.backupComplete).toBe(true);
    expect(verifyingMarker.previous).toEqual({ enabled: true });
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
  });

  it('clears the marker after a rolled back failure', async () => {
    const home = makeTempDir('tavern-rec-rollback-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);

    await expect(
      installPlugin({
        source: makeSource('1.1.0'),
        home,
        afterPromote: () => {
          throw new Error('boom');
        },
      }),
    ).rejects.toThrow('boom');

    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
  });

  it('recovers an interrupted install before installing when recoverOnInterrupt is set', async () => {
    const home = makeTempDir('tavern-rec-oninterrupt-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p } = setupInterrupted(home, 'replacing', 'directory', (paths) => {
      fs.rmSync(paths.installed, { recursive: true, force: true });
    });
    let restoredDuringBeforePromote = '';

    const res = await installPlugin({
      source: makeSource('1.1.0'),
      home,
      recoverOnInterrupt: true,
      beforePromote: () => {
        const file = path.join(p.installed, 'dist', 'agy', 'mcp-server.js');
        restoredDuringBeforePromote = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      },
    });

    expect(res.version).toBe('1.1.0');
    expect(restoredDuringBeforePromote).toContain('1.0.0');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.1.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy'].enabled).toBe(true);
  });

  it('marks the in-place backup complete before overwriting the installation', async () => {
    const home = makeTempDir('tavern-rec-inplace-marker-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    let verifyingMarker: any = null;

    const res = await installPlugin({
      source: makeSource('1.1.0'),
      home,
      forceInPlace: true,
      afterPromote: () => {
        verifyingMarker = JSON.parse(fs.readFileSync(path.join(p.data, RECOVERY_NAME), 'utf8'));
      },
    });

    expect(res.replacement).toBe('in-place');
    expect(verifyingMarker.phase).toBe('verifying');
    expect(verifyingMarker.replacement).toBe('in-place');
    expect(verifyingMarker.backupComplete).toBe(true);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.1.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
  });

  it('refuses to recover while the maintenance lock is held by a live process', async () => {
    const home = makeTempDir('tavern-rec-lockbusy-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p } = setupInterrupted(home, 'verifying', 'directory', (paths) => {
      fs.writeFileSync(
        path.join(paths.installed, 'dist', 'agy', 'mcp-server.js'),
        "export const v = '2.0.0';",
        'utf8',
      );
    });
    const lockDir = path.join(p.root, 'antigravity', '.tavern-in-agy-maintenance.lock');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(
      path.join(lockDir, 'owner.json'),
      JSON.stringify({ pid: process.pid, token: 'active', at: Date.now() }),
      'utf8',
    );

    const result = recoverInterruptedInstall(p);
    expect(result).toEqual({ recovered: false, reason: 'lock-busy' });
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('2.0.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(true);
  });

  it('restores in-place without deleting the installed root directory itself', async () => {
    const home = makeTempDir('tavern-rec-inplace-ino-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const { p } = setupInterrupted(home, 'verifying', 'in-place', (paths) => {
      fs.writeFileSync(
        path.join(paths.installed, 'dist', 'agy', 'mcp-server.js'),
        "export const v = '2.0.0';",
        'utf8',
      );
      fs.writeFileSync(path.join(paths.installed, 'extra-v2.txt'), 'remove me', 'utf8');
    });
    const dirInoBefore = fs.statSync(p.installed).ino;

    const result = recoverInterruptedInstall(p);
    expect(result.recovered).toBe(true);
    expect(fs.statSync(p.installed).ino).toBe(dirInoBefore);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, 'extra-v2.txt'))).toBe(false);
  });

  it('does not mark rolledBack or rewrite config when beforePromote throws', async () => {
    const home = makeTempDir('tavern-rec-before-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    const configRaw = JSON.stringify({
      plugins: { 'tavern-in-agy': { enabled: true, marker: 'untouched' } },
    });
    fs.writeFileSync(p.config, configRaw, 'utf8');
    const mtimeBefore = fs.statSync(p.config).mtimeMs;

    let caught: any = null;
    try {
      await installPlugin({
        source: makeSource('1.1.0'),
        home,
        beforePromote: () => {
          throw new Error('pre-promote stop');
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught?.message).toBe('pre-promote stop');
    expect(caught?.rolledBack).toBeFalsy();
    expect(fs.readFileSync(p.config, 'utf8')).toBe(configRaw);
    expect(fs.statSync(p.config).mtimeMs).toBe(mtimeBefore);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
  });

  it('removes extra files written during failed in-place promotion rollback', async () => {
    const home = makeTempDir('tavern-rec-inplace-rollback-');
    await installPlugin({ source: makeSource('1.0.0'), home });
    const p = maintenancePaths(home);
    const v2Source = makeSource('1.1.0');
    fs.mkdirSync(path.join(v2Source, 'dist', 'agy', 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(v2Source, 'dist', 'agy', 'chunks', 'new-chunk.js'), 'export const x = 2;', 'utf8');

    let caught: any = null;
    try {
      await installPlugin({
        source: v2Source,
        home,
        forceInPlace: true,
        afterPromote: ({ paths }) => {
          fs.writeFileSync(path.join(paths.installed, 'partial-leftover.tmp'), 'leftover', 'utf8');
          throw new Error('simulated mid-install failure');
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught?.message).toBe('simulated mid-install failure');
    expect(caught?.rolledBack).toBe(true);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.installed, 'partial-leftover.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(p.installed, 'dist', 'agy', 'chunks', 'new-chunk.js'))).toBe(false);
  });
});
