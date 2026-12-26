/**
 * Pure, DOM-free view helpers for the in-plugin update flow.
 *
 * The backend (GitHub Releases checker + update worker) is the single source of
 * truth; the side pane only renders the snapshots it receives. Keeping these
 * helpers free of React/DOM makes them directly unit-testable under vitest's
 * node environment.
 */

import type {
  UpdateChannel as CoreUpdateChannel,
  UpdateSnapshot as CoreUpdateSnapshot,
  UpdateStatus as CoreUpdateStatus,
} from '../core/update-check';

/** Channel and snapshot shapes are owned by the backend checker; the pane only renders them. */
export type UpdateChannel = CoreUpdateChannel;
export type UpdateCheckStatus = CoreUpdateStatus;
export type UpdateStatus = UpdateCheckStatus | 'idle';

/**
 * Stable snapshot shape returned by story_app_bootstrap / story_app_check_update /
 * story_app_dismiss_update (docs/UPDATE_CHECK_PLAN.md §3.3).
 */
export type UpdateSnapshot = CoreUpdateSnapshot;

export type UpdateInstallStatus =
  | 'idle'
  | 'preparing'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'completed'
  | 'failed'
  | 'rolled-back';

export interface UpdateActivityItem {
  id: string;
  level: 'block' | 'warn';
  label: string;
  source?: 'disk' | 'process';
}

export interface UpdateInstallState {
  status: UpdateInstallStatus;
  version?: string;
  attemptId?: string;
  error?: string;
  busyItems?: UpdateActivityItem[];
  at?: number;
}

/** Matches the backend update-check cache TTL (12 h). */
export const UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000;
/** Matches the backend retry interval for available updates whose asset is not installable yet (15 min). */
export const UNINSTALLABLE_UPDATE_RETRY_MS = 15 * 60 * 1000;

export function isUpdateSnapshotStale(
  info: UpdateSnapshot | null | undefined,
  now = Date.now(),
): boolean {
  if (!info || !info.checkedAtMs) return true;
  const ttl =
    info.status === 'available' && (!info.canInstall || !info.notes)
      ? UNINSTALLABLE_UPDATE_RETRY_MS
      : UPDATE_CHECK_TTL_MS;
  return now - info.checkedAtMs >= ttl;
}

export const UPDATE_PROGRESS_STEPS: ReadonlyArray<{
  status: UpdateInstallStatus;
  label: string;
}> = [
  { status: 'preparing', label: '准备中' },
  { status: 'downloading', label: '下载中' },
  { status: 'verifying', label: '校验中' },
  { status: 'installing', label: '安装中' },
];

/** Show the top banner only for a fresh, undismissed update on desktop. */
export function shouldShowUpdateBanner(
  updateInfo: UpdateSnapshot | null | undefined,
  options: { companionMode?: boolean } = {},
): boolean {
  if (options.companionMode) return false;
  if (!updateInfo) return false;
  if (updateInfo.status !== 'available') return false;
  if (!updateInfo.version) return false;
  return updateInfo.version !== (updateInfo.dismissedVersion || '');
}

/**
 * Pick the status whose copy should be shown. `available` from the normalized
 * snapshot always wins; otherwise the most recent real check result explains
 * why there is no actionable update (rate-limited / error / ...).
 */
export function resolveUpdateStatus(updateInfo?: UpdateSnapshot | null): UpdateStatus {
  if (!updateInfo) return 'idle';
  if (updateInfo.status === 'available') return 'available';
  const checkStatus = updateInfo.checkStatus;
  if (checkStatus && checkStatus !== 'available') return checkStatus;
  return updateInfo.status;
}

/** Status copy table from docs/UPDATE_CHECK_PLAN.md §3.7. */
export function describeUpdateStatus(
  status: UpdateStatus,
  ctx: { version?: string; currentVersion?: string } = {},
): string {
  const version = ctx.version || '';
  const current = ctx.currentVersion || ctx.version || '';
  switch (status) {
    case 'current':
      return version || current ? `已是最新版本 v${version || current}` : '已是最新版本';
    case 'available':
      return version ? `发现新版本 v${version}（当前 v${current}）` : '发现新版本';
    case 'no-release':
      return '该仓库暂无发布';
    case 'unsupported-release':
      return '发现新版本，但版本号不符合规范，请手动查看 Releases';
    case 'rate-limited':
      return 'GitHub 接口限流，稍后自动重试';
    case 'unconfigured':
    case 'invalid-config':
      return '未配置有效的 GitHub 仓库地址（project.json）';
    case 'error':
      return '检查失败：网络或服务异常，可稍后重试或手动前往 Releases';
    case 'idle':
    default:
      return '尚未检查更新';
  }
}

/** True while the worker state machine is mid-flight (UI polling + input lock). */
export function isInstallInProgress(status: UpdateInstallStatus): boolean {
  return (
    status === 'preparing' ||
    status === 'downloading' ||
    status === 'verifying' ||
    status === 'installing'
  );
}

/** Short label for a single install state (also used for progress steps / badges). */
export function installProgressLabel(status: UpdateInstallStatus): string {
  switch (status) {
    case 'preparing':
      return '准备中';
    case 'downloading':
      return '下载中';
    case 'verifying':
      return '校验中';
    case 'installing':
      return '安装中';
    case 'ready':
      return '已下载待安装';
    case 'completed':
      return '更新完成，请重启 Antigravity 以启用新版本';
    case 'failed':
      return '更新失败';
    case 'rolled-back':
      return '已回滚到旧版本';
    case 'idle':
    default:
      return '无进行中的更新';
  }
}

/**
 * Long-form copy for the install flow (docs/UPDATE_CHECK_PLAN.md §4.7).
 * `failed` / `rolled-back` always surface the backend-provided reason.
 */
export function describeInstallStatus(
  status: UpdateInstallStatus,
  ctx: { version?: string; error?: string } = {},
): string {
  switch (status) {
    case 'ready':
      return ctx.version ? `已下载 v${ctx.version}，尚未安装` : '已下载，尚未安装';
    case 'completed':
      return '更新完成，请重启 Antigravity 以启用新版本';
    case 'failed':
      return `更新失败：${ctx.error || '未知原因'}`;
    case 'rolled-back':
      return `安装失败，已回滚到旧版本：${ctx.error || '未知原因'}`;
    default:
      return installProgressLabel(status);
  }
}

/** Only `level === 'block'` items actually hold back the install. */
export function blockingActivityItems(
  items?: UpdateActivityItem[] | null,
): UpdateActivityItem[] {
  return (items ?? []).filter((item) => item && item.level === 'block');
}

export function warningActivityItems(
  items?: UpdateActivityItem[] | null,
): UpdateActivityItem[] {
  return (items ?? []).filter((item) => item && item.level === 'warn');
}

export function formatCheckedAt(checkedAtMs?: number): string {
  if (!checkedAtMs || !Number.isFinite(checkedAtMs)) return '尚未检查';
  const date = new Date(checkedAtMs);
  if (Number.isNaN(date.getTime())) return '尚未检查';
  try {
    return date.toLocaleString();
  } catch {
    return date.toISOString();
  }
}

/**
 * Only backend-validated GitHub Release URLs may be opened as links; anything
 * else is rendered as inert text for manual copying.
 */
export function isSafeReleaseUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.hostname !== 'github.com') return false;
  if (parsed.username || parsed.password || parsed.port) return false;
  return true;
}

/** Cross-major upgrades deserve an extra confirm line (§4.7 step 1). */
export function isMajorVersionChange(
  currentVersion?: string,
  nextVersion?: string,
): boolean {
  const majorOf = (value?: string): number | null => {
    const match = /^v?(\d+)\.\d+\.\d+/.exec((value ?? '').trim());
    return match ? Number(match[1]) : null;
  };
  const current = majorOf(currentVersion);
  const next = majorOf(nextVersion);
  return current !== null && next !== null && current !== next;
}
