/**
 * routeOperations Unit Tests
 *
 * Tests multi-waypoint route editing, per-segment distance computation
 * (grid diagonal rules and true hex distance), and saved-route creation.
 */

import { describe, it, expect } from "vitest";

import {
  SAVED_ROUTE_DEFAULTS,
  appendWaypoint,
  removeLastWaypoint,
  appendRouteWaypoint,
  removeLastRouteWaypoint,
  setSegmentTerrain,
  setSegmentTerrainAuto,
  applyAutoTerrains,
  getSegmentTerrainAuto,
  computeSegmentDistances,
  sumDistances,
  computeEuclideanPathLength,
  getCellPitchPixels,
  createSavedRoute,
  updateSavedRoute,
  removeSavedRoute,
} from "../../../src/drawing/routeOperations";
import { GridGeometry } from "../../../src/geometry/core/GridGeometry";
import { HexGeometry } from "../../../src/geometry/core/HexGeometry";

const gridGeometry = new GridGeometry(32);
const hexGeometry = new HexGeometry(32, "flat");

describe("routeOperations", () => {
  // ===========================================================================
  // appendWaypoint
  // ===========================================================================

  describe("appendWaypoint", () => {
    it("appends a waypoint to an empty route", () => {
      const result = appendWaypoint([], { x: 3, y: 4 });
      expect(result).toEqual([{ x: 3, y: 4 }]);
    });

    it("appends waypoints in click order", () => {
      const route = appendWaypoint(appendWaypoint([], { x: 0, y: 0 }), { x: 5, y: 0 });
      expect(route).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
    });

    it("ignores a repeat click on the last waypoint (no zero-length segments)", () => {
      const route = [{ x: 2, y: 2 }];
      const result = appendWaypoint(route, { x: 2, y: 2 });
      expect(result).toBe(route);
    });

    it("allows revisiting an earlier cell (loops are legitimate routes)", () => {
      const route = [{ x: 0, y: 0 }, { x: 5, y: 0 }];
      const result = appendWaypoint(route, { x: 0, y: 0 });
      expect(result).toHaveLength(3);
    });

    it("does not mutate the input array", () => {
      const route = [{ x: 0, y: 0 }];
      appendWaypoint(route, { x: 1, y: 1 });
      expect(route).toHaveLength(1);
    });

    it("copies the appended point", () => {
      const point = { x: 1, y: 1 };
      const result = appendWaypoint([], point);
      expect(result[0]).not.toBe(point);
    });
  });

  // ===========================================================================
  // removeLastWaypoint
  // ===========================================================================

  describe("removeLastWaypoint", () => {
    it("removes the last waypoint", () => {
      const result = removeLastWaypoint([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
      expect(result).toEqual([{ x: 0, y: 0 }]);
    });

    it("returns an empty array from a single waypoint", () => {
      expect(removeLastWaypoint([{ x: 0, y: 0 }])).toEqual([]);
    });

    it("returns an empty array from an empty route", () => {
      expect(removeLastWaypoint([])).toEqual([]);
    });

    it("does not mutate the input array", () => {
      const route = [{ x: 0, y: 0 }, { x: 5, y: 0 }];
      removeLastWaypoint(route);
      expect(route).toHaveLength(2);
    });
  });

  // ===========================================================================
  // Terrain-aware route editing
  // ===========================================================================

  describe("appendRouteWaypoint", () => {
    it("creates no terrain entry for the first waypoint", () => {
      const route = appendRouteWaypoint({ points: [], segmentTerrains: [] }, { x: 0, y: 0 }, "t-plains");
      expect(route.points).toHaveLength(1);
      expect(route.segmentTerrains).toEqual([]);
    });

    it("defaults the first segment to the provided terrain (TM-21)", () => {
      let route = appendRouteWaypoint({ points: [], segmentTerrains: [] }, { x: 0, y: 0 }, "t-plains");
      route = appendRouteWaypoint(route, { x: 3, y: 0 }, "t-plains");
      expect(route.segmentTerrains).toEqual(["t-plains"]);
    });

    it("inherits the previous segment's terrain for later segments (TM-21)", () => {
      let route = { points: [{ x: 0, y: 0 }, { x: 3, y: 0 }], segmentTerrains: ["t-forest" as string | null] };
      route = appendRouteWaypoint(route, { x: 6, y: 0 }, "t-plains");
      expect(route.segmentTerrains).toEqual(["t-forest", "t-forest"]);
    });

    it("inherits an explicit unassigned (null) rather than re-defaulting", () => {
      let route = { points: [{ x: 0, y: 0 }, { x: 3, y: 0 }], segmentTerrains: [null as string | null] };
      route = appendRouteWaypoint(route, { x: 6, y: 0 }, "t-plains");
      expect(route.segmentTerrains).toEqual([null, null]);
    });

    it("uses null for the first segment when no default terrain exists", () => {
      let route = appendRouteWaypoint({ points: [], segmentTerrains: [] }, { x: 0, y: 0 }, null);
      route = appendRouteWaypoint(route, { x: 3, y: 0 }, null);
      expect(route.segmentTerrains).toEqual([null]);
    });

    it("is a no-op for a repeat click on the last waypoint", () => {
      const route = { points: [{ x: 0, y: 0 }], segmentTerrains: [] };
      expect(appendRouteWaypoint(route, { x: 0, y: 0 }, "t-plains")).toBe(route);
    });
  });

  describe("removeLastRouteWaypoint", () => {
    it("drops the last waypoint and its segment terrain together", () => {
      const route = {
        points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }],
        segmentTerrains: ["t-forest", "t-road"] as (string | null)[],
      };
      const result = removeLastRouteWaypoint(route);
      expect(result.points).toHaveLength(2);
      expect(result.segmentTerrains).toEqual(["t-forest"]);
    });
  });

  describe("setSegmentTerrain", () => {
    const route = {
      points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }],
      segmentTerrains: ["t-forest", "t-road"] as (string | null)[],
    };

    it("assigns a terrain to one segment", () => {
      const result = setSegmentTerrain(route, 1, "t-swamp");
      expect(result.segmentTerrains).toEqual(["t-forest", "t-swamp"]);
    });

    it("assigns null to mark a segment unassigned (TM-22)", () => {
      const result = setSegmentTerrain(route, 0, null);
      expect(result.segmentTerrains).toEqual([null, "t-road"]);
    });

    it("ignores out-of-range indices", () => {
      expect(setSegmentTerrain(route, 5, "t-swamp")).toBe(route);
      expect(setSegmentTerrain(route, -1, "t-swamp")).toBe(route);
    });
  });

  // ===========================================================================
  // computeSegmentDistances
  // ===========================================================================

  describe("computeSegmentDistances", () => {
    it("returns empty for 0 or 1 points", () => {
      expect(computeSegmentDistances([], gridGeometry, "equal")).toEqual([]);
      expect(computeSegmentDistances([{ x: 0, y: 0 }], gridGeometry, "equal")).toEqual([]);
    });

    it("computes straight grid segments", () => {
      const distances = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }],
        gridGeometry,
        "equal"
      );
      expect(distances).toEqual([4, 3]);
    });

    it("honors the equal diagonal rule on grid maps", () => {
      const distances = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 3, y: 3 }],
        gridGeometry,
        "equal"
      );
      expect(distances).toEqual([3]);
    });

    it("honors the alternating (5-10-5) diagonal rule on grid maps", () => {
      // 3 diagonals: 1 + 2 + 1 = 4
      const distances = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 3, y: 3 }],
        gridGeometry,
        "alternating"
      );
      expect(distances).toEqual([4]);
    });

    it("carries the alternating diagonal count across waypoints", () => {
      // Four one-cell diagonals cost 1, 2, 1, 2 — the same 6 as one 4-cell diagonal
      const chained = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }, { x: 4, y: 4 }],
        gridGeometry,
        "alternating"
      );
      expect(chained).toEqual([1, 2, 1, 2]);
      // An odd diagonal count carries into the next segment: 1 diagonal, then 2 diagonals + 1 straight
      expect(computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 3, y: 4 }],
        gridGeometry,
        "alternating"
      )).toEqual([1, 4]);
    });

    it("honors the euclidean diagonal rule on grid maps", () => {
      const distances = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 3, y: 4 }],
        gridGeometry,
        "euclidean"
      );
      expect(distances).toEqual([5]);
    });

    it("computes true hex distance on hex maps", () => {
      const distances = computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 2, y: 1 }],
        hexGeometry,
        "equal"
      );
      expect(distances).toEqual([3]);
    });

    it("matches the acceptance sketch: 4-waypoint route totals hand-computed distance", () => {
      // (0,0) → (4,0) = 4; (4,0) → (4,3) = 3; (4,3) → (2,3) = 2 under 'equal'
      const points = [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 3 },
        { x: 2, y: 3 },
      ];
      const distances = computeSegmentDistances(points, gridGeometry, "equal");
      expect(sumDistances(distances)).toBe(9);
    });
  });

  // ===========================================================================
  // sumDistances
  // ===========================================================================

  describe("sumDistances", () => {
    it("sums segment distances", () => {
      expect(sumDistances([4, 3, 2.5])).toBe(9.5);
    });

    it("returns 0 for an empty list", () => {
      expect(sumDistances([])).toBe(0);
    });
  });

  // ===========================================================================
  // computeEuclideanPathLength / getCellPitchPixels
  // ===========================================================================

  describe("computeEuclideanPathLength", () => {
    it("returns 0 for 0 or 1 points", () => {
      expect(computeEuclideanPathLength([], gridGeometry)).toBe(0);
      expect(computeEuclideanPathLength([{ x: 0, y: 0 }], gridGeometry)).toBe(0);
    });

    it("matches straight cell-pitch multiples on a grid", () => {
      // (0,0) -> (4,0) is 4 cell-widths in a straight line
      const length = computeEuclideanPathLength([{ x: 0, y: 0 }, { x: 4, y: 0 }], gridGeometry);
      expect(length).toBeCloseTo(4 * getCellPitchPixels(gridGeometry));
    });

    it("reports a longer length for an L-shaped path than a straight path between the same endpoints (grid)", () => {
      const straight = computeEuclideanPathLength([{ x: 0, y: 0 }, { x: 4, y: 4 }], gridGeometry);
      const lShaped = computeEuclideanPathLength(
        [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }],
        gridGeometry
      );
      expect(lShaped).toBeGreaterThan(straight);
    });

    it("reports a longer length for an L-shaped path than a straight path between the same endpoints (hex)", () => {
      const straight = computeEuclideanPathLength([{ x: 0, y: 0 }, { x: 4, y: 2 }], hexGeometry);
      const lShaped = computeEuclideanPathLength(
        [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }],
        hexGeometry
      );
      expect(lShaped).toBeGreaterThan(straight);

      // True hex distance ties for both paths regardless of shape
      const straightHex = sumDistances(computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 4, y: 2 }], hexGeometry, "equal"
      ));
      const lShapedHex = sumDistances(computeSegmentDistances(
        [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }], hexGeometry, "equal"
      ));
      expect(lShapedHex).toBe(straightHex);
    });

    it("does not mutate the geometry's own state across calls", () => {
      const a = computeEuclideanPathLength([{ x: 0, y: 0 }, { x: 2, y: 0 }], gridGeometry);
      const b = computeEuclideanPathLength([{ x: 0, y: 0 }, { x: 2, y: 0 }], gridGeometry);
      expect(a).toBe(b);
    });
  });

  describe("getCellPitchPixels", () => {
    it("equals the grid cell size for a square grid", () => {
      expect(getCellPitchPixels(gridGeometry)).toBeCloseTo(32);
    });

    it("equals sqrt(3) * hexSize for a hex grid", () => {
      expect(getCellPitchPixels(hexGeometry)).toBeCloseTo(Math.sqrt(3) * 32);
    });
  });

  // ===========================================================================
  // createSavedRoute
  // ===========================================================================

  describe("createSavedRoute", () => {
    const points = [{ x: 0, y: 0 }, { x: 5, y: 0 }];

    it("creates a route with defaults", () => {
      const route = createSavedRoute(points);
      expect(route.id).toMatch(/^route-/);
      expect(route.points).toEqual(points);
      expect(route.color).toBe(SAVED_ROUTE_DEFAULTS.color);
      expect(route.width).toBe(SAVED_ROUTE_DEFAULTS.width);
      expect(route.showLabel).toBe(SAVED_ROUTE_DEFAULTS.showLabel);
      expect(route.name).toBeUndefined();
    });

    it("applies style overrides", () => {
      const route = createSavedRoute(points, {
        name: "Road to Karst Pass",
        color: "#ff0000",
        width: 5,
        showLabel: false,
      });
      expect(route.name).toBe("Road to Karst Pass");
      expect(route.color).toBe("#ff0000");
      expect(route.width).toBe(5);
      expect(route.showLabel).toBe(false);
    });

    it("omits an empty name", () => {
      const route = createSavedRoute(points, { name: "" });
      expect(route.name).toBeUndefined();
    });

    it("preserves segment terrain assignments", () => {
      const route = createSavedRoute(points, { segmentTerrains: ["forest"] });
      expect(route.segmentTerrains).toEqual(["forest"]);
    });

    it("carries the sampler's auto flags onto the save", () => {
      const route = createSavedRoute(points, {
        segmentTerrains: ["forest"],
        segmentTerrainAuto: [true],
      });
      expect(route.segmentTerrainAuto).toEqual([true]);
      expect(route.segmentTerrainAuto).not.toBe(undefined);
    });

    it("omits the auto flags for a hand-categorized route", () => {
      const route = createSavedRoute(points, {
        segmentTerrains: ["forest"],
        segmentTerrainAuto: [false],
      });
      expect("segmentTerrainAuto" in route).toBe(false);
    });

    it("deep-copies the waypoints", () => {
      const route = createSavedRoute(points);
      expect(route.points).not.toBe(points);
      expect(route.points[0]).not.toBe(points[0]);
    });

    it("generates unique ids", () => {
      const a = createSavedRoute(points);
      const b = createSavedRoute(points);
      expect(a.id).not.toBe(b.id);
    });

    it("throws with fewer than 2 points", () => {
      expect(() => createSavedRoute([{ x: 0, y: 0 }])).toThrow();
      expect(() => createSavedRoute([])).toThrow();
    });
  });

  // ===========================================================================
  // updateSavedRoute
  // ===========================================================================

  describe("updateSavedRoute", () => {
    const makeRoutes = () => [
      createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }], { name: "Old Road" }),
      createSavedRoute([{ x: 0, y: 0 }, { x: 0, y: 1 }]),
    ];

    it("updates style fields on the matching route only", () => {
      const routes = makeRoutes();
      const result = updateSavedRoute(routes, routes[0].id, { color: "#123456", width: 7, showLabel: false });
      expect(result[0].color).toBe("#123456");
      expect(result[0].width).toBe(7);
      expect(result[0].showLabel).toBe(false);
      expect(result[1]).toBe(routes[1]);
    });

    it("renames a route", () => {
      const routes = makeRoutes();
      const result = updateSavedRoute(routes, routes[0].id, { name: "Karst Pass Cutoff" });
      expect(result[0].name).toBe("Karst Pass Cutoff");
    });

    it("removes the name when set to an empty string", () => {
      const routes = makeRoutes();
      const result = updateSavedRoute(routes, routes[0].id, { name: "" });
      expect(result[0].name).toBeUndefined();
    });

    it("preserves id, points, and terrain assignments", () => {
      const routes = [createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }], { segmentTerrains: ["forest"] })];
      const result = updateSavedRoute(routes, routes[0].id, { color: "#000000" });
      expect(result[0].id).toBe(routes[0].id);
      expect(result[0].points).toEqual(routes[0].points);
      expect(result[0].segmentTerrains).toEqual(["forest"]);
    });

    it("is a no-op for an unknown id", () => {
      const routes = makeRoutes();
      const result = updateSavedRoute(routes, "route-nope", { color: "#ffffff" });
      expect(result).toEqual(routes);
    });

    it("does not mutate the input array or route", () => {
      const routes = makeRoutes();
      const originalColor = routes[0].color;
      updateSavedRoute(routes, routes[0].id, { color: "#abcdef" });
      expect(routes[0].color).toBe(originalColor);
    });
  });

  // ===========================================================================
  // removeSavedRoute
  // ===========================================================================

  describe("removeSavedRoute", () => {
    it("removes a route by id", () => {
      const a = createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
      const b = createSavedRoute([{ x: 0, y: 0 }, { x: 0, y: 1 }]);
      const result = removeSavedRoute([a, b], a.id);
      expect(result).toEqual([b]);
    });

    it("returns an equivalent array for an unknown id", () => {
      const a = createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
      expect(removeSavedRoute([a], "route-nope")).toEqual([a]);
    });

    it("does not mutate the input array", () => {
      const a = createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
      const routes = [a];
      removeSavedRoute(routes, a.id);
      expect(routes).toHaveLength(1);
    });
  });
  // ===========================================
  // Automatic-categorization bookkeeping
  // ===========================================

  describe("segmentTerrainAuto flags", () => {
    const twoSegmentRoute = () => ({
      points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
      segmentTerrains: ["t-forest", "t-road"] as (string | null)[],
    });

    it("reads a missing flag array as all-manual", () => {
      expect(getSegmentTerrainAuto(twoSegmentRoute())).toEqual([false, false]);
    });

    it("pads a short flag array to the segment count", () => {
      const route = { ...twoSegmentRoute(), segmentTerrainAuto: [true] };
      expect(getSegmentTerrainAuto(route)).toEqual([true, false]);
    });

    it("omits the flag array entirely when no segment is auto", () => {
      const route = setSegmentTerrain(twoSegmentRoute(), 0, "t-swamp");
      expect(route.segmentTerrainAuto).toBeUndefined();
      expect("segmentTerrainAuto" in route).toBe(false);
    });

    it("setSegmentTerrainAuto writes the id and marks the segment auto", () => {
      const route = setSegmentTerrainAuto(twoSegmentRoute(), 1, "t-swamp");
      expect(route.segmentTerrains).toEqual(["t-forest", "t-swamp"]);
      expect(route.segmentTerrainAuto).toEqual([false, true]);
    });

    it("setSegmentTerrainAuto accepts a null result and still marks it auto", () => {
      const route = setSegmentTerrainAuto(twoSegmentRoute(), 0, null);
      expect(route.segmentTerrains).toEqual([null, "t-road"]);
      expect(route.segmentTerrainAuto).toEqual([true, false]);
    });

    it("a manual pick clears the auto flag for that segment", () => {
      const auto = setSegmentTerrainAuto(twoSegmentRoute(), 0, "t-swamp");
      const manual = setSegmentTerrain(auto, 0, "t-road");
      expect(manual.segmentTerrains).toEqual(["t-road", "t-road"]);
      expect(getSegmentTerrainAuto(manual)).toEqual([false, false]);
    });

    it("Clear (null) is a manual action and clears the auto flag", () => {
      const auto = setSegmentTerrainAuto(twoSegmentRoute(), 1, "t-swamp");
      const cleared = setSegmentTerrain(auto, 1, null);
      expect(cleared.segmentTerrains).toEqual(["t-forest", null]);
      expect(getSegmentTerrainAuto(cleared)).toEqual([false, false]);
    });

    it("an out-of-range index is a no-op for both setters", () => {
      const route = twoSegmentRoute();
      expect(setSegmentTerrainAuto(route, 5, "t-swamp")).toBe(route);
      expect(setSegmentTerrainAuto(route, -1, "t-swamp")).toBe(route);
      expect(setSegmentTerrain(route, 5, "t-swamp")).toBe(route);
    });

    it("appending inherits the previous segment's auto flag", () => {
      const auto = setSegmentTerrainAuto(twoSegmentRoute(), 1, "t-swamp");
      const grown = appendRouteWaypoint(auto, { x: 3, y: 0 }, null);
      expect(grown.segmentTerrains).toEqual(["t-forest", "t-swamp", "t-swamp"]);
      expect(getSegmentTerrainAuto(grown)).toEqual([false, true, true]);
    });

    it("appending onto a hand-categorized route stays manual", () => {
      const grown = appendRouteWaypoint(twoSegmentRoute(), { x: 3, y: 0 }, null);
      expect(getSegmentTerrainAuto(grown)).toEqual([false, false, false]);
      expect(grown.segmentTerrainAuto).toBeUndefined();
    });

    it("the first segment is manual even with a default terrain", () => {
      let route = appendRouteWaypoint({ points: [], segmentTerrains: [] }, { x: 0, y: 0 }, "t-plains");
      route = appendRouteWaypoint(route, { x: 1, y: 0 }, "t-plains");
      expect(route.segmentTerrains).toEqual(["t-plains"]);
      expect(getSegmentTerrainAuto(route)).toEqual([false]);
    });

    it("removing the last waypoint trims the flag array too", () => {
      const auto = setSegmentTerrainAuto(twoSegmentRoute(), 1, "t-swamp");
      const shrunk = removeLastRouteWaypoint(auto);
      expect(shrunk.segmentTerrains).toEqual(["t-forest"]);
      expect(shrunk.segmentTerrainAuto).toBeUndefined();
    });
  });

  describe("applyAutoTerrains", () => {
    const route = () => ({
      points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }],
      segmentTerrains: ["t-forest", null, "t-road"] as (string | null)[],
      segmentTerrainAuto: [false, false, true],
    });

    it("overwrites auto segments only, sparing manual picks and cleared segments", () => {
      const result = applyAutoTerrains(route(), ["t-swamp", "t-swamp", "t-swamp"]);
      expect(result.segmentTerrains).toEqual(["t-forest", null, "t-swamp"]);
      expect(result.segmentTerrainAuto).toEqual([false, false, true]);
    });

    it("never refills a segment the user cleared (null + manual flag)", () => {
      const cleared = setSegmentTerrain(route(), 2, null);
      // No auto flag left, so the array is omitted from the saved shape
      expect(cleared.segmentTerrainAuto).toBeUndefined();
      expect(applyAutoTerrains(cleared, ["t-swamp", "t-swamp", "t-swamp"])).toBe(cleared);
    });

    it("overwrites manual picks only when asked", () => {
      const result = applyAutoTerrains(route(), ["t-swamp", "t-swamp", "t-swamp"], true);
      expect(result.segmentTerrains).toEqual(["t-swamp", "t-swamp", "t-swamp"]);
      expect(result.segmentTerrainAuto).toEqual([true, true, true]);
    });

    it("leaves the tail untouched when results are short", () => {
      const result = applyAutoTerrains(route(), ["t-swamp"], true);
      expect(result.segmentTerrains).toEqual(["t-swamp", null, "t-road"]);
    });

    it("ignores results past the segment count", () => {
      const result = applyAutoTerrains(route(), ["a", "b", "c", "d", "e"], true);
      expect(result.segmentTerrains).toHaveLength(3);
    });

    it("writes a null sample onto an auto segment", () => {
      const result = applyAutoTerrains(route(), [null, null, null]);
      expect(result.segmentTerrains).toEqual(["t-forest", null, null]);
      expect(result.segmentTerrainAuto).toEqual([false, false, true]);
    });

    it("returns the original route when nothing is eligible", () => {
      const manual = {
        points: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
        segmentTerrains: ["t-forest"] as (string | null)[],
      };
      expect(applyAutoTerrains(manual, ["t-swamp"])).toBe(manual);
    });

    it("returns the original route when it has no segments", () => {
      const empty = { points: [{ x: 0, y: 0 }], segmentTerrains: [] as (string | null)[] };
      expect(applyAutoTerrains(empty, ["t-swamp"])).toBe(empty);
    });

    it("preserves a saved route's other fields", () => {
      const saved = createSavedRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }], { name: "Kings road" });
      const result = applyAutoTerrains({ ...saved, segmentTerrains: [null] }, ["t-road"], true);
      expect(result.id).toBe(saved.id);
      expect(result.name).toBe("Kings road");
      expect(result.color).toBe(saved.color);
      expect(result.segmentTerrains).toEqual(["t-road"]);
      expect(result.segmentTerrainAuto).toEqual([true]);
    });
  });
});
