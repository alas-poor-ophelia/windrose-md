/**
 * moodVignette Unit Tests
 *
 * Stops written out from the formula: a = strength/100 · 0.92,
 * rr = 96 − size·0.6, f = 8 + softness·0.5, s0 = max(0, rr − f),
 * s1 = min(100, rr + 0.35f + 4), mid = (s0 + s1)/2, alphas 0, 0.4a, a.
 */

import { describe, it, expect, vi } from "vitest";

import { drawVignette, vignetteCss, vignetteStops } from "../../../src/mood/moodVignette";

describe("vignetteStops", () => {
  it("is null at strength 0", () => {
    expect(vignetteStops({ strength: 0, size: 50, softness: 60, color: "#000000" })).toBeNull();
  });

  it("computes stops and alphas for Frost (55/55/65)", () => {
    const g = vignetteStops({ strength: 55, size: 55, softness: 65, color: "#0b1630" });
    // a = 0.506, rr = 63, f = 40.5, s0 = 22.5, s1 = 81.175, mid = 51.8375
    expect(g?.rgb).toEqual([0x0b, 0x16, 0x30]);
    expect(g?.stops[0].offset).toBeCloseTo(22.5, 9);
    expect(g?.stops[1].offset).toBeCloseTo(51.8375, 9);
    expect(g?.stops[2].offset).toBeCloseTo(81.175, 9);
    expect(g?.stops[0].alpha).toBe(0);
    expect(g?.stops[1].alpha).toBeCloseTo(0.2024, 9);
    expect(g?.stops[2].alpha).toBeCloseTo(0.506, 9);
  });

  it.each([
    [100, 0, 0], [100, 100, 100], [1, 0, 100], [100, 100, 0], [50, 50, 50],
  ])("stops stay ordered 0 <= s0 <= mid <= s1 <= 100 (strength %i size %i softness %i)", (strength, size, softness) => {
    const g = vignetteStops({ strength, size, softness, color: "#000000" });
    expect(g).not.toBeNull();
    const [s0, mid, s1] = g!.stops.map(s => s.offset);
    expect(0).toBeLessThanOrEqual(s0);
    expect(s0).toBeLessThanOrEqual(mid);
    expect(mid).toBeLessThanOrEqual(s1);
    expect(s1).toBeLessThanOrEqual(100);
  });

  it("clamps s0 at 0 and s1 at 100", () => {
    // size 100, softness 100: rr = 36, f = 58 -> s0 = max(0, -22) = 0
    expect(vignetteStops({ strength: 50, size: 100, softness: 100, color: "#000000" })?.stops[0].offset).toBe(0);
    // size 0, softness 100: rr = 96, f = 58 -> s1 = min(100, 120.3) = 100
    expect(vignetteStops({ strength: 50, size: 0, softness: 100, color: "#000000" })?.stops[2].offset).toBe(100);
  });
});

describe("vignetteCss", () => {
  it("writes an ellipse farthest-corner gradient", () => {
    expect(vignetteCss({ strength: 100, size: 50, softness: 60, color: "#3a0606" })).toBe(
      // a = 0.92, rr = 66, f = 38, s0 = 28, s1 = 83.3, mid = 55.65
      "radial-gradient(ellipse farthest-corner at 50% 50%, rgba(58, 6, 6, 0) 28%, rgba(58, 6, 6, 0.368) 55.65%, rgba(58, 6, 6, 0.92) 83.3%)"
    );
  });

  it("is null without a vignette", () => {
    expect(vignetteCss({ strength: 0, size: 50, softness: 60, color: "#000000" })).toBeNull();
  });
});

describe("drawVignette", () => {
  it("draws the gradient framed to the image", () => {
    const gradient = { addColorStop: vi.fn() };
    const ctx = {
      save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), fillRect: vi.fn(),
      createRadialGradient: vi.fn(() => gradient), fillStyle: "",
    };
    drawVignette(ctx as unknown as CanvasRenderingContext2D, 400, 200, { strength: 100, size: 50, softness: 60, color: "#000000" });
    expect(ctx.translate).toHaveBeenCalledWith(200, 100);
    expect(ctx.scale).toHaveBeenCalledWith(1, 0.5);
    expect(ctx.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, 400 / Math.SQRT2);
    expect(gradient.addColorStop).toHaveBeenCalledTimes(3);
    expect(gradient.addColorStop.mock.calls[0][0]).toBeCloseTo(0.28, 9);
    expect(ctx.fillRect).toHaveBeenCalledWith(-200, -200, 400, 400);
    expect(ctx.restore).toHaveBeenCalled();
  });
});
