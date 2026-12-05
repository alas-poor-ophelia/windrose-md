/**
 * moodVignette.ts
 *
 * The screen-space vignette: an elliptical farthest-corner radial gradient
 * centred on the viewport, transparent inside and the vignette colour at
 * the edge. Live it is a CSS gradient over the viewport (vignetteCss); the
 * export draws the same gradient framed to the exported image
 * (drawVignette). Every stop has the same RGB, so premultiplied and
 * straight interpolation agree.
 */

import type { MapMoodVignette } from '#types/core/mood.types';

interface VignetteStop {
  /** Percent of the gradient radius, 0..100 */
  offset: number;
  /** 0..1 */
  alpha: number;
}

interface VignetteStops {
  rgb: readonly [number, number, number];
  stops: readonly [VignetteStop, VignetteStop, VignetteStop];
}

function parseRgb(color: string): readonly [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** The gradient's colour and three stops, or null when there is no vignette */
function vignetteStops(v: MapMoodVignette): VignetteStops | null {
  if (!(v.strength > 0)) return null;
  const a = (Math.min(100, v.strength) / 100) * 0.92;
  const rr = 96 - v.size * 0.6;
  const f = 8 + v.softness * 0.5;
  const s0 = Math.max(0, rr - f);
  const s1 = Math.min(100, rr + 0.35 * f + 4);
  const mid = (s0 + s1) / 2;
  return {
    rgb: parseRgb(v.color),
    stops: [
      { offset: s0, alpha: 0 },
      { offset: mid, alpha: 0.4 * a },
      { offset: s1, alpha: a },
    ],
  };
}

function round(v: number, places: number): number {
  const k = 10 ** places;
  return Math.round(v * k) / k;
}

function rgba(rgb: readonly [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${round(alpha, 3)})`;
}

/** CSS background for the live vignette, or null when there is none */
function vignetteCss(v: MapMoodVignette): string | null {
  const g = vignetteStops(v);
  if (g == null) return null;
  const stops = g.stops.map(s => `${rgba(g.rgb, s.alpha)} ${round(s.offset, 2)}%`).join(', ');
  return `radial-gradient(ellipse farthest-corner at 50% 50%, ${stops})`;
}

/**
 * Draw the vignette over a w×h canvas, matching the CSS ellipse
 * farthest-corner gradient: radii w/√2 and h/√2, drawn as a circle of
 * radius w/√2 in a space scaled by h/w vertically.
 */
function drawVignette(ctx: CanvasRenderingContext2D, w: number, h: number, v: MapMoodVignette): void {
  const g = vignetteStops(v);
  if (g == null || w <= 0 || h <= 0) return;
  ctx.save();
  try {
    ctx.translate(w / 2, h / 2);
    ctx.scale(1, h / w);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, w / Math.SQRT2);
    for (const stop of g.stops) gradient.addColorStop(stop.offset / 100, rgba(g.rgb, stop.alpha));
    ctx.fillStyle = gradient;
    ctx.fillRect(-w / 2, -w / 2, w, w);
  } finally {
    ctx.restore();
  }
}

export { vignetteStops, vignetteCss, drawVignette };
