/**
 * RouteLayer.tsx
 *
 * Layer component for saved measurement routes. Renders every saved route
 * as a styled polyline in world space, inside a group whose transform tracks
 * the live pan/zoom controller — routes move with the map mid-gesture, like
 * the canvas itself. Name/distance labels are hidden by default and revealed
 * on hover (mouse) or tap (touch) via container-level hit-testing, so routes
 * never intercept pointer events meant for the canvas. While the measure tool
 * is active, clicking a route opens a menu to edit its name/style, recategorize
 * its terrain from the map, or delete it; all three participate in undo history.
 */

import type { VNode } from 'preact';
import type { ToolId } from '#types/tools/tool.types';
import type { SavedRoute } from '#types/core/map.types';
import type { IGeometry, Point } from '#types/core/geometry.types';

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Menu } from 'obsidian';
import { formatDistance, getEffectiveDistanceSettings } from '../../drawing/distanceOperations';
import {
  applyAutoTerrains,
  computeSegmentDistances,
  distanceToSegment,
  removeSavedRoute,
  sumDistances,
  updateSavedRoute
} from '../../drawing/routeOperations';
import { SaveRouteModal } from '../modals/SaveRouteModal';
import { getEnabledTravelPacks } from '../../travel/travelPackOperations';
import { collectEnabledTerrains, findTerrainById } from '../../travel/travelTimeOperations';
import { useTerrainSampling } from '../../hooks/interactions/useTerrainSampling';
import {
  computeCounterScale,
  computeOverlayMetrics,
  computeWorldTransform,
  counterScaleTransform,
  findCanvasContainer,
  projectWorldPoint,
  useLiveOverlayTransform
} from '../../hooks/canvas/useLiveOverlayTransform';
import { useVisibleCanvasArea } from '../../hooks/canvas/useVisibleCanvasArea';
import type { AreaRect } from '../../hooks/canvas/useVisibleCanvasArea';
import { clampBoxToArea, measureLabel } from '../overlays/overlayPlacement';
import { routeCasingColor } from '../../drawing/colorOperations';
import { getSettings } from '../../core/settingsAccessor';
import { ConfirmModal } from '../../settings/modals/ConfirmModal';
import { Z_INDEX } from '../../core/dmtConstants';
import { useApp } from '../../context/AppContext';
import { useMapState } from '../../context/MapContext';

/** Geometry surface for cell→world conversion */
interface RouteGeometry extends IGeometry {
  cellSize: number;
}

/** Hover/tap hit distance from a route line, in CSS pixels */
const REVEAL_HIT_PX = 12;
/** How long a touch tap keeps a route's label revealed */
const TOUCH_REVEAL_MS = 3000;
const LABEL_FONT_PX = 12;
const LABEL_HEIGHT = 18;
const LABEL_PAD_X = 6;
/** Label box centre above its anchor, in CSS px */
const LABEL_RISE = 16;

/** Props for RouteLayer component */
export interface RouteLayerProps {
  /** Current active tool (routes are clickable for edit/delete while measuring) */
  currentTool: ToolId;
  /** Persists saved-route changes (edit and deletion) */
  onSavedRoutesChange?: (routes: SavedRoute[]) => void;
}

const RouteLayer = ({ currentTool, onSavedRoutesChange }: RouteLayerProps): VNode | null => {
  const app = useApp();
  const { mapData, geometry, canvasRef, screenToWorld, viewController, distanceOverrides } = useMapState();

  const svgRef = useRef<SVGSVGElement | null>(null);
  // The svg mounts after the first render when the canvas is not ready yet;
  // the visible-area hook re-measures once it exists
  const [svgMounted, setSvgMounted] = useState(false);
  const attachSvg = useCallback((el: SVGSVGElement | null): void => {
    svgRef.current = el;
    setSvgMounted(el != null);
  }, []);
  const worldGroupRef = useRef<SVGGElement | null>(null);
  const [revealedRouteId, setRevealedRouteId] = useState<string | null>(null);
  const touchRevealTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (touchRevealTimerRef.current != null) window.clearTimeout(touchRevealTimerRef.current);
  }, []);

  const geo = geometry as RouteGeometry | null;
  const savedRoutes = mapData?.savedRoutes;
  const routes = useMemo(() => savedRoutes ?? [], [savedRoutes]);
  const northDirection = mapData?.northDirection ?? 0;

  // Terrain colors resolve against enabled packs; a vanished terrain simply
  // falls back to the route's own color. The same list feeds the automatic
  // categorization the route menu offers (x5l.4).
  const travelPacks = getSettings().travelPacks;
  const enabledPacks = useMemo(() => getEnabledTravelPacks(travelPacks), [travelPacks]);
  const samplerTerrains = useMemo(
    () => collectEnabledTerrains(enabledPacks).map(e => e.terrain),
    [enabledPacks]
  );
  const terrainSampling = useTerrainSampling(samplerTerrains, currentTool === 'measure');

  // Mid-gesture pan/zoom ticks rewrite the group transform imperatively
  useLiveOverlayTransform({ groupRef: worldGroupRef, canvasRef, geometry: geo, northDirection, viewController });
  // Routes are clipped to the visible map, and a revealed label kept inside it
  const visibleArea = useVisibleCanvasArea(svgRef, routes.length > 0 && svgMounted);

  const toWorld = useCallback((point: Point): { x: number; y: number } => {
    if (geo == null) return { x: 0, y: 0 };
    const c = geo.getCellCenter(point.x, point.y);
    return { x: c.worldX, y: c.worldY };
  }, [geo]);

  // Label reveal: container-level hit-testing (never intercepts canvas input).
  // Mouse hover reveals while near a route; a touch tap reveals for a moment.
  useEffect(() => {
    const canvas = canvasRef?.current;
    if (!canvas || !geo || routes.length === 0 || screenToWorld == null) return undefined;
    const container = findCanvasContainer(canvas);
    if (!container) return undefined;

    const routeNear = (clientX: number, clientY: number): string | null => {
      if (viewController?.isGesturing() === true) return null;
      const world = screenToWorld(clientX, clientY);
      if (!world) return null;
      const zoom = viewController?.getLive().zoom ?? mapData?.viewState?.zoom ?? 1;
      const displayScale = computeOverlayMetrics(canvas)?.displayScale ?? 1;
      const threshold = REVEAL_HIT_PX / Math.max(zoom * displayScale, 1e-6);
      for (const route of routes) {
        const pts = route.points.map(toWorld);
        for (let i = 1; i < pts.length; i++) {
          if (distanceToSegment(world.worldX, world.worldY, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= threshold) {
            return route.id;
          }
        }
      }
      return null;
    };

    const handleMove = (e: PointerEvent): void => {
      if (e.pointerType === 'touch') return;
      setRevealedRouteId(routeNear(e.clientX, e.clientY));
    };
    // A touch pointer leaves when the finger lifts: the tap reveal keeps its timer
    const handleLeave = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch') setRevealedRouteId(null);
    };
    const handleDown = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch') return;
      const id = routeNear(e.clientX, e.clientY);
      if (id == null) return;
      setRevealedRouteId(id);
      if (touchRevealTimerRef.current != null) window.clearTimeout(touchRevealTimerRef.current);
      touchRevealTimerRef.current = window.setTimeout(() => setRevealedRouteId(null), TOUCH_REVEAL_MS);
    };

    container.addEventListener('pointermove', handleMove);
    container.addEventListener('pointerleave', handleLeave);
    container.addEventListener('pointerdown', handleDown);
    return () => {
      container.removeEventListener('pointermove', handleMove);
      container.removeEventListener('pointerleave', handleLeave);
      container.removeEventListener('pointerdown', handleDown);
    };
  }, [routes, geo, canvasRef, screenToWorld, viewController, mapData, toWorld]);

  if (routes.length === 0 || !geo || !mapData?.viewState || !canvasRef?.current) {
    return null;
  }

  const metrics = computeOverlayMetrics(canvasRef.current);
  const container = findCanvasContainer(canvasRef.current);
  if (!metrics || !container) return null;

  // Render from the LIVE viewState (matches the canvas mid-gesture; equals
  // the committed mapData.viewState otherwise)
  const viewState = viewController?.getLive() ?? mapData.viewState;
  const worldTransform = computeWorldTransform(viewState, geo, northDirection, metrics);
  const counterScale = computeCounterScale(viewState.zoom, metrics.displayScale);
  const containerWidth = container.clientWidth;
  const containerHeight = container.clientHeight;
  const area: AreaRect = visibleArea ?? { left: 0, top: 0, right: containerWidth, bottom: containerHeight };
  const fontFamily = getComputedStyle(container).getPropertyValue('--font-interface').trim() || 'sans-serif';

  const distanceSettings = getEffectiveDistanceSettings(
    mapData.mapType,
    getSettings(),
    (distanceOverrides ?? null)
  );

  // A measurement in progress owns clicks, so it can run along or across a
  // saved route; the route menu opens only when nothing is being measured
  const interactive = currentTool === 'measure' && (mapData.measurementRoute?.points.length ?? 0) === 0;

  const handleEditRoute = (route: SavedRoute): void => {
    void new SaveRouteModal(app, {
      initial: {
        name: route.name ?? '',
        color: route.color,
        width: route.width,
        showLabel: route.showLabel
      },
      title: 'Edit route',
      submitText: 'Save'
    }).openAndGetValue().then(options => {
      if (options == null) return;
      onSavedRoutesChange?.(updateSavedRoute(mapData.savedRoutes ?? [], route.id, options));
    });
  };

  const handleDeleteRoute = (route: SavedRoute): void => {
    const label = route.name != null && route.name !== '' ? `"${route.name}"` : 'this route';
    void new ConfirmModal(app, {
      message: `Delete ${label} from the map?`,
      confirmText: 'Delete route',
      isDestructive: true
    }).openAndGetValue().then(confirmed => {
      if (!confirmed) return;
      onSavedRoutesChange?.(removeSavedRoute(mapData.savedRoutes ?? [], route.id));
    });
  };

  /**
   * Re-sample every segment of a saved route from the map. Explicit command,
   * so hand-picked segments are overwritten too.
   */
  const handleRecategorizeRoute = (route: SavedRoute): void => {
    // A route saved before per-segment terrain existed carries no
    // segmentTerrains array; seed one so the command is never a dead click.
    const segmentCount = route.points.length - 1;
    const seeded: SavedRoute = route.segmentTerrains?.length === segmentCount
      ? route
      : { ...route, segmentTerrains: Array.from({ length: segmentCount }, (_, i) => route.segmentTerrains?.[i] ?? null) };
    const next = applyAutoTerrains(
      seeded,
      terrainSampling.sampleRoute(route.points),
      true
    );
    if (next === route) return;
    onSavedRoutesChange?.((mapData.savedRoutes ?? []).map(r => (r.id === route.id ? next : r)));
  };

  const handleRouteClick = (route: SavedRoute, event: MouseEvent): void => {
    const menu = new Menu();
    menu.addItem(item => item
      .setTitle('Edit route…')
      .setIcon('pencil')
      .onClick(() => handleEditRoute(route)));
    if (terrainSampling.available && route.points.length >= 2) {
      menu.addItem(item => item
        .setTitle('Reset terrain from map')
        .setIcon('wand-2')
        .onClick(() => handleRecategorizeRoute(route)));
    }
    menu.addItem(item => item
      .setTitle('Delete route')
      .setIcon('trash')
      .onClick(() => handleDeleteRoute(route)));
    menu.showAtMouseEvent(event);
  };

  return (
    <svg
      ref={attachSvg}
      className="windrose-route-layer"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: Z_INDEX.CANVAS_OVERLAY,
        overflow: 'hidden',
        clipPath: `inset(${area.top}px ${containerWidth - area.right}px ${containerHeight - area.bottom}px ${area.left}px)`
      }}
    >
      <g ref={worldGroupRef} transform={worldTransform}>
        {routes.map(route => {
          const worldPoints = route.points.map(toWorld);
          const polylinePoints = worldPoints.map(p => `${p.x},${p.y}`).join(' ');

          const labelParts: string[] = [];
          if (route.name != null && route.name !== '') labelParts.push(route.name);
          if (route.showLabel || labelParts.length === 0) {
            const total = sumDistances(computeSegmentDistances(
              route.points, geo, distanceSettings.gridDiagonalRule
            ));
            labelParts.push(formatDistance(
              total,
              distanceSettings.distancePerCell,
              distanceSettings.distanceUnit,
              distanceSettings.displayFormat
            ));
          }
          const label = labelParts.join(' · ');
          const labelAnchor = worldPoints[Math.floor(worldPoints.length / 2)];
          const revealed = route.id === revealedRouteId;
          // Saved routes are dashed (the in-progress measurement is solid)
          // and cased in a contrasting outline so they read on any paint
          const dash = `${route.width * 3} ${route.width * 2}`;
          const casingWidth = route.width + 2;

          // The label centres above its anchor, slid inside the visible area
          // (an offset from the anchor, so it still follows a live pan).
          // Too wide for the area (a narrow pane), it wraps name over distance.
          let labelShift = { x: 0, y: 0 };
          let labelWidth = 0;
          let labelLines = [label];
          if (revealed && label !== '' && labelAnchor != null) {
            const widthOf = (text: string): number => measureLabel(text, LABEL_FONT_PX, fontFamily) + 2 * LABEL_PAD_X;
            labelWidth = widthOf(label);
            if (labelWidth > area.right - area.left - 8 && labelParts.length > 1) {
              labelLines = labelParts;
              labelWidth = Math.max(...labelParts.map(widthOf));
            }
            const height = labelLines.length * LABEL_HEIGHT;
            const at = projectWorldPoint(viewState, geo, northDirection, metrics, labelAnchor.x, labelAnchor.y);
            const wantX = at.x - labelWidth / 2;
            const wantY = at.y - LABEL_RISE - height / 2;
            const box = clampBoxToArea(wantX, wantY, labelWidth, height, area);
            labelShift = { x: box.x - wantX, y: box.y - wantY };
          }
          const labelHeight = labelLines.length * LABEL_HEIGHT;

          return (
            <g key={route.id}>
              {/* Wide transparent hit target for the edit/delete menu (touch-friendly) */}
              {interactive && (
                <polyline
                  points={polylinePoints}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={Math.max(route.width, 14)}
                  vector-effect="non-scaling-stroke"
                  style={{ pointerEvents: 'visibleStroke', cursor: 'pointer' }}
                  onClick={(e: MouseEvent) => handleRouteClick(route, e)}
                />
              )}
              {/* Per-segment lines when terrain assignments exist (colors
                  preserve the terrain-aware meaning); plain polyline otherwise */}
              {route.segmentTerrains?.some(t => t != null) === true
                ? worldPoints.slice(0, -1).map((a, i) => {
                  const b = worldPoints[i + 1];
                  const terrain = findTerrainById(enabledPacks, route.segmentTerrains?.[i]);
                  const color = terrain?.color ?? route.color;
                  return (
                    <g key={`${route.id}-seg-${i}`} opacity={0.9}>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={b.x}
                        y2={b.y}
                        stroke={routeCasingColor(color)}
                        strokeWidth={casingWidth}
                        strokeDasharray={dash}
                        strokeLinecap="round"
                        vector-effect="non-scaling-stroke"
                      />
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={b.x}
                        y2={b.y}
                        stroke={color}
                        strokeWidth={route.width}
                        strokeDasharray={dash}
                        strokeLinecap="round"
                        vector-effect="non-scaling-stroke"
                      />
                    </g>
                  );
                })
                : (
                  <g opacity={0.9}>
                    <polyline
                      points={polylinePoints}
                      fill="none"
                      stroke={routeCasingColor(route.color)}
                      strokeWidth={casingWidth}
                      strokeDasharray={dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vector-effect="non-scaling-stroke"
                    />
                    <polyline
                      points={polylinePoints}
                      fill="none"
                      stroke={route.color}
                      strokeWidth={route.width}
                      strokeDasharray={dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vector-effect="non-scaling-stroke"
                    />
                  </g>
                )}
              {revealed && label !== '' && labelAnchor != null && (
                <g
                  data-counter-scale-x={labelAnchor.x}
                  data-counter-scale-y={labelAnchor.y}
                  transform={counterScaleTransform(labelAnchor.x, labelAnchor.y, counterScale)}
                >
                  <g transform={`translate(${labelShift.x - labelWidth / 2} ${labelShift.y - LABEL_RISE - labelHeight / 2})`}>
                    <rect width={labelWidth} height={labelHeight} rx={LABEL_HEIGHT / 2} fill="rgba(26, 26, 26, 0.85)" />
                    <text
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize={LABEL_FONT_PX}
                      fontFamily="var(--font-interface, -apple-system, BlinkMacSystemFont, sans-serif)"
                      fontWeight="500"
                    >
                      {labelLines.map((line, i) => (
                        <tspan key={i} x={labelWidth / 2} y={(i + 0.5) * LABEL_HEIGHT + LABEL_FONT_PX * 0.36}>{line}</tspan>
                      ))}
                    </text>
                  </g>
                </g>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
};

export { RouteLayer };
