export const ST_EVENT_TYPES = {
  WORLDINFO_UPDATED: 'worldinfo_updated',
  CHAT_CHANGED: 'chat_changed',
  MESSAGE_RECEIVED: 'message_received',
  MESSAGE_SENT: 'message_sent',
  MESSAGE_DELETED: 'message_deleted',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  GENERATION_STARTED: 'generation_started',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
  CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  CHAT_COMPLETION_SETTINGS_READY: 'chat_completion_settings_ready',
  GENERATION_ENDED: 'generation_ended',
  GENERATION_STOPPED: 'generation_stopped',
} as const;

type Listener = (...args: unknown[]) => unknown;

export function createContextEventSource() {
  const events = new Map<string, Map<Listener, boolean>>();
  function add(event: string, listener: Listener, once: boolean) {
    const listeners = events.get(event) ?? new Map<Listener, boolean>();
    listeners.set(listener, once);
    events.set(event, listeners);
    return { stop: () => off(event, listener) };
  }
  function off(event: string, listener: Listener) {
    events.get(event)?.delete(listener);
    if (!events.get(event)?.size) events.delete(event);
  }
  return {
    on: (event: string, listener: Listener) => add(event, listener, false),
    once: (event: string, listener: Listener) => add(event, listener, true),
    off,
    removeListener: off,
    async emit(event: string, ...args: unknown[]) {
      const listeners = [...(events.get(event) ?? [])];
      await Promise.all(listeners.map(async ([listener, once]) => {
        if (once) off(event, listener);
        return listener(...args);
      }));
    },
  };
}
