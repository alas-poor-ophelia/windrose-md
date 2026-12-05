/**
 * tileRenderer.ts
 *
 * Renders tile images on the canvas with Baumgart-style z-sorting: tiles are
 * sorted back to front by WORLD y (then world x), so southern tiles paint over
 * northern ones and overflow art composites correctly.
 *
 * Composes three modules (re-exported below so importers are unchanged):
 *   computeTileDrawPlan - pure ordering / rect / orientation / entry lookup
 *   regionFillRenderer  - seamless terrain region fills (cells + strokes)
 *   canvasBlur          - blur probes, strategies and scratch canvases
 */

import type { TileAssignment, TilesetDef } from '#types/tiles/tile.types';

import { resolveTileRender } from '../../assets/tileRenderResolution';
import { getRenderSource } from '../../assets/imageOperations';
import { getTileMetadataForRender } from '../../persistence/tileMetadata';
import { CAN_SET_PATTERN_TRANSFORM, shadowBlurImage, pyramidLevels, pyramidBlurImage, canvasBlurCapabilities, releaseTileScratchCanvases } from './canvasBlur';
import { renderRegionFills, computeRegionPatternTransform, regionFeatherPx } from './regionFillRenderer';
import type { RegionGroup } from './regionFillRenderer';
import { sortTilesForRendering, calculateTileDrawRect, tileOrientationAdaptation, makeEntryLookup, planTileArtRect } from './computeTileDrawPlan';
import type { TileGeometry, TileViewState, TileRenderOptions } from './computeTileDrawPlan';
import { hexClipPathString, tileClipHexes, unionHexClipPath } from './tileClipRegion';

/** Draw/source width ratio above which a tile draw counts as an upscale and
 *  gets imageSmoothingQuality 'high' instead of the default bilinear 'low'. */
const UPSCALE_HQ_THRESHOLD = 1.25;

/** Intrinsic pixel width of a draw source (image natural width, else canvas width). */
function sourceWidth(src: HTMLImageElement | HTMLCanvasElement): number {
  return 'naturalWidth' in src && src.naturalWidth > 0 ? src.naturalWidth : src.width;
}


// ===========================================
// Main Render Function
// ===========================================

/**
 * Render tile images onto the canvas with z-sorted overflow.
 */
function renderTiles(
  ctx: CanvasRenderingContext2D,
  tiles: TileAssignment[],
  tilesets: TilesetDef[],
  geometry: TileGeometry,
  viewState: TileViewState,
  options?: TileRenderOptions
): void {
  const terrainStrokes = options?.terrainStrokes ?? [];
  if ((tiles == null || tiles.length === 0) && terrainStrokes.length === 0) return;
  if (tilesets == null || tilesets.length === 0) return;
  tiles ??= [];

  const getCachedImage = options?.getCachedImage;
  if (!getCachedImage) return;

  const lookupEntry = makeEntryLookup(tilesets);

  // Per-tile metadata drives render-mode resolution (terrain → seamless region
  // fill vs. discrete cell stamp). Read fresh each frame from the global accessor
  // — same idiom as getTheme() — so it stays live without a cache-version dance.
  const metaStore = options?.tileMetadata ?? getTileMetadataForRender();

  const isGrid = geometry.orientation !== 'flat' && geometry.orientation !== 'pointy';

  // Partition by depth tier, then by placement within each tier
  const DEPTH_ORDER = ['ground', 'structure', 'props', 'decoration'] as const;
  const depthBuckets = new Map<string, { fill: TileAssignment[]; overlay: TileAssignment[]; freeform: TileAssignment[] }>();
  // Region (terrain) fills are grouped per (tileset:tile) within each depth tier.
  const regionByDepth = new Map<string, Map<string, RegionGroup>>();
  for (const d of DEPTH_ORDER) {
    depthBuckets.set(d, { fill: [], overlay: [], freeform: [] });
    regionByDepth.set(d, new Map());
  }

  // Region fills only apply to grid maps with a transformable pattern.
  const canRegion = CAN_SET_PATTERN_TRANSFORM && isGrid;
  const hiddenLayers = options?.hiddenLayers;
  for (const t of tiles) {
    const depth = t.depth ?? 'ground';
    if (hiddenLayers != null && hiddenLayers.size > 0 && hiddenLayers.has(depth)) continue;

    // Divert seamless terrain tiles into a grouped region-fill pass.
    if (canRegion && t.freeform !== true) {
      const lookup = lookupEntry(t.tilesetId, t.tileId);
      if (lookup != null) {
        // Resolution chain: per-placement → per-tile metadata → tileset fallback
        // (the tileset tier is temporary, removed once the legacy override UI dies).
        const resolved = resolveTileRender(t, metaStore[lookup.entry.vaultPath], lookup.tileset);
        if (resolved.renderMode === 'region') {
          // Feather participates in the group key: the mask blur is one pass
          // per group, so entries can only share a group when they share a
          // softness. Same feather → cells and strokes still merge seamlessly.
          const key = t.tilesetId + ':' + t.tileId + ':f' + resolved.edgeFeather;
          const groups = regionByDepth.get(depth) ?? regionByDepth.get('ground')!;
          let grp = groups.get(key);
          if (grp == null) {
            grp = {
              tileset: lookup.tileset,
              vaultPath: lookup.entry.vaultPath,
              cells: [],
              strokes: [],
              worldRepeat: resolved.worldRepeat,
              edgeFeather: resolved.edgeFeather,
            };
            groups.set(key, grp);
          }
          grp.cells.push(t);
          continue;
        }
      }
    }

    const bucket = depthBuckets.get(depth) ?? depthBuckets.get('ground')!;
    if (t.freeform === true) bucket.freeform.push(t);
    else if (t.placement === 'overlay') bucket.overlay.push(t);
    else bucket.fill.push(t);
  }

  // Terrain brush strokes join the region pass. They have no cell dependency,
  // so unlike cell region fills they are NOT gated on isGrid — world-anchored
  // pattern transforms work identically on hex (worldToScreen is affine).
  if (CAN_SET_PATTERN_TRANSFORM) {
    for (const s of terrainStrokes) {
      if (s.points.length < 2) continue;
      const depth = s.depth ?? 'ground';
      if (hiddenLayers != null && hiddenLayers.size > 0 && hiddenLayers.has(depth)) continue;
      const lookup = lookupEntry(s.tilesetId, s.tileId);
      if (lookup == null) continue;
      const resolved = resolveTileRender(undefined, metaStore[lookup.entry.vaultPath], lookup.tileset);
      // Per-stroke softness wins over the tile default; feather is part of
      // the group key (one mask blur per group), so a stroke matching a cell
      // fill's feather still merges into that group and blends seamlessly.
      const feather = s.feather ?? resolved.edgeFeather;
      const key = s.tilesetId + ':' + s.tileId + ':f' + feather;
      const groups = regionByDepth.get(depth) ?? regionByDepth.get('ground')!;
      let grp = groups.get(key);
      if (grp == null) {
        grp = {
          tileset: lookup.tileset,
          vaultPath: lookup.entry.vaultPath,
          cells: [],
          strokes: [],
          worldRepeat: resolved.worldRepeat,
          edgeFeather: feather,
        };
        groups.set(key, grp);
      }
      grp.strokes.push(s);
    }
  }

  const previousAlpha = ctx.globalAlpha;
  const opacity = options?.opacity ?? 1;
  const canvasW = options?.canvasWidth ?? 4000;
  const canvasH = options?.canvasHeight ?? 4000;
  const clipToHex = options?.clipToHex === true && !isGrid;
  const deepRoots = !clipToHex && !isGrid && options?.deepRoots != null && options.deepRoots.size > 0 ? options.deepRoots : null;

  const drawCellTile = (tile: TileAssignment): void => {
    const lookup = lookupEntry(tile.tilesetId, tile.tileId);
    if (!lookup) return;

    const { entry, tileset } = lookup;
    const img = getCachedImage(entry.vaultPath);
    if (!img || !img.naturalWidth) return;

    // Convert to screen coordinates
    // Freeform stamps use stored world coordinates directly
    const screen = tile.freeform === true && tile.worldX != null && tile.worldY != null
      ? geometry.worldToScreen(tile.worldX, tile.worldY, viewState.x, viewState.y, viewState.zoom)
      : (() => {
          const world = geometry.hexToWorld(tile.col, tile.row);
          return geometry.worldToScreen(world.worldX, world.worldY, viewState.x, viewState.y, viewState.zoom);
        })();

    // Per-tile art rect: each tile is sized from its own image (natural
    // aspect at the tileset's px-per-cell scale) or fitted to its cell for
    // the tileset's reference family; see planTileArtRect.
    const rect = planTileArtRect(
      tile, tileset, metaStore[entry.vaultPath], img.naturalWidth, img.naturalHeight,
      geometry.orientation, geometry.hexSize, viewState.zoom, screen.screenX, screen.screenY,
    );
    const { centerX, centerY } = rect;

    // Viewport culling on the drawn art (rotation-safe: the half-diagonal of
    // the rect bounds every rotation about its center).
    const reach = Math.hypot(rect.drawWidth, rect.drawHeight) / 2 +
      Math.hypot(rect.drawX + rect.drawWidth / 2 - centerX, rect.drawY + rect.drawHeight / 2 - centerY);
    if (centerX + reach < 0 || centerX - reach > canvasW || centerY + reach < 0 || centerY - reach > canvasH) {
      return;
    }

    // Ladder depth: clip the snapped tile to its home-rung hexagon (screen space,
    // before the rotation transform so the hexagon stays upright). Hex tiles have
    // no multi-cell span (spans resolve on grid only), so one hexagon is the
    // whole footprint.
    // Smart mode instead clips a root tile only where it meets deep content:
    // the union of its hexagon and every neighbour hexagon WITHOUT deep paint.
    let clipPath: string | null = null;
    if (tile.freeform !== true) {
      if (clipToHex) {
        clipPath = hexClipPathString(screen.screenX, screen.screenY, geometry.hexSize * viewState.zoom, geometry.orientation);
      } else if (deepRoots !== null && (tile.homeLevel ?? 0) === 0) {
        const hexes = tileClipHexes(tile.col, tile.row, deepRoots);
        if (hexes !== null) clipPath = unionHexClipPath(hexes, geometry, viewState, geometry.hexSize * viewState.zoom);
      }
    }
    const clipHex = clipPath !== null;
    if (clipPath !== null) {
      ctx.save();
      ctx.clip(new Path2D(clipPath));
    }

    // Apply opacity (per-tile and layer-level)
    const tileOpacity = tile.opacity ?? 1;
    if (opacity < 1 || tileOpacity < 1) {
      ctx.globalAlpha = previousAlpha * opacity * tileOpacity;
    }

    // Apply rotation/flip if needed. Orientation adaptation composes with the
    // user rotation (both are about the cell center, so they commute).
    const totalRotation = (tile.rotation ?? 0) + rect.adaptRotationDeg;
    const needsTransform = totalRotation !== 0 || tile.flipH === true;
    if (needsTransform) {
      ctx.save();
      ctx.translate(centerX, centerY);
      if (totalRotation !== 0) {
        ctx.rotate((totalRotation * Math.PI) / 180);
      }
      if (tile.flipH === true) {
        ctx.scale(-1, 1);
      }
      ctx.translate(-centerX, -centerY);
    }

    // Draw the capped render-source for oversized images (built at load) so the
    // GPU never uploads a full-res 6.5MP+ texture at ordinary zooms; once the
    // draw outgrows the capped copy the original image is used instead.
    const src = getRenderSource(img, Math.abs(rect.drawWidth), Math.abs(rect.drawHeight));
    // Upscaling painted art: the default 'low' quality is plain bilinear and
    // reads as blur at deep zoom; 'high' only for genuine upscales (> 1.25x).
    // Smoothing stays ON (art is painted, not pixel art).
    const srcW = sourceWidth(src);
    const upscale = srcW > 0 && Math.abs(rect.drawWidth) > srcW * UPSCALE_HQ_THRESHOLD;
    const prevQuality = ctx.imageSmoothingQuality;
    if (upscale) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, rect.drawX, rect.drawY, rect.drawWidth, rect.drawHeight);
    if (upscale) ctx.imageSmoothingQuality = prevQuality;

    if (needsTransform) {
      ctx.restore();
    }

    // Restore opacity
    if (opacity < 1 || tileOpacity < 1) {
      ctx.globalAlpha = previousAlpha;
    }

    if (clipHex) {
      ctx.restore();
    }
  };

  // Render in depth order. Within each tier: region fills (back) → cell fills
  // (sorted back→front) → overlays (sorted) → freeform stamps (front).
  for (const d of DEPTH_ORDER) {
    const regionGroups = regionByDepth.get(d);
    if (regionGroups != null && regionGroups.size > 0) {
      renderRegionFills(ctx, regionGroups, geometry, viewState, getCachedImage, previousAlpha * opacity, canvasW, canvasH);
    }
    const bucket = depthBuckets.get(d)!;
    if (bucket.fill.length > 0) {
      for (const tile of sortTilesForRendering(bucket.fill, geometry.orientation)) drawCellTile(tile);
    }
    if (bucket.overlay.length > 0) {
      for (const tile of sortTilesForRendering(bucket.overlay, geometry.orientation)) drawCellTile(tile);
    }
    if (bucket.freeform.length > 0) {
      for (const tile of bucket.freeform) drawCellTile(tile);
    }
  }
}

export { renderTiles, hexClipPathString, sortTilesForRendering, calculateTileDrawRect, computeRegionPatternTransform, regionFeatherPx, shadowBlurImage, pyramidLevels, pyramidBlurImage, canvasBlurCapabilities, tileOrientationAdaptation, releaseTileScratchCanvases };
