/**
 * moodInheritance Unit Tests
 *
 * Own / parent / default resolution down the sub-hex path, and the write
 * rule for a level's own mood (None at the root deletes the key).
 */

import { describe, it, expect } from "vitest";

import { resolveMoodAtPath, resolveMoodChain, withOwnMood } from "../../../src/mood/moodInheritance";
import { MOOD_NONE, MOOD_PRESETS } from "../../../src/mood/moodPresets";
import type { MapData } from "#types/core/map.types";

function map(overrides: Partial<MapData> = {}): MapData {
  return { name: "m", mapType: "hex", layers: [], ...overrides } as unknown as MapData;
}

function sub(mapData: MapData): NonNullable<MapData["subHexMaps"]>[string] {
  return { mapData, lastModified: "2026-01-01T00:00:00.000Z" } as unknown as NonNullable<MapData["subHexMaps"]>[string];
}

describe("resolveMoodAtPath", () => {
  it("a map saved before this feature resolves to None, source default", () => {
    const child = map();
    const root = map({ subHexMaps: { "0,0": sub(child) } });
    expect(resolveMoodAtPath(root, [])).toEqual({ mood: MOOD_NONE, source: "default" });
    expect(resolveMoodAtPath(root, ["0,0"])).toEqual({ mood: MOOD_NONE, source: "default" });
    expect(resolveMoodAtPath(null, [])).toEqual({ mood: MOOD_NONE, source: "default" });
  });

  it("the root's own mood is source own", () => {
    const root = map({ mood: MOOD_PRESETS.grim });
    expect(resolveMoodAtPath(root, [])).toEqual({ mood: MOOD_PRESETS.grim, source: "own" });
  });

  it("a level without a mood inherits the nearest ancestor's", () => {
    const grandchild = map();
    const child = map({ subHexMaps: { "1,0": sub(grandchild) } });
    const root = map({ mood: MOOD_PRESETS.ember, subHexMaps: { "0,0": sub(child) } });
    expect(resolveMoodAtPath(root, ["0,0"])).toEqual({ mood: MOOD_PRESETS.ember, source: "parent" });
    expect(resolveMoodAtPath(root, ["0,0", "1,0"])).toEqual({ mood: MOOD_PRESETS.ember, source: "parent" });
  });

  it("a level overriding with None under a parent mood resolves to None, source own", () => {
    const child = map({ mood: { preset: "none" } as unknown as MapData["mood"] });
    const root = map({ mood: MOOD_PRESETS.frost, subHexMaps: { "0,0": sub(child) } });
    expect(resolveMoodAtPath(root, ["0,0"])).toEqual({ mood: MOOD_NONE, source: "own" });
  });

  it("an invalid stored mood counts as absent", () => {
    const child = map({ mood: "frost" as unknown as MapData["mood"] });
    const root = map({ mood: MOOD_PRESETS.dusk, subHexMaps: { "0,0": sub(child) } });
    expect(resolveMoodAtPath(root, ["0,0"]).source).toBe("parent");
  });

  it("resolveMoodChain skips missing levels", () => {
    expect(resolveMoodChain([map({ mood: MOOD_PRESETS.faded }), null])).toEqual({ mood: MOOD_PRESETS.faded, source: "parent" });
    expect(resolveMoodChain([])).toEqual({ mood: MOOD_NONE, source: "default" });
  });
});

describe("withOwnMood", () => {
  it("None at the root deletes the key", () => {
    const next = withOwnMood(map({ mood: MOOD_PRESETS.grim }), MOOD_NONE, true);
    expect("mood" in next).toBe(false);
  });

  it("None at a sub-hex level saves an explicit override", () => {
    const next = withOwnMood(map(), MOOD_NONE, false);
    expect(next.mood?.preset).toBe("none");
  });

  it("null deletes the key (inherit)", () => {
    const next = withOwnMood(map({ mood: MOOD_PRESETS.grim }), null, false);
    expect("mood" in next).toBe(false);
  });

  it("returns the level itself when there is nothing to delete", () => {
    const level = map();
    expect(withOwnMood(level, null, true)).toBe(level);
  });

  it("sets a copy of the mood", () => {
    const next = withOwnMood(map(), MOOD_PRESETS.dusk, true);
    expect(next.mood).toEqual(MOOD_PRESETS.dusk);
    expect(next.mood?.vignette).not.toBe(MOOD_PRESETS.dusk.vignette);
  });
});
