import React, { useEffect, useState } from 'react';
import type { CompanionBindMode, CompanionWebConfig, CompanionWebStatusSummary } from '../core/types';

interface Props {
  config?: CompanionWebConfig;
  status?: CompanionWebStatusSummary;
  relayAuthorized?: boolean | null;
  onSave: (patch: {
    enabled?: boolean;
    bindMode?: CompanionBindMode;
    port?: number;
    publicTunnel?: boolean;
  }) => Promise<void>;
  onRotateSecret: () => Promise<void>;
}

export function CompanionWebSettings({ config, status, relayAuthorized, onSave, onRotateSecret }: Props) {
  const enabled = Boolean(config?.enabled);
  const bindMode: CompanionBindMode = config?.bindMode === 'loopback' ? 'loopback' : 'lan';
  const currentPort = config?.port ?? 18765;
  const publicTunnel = Boolean(config?.publicTunnel);

  const [portDraft, setPortDraft] = useState<string>(String(currentPort));
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setPortDraft(String(currentPort));
  }, [currentPort]);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // Clipboard may be unavailable inside restricted sandbox
    }
  };

  const commitPort = () => {
    const parsed = Number(portDraft.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortDraft(String(currentPort));
      return;
    }
    if (parsed === currentPort) return;
    void runAction(() => onSave({ port: parsed }));
  };

  return (
    <div className="card-box companion-settings-card">
      <div className="row">
        <div>
          <strong>手机伴侣（局域网 PWA）</strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
            用手机浏览器扫码直连完整暖墨阅读器与美化卡，可添加到主屏幕全屏游玩（默认关闭）
          </div>
        </div>
        <label className="st-switch" title="开启或关闭手机伴侣 PWA 服务">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(e) => {
              const nextEnabled = e.currentTarget.checked;
              void runAction(() => onSave({ enabled: nextEnabled }));
            }}
          />
          <span className="st-slider" />
        </label>
      </div>

      {status?.lastError && (
        <div className="companion-alert-error" role="alert">
          启动异常：{status.lastError}
        </div>
      )}

      {enabled && (
        <div className="companion-settings-body">
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className={`companion-pill ${status?.running ? 'ok' : 'warn'}`}>
              {status?.running ? `运行中 · 端口 ${status.port}` : '未运行'}
            </span>
            <span className="companion-pill ok" title="业务载荷与 SSE 均使用 ChaCha20-Poly1305 AEAD 加密，扫码密钥留在 # 锚点不经网络传输">
              🔒 ChaCha20-Poly1305 加密
            </span>
            {publicTunnel && (
              <span
                className={`companion-pill ${
                  status?.tunnelState === 'running'
                    ? 'ok'
                    : status?.tunnelState === 'error'
                      ? 'warn'
                      : 'muted-pill'
                }`}
              >
                {status?.tunnelState === 'running'
                  ? '🌐 公网 HTTPS 隧道已就绪'
                  : status?.tunnelState === 'downloading'
                    ? '⏳ 首次下载官方 cloudflared...'
                    : status?.tunnelState === 'starting'
                      ? '⏳ 正在建立 HTTPS 隧道...'
                      : status?.tunnelState === 'error'
                        ? '⚠️ 公网隧道异常'
                        : '公网隧道未启动'}
              </span>
            )}
            <span className={`companion-pill ${status?.desktopRelayOnline ? 'ok' : 'muted-pill'}`}>
              {status?.desktopRelayOnline ? '桌面发话中继在线' : '等待已开 /rp 窗口接管'}
            </span>
            {relayAuthorized === false && (
              <span
                className="companion-pill muted-pill"
                title="当前窗口未开启 /rp，仅作展示，不会抢收手机端发来的楼层消息"
              >
                当前窗口未开 /rp（不抢单）
              </span>
            )}
            <span className="companion-pill muted-pill">
              在线手机：{status?.connectedClients ?? 0}
            </span>
          </div>

          <div
            className="row"
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'rgba(255,255,255,0.02)',
            }}
          >
            <div>
              <strong style={{ fontSize: 13 }}>公网免防火墙 HTTPS 隧道（Cloudflare 免费临时通道）</strong>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 2, lineHeight: 1.5 }}>
                零防火墙设置、不与手机/电脑 VPN 冲突、出门 5G 照样扫码，自动获得真 HTTPS（支持全屏 PWA）+ 双重加密；首次开启自动下载官方 cloudflared（约 35 MB），每次开关会换新临时地址。
              </div>
            </div>
            <label className="st-switch" title="开启或关闭 Cloudflare 免费临时 HTTPS 公网隧道">
              <input
                type="checkbox"
                checked={publicTunnel}
                disabled={busy}
                onChange={(e) => {
                  const nextTunnel = e.currentTarget.checked;
                  void runAction(() => onSave({ publicTunnel: nextTunnel }));
                }}
              />
              <span className="st-slider" />
            </label>
          </div>

          {publicTunnel && status?.tunnelError && (
            <div className="companion-alert-error" role="alert">
              公网隧道失败：{status.tunnelError}
            </div>
          )}

          {(!publicTunnel || Boolean(status?.lastError)) && (
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="companion-field">
                <span className="muted">监听范围</span>
                <select
                  className="input"
                  value={bindMode}
                  disabled={busy}
                  onChange={(e) => {
                    const nextMode = e.currentTarget.value === 'loopback' ? 'loopback' : 'lan';
                    void runAction(() => onSave({ bindMode: nextMode }));
                  }}
                >
                  <option value="lan">局域网 LAN（同 Wi-Fi 手机直接扫码）</option>
                  <option value="loopback">仅本机 127.0.0.1（配合 Tailscale / 隧道）</option>
                </select>
              </label>

              <label className="companion-field" style={{ maxWidth: 150 }}>
                <span className="muted">监听端口</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    type="number"
                    min={1024}
                    max={65535}
                    value={portDraft}
                    disabled={busy}
                    onChange={(e) => setPortDraft(e.currentTarget.value)}
                    onBlur={commitPort}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitPort();
                    }}
                  />
                  <button type="button" className="btn btn-xs" disabled={busy} onClick={commitPort}>
                    应用
                  </button>
                </div>
              </label>
            </div>
          )}

          {status?.running && status.pairUrl && (
            <div className="companion-pair-panel">
              {status.qrSvg && (
                <div
                  className="companion-qr-box"
                  title="用手机相机或浏览器扫码一键连接"
                  dangerouslySetInnerHTML={{ __html: status.qrSvg }}
                />
              )}
              <div className="companion-pair-meta">
                <div className="muted" style={{ fontSize: 12 }}>
                  扫码链接中的密钥放在 <code>#</code> 锚点内，不会以明文经由网络发送；后续所有对话与状态均经 ChaCha20-Poly1305 加密传输。
                </div>

                {status.pairCode && (
                  <div className="companion-code-row">
                    <span className="muted">8 位数字配对码（首次配对记住 30 天）：</span>
                    <code className="companion-code">{status.pairCode}</code>
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={busy}
                      onClick={() => void copyText('code', status.pairCode!)}
                    >
                      {copiedKey === 'code' ? '已复制' : '复制'}
                    </button>
                  </div>
                )}

                <div className="companion-url-list">
                  <div className="companion-url-row">
                    <span className="muted">
                      {status.tunnelUrl ? '公网 HTTPS 扫码链接：' : '扫码链接：'}
                    </span>
                    <code className="companion-url">{status.pairUrl}</code>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => void copyText('pair', status.pairUrl!)}
                    >
                      {copiedKey === 'pair' ? '已复制' : '复制'}
                    </button>
                  </div>
                  {status.tunnelUrl && status.lanUrls[0] && (
                    <div className="companion-url-row">
                      <span className="muted">局域网地址：</span>
                      <code className="companion-url">{status.lanUrls[0]}</code>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => void copyText('lan0', status.lanUrls[0])}
                      >
                        {copiedKey === 'lan0' ? '已复制' : '复制'}
                      </button>
                    </div>
                  )}
                  {status.lanUrls.slice(status.tunnelUrl ? 1 : 1, 3).map((u, idx) => (
                    <div key={u} className="companion-url-row">
                      <span className="muted">备用网卡：</span>
                      <code className="companion-url">{u}</code>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => void copyText(`alt-${idx}`, u)}
                      >
                        {copiedKey === `alt-${idx}` ? '已复制' : '复制'}
                      </button>
                    </div>
                  ))}
                  <div className="companion-url-row">
                    <span className="muted">真 HTTPS（Tailscale）：</span>
                    <code className="companion-url">{`tailscale serve --bg http://127.0.0.1:${status.port}`}</code>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        void copyText('ts', `tailscale serve --bg http://127.0.0.1:${status.port}`)
                      }
                    >
                      {copiedKey === 'ts' ? '已复制' : '复制'}
                    </button>
                  </div>
                </div>

                <div className="row" style={{ justifyContent: 'flex-start', gap: 8, marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy}
                    onClick={() => void runAction(onRotateSecret)}
                  >
                    重置配对密钥（踢掉旧设备）
                  </button>
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 4, lineHeight: 1.55 }}>
                  安全建议：请仅在自家私有 Wi-Fi 下开启局域网模式；出门或在公共 Wi-Fi 请改用「仅本机 127.0.0.1」+ 上方 Tailscale Serve（自动免费签真 HTTPS 证书并支持全屏 PWA）。如手机连不上请确认 Windows 防火墙已放行端口 {status.port}。
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
