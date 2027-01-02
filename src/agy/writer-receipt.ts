import { hashText } from '../core/prompt-assembler.js';
import { getActiveStoryKey, StoryLogStore } from '../core/story-log.js';
import { usesMcpOnce } from '../core/story-turn-handoff.js';
import type { TavernStorage } from '../core/storage.js';
import type { TavernConfig } from '../core/types.js';
import { formatLeaseWakeUp } from '../core/writer-lease.js';
import { getBackgroundDispatchBudget, hasActiveAnalyzerJobInFlight } from './analyzer-runner.js';
import type { CommitStoryTurnResult } from './commit-turn.js';
import { completionNote, matchesWriterArgument, writerAction } from './director-instructions.js';
import { skipDirectorWait } from './director-wait.js';
import type { PreInvocationInput } from './hook-pre-invocation.js';
import type { HookOutput } from './hook-session-start.js';
import { readLastUserInputStamp, resolveConversationTranscriptPath } from './transcript-reader.js';

// Follow the lease, never a conversation id or floor supplied only by a model.
// No receipt path rewrites the shared session: the commit and background queue own it.
function verifiedTurn(storage: TavernStorage, config: TavernConfig) {
  const shared = storage.getSession('default');
  const lease = shared.writerLease;
  const root = lease?.rootConversationId;
  const turn = shared.lastIssuedCommitId;
  if (!turn || !lease || !root || root === lease.conversationId || root === 'default' ||
      shared.directorTurnState !== 'committed' || shared.activeRpConversationId !== root ||
      lease.storyKey !== getActiveStoryKey(config) || shared.turnCount !== lease.servedFloor ||
      shared.stagedSidePaneInput) return;

  const parent = storage.getSession(root);
  if (!parent.rpModeActive || !parent.lastDispatchedUserStep || parent.mcpOnceTurnId !== turn) return;
  const child = storage.getSession(lease.conversationId);
  const binding = child.writerTurnBinding;
  if (!child.isWriterSubagent || child.isAnalyzerSubagent || !binding?.mcpSubmitted ||
      binding.turnId !== turn || binding.rootConversationId !== root ||
      (binding.requiresDelta && shared.lastDeltaPullTurnId !== turn)) return;
  return { parent, child, binding, lease };
}

/** Arm the writer's next hook only after the normal save and analyzer scheduling succeeded. */
export function rememberWriterReceipt(
  storage: TavernStorage,
  caller: { conversationId?: string | null; turnId?: string | null },
  committed: Extract<CommitStoryTurnResult, { ok: true }>,
): boolean {
  try {
    const config = storage.getConfig();
    if (!usesMcpOnce(config) || !committed.storyRevision || !committed.turn.narrative.trim()) return false;
    const active = verifiedTurn(storage, config);
    if (!active || active.binding.receipt || active.binding.turnId !== caller.turnId ||
        active.child.conversationId !== caller.conversationId || active.lease.servedFloor !== committed.turn.index) return false;
    active.binding.receipt = {
      floor: committed.turn.index, savedId: committed.turn.turnId,
      revision: committed.storyRevision, notice: committed.analyzerNotice,
    };
    storage.saveSession(active.child);
    return true;
  } catch {
    // The floor is already on disk. Fall back to a normal MCP reply, never request a second write.
    return false;
  }
}

export function handleWriterReceipt(
  storage: TavernStorage, config: TavernConfig, input: PreInvocationInput,
): HookOutput | undefined {
  if (!usesMcpOnce(config) || !input.conversationId || !input.rootConversationId ||
      input.lastUserInput?.trimStart().startsWith('/')) return;
  try {
    const active = verifiedTurn(storage, config);
    if (!active) return;
    const { parent, child, binding, lease } = active;
    const receipt = binding.receipt;
    if (input.rootConversationId !== parent.conversationId) return;
    const fromChild = input.conversationId === child.conversationId;
    if (fromChild ? receipt?.stopped : input.conversationId !== parent.conversationId) return;
    // A host may update the hook payload before flushing the next USER_INPUT to disk.
    const incoming = input.lastUserInput?.trim();
    if (incoming && hashText(incoming) !== parent.lastUserInputHash) {
      if (!fromChild) return;
      // 写手也可能在保存后收到新指令。只接受本轮的派发或复用消息。
      const { args } = writerAction(config, binding.turnId, binding.requiresDelta ? child.conversationId : undefined);
      if (!matchesWriterArgument(incoming, binding.requiresDelta ? args.Message : args.Prompt) &&
          !(binding.requiresDelta && matchesWriterArgument(incoming, formatLeaseWakeUp('writer', binding.turnId)))) return;
    }
    const path = fromChild ? resolveConversationTranscriptPath(parent.conversationId) : input.transcriptPath;
    if (readLastUserInputStamp(path) !== parent.lastDispatchedUserStep) return;

    // The parent can wake before the writer's post-tool hook. Keep committed
    // intact until that hook verifies the save, including on an incomplete receipt.
    if (!receipt || receipt.floor !== lease.servedFloor) return fromChild ? undefined : {};
    const log = new StoryLogStore(storage.rootDir);
    if (log.getFileRevision(lease.storyKey)?.revision !== receipt.revision ||
        !log.checkLatestSnapshot(lease.storyKey, receipt.savedId)) return fromChild ? undefined : {};
    if (fromChild) {
      receipt.stopped = true;
      storage.saveSession(child);
      return { terminationBehavior: 'terminate' };
    }
    if (!receipt.stopped) {
      return skipDirectorWait(storage, config, input, { writer: child.conversationId, turn: binding.turnId }) ?? {};
    }

    // Desktop 2.43.1 can publish idle only AFTER this hook. Always let the
    // director consume that wake with the receipt, even on an unchanged transcript.
    parent.mcpOnceTurnId = undefined;
    parent.pendingWriterWait = undefined;
    storage.saveSession(parent);
    // 提交到主窗收到回执之间，任务可能被取消或已由另一名分析员接手。
    const budget = receipt.notice ? getBackgroundDispatchBudget(storage) : undefined;
    const notice = budget?.queued && !budget.exhausted && !hasActiveAnalyzerJobInFlight(storage) ? receipt.notice : '';
    const message = completionNote(receipt.floor, notice);
    return { injectSteps: [{ systemMessage: { systemMessage: message } }] };
  } catch {
    // Unreadable state or an unfamiliar host must not stop an invocation.
    return;
  }
}
