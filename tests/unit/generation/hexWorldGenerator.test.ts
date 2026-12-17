import { describe, it, expect } from "vitest";
import {
  generateHexWorld,
  worldToCells,
  worldToFoggedCells,
  hexDistance,
} from "../../../src/generation/hexWorldGenerator";
import { axialToOffset } from "../../../src/geometry/core/offsetCoordinates";
import { defaultTerrainSetup } from "../../../src/generation/hexTerrainCatalog";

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
