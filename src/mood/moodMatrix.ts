/**
 * moodMatrix.ts
 *
 * The mood's colour step as one 3x3 matrix (row-major), M = W · H(hue) · S,
 * applied to a column vector [r, g, b] in sRGB values without clamping
 * between the parts. S and H are the saturate and hueRotate matrices of
 * feColorMatrix (Filter Effects spec); W is a per-channel warmth gain that
 * leaves Rec.709 luminance of a grey unchanged. The live SVG filter and the
 * export's per-pixel pass both use this one definition.
 */

import type { MapMood, MoodMatrix } from '#types/core/mood.types';

const IDENTITY: MoodMatrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** feColorMatrix type="saturate" with value `s` (0 = grey, 1 = unchanged) */
function saturateMatrix(s: number): MoodMatrix {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
}

/** feColorMatrix type="hueRotate" by `deg` degrees */
function hueRotateMatrix(deg: number): MoodMatrix {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}

/** Warmth gain diag(1 + 0.10t, 1 - 0.0095t, 1 - 0.20t), t = warmth / 100 */
function warmthMatrix(w: number): MoodMatrix {
  const t = w / 100;
  return [1 + 0.1 * t, 0, 0, 0, 1 - 0.0095 * t, 0, 0, 0, 1 - 0.2 * t];
}

/** a · b */
function multiply(a: MoodMatrix, b: MoodMatrix): MoodMatrix {
  const out: number[] = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out.push(a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col]);
    }
  }
  return out;
}

/** The mood's colour matrix W · H(hue) · S(1 + saturation / 100) */
function composeMoodMatrix(m: MapMood): MoodMatrix {
  return multiply(warmthMatrix(m.warmth), multiply(hueRotateMatrix(m.hue), saturateMatrix(1 + m.saturation / 100)));
}

/** a + (b - a) · t, element-wise (exact crossfade: the filter is linear) */
function lerpMatrix(a: MoodMatrix, b: MoodMatrix, t: number): MoodMatrix {
  return a.map((v, i) => v + (b[i] - v) * t);
}

function formatNumber(v: number): string {
  const rounded = Math.round(v * 1e6) / 1e6;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** The 20 `values` of a feColorMatrix type="matrix" (alpha passes through) */
function toFeColorMatrixValues(m: MoodMatrix): string {
  const values = [
    m[0], m[1], m[2], 0, 0,
    m[3], m[4], m[5], 0, 0,
    m[6], m[7], m[8], 0, 0,
    0, 0, 0, 1, 0,
  ];
  return values.map(formatNumber).join(' ');
}

/**
 * Apply `m` in place to RGBA pixel data (straight alpha, as ImageData and
 * feColorMatrix both use). Alpha is unchanged; the clamped array clamps
 * and rounds each channel.
 */
function applyMoodMatrix(data: Uint8ClampedArray, m: MoodMatrix): void {
  const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = m;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    data[i] = m0 * r + m1 * g + m2 * b;
    data[i + 1] = m3 * r + m4 * g + m5 * b;
    data[i + 2] = m6 * r + m7 * g + m8 * b;
  }
}

export {
  IDENTITY,
  saturateMatrix,
  hueRotateMatrix,
  warmthMatrix,
  multiply,
  composeMoodMatrix,
  lerpMatrix,
  toFeColorMatrixValues,
  applyMoodMatrix,
};
