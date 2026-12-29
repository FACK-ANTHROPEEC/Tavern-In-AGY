import React, { useEffect, useRef, useState } from 'react';
import { sanitizeDiagnostic, type RuntimeDiagnostic } from '../../core/runtime-diagnostics';
import { callAppTool, type AppRpcClient } from '../app-rpc';
import { copyTextWithFallback } from '../CompanionWebSettings';
import type { SandboxExportHandler } from '../export-bridge';
import { getRuntimeDiagnostics } from '../runtime-diagnostics';

interface Props {
  appRef: React.RefObject<AppRpcClient | null>;
  companionMode: boolean;
  onExportFile: SandboxExportHandler;
}

function formatEntry({ at, source, level, event, stack, ...fields }: RuntimeDiagnostic) {
  const details = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  const line = [new Date(at).toISOString(), level.toUpperCase(), source, event, ...details].join(' ');
  return [line, ...(stack ?? []).map(frame => '    ' + frame)].join('\n');
}

async function readSnapshot(app: AppRpcClient | null, companion: boolean, signal: AbortSignal) {
  let remote: unknown[] | undefined;
  if (app) {
    try {
      const result = await callAppTool(app, 'story_app_get_runtime_diagnostics', {}, { signal, timeout: 6000 });
      const entries = result.structuredContent?.entries;
      if (!result.isError && Array.isArray(entries)) remote = entries;
    } catch {
      // 旧版或断开的 MCP 不应妨碍导出本地记录，也不要把 RPC 原始错误拼进日志。
    }
  }
  const entries = [...getRuntimeDiagnostics(), ...(remote ?? [])]
    .map(sanitizeDiagnostic)
    .filter((entry): entry is RuntimeDiagnostic => !!entry)
    .sort((a, b) => b.at - a.at);
  const at = new Date().toISOString();
  const scope = remote ? '本机与后台' : '仅本机，未取得后台日志';
  const header = `TavernInAGY · ${companion ? '手机伴侣' : '桌面侧栏'} · ${scope} · ${at}`;
  return {
    text: [header, ...entries.map(formatEntry)].join('\n'),
    filename: `tavern-runtime-${at.replace(/[:.]/g, '-')}.log`,
    count: entries.length,
    localOnly: !remote,
  };
}

function downloadLog(filename: string, text: string) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
}

export function RuntimeDiagnostics({ appRef, companionMode, onExportFile }: Props) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readSnapshot>>>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function run(action: 'refresh' | 'copy' | 'export') {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice('');
    try {
      const app = appRef.current;
      // 复制和导出固定为用户正在查看的内容，只有主动刷新才重新收集。
      const log = snapshot && action !== 'refresh'
        ? snapshot : await readSnapshot(app, companionMode, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(log);
      if (action === 'copy') {
        const ok = await copyTextWithFallback(log.text, companionMode ? undefined : async text => {
          if (!app || controller.signal.aborted || text.length > 65_536) return false;
          const result = await callAppTool(app, 'story_app_copy_clipboard', { text }, { signal: controller.signal });
          return !result.isError && result.structuredContent?.ok === true;
        });
        setNotice(ok ? '已复制诊断日志' : '无法自动复制，请在日志框内全选复制或导出文件。');
      } else if (action === 'export') {
        if (companionMode) {
          downloadLog(log.filename, log.text);
          setNotice('已请求下载诊断日志');
        } else if (app) {
          await onExportFile({ filename: log.filename, content: log.text, encoding: 'utf8', mimeType: 'text/plain' });
        } else {
          setNotice('侧栏未连接，请先复制日志。');
        }
      }
    } catch {
      setNotice('操作失败，请重试或手动复制日志。');
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <section className="card-box" aria-label="运行时诊断日志" style={{ minWidth: 0 }}>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <strong>运行时诊断日志</strong>
        {snapshot && <span className="muted">{snapshot.count} 条 · 最新在前</span>}
      </div>
      <div className="muted">仅记录脱敏事件，不含聊天正文和密钥。分享前请核对脚本和扩展名称。</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {snapshot && (
          <button className="btn" type="button" disabled={busy}
            onClick={() => { setSnapshot(undefined); setNotice(''); }}>收起</button>
        )}
        <button className="btn" type="button" disabled={busy}
          onClick={() => void run('refresh')}>{snapshot ? '刷新日志' : '查看日志'}</button>
        <button className="btn" type="button" disabled={busy} onClick={() => void run('copy')}>复制日志</button>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void run('export')}>导出日志</button>
      </div>
      {snapshot?.localOnly && <div className="muted">未取得后台日志，仅显示本机记录。可稍后刷新重试。</div>}
      {(busy || notice) && <div role="status" className="muted">{busy ? '处理中…' : notice}</div>}
      {snapshot && (
        <textarea className="textarea" aria-label="脱敏诊断日志" readOnly spellCheck={false}
          rows={10} style={{ minWidth: 0, fontFamily: 'monospace', overflowWrap: 'anywhere' }} value={snapshot.text} />
      )}
    </section>
  );
}
