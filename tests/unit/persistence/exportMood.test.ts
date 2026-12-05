/**
 * exportOperations: applyMoodToCanvas bakes a mood into an export in bands of
 * rows (per-pixel matrix, then the vignette), and does nothing for None.
 *
 * Expected colours are worked out by hand from the feColorMatrix saturate
 * definition (Filter Effects) and the warmth gains, on a pixel whose three
 * channels differ, so a missing, transposed or channel-swapped matrix fails.
 */

import { describe, it, expect, vi } from "vitest";

import type { MapMood } from "#types/core/mood.types";
import { applyMoodToCanvas } from "../../../src/persistence/exportOperations";
import { MOOD_PRESETS } from "../../../src/mood/moodPresets";

type Rgba = [number, number, number, number];

/** A non-grey pixel with a non-opaque alpha */
const PIXEL: Rgba = [200, 100, 50, 128];

function customMood(patch: Partial<Pick<MapMood, "saturation" | "warmth" | "hue">>, vignetteStrength: number): MapMood {
  return {
    preset: "custom",
    saturation: 0,
    warmth: 0,
    hue: 0,
    ...patch,
    vignette: { strength: vignetteStrength, size: 50, softness: 60, color: "#000000" }
  };
}

function fakeCtx(width: number, height: number) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(PIXEL, i);
  const getImageData = vi.fn((_x: number, y: number, w: number, h: number) => ({
    data: pixels.slice(y * width * 4, (y + h) * width * 4),
    width: w,
    height: h
  }));
  const putImageData = vi.fn((image: { data: Uint8ClampedArray }, _x: number, y: number) => {
    pixels.set(image.data, y * width * 4);
  });
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    getImageData,
    putImageData,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    fillStyle: ""
  };
  const pixelAt = (index: number): number[] => Array.from(pixels.slice(index * 4, index * 4 + 4));
  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, pixelAt, pixelCount: width * height };
}

describe("applyMoodToCanvas", () => {
  it("does nothing for the None mood", () => {
    const { ctx, raw, pixelAt } = fakeCtx(4, 4);
    applyMoodToCanvas(ctx, 4, 4, MOOD_PRESETS.none);
    expect(raw.getImageData).not.toHaveBeenCalled();
    expect(raw.fillRect).not.toHaveBeenCalled();
    expect(pixelAt(0)).toEqual(PIXEL);
  });

  it("recolours every pixel in 256-row bands, then draws the vignette framed to the image", () => {
    const { ctx, raw, pixelAt, pixelCount } = fakeCtx(2, 600);
    applyMoodToCanvas(ctx, 2, 600, customMood({ saturation: -100 }, 50));
    expect(raw.getImageData.mock.calls.map(c => [c[1], c[3]])).toEqual([[0, 256], [256, 256], [512, 88]]);
    expect(raw.putImageData).toHaveBeenCalledTimes(3);
    // saturate(0): every channel becomes 0.213*200 + 0.715*100 + 0.072*50 = 117.7 -> 118; alpha is untouched.
    // Checked in the first band, the middle band and the last row of the short last band.
    const grey = [118, 118, 118, 128];
    expect(pixelAt(0)).toEqual(grey);
    expect(pixelAt(2 * 300)).toEqual(grey);
    expect(pixelAt(pixelCount - 1)).toEqual(grey);
    // The vignette goes on after the last band is written back, centred on the image.
    expect(raw.fillRect).toHaveBeenCalledTimes(1);
    expect(raw.fillRect.mock.invocationCallOrder[0]).toBeGreaterThan(raw.putImageData.mock.invocationCallOrder[2]);
    expect(raw.translate).toHaveBeenCalledWith(1, 300);
  });

  it("applies warmth per channel: red up, blue down, green almost unchanged", () => {
    const { ctx, raw, pixelAt } = fakeCtx(2, 2);
    applyMoodToCanvas(ctx, 2, 2, customMood({ warmth: 100 }, 0));
    // Gains at +100: red x1.10, green x0.9905, blue x0.80 -> 220, 99.05 -> 99, 40.
    expect(pixelAt(0)).toEqual([220, 99, 40, 128]);
    expect(pixelAt(3)).toEqual([220, 99, 40, 128]);
    // Strength 0: no vignette is drawn.
    expect(raw.fillRect).not.toHaveBeenCalled();
  });
});
