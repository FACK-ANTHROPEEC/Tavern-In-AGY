import React, { useRef, useState } from 'react';
import type { ManagedExtensionInfo, ManagedExtensionUpdateCheck } from '../core/types';

interface ManagedExtensionsSettingsProps {
  extensions: ManagedExtensionInfo[];
  hostMountEnabled: boolean;
  loadedIds: string[];
  errors: Record<string, string>;
  updateChecks?: Record<string, ManagedExtensionUpdateCheck>;
  busy?: boolean;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onImportFiles?: (files: FileList) => Promise<void>;
  onInstallUrl?: (url: string, branch?: string) => Promise<boolean | void>;
  onCheckUpdates?: (id?: string) => Promise<void>;
  onUpdateExtension?: (id: string) => Promise<void>;
  onUpdateAll?: () => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

function sanitizeSafeExternalHref(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function ManagedExtensionsSettings({
  extensions,
  hostMountEnabled,
  loadedIds,
  errors,
  updateChecks = {},
  busy = false,
  onToggle,
  onImportFiles,
  onInstallUrl,
  onCheckUpdates,
  onUpdateExtension,
  onUpdateAll,
  onDelete,
}: ManagedExtensionsSettingsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [urlBarOpen, setUrlBarOpen] = useState(false);
  const [installUrlDraft, setInstallUrlDraft] = useState('');
  const [installBranchDraft, setInstallBranchDraft] = useState('');
  const [installingUrl, setInstallingUrl] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const actionBusy =
    busy || importing || installingUrl || checkingUpdates || updatingAll || updatingId !== null;
  const updatableCount = extensions.filter((e) => updateChecks[e.id]?.hasUpdate).length;

  const submitInstallUrl = async () => {
    if (!onInstallUrl || actionBusy) return;
    const cleanUrl = installUrlDraft.trim();
    if (!cleanUrl) return;
    const cleanBranch = installBranchDraft.trim() || undefined;
    setInstallingUrl(true);
    try {
      const ok = await onInstallUrl(cleanUrl, cleanBranch);
      if (ok !== false) {
        setInstallUrlDraft('');
        setInstallBranchDraft('');
      }
    } finally {
      setInstallingUrl(false);
    }
  };

  return (
    <div className="card-box" style={{ minWidth: 0, maxWidth: '100%' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong>📱 托管原生酒馆扩展（兼容挂载槽）</strong>
        <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="muted">
            {extensions.filter((e) => e.enabled).length}/{extensions.length}
          </span>
          {onInstallUrl && (
            <button
              type="button"
              className={`btn btn-xs${urlBarOpen ? ' btn-primary' : ''}`}
              disabled={actionBusy}
              onClick={() => setUrlBarOpen((prev) => !prev)}
            >
              🌐 按地址安装
            </button>
          )}
          {onImportFiles && (
            <>
              <button
                type="button"
                className="btn btn-xs"
                disabled={actionBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                {importing ? '导入中...' : '+ 本地导入 (.zip / .js)'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.js,.mjs,.css,.json,.html"
                multiple
                hidden
                disabled={actionBusy}
                onChange={async (e) => {
                  const files = e.currentTarget.files;
                  if (!files || files.length === 0) return;
                  setImporting(true);
                  try {
                    await onImportFiles(files);
                  } finally {
                    e.currentTarget.value = '';
                    setImporting(false);
                  }
                }}
              />
            </>
          )}
          {onCheckUpdates && extensions.length > 0 && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={actionBusy}
              onClick={async () => {
                setCheckingUpdates(true);
                try {
                  await onCheckUpdates();
                } finally {
                  setCheckingUpdates(false);
                }
              }}
            >
              {checkingUpdates ? '检查中...' : '🔄 检查更新'}
            </button>
          )}
          {onUpdateAll && updatableCount > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={actionBusy}
              onClick={async () => {
                setUpdatingAll(true);
                try {
                  await onUpdateAll();
                } finally {
                  setUpdatingAll(false);
                }
              }}
            >
              {updatingAll ? '更新中...' : `⬆️ 全部更新 (${updatableCount})`}
            </button>
          )}
        </div>
      </div>
      {urlBarOpen && onInstallUrl && (
        <div
          className="row"
          style={{
            marginTop: 8,
            gap: 6,
            alignItems: 'center',
            flexWrap: 'wrap',
            padding: '8px 10px',
            borderRadius: 6,
            background: 'var(--bg-subtle, rgba(128, 128, 128, 0.08))',
          }}
        >
          <input
            className="input"
            type="url"
            style={{ flex: '1 1 220px', minWidth: 180 }}
            placeholder="https://github.com/作者/扩展名 或 .zip / .js 直链"
            value={installUrlDraft}
            disabled={actionBusy}
            onChange={(e) => setInstallUrlDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submitInstallUrl();
              }
            }}
          />
          <input
            className="input"
            type="text"
            style={{ width: 120, flex: '0 0 auto' }}
            placeholder="分支/Tag (可选)"
            value={installBranchDraft}
            disabled={actionBusy}
            onChange={(e) => setInstallBranchDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submitInstallUrl();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-xs btn-primary"
            disabled={actionBusy || !installUrlDraft.trim()}
            onClick={() => void submitInstallUrl()}
          >
            {installingUrl ? '下载中...' : '下载安装'}
          </button>
        </div>
      )}

      <div className="muted" style={{ marginTop: 6 }}>
        支持粘贴 GitHub / HTTPS Git 仓库地址在线下载、一键检查与更新，或本地导入原生 SillyTavern 前端扩展包（含多文件 ESM 扩展）。新导入扩展默认未启用，可按需勾选；如需停用全部扩展与宿主挂载，可关闭上方总开关。
      </div>
      {!hostMountEnabled && extensions.length > 0 && (
        <div className="muted" style={{ marginTop: 6, color: 'var(--ink-warn, #d69e2e)' }}>
          当前总开关处于关闭状态，已勾选的扩展暂不会加载运行。
        </div>
      )}
      {extensions.length === 0 ? (
        <div className="muted" style={{ marginTop: 6 }}>
          暂无托管扩展。可点击右上角「🌐 按地址安装」粘贴 GitHub 仓库链接，或点击「+ 本地导入」上传 <code>.zip</code> / <code>.js</code>。
        </div>
      ) : (
        <div className="st-prompt-list" style={{ marginTop: 8, minWidth: 0, maxWidth: '100%' }}>
          {extensions.map((ext) => {
            const isLoaded = loadedIds.includes(ext.id);
            const err = errors[ext.id];
            const check = updateChecks[ext.id];
            const kb = Math.max(1, Math.round(ext.sizeBytes / 1024));
            const confirming = confirmDeleteId === ext.id;
            const canSingleUpdate = Boolean(onUpdateExtension && (ext.repoUrl || ext.downloadUrl));
            const externalHref = sanitizeSafeExternalHref(ext.homePage || ext.repoUrl);
            const shortSha = ext.commitSha ? ext.commitSha.slice(0, 7) : null;
            const cleanLocalVer = ext.version.replace(/^[vV]/, '') || ext.version;
            const cleanRemoteVer = check?.remoteVersion
              ? check.remoteVersion.replace(/^[vV]/, '') || check.remoteVersion
              : null;

            return (
              <div
                key={ext.id}
                className={`st-prompt-row${ext.enabled ? '' : ' disabled'}`}
                style={{ minWidth: 0, maxWidth: '100%' }}
              >
                <div
                  className="st-prompt-left"
                  style={{
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 2,
                    minWidth: 0,
                    maxWidth: '100%',
                    flex: '1 1 0%',
                  }}
                >
                  <span
                    className="st-prompt-name"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 6,
                      maxWidth: '100%',
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere',
                      wordBreak: 'break-word',
                    }}
                  >
                    <span>{ext.displayName}</span>
                    <span className="muted">
                      v{cleanLocalVer} ({kb} KB{typeof ext.moduleCount === 'number' && ext.moduleCount > 0 ? ` · ${ext.moduleCount} 模块` : ''})
                    </span>
                    {shortSha && (
                      <code
                        className="muted"
                        style={{ fontSize: 11 }}
                        title={`Commit: ${ext.commitSha}${ext.branch ? ` (${ext.branch})` : ''}`}
                      >
                        @{shortSha}
                      </code>
                    )}
                    {isLoaded && <span className="muted">· 运行中</span>}
                    {externalHref && (
                      <a
                        href={externalHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: 11 }}
                        title={externalHref}
                      >
                        主页 ↗
                      </a>
                    )}
                    {check?.error ? (
                      <span
                        style={{ fontSize: 11, color: 'var(--ink-warn, #d69e2e)' }}
                        title={check.error}
                      >
                        检查失败
                      </span>
                    ) : check?.hasUpdate ? (
                      <span
                        style={{ fontSize: 11, color: 'var(--accent, #3182ce)', fontWeight: 600 }}
                      >
                        {cleanRemoteVer && cleanRemoteVer !== cleanLocalVer
                          ? `有更新 → v${cleanRemoteVer}`
                          : `有新提交${check.remoteCommitSha ? ` (@${check.remoteCommitSha.slice(0, 7)})` : ''}`}
                      </span>
                    ) : check?.checkable ? (
                      <span className="muted" style={{ fontSize: 11 }}>
                        已是最新
                      </span>
                    ) : null}
                  </span>
                  {ext.description && (
                    <span
                      className="muted"
                      style={{
                        fontSize: 11,
                        maxWidth: '100%',
                        whiteSpace: 'normal',
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      }}
                    >
                      {ext.description}
                    </span>
                  )}
                  {err && (
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--ink-danger, #e53e3e)',
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                        maxWidth: '100%',
                        whiteSpace: 'normal',
                      }}
                    >
                      加载异常：{err}
                    </span>
                  )}
                </div>
                <div className="st-prompt-right" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {canSingleUpdate && (
                    <button
                      type="button"
                      className={`btn btn-xs${check?.hasUpdate ? ' btn-primary' : ''}`}
                      disabled={actionBusy}
                      title={`从 ${ext.repoUrl || ext.downloadUrl} 更新 ${ext.displayName}`}
                      onClick={async () => {
                        if (!onUpdateExtension) return;
                        setUpdatingId(ext.id);
                        try {
                          await onUpdateExtension(ext.id);
                        } finally {
                          setUpdatingId(null);
                        }
                      }}
                    >
                      {updatingId === ext.id ? '更新中...' : '更新'}
                    </button>
                  )}
                  <label className="st-switch" title={`启用 ${ext.displayName}`}>
                    <input
                      type="checkbox"
                      disabled={actionBusy}
                      checked={ext.enabled}
                      onChange={(e) => void onToggle(ext.id, e.currentTarget.checked)}
                    />
                    <span className="st-slider" />
                  </label>
                  {onDelete && (
                    confirming ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={actionBusy}
                          onClick={async () => {
                            setConfirmDeleteId(null);
                            await onDelete(ext.id);
                          }}
                        >
                          确认移除
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={actionBusy}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        disabled={actionBusy}
                        title={`移除托管扩展 ${ext.displayName}`}
                        onClick={() => setConfirmDeleteId(ext.id)}
                      >
                        移除
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
