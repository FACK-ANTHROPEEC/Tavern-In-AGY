import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  UPDATE_PROGRESS_STEPS,
  blockingActivityItems,
  describeInstallStatus,
  describeUpdateStatus,
  formatCheckedAt,
  isInstallInProgress,
  isMajorVersionChange,
  isSafeReleaseUrl,
  isUpdateSnapshotStale,
  resolveUpdateStatus,
  shouldShowUpdateBanner,
  warningActivityItems,
  type UpdateSnapshot,
} from '../src/ui/update-view';

const root = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'App.tsx'), 'utf8');
const panelSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'UpdatePanel.tsx'), 'utf8');
const viewSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'update-view.ts'), 'utf8');

function snapshot(overrides: Partial<UpdateSnapshot> = {}): UpdateSnapshot {
  return {
    status: 'available',
    channel: 'stable',
    currentVersion: '0.14.2',
    version: '0.15.0',
    prerelease: false,
    releaseUrl: 'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/tag/v0.15.0',
    notes: '修复若干问题',
    canInstall: true,
    dismissedVersion: '',
    checkedAtMs: 1_700_000_000_000,
    cached: false,
    ...overrides,
  };
}

describe('update banner visibility', () => {
  it('shows for an available, undismissed update on desktop', () => {
    expect(shouldShowUpdateBanner(snapshot())).toBe(true);
    expect(shouldShowUpdateBanner(snapshot(), { companionMode: false })).toBe(true);
  });

  it('hides once the version was dismissed', () => {
    expect(shouldShowUpdateBanner(snapshot({ dismissedVersion: '0.15.0' }))).toBe(false);
    // A newer release than the dismissed one shows again.
    expect(
      shouldShowUpdateBanner(snapshot({ version: '0.16.0', dismissedVersion: '0.15.0' })),
    ).toBe(true);
  });

  it('hides when already current / idle / missing', () => {
    expect(shouldShowUpdateBanner(snapshot({ status: 'current' }))).toBe(false);
    expect(shouldShowUpdateBanner(snapshot({ status: 'idle' }))).toBe(false);
    expect(shouldShowUpdateBanner(null)).toBe(false);
    expect(shouldShowUpdateBanner(undefined)).toBe(false);
    expect(shouldShowUpdateBanner(snapshot({ version: '' }))).toBe(false);
  });

  it('is hidden entirely in Companion (mobile) mode', () => {
    expect(shouldShowUpdateBanner(snapshot(), { companionMode: true })).toBe(false);
  });
});

describe('update status copy table (plan §3.7)', () => {
  it('maps every check status to its copy', () => {
    expect(
      describeUpdateStatus('current', { version: '0.14.2', currentVersion: '0.14.2' }),
    ).toBe('已是最新版本 v0.14.2');
    expect(
      describeUpdateStatus('available', { version: '0.15.0', currentVersion: '0.14.2' }),
    ).toBe('发现新版本 v0.15.0（当前 v0.14.2）');
    expect(describeUpdateStatus('no-release')).toBe('该仓库暂无发布');
    expect(describeUpdateStatus('unsupported-release')).toBe(
      '发现新版本，但版本号不符合规范，请手动查看 Releases',
    );
    expect(describeUpdateStatus('rate-limited')).toBe('GitHub 接口限流，稍后自动重试');
    expect(describeUpdateStatus('unconfigured')).toBe(
      '未配置有效的 GitHub 仓库地址（project.json）',
    );
    expect(describeUpdateStatus('invalid-config')).toBe(
      '未配置有效的 GitHub 仓库地址（project.json）',
    );
    expect(describeUpdateStatus('error')).toBe(
      '检查失败：网络或服务异常，可稍后重试或手动前往 Releases',
    );
    expect(describeUpdateStatus('idle')).toBe('尚未检查更新');
  });

  it('prefers a normalized available snapshot, otherwise the latest real check result', () => {
    expect(resolveUpdateStatus(snapshot())).toBe('available');
    expect(resolveUpdateStatus(undefined)).toBe('idle');
    expect(
      resolveUpdateStatus(snapshot({ status: 'current', checkStatus: 'rate-limited' })),
    ).toBe('rate-limited');
    expect(resolveUpdateStatus(snapshot({ status: 'current', checkStatus: 'error' }))).toBe(
      'error',
    );
    // A stale `available` check result must not override a current snapshot.
    expect(resolveUpdateStatus(snapshot({ status: 'current', checkStatus: 'available' }))).toBe(
      'current',
    );
  });
});

describe('install status copy (plan §3.7 / §4.7)', () => {
  it('maps the progress phases preparing → downloading → verifying → installing', () => {
    expect(UPDATE_PROGRESS_STEPS.map((step) => step.label)).toEqual([
      '准备中',
      '下载中',
      '校验中',
      '安装中',
    ]);
    expect(describeInstallStatus('preparing')).toBe('准备中');
    expect(describeInstallStatus('downloading')).toBe('下载中');
    expect(describeInstallStatus('verifying')).toBe('校验中');
    expect(describeInstallStatus('installing')).toBe('安装中');
    expect(isInstallInProgress('preparing')).toBe(true);
    expect(isInstallInProgress('downloading')).toBe(true);
    expect(isInstallInProgress('verifying')).toBe(true);
    expect(isInstallInProgress('installing')).toBe(true);
    expect(isInstallInProgress('ready')).toBe(false);
    expect(isInstallInProgress('completed')).toBe(false);
    expect(isInstallInProgress('failed')).toBe(false);
  });

  it('renders ready / completed / failure copy', () => {
    expect(describeInstallStatus('ready', { version: '0.15.0' })).toBe(
      '已下载 v0.15.0，尚未安装',
    );
    expect(describeInstallStatus('completed')).toBe(
      '更新完成，请重启 Antigravity 以启用新版本',
    );
    expect(describeInstallStatus('failed', { error: 'sha256 不匹配' })).toBe(
      '更新失败：sha256 不匹配',
    );
    expect(describeInstallStatus('failed')).toContain('未知原因');
    const rolledBack = describeInstallStatus('rolled-back', { error: '文件被占用' });
    expect(rolledBack).toContain('已回滚');
    expect(rolledBack).toContain('文件被占用');
  });
});

describe('update view helpers', () => {
  it('only treats level=block activity items as blocking', () => {
    const items = [
      { id: 'turn', level: 'block' as const, label: '剧情回合进行中', source: 'disk' as const },
      { id: 'state', level: 'warn' as const, label: '状态文件读不到', source: 'disk' as const },
    ];
    expect(blockingActivityItems(items).map((i) => i.id)).toEqual(['turn']);
    expect(warningActivityItems(items).map((i) => i.id)).toEqual(['state']);
    expect(blockingActivityItems(undefined)).toEqual([]);
  });

  it('only allows backend-style https GitHub release URLs as links', () => {
    expect(
      isSafeReleaseUrl('https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/tag/v0.15.0'),
    ).toBe(true);
    expect(isSafeReleaseUrl('http://github.com/a/b/releases')).toBe(false);
    expect(isSafeReleaseUrl('https://example.com/a/b/releases')).toBe(false);
    expect(isSafeReleaseUrl('https://user:pass@github.com/a/b/releases')).toBe(false);
    expect(isSafeReleaseUrl('https://github.com:444/a/b/releases')).toBe(false);
    expect(isSafeReleaseUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeReleaseUrl('')).toBe(false);
    expect(isSafeReleaseUrl(undefined)).toBe(false);
  });

  it('flags cross-major upgrades for the confirm dialog', () => {
    expect(isMajorVersionChange('0.14.2', '1.0.0')).toBe(true);
    expect(isMajorVersionChange('0.14.2', '0.15.0')).toBe(false);
    expect(isMajorVersionChange('v0.14.2', 'v0.15.0-beta.1')).toBe(false);
    expect(isMajorVersionChange('', '0.15.0')).toBe(false);
  });

  it('formats the last check time', () => {
    expect(formatCheckedAt(0)).toBe('尚未检查');
    expect(formatCheckedAt(undefined)).toBe('尚未检查');
    expect(formatCheckedAt(1_700_000_000_000)).not.toBe('尚未检查');
  });

  it('uses 15-minute staleness for uninstallable updates and 12-hour staleness otherwise', () => {
    const now = 1_700_000_000_000;
    const min = 60 * 1000;
    const hr = 60 * min;
    expect(isUpdateSnapshotStale(undefined, now)).toBe(true);
    expect(isUpdateSnapshotStale(snapshot({ checkedAtMs: 0 }), now)).toBe(true);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: false, checkedAtMs: now - 14 * min }), now)).toBe(false);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: false, checkedAtMs: now - 15 * min }), now)).toBe(true);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: true, notes: '', checkedAtMs: now - 14 * min }), now)).toBe(false);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: true, notes: '', checkedAtMs: now - 15 * min }), now)).toBe(true);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: true, checkedAtMs: now - 11 * hr }), now)).toBe(false);
    expect(isUpdateSnapshotStale(snapshot({ canInstall: true, checkedAtMs: now - 12 * hr }), now)).toBe(true);
  });
});

describe('update UI source wiring', () => {
  it('mounts the banner next to the version-mismatch notice', () => {
    const mismatchIdx = appSrc.indexOf('检测到插件配置与已编译产物版本不一致');
    const bannerIdx = appSrc.indexOf('<UpdateBanner');
    const originsIdx = appSrc.indexOf('{newOrigins.length > 0 && (');
    expect(mismatchIdx).toBeGreaterThan(-1);
    expect(bannerIdx).toBeGreaterThan(mismatchIdx);
    expect(bannerIdx).toBeLessThan(originsIdx);
    expect(appSrc.match(/<UpdateBanner\b/g) ?? []).toHaveLength(1);
    expect(panelSrc).toContain('className="resource-notice"');
  });

  it('adds the 🔄 关于与更新 sub-tab under 状态与设置', () => {
    expect(appSrc).toContain(
      "const [stateSubTab, setStateSubTab] = useState<'overview' | 'appearance' | 'text' | 'runtime' | 'extensions' | 'connect' | 'about'>('overview')",
    );
    expect(appSrc).toContain("setStateSubTab('about')");
    expect(appSrc).toContain('🔄 关于与更新');
    expect(appSrc).toContain("stateSubTab === 'about' && (");
    expect(appSrc).toContain('<UpdateAboutCard');
    for (const copy of ['更新渠道', '自动检查更新', '检查更新', '上次检查时间']) {
      expect(panelSrc).toContain(copy);
    }
    expect(panelSrc).toContain('<option value="stable">稳定版</option>');
    expect(panelSrc).toContain('<option value="beta">测试版</option>');
  });

  it('renders release notes as plain text only (no dangerouslySetInnerHTML)', () => {
    for (const src of [appSrc, panelSrc, viewSrc]) {
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toMatch(/innerHTML\s*=/);
    }
    expect(panelSrc).toContain("whiteSpace: 'pre-wrap'");
    expect(panelSrc).toContain('<pre style={NOTES_PRE_STYLE}');
    expect(panelSrc).toContain("{notes || (checking ? '正在获取更新说明…' : '该版本未提供更新说明。')}");
    expect(panelSrc).not.toContain('<a href={releaseUrl}');
  });

  it('hides the whole update UI in Companion mode', () => {
    expect(viewSrc).toContain('if (options.companionMode) return false;');
    expect(panelSrc.match(/if \(companionMode\) return null;/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(panelSrc).toContain('shouldShowUpdateBanner(updateInfo, { companionMode })');
    const aboutBtnIdx = appSrc.indexOf("setStateSubTab('about')");
    const aboutBtnWindow = appSrc.slice(Math.max(0, aboutBtnIdx - 220), aboutBtnIdx);
    expect(aboutBtnWindow).toContain('{!companionMode && (');
    const aboutCardSrc = panelSrc.slice(panelSrc.indexOf('export function UpdateAboutCard'));
    expect(aboutCardSrc).not.toContain('shouldShowUpdateBanner(');
    expect(appSrc).toContain('!imPendingRef.current && !updateFlowLockedRef.current');
  });

  it('wires the update actions, polling intervals and confirm dialog', () => {
    for (const action of [
      'story_app_check_update',
      'story_app_dismiss_update',
      'story_app_install_update',
      'story_app_update_status',
      'story_app_check_activity',
    ]) {
      expect(appSrc).toContain(`callAppTool(app, '${action}'`);
    }
    expect(appSrc).toContain("submitUpdateInstall(version, 'update')");
    expect(appSrc).toContain("submitUpdateInstall(version, 'install'");
    expect(appSrc).toContain('updateChannel: nextChannel');
    expect(appSrc).toContain('autoCheckUpdates: enabled');
    expect(appSrc).toContain('}, 1500);');
    expect(appSrc).toContain('}, 5000);');
    expect(appSrc).toContain(
      '将下载 v{data?.updateInfo?.version}；没有进行中的任务时直接安装，完成后需重启 Antigravity。',
    );
    expect(panelSrc).toContain('侧栏有消息正在发送');
  });

  it('never sends the sidebar pendingSend state to the backend', () => {
    const idx = appSrc.indexOf("story_app_install_update'");
    expect(idx).toBeGreaterThan(-1);
    let searchFrom = 0;
    let occurrences = 0;
    while (true) {
      const found = appSrc.indexOf("callAppTool(app, 'story_app_install_update'", searchFrom);
      if (found === -1) break;
      occurrences += 1;
      const snippet = appSrc.slice(found, found + 220);
      expect(snippet).not.toContain('pendingSend');
      searchFrom = found + 10;
    }
    expect(occurrences).toBeGreaterThanOrEqual(1);
  });

  it('contains no external jump links in the update UI', () => {
    expect(panelSrc).not.toContain('<a ');
    expect(panelSrc).not.toContain('target="_blank"');
    expect(panelSrc).not.toContain('href=');
    expect(panelSrc).not.toContain('前往下载');
    expect(panelSrc).not.toContain('手动下载');
    expect(panelSrc).not.toContain('打开 Releases 页面');
    expect(panelSrc).toContain('正在获取更新说明…');
    expect(appSrc).toContain('onLoadNotes={() => {');
    expect(panelSrc).not.toContain('ReleaseLink');
  });

  it('keeps the update UI free of direct network calls', () => {
    const appUpdateStateIdx = appSrc.indexOf('// ── 插件内更新（banner');
    const appUpdateStateEnd = appSrc.indexOf('const client = new CompanionAppClient();', appUpdateStateIdx);
    const appUpdateHandlersIdx = appSrc.indexOf('async function refreshUpdateInfo(');
    const appUpdateHandlersEnd = appSrc.indexOf('async function handleSelectDirectorSubagent(');
    const appUpdateAboutIdx = appSrc.indexOf('<UpdateAboutCard');
    const appUpdateAboutEnd = appSrc.indexOf('/>', appUpdateAboutIdx);
    expect(appUpdateStateIdx).toBeGreaterThan(-1);
    expect(appUpdateStateEnd).toBeGreaterThan(appUpdateStateIdx);
    expect(appUpdateHandlersIdx).toBeGreaterThan(-1);
    expect(appUpdateHandlersEnd).toBeGreaterThan(appUpdateHandlersIdx);
    expect(appUpdateAboutIdx).toBeGreaterThan(-1);
    expect(appUpdateAboutEnd).toBeGreaterThan(appUpdateAboutIdx);

    const updateSlices = [
      panelSrc,
      viewSrc,
      appSrc.slice(appUpdateStateIdx, appUpdateStateEnd),
      appSrc.slice(appUpdateHandlersIdx, appUpdateHandlersEnd),
      appSrc.slice(appUpdateAboutIdx, appUpdateAboutEnd + 2),
    ];
    for (const src of updateSlices) {
      expect(src).not.toMatch(/\bfetch\s*\(/);
      expect(src).not.toContain('XMLHttpRequest');
      expect(src).not.toMatch(/window\.open\s*\(/);
      expect(src).not.toContain('navigator.sendBeacon');
      expect(src).not.toContain('api.github.com');
    }
    expect(appSrc).not.toContain('api.github.com');
  });
});
