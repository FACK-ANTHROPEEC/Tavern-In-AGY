import React from 'react';
import type { ManagedExtensionInfo } from '../core/types';

interface ManagedExtensionsSettingsProps {
  extensions: ManagedExtensionInfo[];
  hostMountEnabled: boolean;
  loadedIds: string[];
  errors: Record<string, string>;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
}

export function ManagedExtensionsSettings({
  extensions,
  hostMountEnabled,
  loadedIds,
  errors,
  onToggle,
}: ManagedExtensionsSettingsProps) {
  return (
    <div className="card-box">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>📱 托管原生酒馆扩展（兼容挂载槽）</strong>
        <span className="muted">
          {extensions.filter((e) => e.enabled).length}/{extensions.length}
        </span>
      </div>
      <div className="muted" style={{ marginTop: 4 }}>
        将已迁移的原生 SillyTavern 前端扩展（如玉子手机）直接挂载到侧栏宿主上下文中运行。需先开启上方「允许助手脚本在正文下方挂载交互面板」。
      </div>
      {!hostMountEnabled && extensions.length > 0 && (
        <div className="muted" style={{ marginTop: 6, color: 'var(--ink-warn, #d69e2e)' }}>
          当前未开启宿主 DOM 挂载权限，已启用的托管扩展暂不会注入。
        </div>
      )}
      {extensions.length === 0 ? (
        <div className="muted" style={{ marginTop: 6 }}>
          暂无托管扩展。可将原生扩展放入数据目录的 <code>managed-extensions/</code> 下。
        </div>
      ) : (
        <div className="st-prompt-list" style={{ marginTop: 8 }}>
          {extensions.map((ext) => {
            const isLoaded = loadedIds.includes(ext.id);
            const err = errors[ext.id];
            const kb = Math.max(1, Math.round(ext.sizeBytes / 1024));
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
                <div className="st-prompt-right">
                  <label className="st-switch" title={`启用 ${ext.displayName}`}>
                    <input
                      type="checkbox"
                      checked={ext.enabled}
                      onChange={(e) => void onToggle(ext.id, e.currentTarget.checked)}
                    />
                    <span className="st-slider" />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
