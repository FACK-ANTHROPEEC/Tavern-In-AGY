import fs from 'node:fs';
import path from 'node:path';

export interface RuntimeDiagnosticEntry {
  ts: string;
  category: string;
  message: string;
  detail?: Record<string, unknown>;
}

export const MAX_DIAGNOSTIC_ENTRIES = 200;
const MAX_LINE_CHARS = 16_384;

export function diagnosticLogPath(dataDir: string): string {
  return path.join(dataDir, 'logs', 'runtime-diag.jsonl');
}

/**
 * Append a bounded JSONL diagnostic record under `<dataDir>/logs/runtime-diag.jsonl`.
 * Retains only the most recent `MAX_DIAGNOSTIC_ENTRIES` lines so disk usage stays tiny.
 */
export function appendRuntimeDiagnostic(
  dataDir: string,
  entry: Omit<RuntimeDiagnosticEntry, 'ts'> & { ts?: string },
): { ok: boolean; logFile: string } {
  const logFile = diagnosticLogPath(dataDir);
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const record: RuntimeDiagnosticEntry = {
      ts: entry.ts ?? new Date().toISOString(),
      category: entry.category,
      message: entry.message,
      ...(entry.detail ? { detail: entry.detail } : {}),
    };
    const serialized = JSON.stringify(record);
    const line = serialized.length <= MAX_LINE_CHARS
      ? serialized
      : JSON.stringify({
        ts: record.ts,
        category: record.category,
        message: record.message.slice(0, 1000),
        detail: { truncated: true, originalLength: serialized.length },
      });
    fs.appendFileSync(logFile, line + '\n', 'utf8');
    const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
    if (lines.length > MAX_DIAGNOSTIC_ENTRIES) {
      fs.writeFileSync(logFile, lines.slice(-MAX_DIAGNOSTIC_ENTRIES).join('\n') + '\n', 'utf8');
    }
    return { ok: true, logFile };
  } catch {
    return { ok: false, logFile };
  }
}

export function readRuntimeDiagnostics(dataDir: string, limit = 50): RuntimeDiagnosticEntry[] {
  const logFile = diagnosticLogPath(dataDir);
  try {
    if (!fs.existsSync(logFile)) return [];
    const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
    const clamped = Math.max(1, Math.min(MAX_DIAGNOSTIC_ENTRIES, Math.floor(limit)));
    const parsed: RuntimeDiagnosticEntry[] = [];
    for (const line of lines.slice(-clamped)) {
      try {
        const obj = JSON.parse(line) as RuntimeDiagnosticEntry;
        if (obj && typeof obj.message === 'string') parsed.push(obj);
      } catch {
        // skip malformed lines
      }
    }
    return parsed;
  } catch {
    return [];
  }
}
