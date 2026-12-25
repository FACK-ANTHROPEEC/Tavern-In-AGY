import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TavernStorage } from '../src/core/storage';
import { collectDynamicResourceDomains } from '../src/agy/mcp-server';
import type { CharacterCard } from '../src/core/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCard(id: string, overrides: Partial<CharacterCard> = {}): CharacterCard {
  return {
    id,
    name: `Card ${id}`,
    description: 'Desc',
    personality: 'Kind',
    scenario: 'A'.repeat(200),
    firstMessage: 'Hello',
    tags: ['fantasy'],
    avatarDataUrl: 'data:image/png;base64,' + 'B'.repeat(512),
    resourceOrigins: ['https://cdn.example.com'],
    regexScripts: [
      {
        id: 'rx-1',
        scriptName: 'Status Bar',
        findRegex: '<status>(.*?)</status>',
        replaceString: '<div style="color:red">$1</div>',
        placement: [2],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
      },
    ],
    tavernHelperScripts: [
      {
        id: 'hs-1',
        type: 'script',
        name: 'Helper',
        enabled: true,
        content: 'fetch("https://scripts.example.org/app.js");',
      },
    ],
    importedAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('startup performance: stat-validated card summary index', () => {
  it('persists .card-index.json, skips unchanged card JSONs on restart, and invalidates on external edit or delete', () => {
    const dir = makeTempDir('tavern-card-index-');
    const storage1 = new TavernStorage(dir);
    storage1.saveCard(makeCard('alpha'));
    storage1.saveCard(makeCard('beta', { name: 'Beta Original', resourceOrigins: ['https://img.example.net'] }));

    const fpBefore = storage1.getAssetsFingerprint();
    const summaries1 = storage1.listCardSummaries();
    expect(summaries1).toHaveLength(2);
    expect(fs.existsSync(path.join(dir, '.card-index.json'))).toBe(true);
    // Writing .card-index.json must never invalidate getAssetsFingerprint()
    expect(storage1.getAssetsFingerprint()).toBe(fpBefore);

    const alpha = summaries1.find((s) => s.id === 'alpha')!;
    expect(alpha.scenarioPreview).toHaveLength(120);
    expect(alpha.hasFrontendHtml).toBe(true);
    expect(alpha.hasHelperScripts).toBe(true);
    expect(alpha.avatarSize).toBeGreaterThan(500);
    expect(alpha.allResourceOrigins).toContain('https://cdn.example.com');
    expect(alpha.allResourceOrigins).toContain('https://scripts.example.org');

    // Fresh TavernStorage instance (cold restart) reads summaries from .card-index.json
    const storage2 = new TavernStorage(dir);
    const summaries2 = storage2.listCardSummaries();
    expect(summaries2).toEqual(summaries1);

    // CSP domains via listCardSummaries match legacy listCards-only store bit-for-bit
    const domainsViaIndex = collectDynamicResourceDomains(storage2).sort();
    const domainsViaFullCards = collectDynamicResourceDomains({
      listCards: () => storage2.listCards(),
      listPresets: () => storage2.listPresets(),
      listLorebooks: () => storage2.listLorebooks(),
      getGlobalRegexScripts: () => storage2.getGlobalRegexScripts(),
      getGlobalHelperScripts: () => storage2.getGlobalHelperScripts(),
    }).sort();
    expect(domainsViaIndex).toEqual(domainsViaFullCards);

    // External modification on disk (different size/mtime) transparently invalidates cache entry
    const betaPath = path.join(dir, 'cards', 'beta.json');
    const betaRaw = JSON.parse(fs.readFileSync(betaPath, 'utf8')) as CharacterCard;
    betaRaw.name = 'Beta Externally Edited With New Length';
    betaRaw.resourceOrigins = ['https://updated.example.io'];
    fs.writeFileSync(betaPath, JSON.stringify(betaRaw, null, 2), 'utf8');

    const summaries3 = storage2.listCardSummaries();
    const betaUpdated = summaries3.find((s) => s.id === 'beta')!;
    expect(betaUpdated.name).toBe('Beta Externally Edited With New Length');
    expect(betaUpdated.allResourceOrigins).toContain('https://updated.example.io');
    expect(betaUpdated.allResourceOrigins).not.toContain('https://img.example.net');

    // Corrupted .card-index.json gracefully rebuilds without throwing
    fs.writeFileSync(path.join(dir, '.card-index.json'), '{not valid json', 'utf8');
    const storage3 = new TavernStorage(dir);
    expect(storage3.listCardSummaries().map((s) => s.id).sort()).toEqual(['alpha', 'beta']);

    // deleteCard removes entry from index
    expect(storage3.deleteCard('alpha')).toBe(true);
    expect(storage3.listCardSummaries().map((s) => s.id)).toEqual(['beta']);

    // Multi-process index safety: another TavernStorage saving a card must not be clobbered
    // when the original TavernStorage saves a different card.
    const storageOther = new TavernStorage(dir);
    storageOther.saveCard(makeCard('gamma', { name: 'Gamma From Other Process' }));
    storage3.saveCard(makeCard('delta', { name: 'Delta From Original Process' }));
    const diskIndex = JSON.parse(fs.readFileSync(path.join(dir, '.card-index.json'), 'utf8')) as {
      entries: Record<string, { summary: { id: string } }>;
    };
    expect(Object.keys(diskIndex.entries).sort()).toEqual(['beta.json', 'delta.json', 'gamma.json']);
  });
});

describe('startup performance: lazy floor iframes & non-blocking panel open guards', () => {
  const root = path.resolve(__dirname, '..');
  const floorSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'FloorRenderer.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'App.tsx'), 'utf8');
  const mcpSrc = fs.readFileSync(path.join(root, 'src', 'agy', 'mcp-server.ts'), 'utf8');

  it('lazily mounts off-screen floor iframes while keeping the latest 2 floors eager and deferring observer past initial scroll', () => {
    expect(floorSrc).toContain('function useLazyIframeMount(eager: boolean)');
    expect(floorSrc).toContain("rootMargin: '400px 0px'");
    expect(floorSrc).toContain('eager={depth < 2}');
    expect(floorSrc).toContain('requestAnimationFrame');
    expect(floorSrc).toMatch(/mounted\s+\?\s+buildSandboxedSrcDoc\(/);
    expect(floorSrc).toMatch(/mounted\s+\?\s+buildProseBeautifierSrcDoc\(/);
    // Initial chat load / tab switch uses instant scroll so smooth scroll doesn't sweep off-screen lazy iframes,
    // and hostMountEnabled waits until !data.panelPreview so #extensionsMenu DOM is actually mounted first.
    expect(appSrc).toContain("chatEndRef.current?.scrollIntoView({ behavior: 'auto' })");
    expect(appSrc).toContain('!data!.panelPreview && data!.config.allowHostDomHelperMount !== false');
  });

  it('prewarms heavy subsystems non-blocking in story_open_panel and stat-caches loadAppHtml', () => {
    const openPanelIdx = mcpSrc.indexOf("'story_open_panel'");
    expect(openPanelIdx).toBeGreaterThan(-1);
    const openPanelSlice = mcpSrc.slice(openPanelIdx, openPanelIdx + 1200);
    expect(openPanelSlice).toContain('void ensureHeavySubsystems()');
    expect(openPanelSlice).not.toContain('await ensureHeavySubsystems()');
    expect(mcpSrc).toContain('cachedAppHtml.mtimeMs === st.mtimeMs &&');
  });
});
