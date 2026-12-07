/**
 * exportOperations — kgc.40: when the export size cap pulls a deep export down
 * to level 0, the classic draw pass must not receive deep elements (it would
 * paint them at level-0 positions).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { App } from "obsidian";

import type { MapData } from "#types/core/map.types";
import type { MapObject } from "#types/objects/object.types";

const rendered: MapData[] = [];
const renderCalls: Array<Record<string, unknown>> = [];
vi.mock("../../../src/hooks/canvas/useCanvasRenderer", () => ({
  renderCanvas: (_c: unknown, _f: unknown, mapData: MapData, _g: unknown, _s: unknown, options: Record<string, unknown>) => {
    rendered.push(mapData);
    renderCalls.push(options);
  },
}));
vi.mock("../../../src/core/settingsAccessor", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTheme: () => ({}),
}));

const { saveMapImageToVault } = await import("../../../src/persistence/exportOperations");
const { HexGeometry } = await import("../../../src/geometry/core/HexGeometry");
const { LADDER_DEFAULTS } = await import("../../../src/geometry/core/lattice");
const { makeLayer, makeMapData } = await import("../helpers/fixtures");

const fakeCanvas = () => ({
  width: 0,
  height: 0,
  getContext: () => ({ drawImage: () => {} }),
  toBlob: (cb: (b: Blob) => void) => cb(new Blob([])),
});

const app = {
  vault: { getAbstractFileByPath: () => null, createBinary: async () => {}, modifyBinary: async () => {} },
} as unknown as App;

const obj = (id: string, x: number, y: number, homeLevel?: number): MapObject =>
  ({ id, type: "entrance", position: { x, y }, size: { width: 1, height: 1 }, ...(homeLevel !== undefined ? { homeLevel } : {}) } as unknown as MapObject);

describe("export pulled to level 0 by the size cap (kgc.40)", () => {
  beforeEach(() => {
    rendered.length = 0;
    renderCalls.length = 0;
    (globalThis as Record<string, unknown>).activeWindow = { createEl: fakeCanvas };
  });
  afterEach(() => { delete (globalThis as Record<string, unknown>).activeWindow; });

  it("draws only the root object, not the homeLevel-2 one", async () => {
    const bounds = { maxCol: 400, maxRow: 400 };
    // Two far-apart root cells make the frame too large for a deep zoom: the
    // side cap clamps the zoom to 1, which activates level 0.
    const layer = makeLayer({
      cells: [{ q: 0, r: 0, color: "#fff" }, { q: 399, r: 399, color: "#fff" }] as never,
      objects: [obj("root", 3, 3), obj("deep", 40, 40, 2)],
    });
    const mapData = makeMapData({
      mapType: "hex", hexSize: 40, hexBounds: bounds, layers: [layer],
      lod: { m: LADDER_DEFAULTS.m, minCellPx: LADDER_DEFAULTS.minCellPx, maxLevel: LADDER_DEFAULTS.maxLevel },
    } as Partial<MapData>);
    const geometry = new HexGeometry(40, "flat", bounds);

    const result = await saveMapImageToVault(app, mapData, geometry as never, { layers: [{ id: "layer-1", opacity: 1 }], visibility: null } as never, "out.png");
    expect(result).toEqual({ success: true, path: "out.png" });
    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0].ladder).toBeUndefined(); // classic path, level 0
    expect(rendered[0].layers[0].objects.map(o => o.id)).toEqual(["root"]);
    // The input map is untouched.
    expect(mapData.layers[0].objects).toHaveLength(2);
  });

  it("leaves fog out of the image unless the export asks for it", async () => {
    const bounds = { maxCol: 20, maxRow: 20 };
    const fogOfWar = { enabled: true, foggedCells: [{ col: 3, row: 3 }], texture: null };
    const layer = makeLayer({ cells: [{ q: 3, r: 3, color: "#fff" }] as never, fogOfWar } as never);
    const mapData = makeMapData({ mapType: "hex", hexSize: 40, hexBounds: bounds, layers: [layer] } as Partial<MapData>);
    const geometry = new HexGeometry(40, "flat", bounds);
    const base = { layers: [{ id: "layer-1", opacity: 1 }], visibility: null };
    // A fog export reads the fog image setting, whose theme resolution needs a document.
    vi.stubGlobal("activeDocument", { body: { classList: { contains: () => false } } });
    try {
      await saveMapImageToVault(app, mapData, geometry as never, base as never, "out.png");
      await saveMapImageToVault(app, mapData, geometry as never, { ...base, fog: true } as never, "out.png");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(rendered[0].layers[0].fogOfWar).toBeNull();
    expect(rendered[1].layers[0].fogOfWar).toEqual(fogOfWar);
  });

  it("a ladder map whose only content is a root object with visibleLevels [1] still exports that object (no depth content, so no ladder and no level-0 filter)", async () => {
    const bounds = { maxCol: 20, maxRow: 20 };
    const rungOnly = { ...obj("rung-only", 3, 3), visibleLevels: [1] } as unknown as MapObject;
    const layer = makeLayer({ cells: [] as never, objects: [rungOnly] });
    const mapData = makeMapData({
      mapType: "hex", hexSize: 40, hexBounds: bounds, layers: [layer],
      lod: { m: LADDER_DEFAULTS.m, minCellPx: LADDER_DEFAULTS.minCellPx, maxLevel: LADDER_DEFAULTS.maxLevel },
    } as Partial<MapData>);
    const geometry = new HexGeometry(40, "flat", bounds);

    const result = await saveMapImageToVault(app, mapData, geometry as never, { layers: [{ id: "layer-1", opacity: 1 }], visibility: null } as never, "out.png");
    expect(result).toEqual({ success: true, path: "out.png" });
    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0].ladder).toBeUndefined();
    expect(rendered[0].layers[0].objects.map(o => o.id)).toEqual(["rung-only"]);
  });

  describe("ghost layers reach the renderer (windrose-vm0.1)", () => {
    const bounds = { maxCol: 20, maxRow: 20 };
    const floors = (): MapData => makeMapData({
      mapType: "hex", hexSize: 40, hexBounds: bounds,
      activeLayerId: "f3", activeBoardId: "F3",
      boards: [
        { id: "F1", name: "F1", order: 0 },
        { id: "F2", name: "F2", order: 1, showBoardBelow: true, boardBelowOpacity: 0.4 },
        { id: "F3", name: "F3", order: 2, showBoardBelow: true, boardBelowOpacity: 0.9 },
      ],
      layers: [
        makeLayer({ id: "f1", order: 0, boardId: "F1", cells: [{ q: 1, r: 1, color: "#fff" }] } as never),
        makeLayer({ id: "f2", order: 1, boardId: "F2", cells: [{ q: 2, r: 2, color: "#fff" }] } as never),
        makeLayer({ id: "f3", order: 2, boardId: "F3", cells: [{ q: 3, r: 3, color: "#fff" }] } as never),
      ],
    } as never);
    const run = async (options: Record<string, unknown>): Promise<void> => {
      await saveMapImageToVault(app, floors(), new HexGeometry(40, "flat", bounds) as never, { visibility: null, ...options } as never, "out.png");
    };
    const ghostIds = (): Array<[string, number]> =>
      (renderCalls[0].exportGhosts as Array<{ layer: { id: string }; opacity: number }>).map(g => [g.layer.id, g.opacity]);

    it("ghosts on pass the export owner's ghost list to renderCanvas; the unselected active layer is re-pointed away", async () => {
      await run({ layers: [{ id: "f2", opacity: 1 }], ghosts: true });
      expect(rendered[0].activeLayerId).toBe("f2"); // not the editor's f3, whose floor would ghost f2 at 0.9
      expect(ghostIds()).toEqual([["f1", 0.4]]);
    });

    it("ghosts off or absent pass no ghost list", async () => {
      await run({ layers: [{ id: "f2", opacity: 1 }] });
      await run({ layers: [{ id: "f2", opacity: 1 }], ghosts: false });
      expect(renderCalls).toHaveLength(2);
      expect(renderCalls[0].exportGhosts).toBeUndefined();
      expect(renderCalls[1].exportGhosts).toBeUndefined();
    });
  });
});
