import { randomUUID } from 'node:crypto';
import type { SessionRuntime, TavernConfig, WriterCommitMode } from './types.js';
import { captureTurnPersona } from './user-personas.js';

export function beginTurnHandoff(session: SessionRuntime, config: TavernConfig, storyKey: string, input: string): string {
  session.lastUserInputForCommit = input;
  session.lastTurnPersona = captureTurnPersona(config, storyKey);
  // A new turn starts a fresh post-commit background dispatch budget.
  session.analyzerDispatchCount = 0;
  // ...and without a plot plan left over from an earlier input. If this turn's planning fails,
  // the writer must fall back to the user's own input, not to a plan made for another turn.
  session.pendingPlotPlan = undefined;
  return (session.lastIssuedCommitId = randomUUID());
}

export function formatTurnHandoff(turnId: string): string {
  return `[Current Story Turn] Copy the following exact value as the "turnId" argument of story_commit_turn. Do not reuse an older value, and do not retry if the turn is stale. turnId: ${turnId}`;
}

/** Retire planning work for the old turn without interrupting TableDB or archive jobs. */
export function clearPlotHandoff(session: SessionRuntime): void {
  session.pendingPlotPlan = undefined;
  if (session.pendingAnalyzerQueue) {
    const kept = session.pendingAnalyzerQueue.filter(job => job.kind !== 'plot_plan');
    session.pendingAnalyzerQueue = kept.length ? kept : undefined;
  }
  if (session.activeAnalyzerJob?.kind === 'plot_plan') {
    session.activeAnalyzerJob = undefined;
    session.activeAnalyzerJobParts = undefined;
  }
}

export function clearTurnHandoff(session: SessionRuntime): void {
  session.lastUserInputForCommit = undefined;
  session.lastTurnPersona = undefined;
  session.directorOriginConversationId = undefined;
  session.pendingDirectorInput = undefined;
  session.pendingDirectorInputAt = undefined;
  session.pendingDirectorScriptPrompts = undefined;
  session.stagedSidePaneInput = undefined;
  session.stagedSidePaneInputAt = undefined;
  session.stagedSubmissionId = undefined;
  session.activeSubmissionId = undefined;
  session.stagedPaneId = undefined;
  session.stagedCompanionId = undefined;
  session.stagedScriptPrompts = undefined;
  session.stagedScriptPromptsAt = undefined;
  session.lastTurnSource = undefined;
  session.lastTurnImTarget = undefined;
  session.directorTurnState = 'idle';
  session.directorCommittedAt = undefined;
}

// This identifies the parent's invocation, not a secret or a user credential.
export function formatWriterDispatch(turnId: string, mode: WriterCommitMode = 'mcp_tool'): string {
  if (mode === 'plain_text_stop_hook') {
    return `[Tavern RP dispatch: ${turnId}] 开始，请直接以纯文本输出本轮完整剧情正文与所有预设标签，严禁调用任何工具（包括 story_commit_turn），输出完成后本地钩子会自动落盘至侧边栏。`;
  }
  return `[Tavern RP dispatch: ${turnId}] 开始，本轮所有输出内容均通过 story_commit_turn 提交至侧边栏。`;
}
