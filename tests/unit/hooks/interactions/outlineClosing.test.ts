/**
 * finalizeOutlineVertices: the vertices an outline is saved with when it closes
 * (shakedown run 2: double-click and click-on-first-vertex saved duplicates).
 */
import { describe, it, expect } from "vitest";

import { finalizeOutlineVertices } from "../../../../src/hooks/interactions/useOutlineTools";

const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];

describe("finalizeOutlineVertices", () => {
  it("keeps a clean polygon as is", () => {
    expect(finalizeOutlineVertices(square, 1)).toEqual(square);
  });

  it("collapses the repeated vertex a double-click leaves at the end", () => {
    expect(finalizeOutlineVertices([...square, { x: 0.5, y: 100.2 }], 1)).toEqual(square);
  });

  it("drops a closing vertex that repeats the first", () => {
    expect(finalizeOutlineVertices([...square, { x: 0.4, y: -0.3 }], 1)).toEqual(square);
  });

  it("can leave fewer than three vertices, which the caller refuses to close", () => {
    expect(finalizeOutlineVertices([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50.2, y: 0 }], 1)).toHaveLength(2);
  });
});
