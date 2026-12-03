/**
 * useViewControls.ts
 *
 * Manages zoom in/out, compass rotation, and recenter-view controls.
 */

import type { HexBounds, MapData, StoredViewState } from '#types/core/map.types';
import type { ExtendedGeometry } from '#types/contexts/context.types';

import { DEFAULTS } from '../../core/dmtConstants';
import { Notice } from 'obsidian';

import { getMaxZoom, hasDepthContent } from '../../core/lodFlags';
import { calculateContentFitView } from '../../geometry/core/contentFitView';
import { calculateFitZoom } from '../../geometry/core/hexMeasurements';
import { offsetToAxial } from '../../geometry/core/offsetCoordinates';
import { screenDeltaToCenterUnits } from '../../geometry/core/viewportMath';




/** Multiplicative zoom-button step (~25% per press). */
const ZOOM_BUTTON_FACTOR = 1.25;

interface UseViewControlsOptions {
  mapData: MapData | null;
  updateMapData: (data: MapData | ((current: MapData) => MapData)) => void;
  handleViewStateChange: (viewState: StoredViewState) => void;
  /** Active geometry instance; needed to compute the content-fit view. */
  geometry: ExtendedGeometry | null;
  /**
   * Returns the canvas's current pixel size, or null if not yet mounted.
   * insetRight: canvas px covered by a drawer floating over the right edge.
   */
  getCanvasSize: () => { width: number; height: number; insetRight?: number } | null;
}

interface UseViewControlsResult {
  handleZoomIn: () => void;
  handleZoomOut: () => void;
  handleCompassClick: () => void;
  handleRecenterView: () => void;
}

/**
 * Fallback "home" view for a hex map with no content to fit: mirrors the
 * default viewState computed at map creation (fileOperations.ts), so an
 * empty map recenters the same place it opened.
 */
function calculateHexHomeView(
  geometry: Extract<ExtendedGeometry, { type: 'hex' }>,
  canvasWidth: number,
  canvasHeight: number
): StoredViewState {
  const bounds: HexBounds | null = geometry.getBounds();

  if (!bounds) {
    return { zoom: DEFAULTS.initialZoom, center: { x: 0, y: 0 } };
  }

  const zoom = calculateFitZoom(geometry.hexSize, geometry.orientation, bounds, canvasWidth, canvasHeight);

  if (bounds.maxRing !== undefined) {
    // Radial (sub-hex) bounds are centered on the origin hex.
    return { zoom, center: { x: 0, y: 0 } };
  }

  const centerCol = Math.floor(bounds.maxCol / 2);
  const centerRow = Math.floor(bounds.maxRow / 2);
  const { q, r } = offsetToAxial(centerCol, centerRow, geometry.orientation);
  const { worldX, worldY } = geometry.hexToWorld(q, r);

  return { zoom, center: { x: worldX, y: worldY } };
}

/**
 * Fallback "home" view for a grid map with no content to fit: mirrors the
 * default viewState computed at map creation (fileOperations.ts).
 */
function calculateGridHomeView(mapData: MapData): StoredViewState {
  const dimensions = mapData.dimensions ?? DEFAULTS.dimensions;
  return {
    zoom: DEFAULTS.initialZoom,
    center: {
      x: Math.floor(dimensions.width / 2),
      y: Math.floor(dimensions.height / 2)
    }
  };
}

function useViewControls({
  mapData,
  updateMapData,
  handleViewStateChange,
  geometry,
  getCanvasSize
}: UseViewControlsOptions): UseViewControlsResult {

  const handleZoomIn = (): void => {
    if (!mapData || !mapData.viewState) return;
    // Multiplicative, so the perceived step is the same at every scale (the wheel
    // already does this); an additive step barely moved a zoomed-in map. A
    // ladder map's ceiling is far above the classic one.
    const newZoom = Math.min(getMaxZoom(mapData), mapData.viewState.zoom * ZOOM_BUTTON_FACTOR);
    handleViewStateChange({
      ...mapData.viewState,
      zoom: newZoom
    });
  };

  const handleZoomOut = (): void => {
    if (!mapData || !mapData.viewState) return;
    const newZoom = Math.max(DEFAULTS.minZoom, mapData.viewState.zoom / ZOOM_BUTTON_FACTOR);
    handleViewStateChange({
      ...mapData.viewState,
      zoom: newZoom
    });
  };

  const handleCompassClick = (): void => {
    if (!mapData) return;
    // Depth content lives on the unrotated lattice; a rotated map leaves the
    // ladder view and would strand it (design 06, s19 item 2).
    if (hasDepthContent(mapData)) {
      new Notice('Rotation is locked while this map has content above level 0.');
      return;
    }
    const rotations = [0, 90, 180, 270];
    updateMapData((prev: MapData) => {
      const currentIndex = rotations.indexOf(prev.northDirection ?? 0);
      const nextIndex = (currentIndex + 1) % rotations.length;
      return { ...prev, northDirection: rotations[nextIndex] ?? 0 };
    });
  };

  const handleRecenterView = (): void => {
    if (!mapData || !geometry) return;

    const measured = getCanvasSize();
    const canvasSize = measured ?? DEFAULTS.canvasSize;
    // Fit to the part of the canvas not under a floating drawer, then move the
    // view centre right by half the covered width so the content sits in the
    // middle of what the user can see. Never let the inset eat most of the canvas.
    const inset = Math.min(Math.max(measured?.insetRight ?? 0, 0), canvasSize.width / 2);
    const width = canvasSize.width - inset;
    const shiftForInset = (view: StoredViewState): StoredViewState => {
      if (inset === 0) return view;
      // Hex maps render unrotated (renderMapData pins their north to 0).
      const north = geometry.type === 'hex' ? 0 : (mapData.northDirection ?? 0);
      const d = screenDeltaToCenterUnits(geometry, inset / 2, 0, view.zoom, north);
      return { ...view, center: { x: view.center.x + d.x, y: view.center.y + d.y } };
    };

    const fitView = calculateContentFitView(mapData, geometry, width, canvasSize.height);
    if (fitView) {
      handleViewStateChange(shiftForInset(fitView));
      return;
    }

    const homeView = geometry.type === 'hex'
      ? calculateHexHomeView(geometry, width, canvasSize.height)
      : calculateGridHomeView(mapData);
    handleViewStateChange(shiftForInset(homeView));
  };

  return { handleZoomIn, handleZoomOut, handleCompassClick, handleRecenterView };
}

export { useViewControls };
