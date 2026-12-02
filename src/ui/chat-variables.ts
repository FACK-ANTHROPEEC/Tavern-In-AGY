type Variables = Record<string, unknown>;

/** Tavern Helper reads synchronously. Serialize saves and coalesce edits made during a save. */
export function createChatVariables(
  initial: Variables,
  persist?: (previous: Variables, next: Variables) => Promise<void>,
  onError?: (error: unknown) => void,
) {
  let current = initial;
  let saved = initial;
  let saving = false;

  async function flush() {
    if (!persist || saving) return;
    saving = true;
    try {
      while (current !== saved) {
        const next = current;
        await persist(saved, next);
        saved = next;
      }
    } catch (error) {
      current = saved;
      onError?.(error);
    } finally {
      saving = false;
    }
  }

  return {
    read: () => current,
    replace(value: Variables) {
      if (JSON.stringify(value) === JSON.stringify(current)) return;
      current = structuredClone(value);
      void flush();
    },
    sync(value: Variables) {
      if (!persist || (!saving && current === saved)) current = saved = value;
    },
  };
}
