import { runHookProcess } from './hook-process.js';
import { recordDiagnostic } from './runtime-diagnostics.js';
import { isDirectMain } from './is-direct-main.js';
import { commitStoryTurn } from './commit-turn.js';
import { extractWaveOptions, readLatestAssistantReplyFromTranscript } from './transcript-reader.js';
import { TavernStorage } from '../core/storage.js';

export interface StopHookInput {
  conversationId?: string;
  rootConversationId?: string;
  transcriptPath?: string;
  executionNum?: number;
  terminationReason?: string;
  error?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
}

export interface StopHookOutput {
  decision?: 'continue';
  reason?: string;
}

export async function handleStopHook(
  payload: StopHookInput,
  storage = new TavernStorage(),
): Promise<StopHookOutput> {
  const config = storage.getConfig();
  const commitMode = config.writerCommitMode ?? 'plain_text_stop_hook';
  if (!config.enabled || commitMode !== 'plain_text_stop_hook') {
    return {};
  }

  const convId = payload.conversationId?.trim();
  if (!convId || convId === 'default') {
    return {};
  }

  const session = storage.getSession(convId);
  // Only intercept Director-spawned writer subagents; leave main chats, analyzers, and coding sessions untouched.
  if (!session.isWriterSubagent || session.isAnalyzerSubagent) {
    return {};
  }

  const boundTurnId = session.writerTurnBinding?.turnId ?? session.stopHookTurnId;

  // Second-round stop after the minimal receipt was emitted (or already committed for this turnId): allow stop cleanly.
  if (
    payload.continuationActive ||
    (boundTurnId && session.stopHookCommittedTurnId === boundTurnId) ||
    (!boundTurnId && Boolean(session.stopHookCommittedTurnId))
  ) {
    if (session.stopHookCommittedTurnId) {
      session.stopHookCommittedTurnId = undefined;
      storage.saveSession(session);
    }
    return {};
  }

  if (payload.terminationReason === 'USER_CANCELED' || payload.terminationReason === 'ERROR') {
    if (payload.terminationReason === 'ERROR') {
      recordDiagnostic(storage.rootDir, { source: 'hook', event: 'Stop', level: 'error', reason: 'writer_failed' });
    }
    return {};
  }

  const reply = readLatestAssistantReplyFromTranscript(payload.transcriptPath);
  if (!reply || !reply.content) {
    return {};
  }

  const parsedOptions = extractWaveOptions([reply.content]);
  const committed = await commitStoryTurn(
    {
      turnId: boundTurnId,
      narrative: reply.content,
      thought: reply.thinking,
      options: parsedOptions.length > 0 ? parsedOptions : undefined,
    },
    storage,
  );
  if (!committed.ok) {
    // Either already committed via story_commit_turn or stale turn: allow stop without looping.
    return {};
  }

  session.stopHookCommittedTurnId = boundTurnId ?? committed.turn.turnId;
  storage.saveSession(session);

  const floorReceipt = `✦ 第 #${committed.turn.index} 楼已落笔至侧边栏${committed.analyzerNotice}`;
  return {
    decision: 'continue',
    reason:
      `本轮正文已由本地 Stop 钩子自动落盘至侧边栏（第 #${committed.turn.index} 楼）。` +
      `请严禁调用任何工具，严禁重复任何正文内容，现在只回复下面这一行内容并立刻结束：\n${floorReceipt}`,
  };
}

if (isDirectMain(import.meta.url)) {
  void runHookProcess('Stop', handleStopHook);
}
