import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'App.tsx'), 'utf8');
const tableDbSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'TableDatabaseSettings.tsx'), 'utf8');

describe('settings layout: analyzer merged into 记忆 → 结构化数据库', () => {
  it('renders PeriodicAnalyzerSettings only from the table_db branch of the memory tab', () => {
    // One JSX usage in the whole file: the node defined inside the memory tab IIFE.
    const usages = appSrc.match(/<PeriodicAnalyzerSettings\b/g) ?? [];
    expect(usages).toHaveLength(1);
    const defIdx = appSrc.indexOf('<PeriodicAnalyzerSettings');
    const memoryTabIdx = appSrc.indexOf("tab === 'memory' && (() => {");
    const stateTabIdx = appSrc.indexOf("tab === 'state' && (");
    expect(memoryTabIdx).toBeGreaterThan(-1);
    expect(defIdx).toBeGreaterThan(memoryTabIdx);
    expect(defIdx).toBeLessThan(stateTabIdx);
    // Handed to TableDatabaseSettings only for the table_db sub-tab, via the afterOverview slot.
    expect(appSrc).toContain("afterOverview={memorySubTab === 'table_db' ? analyzerSettingsNode : undefined}");
  });

  it('TableDatabaseSettings renders the merged card between the overview and the sheet editor', () => {
    const afterIdx = tableDbSrc.indexOf('{afterOverview}');
    expect(afterIdx).toBeGreaterThan(-1);
    expect(afterIdx).toBeLessThan(tableDbSrc.indexOf('Multi-sheet tabs & interactive table editor'));
  });

  it('fetches both table DB and analyzer status when the table_db tab is opened', () => {
    const tableDbBtnIdx = appSrc.indexOf("setMemorySubTab('table_db')");
    expect(tableDbBtnIdx).toBeGreaterThan(-1);
    const after = appSrc.slice(tableDbBtnIdx, tableDbBtnIdx + 1400);
    expect(after).toContain("story_app_get_table_db_status");
    expect(after).toContain('analyzerStatus');
  });
});

describe('settings layout: shared executor controls live in the database card', () => {
  const analyzerSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'PeriodicAnalyzerSettings.tsx'), 'utf8');

  it('renders the executor / tier selection as executorSection of the database overview card', () => {
    expect(appSrc).toContain("executorSection={memorySubTab === 'table_db' ? executorSettingsNode : undefined}");
    expect(appSrc).toContain('<SharedExecutorSettings');
    const execIdx = tableDbSrc.indexOf('{executorSection}');
    const afterIdx = tableDbSrc.indexOf('{afterOverview}');
    expect(execIdx).toBeGreaterThan(-1);
    expect(execIdx).toBeLessThan(afterIdx);
    // The executor slot belongs to the overview card, i.e. before the sheet editor / merged analyzer card.
    expect(execIdx).toBeLessThan(tableDbSrc.indexOf('Multi-sheet tabs & interactive table editor'));
  });

  it('keeps the executor selects in SharedExecutorSettings and only a pointer in the analyzer card', () => {
    const mainIdx = analyzerSrc.indexOf('export function PeriodicAnalyzerSettings(');
    expect(mainIdx).toBeGreaterThan(-1);
    const sharedSrc = analyzerSrc.slice(0, mainIdx);
    const mainSrc = analyzerSrc.slice(mainIdx);
    expect(sharedSrc).toContain('export function SharedExecutorSettings(');
    expect(sharedSrc).toContain('value="external_api"');
    expect(sharedSrc).toContain('flash_lite');
    expect(mainSrc).not.toContain('分析执行器');
    expect(mainSrc).not.toContain('子智能体档位');
    expect(mainSrc).not.toContain("value={cfg.executor}");
    expect(mainSrc).toContain('共享后台执行器');
  });
});

describe('settings layout: executor rows and themed text inputs', () => {
  const analyzerSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'PeriodicAnalyzerSettings.tsx'), 'utf8');

  it('gives the executor select and the subagent tier select a row each', () => {
    const start = analyzerSrc.indexOf('export function SharedExecutorSettings(');
    const end = analyzerSrc.indexOf('export function PeriodicAnalyzerSettings(');
    const shared = analyzerSrc.slice(start, end);
    expect(/<div className="row">\s*<span[^>]*>执行器<\/span>/.test(shared)).toBe(true);
    expect(/<div className="row">\s*<span[^>]*>子智能体档位<\/span>/.test(shared)).toBe(true);
    // The tier label is no longer inline next to the executor select.
    expect(shared).not.toContain('marginLeft: 6');
  });

  it('styles 文本处理 textareas / selects with the shared .textarea / .input classes (like Author\'s Note)', () => {
    for (const file of ['SensitiveFilterSettings.tsx', 'PromptPaddingSettings.tsx']) {
      const src = fs.readFileSync(path.join(root, 'src', 'ui', file), 'utf8');
      const textareas = src.match(/<textarea\b/g) ?? [];
      expect(textareas.length).toBeGreaterThan(0);
      expect(src.match(/<textarea\s*\n\s*className="textarea"/g)?.length ?? 0).toBe(textareas.length);
      expect(src).not.toMatch(/<textarea\s*\n\s*rows=/);
      const selects = src.match(/<select\b/g) ?? [];
      expect(src.match(/<select\s*\n\s*className="input"/g)?.length ?? 0).toBe(selects.length);
    }
  });

  it('unifies toggles as st-switch, numbers as number inputs and selects as .input (like 剧情渲染与世界书设置)', () => {
    for (const src of [tableDbSrc, analyzerSrc]) {
      // Every checkbox toggle is rendered as a capsule switch (one st-slider per checkbox).
      const checkboxes = src.match(/type="checkbox"/g) ?? [];
      expect(checkboxes.length).toBeGreaterThan(0);
      expect(src.match(/<span className="st-slider" \/>/g)?.length ?? 0).toBe(checkboxes.length);
    }
    // 剧情导演: the old button-group presets are gone; those settings are number inputs saved on blur.
    expect(tableDbSrc).not.toContain('[6, 10, 20, 30, 50].map');
    expect(tableDbSrc).not.toContain('[0, 4, 8, 12, 20].map');
    expect(tableDbSrc).not.toContain('[0, 20, 40, 60, 80].map');
    expect(tableDbSrc).not.toContain('[4, 6, 10, 15].map');
    for (const draft of ['plotIntervalDraft', 'plotMinSpacingDraft', 'plotStallDraft', 'plotContextTurnsDraft']) {
      expect(tableDbSrc).toContain(`value={${draft}}`);
    }
    expect(tableDbSrc).toContain('commitPlotNumber(');
    // 剧情导演: 自适应间隔 / 自适应上限 / 格式重试次数 are each their own .row.
    expect(tableDbSrc).toContain('<strong>自适应间隔</strong>');
    expect(tableDbSrc).toContain('<strong>自适应上限</strong>');
    expect(tableDbSrc).toContain('<strong>格式重试次数</strong>');
  });

  it('uses capsule switches in 文本处理 and the 滑动窗口 header toggle too', () => {
    for (const file of ['SensitiveFilterSettings.tsx', 'PromptPaddingSettings.tsx']) {
      const src = fs.readFileSync(path.join(root, 'src', 'ui', file), 'utf8');
      const checkboxes = src.match(/type="checkbox"/g) ?? [];
      expect(checkboxes.length).toBeGreaterThan(0);
      expect(src.match(/<span className="st-slider" \/>/g)?.length ?? 0).toBe(checkboxes.length);
    }
    // 记忆 → 滑动窗口与摘要: the old big toggle button was replaced by a st-switch in the card header.
    expect(appSrc).not.toContain('窗口开关：已开启');
    expect(appSrc).toContain('title="滑动窗口记忆开关"');
    const windowIdx = appSrc.indexOf('🧠 滑动窗口与逐楼小总结（第一层记忆）');
    expect(windowIdx).toBeGreaterThan(-1);
    expect(appSrc.slice(windowIdx, windowIdx + 1200)).toContain('className="st-switch"');
  });
});

describe('settings layout: 状态与设置 uses top sub-tabs like 记忆', () => {
  it('defines the seven functional groups and switches on stateSubTab', () => {
    expect(appSrc).toContain(
      "const [stateSubTab, setStateSubTab] = useState<'overview' | 'appearance' | 'text' | 'runtime' | 'extensions' | 'connect' | 'about'>('overview')",
    );
    const stateTabSrc = appSrc.slice(appSrc.indexOf("tab === 'state' && ("));
    for (const group of ['overview', 'appearance', 'text', 'runtime', 'extensions', 'connect', 'about']) {
      expect(stateTabSrc).toContain(`setStateSubTab('${group}')`);
      expect(stateTabSrc).toContain(`stateSubTab === '${group}' && (`);
    }
    for (const label of ['📊 状态总览', '🎨 外观与阅读', '🧹 文本处理', '🧠 运行与存档', '🧩 扩展与插件', '🔌 外部连接', '🔄 关于与更新']) {
      expect(stateTabSrc).toContain(label);
    }
  });

  it('keeps each remaining settings card inside exactly one group', () => {
    const stateTabSrc = appSrc.slice(appSrc.indexOf("tab === 'state' && ("));
    const groupBlocks: Record<string, string> = {};
    const markers = ['overview', 'text', 'extensions', 'connect', 'about', 'appearance', 'runtime'];
    const starts = markers.map((g) => stateTabSrc.indexOf(`stateSubTab === '${g}' && (`));
    for (let i = 0; i < markers.length; i++) {
      const start = starts[i];
      const end = i + 1 < starts.length ? starts[i + 1] : stateTabSrc.length;
      expect(start).toBeGreaterThan(-1);
      groupBlocks[markers[i]] = stateTabSrc.slice(start, end);
    }
    expect(groupBlocks.overview).toContain('<TavernFrontendHost');
    expect(groupBlocks.overview).toContain('基础状态栏');
    expect(groupBlocks.text).toContain('<SensitiveFilterSettings');
    expect(groupBlocks.text).toContain('<PromptPaddingSettings');
    expect(groupBlocks.extensions).toContain('扩展与宿主挂载总开关');
    expect(groupBlocks.extensions).toContain('allowHostDomHelperMount');
    expect(groupBlocks.extensions).toContain('<ManagedExtensionsSettings');
    expect(appSrc).toContain('hidden={!extMenuHasItems}');
    expect(groupBlocks.connect).toContain('<ImBridgeSettings');
    expect(groupBlocks.connect).toContain('allowExternalApiProxy');
    expect(groupBlocks.connect).not.toContain('<ManagedExtensionsSettings');
    expect(groupBlocks.about).toContain('<UpdateAboutCard');
    expect(groupBlocks.appearance).toContain('外观与页面尺寸');
    expect(groupBlocks.appearance).toContain("Author&apos;s Note");
    expect(groupBlocks.appearance).toContain('剧情渲染与世界书设置');
    expect(groupBlocks.runtime).toContain('运行架构（单窗口导演模式）');
    expect(groupBlocks.runtime).toContain('多周目存档管理');
  });
});
