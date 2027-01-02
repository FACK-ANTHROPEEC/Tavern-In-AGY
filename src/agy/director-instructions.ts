import { formatWriterDispatch } from '../core/story-turn-handoff.js';
import { formatLeaseRetire } from '../core/writer-lease.js';
import { resolveDirectorWriterModel, type TavernConfig } from '../core/types.js';
import { ANALYZER_PROMPT_MARKER } from './analyzer-runner.js';

// The desktop transcript can JSON-quote a string argument. Match only the
// complete command, including when the host echoes it back to the writer.
export function matchesWriterArgument(actual: unknown, expected: string): boolean {
  return actual === expected || actual === JSON.stringify(expected);
}

// Use the same action for the director hint and the check against the host transcript.
// The writer still gets the complete delta from PreInvocation or story_get_state.
export function writerAction(config: TavernConfig, turn: string, recipient?: string, retire?: string) {
  const name = recipient ? 'send_message' : 'invoke_subagent';
  const args: Record<string, string> = recipient ? {
    Recipient: recipient,
    Message: `[Tavern RP lease wake-up: ${turn}] 按本轮增量写作，正文及预设标签仅用 story_commit_turn 提交一次。缺增量才调用 story_get_state(pullTurnContext=true)。`,
  } : {
    TypeName: 'story-writer', Role: 'Story Turn Writer', Model: resolveDirectorWriterModel(config.writerModel),
    Prompt: formatWriterDispatch(turn, 'mcp_once'),
  };
  const header = retire ? `[Story Director · Turn Router · Replace] 先 ${formatLeaseRetire('writer', retire)}，再`
    : recipient ? '[Story Director · Turn Router · Reuse]' : '[Story Director · Turn Router]';
  const params = Object.entries(args).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(', ');
  const message = `${header} ${name}(${params})` +
    ' 按原参数仅派一次。进度只随派工发一次（如「✍️ 正在落笔喵～」），不展示内部信息。随后静候，勿轮询、追问或关闭写手。' +
    '收到本机保存回执或写手确认后，按待分析标记处理，只回楼号，不复述正文。';
  return { name, args, message, retire };
}

// The queue owns the dispatch limit. Describe its protocol only when the commit
// actually produced a pending job. Never interpolate arbitrary tool output here.
export function completionNote(floor: number, notice: string): string {
  const saved = `[Local writer receipt] 第 #${floor} 楼已保存。勿重派写手或复述正文。`;
  const pending = /^\[PENDING_ANALYSIS:[1-9]\d* model=(flash|flash_lite|pro|inherit)(?: type=(story-analyzer-enhanced|story-analyzer))?\]$/.exec(notice.trim());
  if (!pending) return saved + '只回复楼号。';
  const [, model, agent = 'story-analyzer'] = pending;
  return saved + pending[0] +
    ` 派一次 invoke_subagent(TypeName="${agent}", Role="Story Background Analyzer", Model="${model}", Prompt="${ANALYZER_PROMPT_MARKER} 执行当前后台分析任务并通过 story_update_state 提交结果。")。` +
    '等待完成后仅关闭该分析子代理。仅当 [REMAINING:N] 中 N>0 且没有 [BUDGET_EXHAUSTED] 时重复。最终只回复楼号。';
}
