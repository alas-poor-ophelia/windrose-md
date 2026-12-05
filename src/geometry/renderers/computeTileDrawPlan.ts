/**
 * computeTileDrawPlan.ts
 *
 * Pure planning for tile rendering: back-to-front ordering (by world y),
 * draw-rect and art-orientation math, and per-call tile entry resolution.
 * No canvas access. Split out of tileRenderer.ts.
 */

import type { TileAssignment, TilesetDef, FolderTileset, TileMetadataStore, TileMetadataEntry } from '#types/tiles/tile.types';
import type { TerrainStroke } from '#types/core/terrainstroke.types';

import { resolveTileEntryIndexed } from '../../assets/tilesetOperations';
import { resolveTileRender, DEFAULT_STAMP_THRESHOLD, DEFAULT_MIN_STAMP_SCALE } from '../../assets/tileRenderResolution';
import { effectiveSpan } from '../../assets/tileFootprint';
import { DEFAULT_PIXELS_PER_CELL, predictSpan } from '../../assets/spanPredictor';

interface TileGeometry {
  hexToWorld: (q: number, r: number) => { worldX: number; worldY: number };
  worldToScreen: (wx: number, wy: number, ox: number, oy: number, zoom: number) => { screenX: number; screenY: number };
  hexSize: number;
  orientation: string;
}

interface TileViewState {
  x: number;
  y: number;
  zoom: number;
}

interface TileRenderOptions {
  opacity?: number;
  getCachedImage?: (vaultPath: string) => HTMLImageElement | null;
  canvasWidth?: number;
  canvasHeight?: number;
  hiddenLayers?: Set<string>;
  /** Per-tile metadata store for render-mode resolution. Defaults to the global
   *  render accessor (matches the getTheme() idiom); injectable for tests. */
  tileMetadata?: TileMetadataStore;
  /** Terrain brush strokes for the layer — join the region-fill pass so strokes
   *  and cell fills of the same texture share one mask (and one feather). */
  terrainStrokes?: TerrainStroke[];
  /** Ladder depth (level >= 1): clip each snapped hex tile's art to its own
   *  home-rung hexagon, so a parent tile re-drawn under its fine cells reads as
   *  the parent's texture cut to the parent hex. Ignored on grid geometry and
   *  for freeform stamps. Absent/false = today's unclipped draw. */
  clipToHex?: boolean;
  /** Ladder depth (level >= 1), "smart" clip (kgc.26): root keys `${q},${r}`
   *  holding deep content on the active rungs (`deepRootCellKeys`). A snapped
   *  ROOT tile (homeLevel absent/0) with a neighbour in this set is clipped to
   *  the union of its own hexagon and its neighbours NOT in the set; a tile
   *  with no such neighbour draws unclipped. Ignored on grid, for freeform
   *  stamps and deep tiles, and when `clipToHex` is set (whole-hex wins). */
  deepRoots?: ReadonlySet<string>;
  /** Stroke colour for the missing-tile placeholder (a hatched cell outline
   *  where a placed tile's tileset or tile is not registered). Absent = draw
   *  nothing for such tiles, as the image export does. */
  missingPlaceholderColor?: string;
}


const SQRT3 = Math.sqrt(3);

function isFolderTileset(ts: TilesetDef): ts is FolderTileset {
  return !('source' in ts) || ts.source === 'folder';
}


/**
 * Sort tiles back → front by WORLD y ascending (then world x for stability),
 * so southern tiles paint over northern ones — 2.5D overlap art (skirts,
 * rising peaks) composites correctly against every neighbor.
 *
 * Offset rows are NOT a paint order on hex maps: staggered columns put
 * diagonal neighbors half a cell apart in world y yet in the SAME offset row,
 * and the old row-then-col tie-break painted the eastern tile over its
 * southwest neighbor (water over the stone in front of it).
 */
function sortTilesForRendering(
  tiles: TileAssignment[],
  orientation: string
): TileAssignment[] {
  const keys = new Map<TileAssignment, { x: number; y: number }>();
  for (const t of tiles) {
    keys.set(t, orientation === 'flat'
      ? { y: t.row + t.col / 2, x: t.col }
      : orientation === 'pointy'
        ? { y: t.row, x: t.col + t.row / 2 }
        : { y: t.row, x: t.col });
  }
  return [...tiles].sort((a, b) => {
    const ka = keys.get(a);
    const kb = keys.get(b);
    if (ka == null || kb == null) return 0;
    if (ka.y !== kb.y) return ka.y - kb.y;
    return ka.x - kb.x;
  });
}

/**
 * Calculate the draw rectangle for a tile on screen.
 * The tile's hex-area portion is centered on the hex's screen position;
 * overflow extends above/below.
 *
 * Tile images contain hex-shaped artwork in a rectangular bounding box.
 * The tile's tileWidth maps to the hex's width on screen, and the tile's
 * hexHeight maps to the hex's height on screen. Since hex aspect ratios
 * differ from the rectangular tile dimensions, independent X/Y scaling
 * is needed.
 */
function calculateTileDrawRect(
  screenX: number,
  screenY: number,
  tileset: TilesetDef,
  hexSize: number,
  zoom: number,
  orientation: string,
  fitMode?: 'fill' | 'contain',
  spanW = 1,
  spanH = 1
): { drawX: number; drawY: number; drawWidth: number; drawHeight: number } {
  // On-screen cell dimensions (corner-to-corner for hex, edge-to-edge for grid).
  // A multi-cell footprint scales the target box by its UNROTATED span; the
  // caller centers the rect on the footprint center and applies any rotation.
  const isGrid = orientation !== 'flat' && orientation !== 'pointy';
  const hexScreenWidth = (isGrid
    ? hexSize * zoom
    : orientation === 'flat' ? 2 * hexSize * zoom : SQRT3 * hexSize * zoom) * spanW;
  const hexScreenHeight = (isGrid
    ? hexSize * zoom
    : orientation === 'flat' ? SQRT3 * hexSize * zoom : 2 * hexSize * zoom) * spanH;

  const folder = isFolderTileset(tileset) ? tileset : null;
  const hexHeight = folder?.hexHeight ?? tileset.tileHeight;
  const overflowTop = folder?.overflowTop ?? 0;
  // Manual per-tileset vertical nudge (world px, positive raises the art) —
  // the user's final word on seating when auto-detection is a pixel off the
  // art's visual center.
  const artLift = (tileset.artOffsetY ?? 0) * zoom;

  // Manual per-tileset art scale (1 = auto): grows the art about its face
  // center — the only global transform that closes seams BETWEEN neighbors
  // (a translation preserves inter-tile gaps). Multiplies the import-time
  // edge bleed so adjacent tiles' inked borders overlap.
  const artScale = tileset.artScale ?? 1;

  // Independent scale factors:
  // hexWidth (the measured art hexagon, when the art is padded inside a larger
  // image) or tileWidth maps to hex width, hexHeight maps to hex height.
  // On a square grid cell, measured hex art scales uniformly (width-fit): a
  // per-axis fit would squash the hexagon. On hex cells the two factors
  // already agree (hexHeight is derived from hexWidth).
  const scaleX = hexScreenWidth / (tileset.hexWidth ?? tileset.tileWidth) * artScale;
  const scaleY = isGrid && tileset.hexWidth != null ? scaleX : hexScreenHeight / hexHeight * artScale;

  const effectiveFit = fitMode ?? tileset.fitMode ?? 'fill';

  if (effectiveFit === 'contain') {
    // Uniform scaling: preserve aspect ratio, fit within hex bounding box
    const uniformScale = Math.min(scaleX, scaleY);
    const drawWidth = tileset.tileWidth * uniformScale;
    const drawHeight = tileset.tileHeight * uniformScale;

    // Center within the hex bounding box
    const drawX = screenX - drawWidth / 2;
    const hexAreaCenterInTile = overflowTop + hexHeight / 2;
    const drawY = screenY - hexAreaCenterInTile * uniformScale - artLift;

    return { drawX, drawY, drawWidth, drawHeight };
  }

  // 'fill' mode: independent X/Y scaling (original behavior)
  const drawWidth = tileset.tileWidth * scaleX;
  const drawHeight = tileset.tileHeight * scaleY;

  // Position: center the hex-area portion on the hex center
  // The hex area starts at overflowTop pixels from the top of the tile image
  const hexAreaCenterInTile = overflowTop + hexHeight / 2;
  const drawX = screenX - drawWidth / 2;
  const drawY = screenY - hexAreaCenterInTile * scaleY - artLift;

  return { drawX, drawY, drawWidth, drawHeight };
}

/**
 * Pure: how a hex tile's art orientation adapts to the cell orientation.
 * Hexagonal art can only match a hex cell of the same orientation — non-uniform
 * scaling never turns a pointy-top hexagon into a flat-top one. When they
 * differ, the tile is sized in the ART's frame (its own orientation's cell
 * bbox) and rotated ±30° about the cell center so it lands on the cell.
 * Grid maps and unknown art orientations adapt nothing.
 */
function tileOrientationAdaptation(
  mapOrientation: string,
  artOrientation: 'flat' | 'pointy' | undefined
): { sizeOrientation: string; rotationDeg: number } {
  const isHex = mapOrientation === 'flat' || mapOrientation === 'pointy';
  if (!isHex || artOrientation == null || artOrientation === mapOrientation) {
    return { sizeOrientation: mapOrientation, rotationDeg: 0 };
  }
  return { sizeOrientation: artOrientation, rotationDeg: artOrientation === 'pointy' ? 30 : -30 };
}

/**
 * Source px that span one cell width when a tile draws at its own size, or
 * undefined for tilesets that fit every tile into its cell (legacy mapping).
 * Padded hex art: the measured hexagon IS one cell, so the pack's other art
 * (banners, icons) keeps the same scale. Dungeondraft packs: the pack's
 * authoring resolution (256 px per grid cell unless overridden).
 */
function tileArtPxPerCell(tileset: TilesetDef): number | undefined {
  if (tileset.hexWidth != null) return tileset.hexWidth;
  if (tileset.origin === 'dungeondraft') return tileset.pixelsPerCell ?? DEFAULT_PIXELS_PER_CELL;
  return undefined;
}

interface TileArtRect {
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  /** Footprint center the rect is placed on; rotation and flip pivot here. */
  centerX: number;
  centerY: number;
  /** Art-orientation adaptation (±30°) to compose with the tile's rotation. */
  adaptRotationDeg: number;
  /** Drawn at the image's own size (not fitted to its cell), so the art can
   *  reach well past its footprint. */
  natural: boolean;
}

/**
 * Where one placed tile's art lands, before rotation/flip. Pure and linear in
 * (anchor, zoom): pass screen coords and the view zoom for drawing, or world
 * coords and zoom 1 for hit-testing and export bounds.
 *
 * Each tile keeps its own aspect ratio unless it belongs to the tileset's
 * reference family (the images the tileset geometry was measured on) or the
 * placement / tileset asks for an explicit fit:
 *   - padded hex family → its measured hexagon fills the cell
 *   - other art of a hex or Dungeondraft tileset → natural size at the
 *     tileset's px-per-cell scale, centered on its footprint
 *   - anything else → the legacy cell fit, with small images drawn as stamps
 *
 * @param natW/natH the image's natural size (metadata srcW/srcH when no image is loaded)
 */
function planTileArtRect(
  tile: TileAssignment,
  tileset: TilesetDef,
  meta: TileMetadataEntry | undefined,
  natW: number,
  natH: number,
  orientation: string,
  hexSize: number,
  zoom: number,
  anchorX: number,
  anchorY: number,
): TileArtRect {
  const isGrid = orientation !== 'flat' && orientation !== 'pointy';
  const cellScreenW = isGrid ? hexSize * zoom : orientation === 'flat' ? 2 * hexSize * zoom : SQRT3 * hexSize * zoom;
  const cellScreenH = isGrid ? hexSize * zoom : orientation === 'flat' ? SQRT3 * hexSize * zoom : 2 * hexSize * zoom;

  // Multi-cell footprint (grid, snapped tiles only). The rect is sized to the
  // UNROTATED span and centered on the footprint center derived from the
  // EFFECTIVE (rotation-swapped) span; rotating it about that center fills the
  // swapped cell box. 1x1 / hex / freeform tiles stay on the anchor center.
  const resolved = resolveTileRender(tile, meta, tileset);
  const spanW = isGrid && tile.freeform !== true ? resolved.spanW : 1;
  const spanH = isGrid && tile.freeform !== true ? resolved.spanH : 1;
  const eff = spanW > 1 || spanH > 1
    ? effectiveSpan({ spanW, spanH, rotation: tile.rotation })
    : { spanW, spanH };
  const centerX = anchorX + ((eff.spanW - 1) / 2) * cellScreenW;
  const centerY = anchorY + ((eff.spanH - 1) / 2) * cellScreenH;
  const scale = tile.scale ?? 1;

  const pxPerCell = tileArtPxPerCell(tileset);
  const isReferenceFamily = tileset.hexWidth != null && natW === tileset.tileWidth && natH === tileset.tileHeight;
  if (pxPerCell != null && !isReferenceFamily && resolved.renderMode !== 'region' &&
      (tile.fitMode ?? tileset.fitMode) == null && natW > 0 && natH > 0) {
    // Hex-pack art shares the reference family's frame (orientation-adapted
    // on hex maps); Dungeondraft art is measured against the plain cell.
    const adaptFrame = tileset.hexWidth != null
      ? tileOrientationAdaptation(orientation, tileset.artOrientation).rotationDeg !== 0
      : false;
    const cellFrame = adaptFrame ? cellScreenH : cellScreenW;
    if (tileset.hexWidth != null) {
      // Hex pack: the tileset's art scale and nudge move the whole pack with
      // its measured family.
      const unit = cellFrame / pxPerCell * (tileset.artScale ?? 1) * scale;
      const drawWidth = natW * unit;
      const drawHeight = natH * unit;
      const artLift = (tileset.artOffsetY ?? 0) * zoom;
      // Hex art of another size (a taller mountain) keeps the reference
      // family's padding below its face, so it seats on the cell like the
      // family does; other art (banners, icons) centers on the cell.
      const folder = isFolderTileset(tileset) ? tileset : null;
      const refFaceToBottom = folder != null
        ? tileset.tileHeight - (folder.overflowTop ?? 0) - (folder.hexHeight ?? tileset.tileHeight) / 2
        : null;
      const drawY = meta?.hexArt != null && refFaceToBottom != null
        ? centerY + refFaceToBottom * unit - drawHeight - artLift
        : centerY - drawHeight / 2 - artLift;
      return { drawX: centerX - drawWidth / 2, drawY, drawWidth, drawHeight, centerX, centerY, adaptRotationDeg: 0, natural: true };
    }
    let unit = cellFrame / pxPerCell * scale;
    // A footprint the user set (Organize, or a placement) that differs from
    // the one natural size predicts: fit the art into it, keeping its aspect.
    const predicted = predictSpan(natW, natH, pxPerCell);
    if ((spanW > 1 || spanH > 1) && (spanW !== predicted.spanW || spanH !== predicted.spanH)) {
      unit = Math.min(cellScreenW * spanW / natW, cellScreenH * spanH / natH) * scale;
    }
    const drawWidth = natW * unit;
    const drawHeight = natH * unit;
    return { drawX: centerX - drawWidth / 2, drawY: centerY - drawHeight / 2, drawWidth, drawHeight, centerX, centerY, adaptRotationDeg: 0, natural: true };
  }

  // Art-orientation adaptation (hex maps only): mismatched hexagonal art is
  // sized in its own orientation's frame — the transpose of the cell bbox —
  // then rotated ±30° about the cell center by the caller.
  const adapt = tileOrientationAdaptation(orientation, tileset.artOrientation);
  const cellW = (adapt.rotationDeg !== 0 ? cellScreenH : cellScreenW) * spanW;
  const cellH = (adapt.rotationDeg !== 0 ? cellScreenW : cellScreenH) * spanH;

  // Stamp auto-detect for mixed tilesets: an image much smaller than the
  // tileset's declared size is a stamp/object, scaled relative to the
  // tileset's coordinate space so a 55px stamp in a 256px tileset stays small.
  const hexHeight = isFolderTileset(tileset) ? tileset.hexHeight : tileset.tileHeight;
  if (natW > 0 && natH > 0 && tile.fitMode == null) {
    const stampThreshold = tileset.stampThreshold ?? DEFAULT_STAMP_THRESHOLD;
    if (natW / tileset.tileWidth < stampThreshold || natH / hexHeight < stampThreshold) {
      const baseScale = Math.min(cellW / tileset.tileWidth, cellH / hexHeight);
      // Stamps are at least minStampScale of the footprint's smaller dimension.
      const minStampDim = Math.min(cellW, cellH) * (tileset.minStampScale ?? DEFAULT_MIN_STAMP_SCALE);
      const naturalMinDim = Math.min(natW, natH) * baseScale;
      const effectiveScale = (naturalMinDim < minStampDim ? baseScale * (minStampDim / naturalMinDim) : baseScale) * scale;
      const drawWidth = natW * effectiveScale;
      const drawHeight = natH * effectiveScale;
      return { drawX: centerX - drawWidth / 2, drawY: centerY - drawHeight / 2, drawWidth, drawHeight, centerX, centerY, adaptRotationDeg: adapt.rotationDeg, natural: false };
    }
  }

  const rect = calculateTileDrawRect(centerX, centerY, tileset, hexSize, zoom, adapt.sizeOrientation, tile.fitMode, spanW, spanH);
  if (scale === 1) return { ...rect, centerX, centerY, adaptRotationDeg: adapt.rotationDeg, natural: false };
  // Per-tile scale grows the fitted rect about its own center.
  const cx = rect.drawX + rect.drawWidth / 2;
  const cy = rect.drawY + rect.drawHeight / 2;
  const w = rect.drawWidth * scale;
  const h = rect.drawHeight * scale;
  return { drawX: cx - w / 2, drawY: cy - h / 2, drawWidth: w, drawHeight: h, centerX, centerY, adaptRotationDeg: adapt.rotationDeg, natural: false };
}

/**
 * Axis-aligned bounds of a planned rect after the tile's rotation (plus any
 * orientation adaptation) about its footprint center. Flip does not change
 * the bounds.
 */
function rotatedArtBounds(rect: TileArtRect, rotationDeg: number): { minX: number; minY: number; maxX: number; maxY: number } {
  const total = rotationDeg + rect.adaptRotationDeg;
  const pts: Array<[number, number]> = [
    [rect.drawX, rect.drawY],
    [rect.drawX + rect.drawWidth, rect.drawY],
    [rect.drawX, rect.drawY + rect.drawHeight],
    [rect.drawX + rect.drawWidth, rect.drawY + rect.drawHeight],
  ];
  const rad = (total * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [px, py] of pts) {
    const dx = px - rect.centerX;
    const dy = py - rect.centerY;
    const x = rect.centerX + dx * cos - dy * sin;
    const y = rect.centerY + dx * sin + dy * cos;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Geometry a tile's world-space art rect is planned on (grid or hex). */
interface TileArtGeometry {
  type: string;
  cellSize: number;
  hexSize?: number;
  orientation?: string;
  getCellCenter(x: number, y: number): { worldX: number; worldY: number };
}

/**
 * World-space rect of a placed tile's drawn art (zoom 1), sized from the
 * tile's cached natural dims (metadata srcW/srcH). Null when the tile's
 * tileset or dims are unknown; callers then fall back to the cell footprint.
 * `opaqueOnly` shrinks the rect about its center to the image's opaque bounds
 * (metadata opaqueW/opaqueH), for hit-testing padded art.
 */
function tileArtWorldRect(
  tile: TileAssignment,
  tilesets: TilesetDef[],
  metaStore: TileMetadataStore,
  geometry: TileArtGeometry,
  opaqueOnly = false,
): TileArtRect | null {
  const lookup = makeEntryLookup(tilesets)(tile.tilesetId, tile.tileId);
  if (lookup == null) return null;
  const meta = metaStore[lookup.entry.vaultPath];
  if (meta?.srcW == null || meta.srcH == null) return null;
  const isHex = geometry.type === 'hex';
  const orientation = isHex ? (geometry.orientation ?? 'flat') : 'grid';
  const size = isHex ? (geometry.hexSize ?? geometry.cellSize) : geometry.cellSize;
  const anchor = tile.freeform === true && tile.worldX != null && tile.worldY != null
    ? { worldX: tile.worldX, worldY: tile.worldY }
    : geometry.getCellCenter(tile.col, tile.row);
  const rect = planTileArtRect(tile, lookup.tileset, meta, meta.srcW, meta.srcH, orientation, size, 1, anchor.worldX, anchor.worldY);
  if (!opaqueOnly) return rect;
  const fw = meta.opaqueW != null && meta.srcW > 0 ? Math.min(1, meta.opaqueW / meta.srcW) : 1;
  const fh = meta.opaqueH != null && meta.srcH > 0 ? Math.min(1, meta.opaqueH / meta.srcH) : 1;
  const cx = rect.drawX + rect.drawWidth / 2;
  const cy = rect.drawY + rect.drawHeight / 2;
  return { ...rect, drawX: cx - rect.drawWidth * fw / 2, drawY: cy - rect.drawHeight * fh / 2, drawWidth: rect.drawWidth * fw, drawHeight: rect.drawHeight * fh };
}

/** Whether a world point falls inside a tile's drawn (rotated) art rect. */
function artRectContains(rect: TileArtRect, rotationDeg: number, x: number, y: number): boolean {
  // Undo the rotation about the pivot, then test the axis-aligned rect.
  const rad = (-(rotationDeg + rect.adaptRotationDeg) * Math.PI) / 180;
  const dx = x - rect.centerX;
  const dy = y - rect.centerY;
  const lx = rect.centerX + dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = rect.centerY + dx * Math.sin(rad) + dy * Math.cos(rad);
  return lx >= rect.drawX && lx <= rect.drawX + rect.drawWidth && ly >= rect.drawY && ly <= rect.drawY + rect.drawHeight;
}

// ===========================================
// Entry Lookup
// ===========================================

type EntryLookup = (tilesetId: string, tileId: string) => { entry: { vaultPath: string }; tileset: TilesetDef } | undefined;

/**
 * Per-call (tilesetId, tileId) resolver. Entry resolution goes through the
 * shared per-tileset index in tilesetOperations (resolveTileEntry semantics,
 * WeakMap-keyed on each `tiles` array), and the tileset object is read fresh
 * from the array passed in, so render-affecting tileset fields (renderMode,
 * fitMode, artScale, ...) can never be served stale. Replaces the old
 * single-slot module cache that thrashed with two maps open (STRUCT-B-08).
 * Duplicate tileset ids: first tileset that resolves the tile wins, as before.
 */
function makeEntryLookup(tilesets: TilesetDef[]): EntryLookup {
  const byId = new Map<string, TilesetDef[]>();
  for (const ts of tilesets) {
    const list = byId.get(ts.id);
    if (list) list.push(ts); else byId.set(ts.id, [ts]);
  }
  return (tilesetId, tileId) => {
    const candidates = byId.get(tilesetId);
    if (!candidates) return undefined;
    for (const ts of candidates) {
      const entry = resolveTileEntryIndexed(ts, tileId);
      if (entry) return { entry, tileset: ts };
    }
    return undefined;
  };
}


export { SQRT3, isFolderTileset, sortTilesForRendering, calculateTileDrawRect, tileOrientationAdaptation, makeEntryLookup, planTileArtRect, rotatedArtBounds, tileArtWorldRect, artRectContains };
export type { TileGeometry, TileViewState, TileRenderOptions, EntryLookup, TileArtRect, TileArtGeometry };
