import { isDirectMain } from './is-direct-main.js';
import { TavernStorage } from '../core/storage.js';
import { resolveStoryKey } from '../core/story-log.js';
import { readTurnPersona } from '../core/user-personas.js';

interface PreToolUseInput {
  conversationId?: string;
  rootConversationId?: string;
  toolCall?: { name?: string; args?: unknown };
}

type Result = { decision: 'allow' | 'deny'; overwrite?: Record<string, unknown>; reason?: string };

const ALLOW: Result = { decision: 'allow' };

/** The host may hand tool arguments over as JSON-encoded strings (e.g. `"\"story_commit_turn\""`). */
function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[' && t[0] !== '"')) return value;
  try {
    return JSON.parse(t);
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  const v = parseMaybeJson(value);
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? v as Record<string, unknown> : undefined;
}

function asText(value: unknown): string {
  const v = parseMaybeJson(value);
  return typeof v === 'string' ? v.trim() : '';
}

export function handlePreToolUse(payload: PreToolUseInput, storage = new TavernStorage()): Result {
  const { toolCall, conversationId, rootConversationId } = payload;
  if (!toolCall || !conversationId || !rootConversationId || conversationId === rootConversationId) return ALLOW;
  const args = asRecord(toolCall.args);
  if (!args) return ALLOW;

  const eager = toolCall.name === 'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn';
  const lazy = toolCall.name === 'call_mcp_tool' &&
    asText(args.ServerName) === 'tavern-in-agy_tavern-in-agy' && asText(args.ToolName) === 'story_commit_turn';
  if (!eager && !lazy) return ALLOW;
  const target = eager ? args : asRecord(args.Arguments);
  if (!target) return ALLOW;

  // Never mint an ID from the active turn. Look up this specific child, bound once at spawn.
  // A leased writer is re-bound to the current turn by the director hook before it is woken up.
  const binding = storage.getSession(conversationId).writerTurnBinding;
  if (!binding || binding.rootConversationId !== rootConversationId) return ALLOW;
  const config = storage.getConfig();
  const shared = storage.getSession('default');
  const storyKey = resolveStoryKey(config.activeCardId || 'default', config.activeChatSlots?.[config.activeCardId ?? '']);
  const requestedTurnId = asText(target.turnId);
  if (!config.enabled || binding.turnId !== shared.lastIssuedCommitId || !readTurnPersona(shared, storyKey) ||
      (requestedTurnId && requestedTurnId !== binding.turnId)) {
    return { decision: 'deny', reason: 'This writer belongs to a story turn that has ended. Do not retry this reply.' };
  }
  // A reused writer carries the story context of the turns it already served, so it must load this
  // turn's delta before it writes. Without it the prose would ignore the new user input.
  if (binding.requiresDelta && shared.lastDeltaPullTurnId !== binding.turnId) {
    return {
      decision: 'deny',
      reason: 'Call story_get_state with {"pullTurnContext": true} to load this turn\'s delta (user input, plot guidance, world info, state) before you write.',
    };
  }
  if (requestedTurnId === binding.turnId) return ALLOW;
  // AGY overwrite uses a shallow merge, so pass through all contents of the lazy Arguments object.
  return {
    decision: 'allow',
    overwrite: eager ? { turnId: binding.turnId } : { Arguments: { ...target, turnId: binding.turnId } },
  };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  process.stdout.write(JSON.stringify(handlePreToolUse(raw ? JSON.parse(raw) : {})));
}

if (isDirectMain(import.meta.url)) {
  // The MCP server still rejects missing/stale turn IDs if an old host or a failing hook doesn't add one.
  main().catch(() => process.stdout.write(JSON.stringify(ALLOW)));
}
