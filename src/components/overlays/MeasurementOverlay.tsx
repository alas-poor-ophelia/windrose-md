/**
 * MeasurementOverlay.tsx
 *
 * Visual overlay for the multi-waypoint distance measurement tool.
 * Draws the committed route as a solid cased line, a dashed preview segment
 * from the last waypoint to the cursor, per-segment distance labels beside
 * their segments, and the running total in a tooltip beside the live end of
 * the route. The overlay is clipped to the visible map area
 * (useVisibleCanvasArea), and the labels are placed inside it.
 *
 * Shapes are drawn in WORLD coordinates inside a group whose transform
 * tracks the live pan/zoom controller (same pattern as RouteLayer) — the
 * in-progress ruler moves with the map mid-gesture instead of freezing at
 * the last committed viewState. Waypoint markers ride counter-scaled
 * sub-groups; labels and tooltip are placed in screen space
 * (overlayPlacement) and re-placed on each live tick.
 */


import { useCallback, useRef, useState } from 'preact/hooks';
import type { RefObject, VNode } from 'preact';
import type { MeasurementPoint } from '#types/hooks/distanceMeasurement.types';
import type { IGeometry } from '#types/core/geometry.types';
import type { MapData } from '#types/core/map.types';
import {
	computeCounterScale,
	computeOverlayMetrics,
	computeWorldTransform,
	counterScaleTransform,
	findCanvasContainer,
	projectWorldPoint,
	useLiveOverlayTransform,
	useLiveViewTick
} from '../../hooks/canvas/useLiveOverlayTransform';
import { useVisibleCanvasArea } from '../../hooks/canvas/useVisibleCanvasArea';
import type { AreaRect } from '../../hooks/canvas/useVisibleCanvasArea';
import { useMapState } from '../../context/MapContext';
import { Z_INDEX } from '../../core/dmtConstants';
import { routeCasingColor } from '../../drawing/colorOperations';
import { measureLabel, placeCursorTooltip, placeSegmentLabels } from './overlayPlacement';

interface MeasurementOverlayProps {
  waypoints: MeasurementPoint[];
  previewTarget: MeasurementPoint | null;
  formattedTotal: string | null;
  /** True Euclidean ("as the crow flies") running total; null hides the suffix */
  formattedEuclideanTotal?: string | null;
  formattedSegments: string[];
  /** Resolved terrain color per segment (null = default measure color) */
  segmentColors?: (string | null)[];
  /** When set, segments are clickable (terrain assignment); coords are container-relative */
  /** `atEnd`: the click landed in the segment's end cell (a double-click on that waypoint) */
  onSegmentClick?: (segmentIndex: number, x: number, y: number, atEnd: boolean) => void;
  geometry: IGeometry | null;
  mapData: MapData | null;
  canvasRef: RefObject<HTMLCanvasElement> | null;
}

const MEASURE_COLOR = '#c4a57b';
/** In-progress route line width; the casing adds 1 px each side */
const ROUTE_WIDTH = 3;
const LABEL_FONT_PX = 11;
const LABEL_PAD_X = 5;
const LABEL_HEIGHT = 16;
const TOOLTIP_FONT_PX = 13;
const TOOLTIP_HEIGHT = 28;
/** Extra height per wrapped tooltip line */
const TOOLTIP_LINE = 17;
const FONT_FAMILY = 'var(--font-interface, -apple-system, BlinkMacSystemFont, sans-serif)';

interface WorldPoint {
  x: number;
  y: number;
}

const MeasurementOverlay = ({
  waypoints,
  previewTarget,
  formattedTotal,
  formattedEuclideanTotal,
  formattedSegments,
  segmentColors,
  onSegmentClick,
  geometry,
  mapData,
  canvasRef
}: MeasurementOverlayProps): VNode | null => {
  const { viewController } = useMapState();
  const svgRef = useRef<SVGSVGElement | null>(null);
  // The svg mounts after the first render when the canvas is not ready yet;
  // the visible-area hook re-measures once it exists
  const [svgMounted, setSvgMounted] = useState(false);
  const attachSvg = useCallback((el: SVGSVGElement | null): void => {
    svgRef.current = el;
    setSvgMounted(el != null);
  }, []);
  const worldGroupRef = useRef<SVGGElement | null>(null);

  const northDirection = mapData?.northDirection ?? 0;

  // Mid-gesture pan/zoom ticks rewrite the group transform imperatively;
  // the screen-space labels re-render on the same ticks
  useLiveOverlayTransform({ groupRef: worldGroupRef, canvasRef, geometry, northDirection, viewController });
  useLiveViewTick(viewController);
  // The part of the map the user can see: the overlay is clipped to it, and
  // the labels are kept inside it
  const visibleArea = useVisibleCanvasArea(svgRef, waypoints.length > 0 && svgMounted);

  // The hex/cell-count total, with the straight-line length of the drawn
  // path appended when it differs (not start-to-end: a bent route measures
  // along its bends). A straight route makes the two agree, so it is left off.
  const euclidean = formattedEuclideanTotal ?? '';
  const repeatsTotal = formattedTotal === euclidean || (formattedTotal?.endsWith(`(${euclidean})`) ?? false);
  const totalDisplay = formattedTotal != null && euclidean !== '' && !repeatsTotal
    ? `${formattedTotal} · ${euclidean} as drawn`
    : formattedTotal;

  if (waypoints.length === 0 || !geometry || !mapData?.viewState || !canvasRef?.current) {
    return null;
  }

  const canvas = canvasRef.current;
  const metrics = computeOverlayMetrics(canvas);
  const container = findCanvasContainer(canvas);
  if (!metrics || !container) return null;

  // Render from the LIVE viewState (matches the canvas mid-gesture; equals
  // the committed mapData.viewState otherwise)
  const viewState = viewController?.getLive() ?? mapData.viewState;
  const worldTransform = computeWorldTransform(viewState, geometry, northDirection, metrics);
  const counterScale = computeCounterScale(viewState.zoom, metrics.displayScale);
  const toScreen = (p: WorldPoint): WorldPoint =>
    projectWorldPoint(viewState, geometry, northDirection, metrics, p.x, p.y);

  const toWorld = (point: MeasurementPoint): WorldPoint => {
    const c = geometry.getCellCenter(point.x, point.y);
    return { x: c.worldX, y: c.worldY };
  };

  const worldPoints = waypoints.map(toWorld);
  const lastWorld = worldPoints[worldPoints.length - 1];

  // Preview segment ends at the cursor cell when it differs from the last waypoint
  const lastWaypoint = waypoints[waypoints.length - 1];
  const hasPreview = previewTarget != null
    && (previewTarget.x !== lastWaypoint.x || previewTarget.y !== lastWaypoint.y);
  const previewWorld = hasPreview && previewTarget != null ? toWorld(previewTarget) : null;

  const containerWidth = container.clientWidth;
  const containerHeight = container.clientHeight;
  const area: AreaRect = visibleArea ?? { left: 0, top: 0, right: containerWidth, bottom: containerHeight };
  const fontFamily = getComputedStyle(container).getPropertyValue('--font-interface').trim() || 'sans-serif';

  // The readout card floats over the map; the tooltip keeps clear of it
  const cardEl = container.querySelector('.windrose-measure-controls');
  const containerRect = container.getBoundingClientRect();
  const cardRect = cardEl?.getBoundingClientRect();
  const card: AreaRect | null = cardRect != null && cardRect.width > 0 ? {
    left: cardRect.left - containerRect.left - container.clientLeft,
    top: cardRect.top - containerRect.top - container.clientTop,
    right: cardRect.right - containerRect.left - container.clientLeft,
    bottom: cardRect.bottom - containerRect.top - container.clientTop,
  } : null;

  // Running-total tooltip beside the live end of the route, flipped and
  // clamped into the visible area
  const hasTooltip = totalDisplay != null && totalDisplay !== '';
  const tooltipWidthOf = (text: string): number => Math.max(measureLabel(text, TOOLTIP_FONT_PX, fontFamily) + 20, 60);
  let tooltipLines = hasTooltip ? [totalDisplay] : [];
  let tooltipWidth = hasTooltip ? tooltipWidthOf(totalDisplay) : 0;
  // Too wide for a narrow map: the total over the as-drawn length
  if (hasTooltip && formattedTotal != null && totalDisplay !== formattedTotal && tooltipWidth > area.right - area.left - 8) {
    tooltipLines = [formattedTotal, `${euclidean} as drawn`];
    tooltipWidth = Math.max(...tooltipLines.map(tooltipWidthOf));
  }
  const tooltipHeight = TOOLTIP_HEIGHT + (tooltipLines.length - 1) * TOOLTIP_LINE;
  const tooltip = hasTooltip
    ? placeCursorTooltip(toScreen(previewWorld ?? lastWorld), tooltipWidth, tooltipHeight, area, card)
    : null;

  // Inline per-segment labels earn their space once the route has more than
  // one distance in play (2+ segments, or 1 segment plus a live preview)
  const showSegmentLabels = formattedSegments.length >= 2
    || (formattedSegments.length >= 1 && previewWorld != null);
  const screenPoints = worldPoints.map(toScreen);
  const screenSegments: [WorldPoint, WorldPoint][] = screenPoints.slice(0, -1).map((a, i) => [a, screenPoints[i + 1]]);
  if (previewWorld != null) screenSegments.push([screenPoints[screenPoints.length - 1], toScreen(previewWorld)]);
  const segmentLabels = showSegmentLabels
    ? formattedSegments.slice(0, screenPoints.length - 1).map((label, i) => ({
      label,
      a: screenPoints[i],
      b: screenPoints[i + 1],
      w: measureLabel(label, LABEL_FONT_PX, fontFamily) + 2 * LABEL_PAD_X,
      h: LABEL_HEIGHT,
    }))
    : [];
  const obstacles = tooltip != null
    ? [{ left: tooltip.x, top: tooltip.y, right: tooltip.x + tooltipWidth, bottom: tooltip.y + tooltipHeight }]
    : [];
  const labelOrigins = placeSegmentLabels(segmentLabels, screenSegments, obstacles, area);

  // Popup anchor for terrain assignment: container-relative click position
  const containerPoint = (e: MouseEvent): { x: number; y: number } =>
    ({ x: e.clientX - containerRect.left, y: e.clientY - containerRect.top });
  // A click within about one cell of waypoint `index` (the snapped centre):
  // where the second click of a double-click on that waypoint lands
  const isInEndCell = (p: WorldPoint, index: number): boolean => {
    const end = toScreen(worldPoints[index]);
    const neighbour = toScreen(toWorld({ ...waypoints[index], x: waypoints[index].x + 1 }));
    const cellPx = Math.hypot(neighbour.x - end.x, neighbour.y - end.y);
    return Math.hypot(p.x - end.x, p.y - end.y) <= Math.max(cellPx * 0.75, 12);
  };

  // Clip to the visible map: a waypoint scrolled off the map must not draw
  // its line across the edge rail or the drawer
  const clip = `inset(${area.top}px ${containerWidth - area.right}px ${containerHeight - area.bottom}px ${area.left}px)`;

  return (
    <svg
      ref={attachSvg}
      className="windrose-measurement-overlay"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: Z_INDEX.DRAWING_LAYER,
        overflow: 'hidden',
        clipPath: clip
      }}
    >
      <g ref={worldGroupRef} transform={worldTransform}>
        {/* Committed route - one line per segment so terrains can color them.
            A polyline would be simpler but cannot vary stroke per segment.
            Each line sits on a contrasting casing so it reads on any paint. */}
        {worldPoints.slice(0, -1).map((a, i) => {
          const b = worldPoints[i + 1];
          const color = segmentColors?.[i] ?? MEASURE_COLOR;
          return (
            <g key={`route-${i}`}>
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={routeCasingColor(color)}
                strokeWidth={ROUTE_WIDTH + 2}
                strokeLinecap="round"
                vector-effect="non-scaling-stroke"
              />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={color}
                strokeWidth={ROUTE_WIDTH}
                strokeLinecap="round"
                vector-effect="non-scaling-stroke"
              />
            </g>
          );
        })}

        {/* Wide transparent hit targets for terrain assignment (touch-friendly).
            Sitting above the canvas, a click here never reaches the waypoint
            handler — assigning terrain does not extend the route. */}
        {onSegmentClick != null && worldPoints.slice(0, -1).map((a, i) => {
          const b = worldPoints[i + 1];
          return (
            <line
              key={`hit-${i}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="transparent"
              strokeWidth={14}
              vector-effect="non-scaling-stroke"
              style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation();
                const p = containerPoint(e);
                onSegmentClick(i, p.x, p.y, isInEndCell(p, i + 1));
              }}
            />
          );
        })}

        {/* Preview segment - dashed from last waypoint to cursor */}
        {previewWorld && (
          <>
            <line
              x1={lastWorld.x}
              y1={lastWorld.y}
              x2={previewWorld.x}
              y2={previewWorld.y}
              stroke={routeCasingColor(MEASURE_COLOR)}
              strokeWidth={4}
              strokeDasharray="8,4"
              strokeLinecap="round"
              vector-effect="non-scaling-stroke"
            />
            <line
              x1={lastWorld.x}
              y1={lastWorld.y}
              x2={previewWorld.x}
              y2={previewWorld.y}
              stroke={MEASURE_COLOR}
              strokeWidth={2}
              strokeDasharray="8,4"
              strokeLinecap="round"
              vector-effect="non-scaling-stroke"
            />
          </>
        )}

        {/* Waypoint markers - origin slightly larger; constant screen size */}
        {worldPoints.map((p, i) => (
          <g
            key={i}
            data-counter-scale-x={p.x}
            data-counter-scale-y={p.y}
            transform={counterScaleTransform(p.x, p.y, counterScale)}
          >
            <circle
              cx={0}
              cy={0}
              r={i === 0 ? 8 : 5}
              fill={i === 0 ? 'rgba(196, 165, 123, 0.8)' : 'rgba(196, 165, 123, 0.9)'}
              stroke={routeCasingColor(MEASURE_COLOR)}
              strokeWidth={i === 0 ? 2 : 1.5}
            />
          </g>
        ))}

        {/* Preview cursor marker */}
        {previewWorld && (
          <g
            data-counter-scale-x={previewWorld.x}
            data-counter-scale-y={previewWorld.y}
            transform={counterScaleTransform(previewWorld.x, previewWorld.y, counterScale)}
          >
            <circle
              cx={0}
              cy={0}
              r={5}
              fill="rgba(196, 165, 123, 0.6)"
              stroke={routeCasingColor(MEASURE_COLOR)}
              strokeWidth={1.5}
            />
          </g>
        )}
      </g>

      {/* Screen-space labels: upright, beside their segment, inside the
          visible area (re-placed on every live pan/zoom tick) */}
      {segmentLabels.map(({ label, w, h }, i) => {
        const origin = labelOrigins[i];
        if (origin == null) return null;
        return (
          <g key={`seg-${i}`} className="windrose-measure-segment-label" transform={`translate(${origin.x} ${origin.y})`}>
            <rect width={w} height={h} rx={h / 2} fill="rgba(26, 26, 26, 0.78)" />
            <text
              x={w / 2}
              y={h / 2 + LABEL_FONT_PX * 0.36}
              textAnchor="middle"
              fill="#ffffff"
              fontSize={LABEL_FONT_PX}
              fontFamily={FONT_FAMILY}
              fontWeight="500"
            >
              {label}
            </text>
          </g>
        );
      })}

      {/* Running total tooltip beside the cursor */}
      {tooltip != null && (
        <g className="windrose-measure-tooltip" transform={`translate(${tooltip.x} ${tooltip.y})`}>
          <rect
            width={tooltipWidth}
            height={tooltipHeight}
            rx={4}
            fill="rgba(26, 26, 26, 0.95)"
            stroke={MEASURE_COLOR}
            strokeWidth={1}
          />
          <text
            textAnchor="middle"
            fill="#ffffff"
            fontSize={TOOLTIP_FONT_PX}
            fontFamily={FONT_FAMILY}
            fontWeight="500"
          >
            {tooltipLines.map((line, i) => (
              <tspan key={i} x={tooltipWidth / 2} y={TOOLTIP_HEIGHT / 2 + 5 + i * TOOLTIP_LINE}>{line}</tspan>
            ))}
          </text>
        </g>
      )}
    </svg>
  );
};

export { MeasurementOverlay };
