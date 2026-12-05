/**
 * overlayPlacement.ts
 *
 * Screen-space placement for the measure tool's map labels, in container CSS
 * px: the running-total tooltip beside the cursor (flips to the other side of
 * the cursor and clamps into the visible map area, clear of the readout card),
 * per-segment distance labels (offset beside their segment, dropped when the
 * segment is too short on screen or both sides hit another label), and a plain clamp
 * for saved-route labels.
 */

import type { AreaRect } from '../../hooks/canvas/useVisibleCanvasArea';

interface ScreenPoint {
  x: number;
  y: number;
}

/** Top-left corner of a placed box */
type BoxOrigin = ScreenPoint;

let measureContext: CanvasRenderingContext2D | null = null;

/** Rendered width of `text` in the interface font, for sizing label boxes */
function measureLabel(text: string, fontPx: number, family: string): number {
  measureContext ??= activeWindow.createEl('canvas').getContext('2d');
  if (measureContext == null) return text.length * fontPx * 0.6;
  measureContext.font = `500 ${fontPx}px ${family}`;
  return measureContext.measureText(text).width;
}

/** Gap kept between a placed box and the area edge */
const EDGE_MARGIN = 4;
/** Tooltip offset from the cursor: right of it, its centre raised above it */
const TOOLTIP_DX = 15;
const TOOLTIP_DY = 30;
/** Clearance between a segment label and its line (line half-width included) */
const LABEL_GAP = 5;
/** Room kept free at each end of a segment for the waypoint dot */
const DOT_CLEARANCE = 9;

const intersects = (a: AreaRect, b: AreaRect): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

const boxAt = (x: number, y: number, w: number, h: number): AreaRect =>
  ({ left: x, top: y, right: x + w, bottom: y + h });

/** Slide a w×h box at (x, y) inside the area; a box larger than the area pins to its top-left. */
function clampBoxToArea(x: number, y: number, w: number, h: number, area: AreaRect): BoxOrigin {
  const maxX = Math.max(area.left + EDGE_MARGIN, area.right - EDGE_MARGIN - w);
  const maxY = Math.max(area.top + EDGE_MARGIN, area.bottom - EDGE_MARGIN - h);
  return {
    x: Math.min(Math.max(x, area.left + EDGE_MARGIN), maxX),
    y: Math.min(Math.max(y, area.top + EDGE_MARGIN), maxY),
  };
}

/**
 * The running-total tooltip: up and to the right of the cursor, flipped left
 * or below when that side runs out of room, moved below the readout card
 * when it would sit under it, then clamped into the area.
 */
function placeCursorTooltip(
  anchor: ScreenPoint,
  w: number,
  h: number,
  area: AreaRect,
  avoid: AreaRect | null
): BoxOrigin {
  let x = anchor.x + TOOLTIP_DX;
  if (x + w > area.right - EDGE_MARGIN) x = anchor.x - TOOLTIP_DX - w;
  let y = anchor.y - TOOLTIP_DY - h / 2;
  const below = anchor.y + TOOLTIP_DY - h / 2;
  if (y < area.top + EDGE_MARGIN) y = below;
  if (avoid != null && intersects(boxAt(x, y, w, h), avoid)) {
    y = intersects(boxAt(x, below, w, h), avoid) ? avoid.bottom + EDGE_MARGIN : below;
  }
  return clampBoxToArea(x, y, w, h, area);
}

/** Whether the segment a→b crosses the box (Liang–Barsky clip). */
function segmentCrossesBox(a: ScreenPoint, b: ScreenPoint, box: AreaRect): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, a.x - box.left], [dx, box.right - a.x],
    [-dy, a.y - box.top], [dy, box.bottom - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

interface SegmentLabelInput {
  a: ScreenPoint;
  b: ScreenPoint;
  /** Label box size in CSS px */
  w: number;
  h: number;
}

/**
 * Places each segment's label box beside its midpoint, offset perpendicular
 * to the line (above it first, then below), so it never sits on its own line.
 * A label is dropped (null) when the segment is too short on screen to hold
 * it between its waypoint dots, or when both sides hit an already placed
 * label or an obstacle (the tooltip), or leave the visible area. A side clear of the route's other
 * segments is preferred.
 */
function placeSegmentLabels(
  labels: SegmentLabelInput[],
  segments: [ScreenPoint, ScreenPoint][],
  obstacles: AreaRect[],
  area: AreaRect
): (BoxOrigin | null)[] {
  const placed: AreaRect[] = [...obstacles];
  return labels.map(({ a, b, w, h }) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) return null;
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    // Extent of the box along the line must fit between the dots
    if (Math.abs(ux) * w + Math.abs(uy) * h + 2 * DOT_CLEARANCE > length) return null;
    // Normal pointing up (or right, for a vertical line)
    let nx = -uy;
    let ny = ux;
    if (ny > 0 || (ny === 0 && nx < 0)) {
      nx = -nx;
      ny = -ny;
    }
    const offset = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + LABEL_GAP;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const sides = [1, -1]
      .map(side => boxAt(mx + side * nx * offset - w / 2, my + side * ny * offset - h / 2, w, h))
      .filter(box => box.left >= area.left && box.top >= area.top && box.right <= area.right && box.bottom <= area.bottom)
      .filter(box => !placed.some(p => intersects(p, box)));
    // A side clear of every route line first; the label's pill keeps it
    // readable over a crossing line when neither side is clear
    const box = sides.find(s => !segments.some(([p, q]) => segmentCrossesBox(p, q, s))) ?? sides[0];
    if (box == null) return null;
    placed.push(box);
    return { x: box.left, y: box.top };
  });
}

export { clampBoxToArea, measureLabel, placeCursorTooltip, placeSegmentLabels };
export type { ScreenPoint };
