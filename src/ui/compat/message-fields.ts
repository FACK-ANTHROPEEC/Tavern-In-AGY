import type { ChatRowView } from '../chat-rows';
import { stableStringify } from '../stable-json';

type Fields = Record<string, unknown>;
type Messages = Record<string, Fields>;

// 正文、候选和变量有各自的写入口。这里只保留扩展附加的 JSON 字段。
// 开场白按候选编号，玩家行和回复按 turnId 分开，重抽或回滚后不能按数组下标恢复。
const owned = new Set([
  'name', 'is_user', 'is_system', 'mes', 'message', 'send_date', 'tavernTurnIndex',
  'swipe_id', 'swipes', 'swipe_info', 'variables', '__proto__', 'constructor', 'prototype',
]);
function fields(row: Fields): Fields {
  return Object.fromEntries(Object.keys(row).filter(key => !owned.has(key)).map(key => [key, row[key]]));
}

export function createMessageFields(initial: Messages = {}) {
  const draft = structuredClone(initial);
  let committed = initial;
  let visible = new Map<string, Fields>();

  function collect() {
    for (const [key, row] of visible) {
      const values = fields(row);
      if (Object.keys(values).length) draft[key] = values;
      else delete draft[key];
    }
  }

  function bind(view: ChatRowView) {
    collect();
    visible = new Map();
    view.targets.forEach((target, id) => {
      if (!target) return;
      const key = JSON.stringify([target.kind, target.kind === 'greeting' ? target.greetingIndex : target.turnId]);
      const row = view.rows[id];
      if (draft[key]) Object.assign(row, fields(draft[key]));
      visible.set(key, row);
    });
  }

  // 快照在入队时冻结，差异在上一笔回执之后计算。删除字段也要提交。
  function snapshot() {
    collect();
    const next: Messages = JSON.parse(JSON.stringify(draft));
    // 完成 JSON 序列化后，只有回调或 undefined 的消息不应产生空记录。
    for (const [key, value] of Object.entries(next)) {
      if (!Object.keys(value).length) delete next[key];
    }
    return () => {
      const changes = [];
      for (const key of new Set([...Object.keys(committed), ...Object.keys(next)])) {
        const previous = committed[key] ?? null;
        const value = next[key] ?? null;
        if (stableStringify(previous) !== stableStringify(value)) changes.push({ key, previous, value });
      }
      return { changes, accept() { committed = next; } };
    };
  }

  return { bind, snapshot };
}
