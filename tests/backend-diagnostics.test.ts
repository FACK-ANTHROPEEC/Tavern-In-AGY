import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { getBackendBundleOptions } from '../scripts/build-release.mjs';
import { recordDiagnostic, readDiagnostics } from '../src/agy/runtime-diagnostics.js';
import { TavernStorage } from '../src/core/storage.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-diagnostics-'));
  vi.stubEnv('TAVERN_DATA_DIR', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('bounds the disk history, ignores corrupt entries and revalidates old files', () => {
  const folder = path.join(dir, 'logs', 'runtime');
  expect(readDiagnostics(dir)).toEqual([]);
  expect(fs.existsSync(folder)).toBe(false);
  for (let i = 0; i < 206; i++) {
    recordDiagnostic(dir, { source: 'hook', event: 'SessionStart', count: i });
  }
  const files = fs.readdirSync(folder).sort();
  expect(files).toHaveLength(200);
  expect(readDiagnostics(dir).map(x => x.count)).toEqual(Array.from({ length: 200 }, (_, i) => i + 6));
  const first = path.join(folder, files[0]);
  fs.writeFileSync(first, JSON.stringify({ ...JSON.parse(fs.readFileSync(first, 'utf8')), apiKey: 'PRIVATE' }));
  fs.writeFileSync(path.join(folder, files[1]), '{broken');
  fs.writeFileSync(path.join(folder, files[2]), ' '.repeat(2049));
  const entries = readDiagnostics(dir);
  expect(entries).toHaveLength(198);
  expect(JSON.stringify(entries)).not.toContain('PRIVATE');
});

it('does not fail the host when the log directory cannot be created', () => {
  fs.writeFileSync(path.join(dir, 'logs'), 'existing');
  expect(() => recordDiagnostic(dir, { source: 'hook', event: 'Stop' })).not.toThrow();
  expect(readDiagnostics(dir)).toEqual([]);
  expect(fs.readFileSync(path.join(dir, 'logs'), 'utf8')).toBe('existing');
});

it('records rejected actions and proxy responses without copying user-controlled fields', async () => {
  vi.resetModules();
  const { server } = await import('../src/agy/mcp-server.js');
  const client = new Client({ name: 'runtime-test', version: '1' });
  const [host, panel] = InMemoryTransport.createLinkedPair();
  const request = (action: string, params = {}) => client.callTool({ name: 'story_app_call', arguments: { action, params } });
  try {
    await server.connect(host);
    await client.connect(panel);
    const action = 'story_app_get_runtime_diagnostics';
    expect((await client.listTools()).tools.some(t => t.name === action)).toBe(false);
    expect((await request('story_app_PRIVATE')).isError).toBe(true);
    expect((await request('story_app_bootstrap', { knownStoryRevision: { PRIVATE: true } })).isError).toBe(true);
    expect((await request('story_app_import_helper_script', { filename: 'PRIVATE' })).isError).toBe(true);
    expect((await request('story_app_stage_director_input', { text: 'PRIVATE', writerInput: 'PRIVATE' })).isError).toBe(true);
    const denied = await request('story_app_proxy_chat_api', { mode: 'generate', apiKey: 'PRIVATE', url: 'https://PRIVATE.invalid' });
    expect(denied.structuredContent).toMatchObject({ status: 403 });
    const report = (await request(action)).structuredContent;
    expect(report).toMatchObject({ entries: [
      { source: 'mcp', reason: 'unknown_action' },
      { action: 'story_app_bootstrap', reason: 'validation' },
      { action: 'story_app_import_helper_script', reason: 'handler' },
      { action: 'story_app_stage_director_input', reason: 'error_result' },
      { source: 'proxy', event: 'request.failed', status: 403 },
    ] });
    expect((await request(action)).structuredContent).toEqual(report);
    const folder = path.join(dir, 'logs', 'runtime');
    const log = fs.readdirSync(folder).map(f => fs.readFileSync(path.join(folder, f), 'utf8')).join('');
    expect(log + JSON.stringify(report)).not.toMatch(/PRIVATE|tavern-diagnostics-|https:|apiKey|writerInput/);
  } finally {
    await client.close();
    await server.close();
  }
}, 30_000);

it('keeps the CLI hook protocol intact while independent processes share diagnostic records', async () => {
  const outdir = path.join(dir, 'dist');
  const hooks = ['hook-stop', 'hook-session-start', 'hook-pre-invocation', 'hook-pre-tool-use'];
  const { build } = await import('esbuild');
  await build({
    ...getBackendBundleOptions(process.cwd()), outdir, entryNames: '[name]',
    entryPoints: hooks.map(name => path.resolve('src/agy', name + '.ts')), logLevel: 'error',
  });
  fs.writeFileSync(path.join(outdir, 'package.json'), '{"type":"module"}');
  const run = (name: string, input: string) => new Promise<string>((resolve, reject) => {
    const proc = execFile(process.execPath, [path.join(outdir, name + '.js')], {
      cwd: dir, windowsHide: true, timeout: 20_000,
      env: { ...process.env, TAVERN_DATA_DIR: dir, USERPROFILE: dir, HOME: dir },
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
    proc.stdin!.end(input);
  });
  const values = await Promise.all(hooks.map(hook => run(hook, 'PRIVATE malformed input')));
  expect(values.map(s => JSON.parse(s))).toEqual([{}, {}, {}, { decision: 'allow' }]);
  const failures = readDiagnostics(dir);
  expect(failures.map(e => e.event).sort()).toEqual(['PreInvocation', 'PreToolUse', 'SessionStart', 'Stop']);
  expect(failures.every(e => e.source === 'hook' && e.errorType === 'SyntaxError')).toBe(true);
  expect(JSON.stringify(failures)).not.toContain('PRIVATE');
  const storage = new TavernStorage(dir);
  const session = storage.getSession('writer');
  session.writerTurnBinding = { turnId: 'ended', rootConversationId: 'root' };
  storage.saveSession(session);
  const response = await run('hook-pre-tool-use', JSON.stringify({
    conversationId: 'writer', rootConversationId: 'root',
    toolCall: { name: 'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn', args: { narrative: 'PRIVATE' } },
  }));
  expect(JSON.parse(response).decision).toBe('deny');
  expect(readDiagnostics(dir).at(-1)).toMatchObject({ event: 'PreToolUse', level: 'warn', reason: 'deny' });
  expect(JSON.stringify(readDiagnostics(dir))).not.toContain('PRIVATE');
}, 60_000);
