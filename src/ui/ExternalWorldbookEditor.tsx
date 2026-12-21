import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { extractWorldInfoDisplayIndex, sortWorldInfoItems, type NativeWorldInfo, type WorldInfoSortOrder } from './world-info';
import { applyEntryDraft, entryDraft, hasEntryChanges, WorldbookEntryEditor, type EntryDraft, type EntryEdit, type WorldbookSnapshot } from './WorldbookEntryEditor';

interface Props {
  bookName: string;
  summary: string;
  active: boolean;
  sortOrder?: WorldInfoSortOrder;
  open: boolean;
  onToggle: () => void;
  load: () => Promise<WorldbookSnapshot>;
  save: (document: NativeWorldInfo, revision: string) => Promise<string>;
  children: React.ReactNode;
}

export function ExternalWorldbookEditor({ bookName, summary, active, sortOrder = 'default', open, onToggle, load, save, children }: Props) {
  const panelId = useId();
  const entryFormId = useId();
  const loadRef = useRef(load);
  loadRef.current = load;
  const loadRequest = useRef(0);
  const savePending = useRef(false);
  const [snapshot, setSnapshot] = useState<WorldbookSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [editing, setEditing] = useState<EntryEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const dirty = hasEntryChanges(editing);
  const retainDraft = useRef(false);
  retainDraft.current = dirty || saving;

  const loadEntries = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setReadError('');
    try {
      const next = await loadRef.current();
      if (request !== loadRequest.current) return;
      setSnapshot(next);
      setEditing(null);
      setConflict(false);
      setSaved(false);
      setSaveError('');
    } catch (error) {
      if (request === loadRequest.current) setReadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!retainDraft.current) void loadEntries();
    else setLoading(false);
    return () => { loadRequest.current += 1; };
  }, [open, loadEntries]);

  function updateDraft(patch: Partial<EntryDraft>) {
    setEditing(current => current && { ...current, draft: { ...current.draft, ...patch } });
    setSaved(false);
  }

  async function saveEntry() {
    if (!editing || !snapshot || !dirty || conflict || loading || savePending.current) return;
    const entry = applyEntryDraft(snapshot.document.entries[editing.key], editing);
    const document = { ...snapshot.document, entries: { ...snapshot.document.entries, [editing.key]: entry } };
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const revision = await save(document, snapshot.revision);
      const draft = entryDraft(entry);
      setSnapshot({ document, revision });
      setEditing({ key: editing.key, initial: draft, draft });
      setSaved(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConflict(message.includes('世界书已被其他操作修改'));
      setSaveError(message || '世界书保存失败');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  const retry = (
    <div className="worldbook-feedback">
      {readError && <span role="alert">读取失败：{readError}</span>}
      {conflict && <span role="alert">世界书已被其他操作修改。{dirty && '当前草稿已保留。'}</span>}
      <button type="button" className="btn btn-xs" disabled={loading} onClick={() => void loadEntries()}>
        {loading ? '正在读取…' : conflict && dirty ? '放弃草稿并重新读取' : '重新读取'}
      </button>
    </div>
  );

  return (
    <div className="worldbook-editor">
      <div className={`st-prompt-row${active ? '' : ' disabled'}`}>
        <button type="button" className="st-prompt-left worldbook-disclosure" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <span className="st-star" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="worldbook-disclosure-text">
            <span className="st-prompt-name" title={bookName}>{bookName}</span>
            <span className="muted">{summary}</span>
          </span>
        </button>
        <div className="st-prompt-right">{children}</div>
      </div>
      <div id={panelId} hidden={!open}>
        {open && (
          <div className="st-prompt-list worldbook-entry-list">
            {loading && !editing && <span className="muted" role="status">正在读取世界书…</span>}
            {!editing && (readError || conflict) && retry}
            {!loading && !readError && snapshot && Object.keys(snapshot.document.entries).length === 0 && (
              <span className="muted">这本世界书没有条目。</span>
            )}
            {snapshot && (!loading || editing) && sortWorldInfoItems(
              Object.entries(snapshot.document.entries),
              sortOrder,
              ([key, entry]) => ({
                uid: typeof entry.uid === 'number' || typeof entry.uid === 'string' ? entry.uid : key,
                order: typeof entry.order === 'number' ? entry.order : undefined,
                comment: typeof entry.comment === 'string' ? entry.comment : '',
                displayIndex: extractWorldInfoDisplayIndex(entry),
              }),
            ).map(([key, entry]) => {
              const selected = editing?.key === key;
              const title = typeof entry.comment === 'string' && entry.comment ? entry.comment : `条目 #${String(entry.uid ?? key)}`;
              return (
                <div key={key}>
                  <button
                    type="button"
                    className={`st-prompt-row worldbook-entry-toggle${entry.disable === true ? ' disabled' : ''}`}
                    aria-expanded={selected}
                    aria-controls={selected ? entryFormId : undefined}
                    disabled={loading || saving || dirty}
                    onClick={() => {
                      if (selected) {
                        setEditing(null);
                        return;
                      }
                      const draft = entryDraft(entry);
                      setEditing({ key, initial: draft, draft });
                      setSaved(false);
                      setSaveError('');
                    }}
                  >
                    <span className="st-prompt-left">
                      <span className="st-star" aria-hidden="true">{selected ? '▾' : '▸'}</span>
                      <span className="st-prompt-name" title={title}>{title}</span>
                    </span>
                    <span className="st-prompt-right">
                      {entry.constant === true && <span className="badge">常驻</span>}
                      {entry.disable === true && <span className="badge">停用</span>}
                    </span>
                  </button>
                  {selected && (
                    <WorldbookEntryEditor
                      id={entryFormId}
                      draft={editing.draft}
                      dirty={dirty}
                      loading={loading}
                      saving={saving}
                      saved={saved}
                      conflict={conflict}
                      feedback={conflict ? retry : saveError && <div role="alert" className="worldbook-feedback">保存失败：{saveError}</div>}
                      onChange={updateDraft}
                      onSave={() => void saveEntry()}
                      onClose={() => setEditing(null)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
