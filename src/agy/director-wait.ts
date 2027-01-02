import { hashText } from '../core/prompt-assembler.js';
import type { TavernStorage } from '../core/storage.js';
import { getActiveStoryKey } from '../core/story-log.js';
import { usesMcpOnce } from '../core/story-turn-handoff.js';
import type { TavernConfig } from '../core/types.js';
import { matchesWriterArgument, writerAction } from './director-instructions.js';
import type { PreInvocationInput } from './hook-pre-invocation.js';
import type { HookOutput } from './hook-session-start.js';
import { readTailLines } from './transcript-reader.js';

const systemPrefix = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n';
const hookPrefix = systemPrefix + 'The following system message was injected by a PreInvocation hook:\n';

// The sidebar dispatches a signal, not the staged story text. Match the actual
// dispatch even when the next hook has no lastUserInput. Only the desktop's
// time-only metadata may follow the user request.
function matchesUser(content: unknown, input: string, hash: string): boolean {
  if (typeof content !== 'string') return false;
  const text = content.trim().replace(/\r\n/g, '\n');
  const wrapped = /^<USER_REQUEST>\n([\s\S]+)\n<\/USER_REQUEST>(?:\n<ADDITIONAL_METADATA>\nThe current local time is: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)\.\n<\/ADDITIONAL_METADATA>)?$/.exec(text);
  const request = wrapped ? wrapped[1].trim() : text;
  if (!request || (input && input.replace(/\r\n/g, '\n') !== request)) return false;
  return hashText(request) === hash || hashText(request.replace(/\n/g, '\r\n')) === hash;
}

function matchesRouter(content: unknown, message: string): boolean {
  if (typeof content !== 'string') return false;
  const text = content.trim().replace(/\r\n/g, '\n');
  return text === message || text === hookPrefix + message + '\n</SYSTEM_MESSAGE>';
}

// A server restart can add this one system row between the hook and tool call.
// Never discard an arbitrary intervening message, even one from the system.
function restartNotice(row: Record<string, unknown>): boolean {
  if (row.type !== 'SYSTEM_MESSAGE' || row.source !== 'SYSTEM' || typeof row.content !== 'string') return false;
  const normalized = row.content.replace(/\r\n/g, '\n')
    .replace(/timestamp=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z /, 'timestamp=UTC ');
  return normalized === systemPrefix + '[Message] timestamp=UTC sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] ' +
    'All your subagents and background tasks have been stopped due to server restart. ' +
    'If you want a subagent to continue working, it needs to be revived by sending it a new message. ' +
    'If resuming work, please check on status and restart as needed.\n</SYSTEM_MESSAGE>';
}

function resultBody(row: Record<string, unknown>): string | undefined {
  if (row.type !== 'GENERIC' || row.source !== 'MODEL' || typeof row.content !== 'string') return;
  return row.content.replace(/\r\n/g, '\n').replace(/^Created At: [^\n]+\nCompleted At: [^\n]+\n/, '').trim();
}

function retiredWriter(call: Record<string, unknown>, result: Record<string, unknown>, expected: string): boolean {
  if (call.name !== 'manage_subagents' || !call.args || typeof call.args !== 'object') return false;
  const args = call.args as Record<string, unknown>;
  if (Object.keys(args).length !== 2 || !matchesWriterArgument(args.Action, 'kill')) return false;
  const ids = typeof args.ConversationIds === 'string' ? JSON.parse(args.ConversationIds) : args.ConversationIds;
  return Array.isArray(ids) && ids.length === 1 && ids[0] === expected &&
    resultBody(result) === 'Successfully killed 1 subagent(s) and their descendants.\nKilled roles: Story Turn Writer';
}

// invocationNum can still be 1 after an asynchronous tool. Require the complete
// adjacent user → router → plan → result(s) chain instead.
function confirmedChild(path: string, stamp: string, action: ReturnType<typeof writerAction>, input: string, hash: string) {
  const tail = readTailLines(path, 64 * 1024).lines;
  const count = action.retire ? 2 : 1;
  const size = 3 + count;
  const rows = tail.slice(-size).map(line => JSON.parse(line));
  if (rows.length !== size) return;
  if (rows[0]?.type === 'SYSTEM_MESSAGE' && tail.length > size && restartNotice(rows[1])) {
    rows.unshift(JSON.parse(tail[tail.length - size - 1]));
  }
  const planIndex = rows.length - count - 1;
  if (rows.some((row, i) => row?.status !== 'DONE' || row.error || row.isError || row.is_error || !Number.isSafeInteger(row.step_index) ||
      (i > 0 && row.step_index !== rows[i - 1].step_index + 1) || (i !== planIndex && row.tool_calls))) return;
  const [user, router] = rows;
  const plan = rows[planIndex];
  if (user.type !== 'USER_INPUT' || user.source !== 'USER_EXPLICIT' ||
      `${user.step_index}|${user.created_at}` !== stamp || !matchesUser(user.content, input, hash) ||
      router.type !== 'SYSTEM_MESSAGE' || router.source !== 'SYSTEM_SDK' || !matchesRouter(router.content, action.message) ||
      plan.type !== 'PLANNER_RESPONSE' || plan.source !== 'MODEL' ||
      !Array.isArray(plan.tool_calls) || plan.tool_calls.length !== count) return;
  for (const call of plan.tool_calls) {
    if (!call || call.error || call.isError || call.is_error) return;
  }
  // Only the exact retirement requested by this window can precede creation.
  if (action.retire && !retiredWriter(plan.tool_calls[0], rows[planIndex + 1], action.retire)) return;
  const { name, args } = plan.tool_calls[count - 1];
  if (name !== action.name || !args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).length !== Object.keys(action.args).length) return;
  for (const [key, value] of Object.entries(action.args)) {
    if (!matchesWriterArgument(args[key], value)) return;
  }
  const body = resultBody(rows[rows.length - 1]);
  if (!body) return;
  const recipient = action.args.Recipient;
  if (recipient) return body === `Message sent to "${recipient}".` ? recipient : undefined;
  const created = /^Created the following subagent:\n(\{[\s\S]+\})\nThe subagent will send you a message when it has completed its task or requires guidance\. There is no need to poll for its response\.$/.exec(body);
  if (!created) return;
  const id = JSON.parse(created[1]).conversationId;
  if (typeof id === 'string' && id !== action.retire && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return id;
}

export function skipDirectorWait(
  storage: TavernStorage, config: TavernConfig, payload: PreInvocationInput,
  saved?: { writer: string; turn: string },
): HookOutput | undefined {
  const root = payload.conversationId;
  const input = payload.lastUserInput?.trim() ?? '';
  if (!usesMcpOnce(config) || !root || root === 'default' || root !== payload.rootConversationId ||
      !payload.transcriptPath || input.startsWith('/')) return;
  try {
    const parent = storage.getSession(root);
    const wait = parent.pendingWriterWait, turn = parent.mcpOnceTurnId;
    if (!parent.rpModeActive || !wait || !turn || !parent.lastDispatchedUserStep) return;
    const action = writerAction(config, turn, wait.recipient, wait.retire);
    const child = confirmedChild(payload.transcriptPath, parent.lastDispatchedUserStep, action, input, parent.lastUserInputHash);
    if (!child || child === root) return;

    // SessionStart and commit can race with this hook. Read shared state last,
    // consume only the parent's one-shot flag and never write the shared session.
    const shared = storage.getSession('default'), lease = shared.writerLease;
    if (shared.lastIssuedCommitId !== turn || shared.activeRpConversationId !== root ||
        getActiveStoryKey(config) !== wait.storyKey || shared.activeAnalyzerJob || shared.pendingAnalyzerQueue?.length ||
        (lease && (lease.conversationId !== child || lease.rootConversationId !== root || lease.storyKey !== wait.storyKey))) return;
    if (saved) {
      // commitStoryTurn clears the origin and reuse markers. Recheck the
      // verified writer instead, since its own stop may race this callback.
      const binding = storage.getSession(saved.writer).writerTurnBinding;
      if (shared.directorTurnState !== 'committed' || !lease || shared.stagedSubmissionId ||
          saved.writer !== child || saved.turn !== turn || binding?.turnId !== turn ||
          binding.rootConversationId !== root || !binding.receipt || binding.receipt.stopped) return;
    } else if (shared.directorTurnState !== 'dispatched' || shared.directorOriginConversationId !== root ||
        (wait.recipient && lease?.pendingReuseTurnId !== turn)) return;
    // A new writer may not have consumed the side-pane input yet.
    if (shared.stagedSidePaneInput && (!shared.activeSubmissionId ||
        shared.stagedSubmissionId !== shared.activeSubmissionId ||
        shared.stagedSidePaneInputAt !== parent.lastDispatchedStagedAt ||
        shared.stagedSidePaneInput !== shared.lastUserInputForCommit)) return;
    parent.pendingWriterWait = undefined;
    storage.saveSession(parent);
    return { terminationBehavior: 'terminate' };
  } catch {
    // Missing or unfamiliar host records keep the ordinary model call.
    return;
  }
}
