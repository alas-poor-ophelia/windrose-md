/**
 * moodMatrix Unit Tests
 *
 * Expected values are written out from the Filter Effects spec definitions
 * of feColorMatrix saturate / hueRotate and the warmth gain formula, not
 * computed with the code under test.
 */

import { describe, it, expect } from "vitest";

import {
  IDENTITY, applyMoodMatrix, composeMoodMatrix, hueRotateMatrix, lerpMatrix, multiply,
  saturateMatrix, toFeColorMatrixValues, warmthMatrix,
} from "../../../src/mood/moodMatrix";
import { MOOD_NONE } from "../../../src/mood/moodPresets";
import type { MapMood, MoodMatrix } from "#types/core/mood.types";

/** Filter Effects spec: feColorMatrix type="saturate" */
function specSaturate(s: number): number[] {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
}

/** Filter Effects spec: feColorMatrix type="hueRotate" (a00..a22) */
function specHueRotate(deg: number): number[] {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}

function expectMatrix(actual: MoodMatrix, expected: readonly number[], digits = 9): void {
  expect(actual).toHaveLength(9);
  expected.forEach((v, i) => expect(actual[i]).toBeCloseTo(v, digits));
}

function mood(patch: Partial<MapMood>): MapMood {
  return { ...MOOD_NONE, vignette: { ...MOOD_NONE.vignette }, preset: "custom", ...patch };
}

const LUMA = [0.2126, 0.7152, 0.0722];

describe("saturateMatrix", () => {
  it("matches the spec at s = 0.5", () => {
    expectMatrix(saturateMatrix(0.5), specSaturate(0.5));
  });

  it("saturation -100 gives s = 0: every row is the grey row", () => {
    const m = composeMoodMatrix(mood({ saturation: -100 }));
    const grey = [0.213, 0.715, 0.072];
    expectMatrix(m, [...grey, ...grey, ...grey]);
  });

  it("saturation +100 gives s = 2", () => {
    expectMatrix(composeMoodMatrix(mood({ saturation: 100 })), [
      0.213 + 1.574, 0.715 - 1.43, 0.072 - 0.144,
      0.213 - 0.426, 0.715 + 0.57, 0.072 - 0.144,
      0.213 - 0.426, 0.715 - 1.43, 0.072 + 1.856,
    ]);
  });
});

describe("hueRotateMatrix", () => {
  it.each([30, -25, 90, 180])("matches the spec at %i degrees", deg => {
    expectMatrix(hueRotateMatrix(deg), specHueRotate(deg));
  });

  it("is the identity at 0 degrees", () => {
    expectMatrix(hueRotateMatrix(0), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });
});

describe("warmthMatrix", () => {
  it("warmth +100: gains 1.10, 0.9905, 0.80", () => {
    expectMatrix(warmthMatrix(100), [1.1, 0, 0, 0, 0.9905, 0, 0, 0, 0.8]);
  });

  it("warmth -100: gains 0.90, 1.0095, 1.20", () => {
    expectMatrix(warmthMatrix(-100), [0.9, 0, 0, 0, 1.0095, 0, 0, 0, 1.2]);
  });

  it.each([100, -100, 55])("keeps the Rec.709 luminance of a grey at warmth %i", w => {
    const m = warmthMatrix(w);
    const grey = 0.5;
    const out = [m[0] * grey, m[4] * grey, m[8] * grey];
    const luma = out[0] * LUMA[0] + out[1] * LUMA[1] + out[2] * LUMA[2];
    expect(luma).toBeCloseTo(grey, 4);
  });
});

describe("composeMoodMatrix", () => {
  it("is the identity at defaults", () => {
    expectMatrix(composeMoodMatrix(MOOD_NONE), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it("is W · H · S", () => {
    const m = composeMoodMatrix(mood({ saturation: -30, hue: 20, warmth: 40 }));
    // Written out: S(0.7), H(20), W(0.4), multiplied by hand-rolled loops
    const s = specSaturate(0.7);
    const h = specHueRotate(20);
    const w = [1.04, 0, 0, 0, 1 - 0.0038, 0, 0, 0, 0.92];
    const mul = (a: number[], b: number[]): number[] => {
      const out: number[] = [];
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += a[r * 3 + k] * b[k * 3 + c];
        out.push(sum);
      }
      return out;
    };
    expectMatrix(m, mul(w, mul(h, s)));
  });

  it("multiply by IDENTITY leaves a matrix unchanged", () => {
    const a = specHueRotate(45);
    expectMatrix(multiply(a, IDENTITY), a);
    expectMatrix(multiply(IDENTITY, a), a);
  });
});

describe("applyMoodMatrix", () => {
  it("applies the composed matrix to a pixel and leaves alpha alone", () => {
    const data = new Uint8ClampedArray([200, 100, 50, 128]);
    applyMoodMatrix(data, composeMoodMatrix(mood({ saturation: -100 })));
    const grey = Math.round(0.213 * 200 + 0.715 * 100 + 0.072 * 50); // 117.7 -> 118
    expect(Array.from(data)).toEqual([grey, grey, grey, 128]);
  });

  it("clamps channels to 0..255", () => {
    const data = new Uint8ClampedArray([250, 10, 250, 255]);
    applyMoodMatrix(data, composeMoodMatrix(mood({ saturation: 100 })));
    // r = 1.787*250 - 0.715*10 - 0.072*250 > 255; g = -0.213*250 + 1.285*10 - 0.213*250 < 0
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(0);
    expect(data[3]).toBe(255);
  });

  it("identity leaves pixels unchanged", () => {
    const data = new Uint8ClampedArray([1, 2, 3, 4, 250, 128, 0, 255]);
    applyMoodMatrix(data, IDENTITY);
    expect(Array.from(data)).toEqual([1, 2, 3, 4, 250, 128, 0, 255]);
  });
});

describe("lerpMatrix / toFeColorMatrixValues", () => {
  it("lerps element-wise", () => {
    const a = [2, 0, 0, 0, 2, 0, 0, 0, 2];
    expectMatrix(lerpMatrix(a, IDENTITY, 0.25), [1.75, 0, 0, 0, 1.75, 0, 0, 0, 1.75]);
  });

  it("writes 20 numbers with alpha passed through", () => {
    expect(toFeColorMatrixValues(IDENTITY)).toBe("1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0");
    expect(toFeColorMatrixValues(saturateMatrix(0)).split(" ")).toHaveLength(20);
  });
});
