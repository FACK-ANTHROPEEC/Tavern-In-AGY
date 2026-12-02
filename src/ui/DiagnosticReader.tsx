import React, { useEffect, useRef, useState } from 'react';
import { AppView } from './App';

export interface ReaderDiagnostics {
  ready: Promise<boolean>;
  readOnly: boolean;
  opening: boolean;
  floors: boolean;
  helpers: string;
  floorLimit?: number;
  listHelpers: (helpers: Array<{ id?: string; name: string }>) => void;
}

function InputCounters() {
  const [probes, setProbes] = useState(0);
  const output = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    let downs = 0, clicks = 0;
    const start = performance.now();
    const paint = () => {
      if (output.current) output.current.value = `心跳 ${Math.floor((performance.now() - start) / 1000)}　按下 ${downs}　点击 ${clicks}`;
    };
    const down = () => { downs++; paint(); };
    const click = () => { clicks++; paint(); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('click', click, true);
    const timer = window.setInterval(paint, 1000);
    paint();
    return () => {
      clearInterval(timer);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('click', click, true);
    };
  }, []);
  return <><button onClick={() => setProbes(n => n + 1)}>点我 {probes}</button><output ref={output} aria-live="off" /></>;
}

export function DiagnosticReader({ diagnosticOnly = false }: { diagnosticOnly?: boolean }) {
  const [gate] = useState(() => {
    let release!: (readOnly: boolean) => void;
    const ready = new Promise<boolean>(resolve => { release = resolve; });
    return { ready, release };
  });
  const [mode, setMode] = useState<'tavern' | 'preview' | null>(null);
  const readOnly = diagnosticOnly || mode === 'preview';
  const [expanded, setExpanded] = useState(true);
  const [opening, setOpening] = useState(true);
  const [floors, setFloors] = useState(true);
  const [helpers, setHelpers] = useState('all');
  const [floorLimit, setFloorLimit] = useState(0);
  const [entries, listHelpers] = useState<Array<{ id?: string; name: string }>>([]);
  function openReader(preview: boolean) {
    setMode(preview ? 'preview' : 'tavern');
    setExpanded(false);
    gate.release(preview);
  }
  return (
    <div className="diagnostic-reader">
      <div className="reader-diagnostics">
        <button aria-expanded={expanded} aria-controls="reader-controls" onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起诊断' : '展开诊断'}{readOnly && ' · 只读'}
        </button>
        {!mode && !diagnosticOnly && <button onClick={() => openReader(false)}>载入酒馆</button>}
        {!mode && (expanded || diagnosticOnly) && <button onClick={() => openReader(true)}>只读预览</button>}
        <div id="reader-controls" hidden={!expanded}>
          <label><input type="checkbox" checked={opening} onChange={e => setOpening(e.target.checked)} /> 开场白</label>
          <label><input type="checkbox" checked={floors} onChange={e => setFloors(e.target.checked)} /> 正文楼层</label>
          <label>最近楼数 <select value={floorLimit} onChange={e => setFloorLimit(Number(e.target.value))}>
            <option value={0}>跟随设置</option>
            {[2, 5, 10, 20, 50, 100, 200].map(n => <option key={n}>{n}</option>)}
          </select></label>
          <select aria-label="助手范围" value={helpers} onChange={e => setHelpers(e.target.value)}>
            <option value="all">全部助手</option><option value="off">助手关闭</option>
            <option value="preset">仅预设助手</option><option value="card">仅角色助手</option>
            {entries.map(s => <option key={s.id ?? s.name} value={'one:' + (s.id ?? s.name)}>{s.name}</option>)}
          </select>
          <InputCounters />
        </div>
      </div>
      <AppView diagnostics={{ ready: gate.ready, readOnly, floors, opening, helpers, floorLimit: floorLimit || undefined, listHelpers }} />
    </div>
  );
}
