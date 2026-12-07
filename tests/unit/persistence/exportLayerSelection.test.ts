/**
 * layerAccessor — image export layer selection.
 *
 * Covers getExportLayers (resolve a dialog selection to draw-ordered layers)
 * and getDefaultExportLayers (seed the dialog from the live layer stack).
 */

import { describe, it, expect } from "vitest";

import { getExportLayers, getDefaultExportLayers, getExportGhostLayers } from "../../../src/persistence/layerAccessor";

import type { MapData, MapLayer } from "#types/core/map.types";

import { makeLayer, makeMapData } from "../helpers/fixtures";

function mkLayer(id: string, order: number, extra: Partial<MapLayer> = {}): MapLayer {
  return makeLayer({ id, name: id, order, ...extra });
}

/** Simple (non-strata) map: three layers on the default board, active "b". */
function simpleMap(): MapData {
  return makeMapData({
    layers: [mkLayer("a", 0), mkLayer("b", 1), mkLayer("c", 2)],
    activeLayerId: "b",
  });
}

describe("getExportLayers", () => {
  it("returns the selected layers sorted bottom-to-top by order", () => {
    const map = simpleMap();
    const resolved = getExportLayers(map, [
      { id: "c", opacity: 1 },
      { id: "a", opacity: 0.5 },
    ]);
    expect(resolved.map(l => l.id)).toEqual(["a", "c"]);
  });

  it("drops unknown layer ids", () => {
    const map = simpleMap();
    const resolved = getExportLayers(map, [
      { id: "ghost", opacity: 1 },
      { id: "b", opacity: 1 },
    ]);
    expect(resolved.map(l => l.id)).toEqual(["b"]);
  });

  it("de-duplicates repeated ids", () => {
    const map = simpleMap();
    const resolved = getExportLayers(map, [
      { id: "a", opacity: 1 },
      { id: "a", opacity: 0.2 },
    ]);
    expect(resolved.map(l => l.id)).toEqual(["a"]);
  });

  it("returns an empty list for an empty selection or a missing map", () => {
    expect(getExportLayers(simpleMap(), [])).toEqual([]);
    expect(getExportLayers(null, [{ id: "a", opacity: 1 }])).toEqual([]);
  });
});

describe("getDefaultExportLayers", () => {
  it("defaults a simple map to the active layer at full opacity", () => {
    expect(getDefaultExportLayers(simpleMap())).toEqual([{ id: "b", opacity: 1 }]);
  });

  it("defaults a strata map to the active board's visible layers", () => {
    const map = makeMapData({
      layerMode: "strata",
      layers: [
        mkLayer("a", 0, { boardId: "A" }),
        mkLayer("a-hidden", 1, { boardId: "A", visible: false }),
        mkLayer("a-top", 2, { boardId: "A" }),
        mkLayer("b", 0, { boardId: "B" }),
      ],
      activeLayerId: "a",
      boards: [
        { id: "A", name: "Ground floor", order: 0 },
        { id: "B", name: "Basement", order: 1 },
      ],
      activeBoardId: "A",
    });

    expect(getDefaultExportLayers(map)).toEqual([
      { id: "a", opacity: 1 },
      { id: "a-top", opacity: 1 },
    ]);
  });
});

describe("getExportGhostLayers", () => {
  const ids = (ghosts: ReturnType<typeof getExportGhostLayers>): Array<[string, number]> =>
    ghosts.map(g => [g.layer.id, g.opacity]);

  /** Three floors A < B < C, one layer each (distinct orders), editor on C. */
  function threeFloors(boards: Record<string, { showBoardBelow?: boolean; boardBelowOpacity?: number }> = {}): MapData {
    return makeMapData({
      layers: [
        mkLayer("a", 0, { boardId: "A" }),
        mkLayer("b", 1, { boardId: "B" }),
        mkLayer("c", 2, { boardId: "C" }),
      ],
      activeLayerId: "c",
      activeBoardId: "C",
      boards: [
        { id: "A", name: "A", order: 0, ...boards.A },
        { id: "B", name: "B", order: 1, ...boards.B },
        { id: "C", name: "C", order: 2, ...boards.C },
      ],
    });
  }

  it("takes the ghost from the exported layer's own floor, not the editor's active floor", () => {
    const map = threeFloors({
      B: { showBoardBelow: true, boardBelowOpacity: 0.4 },
      C: { showBoardBelow: true, boardBelowOpacity: 0.9 },
    });
    // Editor is on C (ghost: B at 0.9); exporting only B must ghost A at B's 0.4.
    expect(ids(getExportGhostLayers(map, ["b"]))).toEqual([["a", 0.4]]);
  });

  it("uses the topmost selected layer's floor when the active layer is not selected", () => {
    // Four floors A < B < C < D, one layer each; every floor above A shows the floor below at its own opacity.
    const map = makeMapData({
      layers: [mkLayer("a", 0, { boardId: "A" }), mkLayer("b", 1, { boardId: "B" }), mkLayer("c", 2, { boardId: "C" }), mkLayer("d", 3, { boardId: "D" })],
      activeLayerId: "d",
      activeBoardId: "D",
      boards: [
        { id: "A", name: "A", order: 0 },
        { id: "B", name: "B", order: 1, showBoardBelow: true, boardBelowOpacity: 0.4 },
        { id: "C", name: "C", order: 2, showBoardBelow: true, boardBelowOpacity: 0.6 },
        { id: "D", name: "D", order: 3, showBoardBelow: true, boardBelowOpacity: 0.9 },
      ],
    });
    // Active layer d is not selected: the owner is b (ghost a at 0.4), not the editor's d (which would ghost c at 0.9).
    expect(ids(getExportGhostLayers(map, ["b"]))).toEqual([["a", 0.4]]);
    // Two selected layers on different floors: the topmost, c, owns it (b at 0.6); the lower one, a, has no floor below.
    expect(ids(getExportGhostLayers(map, ["a", "c"]))).toEqual([["b", 0.6]]);
    // The lower selected layer (b) would ghost a at 0.4; the topmost (c) owns it, and its floor below is already selected.
    expect(ids(getExportGhostLayers(map, ["b", "c"]))).toEqual([]);
    // The active layer, when selected, stays the owner.
    expect(ids(getExportGhostLayers(map, ["b", "d"]))).toEqual([["c", 0.9]]);
  });

  it("never returns a layer the export already selects", () => {
    const map = threeFloors({ C: { showBoardBelow: true } });
    expect(ids(getExportGhostLayers(map, ["c"]))).toEqual([["b", 0.25]]);
    expect(ids(getExportGhostLayers(map, ["c", "b"]))).toEqual([]);
  });

  it("skips hidden layers of the floor below", () => {
    const map = makeMapData({
      layers: [
        mkLayer("a1", 0, { boardId: "A" }),
        mkLayer("a2", 1, { boardId: "A", visible: false }),
        mkLayer("b", 0, { boardId: "B" }),
      ],
      activeLayerId: "b",
      activeBoardId: "B",
      boards: [
        { id: "A", name: "A", order: 0 },
        { id: "B", name: "B", order: 1, showBoardBelow: true },
      ],
    });
    expect(ids(getExportGhostLayers(map, ["b"]))).toEqual([["a1", 0.25]]);
  });

  it("adds the layer below at its saved opacity, except in strata mode", () => {
    const base = (mode: "simple" | "strata"): MapData => makeMapData({
      layerMode: mode,
      layers: [mkLayer("x", 0), mkLayer("y", 1, { showLayerBelow: true, layerBelowOpacity: 0.6 })],
      activeLayerId: "y",
    });
    expect(ids(getExportGhostLayers(base("simple"), ["y"]))).toEqual([["x", 0.6]]);
    expect(getExportGhostLayers(base("strata"), ["y"])).toEqual([]);
  });

  it("falls back to 0.25 when the layer-below opacity is unset", () => {
    const map = makeMapData({
      layers: [mkLayer("x", 0), mkLayer("y", 1, { showLayerBelow: true })],
      activeLayerId: "y",
    });
    expect(ids(getExportGhostLayers(map, ["y"]))).toEqual([["x", 0.25]]);
  });

  it("lists the floor below ascending first, then the layer below", () => {
    const map = makeMapData({
      layers: [
        mkLayer("a1", 1, { boardId: "A" }),
        mkLayer("a0", 0, { boardId: "A" }),
        mkLayer("b0", 0, { boardId: "B" }),
        mkLayer("b1", 1, { boardId: "B", showLayerBelow: true, layerBelowOpacity: 0.7 }),
      ],
      activeLayerId: "b1",
      activeBoardId: "B",
      boards: [
        { id: "A", name: "A", order: 0 },
        { id: "B", name: "B", order: 1, showBoardBelow: true, boardBelowOpacity: 0.3 },
      ],
    });
    expect(ids(getExportGhostLayers(map, ["b1"]))).toEqual([["a0", 0.3], ["a1", 0.3], ["b0", 0.7]]);
  });

  it("is empty when no ghost is switched on, or the selection is empty", () => {
    expect(getExportGhostLayers(threeFloors(), ["c"])).toEqual([]);
    expect(getExportGhostLayers(threeFloors({ C: { showBoardBelow: true } }), [])).toEqual([]);
    expect(getExportGhostLayers(null, ["c"])).toEqual([]);
  });
});
