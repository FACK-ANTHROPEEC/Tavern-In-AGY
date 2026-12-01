import { describe, expect, it } from 'vitest';
import { preferredPanelHeight } from '../src/ui/panel-height';

describe('MCP panel sizing', () => {
  it('gives an inline host a usable initial height independently of its current viewport', () => {
    expect(preferredPanelHeight({ displayMode: 'inline', containerDimensions: { maxHeight: 800 } })).toBe(800);
    expect(preferredPanelHeight({ displayMode: 'inline' })).toBe(800);
  });

  it('honors reduced and fractional limits when the host context changes', () => {
    expect(preferredPanelHeight({ containerDimensions: { maxHeight: 360.5 } })).toBe(360);
    expect(preferredPanelHeight({ containerDimensions: { maxHeight: 1200 } })).toBe(800);
    expect(preferredPanelHeight({ containerDimensions: { maxHeight: 0 } })).toBeUndefined();
  });

  it('leaves sizing to a fixed or fullscreen host', () => {
    expect(preferredPanelHeight({ containerDimensions: { height: 450 } })).toBeUndefined();
    expect(preferredPanelHeight({ displayMode: 'fullscreen' })).toBeUndefined();
    expect(preferredPanelHeight({ displayMode: 'pip' })).toBeUndefined();
    expect(preferredPanelHeight(undefined)).toBeUndefined();
  });
});
