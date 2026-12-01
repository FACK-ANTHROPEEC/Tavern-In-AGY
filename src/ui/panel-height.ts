import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';

const preferredHeight = 800;

/** The panel scrolls internally. Its 100vh shell cannot supply an intrinsic height. */
export function preferredPanelHeight(context: McpUiHostContext | undefined): number | undefined {
  if (!context || (context.displayMode ?? 'inline') !== 'inline') return undefined;
  const bounds = context.containerDimensions;
  if (bounds && 'height' in bounds) return undefined;
  const height = Math.floor(Math.min(bounds?.maxHeight ?? preferredHeight, preferredHeight));
  return height > 0 ? height : undefined;
}
