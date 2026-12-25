import React, { useRef, useState } from 'react';
import type { ManagedExtensionInfo } from '../core/types';

interface ManagedExtensionsSettingsProps {
  extensions: ManagedExtensionInfo[];
  hostMountEnabled: boolean;
  loadedIds: string[];
  errors: Record<string, string>;
  busy?: boolean;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onImportFiles?: (files: FileList) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

export function ManagedExtensionsSettings({
  extensions,
  hostMountEnabled,
  loadedIds,
  errors,
  busy = false,
  onToggle,
  onImportFiles,
  onDelete,
}: ManagedExtensionsSettingsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="card-box">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong>📱 托管原生酒馆扩展（兼容挂载槽）</strong>
        <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          <span className="muted">
            {extensions.filter((e) => e.enabled).length}/{extensions.length}
          </span>
          {onImportFiles && (
            <>
              <button
                type="button"
                className="btn btn-xs"
                disabled={busy || importing}
                onClick={() => fileInputRef.current?.click()}
              >
                {importing ? '导入中...' : '+ 导入扩展 (.zip / .js)'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.js,.mjs,.css,.json"
                multiple
                hidden
                disabled={busy || importing}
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
        </div>
      </div>
      <div className="muted" style={{ marginTop: 4 }}>
        支持直接导入原生 SillyTavern 前端扩展包（<code>.zip</code> 或多选 <code>manifest.json + .js + .css</code>），默认关闭以确保安全，启用前需开启上方「允许助手脚本在正文下方挂载交互面板」。
      </div>
      {!hostMountEnabled && extensions.length > 0 && (
        <div className="muted" style={{ marginTop: 6, color: 'var(--ink-warn, #d69e2e)' }}>
          当前未开启宿主 DOM 挂载权限，已启用的托管扩展暂不会注入。
        </div>
      )}
      {extensions.length === 0 ? (
        <div className="muted" style={{ marginTop: 6 }}>
          暂无托管扩展。可点击右上角「+ 导入扩展」上传 <code>.zip</code> / <code>.js</code>，或放入数据目录的 <code>managed-extensions/</code> 下。
        </div>
      ) : (
        <div className="st-prompt-list" style={{ marginTop: 8 }}>
          {extensions.map((ext) => {
            const isLoaded = loadedIds.includes(ext.id);
            const err = errors[ext.id];
            const kb = Math.max(1, Math.round(ext.sizeBytes / 1024));
            const confirming = confirmDeleteId === ext.id;
            return (
              <div key={ext.id} className={`st-prompt-row${ext.enabled ? '' : ' disabled'}`}>
                <div className="st-prompt-left" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                  <span className="st-prompt-name">
                    {ext.displayName} <span className="muted">v{ext.version} ({kb} KB)</span>
                    {isLoaded && <span className="muted"> · 运行中</span>}
                  </span>
                  {ext.description && (
                    <span className="muted" style={{ fontSize: 11 }}>{ext.description}</span>
                  )}
                  {err && (
                    <span style={{ fontSize: 11, color: 'var(--ink-danger, #e53e3e)' }}>加载异常：{err}</span>
                  )}
                </div>
                <div className="st-prompt-right" style={{ gap: 6 }}>
                  <label className="st-switch" title={`启用 ${ext.displayName}`}>
                    <input
                      type="checkbox"
                      disabled={busy || importing}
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
                          disabled={busy || importing}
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
                          disabled={busy || importing}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        disabled={busy || importing}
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
