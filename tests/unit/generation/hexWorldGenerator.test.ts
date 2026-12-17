import { describe, it, expect } from "vitest";
import {
  generateHexWorld,
  worldToCells,
  worldToFoggedCells,
  worldToTiles,
  withHexTerrain,
  hexDistance,
} from "../../../src/generation/hexWorldGenerator";
import { axialToOffset } from "../../../src/geometry/core/offsetCoordinates";
import { DEFAULT_TERRAIN_TYPES, defaultTerrainSetup } from "../../../src/generation/hexTerrainCatalog";
import type { TerrainSetup } from "../../../src/generation/hexTerrainCatalog";

const opts = { cols: 30, rows: 20, orientation: "flat" as const, seed: 7 };

describe("generateHexWorld", () => {
  it("is deterministic for a seed and varies across seeds", () => {
    expect(generateHexWorld(opts)).toEqual(generateHexWorld(opts));
    expect(generateHexWorld({ ...opts, seed: 8 }).hexes).not.toEqual(generateHexWorld(opts).hexes);
  });

  it.each(["flat", "pointy"] as const)("covers every %s offset cell exactly once", (orientation) => {
    const world = generateHexWorld({ ...opts, orientation });
    const keys = new Set(world.hexes.map(h => {
      const { col, row } = axialToOffset(h.q, h.r, orientation);
      expect(col).toBeGreaterThanOrEqual(0);
      expect(col).toBeLessThan(opts.cols);
      expect(row).toBeGreaterThanOrEqual(0);
      expect(row).toBeLessThan(opts.rows);
      return `${col},${row}`;
    }));
    expect(world.hexes).toHaveLength(opts.cols * opts.rows);
    expect(keys.size).toBe(opts.cols * opts.rows);
  });

  it("puts the sea level share of the map under water", () => {
    const world = generateHexWorld({ ...opts, seaLevel: 0.5 });
    const wet = world.hexes.filter(h => h.type === "ocean" || h.type === "shallows").length;
    expect(wet / world.hexes.length).toBeCloseTo(0.5, 1);
  });

  it("starts the party on land, with a varied world of built-in types", () => {
    const world = generateHexWorld(opts);
    const start = world.hexes.find(h => h.q === world.start.q && h.r === world.start.r);
    expect(start?.type).not.toMatch(/ocean|shallows/);
    const used = new Set(world.hexes.map(h => h.type));
    for (const id of ["ocean", "grassland", "forest", "mountain"]) expect(used).toContain(id);
    for (const id of used) expect(world.types[id]).toBeDefined();
  });

  it("paints a type with the color the setup gives it", () => {
    const terrains = defaultTerrainSetup();
    terrains.types.find(t => t.id === "ocean")!.color = "#000001";
    const world = generateHexWorld({ ...opts, terrains });
    const sea = world.hexes.find(h => h.type === "ocean")!;
    expect(worldToCells(world).find(c => c.q === sea.q && c.r === sea.r)?.color).toBe("#000001");
  });
});

describe("map output", () => {
  it("paints one cell per hex", () => {
    const world = generateHexWorld(opts);
    const cells = worldToCells(world);
    expect(cells).toHaveLength(world.hexes.length);
    expect(cells.every(c => /^#[0-9a-f]{6}$/.test(c.color))).toBe(true);
    expect(cells.every((c, i) => c.terrain === world.hexes[i].type)).toBe(true);
  });

  it("fogs everything beyond the reveal radius, in offset coordinates", () => {
    const world = generateHexWorld(opts);
    const fogged = worldToFoggedCells(world, "flat", 1);
    const near = world.hexes.filter(h => hexDistance(h, world.start) <= 1);
    expect(near).toHaveLength(7);
    expect(fogged).toHaveLength(world.hexes.length - near.length);
    const startOffset = axialToOffset(world.start.q, world.start.r, "flat");
    expect(fogged).not.toContainEqual(startOffset);
  });
});

describe("worldToTiles", () => {
  const world = generateHexWorld(opts);
  const library: Record<string, { tilesetId: string; tileId: string }[]> = {
    mountain: [{ tilesetId: "ts", tileId: "mtn-1" }, { tilesetId: "ts", tileId: "mtn-2" }],
    forest: [{ tilesetId: "ts", tileId: "trees" }],
  };
  const tiles = worldToTiles(world, tag => library[tag] ?? [], opts.seed);

  it("stacks the cover tile (structure) over the relief tile (ground) on the same hex", () => {
    const forestedPeak = world.hexes.find(h => h.type === "forested-mountain");
    expect(forestedPeak).toBeDefined();
    const here = tiles.filter(t => t.col === forestedPeak!.q && t.row === forestedPeak!.r);
    expect(here.map(t => t.depth ?? "ground").sort()).toEqual(["ground", "structure"]);
    expect(here.find(t => t.depth === "structure")?.tileId).toBe("trees");
  });

  it("places nothing for a tag without tiles, and is deterministic", () => {
    const grass = world.hexes.filter(h => h.type === "grassland");
    expect(grass.length).toBeGreaterThan(0);
    for (const h of grass) expect(tiles.some(t => t.col === h.q && t.row === h.r)).toBe(false);
    expect(worldToTiles(world, tag => library[tag] ?? [], opts.seed)).toEqual(tiles);
    expect(new Set(tiles.filter(t => t.depth == null).map(t => t.tileId))).toEqual(new Set(["mtn-1", "mtn-2"]));
  });
});

describe("worldToTiles with a type's own tile", () => {
  const world = generateHexWorld(opts);
  const library: Record<string, { tilesetId: string; tileId: string }[]> = {
    forestedmountains: [{ tilesetId: "icons", tileId: "forestedmountains.png" }],
    mountain: [{ tilesetId: "ts", tileId: "mtn" }],
    forest: [{ tilesetId: "ts", tileId: "trees" }],
  };
  const tiles = worldToTiles(world, tag => library[tag] ?? [], opts.seed);
  const at = (h: { q: number; r: number }) => tiles.filter(t => t.col === h.q && t.row === h.r);

  it("places the type's own tile alone, on the ground tier", () => {
    const peak = world.hexes.find(h => h.type === "forested-mountain")!;
    expect(world.types["forested-mountain"].tile).toBe("forestedmountains");
    expect(at(peak)).toEqual([{ col: peak.q, row: peak.r, tilesetId: "icons", tileId: "forestedmountains.png" }]);
  });

  it("falls back to relief and cover tags when the type's tile is not found", () => {
    const bare = world.hexes.find(h => h.type === "mountain")!;
    expect(world.types.mountain.tile).toBe("mountains");
    expect(at(bare).map(t => t.tileId)).toEqual(["mtn"]);
  });
});

describe("neighbour rules method", () => {
  const base = { cols: 30, rows: 20, orientation: "flat" as const, seed: 7, method: "neighbours" as const };

  /** A setup whose every row points to `id` alone. */
  function allTo(id: string, setup: TerrainSetup = defaultTerrainSetup()): TerrainSetup {
    for (const p of setup.types) for (const c of setup.types) setup.weights[p.id][c.id] = c.id === id ? 1 : 0;
    return setup;
  }

  it("is deterministic and covers every offset cell once", () => {
    const a = generateHexWorld(base);
    expect(generateHexWorld(base)).toEqual(a);
    expect(new Set(a.hexes.map(h => `${h.q},${h.r}`)).size).toBe(30 * 20);
  });

  it("draws only active types", () => {
    const world = generateHexWorld(base);
    const active = new Set(defaultTerrainSetup().active);
    for (const h of world.hexes) expect(active).toContain(h.type);
  });

  it("never draws an inactive type, even when every row points to it", () => {
    const terrains = allTo("hills");
    terrains.active = terrains.active.filter(id => id !== "hills");
    const world = generateHexWorld({ ...base, terrains });
    expect(world.hexes.some(h => h.type === "hills")).toBe(false);
  });

  it("follows the table: a type every row points to fills the land inside the water border", () => {
    const world = generateHexWorld({ ...base, terrains: allTo("hills") });
    expect(new Set(world.hexes.map(h => h.type))).toEqual(new Set(["ocean", "hills"]));
    const inland = generateHexWorld({ ...base, surroundWithSea: false, terrains: allTo("hills") });
    expect(new Set(inland.hexes.map(h => h.type))).toEqual(new Set(["hills"]));
  });

  it("reads a row in proportion: scaling every row leaves the world unchanged", () => {
    const tripled = defaultTerrainSetup();
    for (const row of Object.values(tripled.weights)) for (const k of Object.keys(row)) row[k] *= 4;
    expect(generateHexWorld({ ...base, terrains: tripled })).toEqual(generateHexWorld(base));
  });

  it("rejects a setup with no active type", () => {
    const terrains = defaultTerrainSetup();
    terrains.active = [];
    expect(() => generateHexWorld({ ...base, terrains })).toThrow(/active/);
  });
});

describe("withHexTerrain", () => {
  const forest = DEFAULT_TERRAIN_TYPES.find(t => t.id === "forest")!;
  const cells = [{ q: 0, r: 0, color: "#000000", opacity: 0.5, terrain: "desert" }, { q: 1, r: 0, color: "#111111" }];
  const layerTiles = [
    { col: 0, row: 0, tilesetId: "ts", tileId: "dunes" },
    { col: 0, row: 0, tilesetId: "ts", tileId: "cactus", depth: "structure" as const },
    { col: 0, row: 0, tilesetId: "ts", tileId: "tower", depth: "props" as const },
    { col: 0, row: 0, tilesetId: "ts", tileId: "deep", homeLevel: 1 },
    { col: 1, row: 0, tilesetId: "ts", tileId: "grass" },
  ];
  const next = withHexTerrain(cells, layerTiles, 0, 0, forest, [{ col: 0, row: 0, tilesetId: "ts", tileId: "trees" }]);

  it("gives the hex the type's id and color, keeping its other fields", () => {
    expect(next.cells.find(c => c.q === 0)).toEqual({ q: 0, r: 0, color: forest.color, opacity: 0.5, terrain: "forest" });
    expect(next.cells.find(c => c.q === 1)).toEqual(cells[1]);
  });

  it("replaces that hex's ground and structure tiles, keeping props, deeper rungs and other hexes", () => {
    expect(next.tiles.map(t => t.tileId).sort()).toEqual(["deep", "grass", "tower", "trees"]);
  });

  it("adds a cell on a blank hex", () => {
    expect(withHexTerrain([], [], 2, 3, forest, []).cells).toEqual([{ q: 2, r: 3, color: forest.color, terrain: "forest" }]);
  });
});
