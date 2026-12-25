import React, { useRef, useState } from 'react';
import type { RewriteEngineSettings } from '../core/types';

export interface RewriteSummary {
  compatVersion?: string;
  hasDocument: boolean;
  activePreset: string;
  presets: string[];
  scopeTagMode: 'protect' | 'cleanse-inside' | 'only';
  scopeTagCount: number;
  protectXmlComments?: boolean;
  ruleGroupCount: number;
  subRuleCount: number;
  processorCount: number;
  textTargetCount: number;
  simpleCount: number;
  regexCount: number;
}

interface RewriteSettingsProps {
  config?: RewriteEngineSettings;
  summary?: RewriteSummary;
  busy?: boolean;
  onUpdateConfig: (patch: Partial<RewriteEngineSettings>, toast?: string) => Promise<void>;
  onImportRules: (jsonText: string, filename: string) => Promise<void>;
  onApplyNow: (scope: 'latest' | 'all') => Promise<void>;
}

export function RewriteSettings({
  config,
  summary,
  busy = false,
  onUpdateConfig,
  onImportRules,
  onApplyNow,
}: RewriteSettingsProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [running, setRunning] = useState(false);

  const enabled = Boolean(config?.enabled);
  const applyOnCommit = config?.applyOnCommit !== false;
  const activePreset = config?.activePreset || summary?.activePreset || '';
  const presets = summary?.presets ?? [];

  return (
    <div className="card-box">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>✨ 词汇映射（Veridis-Rewrite v{summary?.compatVersion || '3.6.3'} 兼容引擎）</strong>
        <label className="st-switch" title="启用词汇映射自动净化">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || running}
            onChange={(e) => {
              const next = e.currentTarget.checked;
              void onUpdateConfig(
                { enabled: next },
                next ? '已开启词汇映射自动净化' : '已关闭词汇映射自动净化',
              );
            }}
          />
          <span className="st-slider" />
        </label>
      </div>
      <div className="muted" style={{ marginTop: 4 }}>
        原生兼容 SillyTavern 词汇映射（Veridis-Rewrite）程序化规则集，自动避开 MVU 变量与思维链保护标签，消除高频 AI 套话。
      </div>

      {summary?.hasDocument ? (
        <div className="muted" style={{ marginTop: 6 }}>
          已加载规则集：<strong>{summary.ruleGroupCount}</strong> 组 / <strong>{summary.subRuleCount}</strong> 条子规则
          （文本 {summary.textTargetCount} · 简易 {summary.simpleCount} · 正则 {summary.regexCount} ·{' '}
          {summary.scopeTagMode === 'cleanse-inside' || summary.scopeTagMode === 'only' ? '仅净化标签内' : '保护标签'}{' '}
          {summary.scopeTagCount} 个{summary.protectXmlComments ? ' · 注释/HTML保护' : ''}）
        </div>
      ) : (
        <div className="muted" style={{ marginTop: 6 }}>
          尚未导入词汇映射规则集，可导入原生 Veridis-Rewrite 导出的 JSON 配置。
        </div>
      )}

      {presets.length > 0 && (
        <div className="row" style={{ marginTop: 8 }}>
          <span className="muted">规则预设</span>
          <select
            className="input"
            value={activePreset}
            disabled={busy || running}
            onChange={(e) => {
              const nextPreset = e.currentTarget.value;
              void onUpdateConfig({ activePreset: nextPreset }, `已切换词汇映射预设：${nextPreset}`);
            }}
          >
            {presets.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted">新楼层提交时自动净化正文</span>
        <label className="st-switch" title="新楼层提交时自动净化正文">
          <input
            type="checkbox"
            checked={applyOnCommit}
            disabled={busy || running || !enabled}
            onChange={(e) => {
              void onUpdateConfig({ applyOnCommit: e.currentTarget.checked });
            }}
          />
          <span className="st-slider" />
        </label>
      </div>

      <div className="row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-xs"
          disabled={busy || running}
          onClick={() => fileRef.current?.click()}
        >
          导入规则 JSON
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            setRunning(true);
            try {
              const text = await file.text();
              await onImportRules(text, file.name);
            } finally {
              setRunning(false);
            }
          }}
        />
        {summary?.hasDocument && (
          <>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || running}
              onClick={async () => {
                setRunning(true);
                try { await onApplyNow('latest'); } finally { setRunning(false); }
              }}
            >
              净化最新楼层
            </button>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || running}
              onClick={async () => {
                setRunning(true);
                try { await onApplyNow('all'); } finally { setRunning(false); }
              }}
            >
              净化全部楼层
            </button>
          </>
        )}
      </div>
    </div>
  );
}
