/**
 * travelPackOperations Unit Tests
 *
 * Tests travel pack creation, list editing, enable/disable filtering,
 * export serialization (round trip), and import validation.
 */

import { describe, it, expect } from "vitest";

import {
  TRAVEL_PACK_FORMAT,
  TRAVEL_PACK_FORMAT_VERSION,
  createTravelPack,
  createTravelUnit,
  createTravelTerrain,
  createTravelMode,
  createTravelAllowance,
  upsertTravelPack,
  reassignClashingTravelIds,
  removeTravelPack,
  setTravelPackEnabled,
  getEnabledTravelPacks,
  upsertPackItem,
  removePackItem,
  movePackItem,
  convertModeDistance,
  findModesReferencingUnit,
  resolvePackUnit,
  getPackUnitOptions,
  getEffectiveTravelSettings,
  exportTravelPack,
  serializeTravelPack,
  validateTravelPackImport,
} from "../../../src/travel/travelPackOperations";
import type { TravelPack } from "#types/settings/travelPack.types";

/** A representative pack exercising every entity type and a custom-unit ref */
function buildSamplePack(): TravelPack {
  const pack = createTravelPack("D&D 5e");
  const hex = createTravelUnit({ name: "Hex", abbreviation: "hex", factor: 6, baseUnit: "mi" });
  const forest = createTravelTerrain({ name: "Forest", multiplier: 0.5, color: "#2d5a27" });
  const road = createTravelTerrain({ name: "Road", multiplier: 1.25, tileTag: "road" });
  const onFoot = createTravelMode({ name: "On foot", distance: 24, unit: { type: "standard", unit: "mi" }, timeValue: 8, timeUnit: "hours" });
  const hexCrawl = createTravelMode({ name: "Hex crawl", distance: 3, unit: { type: "custom", unitId: hex.id }, timeValue: 1, timeUnit: "days" });
  const normal = createTravelAllowance({ name: "Normal pace", timeValue: 8, timeUnit: "hours" });

  let built = upsertPackItem(pack, "units", hex);
  built = upsertPackItem(built, "terrains", forest);
  built = upsertPackItem(built, "terrains", road);
  built = upsertPackItem(built, "modes", onFoot);
  built = upsertPackItem(built, "modes", hexCrawl);
  built = upsertPackItem(built, "allowances", normal);
  return built;
}

describe("travelPackOperations", () => {
  // ===========================================================================
  // Creation
  // ===========================================================================

  describe("createTravelPack", () => {
    it("creates an empty enabled pack", () => {
      const pack = createTravelPack("Pathfinder 2e");
      expect(pack.id).toMatch(/^travel-pack-/);
      expect(pack.name).toBe("Pathfinder 2e");
      expect(pack.enabled).toBe(true);
      expect(pack.units).toEqual([]);
      expect(pack.terrains).toEqual([]);
      expect(pack.modes).toEqual([]);
      expect(pack.allowances).toEqual([]);
    });

    it("generates unique pack ids", () => {
      expect(createTravelPack("a").id).not.toBe(createTravelPack("b").id);
    });
  });

  // ===========================================================================
  // Pack list editing
  // ===========================================================================

  describe("pack list editing", () => {
    it("upsert adds a new pack", () => {
      const pack = createTravelPack("A");
      expect(upsertTravelPack([], pack)).toEqual([pack]);
    });

    it("upsert replaces an existing pack by id", () => {
      const pack = createTravelPack("A");
      const renamed = { ...pack, name: "B" };
      const result = upsertTravelPack([pack], renamed);
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe("B");
    });

    it("remove filters by id without mutating", () => {
      const a = createTravelPack("A");
      const b = createTravelPack("B");
      const packs = [a, b];
      expect(removeTravelPack(packs, a.id)).toEqual([b]);
      expect(packs).toHaveLength(2);
    });

    it("setTravelPackEnabled toggles only the target pack", () => {
      const a = createTravelPack("A");
      const b = createTravelPack("B");
      const result = setTravelPackEnabled([a, b], a.id, false);
      expect(result[0].enabled).toBe(false);
      expect(result[1].enabled).toBe(true);
    });

    it("getEnabledTravelPacks filters disabled packs and tolerates undefined", () => {
      const a = createTravelPack("A");
      const b = { ...createTravelPack("B"), enabled: false };
      expect(getEnabledTravelPacks([a, b])).toEqual([a]);
      expect(getEnabledTravelPacks(undefined)).toEqual([]);
    });
  });

  describe("movePackItem", () => {
    it("moves a terrain up and down, and leaves the ends alone", () => {
      const pack = buildSamplePack();
      const [forest, road] = pack.terrains;
      expect(movePackItem(pack, "terrains", road.id, -1).terrains).toEqual([road, forest]);
      expect(movePackItem(pack, "terrains", forest.id, 1).terrains).toEqual([road, forest]);
      expect(movePackItem(pack, "terrains", forest.id, -1)).toBe(pack);
      expect(movePackItem(pack, "terrains", road.id, 1)).toBe(pack);
      expect(movePackItem(pack, "terrains", "missing", 1)).toBe(pack);
    });
  });

  describe("convertModeDistance", () => {
    const pack = (() => {
      let p = createTravelPack("Hexcrawl");
      p = upsertPackItem(p, "units", { id: "lg", name: "League", abbreviation: "lg", factor: 3, baseUnit: "mi" });
      p = upsertPackItem(p, "units", { id: "hex", name: "hex", abbreviation: "", factor: 6, baseUnit: "mi" });
      return p;
    })();

    it("keeps the speed when a mode switches between units the pack relates", () => {
      expect(convertModeDistance(pack, 24, { type: "standard", unit: "mi" }, { type: "custom", unitId: "lg" })).toBe(8);
      expect(convertModeDistance(pack, 3, { type: "custom", unitId: "hex" }, { type: "custom", unitId: "lg" })).toBe(6);
      expect(convertModeDistance(pack, 2, { type: "custom", unitId: "lg" }, { type: "standard", unit: "MI" })).toBe(6);
      expect(convertModeDistance(pack, 2, { type: "standard", unit: "lg" }, { type: "custom", unitId: "lg" })).toBe(2);
    });

    it("returns null when the pack does not relate the units", () => {
      expect(convertModeDistance(pack, 300, { type: "standard", unit: "ft" }, { type: "custom", unitId: "lg" })).toBeNull();
      expect(convertModeDistance(pack, 1, { type: "custom", unitId: "gone" }, { type: "standard", unit: "mi" })).toBeNull();
    });
  });

  describe("reassignClashingTravelIds", () => {
    it("gives a copy of another pack fresh entity ids and keeps its unit references", () => {
      const original = buildSamplePack();
      const copy = { ...original, id: "copy", name: "Copy" };
      const result = reassignClashingTravelIds(copy, [original]);

      const originalIds = new Set(
        [original.units, original.terrains, original.modes, original.allowances].flat().map(e => e.id)
      );
      for (const entity of [result.units, result.terrains, result.modes, result.allowances].flat()) {
        expect(originalIds.has(entity.id)).toBe(false);
      }
      expect(result.terrains.map(t => t.name)).toEqual(["Forest", "Road"]);
      const hexCrawl = result.modes.find(m => m.name === "Hex crawl");
      expect(hexCrawl?.unit).toEqual({ type: "custom", unitId: result.units[0].id });
      expect(result.terrains[1].tileTag).toBe("road");
    });

    it("keeps ids when replacing the same pack or when nothing clashes", () => {
      const original = buildSamplePack();
      const replacement = { ...original, name: "Edited" };
      expect(reassignClashingTravelIds(replacement, [original])).toEqual(replacement);

      const other = buildSamplePack();
      expect(reassignClashingTravelIds(other, [original])).toEqual(other);
    });

    it("keeps the ids a re-id'd pack was installed with when it is updated", () => {
      const original = buildSamplePack();
      const copy = { ...original, id: "copy", name: "Copy" };
      const installed = reassignClashingTravelIds(copy, [original]);
      // The update arrives with the clashing source ids again
      const update = reassignClashingTravelIds({ ...copy, name: "Copy v2" }, [original, installed]);
      expect(update.terrains.map(t => t.id)).toEqual(installed.terrains.map(t => t.id));
      expect(update.modes.map(m => m.id)).toEqual(installed.modes.map(m => m.id));
      expect(update.units.map(u => u.id)).toEqual(installed.units.map(u => u.id));
      expect(update.allowances.map(a => a.id)).toEqual(installed.allowances.map(a => a.id));
      expect(update.modes.find(m => m.name === "Hex crawl")?.unit).toEqual({ type: "custom", unitId: installed.units[0].id });
    });

    it("keeps ids two installed packs already share when one is updated", () => {
      const original = buildSamplePack();
      const clashing = { ...original, id: "copy", name: "Copy" };
      const update = reassignClashingTravelIds({ ...clashing, name: "Copy v2" }, [original, clashing]);
      expect(update.terrains.map(t => t.id)).toEqual(clashing.terrains.map(t => t.id));
    });
  });

  // ===========================================================================
  // Entity editing
  // ===========================================================================

  describe("pack entity editing", () => {
    it("upsertPackItem adds and replaces by id", () => {
      const pack = createTravelPack("A");
      const terrain = createTravelTerrain({ name: "Swamp", multiplier: 0.5 });
      const withTerrain = upsertPackItem(pack, "terrains", terrain);
      expect(withTerrain.terrains).toHaveLength(1);

      const updated = upsertPackItem(withTerrain, "terrains", { ...terrain, multiplier: 0.25 });
      expect(updated.terrains).toHaveLength(1);
      expect(updated.terrains[0].multiplier).toBe(0.25);
    });

    it("removePackItem removes by id", () => {
      const pack = buildSamplePack();
      const result = removePackItem(pack, "terrains", pack.terrains[0].id);
      expect(result.terrains).toHaveLength(1);
    });

    it("findModesReferencingUnit finds custom-unit modes only", () => {
      const pack = buildSamplePack();
      const hexId = pack.units[0].id;
      const referencing = findModesReferencingUnit(pack, hexId);
      expect(referencing).toHaveLength(1);
      expect(referencing[0].name).toBe("Hex crawl");
    });

    it("resolvePackUnit returns null for a dangling reference", () => {
      const pack = buildSamplePack();
      expect(resolvePackUnit(pack, pack.units[0].id)?.name).toBe("Hex");
      expect(resolvePackUnit(pack, "unit-nope")).toBeNull();
    });
  });

  // ===========================================================================
  // getPackUnitOptions (TM-24)
  // ===========================================================================

  describe("getPackUnitOptions", () => {
    it("offers enabled packs' units with abbreviation as value and pack-qualified label", () => {
      const options = getPackUnitOptions([buildSamplePack()]);
      expect(options).toEqual([{ value: "hex", label: "Hex (D&D 5e)" }]);
    });

    it("falls back to the unit name when the abbreviation is empty", () => {
      const pack = upsertPackItem(
        createTravelPack("Leagues & Lore"),
        "units",
        createTravelUnit({ name: "League", abbreviation: "", factor: 3, baseUnit: "mi" })
      );
      const options = getPackUnitOptions([pack]);
      expect(options).toEqual([{ value: "League", label: "League (Leagues & Lore)" }]);
    });

    it("excludes disabled packs", () => {
      const pack = { ...buildSamplePack(), enabled: false };
      expect(getPackUnitOptions([pack])).toEqual([]);
    });

    it("drops duplicates across packs and against the exclude list, first wins", () => {
      const a = upsertPackItem(
        createTravelPack("Pack A"),
        "units",
        createTravelUnit({ name: "Hex", abbreviation: "hex", factor: 6, baseUnit: "mi" })
      );
      const b = upsertPackItem(
        upsertPackItem(
          createTravelPack("Pack B"),
          "units",
          createTravelUnit({ name: "Hexagon", abbreviation: "HEX", factor: 5, baseUnit: "mi" })
        ),
        "units",
        createTravelUnit({ name: "Mile", abbreviation: "mi", factor: 1, baseUnit: "mi" })
      );
      const options = getPackUnitOptions([a, b], ["ft", "m", "mi", "km", "yd"]);
      expect(options).toEqual([{ value: "hex", label: "Hex (Pack A)" }]);
    });

    it("returns empty for undefined or empty pack lists", () => {
      expect(getPackUnitOptions(undefined)).toEqual([]);
      expect(getPackUnitOptions([])).toEqual([]);
    });
  });

  // ===========================================================================
  // Export / import round trip
  // ===========================================================================

  describe("export and import", () => {
    it("export strips local enabled state and stamps the format", () => {
      const pack = { ...buildSamplePack(), enabled: false };
      const exported = exportTravelPack(pack);
      expect(exported.format).toBe(TRAVEL_PACK_FORMAT);
      expect(exported.formatVersion).toBe(TRAVEL_PACK_FORMAT_VERSION);
      expect("enabled" in exported.pack).toBe(false);
    });

    it("round trips a serialized pack identically (TM-12)", () => {
      const pack = buildSamplePack();
      const json = serializeTravelPack(pack);
      const result = validateTravelPackImport(JSON.parse(json));
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
      // Imported packs come back enabled; everything else is identical
      expect(result.pack).toEqual({ ...pack, enabled: true });
    });

    it("rejects non-objects and wrong formats", () => {
      expect(validateTravelPackImport("nope").valid).toBe(false);
      expect(validateTravelPackImport(null).valid).toBe(false);
      expect(validateTravelPackImport({ format: "other" }).valid).toBe(false);
    });

    it("rejects a newer format version", () => {
      const exported = exportTravelPack(buildSamplePack());
      const future = { ...exported, formatVersion: TRAVEL_PACK_FORMAT_VERSION + 1 };
      const result = validateTravelPackImport(future);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("version");
    });

    it("collects every validation error, not just the first", () => {
      const exported = exportTravelPack(buildSamplePack());
      const broken = JSON.parse(JSON.stringify(exported));
      broken.pack.terrains[0].multiplier = -1;
      broken.pack.modes[0].distance = 0;
      const result = validateTravelPackImport(broken);
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThanOrEqual(2);
    });

    it("rejects a mode referencing a custom unit missing from the pack", () => {
      const exported = exportTravelPack(buildSamplePack());
      const broken = JSON.parse(JSON.stringify(exported));
      broken.pack.units = [];
      const result = validateTravelPackImport(broken);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes("custom unit"))).toBe(true);
    });

    it("rejects duplicate entity ids", () => {
      const exported = exportTravelPack(buildSamplePack());
      const broken = JSON.parse(JSON.stringify(exported));
      broken.pack.terrains[1].id = broken.pack.terrains[0].id;
      const result = validateTravelPackImport(broken);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes("Duplicate terrain"))).toBe(true);
    });

    it("rejects an allowance expressed in days", () => {
      const exported = exportTravelPack(buildSamplePack());
      const broken = JSON.parse(JSON.stringify(exported));
      broken.pack.allowances[0].timeUnit = "days";
      const result = validateTravelPackImport(broken);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes("minutes or hours"))).toBe(true);
    });

    it("accepts empty entity lists (TM-9: each list possibly empty)", () => {
      const result = validateTravelPackImport(exportTravelPack(createTravelPack("Empty")));
      expect(result.valid).toBe(true);
      expect(result.pack?.units).toEqual([]);
    });
  });

  // ===========================================================================
  // Effective travel settings (global default + per-map override)
  // ===========================================================================

  describe("getEffectiveTravelSettings", () => {
    it("uses the per-map override when it selects at least one mode", () => {
      const globalDefault = { modeIds: ["global-a"], allowanceId: "global-allow" };
      const mapOverride = { modeIds: ["map-a", "map-b"], allowanceId: "map-allow" };
      expect(getEffectiveTravelSettings(globalDefault, mapOverride)).toEqual({
        modeIds: ["map-a", "map-b"],
        allowanceId: "map-allow",
      });
    });

    it("falls back to the global default when the per-map selection is empty", () => {
      const globalDefault = { modeIds: ["global-a"], allowanceId: "global-allow" };
      const mapOverride = { modeIds: [], allowanceId: "map-allow" };
      expect(getEffectiveTravelSettings(globalDefault, mapOverride)).toEqual({
        modeIds: ["global-a"],
        allowanceId: "global-allow",
      });
    });

    it("falls back to the global default when the per-map override is missing", () => {
      const globalDefault = { modeIds: ["global-a"], allowanceId: null };
      expect(getEffectiveTravelSettings(globalDefault, null)).toEqual({
        modeIds: ["global-a"],
        allowanceId: null,
      });
      expect(getEffectiveTravelSettings(globalDefault, undefined)).toEqual({
        modeIds: ["global-a"],
        allowanceId: null,
      });
    });

    it("returns an empty selection when both inputs are empty or absent", () => {
      expect(getEffectiveTravelSettings(null, null)).toEqual({ modeIds: [], allowanceId: null });
      expect(getEffectiveTravelSettings(undefined, undefined)).toEqual({ modeIds: [], allowanceId: null });
      expect(getEffectiveTravelSettings({ modeIds: [] }, { modeIds: [] })).toEqual({
        modeIds: [],
        allowanceId: null,
      });
    });

    it("normalizes a missing allowanceId to null", () => {
      expect(getEffectiveTravelSettings(null, { modeIds: ["map-a"] })).toEqual({
        modeIds: ["map-a"],
        allowanceId: null,
      });
    });
  });
});
