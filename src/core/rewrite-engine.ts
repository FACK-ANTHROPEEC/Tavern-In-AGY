export interface RewriteScopeTag {
  id: string;
  startTag: string;
  endTag: string;
  label?: string;
  enabled: boolean;
  groupId?: string;
  builtinKey?: string;
  builtin?: boolean;
}

export interface RewriteSubRule {
  enabled?: boolean;
  mode?: 'text' | 'simple' | 'regex' | string;
  rewriteMode?: 'program' | 'ai' | string;
  remark?: string;
  targets?: string[];
  replacements?: string[];
  aiPromptTemplate?: string;
}

export interface RewriteRuleGroup {
  name: string;
  enabled?: boolean;
  subRules?: RewriteSubRule[];
}

export interface RewritePresetData {
  rules?: RewriteRuleGroup[];
  scopeTagMode?: 'protect' | 'only' | string;
  scopeTags?: RewriteScopeTag[];
  [key: string]: unknown;
}

export interface RewriteDocument {
  activePreset?: string;
  defaultPreset?: string;
  presets?: Record<string, RewritePresetData | RewriteRuleGroup[]>;
  rules?: RewriteRuleGroup[];
  scopeTagMode?: 'protect' | 'only' | string;
  scopeTags?: RewriteScopeTag[];
  skipUserMessages?: boolean;
  [key: string]: unknown;
}

interface TextTargetEntry {
  target: string;
  replacements: string[];
  pattern: string;
}

interface CompiledProcessor {
  kind: 'text' | 'simple' | 'regex';
  regex: RegExp;
  replacements?: string[];
  replacerMap?: Record<string, string[]>;
  targetEntries?: TextTargetEntry[];
}

export interface CompiledRewritePlan {
  presetName: string;
  processors: CompiledProcessor[];
  scopeTagMode: 'protect' | 'only';
  scopeTags: RewriteScopeTag[];
  ruleGroupCount: number;
  subRuleCount: number;
  textTargetCount: number;
  simpleCount: number;
  regexCount: number;
}

const SIMPLE_WILDCARD_STOP_CHARS = ',，。.!?！？；;\n';
const REGEX_LITERAL_ALLOWED_FLAGS = new Set(['d', 'g', 'i', 'm', 's', 'u', 'v', 'y']);
const DEFAULT_PROTECTED_TAGS: RewriteScopeTag[] = [
  { id: 'builtin-update-var', startTag: '<UpdateVariable>', endTag: '</UpdateVariable>', label: 'MVU变量', enabled: true, builtin: true },
  { id: 'builtin-think', startTag: '<think>', endTag: '</think>', label: 'COT思维链', enabled: true, builtin: true },
  { id: 'builtin-thinking', startTag: '<thinking>', endTag: '</thinking>', label: 'COT思维链', enabled: true, builtin: true },
];

function escapeRegExpLiteral(value: string): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSimpleWildcardPattern(): string {
  const escapedStops = SIMPLE_WILDCARD_STOP_CHARS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `[^${escapedStops}]{0,15}?`;
}

export function buildSimpleTargetPattern(target: string): string {
  return String(target ?? '')
    .replace(/[.+^$()[\]\\]/g, '\\$&')
    .replace(/\{([^}]+)\}/g, (match, group: string) => {
      const alternatives = group
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      return alternatives.length > 0 ? `(?:${alternatives.join('|')})` : match;
    })
    .replace(/\*/g, buildSimpleWildcardPattern());
}

function findLastUnescapedSlash(text: string): number {
  for (let i = text.length - 1; i > 0; i--) {
    if (text[i] !== '/') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 0) return i;
  }
  return -1;
}

function compileRegexTarget(target: string): RegExp | null {
  const source = String(target ?? '').trim();
  if (!source) return null;
  let pattern = source;
  let flags = 'gmu';
  if (source.startsWith('/')) {
    const lastSlash = findLastUnescapedSlash(source);
    if (lastSlash <= 0) return null;
    pattern = source.slice(1, lastSlash);
    const rawFlags = source.slice(lastSlash + 1);
    let normalized = '';
    const seen = new Set<string>();
    for (const ch of rawFlags) {
      if (!REGEX_LITERAL_ALLOWED_FLAGS.has(ch) || seen.has(ch)) return null;
      seen.add(ch);
      normalized += ch;
    }
    if (!seen.has('g')) normalized += 'g';
    flags = normalized;
  }
  try {
    const regex = new RegExp(pattern, flags);
    if (regex.test('')) return null;
    regex.lastIndex = 0;
    return regex;
  } catch {
    return null;
  }
}

export function listRewritePresetNames(doc: RewriteDocument | null | undefined): string[] {
  if (!doc || typeof doc !== 'object') return [];
  if (!doc.presets || typeof doc.presets !== 'object' || Array.isArray(doc.presets)) return [];
  return Object.keys(doc.presets);
}

export function resolveRewriteRulesForPreset(
  doc: RewriteDocument | null | undefined,
  presetOverride?: string,
): { presetName: string; rules: RewriteRuleGroup[]; scopeTagMode: 'protect' | 'only'; scopeTags: RewriteScopeTag[] } {
  if (!doc || typeof doc !== 'object') {
    return { presetName: '', rules: [], scopeTagMode: 'protect', scopeTags: DEFAULT_PROTECTED_TAGS };
  }
  const presetName = (presetOverride?.trim() || doc.activePreset?.trim() || doc.defaultPreset?.trim() || '');
  const presetEntry = presetName && doc.presets && typeof doc.presets === 'object'
    ? doc.presets[presetName]
    : undefined;
  let rules: RewriteRuleGroup[] = [];
  let scopeTagModeRaw = doc.scopeTagMode;
  let scopeTagsRaw = doc.scopeTags;
  if (Array.isArray(presetEntry)) {
    rules = presetEntry;
  } else if (presetEntry && typeof presetEntry === 'object') {
    if (Array.isArray(presetEntry.rules)) rules = presetEntry.rules;
    if (presetEntry.scopeTagMode) scopeTagModeRaw = presetEntry.scopeTagMode;
    if (Array.isArray(presetEntry.scopeTags) && presetEntry.scopeTags.length > 0) scopeTagsRaw = presetEntry.scopeTags;
  }
  if (rules.length === 0 && Array.isArray(doc.rules)) {
    rules = doc.rules;
  }
  const scopeTagMode: 'protect' | 'only' = scopeTagModeRaw === 'only' ? 'only' : 'protect';
  const scopeTags = Array.isArray(scopeTagsRaw) && scopeTagsRaw.length > 0
    ? scopeTagsRaw.filter((t): t is RewriteScopeTag => Boolean(t && typeof t === 'object' && t.startTag && t.endTag))
    : DEFAULT_PROTECTED_TAGS;
  return { presetName, rules, scopeTagMode, scopeTags };
}

export function compileRewritePlan(
  doc: RewriteDocument | null | undefined,
  opts?: { presetName?: string; includeAiFallback?: boolean },
): CompiledRewritePlan {
  const { presetName, rules, scopeTagMode, scopeTags } = resolveRewriteRulesForPreset(doc, opts?.presetName);
  const textTargets: string[] = [];
  const wordToReplacements: Record<string, string[]> = Object.create(null);
  const processors: CompiledProcessor[] = [];
  let ruleGroupCount = 0;
  let subRuleCount = 0;
  let simpleCount = 0;
  let regexCount = 0;

  for (const group of rules) {
    if (!group || typeof group !== 'object' || group.enabled === false) continue;
    ruleGroupCount += 1;
    const subRules = Array.isArray(group.subRules) ? group.subRules : [];
    for (const sub of subRules) {
      if (!sub || typeof sub !== 'object' || sub.enabled === false) continue;
      const rewriteMode = sub.rewriteMode === 'ai' ? 'ai' : 'program';
      if (rewriteMode !== 'program' && !opts?.includeAiFallback) continue;
      subRuleCount += 1;

      const mode = sub.mode || 'text';
      const targets = Array.isArray(sub.targets) ? sub.targets.filter((t): t is string => typeof t === 'string' && t.length > 0) : [];
      const replacements = Array.isArray(sub.replacements) ? sub.replacements.map((r) => String(r ?? '')) : [];

      if (mode === 'text') {
        for (const t of targets) {
          textTargets.push(t);
          wordToReplacements[t] = replacements;
        }
      } else if (mode === 'simple') {
        for (const t of targets) {
          try {
            const pattern = buildSimpleTargetPattern(t);
            const testRe = new RegExp(pattern, 'gmu');
            if (testRe.test('')) continue;
            processors.push({ kind: 'simple', regex: new RegExp(pattern, 'gmu'), replacements });
            simpleCount += 1;
          } catch {
            // skip invalid pattern
          }
        }
      } else if (mode === 'regex') {
        for (const t of targets) {
          const compiled = compileRegexTarget(t);
          if (!compiled) continue;
          processors.push({ kind: 'regex', regex: compiled, replacements });
          regexCount += 1;
        }
      }
    }
  }

  if (textTargets.length > 0) {
    const uniqueSorted = [...new Set(textTargets)].sort((a, b) => b.length - a.length);
    const targetEntries: TextTargetEntry[] = uniqueSorted.map((target) => ({
      target,
      replacements: wordToReplacements[target] ?? [],
      pattern: escapeRegExpLiteral(target),
    }));
    const textRegex = new RegExp(`(${targetEntries.map((e) => e.pattern).join('|')})`, 'gmu');
    processors.unshift({
      kind: 'text',
      regex: textRegex,
      replacerMap: wordToReplacements,
      targetEntries,
    });
  }

  return {
    presetName,
    processors,
    scopeTagMode,
    scopeTags,
    ruleGroupCount,
    subRuleCount,
    textTargetCount: textTargets.length,
    simpleCount,
    regexCount,
  };
}

interface Range {
  start: number;
  end: number;
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Range[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = out[out.length - 1];
    if (cur.start <= prev.end) {
      if (cur.end > prev.end) prev.end = cur.end;
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

function collectTagRanges(text: string, tags: RewriteScopeTag[]): Range[] {
  const ranges: Range[] = [];
  for (const tag of tags) {
    if (!tag.enabled || !tag.startTag || !tag.endTag) continue;
    const startLiteral = tag.startTag;
    const endLiteral = tag.endTag;
    const lowerText = text.toLowerCase();
    const lowerStart = startLiteral.toLowerCase();
    const lowerEnd = endLiteral.toLowerCase();
    let cursor = 0;
    while (cursor < text.length) {
      const openIdx = lowerText.indexOf(lowerStart, cursor);
      if (openIdx === -1) break;
      const closeIdx = lowerText.indexOf(lowerEnd, openIdx + lowerStart.length);
      if (closeIdx === -1) {
        ranges.push({ start: openIdx, end: text.length });
        break;
      }
      const end = closeIdx + lowerEnd.length;
      ranges.push({ start: openIdx, end });
      cursor = end;
    }
  }
  return mergeRanges(ranges);
}

function collectPlaceholderRanges(text: string): Range[] {
  const ranges: Range[] = [];
  const literal = '<StatusPlaceHolderImpl/>';
  let idx = text.indexOf(literal);
  while (idx >= 0) {
    ranges.push({ start: idx, end: idx + literal.length });
    idx = text.indexOf(literal, idx + literal.length);
  }
  // Also protect <update>...</update> blocks so MVU commands are never rewritten
  const lower = text.toLowerCase();
  let cur = 0;
  while (cur < text.length) {
    const open = lower.indexOf('<update', cur);
    if (open === -1) break;
    const gt = text.indexOf('>', open);
    if (gt === -1) break;
    const close = lower.indexOf('</update>', gt + 1);
    if (close === -1) break;
    ranges.push({ start: open, end: close + '</update>'.length });
    cur = close + '</update>'.length;
  }
  return mergeRanges(ranges);
}

function pickCandidate(replacements: string[] | undefined, rng: () => number): string {
  if (!Array.isArray(replacements) || replacements.length === 0) return '';
  if (replacements.length === 1) return replacements[0] ?? '';
  const idx = Math.floor(rng() * replacements.length);
  return replacements[Math.max(0, Math.min(replacements.length - 1, idx))] ?? '';
}

function renderRegexReplacementTemplate(template: string, captures: string[]): string {
  let out = '';
  for (let i = 0; i < template.length; i++) {
    const ch = template[i];
    if (ch === '\\') {
      const next = template[i + 1];
      if (next === undefined) { out += '\\'; continue; }
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === '\\') out += '\\';
      else if (next === '$') out += '$';
      else out += `\\${next}`;
      i++;
      continue;
    }
    if (ch === '$') {
      const d1 = template[i + 1];
      if (d1 && /[1-9]/.test(d1)) {
        let digits = d1;
        const d2 = template[i + 2];
        if (d2 && /\d/.test(d2)) digits += d2;
        out += captures[Number(digits) - 1] ?? '';
        i += digits.length;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function applyProcessorsToSegment(
  segment: string,
  processors: CompiledProcessor[],
  rng: () => number,
): { text: string; replacements: number } {
  if (!segment || processors.length === 0) return { text: segment, replacements: 0 };
  let text = segment;
  let replacements = 0;
  for (const proc of processors) {
    proc.regex.lastIndex = 0;
    const protectedInner = collectPlaceholderRanges(text);
    let delta = 0;
    text = text.replace(proc.regex, (match, ...args: unknown[]) => {
      const hasNamed = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
      const offsetArg = args[args.length - (hasNamed ? 3 : 2)];
      const rawOffset = typeof offsetArg === 'number' ? offsetArg : -1;
      if (rawOffset >= 0 && protectedInner.length > 0) {
        const start = rawOffset + delta;
        const end = start + match.length;
        if (protectedInner.some((r) => start < r.end && r.start < end)) return match;
      }
      let nextVal = '';
      if (proc.kind === 'text') {
        nextVal = pickCandidate(proc.replacerMap?.[match], rng);
      } else if (proc.kind === 'simple') {
        nextVal = pickCandidate(proc.replacements, rng);
      } else {
        const trailing = hasNamed ? 3 : 2;
        const captures = args.slice(0, Math.max(0, args.length - trailing)).map((x) => (typeof x === 'string' ? x : ''));
        nextVal = renderRegexReplacementTemplate(pickCandidate(proc.replacements, rng), captures);
      }
      if (nextVal !== match) {
        replacements += 1;
        const d = nextVal.length - match.length;
        if (rawOffset >= 0 && d !== 0 && protectedInner.length > 0) {
          const s = rawOffset + delta;
          const e = s + match.length;
          for (const r of protectedInner) {
            if (r.start >= e) { r.start += d; r.end += d; }
          }
        }
        delta += d;
      }
      return nextVal;
    });
  }
  return { text, replacements };
}

export function applyRewriteText(
  input: string,
  plan: CompiledRewritePlan,
  opts?: { rng?: () => number },
): { text: string; replacements: number } {
  if (!input || plan.processors.length === 0) return { text: input, replacements: 0 };
  const rng = opts?.rng ?? Math.random;
  const tagRanges = collectTagRanges(input, plan.scopeTags);

  if (tagRanges.length === 0) {
    if (plan.scopeTagMode === 'only') return { text: input, replacements: 0 };
    return applyProcessorsToSegment(input, plan.processors, rng);
  }

  let out = '';
  let cursor = 0;
  let totalReplacements = 0;

  if (plan.scopeTagMode === 'only') {
    for (const r of tagRanges) {
      if (r.start > cursor) out += input.slice(cursor, r.start);
      const inner = input.slice(r.start, r.end);
      const res = applyProcessorsToSegment(inner, plan.processors, rng);
      out += res.text;
      totalReplacements += res.replacements;
      cursor = r.end;
    }
    if (cursor < input.length) out += input.slice(cursor);
    return { text: out, replacements: totalReplacements };
  }

  // 'protect' mode: skip tagRanges, rewrite everything outside
  for (const r of tagRanges) {
    if (r.start > cursor) {
      const seg = input.slice(cursor, r.start);
      const res = applyProcessorsToSegment(seg, plan.processors, rng);
      out += res.text;
      totalReplacements += res.replacements;
    }
    out += input.slice(r.start, r.end);
    cursor = r.end;
  }
  if (cursor < input.length) {
    const seg = input.slice(cursor);
    const res = applyProcessorsToSegment(seg, plan.processors, rng);
    out += res.text;
    totalReplacements += res.replacements;
  }
  return { text: out, replacements: totalReplacements };
}

export function summarizeRewriteDocument(doc: RewriteDocument | null | undefined, activePresetOverride?: string) {
  const presets = listRewritePresetNames(doc);
  const plan = compileRewritePlan(doc, { presetName: activePresetOverride });
  return {
    hasDocument: Boolean(doc && (presets.length > 0 || (doc.rules?.length ?? 0) > 0)),
    activePreset: plan.presetName,
    presets,
    scopeTagMode: plan.scopeTagMode,
    scopeTagCount: plan.scopeTags.filter((t) => t.enabled).length,
    ruleGroupCount: plan.ruleGroupCount,
    subRuleCount: plan.subRuleCount,
    processorCount: plan.processors.length,
    textTargetCount: plan.textTargetCount,
    simpleCount: plan.simpleCount,
    regexCount: plan.regexCount,
  };
}
