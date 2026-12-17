import { describe, it, expect } from "vitest";
import {
  DEFAULT_ACTIVE,
  DEFAULT_TERRAIN_TYPES,
  defaultTerrainSetup,
  resolveTerrainSetup,
  scaleRowTo100,
  terrainLabelFor,
  terrainTypesFor,
} from "../../../src/generation/hexTerrainCatalog";

describe("default terrain setup", () => {
  const setup = defaultTerrainSetup();

  it("activates a subset of the catalogue, every active id naming a type", () => {
    expect(setup.types).toHaveLength(DEFAULT_TERRAIN_TYPES.length);
    expect(setup.active).toEqual([...DEFAULT_ACTIVE]);
    for (const id of setup.active) expect(setup.types.some(t => t.id === id)).toBe(true);
  });

  it("gives every row a total of about 100 over the active types", () => {
    for (const placed of setup.types) {
      const total = setup.active.reduce((acc, c) => acc + setup.weights[placed.id][c], 0);
      expect(total).toBeCloseTo(100, 0);
    }
  });

  it("favours the same type, and never puts snow next to sand", () => {
    for (const placed of setup.active) {
      const row = setup.weights[placed];
      const best = setup.active.reduce((a, b) => (row[b] > row[a] ? b : a));
      expect(best).toBe(placed);
    }
    expect(setup.weights.glacier.desert).toBe(0);
    expect(setup.weights.desert.glacier).toBe(0);
  });

  it("keeps a weight for inactive types too, so activating one gives it a chance", () => {
    expect(setup.active).not.toContain("jungle");
    expect(setup.weights.forest.jungle).toBeGreaterThan(0);
  });
});

describe("resolveTerrainSetup", () => {
  it("returns the defaults for missing or malformed data", () => {
    expect(resolveTerrainSetup(undefined)).toEqual(defaultTerrainSetup());
    expect(resolveTerrainSetup({ types: "x", active: 3, weights: [] })).toEqual(defaultTerrainSetup());
  });

  it("keeps valid saved types, drops invalid and duplicate ones, and active ids naming nothing", () => {
    const setup = resolveTerrainSetup({
      types: [
        { id: "a", label: "A", relief: "flat", cover: "grass", color: "#111111" },
        { id: "a", label: "Dup", relief: "flat", cover: "grass", color: "#222222" },
        { id: "b", label: "B", relief: "cliff", cover: "grass", color: "#333333" },
        { id: "c", label: "C", relief: "water", cover: "none", color: "#444444" },
      ],
      active: ["a", "c", "zzz", "a"],
    });
    expect(setup.types.map(t => t.id)).toEqual(["a", "c"]);
    expect(setup.types[0].label).toBe("A");
    expect(setup.active).toEqual(["a", "c"]);
  });

  it("keeps a saved tile name, trimmed, and drops an empty one", () => {
    const setup = resolveTerrainSetup({
      types: [
        { id: "a", label: "A", relief: "flat", cover: "grass", color: "#111111", tile: " grassland " },
        { id: "b", label: "B", relief: "flat", cover: "grass", color: "#111111", tile: "  " },
      ],
    });
    expect(setup.types[0].tile).toBe("grassland");
    expect(setup.types[1]).not.toHaveProperty("tile");
  });

  it("keeps saved weights that are numbers >= 0, defaults the rest", () => {
    const defaults = defaultTerrainSetup();
    const setup = resolveTerrainSetup({ weights: { ocean: { ocean: 5, shallows: -1, grassland: "x" } } });
    expect(setup.weights.ocean.ocean).toBe(5);
    expect(setup.weights.ocean.shallows).toBe(defaults.weights.ocean.shallows);
    expect(setup.weights.ocean.grassland).toBe(defaults.weights.ocean.grassland);
  });
});

describe("scaleRowTo100", () => {
  it("scales the given ids to 100 keeping proportions, leaving other entries", () => {
    const row = scaleRowTo100({ a: 30, b: 10, off: 7 }, ["a", "b"]);
    expect(row).toEqual({ a: 75, b: 25, off: 7 });
  });

  it("keeps an all-zero row", () => {
    expect(scaleRowTo100({ a: 0, b: 0 }, ["a", "b"])).toEqual({ a: 0, b: 0 });
  });
});

describe("terrainLabelFor", () => {
  const forest = DEFAULT_TERRAIN_TYPES.find(t => t.id === "forest")!;

  it("names the stored terrain id", () => {
    expect(terrainLabelFor({ color: "#123456", terrain: "forest" }, undefined)).toBe(forest.label);
  });

  it("names a custom type from the saved setup", () => {
    const saved = { types: [...DEFAULT_TERRAIN_TYPES, { id: "custom-1", label: "Ash plain", relief: "flat", cover: "none", color: "#111111" }] };
    expect(terrainLabelFor({ color: "#000000", terrain: "custom-1" }, saved)).toBe("Ash plain");
  });

  it("falls back to the color when no id is stored", () => {
    expect(terrainLabelFor({ color: forest.color.toUpperCase() }, undefined)).toBe(forest.label);
  });

  it("returns null for a color no type uses", () => {
    expect(terrainLabelFor({ color: "#010203" }, undefined)).toBeNull();
  });
});

describe("terrainTypesFor", () => {
  it("lists every type, active ones first", () => {
    const types = terrainTypesFor(undefined);
    expect(types).toHaveLength(DEFAULT_TERRAIN_TYPES.length);
    expect(types.slice(0, DEFAULT_ACTIVE.length).map(t => t.id).sort()).toEqual([...DEFAULT_ACTIVE].sort());
  });
});
