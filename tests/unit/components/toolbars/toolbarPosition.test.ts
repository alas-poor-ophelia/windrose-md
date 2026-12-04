import { describe, it, expect } from 'vitest';
import { computeToolbarPosition } from '../../../../src/components/toolbars/toolbarPosition';

/** A container element whose rect is a fixed size at the origin */
function containerOf(width: number, height: number): { current: HTMLElement } {
  const rect = { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 };
  return { current: { getBoundingClientRect: () => rect } as unknown as HTMLElement };
}

/** A 40 px anchor centred at (x, y) */
function anchorAt(x: number, y: number): { screenX: number; screenY: number; width: number; height: number } {
  return { screenX: x, screenY: y, width: 40, height: 40 };
}

describe('computeToolbarPosition with avoidAnchorOverlap', () => {
  it('opens below with the room below as the cap when the card fits there', () => {
    const pos = computeToolbarPosition({
      bounds: anchorAt(400, 100), containerRef: containerOf(800, 800),
      toolbarWidth: 232, toolbarHeight: 300, avoidAnchorOverlap: true
    });
    expect(pos?.shouldFlipAbove).toBe(false);
    expect(pos?.toolbarY).toBe(128);
    expect(pos?.maxHeight).toBe(800 - 4 - 128);
  });

  it('opens above, bottom-anchored, capped to the room above', () => {
    const pos = computeToolbarPosition({
      bounds: anchorAt(400, 700), containerRef: containerOf(800, 800),
      toolbarWidth: 232, toolbarHeight: 300, avoidAnchorOverlap: true
    });
    expect(pos?.shouldFlipAbove).toBe(true);
    expect(pos?.anchorBottom).toBe(800 - (680 - 8));
    expect(pos?.maxHeight).toBe(680 - 8 - 4);
  });

  it('keeps a card too tall for either side inside the container beside the pin', () => {
    const pos = computeToolbarPosition({
      bounds: anchorAt(300, 500), containerRef: containerOf(800, 800),
      toolbarWidth: 232, toolbarHeight: 600, avoidAnchorOverlap: true
    });
    expect(pos?.toolbarX).toBe(300 + 20 + 8);
    expect(pos?.toolbarY).toBe(800 - 600 - 4);
    expect((pos?.toolbarY ?? 0) + (pos?.maxHeight ?? Infinity)).toBeLessThanOrEqual(796);
  });

  it('takes the roomier side, capped, when nothing fits and there is no room beside', () => {
    const pos = computeToolbarPosition({
      bounds: anchorAt(150, 300), containerRef: containerOf(300, 800),
      toolbarWidth: 232, toolbarHeight: 600, avoidAnchorOverlap: true
    });
    expect(pos?.shouldFlipAbove).toBe(false);
    expect(pos?.toolbarY).toBe(328);
    expect(pos?.maxHeight).toBe(800 - 4 - 328);
  });
});
