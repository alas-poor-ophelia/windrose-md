/**
 * distanceOperations Unit Tests
 *
 * Tests distance formatting and settings resolution.
 * Used by the distance measurement tool to format display output.
 */

import { describe, it, expect } from "vitest";

import {
  formatDistance,
  formatEuclideanDistance,
  getEffectiveDistanceSettings,
  resolveSubHexDistanceSettings,
} from "../../../src/drawing/distanceOperations";

describe("distanceOperations", () => {
  // ===========================================================================
  // formatDistance
  // ===========================================================================

  describe("formatDistance", () => {
    it("counts hexes on hex maps and drops a unit that repeats the cell", () => {
      expect(formatDistance(5, 6, "mi", "both", "hex")).toBe("5 hexes (30 mi)");
      expect(formatDistance(1, 6, "mi", "cells", "hex")).toBe("1 hex");
      expect(formatDistance(5, 1, "hex", "both", "hex")).toBe("5 hexes");
      // A hex unit worth 12 mi per cell is not a repeat
      expect(formatDistance(5, 12, "hex", "both", "hex")).toBe("5 hexes (60 hex)");
    });

    describe("cells format", () => {
      it("formats single cell", () => {
        expect(formatDistance(1, 5, "ft", "cells")).toBe("1 cell");
      });

      it("formats multiple cells", () => {
        expect(formatDistance(3, 5, "ft", "cells")).toBe("3 cells");
      });

      it("formats fractional cells", () => {
        expect(formatDistance(2.5, 5, "ft", "cells")).toBe("2.5 cells");
      });

      it("rounds to 1 decimal place", () => {
        expect(formatDistance(2.567, 5, "ft", "cells")).toBe("2.6 cells");
      });
    });

    describe("units format", () => {
      it("formats distance in units", () => {
        expect(formatDistance(3, 5, "ft", "units")).toBe("15 ft");
      });

      it("handles different units", () => {
        expect(formatDistance(2, 6, "mi", "units")).toBe("12 mi");
        expect(formatDistance(2, 10, "m", "units")).toBe("20 m");
      });

      it("handles empty unit string", () => {
        expect(formatDistance(3, 5, "", "units")).toBe("15");
      });

      it("rounds unit values", () => {
        expect(formatDistance(2.5, 5, "ft", "units")).toBe("12.5 ft");
      });
    });

    describe("both format", () => {
      it("shows cells and units", () => {
        expect(formatDistance(3, 5, "ft", "both")).toBe("3 cells (15 ft)");
      });

      it("handles single cell", () => {
        expect(formatDistance(1, 5, "ft", "both")).toBe("1 cell (5 ft)");
      });

      it("handles fractional values", () => {
        expect(formatDistance(2.5, 5, "ft", "both")).toBe("2.5 cells (12.5 ft)");
      });

      it("omits parentheses when no unit", () => {
        expect(formatDistance(3, 5, "", "both")).toBe("3 cells");
      });
    });

    describe("default format", () => {
      it("defaults to both format", () => {
        // @ts-expect-error - testing invalid format falls back to default
        expect(formatDistance(2, 5, "ft", "invalid")).toBe("2 cells (10 ft)");
      });
    });

    describe("edge cases", () => {
      it("handles zero distance", () => {
        expect(formatDistance(0, 5, "ft", "cells")).toBe("0 cells");
        expect(formatDistance(0, 5, "ft", "units")).toBe("0 ft");
      });

      it("handles large distances", () => {
        expect(formatDistance(100, 5, "ft", "both")).toBe("100 cells (500 ft)");
      });
    });
  });

  // ===========================================================================
  // formatEuclideanDistance
  // ===========================================================================

  describe("formatEuclideanDistance", () => {
    it("converts a pixel length to real units via the cell pitch", () => {
      // 3 cell-pitches of pixel length, 5 units per cell -> 15
      expect(formatEuclideanDistance(96, 32, 5, "ft", "units")).toBe("15 ft");
    });

    it("rounds to 1 decimal place like formatDistance", () => {
      expect(formatEuclideanDistance(80, 32, 5, "ft", "units")).toBe("12.5 ft");
    });

    it("handles an empty unit string", () => {
      expect(formatEuclideanDistance(96, 32, 5, "", "units")).toBe("15");
    });

    it("formats under 'both' the same as 'units' (no cell count of its own)", () => {
      expect(formatEuclideanDistance(96, 32, 5, "ft", "both")).toBe("15 ft");
    });

    it("returns null when displayFormat is 'cells' (unit display opted out)", () => {
      expect(formatEuclideanDistance(96, 32, 5, "ft", "cells")).toBeNull();
    });

    it("returns null for a non-positive cell pitch", () => {
      expect(formatEuclideanDistance(96, 0, 5, "ft", "units")).toBeNull();
    });

    it("handles zero pixel length", () => {
      expect(formatEuclideanDistance(0, 32, 5, "ft", "units")).toBe("0 ft");
    });
  });

  // ===========================================================================
  // getEffectiveDistanceSettings
  // ===========================================================================

  describe("getEffectiveDistanceSettings", () => {
    const globalSettings = {
      distancePerCellGrid: 5,
      distancePerCellHex: 6,
      distanceUnitGrid: "ft",
      distanceUnitHex: "mi",
      gridDiagonalRule: "alternating" as const,
      distanceDisplayFormat: "both" as const,
    };

    describe("grid maps", () => {
      it("uses grid defaults from global settings", () => {
        const result = getEffectiveDistanceSettings("grid", globalSettings, null);

        expect(result.distancePerCell).toBe(5);
        expect(result.distanceUnit).toBe("ft");
        expect(result.gridDiagonalRule).toBe("alternating");
        expect(result.displayFormat).toBe("both");
      });

      it("applies map overrides", () => {
        const mapOverrides = {
          distancePerCell: 10,
          distanceUnit: "m",
          gridDiagonalRule: "equal" as const,
          displayFormat: "cells" as const,
        };

        const result = getEffectiveDistanceSettings(
          "grid",
          globalSettings,
          mapOverrides
        );

        expect(result.distancePerCell).toBe(10);
        expect(result.distanceUnit).toBe("m");
        expect(result.gridDiagonalRule).toBe("equal");
        expect(result.displayFormat).toBe("cells");
      });

      it("partially applies map overrides", () => {
        const mapOverrides = {
          distancePerCell: 10,
          // Other settings not overridden
        };

        const result = getEffectiveDistanceSettings(
          "grid",
          globalSettings,
          mapOverrides
        );

        expect(result.distancePerCell).toBe(10); // Overridden
        expect(result.distanceUnit).toBe("ft"); // From global
        expect(result.gridDiagonalRule).toBe("alternating"); // From global
      });
    });

    describe("hex maps", () => {
      it("uses hex defaults from global settings", () => {
        const result = getEffectiveDistanceSettings("hex", globalSettings, null);

        expect(result.distancePerCell).toBe(6);
        expect(result.distanceUnit).toBe("mi");
      });

      it("applies map overrides for hex", () => {
        const mapOverrides = {
          distancePerCell: 24,
          distanceUnit: "km",
        };

        const result = getEffectiveDistanceSettings(
          "hex",
          globalSettings,
          mapOverrides
        );

        expect(result.distancePerCell).toBe(24);
        expect(result.distanceUnit).toBe("km");
      });
    });

    describe("fallback to defaults", () => {
      it("uses DEFAULTS when global settings is null", () => {
        const result = getEffectiveDistanceSettings("grid", null, null);

        // Should fall back to DEFAULTS.distance values
        expect(result.distancePerCell).toBe(5); // DEFAULTS.distance.perCellGrid
        expect(result.distanceUnit).toBe("ft"); // DEFAULTS.distance.unitGrid
        expect(result.gridDiagonalRule).toBe("alternating");
        expect(result.displayFormat).toBe("both");
      });

      it("uses DEFAULTS when global settings is undefined", () => {
        const result = getEffectiveDistanceSettings("grid", undefined, null);

        expect(result.distancePerCell).toBe(5);
        expect(result.distanceUnit).toBe("ft");
      });

      it("uses DEFAULTS for hex when global settings is null", () => {
        const result = getEffectiveDistanceSettings("hex", null, null);

        expect(result.distancePerCell).toBe(6); // DEFAULTS.distance.perCellHex
        expect(result.distanceUnit).toBe("mi"); // DEFAULTS.distance.unitHex
      });
    });
  });
});

describe("resolveSubHexDistanceSettings", () => {
  const GLOBAL = { distancePerCellHex: 6, distanceUnitHex: "mi" };
  // Default sub-hex: 7 rings -> 15 cells across
  const CELLS_ACROSS = 15;

  it("returns root settings unchanged for a single-level chain", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
    ]);
    expect(result.distancePerCell).toBe(6);
    expect(result.distanceUnit).toBe("mi");
  });

  it("divides distance-per-cell by cells-across for one sub-hex level", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: null, cellsAcross: CELLS_ACROSS },
    ]);
    expect(result.distancePerCell).toBeCloseTo(6 / 15);
    expect(result.distanceUnit).toBe("mi"); // parent units kept
  });

  it("compounds the division for nested sub-hexes", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: null, cellsAcross: CELLS_ACROSS },
      { overrides: null, cellsAcross: CELLS_ACROSS },
    ]);
    expect(result.distancePerCell).toBeCloseTo(6 / 15 / 15);
  });

  it("derives from a root per-map override rather than global", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: { distancePerCell: 30, distanceUnit: "km" }, cellsAcross: null },
      { overrides: null, cellsAcross: CELLS_ACROSS },
    ]);
    expect(result.distancePerCell).toBeCloseTo(30 / 15);
    expect(result.distanceUnit).toBe("km");
  });

  it("lets an explicit sub-hex override win over derivation", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: { distancePerCell: 100, distanceUnit: "ft" }, cellsAcross: CELLS_ACROSS },
    ]);
    expect(result.distancePerCell).toBe(100);
    expect(result.distanceUnit).toBe("ft");
  });

  it("rebases deeper derivation on an intermediate override", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: { distancePerCell: 100, distanceUnit: "ft" }, cellsAcross: CELLS_ACROSS },
      { overrides: null, cellsAcross: CELLS_ACROSS },
    ]);
    expect(result.distancePerCell).toBeCloseTo(100 / 15);
    expect(result.distanceUnit).toBe("ft");
  });

  it("respects varying cells-across per level (different ring counts)", () => {
    // rings=3 -> 7 cells across
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: null, cellsAcross: 7 },
    ]);
    expect(result.distancePerCell).toBeCloseTo(6 / 7);
  });

  it("guards against non-positive cells-across", () => {
    const result = resolveSubHexDistanceSettings("hex", GLOBAL, [
      { overrides: null, cellsAcross: null },
      { overrides: null, cellsAcross: 0 },
    ]);
    expect(result.distancePerCell).toBe(6);
  });

  it("inherits diagonal rule and display format down the chain", () => {
    const result = resolveSubHexDistanceSettings(
      "hex",
      { ...GLOBAL, distanceDisplayFormat: "units" as const },
      [
        { overrides: null, cellsAcross: null },
        { overrides: null, cellsAcross: CELLS_ACROSS },
      ]
    );
    expect(result.displayFormat).toBe("units");
  });
});
