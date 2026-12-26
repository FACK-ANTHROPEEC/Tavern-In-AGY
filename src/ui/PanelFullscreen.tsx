import React, { useCallback, useEffect, useRef, useState } from 'react';
import { callAppTool, type AppRpcClient } from './app-rpc';

const storageKey = 'tavern:panelFullscreenShortcut';
const choices = ['', 'Alt+Shift+F', 'Ctrl+Shift+F', 'Alt+Shift+Enter', 'F9', 'F10'];

export function fullscreenErrorMessage(error: unknown) {
  const message = String(error);
  return message.includes('Unknown app action: story_app_toggle_fullscreen')
    ? '更新后请重启酒馆 MCP 服务。打开「插件 → 已安装 → TavernInAGY → MCP」，在 tavern-in-agy 右侧选择「更多操作 → 重启」。'
    : message;
}

export function matchesFullscreenKey(e: KeyboardEvent, shortcut: string) {
  if (!shortcut || e.repeat || e.isComposing || e.metaKey || e.defaultPrevented) return false;
  const target = e.target as HTMLElement | null;
  if (target?.isContentEditable || target?.closest?.('input,textarea,select,[role="textbox"]')) return false;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code.replace(/^Key/, '')]
    .filter(Boolean).join('+') === shortcut;
}

export function usePanelFullscreen(
  app: React.RefObject<AppRpcClient | null>, companion: boolean, notify: (message: string) => void,
) {
  const available = !companion && typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
  const [shortcut, setShortcut] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved !== null && choices.includes(saved)) return saved;
    } catch { /* Some embedded hosts have no persistent storage. */ }
    return '';
  });
  const busy = useRef(false);
  const [message, setMessage] = useState('');
  const toggle = useCallback(async () => {
    if (!app.current || busy.current) return;
    busy.current = true;
    setMessage('正在调整窗口…');
    try {
      const result = await callAppTool(app.current, 'story_app_toggle_fullscreen');
      if (result.isError) throw new Error(result.content?.[0]?.type === 'text' ? result.content[0].text : '全屏失败');
      setMessage('');
    } catch (error) {
      const detail = fullscreenErrorMessage(error);
      setMessage(detail);
      notify(detail);
    } finally {
      busy.current = false;
    }
  }, [app, notify]);

  useEffect(() => {
    if (!available || !shortcut) return;
    const controller = new AbortController();
    const onKey = (e: KeyboardEvent) => {
      if (!e.isTrusted || !matchesFullscreenKey(e, shortcut)) return;
      e.preventDefault();
      e.stopPropagation();
      void toggle();
    };
    // Keyboard events inside a same-origin theater frame do not bubble to the reader.
    function attach(doc: Document) {
      const options = { capture: true, signal: controller.signal };
      doc.addEventListener('keydown', onKey, options);
      doc.addEventListener('load', onLoad, options);
      doc.querySelectorAll('iframe').forEach(attachFrame);
    }
    function attachFrame(frame: HTMLIFrameElement) {
      if (frame.contentDocument) attach(frame.contentDocument);
    }
    function onLoad(e: Event) {
      const frame = e.target as HTMLIFrameElement;
      if (frame?.tagName === 'IFRAME') attachFrame(frame);
    }
    attach(document);
    return () => controller.abort();
  }, [available, shortcut, toggle]);

  if (!available) return null;
  return <div className="card-box">
    <div className="row">
      <strong>面板全屏 · Windows</strong>
      <button className="btn btn-xs" onClick={() => void toggle()}>切换全屏</button>
    </div>
    <label className="row">切换快捷键
      <select value={shortcut} onChange={event => {
        const value = event.target.value;
        setShortcut(value);
        try { localStorage.setItem(storageKey, value); }
        catch { setMessage('当前环境仅本次生效'); }
      }}>
        {choices.map(key => <option key={key} value={key}>{key || '关闭'}</option>)}
      </select>
    </label>
    <div className="muted">临时调整当前窗口，隐藏主对话。按 Esc、再次切换或切到其他窗口退出。快捷键仅在酒馆内非输入区域生效。</div>
    {message && <div role="status">{message}</div>}
  </div>;
}
