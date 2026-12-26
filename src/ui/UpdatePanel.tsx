import React, { useState } from 'react';
import {
  UPDATE_PROGRESS_STEPS,
  blockingActivityItems,
  describeInstallStatus,
  describeUpdateStatus,
  formatCheckedAt,
  installProgressLabel,
  isInstallInProgress,
  resolveUpdateStatus,
  shouldShowUpdateBanner,
  warningActivityItems,
  type UpdateChannel,
  type UpdateInstallState,
  type UpdateSnapshot,
} from './update-view';

const NOTES_PRE_STYLE: React.CSSProperties = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  overflowWrap: 'anywhere',
  margin: '6px 0 0',
  padding: '6px 8px',
  maxHeight: 280,
  overflow: 'auto',
  fontSize: 12,
  lineHeight: 1.5,
  background: 'rgba(0, 0, 0, 0.2)',
  borderRadius: 4,
};

export interface UpdateBannerProps {
  updateInfo?: UpdateSnapshot | null;
  companionMode?: boolean;
  updateDisabled?: boolean;
  checking?: boolean;
  onLoadNotes?: () => void;
  onUpdate: () => void;
  onDismiss: () => void;
}

/** Top-of-pane update notice, mounted next to the version-mismatch notice. */
export function UpdateBanner({
  updateInfo,
  companionMode = false,
  updateDisabled = false,
  checking = false,
  onLoadNotes,
  onUpdate,
  onDismiss,
}: UpdateBannerProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [requestedVersion, setRequestedVersion] = useState('');
  if (!shouldShowUpdateBanner(updateInfo, { companionMode }) || !updateInfo) return null;
  const version = updateInfo.version || '';
  const current = updateInfo.currentVersion || '';
  const notes = typeof updateInfo.notes === 'string' ? updateInfo.notes.trim() : '';
  const toggleNotes = () => {
    const nextOpen = !notesOpen;
    setNotesOpen(nextOpen);
    if (nextOpen && !notes && !checking && version && requestedVersion !== version && onLoadNotes) {
      setRequestedVersion(version);
      onLoadNotes();
    }
  };
  return (
    <aside className="resource-notice" role="status" aria-label="插件更新提示">
      <div>
        <strong>
          发现新版本 v{version}（当前 v{current}）
          {updateInfo.prerelease && (
            <span className="badge" style={{ marginLeft: 6 }}>
              Beta
            </span>
          )}
        </strong>
        <div
          className="row-actions"
          style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}
        >
          {updateInfo.canInstall && (
            <button
              className="btn btn-xs btn-primary"
              disabled={updateDisabled}
              onClick={onUpdate}
              title={updateDisabled ? '当前有消息正在发送或更新正在进行' : '下载并安装此版本'}
            >
              更新
            </button>
          )}
          <button className="btn btn-xs" onClick={toggleNotes}>
            {notesOpen ? '收起更新说明' : '更新说明'}
          </button>
          <button className="btn btn-xs" onClick={onDismiss}>
            忽略此版本
          </button>
        </div>
        {!updateInfo.canInstall && (
          <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
            该版本暂未提供可自动安装包
          </div>
        )}
        {notesOpen && (
          <pre style={NOTES_PRE_STYLE} aria-label="更新说明">
            {notes || (checking ? '正在获取更新说明…' : '该版本未提供更新说明。')}
          </pre>
        )}
        <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
          更新完成后需手动重启 Antigravity 以启用新版本。
        </div>
      </div>
    </aside>
  );
}

interface InstallStatusBodyProps {
  install: UpdateInstallState;
  pendingSend?: boolean;
  canRetry?: boolean;
  onInstallReady?: () => void;
  onRefreshActivity?: () => void;
  onUpdate?: () => void;
}

/** Shared install-flow body: progress steps / ready list / completed / failure reason. */
function InstallStatusBody({
  install,
  pendingSend = false,
  canRetry = false,
  onInstallReady,
  onRefreshActivity,
  onUpdate,
}: InstallStatusBodyProps) {
  const installStatus = install.status;
  const activeItems = install.busyItems ?? [];
  const blocking = blockingActivityItems(activeItems);
  const warnings = warningActivityItems(activeItems);
  const readyBlocked = blocking.length > 0 || pendingSend;
  return (
    <>
      {isInstallInProgress(installStatus) && (
        <div style={{ marginTop: 6 }}>
          <div>
            {UPDATE_PROGRESS_STEPS.map((step, idx) => (
              <React.Fragment key={step.status}>
                {idx > 0 ? ' → ' : ''}
                {step.status === installStatus ? (
                  <strong>{step.label}</strong>
                ) : (
                  <span className="muted">{step.label}</span>
                )}
              </React.Fragment>
            ))}
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            {installProgressLabel(installStatus)}… 更新进行中，请勿发送新消息或手动触发后台任务。
          </div>
        </div>
      )}

      {installStatus === 'ready' && (
        <div style={{ marginTop: 6 }}>
          <div>{describeInstallStatus('ready', { version: install.version })}</div>
          {blocking.map((item) => (
            <div key={item.id} className="muted">
              进行中的任务：{item.label}
            </div>
          ))}
          {warnings.map((item) => (
            <div key={item.id} className="muted">
              提示：{item.label}
            </div>
          ))}
          {pendingSend && <div className="muted">侧栏有消息正在发送</div>}
          {!readyBlocked && <div className="muted">任务已结束</div>}
          <div className="row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
            {onInstallReady && (
              <button
                className="btn btn-xs btn-primary"
                disabled={readyBlocked}
                onClick={onInstallReady}
                title={readyBlocked ? '仍有进行中的任务，暂不能安装' : '安装已下载的更新'}
              >
                安装
              </button>
            )}
            {onRefreshActivity && (
              <button className="btn btn-xs" onClick={onRefreshActivity}>
                刷新任务列表
              </button>
            )}
          </div>
        </div>
      )}

      {installStatus === 'completed' && (
        <div style={{ marginTop: 6 }}>
          {describeInstallStatus('completed', { version: install.version })}
        </div>
      )}

      {(installStatus === 'failed' || installStatus === 'rolled-back') && (
        <div style={{ marginTop: 6 }}>
          <div>
            {describeInstallStatus(installStatus, {
              version: install.version,
              error: install.error,
            })}
          </div>
          {canRetry && onUpdate && (
            <div className="row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
              <button className="btn btn-xs btn-primary" disabled={pendingSend} onClick={onUpdate}>
                重试更新
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export interface UpdateProgressNoticeProps {
  install: UpdateInstallState;
  updateInfo?: UpdateSnapshot | null;
  pendingSend?: boolean;
  companionMode?: boolean;
  onInstallReady: () => void;
  onRefreshActivity?: () => void;
  onUpdate?: () => void;
}

/**
 * Compact global notice shown next to the banner while an install flow is
 * active (progress / ready / completed / failed), so the user still sees it
 * after starting the update from the top banner on another tab.
 */
export function UpdateProgressNotice({
  install,
  updateInfo,
  pendingSend = false,
  companionMode = false,
  onInstallReady,
  onRefreshActivity,
  onUpdate,
}: UpdateProgressNoticeProps) {
  if (companionMode) return null;
  if (install.status === 'idle') return null;
  return (
    <aside className="resource-notice" role="status" aria-label="插件更新状态">
      <div>
        <strong>插件更新</strong>
        <InstallStatusBody
          install={install}
          pendingSend={pendingSend}
          canRetry={Boolean(updateInfo?.status === 'available' && updateInfo.canInstall)}
          onInstallReady={onInstallReady}
          onRefreshActivity={onRefreshActivity}
          onUpdate={onUpdate}
        />
      </div>
    </aside>
  );
}

export interface UpdateAboutCardProps {
  uiVersion: string;
  versionInfo?: { runtimeVersion?: string; manifestVersion?: string };
  updateInfo?: UpdateSnapshot | null;
  channel: UpdateChannel;
  autoCheckUpdates: boolean;
  checking: boolean;
  statusText: string;
  install?: UpdateInstallState;
  pendingSend?: boolean;
  companionMode?: boolean;
  onChannelChange: (channel: UpdateChannel) => void;
  onAutoCheckChange: (enabled: boolean) => void;
  onCheckNow: () => void;
  onUpdate: () => void;
  onInstallReady: () => void;
  onDismiss: () => void;
  onRefreshActivity?: () => void;
}

/** 「状态与设置 → 🔄 关于与更新」 card. Hidden entirely in Companion (mobile) mode. */
export function UpdateAboutCard({
  uiVersion,
  versionInfo,
  updateInfo,
  channel,
  autoCheckUpdates,
  checking,
  statusText,
  install,
  pendingSend = false,
  companionMode = false,
  onChannelChange,
  onAutoCheckChange,
  onCheckNow,
  onUpdate,
  onInstallReady,
  onDismiss,
  onRefreshActivity,
}: UpdateAboutCardProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [requestedVersion, setRequestedVersion] = useState('');
  if (companionMode) return null;

  const installStatus = install?.status ?? 'idle';
  const installLocked = isInstallInProgress(installStatus);

  const runtimeVersion = versionInfo?.runtimeVersion;
  const manifestVersion = versionInfo?.manifestVersion;
  const hasMismatch = Boolean(
    (manifestVersion && manifestVersion !== uiVersion) ||
      (manifestVersion && runtimeVersion && manifestVersion !== runtimeVersion) ||
      (runtimeVersion && runtimeVersion !== uiVersion),
  );

  const version = updateInfo?.version || '';
  const currentVersion = updateInfo?.currentVersion || uiVersion;
  const showAvailable =
    !companionMode &&
    updateInfo?.status === 'available' &&
    Boolean(updateInfo.version) &&
    installStatus !== 'ready' &&
    installStatus !== 'completed' &&
    !isInstallInProgress(installStatus);
  const isDismissed = Boolean(
    updateInfo?.version && updateInfo.version === (updateInfo.dismissedVersion || ''),
  );
  const notes = typeof updateInfo?.notes === 'string' ? updateInfo.notes.trim() : '';
  const toggleNotes = () => {
    const nextOpen = !notesOpen;
    setNotesOpen(nextOpen);
    if (nextOpen && !notes && !checking && version && requestedVersion !== version) {
      setRequestedVersion(version);
      onCheckNow();
    }
  };
  const effectiveStatus = resolveUpdateStatus(updateInfo);
  const statusLine =
    statusText ||
    describeUpdateStatus(effectiveStatus, { version, currentVersion });
  const updateDisabled = pendingSend || installLocked;

  return (
    <>
      <div className="card-box">
        <div className="row">
          <strong>🔄 关于与更新</strong>
          <span className="badge">前端 v{uiVersion}</span>
        </div>
        <div className="muted" style={{ marginTop: 4 }}>
          后端运行时 v{runtimeVersion || '未知'} · plugin.json{' '}
          {manifestVersion ? `v${manifestVersion}` : '版本未知'}
        </div>
        {hasMismatch && (
          <div className="muted" style={{ marginTop: 4 }}>
            检测到插件配置与已编译产物版本不一致（前端 v{uiVersion} / 后端 v
            {runtimeVersion || '未知'}
            {manifestVersion ? ` / plugin.json v${manifestVersion}` : ''}）。请在仓库目录运行{' '}
            <code>npm run update</code>（或依次执行 <code>npm run build</code>、<code>npm run install:plugin</code>），
            然后刷新 MCP 并重开侧栏。
          </div>
        )}
      </div>

      <div className="card-box">
        <div className="row">
          <div>
            <strong>更新渠道</strong>
            <div className="muted">测试版渠道包含预发布（Beta / prerelease）版本。</div>
          </div>
          <select
            className="input"
            style={{ width: 130, flexShrink: 0 }}
            aria-label="更新渠道"
            value={channel}
            disabled={installLocked}
            onChange={(e) =>
              onChannelChange(e.currentTarget.value === 'beta' ? 'beta' : 'stable')
            }
          >
            <option value="stable">稳定版</option>
            <option value="beta">测试版</option>
          </select>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <span className="muted">
            自动检查更新（打开侧栏或切到此页时检查，12 小时内不重复请求）
          </span>
          <label className="st-switch" title="自动检查更新">
            <input
              type="checkbox"
              checked={autoCheckUpdates}
              disabled={installLocked}
              onChange={(e) => onAutoCheckChange(e.currentTarget.checked)}
            />
            <span className="st-slider" />
          </label>
        </div>
      </div>

      <div className="card-box">
        <div className="row">
          <div>
            <strong>检查更新</strong>
            <div className="muted" style={{ marginTop: 4 }}>
              {checking ? '正在检查更新…' : statusLine}
            </div>
            <div className="muted" style={{ marginTop: 2, fontSize: 11 }}>
              上次检查时间：{formatCheckedAt(updateInfo?.checkedAtMs)}
            </div>
          </div>
          <button
            className="btn btn-xs"
            disabled={checking || installLocked}
            onClick={onCheckNow}
          >
            {checking ? '检查中…' : '检查更新'}
          </button>
        </div>

        {showAvailable && updateInfo && (
          <>
            <div className="row" style={{ marginTop: 8, flexWrap: 'wrap', gap: 6 }}>
              <span>
                <strong>发现新版本 v{version}</strong>
                {updateInfo.prerelease && (
                  <span className="badge" style={{ marginLeft: 6 }}>
                    Beta
                  </span>
                )}
                <span className="muted">（当前 v{currentVersion}）</span>
              </span>
              <div className="row-actions" style={{ gap: 6, flexWrap: 'wrap' }}>
                {updateInfo.canInstall && (
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={updateDisabled}
                    onClick={onUpdate}
                    title={updateDisabled ? '当前有消息正在发送或更新正在进行' : '下载并安装此版本'}
                  >
                    更新
                  </button>
                )}
                <button
                  className="btn btn-xs"
                  onClick={toggleNotes}
                >
                  {notesOpen ? '收起更新说明' : '更新说明'}
                </button>
                {isDismissed ? (
                  <span className="muted" style={{ fontSize: 11 }}>
                    已忽略顶部提示
                  </span>
                ) : (
                  <button
                    className="btn btn-xs"
                    disabled={installLocked}
                    onClick={onDismiss}
                  >
                    忽略此版本
                  </button>
                )}
              </div>
            </div>
            {!updateInfo.canInstall && (
              <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
                该版本暂未提供可自动安装包
              </div>
            )}
            {notesOpen && (
              <pre style={NOTES_PRE_STYLE} aria-label="更新说明">
                {notes || (checking ? '正在获取更新说明…' : '该版本未提供更新说明。')}
              </pre>
            )}
          </>
        )}

        {!showAvailable && updateInfo?.status === 'current' && notes && (
          <div style={{ marginTop: 8 }}>
            <button className="btn btn-xs" onClick={() => setNotesOpen((v) => !v)}>
              {notesOpen ? '收起更新说明' : '查看当前版本更新说明'}
            </button>
            {notesOpen && (
              <pre style={NOTES_PRE_STYLE} aria-label="更新说明">
                {notes}
              </pre>
            )}
          </div>
        )}
      </div>

      {installStatus !== 'idle' && (
        <div className="card-box">
          <strong>更新状态</strong>
          <InstallStatusBody
            install={install ?? { status: 'idle' }}
            pendingSend={pendingSend}
            canRetry={Boolean(updateInfo?.status === 'available' && updateInfo.canInstall)}
            onInstallReady={onInstallReady}
            onRefreshActivity={onRefreshActivity}
            onUpdate={onUpdate}
          />
        </div>
      )}
    </>
  );
}
