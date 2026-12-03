import React, { useEffect, useId, useRef, useState } from 'react';
import type { RegexScript } from '../core/types';
import { RegexRuleEditor, type RegexRulePatch } from './RegexRuleEditor';

export interface RegexSummary {
  index: number;
  scriptName: string;
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  minDepth: number | null;
  maxDepth: number | null;
  isSectionHeader: boolean;
}

export type RegexImportMode = 'replace' | 'append';
export type RegexMutation =
  | { action: 'clear' }
  | { action: 'delete'; index: number }
  | { action: 'toggle'; index: number; disabled: boolean };

interface Props {
  title: string;
  rules: RegexSummary[];
  disabled: boolean;
  revision?: string;
  pendingImport?: { fileName: string; count: number };
  onPickFile: (file: File) => void;
  onImport: (mode: RegexImportMode) => void;
  onCancelImport: () => void;
  onManage: (mutation: RegexMutation) => void;
  loadRule: (index: number, revision: string) => Promise<RegexScript>;
  saveRule: (index: number, revision: string, patch: RegexRulePatch) => Promise<void>;
}

interface Confirmation {
  mutation: Extract<RegexMutation, { action: 'clear' | 'delete' }>;
  message: string;
  revision?: string;
}

export function RegexManager({
  title, rules, disabled, revision, pendingImport, onPickFile, onImport, onCancelImport, onManage, loadRule, saveRule,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [editing, setEditing] = useState<{ index: number; title: string; revision: string } | null>(null);

  useEffect(() => {
    if (confirmation && confirmation.revision === revision) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirmation, revision]);

  const enabledCount = rules.filter(rule => !rule.disabled && !rule.isSectionHeader).length;

  return (
    <div className="regex-manager">
      <div className="regex-manager-header">
        <button
          type="button"
          className="section-header regex-manager-title"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(value => !value)}
        >
          <span className="st-prompt-name" title={title}>{open ? '▾' : '▸'} {title}</span>
          <span className="muted" title="启用／总条目（含分组）">{enabledCount}/{rules.length}</span>
        </button>
        <div className="regex-manager-actions">
          <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => fileInput.current?.click()}>
            + 导入正则 JSON
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) onPickFile(file);
            }}
          />
          <button
            type="button"
            className="btn btn-xs btn-danger"
            disabled={disabled || rules.length === 0}
            onClick={() => setConfirmation({
              mutation: { action: 'clear' },
              message: `清空「${title}」的全部 ${rules.length} 条正则？`,
              revision,
            })}
          >
            清空
          </button>
        </div>
      </div>

      {pendingImport && (
        <div className="regex-import-choice" role="group" aria-label="导入方式">
          <div>已识别正则文件 <strong>{pendingImport.fileName}</strong>，共 {pendingImport.count} 条。此处已有 {rules.length} 条。</div>
          <div className="regex-manager-actions">
            <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => { setOpen(true); onImport('append'); }}>
              追加合并
            </button>
            <button type="button" className="btn btn-xs btn-danger" disabled={disabled} onClick={() => { setOpen(true); onImport('replace'); }}>
              覆盖替换
            </button>
            <button type="button" className="btn btn-xs" disabled={disabled} onClick={onCancelImport}>取消</button>
          </div>
        </div>
      )}

      <div id={listId} hidden={!open}>
        {rules.length === 0 ? (
          <div className="muted">这里还没有正则脚本。</div>
        ) : (
          <div className="st-prompt-list">
            {rules.map(rule => {
              const mode = rule.markdownOnly && !rule.promptOnly ? '仅显示'
                : rule.promptOnly && !rule.markdownOnly ? '仅注入' : '双向';
              const hasDepth = rule.minDepth !== null || rule.maxDepth !== null;
              return (
                <div key={rule.index} className={`st-prompt-row regex-rule-row${rule.isSectionHeader ? ' regex-section-row' : rule.disabled ? ' disabled' : ''}`}>
                  <div className="st-prompt-left">
                    {!rule.isSectionHeader && <span className="st-star" aria-hidden="true">⌘</span>}
                    <span className="st-prompt-name" title={rule.scriptName}>{rule.scriptName}</span>
                    {!rule.isSectionHeader && (
                      <>
                        <span className="badge">{mode}</span>
                        {hasDepth && <span className="badge">深度 {rule.minDepth ?? 0}~{rule.maxDepth ?? '∞'}</span>}
                      </>
                    )}
                  </div>
                  <div className="st-prompt-right">
                    {!rule.isSectionHeader && (
                      <label className="st-switch">
                        <input
                          type="checkbox"
                          aria-label={`启用 ${rule.scriptName}`}
                          checked={!rule.disabled}
                          disabled={disabled}
                          onChange={event => onManage({ action: 'toggle', index: rule.index, disabled: !event.currentTarget.checked })}
                        />
                        <span className="st-slider" />
                      </label>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs"
                      aria-label={`编辑 ${rule.scriptName || `正则 #${rule.index + 1}`}`}
                      aria-haspopup="dialog"
                      disabled={disabled || !revision}
                      onClick={() => {
                        if (revision) setEditing({ index: rule.index, title: rule.scriptName || `正则 #${rule.index + 1}`, revision });
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      aria-label={`删除 ${rule.scriptName}`}
                      disabled={disabled}
                      onClick={() => setConfirmation({
                        mutation: { action: 'delete', index: rule.index },
                        message: `删除「${rule.scriptName}」？`,
                        revision,
                      })}
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {editing && (
        <RegexRuleEditor
          {...editing}
          currentRevision={revision}
          disabled={disabled}
          loadRule={loadRule}
          saveRule={saveRule}
          onClose={() => setEditing(null)}
        />
      )}

      <dialog ref={dialog} aria-label="确认正则操作" className="helper-notice regex-confirm-dialog" onClose={() => setConfirmation(null)}>
        <p>{confirmation?.message}</p>
        <div className="regex-manager-actions">
          <button type="button" className="btn" autoFocus onClick={() => dialog.current?.close()}>取消</button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled || confirmation?.revision !== revision}
            onClick={() => {
              dialog.current?.close();
              if (confirmation && confirmation.revision === revision) onManage(confirmation.mutation);
            }}
          >
            {confirmation?.mutation.action === 'clear' ? '确认清空' : '确认删除'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
