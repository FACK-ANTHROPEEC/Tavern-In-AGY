import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeWorldInfo } from './world-info';

export interface WorldbookSnapshot {
  document: NativeWorldInfo;
  revision: string;
}

type NativeEntry = NativeWorldInfo['entries'][string];

export function entryDraft(entry: NativeEntry) {
  const keywords = (value: unknown) => Array.isArray(value) ? value.join('\n') : '';
  return {
    comment: typeof entry.comment === 'string' ? entry.comment : '',
    content: typeof entry.content === 'string' ? entry.content : '',
    key: keywords(entry.key),
    keysecondary: keywords(entry.keysecondary),
    disable: entry.disable === true,
    constant: entry.constant === true,
    selective: entry.selective === true,
  };
}

export type EntryDraft = ReturnType<typeof entryDraft>;

export interface EntryEdit {
  key: string;
  initial: EntryDraft;
  draft: EntryDraft;
}

const entryFields = ['comment', 'content', 'key', 'keysecondary', 'disable', 'constant', 'selective'] as const;

export function hasEntryChanges(edit: EntryEdit | null) {
  return edit !== null && entryFields.some(field => edit.draft[field] !== edit.initial[field]);
}

export function applyEntryDraft(entry: NativeEntry, { draft, initial }: EntryEdit): NativeEntry {
  const next = { ...entry };
  for (const field of entryFields) {
    if (draft[field] === initial[field]) continue;
    next[field] = field === 'key' || field === 'keysecondary'
      ? draft[field].split(/\r?\n/).map(keyword => keyword.trim()).filter(Boolean)
      : draft[field];
  }
  return next;
}

interface EntryEditorProps {
  id?: string;
  draft: EntryDraft;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  saved: boolean;
  conflict: boolean;
  feedback?: React.ReactNode;
  autoFocus?: boolean;
  onChange: (patch: Partial<EntryDraft>) => void;
  onSave: () => void;
  onClose: () => void;
}

export function WorldbookEntryEditor({
  id, draft, dirty, loading, saving, saved, conflict, feedback, autoFocus, onChange, onSave, onClose,
}: EntryEditorProps) {
  return (
    <div id={id} className="prompt-inline-editor worldbook-editor">
      <fieldset className="worldbook-entry-fields" disabled={loading || saving}>
        <label>条目名称<input className="input" autoFocus={autoFocus} value={draft.comment} onChange={event => onChange({ comment: event.currentTarget.value })} /></label>
        <label>主关键词（每行一个）<textarea className="textarea worldbook-keywords" rows={2} value={draft.key} onChange={event => onChange({ key: event.currentTarget.value })} /></label>
        <label>次关键词（每行一个）<textarea className="textarea worldbook-keywords" rows={2} value={draft.keysecondary} onChange={event => onChange({ keysecondary: event.currentTarget.value })} /></label>
        <label>条目内容<textarea className="textarea" rows={5} value={draft.content} onChange={event => onChange({ content: event.currentTarget.value })} /></label>
        <div className="worldbook-checks">
          <label><input type="checkbox" checked={!draft.disable} onChange={event => onChange({ disable: !event.currentTarget.checked })} /> 启用</label>
          <label><input type="checkbox" checked={draft.constant} onChange={event => onChange({ constant: event.currentTarget.checked })} /> 常驻</label>
          <label><input type="checkbox" checked={draft.selective} onChange={event => onChange({ selective: event.currentTarget.checked })} /> 使用次关键词条件</label>
        </div>
      </fieldset>
      {feedback}
      {saved && <span className="muted" role="status">条目已保存。</span>}
      <div className="worldbook-entry-actions">
        <button type="button" className="btn btn-xs" disabled={loading || saving} onClick={onClose}>{dirty ? '取消编辑' : '关闭'}</button>
        <button type="button" className="btn btn-xs btn-primary" disabled={!dirty || loading || saving || conflict} onClick={onSave}>{saving ? '正在保存…' : '保存条目'}</button>
      </div>
    </div>
  );
}

interface EmbeddedEditorProps {
  id?: string;
  entryKey: string;
  load: () => Promise<WorldbookSnapshot>;
  save: (document: NativeWorldInfo, revision: string) => Promise<string>;
  onClose: () => void;
  onDraftStateChange?: (dirtyOrSaving: boolean) => void;
}

export function EmbeddedWorldbookEntryEditor({ id, entryKey, load, save, onClose, onDraftStateChange }: EmbeddedEditorProps) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const onDraftStateChangeRef = useRef(onDraftStateChange);
  onDraftStateChangeRef.current = onDraftStateChange;
  const loadRequest = useRef(0);
  const savePending = useRef(false);
  const [snapshot, setSnapshot] = useState<WorldbookSnapshot | null>(null);
  const [editing, setEditing] = useState<EntryEdit | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const dirty = hasEntryChanges(editing);

  const loadEntry = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setReadError('');
    try {
      const next = await loadRef.current();
      if (request !== loadRequest.current) return;
      if (!Object.hasOwn(next.document.entries, entryKey) || Object.keys(next.document.entries).length !== 1) {
        throw new Error('读取结果与当前内嵌世界书条目不符');
      }
      const draft = entryDraft(next.document.entries[entryKey]);
      setSnapshot(next);
      setEditing({ key: entryKey, initial: draft, draft });
      setSaved(false);
      setConflict(false);
      setSaveError('');
    } catch (error) {
      if (request === loadRequest.current) setReadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [entryKey]);

  useEffect(() => {
    void loadEntry();
    return () => { loadRequest.current += 1; };
  }, [loadEntry]);

  useEffect(() => {
    onDraftStateChangeRef.current?.(dirty || saving);
  }, [dirty, saving]);

  useEffect(() => () => { onDraftStateChangeRef.current?.(false); }, []);

  async function saveEntry() {
    if (!editing || editing.key !== entryKey || !snapshot || !dirty || conflict || loading || savePending.current) return;
    const entry = applyEntryDraft(snapshot.document.entries[entryKey], editing);
    const document = { ...snapshot.document, entries: { [entryKey]: entry } };
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const revision = await save(document, snapshot.revision);
      const draft = entryDraft(entry);
      setSnapshot({ document, revision });
      setEditing({ key: entryKey, initial: draft, draft });
      setSaved(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConflict(message.includes('已被其他操作修改'));
      setSaveError(message || '世界书条目保存失败');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <div id={id} className="prompt-inline-editor worldbook-editor">
        {loading && <span className="muted" role="status">正在读取条目…</span>}
        {readError && <div className="worldbook-feedback" role="alert">读取失败：{readError}</div>}
        <div className="worldbook-entry-actions">
          <button type="button" className="btn btn-xs" onClick={onClose}>关闭</button>
          {readError && <button type="button" className="btn btn-xs" onClick={() => void loadEntry()}>重新读取</button>}
        </div>
      </div>
    );
  }

  const feedback = conflict ? (
    <div className="worldbook-feedback">
      <span role="alert">条目已被其他操作修改。当前草稿已保留。</span>
      {readError && <span role="alert">读取失败：{readError}</span>}
      <button type="button" className="btn btn-xs" disabled={loading} onClick={() => void loadEntry()}>
        {loading ? '正在读取…' : '放弃草稿并重新读取'}
      </button>
    </div>
  ) : saveError && <div role="alert" className="worldbook-feedback">保存失败：{saveError}</div>;

  return (
    <WorldbookEntryEditor
      id={id}
      draft={editing.draft}
      dirty={dirty}
      loading={loading}
      saving={saving}
      saved={saved}
      conflict={conflict}
      feedback={feedback}
      autoFocus
      onChange={patch => {
        setEditing(current => current && { ...current, draft: { ...current.draft, ...patch } });
        setSaved(false);
      }}
      onSave={() => void saveEntry()}
      onClose={onClose}
    />
  );
}
