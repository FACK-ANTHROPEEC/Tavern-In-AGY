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

export interface FunctionToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  displayName?: string;
  shouldRegister?: () => boolean;
  action?: (...args: unknown[]) => unknown;
  formatMessage?: (...args: unknown[]) => unknown;
  stealth?: boolean;
  [key: string]: unknown;
}

export interface RegisteredFunctionTool extends FunctionToolDefinition {
  toFunctionOpenAI: () => {
    type: 'function';
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  };
}

const DISALLOWED_TOOL_GENERATION_TYPES = new Set(['quiet', 'impersonate', 'continue']);

/**
 * Lightweight SillyTavern ToolManager shim so presets/extensions checking
 * `registerFunctionTool`, `unregisterFunctionTool`, `canPerformToolCalls`, and `ToolManager.tools`
 * can initialize and clean up without falling back to host-missing setup dialogs.
 */
export function createFunctionToolRegistry(
  getCompletionSettings: () => Record<string, unknown> | undefined = () => undefined,
) {
  const tools: RegisteredFunctionTool[] = [];
  const ToolManager = { tools };

  function registerFunctionTool(definition: FunctionToolDefinition): RegisteredFunctionTool {
    if (!definition || typeof definition.name !== 'string' || !definition.name.trim()) {
      throw new Error('Function tool definition must include a non-empty name.');
    }
    const name = definition.name;
    unregisterFunctionTool(name);
    const parameters =
      definition.parameters && typeof definition.parameters === 'object'
        ? definition.parameters
        : { type: 'object', properties: {} };
    const description = typeof definition.description === 'string' ? definition.description : '';
    const entry: RegisteredFunctionTool = {
      ...definition,
      name,
      description,
      parameters,
      toFunctionOpenAI: () => ({
        type: 'function',
        function: {
          name,
          description,
          parameters,
        },
      }),
    };
    tools.push(entry);
    return entry;
  }

  function unregisterFunctionTool(name: string): void {
    if (typeof name !== 'string' || !name) return;
    for (let i = tools.length - 1; i >= 0; i--) {
      const candidate = tools[i];
      const openAiName = candidate?.toFunctionOpenAI?.()?.function?.name;
      if (candidate?.name === name || openAiName === name) {
        tools.splice(i, 1);
      }
    }
  }

  function canPerformToolCalls(generationType?: string): boolean {
    if (typeof generationType === 'string' && DISALLOWED_TOOL_GENERATION_TYPES.has(generationType)) {
      return false;
    }
    const settings = getCompletionSettings();
    if (settings && settings.function_calling === false) {
      return false;
    }
    return true;
  }

  function clear(): void {
    tools.length = 0;
  }

  return {
    ToolManager,
    registerFunctionTool,
    unregisterFunctionTool,
    canPerformToolCalls,
    clear,
  };
}
