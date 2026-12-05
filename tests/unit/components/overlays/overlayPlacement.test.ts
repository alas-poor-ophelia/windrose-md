/**
 * overlayPlacement Unit Tests
 *
 * The measure tool's screen-space label placement: the cursor tooltip flips
 * and clamps into the visible map area, segment labels sit beside their line
 * and are dropped when the segment is too short to hold them.
 */

import { describe, it, expect } from "vitest";

import { clampBoxToArea, placeCursorTooltip, placeSegmentLabels } from "../../../../src/components/overlays/overlayPlacement";

const area = { left: 40, top: 0, right: 440, bottom: 600 };
const inside = (o: { x: number; y: number }, w: number, h: number): boolean =>
  o.x >= area.left && o.y >= area.top && o.x + w <= area.right && o.y + h <= area.bottom;

describe("placeCursorTooltip", () => {
  it("sits up and to the right of the cursor when there is room", () => {
    const o = placeCursorTooltip({ x: 100, y: 300 }, 120, 28, area, null);
    expect(o.x).toBeGreaterThan(100);
    expect(o.y + 28).toBeLessThan(300);
  });

  it("flips to the left of the cursor near the right edge", () => {
    const o = placeCursorTooltip({ x: 420, y: 300 }, 150, 28, area, null);
    expect(o.x + 150).toBeLessThan(420);
    expect(inside(o, 150, 28)).toBe(true);
  });

  it("flips below the cursor near the top edge", () => {
    const o = placeCursorTooltip({ x: 100, y: 10 }, 120, 28, area, null);
    expect(o.y).toBeGreaterThan(10);
  });

  it("stays inside the area when wider than the space on either side", () => {
    const o = placeCursorTooltip({ x: 240, y: 300 }, 380, 28, area, null);
    expect(inside(o, 380, 28)).toBe(true);
  });

  it("keeps clear of the readout card", () => {
    const card = { left: 100, top: 10, right: 400, bottom: 90 };
    const o = placeCursorTooltip({ x: 150, y: 100 }, 120, 28, area, card);
    expect(o.y).toBeGreaterThanOrEqual(card.bottom);
  });
});

describe("clampBoxToArea", () => {
  it("slides a box off the rail side back into the area", () => {
    expect(clampBoxToArea(0, 100, 100, 18, area).x).toBeGreaterThanOrEqual(area.left);
  });
});

describe("placeSegmentLabels", () => {
  const a = { x: 100, y: 300 };
  const b = { x: 300, y: 300 };

  it("puts the label off its line, above a horizontal segment", () => {
    const [o] = placeSegmentLabels([{ a, b, w: 60, h: 16 }], [[a, b]], [], area);
    expect(o).not.toBeNull();
    expect(o!.y + 16).toBeLessThan(300);
  });

  it("drops the label when the segment is too short on screen", () => {
    const near = { x: 130, y: 300 };
    expect(placeSegmentLabels([{ a, b: near, w: 60, h: 16 }], [[a, near]], [], area)).toEqual([null]);
  });

  it("drops a label that would leave the visible area", () => {
    const l = { x: 0, y: 300 };
    const r = { x: 80, y: 300 };
    expect(placeSegmentLabels([{ a: l, b: r, w: 50, h: 16 }], [[l, r]], [], area)).toEqual([null]);
  });

  it("moves a colliding label to the other side, then drops it", () => {
    const labels = [{ a, b, w: 60, h: 16 }, { a, b, w: 60, h: 16 }, { a, b, w: 60, h: 16 }];
    const [first, second, third] = placeSegmentLabels(labels, [[a, b]], [], area);
    expect(first!.y).toBeLessThan(300);
    expect(second!.y).toBeGreaterThan(300);
    expect(third).toBeNull();
  });
});
