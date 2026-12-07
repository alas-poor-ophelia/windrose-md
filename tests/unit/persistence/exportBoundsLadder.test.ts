/**
 * exportOperations.calculateContentBounds — ladder rungs.
 *
 * Rung (>= 1) cells are in their rung's own axial coordinates, so their bounds
 * must come from ladder.geometryForLevel(L), never the root geometry.
 */

import { describe, it, expect } from "vitest";

import { calculateContentBounds, calculateExportBounds, exportLadderFor } from "../../../src/persistence/exportOperations";
import { ladderForAuthoredRungs } from "../../../src/persistence/resizeOperations";
import { HexGeometry } from "../../../src/geometry/core/HexGeometry";
import { LADDER_DEFAULTS } from "../../../src/geometry/core/lattice";

import type { MapData } from "#types/core/map.types";
import type { MapObject } from "#types/objects/object.types";
import type { TileAssignment } from "#types/tiles/tile.types";

import { makeLayer, makeMapData } from "../helpers/fixtures";

const lod = { m: LADDER_DEFAULTS.m, minCellPx: LADDER_DEFAULTS.minCellPx, maxLevel: LADDER_DEFAULTS.maxLevel };
const rungCell = { q: 5, r: 7, color: "#fff" };

function ladderMap(): MapData {
  const layer = makeLayer({ id: "layer-1", levels: { 2: [rungCell] } });
  return makeMapData({ mapType: "hex", hexSize: 40, lod, layers: [layer] });
}

describe("calculateContentBounds with ladder rungs", () => {
  it("a rung-2-only layer yields the rung-2 cell's own bounds", () => {
    const mapData = ladderMap();
    const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
    const ladder = ladderForAuthoredRungs(mapData, root);
    expect(ladder).not.toBeNull();
    if (ladder === null) return;

    const bounds = calculateContentBounds(mapData.layers[0], root, ladder);
    expect(bounds).toEqual(ladder.geometryForLevel(2).getCellBounds(rungCell));
    // A rung-2 cell is m^2 times smaller (linear) than a root cell.
    const rootBounds = root.getCellBounds(rungCell);
    expect(bounds).not.toBeNull();
    if (bounds === null) return;
    expect(bounds.maxX - bounds.minX).toBeCloseTo((rootBounds.maxX - rootBounds.minX) / (lod.m * lod.m));
  });

  it("without a ladder, rung cells are ignored (classic path)", () => {
    const mapData = ladderMap();
    const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
    expect(calculateContentBounds(mapData.layers[0], root)).toBeNull();
  });

  it("a classic map builds no ladder and measures level 0 as before", () => {
    const cell = { q: 1, r: 1, color: "#fff" };
    const layer = makeLayer({ cells: [cell] });
    const mapData = makeMapData({ mapType: "hex", hexSize: 40, layers: [layer] });
    const root = new HexGeometry(40, "flat", null);
    expect(ladderForAuthoredRungs(mapData, root)).toBeNull();
    expect(calculateContentBounds(layer, root, null)).toEqual(root.getCellBounds(cell));
  });

  describe("objects", () => {
    const deepObj = { id: "d", type: "entrance", position: { x: 5, y: 7 }, size: { width: 1, height: 1 }, homeLevel: 2 } as unknown as MapObject;
    const rootObj = { id: "r", type: "entrance", position: { x: 1, y: 1 }, size: { width: 1, height: 1 } } as unknown as MapObject;

    it("a rung-2 object is bounded by its rung-2 cell, not its index at the root", () => {
      const layer = makeLayer({ objects: [deepObj] });
      const mapData = makeMapData({ mapType: "hex", hexSize: 40, lod, layers: [makeLayer({ id: "layer-1", levels: { 2: [rungCell] } })] });
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      expect(ladder).not.toBeNull();
      if (ladder === null) return;
      const bounds = calculateContentBounds(layer, root, ladder);
      expect(bounds).toEqual(ladder.geometryForLevel(2).getObjectBounds(deepObj));
      const rootWouldBe = root.getObjectBounds(deepObj);
      expect(bounds).not.toEqual(rootWouldBe);
    });

    it("a rung-2 object does not inflate the bounds of root content", () => {
      const layer = makeLayer({ cells: [{ q: 1, r: 1, color: "#fff" }], objects: [deepObj, rootObj] });
      const mapData = makeMapData({ mapType: "hex", hexSize: 40, lod, layers: [makeLayer({ id: "layer-1", levels: { 2: [rungCell] } })] });
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");
      const bounds = calculateContentBounds(layer, root, ladder);
      const rungBounds = ladder.geometryForLevel(2).getObjectBounds(deepObj);
      const rootCell = root.getCellBounds({ q: 1, r: 1, color: "#fff" });
      const rootObjB = root.getObjectBounds(rootObj);
      expect(bounds).toEqual({
        minX: Math.min(rungBounds.minX, rootCell.minX, rootObjB.minX),
        minY: Math.min(rungBounds.minY, rootCell.minY, rootObjB.minY),
        maxX: Math.max(rungBounds.maxX, rootCell.maxX, rootObjB.maxX),
        maxY: Math.max(rungBounds.maxY, rootCell.maxY, rootObjB.maxY)
      });
    });

    it("without a ladder a deep object is skipped; a root object still counts", () => {
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      expect(calculateContentBounds(makeLayer({ objects: [deepObj] }), root, null)).toBeNull();
      expect(calculateContentBounds(makeLayer({ objects: [rootObj] }), root, null)).toEqual(root.getObjectBounds(rootObj));
    });
  });
  describe("tiles (kgc.25)", () => {
    const rootTile = { col: 1, row: 1, tilesetId: "ts", tileId: "t" } as TileAssignment;
    const deepTile = { col: 5, row: 7, tilesetId: "ts", tileId: "t", homeLevel: 2 } as TileAssignment;

    it("a root tile is bounded by its cell (tiles used to be ignored)", () => {
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      expect(calculateContentBounds(makeLayer({ tiles: [rootTile] }), root, null))
        .toEqual(root.getCellBounds({ q: 1, r: 1, color: "" }));
    });

    it("a rung-2 tile is bounded by its rung-2 cell, and skipped without a ladder", () => {
      const mapData = ladderMap();
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");
      const layer = makeLayer({ tiles: [deepTile] });
      expect(calculateContentBounds(layer, root, ladder)).toEqual(ladder.geometryForLevel(2).getCellBounds({ q: 5, r: 7, color: "" }));
      expect(calculateContentBounds(layer, root, null)).toBeNull();
    });

    it("a deep freeform stamp keeps main's rule on its rung's own cell size", () => {
      const mapData = ladderMap();
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");
      const stamp = { col: 2, row: 2, tilesetId: "ts", tileId: "t", freeform: true, worldX: 300, worldY: 200, scale: 2, homeLevel: 2 } as TileAssignment;
      const half = (ladder.geometryForLevel(2).cellSize * 2) / 2;
      expect(calculateContentBounds(makeLayer({ tiles: [stamp] }), root, ladder))
        .toEqual({ minX: 300 - half, minY: 200 - half, maxX: 300 + half, maxY: 200 + half });
    });
  });

  describe("render level (PX-03 / DATA-07)", () => {
    it("bounds exclude elements hidden at the render level", () => {
      const mapData = ladderMap();
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");
      // Shown at rung 2: an object homed there.
      const shown = { id: "s", type: "entrance", position: { x: 5, y: 7 }, size: { width: 1, height: 1 }, homeLevel: 2 } as unknown as MapObject;
      // Hidden at rung 2: a root object limited to level 0, and a pop-mode object homed on rung 0 far away.
      const levelZeroOnly = { id: "z", type: "entrance", position: { x: 9, y: 9 }, size: { width: 1, height: 1 }, visibleLevels: [0] } as unknown as MapObject;
      const popRoot = { id: "p", type: "entrance", position: { x: 8, y: 1 }, size: { width: 1, height: 1 }, depthMode: "pop" } as unknown as MapObject;
      // Hidden at rung 2: a tile homed on the finer rung 3.
      const finerTile = { col: 40, row: 40, tilesetId: "ts", tileId: "t", homeLevel: 3 } as TileAssignment;
      const layer = makeLayer({ objects: [shown, levelZeroOnly, popRoot], tiles: [finerTile] });

      expect(calculateContentBounds(layer, root, ladder, 2)).toEqual(ladder.geometryForLevel(2).getObjectBounds(shown));
      // Without a render level every ladder element still counts (the measuring default).
      expect(calculateContentBounds(layer, root, ladder)).not.toEqual(ladder.geometryForLevel(2).getObjectBounds(shown));
    });
  });

  describe("exportLadderFor (kgc.23 h: bounds follow the render's deep condition)", () => {
    it("a ladder view gets a ladder, and its rung cells count", () => {
      const mapData = ladderMap();
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = exportLadderFor(mapData, root);
      expect(ladder).not.toBeNull();
      expect(calculateContentBounds(mapData.layers[0], root, ladder)).not.toBeNull();
    });

    it("a quarantined map (rung cells, no lod block) exports level 0: bounds ignore the rungs", () => {
      const mapData: MapData = { ...ladderMap(), lod: undefined };
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = exportLadderFor(mapData, root);
      expect(ladder).toBeNull();
      expect(calculateContentBounds(mapData.layers[0], root, ladder)).toBeNull();
    });

    it("a rotated ladder map renders level 0, so its rungs do not widen the frame", () => {
      const mapData: MapData = { ...ladderMap(), northDirection: 90 };
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = exportLadderFor(mapData, root);
      expect(ladder).toBeNull();
      expect(calculateContentBounds(mapData.layers[0], root, ladder)).toBeNull();
    });
  });

  describe("ghost layers", () => {
    it("a ghost is measured at the root: its deep rungs do not widen a deep export's frame", () => {
      const farRung = { q: 200, r: 200, color: "#fff" };
      const ownCell = { q: 1, r: 1, color: "#fff" };
      const ghostCell = { q: 3, r: 3, color: "#fff" };
      const mapData = makeMapData({
        mapType: "hex", hexSize: 40, lod,
        activeLayerId: "top", activeBoardId: "B",
        boards: [
          { id: "A", name: "A", order: 0 },
          { id: "B", name: "B", order: 1, showBoardBelow: true },
        ],
        layers: [
          makeLayer({ id: "low", order: 0, boardId: "A", cells: [ghostCell], levels: { 2: [farRung] } } as never),
          makeLayer({ id: "top", order: 0, boardId: "B", cells: [ownCell] } as never),
        ],
      } as never);
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");

      const bounds = calculateExportBounds(mapData, [mapData.layers[1]], root, ladder, 2, true);
      const a = root.getCellBounds(ownCell);
      const b = root.getCellBounds(ghostCell);
      expect(bounds).toEqual({
        minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
        maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY)
      });
    });

    it("a ghost's rung-1 tile outside its root cells widens a level-1 export", () => {
      const ownCell = { q: 1, r: 1, color: "#fff" };
      const ghostCell = { q: 3, r: 3, color: "#fff" };
      const rungTile = { col: 60, row: 60, tilesetId: "ts", tileId: "t", homeLevel: 1 } as TileAssignment;
      const mapData = makeMapData({
        mapType: "hex", hexSize: 40, lod,
        activeLayerId: "top", activeBoardId: "B",
        boards: [
          { id: "A", name: "A", order: 0 },
          { id: "B", name: "B", order: 1, showBoardBelow: true },
        ],
        layers: [
          makeLayer({ id: "low", order: 0, boardId: "A", cells: [ghostCell], tiles: [rungTile], levels: { 2: [rungCell] } } as never),
          makeLayer({ id: "top", order: 0, boardId: "B", cells: [ownCell] } as never),
        ],
      } as never);
      const root = new HexGeometry(40, "flat", { maxCol: 10, maxRow: 10 });
      const ladder = ladderForAuthoredRungs(mapData, root);
      if (ladder === null) throw new Error("expected a ladder");

      const withGhosts = calculateExportBounds(mapData, [mapData.layers[1]], root, ladder, 1, true);
      const withoutGhosts = calculateExportBounds(mapData, [mapData.layers[1]], root, ladder, 1, false);
      const tileBox = ladder.geometryForLevel(1).getCellBounds({ q: 60, r: 60, color: "" });
      expect(withGhosts?.maxX).toBeGreaterThanOrEqual(tileBox.maxX);
      expect(withGhosts?.maxY).toBeGreaterThanOrEqual(tileBox.maxY);
      expect(withoutGhosts?.maxX).toBeLessThan(tileBox.maxX);
    });  });
});
