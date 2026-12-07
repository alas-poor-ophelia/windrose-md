/**
 * exportOperations.ts
 * 
 * Functions for exporting map as image.
 * Handles content bounds calculation, rendering to offscreen canvas,
 * and triggering browser download.
 */

// Type-only imports
import type { BoundingBox } from '#types/core/geometry.types';
import type { MapData, MapLayer, StoredViewState } from '#types/core/map.types';
import type { Cell } from '#types/core/cell.types';
import type { Curve } from '#types/core/curve.types';
import type { WallPath } from '#types/core/wallpath.types';
import type { TerrainStroke } from '#types/core/terrainstroke.types';
import type { TileAssignment } from '#types/tiles/tile.types';
import type { TextLabel } from '#types/objects/note.types';
import type { ResolvedTheme } from '#types/settings/settings.types';
import type {
  RenderParams,
  ExportResult,
  ExportImageOptions
} from '#types/core/export.types';
import type { ExtendedGeometry } from '#types/contexts/context.types';
import type { App } from 'obsidian';
import { Platform, TFile } from 'obsidian';

import { allAuthoredCells, getActiveLayer, getExportActiveLayer, getExportGhostLayers, getExportLayers } from './layerAccessor';
import { ladderForAuthoredRungs } from './resizeOperations';
import { HexGeometry } from '../geometry/core/HexGeometry';
import { crossingZoom } from '../geometry/core/lattice';
import type { LadderParams } from '../geometry/core/lattice';
import { deepestAuthoredRungOfLayers, isLadderView } from '../core/lodFlags';
import { homeLevelOf } from '../core/homeLevel';
import { elementVisibleAt, overrideRungFor } from '../geometry/renderers/elementBands';
import type { GeometryLadder } from '../geometry/core/createGeometryLadder';
import { getFontCss } from '../text/fontOptions';
import type { MapMood } from '#types/core/mood.types';
import { applyMoodMatrix, composeMoodMatrix } from '../mood/moodMatrix';
import { isMoodNone } from '../mood/moodNormalize';
import { drawVignette } from '../mood/moodVignette';
import { cellsCoveredByAssignment } from '../assets/tileFootprint';
import { tileArtWorldRect, rotatedArtBounds } from '../geometry/renderers/computeTileDrawPlan';
import { getTileMetadataForRender } from './tileMetadata';
import { renderCanvas } from '../hooks/canvas/useCanvasRenderer';
import { collectPlacedImagePaths } from '../hooks/state/useImagePreloading';
import { getEffectiveSettings, resolveTheme } from '../core/settingsAccessor';
import { pinImage, preloadImage, unpinImage } from '../assets/imageOperations';
import { getResolvedObjectTypes, hasImagePath } from '../objects/objectTypeResolver';

// ===========================================
// Text Label Bounds
// ===========================================

/**
 * Calculate the bounding box of a text label in world coordinates.
 * Uses canvas text measurement API to get accurate bounds.
 */
function getTextLabelBounds(label: TextLabel, ctx: CanvasRenderingContext2D): BoundingBox {
  // Set font for measurement
  const fontSize = label.fontSize || 16;
  const fontFace = label.fontFace || 'sans';
  const fontFamily = getFontCss(fontFace);
  ctx.font = `${fontSize}px ${fontFamily}`;
  
  // Measure text
  const metrics = ctx.measureText(label.content);
  const textWidth = metrics.width;
  
  // Estimate text height (approximation since canvas doesn't provide exact height)
  const textHeight = fontSize * 1.2;
  
  // Text labels use position.x and position.y
  const worldX = label.position.x;
  const worldY = label.position.y;
  
  // Text is positioned at its center point
  const minX = worldX - textWidth / 2;
  const minY = worldY - textHeight / 2;
  const maxX = worldX + textWidth / 2;
  const maxY = worldY + textHeight / 2;
  
  return { minX, minY, maxX, maxY };
}

// ===========================================
// Content Bounds Calculation
// ===========================================

/** Mutable bounds accumulator: grows to cover every box or padded point fed to it. */
class BoundsAccumulator {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  hasContent = false;

  addBox(b: BoundingBox): void {
    // A malformed element (an object saved without a position) measures as NaN,
    // which would poison the whole frame into a 0x0 canvas: skip it.
    if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return;
    this.hasContent = true;
    this.minX = Math.min(this.minX, b.minX);
    this.minY = Math.min(this.minY, b.minY);
    this.maxX = Math.max(this.maxX, b.maxX);
    this.maxY = Math.max(this.maxY, b.maxY);
  }

  addPoint(x: number, y: number, pad = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.addBox({ minX: x - pad, minY: y - pad, maxX: x + pad, maxY: y + pad });
  }

  result(): BoundingBox | null {
    return this.hasContent
      ? { minX: this.minX, minY: this.minY, maxX: this.maxX, maxY: this.maxY }
      : null;
  }
}

/** Storage cell for a col/row (grid) or q/r (hex) position. */
function cellAt(geometry: { type: string }, col: number, row: number): Cell {
  return geometry.type === 'hex'
    ? { q: col, r: row, color: '' }
    : { x: col, y: row, color: '' };
}

/**
 * The ladder an export measures and paints rungs with, or null for a level-0
 * export. Same condition as the render's deep path: a ladder view that is not
 * quarantined (a rotated map renders level 0, so its rungs must not widen the
 * frame either).
 */
function exportLadderFor(mapData: MapData, geometry: ExtendedGeometry): GeometryLadder | null {
  if (!(geometry instanceof HexGeometry)) return null;
  if (!isLadderView(mapData)) return null; // includes the quarantine gate
  return ladderForAuthoredRungs(mapData, geometry);
}

/**
 * World bounds of one placed tile on the geometry of its rung, or null when it
 * has no extent. A snapped tile is bounded by its cell footprint. A freeform
 * stamp keeps main's rule: a square of half-side `cellSize * max(spanW, spanH)
 * * scale / 2` around its world point (the rung's own cellSize on a deep tile),
 * so a classic map frames exactly as it did before the ladder. A stamp with no
 * world point (main produced NaN there) falls back to its drop cell.
 */
function tileBounds(tile: TileAssignment, geometry: { type: string; cellSize: number; getCellBounds(cell: Cell): BoundingBox }): BoundingBox | null {
  if (tile.freeform === true) {
    if (tile.worldX == null || tile.worldY == null) return geometry.getCellBounds(cellAt(geometry, tile.col, tile.row));
    const half = (geometry.cellSize * Math.max(1, tile.spanW ?? 1, tile.spanH ?? 1) * (tile.scale ?? 1)) / 2;
    return { minX: tile.worldX - half, minY: tile.worldY - half, maxX: tile.worldX + half, maxY: tile.worldY + half };
  }
  const acc = new BoundsAccumulator();
  for (const c of cellsCoveredByAssignment(tile)) acc.addBox(geometry.getCellBounds(cellAt(geometry, c.col, c.row)));
  return acc.result();
}

/**
 * Tiles, each on the geometry of the rung it is homed on; rung tiles only when
 * a `ladder` is supplied. With a render `level`, a tile homed on a finer rung
 * is not drawn (tilesByHomeForRung), so it does not widen the frame.
 */
function addTileBounds(acc: BoundsAccumulator, tiles: TileAssignment[], geometry: ExtendedGeometry, ladder: GeometryLadder | null, level?: number): void {
  for (const tile of tiles) {
    const home = homeLevelOf(tile);
    if (home > 0 && ladder === null) continue;
    if (level !== undefined && home > level) continue;
    const bounds = tileBounds(tile, home > 0 && ladder !== null ? ladder.geometryForLevel(home) : geometry);
    if (bounds !== null) acc.addBox(bounds);
  }
}

/** Curves: the control polygon contains a cubic bezier, so its bbox (plus half the stroke) bounds the curve. */
function addCurveBounds(acc: BoundsAccumulator, curves: Curve[]): void {
  for (const curve of curves) {
    const pad = (curve.strokeWidth || 0) / 2;
    acc.addPoint(curve.start[0], curve.start[1], pad);
    for (const seg of curve.segments) {
      acc.addPoint(seg[0], seg[1], pad);
      acc.addPoint(seg[2], seg[3], pad);
      acc.addPoint(seg[4], seg[5], pad);
    }
  }
}

/**
 * Wall/path strips: vertices padded by an estimate of the strip half-width.
 * The true width depends on the strip image height, which is not available
 * here; half a cell times widthScale covers typical packs.
 */
function addWallPathBounds(acc: BoundsAccumulator, wallPaths: WallPath[], cellSize: number): void {
  for (const wp of wallPaths) {
    const pad = (cellSize * (wp.widthScale > 0 ? wp.widthScale : 1)) / 2;
    for (const v of wp.vertices) acc.addPoint(v.x, v.y, pad);
  }
}

/** Terrain brush strokes: flat [x, y, ...] points padded by the brush radius. */
function addTerrainStrokeBounds(acc: BoundsAccumulator, strokes: TerrainStroke[]): void {
  for (const stroke of strokes) {
    const pad = stroke.radius || 0;
    for (let i = 0; i + 1 < stroke.points.length; i += 2) {
      acc.addPoint(stroke.points[i], stroke.points[i + 1], pad);
    }
  }
}

/**
 * Calculate the world-coordinate bounding box of all content on a layer:
 * painted cells, objects, text labels, tiles, curves, wall paths and terrain strokes.
 * Rung (>= 1) cells, objects, labels and tiles are measured with their rung's
 * own geometry and are only included when a `ladder` is supplied; classic maps
 * have none. With a render `level` (deep export), objects and labels count only
 * when the band rule shows them at that level (`elementVisibleAt`, including a
 * per-element `visibleLevels`), and tiles only when homed at or above it.
 * Without a ladder but with `level` 0 (a ladder map painted on the classic
 * path), root elements still go through the band rule.
 */
function calculateContentBounds(
  layer: MapLayer,
  geometry: ExtendedGeometry,
  ladder: GeometryLadder | null = null,
  level?: number
): BoundingBox | null {
  const acc = new BoundsAccumulator();

  // Painted cells: level 0, then every authored rung on its own geometry
  for (const { level, cell } of allAuthoredCells(layer)) {
    if (level === 0) acc.addBox(geometry.getCellBounds(cell));
    else if (ladder !== null) acc.addBox(ladder.geometryForLevel(level).getCellBounds(cell));
  }
  // Without a ladder only root elements are drawn; with a render level, only
  // those the band rule shows there.
  const drawn = (element: { homeLevel?: number }, kind: 'object' | 'label'): boolean => {
    if (ladder === null) return homeLevelOf(element) === 0 && (level === undefined || elementVisibleAt(element, level, kind));
    return level === undefined || elementVisibleAt(element, level, kind);
  };
  for (const obj of layer.objects) {
    if (!drawn(obj, 'object')) continue;
    const home = homeLevelOf(obj);
    acc.addBox(home === 0 || ladder === null ? geometry.getObjectBounds(obj) : ladder.geometryForLevel(home).getObjectBounds(obj));
  }

  // Text labels (need temporary canvas for measurement). World coordinates are
  // shared by every rung; a label homed on a rung counts only with a ladder.
  const labels = layer.textLabels.filter(label => drawn(label, 'label'));
  if (labels.length > 0) {
    const tempCanvas = activeWindow.createEl('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    if (tempCtx) {
      for (const label of labels) acc.addBox(getTextLabelBounds(label, tempCtx));
    }
  }

  addTileBounds(acc, layer.tiles ?? [], geometry, ladder, level);
  addCurveBounds(acc, layer.curves ?? []);
  addWallPathBounds(acc, layer.wallPaths ?? [], geometry.cellSize);
  addTerrainStrokeBounds(acc, layer.terrainStrokes ?? []);

  return acc.result();
}

/**
 * Bounds of map-level (not per-layer) content that has world extent:
 * visible shape overlays, visible regions (hex members) and visible outlines.
 */
function calculateMapLevelBounds(mapData: MapData, geometry: ExtendedGeometry): BoundingBox | null {
  const acc = new BoundsAccumulator();

  for (const shape of mapData.shapeOverlays ?? []) {
    if (shape.visible === false) continue;
    const { x, y } = shape.worldPosition;
    if (shape.shape === 'circle') {
      acc.addPoint(x, y, shape.size);
      continue;
    }
    const hw = shape.halfWidth ?? shape.size;
    const hh = shape.halfHeight ?? shape.size;
    const rot = (((shape.rotation ?? 0) % 180) + 180) % 180;
    if (rot === 0) {
      acc.addBox({ minX: x - hw, minY: y - hh, maxX: x + hw, maxY: y + hh });
    } else if (rot === 90) {
      acc.addBox({ minX: x - hh, minY: y - hw, maxX: x + hh, maxY: y + hw });
    } else {
      acc.addPoint(x, y, Math.hypot(hw, hh));
    }
  }

  for (const region of mapData.regions ?? []) {
    if (region.visible === false) continue;
    for (const hex of region.hexes) acc.addBox(geometry.getCellBounds(cellAt(geometry, hex.x, hex.y)));
  }

  for (const outline of mapData.outlines ?? []) {
    if (outline.visible === false) continue;
    const pad = (outline.lineWidth || 0) / 2;
    for (const v of outline.vertices) acc.addPoint(v.x, v.y, pad);
  }

  return acc.result();
}

/** Union of two optional bounds. */
function unionBounds(a: BoundingBox | null, b: BoundingBox | null): BoundingBox | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY)
  };
}

/**
 * Drawn-art bounds of root tiles: art drawn at its own size (tall props,
 * Dungeondraft objects) or with hex overflow reaches past its cell footprint,
 * which calculateContentBounds measures. Tiles without cached image dims
 * contribute nothing here.
 */
function calculateTileArtBounds(mapData: MapData, layers: MapLayer[], geometry: ExtendedGeometry): BoundingBox | null {
  const tilesets = mapData.tilesets ?? [];
  if (tilesets.length === 0) return null;
  const meta = getTileMetadataForRender();
  const acc = new BoundsAccumulator();
  for (const layer of layers) {
    for (const tile of layer.tiles ?? []) {
      if (homeLevelOf(tile) !== 0) continue;
      const rect = tileArtWorldRect(tile, tilesets, meta, geometry);
      if (rect !== null) acc.addBox(rotatedArtBounds(rect, tile.rotation ?? 0));
    }
  }
  return acc.result();
}

/**
 * World bounds of everything an export of `layers` will draw: per-layer
 * content for each selected layer (rungs included when a `ladder` is given)
 * plus map-level overlays. With `ghosts`, the faded ghost layers the export
 * draws (getExportGhostLayers) are measured too, so a larger floor below is not
 * clipped; a ghost draws no objects or labels, so those do not widen the frame.
 */
function calculateExportBounds(
  mapData: MapData,
  layers: MapLayer[],
  geometry: ExtendedGeometry,
  ladder: GeometryLadder | null = null,
  level?: number,
  ghosts = false
): BoundingBox | null {
  const ghostLayers = ghosts ? getExportGhostLayers(mapData, layers.map(layer => layer.id)).map(ghost => ghost.layer) : [];
  let bounds: BoundingBox | null = null;
  for (const layer of layers) bounds = unionBounds(bounds, calculateContentBounds(layer, geometry, ladder, level));
  // renderGhostLayer draws only a ghost's root cells, whatever level the export
  // renders at, so measure those at the root. Its tiles go through
  // tilesByHomeForRung like any layer's, so they use the real ladder and level.
  for (const layer of ghostLayers) {
    bounds = unionBounds(bounds, calculateContentBounds({ ...layer, objects: [], textLabels: [], tiles: [] }, geometry, null, ladder !== null ? 0 : undefined));
    const tileAcc = new BoundsAccumulator();
    addTileBounds(tileAcc, layer.tiles ?? [], geometry, ladder, level);
    bounds = unionBounds(bounds, tileAcc.result());
  }
  bounds = unionBounds(bounds, calculateTileArtBounds(mapData, [...layers, ...ghostLayers], geometry));
  return unionBounds(bounds, calculateMapLevelBounds(mapData, geometry));
}

/**
 * Theme used for image export: the map's effective theme (global settings
 * with the map's per-map overrides applied), identical to the on-screen one.
 */
function getExportTheme(mapData: MapData): ResolvedTheme {
  return resolveTheme(mapData.settings);
}

// ===========================================
// Canvas Rendering
// ===========================================

/**
 * View state that frames `bounds` on a canvas sized exactly to them.
 *
 * renderCanvas positions content from a center + zoom (calculateViewportOffset),
 * so exporting with the map's live viewState produced a crop of whatever the
 * user was looking at. Zoom is fixed at 1 (bounds are in unzoomed world px);
 * grid centers are expressed in cell units, hex centers in world px.
 */
function exportViewStateForBounds(
  geometry: { type: string; cellSize: number },
  bounds: BoundingBox,
  zoom = 1
): StoredViewState {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  if (geometry.type !== 'hex') {
    return { zoom, center: { x: cx / geometry.cellSize, y: cy / geometry.cellSize } };
  }
  return { zoom, center: { x: cx, y: cy } };
}

/** Render params plus the deep-export terms; all absent on a classic export. */
type LadderRenderParams = RenderParams & { ladder?: GeometryLadder | null; level?: number; zoom?: number };

/** Longest side of a ladder export canvas, in px; well under every browser's canvas limit. */
const MAX_LADDER_EXPORT_SIDE = 8192;

/**
 * Pixel area of one ladder export canvas. WebKit (iPad, iPhone) refuses canvases
 * past about 16.7M px: they come out blank or `toBlob` fails. The export holds
 * two canvases of this size at once (renderMapToCanvas's temp plus the
 * destination), so mobile gets half.
 */
const MAX_LADDER_EXPORT_AREA = 16_000_000;
const MAX_LADDER_EXPORT_AREA_MOBILE = 8_000_000;

function ladderExportAreaCap(): number {
  return Platform.isMobile ? MAX_LADDER_EXPORT_AREA_MOBILE : MAX_LADDER_EXPORT_AREA;
}

/**
 * Export zoom for rung `level`: the rung's crossing zoom, so its cells are at
 * least `minCellPx` wide and crisp, never below 1 (the classic export scale),
 * and scaled back so neither canvas side exceeds MAX_LADDER_EXPORT_SIDE and the
 * canvas area (after rounding each side up) stays within `maxArea`. When a cap
 * bites, the export paints the rung that zoom activates; only crispness is
 * lost. Level 0 is always exactly 1.
 */
function exportZoomForLevel(level: number, params: LadderParams, worldWidth: number, worldHeight: number, maxArea = ladderExportAreaCap()): number {
  if (level <= 0) return 1;
  const wanted = Math.max(1, crossingZoom(level, params));
  const w = Math.max(worldWidth, 1);
  const h = Math.max(worldHeight, 1);
  // For z >= 1, ceil(w*z) * ceil(h*z) <= (w+1)(h+1) z^2, so the cap survives rounding.
  const byArea = Math.sqrt(maxArea / ((w + 1) * (h + 1)));
  return Math.max(1, Math.min(wanted, MAX_LADDER_EXPORT_SIDE / Math.max(w, h), byArea));
}

/**
 * Render map content to a canvas context using the same rendering logic as the main canvas.
 */
function renderMapToCanvas(
  ctx: CanvasRenderingContext2D,
  params: LadderRenderParams,
  options: ExportImageOptions
): void {
  const { mapData, geometry, bounds, width, height, ladder = null, level = 0, zoom = 1 } = params;

  const tempCanvas = activeWindow.createEl('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;

  const theme = getExportTheme(mapData);

  renderCanvas(
    tempCanvas,
    null,
    mapData,
    geometry,
    [],
    {
      isResizeMode: false,
      theme,
      showCoordinates: false,
      layerVisibility: options.visibility,
      exportLayers: options.layers,
      ...(options.ghosts === true ? { exportGhosts: getExportGhostLayers(mapData, options.layers.map(sel => sel.id)) } : {}),
      liveViewState: exportViewStateForBounds(geometry, bounds, zoom),
      // Only a deep export carries a ladder; it draws straight to the canvas.
      ...(ladder !== null ? { ladder, level, bypassSurfaceCache: true } : {})
    }
  );

  ctx.drawImage(tempCanvas, 0, 0);
}

// ===========================================
// Image Export
// ===========================================

/**
 * A ladder map painted on the classic path (level 0, e.g. when the size cap
 * pulls the export down from a deeper rung): the classic draw places every
 * object, label and tile on the root lattice, so keep only the root elements
 * the band rule shows at level 0, matching the frame (kgc.40).
 */
function levelZeroElementsOnly(mapData: MapData): MapData {
  const atZero = (element: { homeLevel?: number }, kind: 'object' | 'label'): boolean =>
    homeLevelOf(element) === 0 && elementVisibleAt(element, 0, kind);
  return {
    ...mapData,
    layers: mapData.layers.map(layer => ({
      ...layer,
      objects: layer.objects.filter(obj => atZero(obj, 'object')),
      textLabels: layer.textLabels.filter(label => atZero(label, 'label')),
      ...(layer.tiles !== undefined ? { tiles: layer.tiles.filter(tile => homeLevelOf(tile) === 0) } : {})
    }))
  };
}

/**
 * The rung a ladder export paints: the requested level, capped at the deepest
 * rung holding content on the exported layers (a deeper rung adds no detail,
 * only pixels), or that deepest rung when no level is requested.
 */
function exportRungFor(requested: number | undefined, deepestAuthored: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return deepestAuthored;
  return Math.max(0, Math.min(Math.floor(requested), deepestAuthored));
}

/** Rows of pixels read back and recoloured at a time, to bound peak memory on a large export. */
const MOOD_BAND_ROWS = 256;

/**
 * Bake a mood into a rendered export: the colour matrix over every pixel (per
 * pixel maths, never ctx.filter), then the vignette framed to the image. The
 * vignette goes last because the live vignette sits outside the colour filter.
 * Does nothing for a None mood.
 */
function applyMoodToCanvas(ctx: CanvasRenderingContext2D, width: number, height: number, mood: MapMood): void {
  if (isMoodNone(mood) || width <= 0 || height <= 0) return;
  const matrix = composeMoodMatrix(mood);
  for (let y = 0; y < height; y += MOOD_BAND_ROWS) {
    const rows = Math.min(MOOD_BAND_ROWS, height - y);
    const band = ctx.getImageData(0, y, width, rows);
    applyMoodMatrix(band.data, matrix);
    ctx.putImageData(band, 0, y);
  }
  drawVignette(ctx, width, height, mood.vignette);
}

/**
 * Export map as PNG image
 */
async function exportMapAsImage(
  mapData: MapData,
  geometry: ExtendedGeometry,
  options: ExportImageOptions
): Promise<Blob> {
  const buffer = options.buffer ?? 20;
  const exportLayers = getExportLayers(mapData, options.layers);

  if (exportLayers.length === 0) {
    throw new Error('Select at least one layer to export.');
  }

  // Every selected layer's objects and labels are drawn; fog comes from the
  // active layer. When the active layer is excluded, re-point the export at the
  // topmost selected layer so an unselected layer's fog never applies.
  const exportActive = getExportActiveLayer(mapData, exportLayers);
  const pointedMapData: MapData = exportActive.id === getActiveLayer(mapData).id
    ? mapData
    : { ...mapData, activeLayerId: exportActive.id };
  // Fog is drawn only when asked for (a player-view export): a GM's map image
  // otherwise shows everything, whatever the editor's fog state.
  const exportMapData: MapData = options.fog === true || !pointedMapData.layers.some(layer => layer.fogOfWar?.enabled === true)
    ? pointedMapData
    : { ...pointedMapData, layers: pointedMapData.layers.map(layer => ({ ...layer, fogOfWar: null })) };

  // Deep export (design 06 s19 item 8): paint the chosen rung (the dialog
  // offers the current one), capped at the deepest rung holding depth content
  // (rung cells or homed elements) on the exported layers; with no choice,
  // that deepest rung. A quarantined or non-ladder map renders level 0 as
  // usual. The frame is measured at the rung that will be painted, so
  // elements the band rule hides there leave no blank margin.
  const ladder = exportLadderFor(mapData, geometry);
  const deepLevel = ladder !== null ? exportRungFor(options.level, deepestAuthoredRungOfLayers(exportLayers)) : 0;
  const frameAt = (level: number): { bounds: BoundingBox; zoom: number } | null => {
    const content = level > 0 && ladder !== null
      ? calculateExportBounds(mapData, exportLayers, geometry, ladder, level, options.ghosts === true)
      : calculateExportBounds(mapData, exportLayers, geometry, null, ladder !== null ? 0 : undefined, options.ghosts === true);
    if (!content) return null;
    const bounds: BoundingBox = {
      minX: content.minX - buffer,
      minY: content.minY - buffer,
      maxX: content.maxX + buffer,
      maxY: content.maxY + buffer
    };
    const zoom = deepLevel > 0 && ladder !== null
      ? exportZoomForLevel(deepLevel, ladder.params, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
      : 1;
    return { bounds, zoom };
  };

  let frame = frameAt(deepLevel);
  if (!frame) {
    throw new Error('Nothing to export. There is nothing to draw on the selected layers.');
  }
  // The caps can pull the zoom below the deepest rung's crossing; then paint the
  // rung that zoom activates, never a finer one whose cells are sub-pixel and
  // whose enumeration over the whole map costs seconds (kgc.20). Re-measure
  // once at that rung, and never paint finer than the re-measured zoom allows.
  let renderLevel = deepLevel > 0 && ladder !== null ? overrideRungFor(ladder, deepLevel, frame.zoom) : 0;
  if (renderLevel !== deepLevel && ladder !== null) {
    const coarser = frameAt(renderLevel);
    if (coarser) {
      frame = coarser;
      if (renderLevel > 0) renderLevel = overrideRungFor(ladder, renderLevel, frame.zoom);
    }
  }
  const renderLadder = renderLevel > 0 ? ladder : null;
  const { bounds: exportBounds, zoom } = frame;

  // Calculate canvas dimensions
  const width = Math.ceil((exportBounds.maxX - exportBounds.minX) * zoom);
  const height = Math.ceil((exportBounds.maxY - exportBounds.minY) * zoom);

  // Create offscreen canvas
  const canvas = activeWindow.createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  
  if (!ctx) {
    throw new Error('Could not create the image. The map may be too large to export.');
  }
  
  // Render map to canvas
  renderMapToCanvas(ctx, {
    mapData: ladder !== null && renderLadder === null ? levelZeroElementsOnly(exportMapData) : exportMapData,
    geometry,
    bounds: exportBounds,
    width,
    height,
    ladder: renderLadder,
    level: renderLevel,
    zoom
  }, options);

  if (options.mood !== undefined) applyMoodToCanvas(ctx, width, height, options.mood);

  // Convert to blob
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Could not create the image. The map may be too large to export.'));
      }
    }, 'image/png');
  });
}

/**
 * Load every image and font the export draws. The renderer reads images from a
 * synchronous cache and skips a miss, and the canvas silently falls back to a
 * default font for one not yet loaded, so a cold map would export with holes.
 * Returns the image paths pinned for the render; the caller unpins them.
 */
async function loadExportAssets(app: App, mapData: MapData, options: ExportImageOptions): Promise<string[]> {
  const paths = collectPlacedImagePaths(mapData);
  const bgPath = mapData.backgroundImage?.path;
  if (bgPath != null && bgPath !== '') paths.add(bgPath);
  if (options.fog === true) {
    const fowImagePath = getEffectiveSettings(mapData.settings).fogOfWarImage;
    if (fowImagePath != null && fowImagePath !== '') paths.add(fowImagePath);
  }
  for (const objType of getResolvedObjectTypes(mapData.mapType, mapData.objectSetId)) {
    if (hasImagePath(objType) && objType.imagePath != null && objType.imagePath !== '') paths.add(objType.imagePath);
  }
  const pinned = [...paths];
  for (const path of pinned) pinImage(path);
  await Promise.all(pinned.map(path => preloadImage(app, path)));

  const fonts = typeof activeDocument !== 'undefined' ? activeDocument.fonts : undefined;
  if (fonts != null) {
    const faces = new Set(['16px rpgawesome', "16px 'Noto Emoji'"]);
    for (const layer of mapData.layers) {
      for (const label of layer.textLabels) faces.add(`16px ${getFontCss(label.fontFace || 'sans')}`);
    }
    // A face that is not installed rejects or resolves empty; either way the render goes on.
    await Promise.all([...faces].map(face => fonts.load(face).catch(() => [])));
  }
  return pinned;
}

/**
 * Where a new export goes: Obsidian's attachment folder (as for a pasted
 * image), never over an existing file.
 */
async function exportImagePath(app: App, name: string): Promise<string> {
  const fileManager = (app as { fileManager?: App['fileManager'] }).fileManager;
  if (fileManager != null && typeof fileManager.getAvailablePathForAttachment === 'function') {
    return fileManager.getAvailablePathForAttachment(name);
  }
  return name;
}

/**
 * Save the exported image into the vault (the attachment folder unless an
 * explicit filename is given).
 */
async function saveMapImageToVault(
  app: App,
  mapData: MapData,
  geometry: ExtendedGeometry,
  options: ExportImageOptions,
  filename?: string
): Promise<ExportResult> {
  let pinned: string[] = [];
  try {
    pinned = await loadExportAssets(app, mapData, options);
    const blob = await exportMapAsImage(mapData, geometry, options);
    
    // Convert blob to array buffer
    const arrayBuffer = await blob.arrayBuffer();
    
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const mapName = (mapData.name ?? '').trim() !== '' ? mapData.name : 'map';
    const safeName = (filename ?? `${mapName}-${timestamp}.png`).replace(/[\\/:*?"<>|]/g, '_');
    const path = filename != null ? safeName : await exportImagePath(app, safeName);

    const existingFile = app.vault.getAbstractFileByPath(path);
    if (existingFile instanceof TFile) {
      await app.vault.modifyBinary(existingFile, arrayBuffer);
    } else {
      await app.vault.createBinary(path, arrayBuffer);
    }

    return { success: true, path };
  } catch (error) {
    console.error('[exportOperations] Export failed:', error);
    return { success: false, error: (error as Error).message };
  } finally {
    for (const path of pinned) unpinImage(path);
  }
}

// ===========================================
// Exports
// ===========================================

export { applyMoodToCanvas, calculateContentBounds, calculateExportBounds, exportLadderFor, exportRungFor, exportZoomForLevel, exportViewStateForBounds, getExportTheme, saveMapImageToVault };
