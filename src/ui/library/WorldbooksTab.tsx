import React, { useId, useState } from 'react';
import { MAX_LOREBOOK_BUDGET_FLOOR } from '../../core/types';
import type { BootstrapData, CardSummary, LorebookSummary } from '../app-model';
import { ExternalWorldbookEditor } from '../ExternalWorldbookEditor';
import { EmbeddedWorldbookEntryEditor } from '../WorldbookEntryEditor';
import {
  extractWorldInfoDisplayIndex, normalizeWorldInfoSortOrder, readWorldbook, sortWorldInfoItems,
  WORLD_INFO_SORT_OPTIONS, type NativeWorldInfo, type WorldInfoSortOrder, type WorldbookTarget,
} from '../world-info';
import type { LibraryActions } from './useScriptLibrary';

function LorebookBudget({ value, callTool }: { value: number; callTool: LibraryActions['callTool'] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amount = draft ?? String(value);
  const floor = Number(amount);
  const valid = amount !== '' && Number.isInteger(floor) && floor >= 0 && floor <= MAX_LOREBOOK_BUDGET_FLOOR;
  const id = useId();

  return (
    <form onSubmit={async event => {
      event.preventDefault();
      if (saving || !valid || floor === value) return;
      setSaving(true);
      try {
        if (await callTool('story_app_update_config', { lorebookBudgetFloor: floor })) setDraft(null);
      } finally {
        setSaving(false);
      }
    }}>
      <label htmlFor={id}>普通世界书预算下限（估算 token）</label>
      <div className="row">
        <input type="range" min={0} max={MAX_LOREBOOK_BUDGET_FLOOR} step={512}
          aria-label="调整普通世界书预算下限" style={{ flex: 1, minWidth: 0 }}
          value={valid ? floor : value} disabled={saving} onChange={e => setDraft(e.target.value)} />
        <input id={id} type="number" className="input" min={0} max={MAX_LOREBOOK_BUDGET_FLOOR}
          style={{ width: 88 }} value={amount} disabled={saving} onChange={e => setDraft(e.target.value)} />
        <button type="submit" className="btn" disabled={saving || !valid || floor === value}>应用</button>
      </div>
      <div className="muted">0 沿用原书预算。内嵌与外挂世界书的关键词条共享预算，取各书预算和下限中的最大值。常驻词条和表格不受影响。</div>
    </form>
  );
}

export function useWorldbookBrowser() {
  const [showEmbeddedLore, setShowEmbeddedLore] = useState<boolean>(true);
  const embeddedEditorId = useId();
  const [editingEmbeddedLore, setEditingEmbeddedLore] = useState<{ cardId: string; entryKey: string; locked: boolean } | null>(null);
  const [openExternalBookId, setOpenExternalBookId] = useState<string | null>(null);
  return {
    showEmbeddedLore, setShowEmbeddedLore, embeddedEditorId, editingEmbeddedLore,
    setEditingEmbeddedLore, openExternalBookId, setOpenExternalBookId,
  };
}

interface WorldbooksProps {
  browser: ReturnType<typeof useWorldbookBrowser>;
  actions: LibraryActions;
  data: BootstrapData;
  activeCard: CardSummary | null;
  setData: React.Dispatch<React.SetStateAction<BootstrapData | null>>;
  persistWorldbook: (target: WorldbookTarget, name: string, document: NativeWorldInfo, revision: string) => Promise<string>;
  invalidateWorldbookCache: () => void;
  effectiveWorldInfoSortOrder: WorldInfoSortOrder;
  setWorldInfoSortOrder: (order: WorldInfoSortOrder) => void;
  worldInfoSortLocked: boolean;
}

export function WorldbooksTab({
  actions, browser, data, activeCard, setData, persistWorldbook, invalidateWorldbookCache,
  effectiveWorldInfoSortOrder, setWorldInfoSortOrder, worldInfoSortLocked,
}: WorldbooksProps) {
  const {
    showEmbeddedLore, setShowEmbeddedLore, embeddedEditorId, editingEmbeddedLore,
    setEditingEmbeddedLore, openExternalBookId, setOpenExternalBookId,
  } = browser;
  const { appRef, callTool, stageUploadText, setStatusMsg } = actions;
  const activeEmbeddedEdit = editingEmbeddedLore?.cardId === activeCard?.id ? editingEmbeddedLore : null;

  async function handleLorebookUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg(`正在导入世界书 ${file.name}...`);
    try {
      const jsonText = await file.text();
      JSON.parse(jsonText);
      const staged = await stageUploadText(jsonText, `世界书 ${file.name}`);
      if (!staged) return;
      const ok = await callTool('story_app_import_lorebook', {
        filename: file.name,
        ...staged,
        activate: true,
      });
      if (ok) {
        setStatusMsg(`已导入世界书: ${file.name}`);
      }
    } catch (err) {
      setStatusMsg(`导入世界书失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  async function loadEditableWorldbook(target: WorldbookTarget) {
    const app = appRef.current;
    if (!app) throw new Error('酒馆面板尚未连接');
    const result = await readWorldbook(app, target, 'native');
    if (!result || Array.isArray(result.value)) throw new Error('找不到这本世界书');
    return { document: result.value, revision: result.revision };
  }
  async function saveExternalWorldbook(book: LorebookSummary, document: NativeWorldInfo, revision: string) {
    const savedRevision = await persistWorldbook({ bookId: book.id }, book.name, document, revision);
    invalidateWorldbookCache();
    const entries = Object.values(document.entries);
    setData(current => current && {
      ...current,
      lorebooks: current.lorebooks.map(item => item.id === book.id ? {
        ...item, entryCount: entries.length,
        constantCount: entries.filter(entry => entry.constant === true && entry.disable !== true).length,
      } : item),
    });
    return savedRevision;
  }
  async function saveEmbeddedWorldbookEntry(card: CardSummary, entryKey: string, document: NativeWorldInfo, revision: string) {
    const edited = document.entries[entryKey];
    if (!edited) throw new Error('找不到要保存的词条');
    const savedRevision = await persistWorldbook({ embeddedCardId: card.id, entryKey }, card.embeddedLorebookName || card.name, document, revision);
    invalidateWorldbookCache();
    setData(current => current && {
      ...current,
      cards: current.cards.map(item => item.id === card.id && item.embeddedLorebookEntries ? {
        ...item,
        embeddedLorebookEntries: item.embeddedLorebookEntries.map(entry => (entry.entryKey ?? entry.uid) === entryKey ? {
          ...entry,
          comment: typeof edited.comment === 'string' ? edited.comment : entry.comment,
          keys: Array.isArray(edited.key) ? edited.key.filter(value => typeof value === 'string') : entry.keys,
          constant: typeof edited.constant === 'boolean' ? edited.constant : entry.constant,
          enabled: typeof edited.disable === 'boolean' ? !edited.disable : entry.enabled,
          order: typeof edited.order === 'number' && Number.isFinite(edited.order) ? edited.order : entry.order,
          displayIndex: extractWorldInfoDisplayIndex(edited) ?? entry.displayIndex,
        } : entry),
      } : item),
    });
    return savedRevision;
  }

  return (
    <div className="card-box">
      <div className="row">
        <strong>世界书（World Info）</strong>
        <label className="btn btn-primary">
          + 导入 JSON
          <input type="file" accept=".json" hidden onChange={handleLorebookUpload} />
        </label>
      </div>
      <div className="row">
        <span className="muted">条目排序</span>
        <select
          className="input"
          aria-label="世界书条目排序"
          style={{ width: 'auto', minWidth: 180 }}
          value={effectiveWorldInfoSortOrder}
          disabled={worldInfoSortLocked}
          title={worldInfoSortLocked ? '已由助手脚本锁定排序方式' : undefined}
          onChange={(e) => {
            const next = normalizeWorldInfoSortOrder(e.target.value);
            setWorldInfoSortOrder(next);
            try {
              window.localStorage.setItem('tavern:worldInfoSortOrder', next);
            } catch {
              // ignore storage errors
            }
          }}
        >
          {WORLD_INFO_SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        {worldInfoSortLocked && (
          <span className="badge" title="当前排序模式已由活跃助手脚本通过 #world_info_sort_order 桥接锁定">
            脚本已锁定
          </span>
        )}
      </div>
      <LorebookBudget value={data.config.lorebookBudgetFloor ?? 0} callTool={callTool} />
      <div className="row">
        <span className="muted">AGY 冷却去重窗口（轮）</span>
        <input
          type="number"
          className="input"
          style={{ width: 80 }}
          min={0}
          max={100}
          value={data.config.cooldownTurns}
          onChange={(e) =>
            callTool('story_app_update_config', {
              cooldownTurns: Math.max(0, Number(e.target.value) || 0),
            })
          }
        />
      </div>
      {activeCard && activeCard.hasEmbeddedLorebook && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <button
            type="button"
            className="section-header"
            aria-expanded={showEmbeddedLore}
            disabled={activeEmbeddedEdit?.locked}
            onClick={() => {
              setShowEmbeddedLore(value => !value);
              setEditingEmbeddedLore(null);
            }}
          >
            <span>
              {showEmbeddedLore ? '▾' : '▸'} 角色卡自带世界书：{activeCard.embeddedLorebookName || activeCard.name}
            </span>
            <span className="muted">
              {(activeCard.embeddedLorebookEntries ?? []).filter((e) => e.enabled).length}/{activeCard.embeddedLorebookCount}
            </span>
          </button>
          {showEmbeddedLore && (
            <div className="st-prompt-list">
              {sortWorldInfoItems(
                activeCard.embeddedLorebookEntries ?? [],
                effectiveWorldInfoSortOrder,
                (entry) => ({
                  uid: entry.uid,
                  order: entry.order,
                  comment: entry.comment,
                  displayIndex: entry.displayIndex,
                }),
              ).map(entry => {
                const entryKey = entry.entryKey ?? entry.uid;
                const entryName = entry.comment || `词条 #${entry.uid}`;
                const selected = activeEmbeddedEdit?.entryKey === entryKey;
                const target = { embeddedCardId: activeCard.id, entryKey };
                return (
                  <div key={entryKey}>
                    <div className={`st-prompt-row${entry.enabled ? '' : ' disabled'}`}>
                      <button
                        type="button"
                        className="st-prompt-left worldbook-disclosure"
                        aria-label={`${selected ? '收起' : '编辑'} ${entryName}`}
                        aria-expanded={selected}
                        aria-controls={selected ? embeddedEditorId : undefined}
                        disabled={activeEmbeddedEdit?.locked}
                        onClick={() => setEditingEmbeddedLore(current => {
                          if (current?.cardId === activeCard.id && current.locked) return current;
                          return selected ? null : { cardId: activeCard.id, entryKey, locked: false };
                        })}
                      >
                        <span className="st-star" aria-hidden="true">{entry.constant ? '📌' : '🔑'}</span>
                        <span className="worldbook-disclosure-text">
                          <span className="st-prompt-name" title={entryName}>{entryName}</span>
                          <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {entry.constant ? '常驻词条（开局自动注入）' : `关键词：${entry.keys.slice(0, 4).join('、') || '无'}`}
                          </span>
                        </span>
                        <span className="muted" aria-hidden="true" style={{ marginInlineStart: 'auto', flexShrink: 0 }}>{selected ? '收起' : '编辑'}</span>
                      </button>
                      <div className="st-prompt-right">
                        <label className="st-switch">
                          <input
                            type="checkbox"
                            aria-label={`启用词条 ${entryName}`}
                            checked={entry.enabled}
                            disabled={selected}
                            onChange={event => callTool('story_app_toggle_card_lore_entry', {
                              cardId: activeCard.id, uid: entry.uid, entryKey, enabled: event.currentTarget.checked,
                            })}
                          />
                          <span className="st-slider" />
                        </label>
                      </div>
                    </div>
                    {selected && (
                      <EmbeddedWorldbookEntryEditor
                        key={`${activeCard.id}:${entryKey}`}
                        id={embeddedEditorId}
                        entryKey={entryKey}
                        load={() => loadEditableWorldbook(target)}
                        save={(document, revision) => saveEmbeddedWorldbookEntry(activeCard, entryKey, document, revision)}
                        onClose={() => setEditingEmbeddedLore(null)}
                        onDraftStateChange={locked => setEditingEmbeddedLore(current => current?.cardId === activeCard.id &&
                          current.entryKey === entryKey && current.locked !== locked ? { ...current, locked } : current)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {data.lorebooks.length === 0 && !activeCard?.hasEmbeddedLorebook && (
        <div className="muted">暂未导入外部世界书（角色卡内嵌的 character_book 会自动生效）。</div>
      )}
      {data.lorebooks.map((book) => {
        const active = data.config.activeLorebookIds.includes(book.id);
        return (
          <ExternalWorldbookEditor
            key={book.id}
            bookName={book.name}
            summary={`共 ${book.entryCount} 条 · 常驻 ${book.constantCount} 条 · 深度 ${book.scanDepth}`}
            active={active}
            sortOrder={effectiveWorldInfoSortOrder}
            open={openExternalBookId === book.id}
            onToggle={() => setOpenExternalBookId(id => id === book.id ? null : book.id)}
            load={() => loadEditableWorldbook({ bookId: book.id })}
            save={(document, revision) => saveExternalWorldbook(book, document, revision)}
          >
            <label className="st-switch">
              <input
                type="checkbox"
                aria-label={`启用世界书 ${book.name}`}
                checked={active}
                onChange={(e) => {
                  const next = e.target.checked
                    ? [...data.config.activeLorebookIds, book.id]
                    : data.config.activeLorebookIds.filter((x) => x !== book.id);
                  callTool('story_app_update_config', { activeLorebookIds: next });
                }}
              />
              <span className="st-slider" />
            </label>
            <button
              className="btn btn-danger"
              onClick={() => callTool('story_app_delete_asset', { kind: 'lorebook', id: book.id })}
            >
              删
            </button>
          </ExternalWorldbookEditor>
        );
      })}
    </div>
  );
}
