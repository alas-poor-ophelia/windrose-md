/**
 * ExportImageModal: the layer rows are grouped by floor in the Layers panel's
 * order, so layers of different floors with the same order number never
 * interleave.
 */

import { describe, it, expect } from "vitest";

import { exportLayerGroups } from "../../../../src/components/modals/ExportImageModal";

import type { MapData, MapLayer } from "#types/core/map.types";

import { makeLayer, makeMapData } from "../../helpers/fixtures";

const lay = (id: string, order: number, boardId: string, name = id): MapLayer => makeLayer({ id, name, order, boardId });
const shape = (map: MapData): Array<[string | null, string[]]> =>
  exportLayerGroups(map).map(g => [g.heading, g.rows.map(r => `${r.layer.id}=${r.name}`)]);

describe("exportLayerGroups", () => {
  it("groups two multi-layer floors under their names, each top layer first", () => {
    const map = makeMapData({
      layers: [lay("g0", 0, "G"), lay("u0", 0, "U"), lay("g1", 1, "G"), lay("u1", 1, "U"), lay("g2", 2, "G")],
      boards: [{ id: "U", name: "Upstairs", order: 1 }, { id: "G", name: "Ground", order: 0 }],
    } as Partial<MapData>);
    expect(shape(map)).toEqual([
      ["Ground", ["g2=g2", "g1=g1", "g0=g0"]],
      ["Upstairs", ["u1=u1", "u0=u0"]],
    ]);
  });

  it("lists one-layer floors (Simple mode) by floor name, with no headings", () => {
    const map = makeMapData({
      layers: [lay("a", 0, "A", "1"), lay("b", 0, "B", "1")],
      boards: [{ id: "A", name: "Ground", order: 0 }, { id: "B", name: "Cellar", order: 1 }],
    } as Partial<MapData>);
    expect(shape(map)).toEqual([[null, ["a=Ground", "b=Cellar"]]]);
  });

  it("keeps a layer whose floor no longer exists", () => {
    const map = makeMapData({
      layers: [lay("a0", 0, "A"), lay("a1", 1, "A"), lay("lost", 0, "gone"), lay("b0", 0, "B")],
      boards: [{ id: "A", name: "Ground", order: 0 }, { id: "B", name: "Cellar", order: 1 }],
    } as Partial<MapData>);
    expect(shape(map)).toEqual([
      ["Ground", ["a1=a1", "a0=a0"]],
      ["Cellar", ["b0=b0"]],
      ["Other layers", ["lost=lost"]],
    ]);
  });
});
