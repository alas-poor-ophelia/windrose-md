/**
 * mapRenderer.ts
 *
 * The whole-map canvas render (renderCanvas): background fill, sub-hex
 * backdrop, north rotation, static content through the static-layer cache,
 * then fog of war; selection indicators go on the `chromeCanvas` option when
 * given (the live map: kept out of the mood filter), else on top of `canvas`.
 * Pure (no React); moved
 * from useCanvasRenderer.ts in wave 8 (STRUCT-A-29). The hook owns the rAF
 * scheduling and the cache lifecycle; image export and the hover preview
 * call renderCanvas directly.
 *
 * Lattice ladder (options.ladder non-null): the active rung comes from
 * ladder.activeLevel(zoom) unless options.level overrides it; the static
 * cache keeps one surface per rung (staticLayerCache.ts); the lattice is
 * stroked live before the blit (after it on a map with a background image);
 * objects and text labels draw live per home rung after both (ladderElementPass.ts: elementBands floors and holds, culled
 * to the view) and their selection chrome reads the same banded set. One-shot canvases (previews, export) pass
 * bypassSurfaceCache and draw the static scene directly.
 */

import type {
  RenderCanvas,
  RendererSelectedItem,
  LayerVisibility,
} from '#types/hooks/canvasRenderer.types';

import { getTheme, getEffectiveSettings, resolveShowParentBackdrop } from '../../core/settingsAccessor';
import { recordPaintedView } from '../../core/paintedViewStore';
import { traceZoom } from '../../utils/zoomTraceProbe';
import { renderGridFog } from '../fog/gridFogRenderer';
import { renderHexFog } from '../fog/hexFogRenderer';
import { getFogSettings, clearFogCanvas, renderFog } from '../fog/fogRenderer';
import { renderSelections } from './selectionRenderer';
import { renderShapeOverlaySelections } from './shapeOverlayRenderer';
import { bandedMembersByRung, renderLadderElements, renderLadderSelectionChrome } from './ladderElementPass';
import type { BandedMembers, LadderElementFrame } from './ladderElementPass';
import { createLatticeClipCache, drawLadderLattice } from './latticeRenderer';
import type { LatticeClipCache } from './latticeRenderer';
import type { GeometryLadder } from '../core/createGeometryLadder';
import { recordFrame, recordRebuild, recordPhase } from './ladderTelemetry';
import { canvasIdOf } from './surfaceBudget';
import { isLadderDeveloperMode } from '../../core/lodFlags';
import { isFeatureEnabled } from '../../core/featureFlags';
import { getFontCss } from '../../text/fontOptions';
import { calculateViewportOffset, applyNorthRotation } from '../core/viewportMath';
import { renderSubHexBackdrop } from './subHexBackdropRenderer';
import { getCachedImage, getImageCacheVersion } from '../../assets/imageOperations';
import { getTileMetadataRenderVersion } from '../../persistence/tileMetadata';
import { getSlotOffset, getMultiObjectScale, getObjectsInCell } from '../../objects/hexSlotPositioner';
import { offsetToAxial, axialToOffset } from '../core/offsetCoordinates';
import { getActiveLayer, getRenderLayers, getExportLayers, getActiveBoardId, getBoardBelow } from '../../persistence/layerAccessor';
import { getRenderer } from './layerCellsRenderer';
import { blitStaticContent } from './staticLayerCache';
import type { DrawStaticFn } from './staticLayerCache';
import { drawStaticScene, entityLayers, makeRenderFrame, LADDER_EPOCH } from './staticPasses';
import type { StaticScene } from './staticPasses';

/**
 * The lattice clip path must live as long as the canvas: rebuilding it per frame
 * would enumerate every cell in a padded viewport on every pan step, which is
 * exactly the cost the cache exists to avoid. Keyed by canvas and re-created
 * when the ladder IDENTITY changes (a new map on the same canvas).
 */
const latticeClipCaches = new WeakMap<HTMLCanvasElement, { ladder: GeometryLadder; cache: LatticeClipCache }>();
/** Phase recorder for one-shot ladder canvases: their timings must not pollute the live telemetry. */
const ignorePhase: typeof recordPhase = () => undefined;
/** Last active level painted per canvas, for the crossing flag in telemetry. */
const lastLadderLevels = new WeakMap<HTMLCanvasElement, number>();

/**
 * The raw developer tile-clip knob (`__windroseLadder.tileClip`), or null. A
 * static-key term: renderLadderTiles reads the knob at bake time, so without it
 * a flipped knob kept serving the old surface until a plugin reload.
 */
function ladderTileClipKnob(): unknown {
  if (typeof activeWindow === 'undefined') return null;
  return activeWindow.__windroseLadder?.tileClip ?? null;
}

function clipCacheFor(canvas: HTMLCanvasElement, ladder: GeometryLadder): LatticeClipCache {
  const held = latticeClipCaches.get(canvas);
  if (held !== undefined && held.ladder === ladder) return held.cache;
  const cache = createLatticeClipCache();
  latticeClipCaches.set(canvas, { ladder, cache });
  return cache;
}

const renderCanvas: RenderCanvas = (canvas, fogCanvas, mapData, geometry, selectedItems = [], options = {}) => {
  const { isResizeMode = false, theme = null, showCoordinates = false, layerVisibility = null, adjacentSubHexes = null, adjacentEmptySlots = null, hiddenTileLayers = undefined, draggingWallId = null, subHexPath = null, liveViewState = null, exportLayers = null, exportGhosts = null, ladder = null, level: levelOverride = undefined, bypassSurfaceCache = false, chromeCanvas = undefined } = options;
  if (canvas == null) return;

  // Two gates, on purpose. `ladder !== null` decides WHAT is drawn (rung, lattice,
  // element bands): it is null for classic maps and for previews/export of maps
  // with no authored rung, and those paths are byte-identical to the shipped
  // renderer. `ladderOn` additionally excludes one-shot canvases (previews,
  // export: `bypassSurfaceCache`), which draw the same ladder picture but stay out
  // of the surface cache, the budget's active slot and the live telemetry.
  const ladderOn = ladder !== null && !bypassSurfaceCache;
  // Frame telemetry is measurement, not rendering: recorded only while Developer
  // mode is on (read once per frame), so other users pay no timing cost.
  const telemetryOn = ladderOn && isLadderDeveloperMode();
  const frameStart = telemetryOn ? performance.now() : 0;

  // Normalize selectedItems to array (backward compatibility)
  const itemsArray: RendererSelectedItem[] = Array.isArray(selectedItems) ? selectedItems : (selectedItems != null ? [selectedItems] : []);

  // Default layer visibility
  const visibility: LayerVisibility = layerVisibility ?? { grid: true, objects: true, textLabels: true, hexCoordinates: true, regions: true, outlines: true };

  // Get theme with current settings (use provided theme or fetch global)
  const THEME = theme ?? getTheme();

  // Extract active layer data (supports layer schema v2). activeLayer is the EDIT
  // target (objects/text/fog/selection stay on it); renderLayers is the set of
  // layers whose cells/curves/tiles get COMPOSITED (strata maps = the active
  // board's visible layers; all other maps = just the active layer).
  const activeLayer = getActiveLayer(mapData);
  // Image export overrides the live stack with an explicit layer selection and
  // per-layer opacity; everything else composites the live stack at full opacity.
  const renderLayers = exportLayers != null ? getExportLayers(mapData, exportLayers) : getRenderLayers(mapData);
  const exportOpacityById = exportLayers != null
    ? new Map(exportLayers.map(sel => [sel.id, sel.opacity]))
    : null;
  const isStrata = mapData.layerMode === 'strata';

  // Board-below ghost: when the ACTIVE board opts in, render the floor beneath it
  // at reduced opacity for alignment. Works in both simple and strata modes; only
  // active when the map has a board below the active one (getBoardBelow != null).
  const activeBoard = mapData.boards?.find(b => b.id === getActiveBoardId(mapData)) ?? null;
  const boardBelow = activeBoard?.showBoardBelow === true ? getBoardBelow(mapData, activeBoard.id) : null;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { width, height } = canvas;
  const { northDirection } = mapData;
  // During a gesture the ViewController supplies the live viewState so the canvas
  // transform tracks pan/zoom without setMapData reconciling the tree; otherwise
  // fall back to the committed mapData.viewState.
  const viewState = liveViewState ?? mapData.viewState;
  if (!viewState) return;
  const { zoom, center } = viewState;

  // Lattice ladder: which rung this zoom paints. `level` stays 0 on every classic
  // path, which is the level the static cache has always used.
  // An explicit `level` (export, previews) overrides the zoom's rung.
  const level = ladder !== null ? (levelOverride ?? ladder.activeLevel(zoom)) : 0;
  const crossing = ladderOn && lastLadderLevels.get(canvas) !== level;
  // The surface budget's active slot follows user focus (MapCanvas claims it on
  // focus, pointerdown and wheel), never paint order: a background pane that
  // re-renders must not take protection from the pane the user is driving.
  if (ladderOn) lastLadderLevels.set(canvas, level);

  traceZoom('paint', {
    zoom,
    live: liveViewState != null,
    map: mapData.name ?? '(unnamed)',
    path: subHexPath,
    ring: mapData.hexBounds?.maxRing ?? null
  });
  // Label the canvas with the view this frame paints — snapshot consumers
  // (sub-hex backdrop capture) must know what the pixels actually depict.
  recordPaintedView(canvas, viewState);

  // Clear canvas
  ctx.fillStyle = THEME.grid.background;
  ctx.fillRect(0, 0, width, height);

  // Sub-hex backdrop: a still of the parent map, captured at dive time, so a
  // sub-map doesn't float in an empty void. Drawn straight after the background
  // fill — every layer below composites over it — and skipped entirely at root
  // or when no snapshot matches this canvas and drill path. Per-map setting
  // overrides the global toggle; capture itself is never gated so toggling
  // back on mid-session has a snapshot ready immediately.
  const showBackdrop = resolveShowParentBackdrop(mapData.settings);
  if (showBackdrop) {
    renderSubHexBackdrop(ctx, canvas, viewState, subHexPath, northDirection ?? 0);
  }

  // Save context and apply rotation
  ctx.save();

  // Rotate about the canvas centre (shared viewport math).
  applyNorthRotation(ctx, width, height, northDirection ?? 0);

  // Get appropriate renderer for this geometry
  const renderer = getRenderer(geometry);

  // Calculate viewport using shared utility
  const scaledSize = renderer.getScaledSize(geometry, zoom);
  const { offsetX, offsetY } = calculateViewportOffset(geometry, center, { width, height }, zoom);

  // ---- Static content (everything that only depends on map data + viewport
  // transform). Drawn as named passes over a RenderFrame that targets either
  // the offscreen cache (unrotated, cullNorth 0) or the live canvas directly
  // (cache fallback); see staticPasses.ts for the pass order. ----
  const scene: StaticScene = {
    mapData, activeLayer, renderLayers, exportOpacityById, exportGhosts, isStrata, activeBoard, boardBelow,
    visibility, renderer, scaledSize, showCoordinates,
    adjacentSubHexes, adjacentEmptySlots, hiddenTileLayers, draggingWallId,
    ladder, level,
  };
  const drawStaticContent: DrawStaticFn = (tctx, ox, oy, w, h, cullNorth): void => {
    drawStaticScene(makeRenderFrame(tctx, geometry, THEME, ox, oy, zoom, w, h, cullNorth), scene);
  };

  // Identity key for the static snapshot. Big structures compare by reference
  // (immutable updates replace them on content change); small config objects
  // compare by value because getTheme() builds a fresh object per call.
  // NOTE: tileImagesReady is deliberately NOT in the key — it oscillates
  // per render while images settle. Async image loads are handled as a SOFT
  // invalidation instead: getImageCacheVersion() is passed separately and a
  // version change keeps blitting the stale snapshot while one debounced
  // rebuild is scheduled (a hard key entry caused a full ~repaint per image).
  const staticKey: readonly unknown[] = [
    mapData.layers, mapData.tilesets, mapData.regions, mapData.outlines,
    mapData.shapeOverlays, mapData.subHexMaps, mapData.backgroundImage,
    mapData.dimensions, mapData.hexBounds, mapData.orientation,
    mapData.objectSetId, mapData.settings, mapData.activeLayerId, activeLayer,
    mapData.activeBoardId, mapData.layerMode, mapData.boards, exportGhosts,
    geometry, hiddenTileLayers, adjacentSubHexes, adjacentEmptySlots, showCoordinates,
    width, height, draggingWallId,
    // Vault-global tile metadata (per-tile render mode) read by renderTiles.
    // Object-type icons (getObjectType reads the global object-set settings)
    // have no cheap version yet; plugin settings are mutated in place.
    getTileMetadataRenderVersion(),
    JSON.stringify(THEME), JSON.stringify(visibility),
    // The levels-aware term is `mapData.layers` above:
    // `setLevelCells`, the one writer of rungs >= 1, returns a new mapData whose
    // `layers` array is a new array holding the re-spread layer, so a deep write
    // always changes this identity and the baked surface re-bakes. Its no-op
    // returns the same mapData, which correctly keeps the surface.
    // The ladder by IDENTITY only. Deliberately NOT the level or an epoch: the key
    // is compared against the DRIFT SOURCE's key at a crossing, so a per-level term
    // would miss on every crossing and force a synchronous bake in the crossing
    // frame, which must only ever blit a cached surface.
    // `byLevel` already carries the level.
    ladder,
    // Developer tile-clip knob, read by renderLadderTiles at bake time. The raw
    // value is level-independent, so it keeps the key level-free; flipping the
    // knob re-bakes instead of serving a stale surface until reload.
    ladderTileClipKnob(),
  ];

  // A bake is the one part of a frame worth attributing separately, and it happens
  // inside the draw callback — both the first bake of a level and the settle bake.
  const staticDraw: DrawStaticFn = !telemetryOn
    ? drawStaticContent
    : (tctx, ox, oy, w, h, cullNorth): void => {
        const bakeStart = performance.now();
        drawStaticContent(tctx, ox, oy, w, h, cullNorth);
        recordRebuild(performance.now() - bakeStart);
      };

  // The live lattice, stroked in screen space so line widths never scale with the
  // crossing blit. Level 0 gets it too: the baked grid is skipped at every level
  // under the ladder. `visibility.grid` still hides it: it is the same user-facing
  // grid, drawn a different way.
  const strokeLattice = (): void => {
    if (ladder === null || visibility.grid === false) return;
    const latticeStart = telemetryOn ? performance.now() : 0;
    drawLadderLattice(
      ctx,
      ladder,
      level,
      { offsetX, offsetY, zoom, width, height },
      LADDER_EPOCH,
      clipCacheFor(canvas, ladder),
      { active: THEME.grid.lines, district: THEME.grid.lines, activeWidth: THEME.grid.lineWidth ?? 1 },
      telemetryOn ? recordPhase : ignorePhase,
      crossing
    );
    if (telemetryOn) recordPhase('lattice', performance.now() - latticeStart);
  };
  // Classic maps draw the grid under painted cells, so a painted area reads as one
  // shape. The static surface is transparent where nothing is drawn, so stroking
  // the lattice BEFORE it keeps that look. A background image is part of the
  // surface and would hide the lattice: with one, the lattice goes on top, as the
  // classic grid goes over the image.
  const latticeUnderContent = !(mapData.backgroundImage?.path != null && mapData.backgroundImage.path !== '');
  if (ladder !== null && latticeUnderContent) strokeLattice();

  if (ladder !== null && bypassSurfaceCache) {
    // A one-shot ladder canvas (preview, export) draws directly: no surface.
    drawStaticContent(ctx, offsetX, offsetY, width, height, northDirection ?? 0);
  } else {
    // Rotated maps share the cache: the snapshot is unrotated and the blit runs
    // under the rotation transform applied above (MEM-09).
    const blitStart = telemetryOn ? performance.now() : 0;
    blitStaticContent(canvas, ctx, staticDraw, offsetX, offsetY, zoom, width, height, staticKey, getImageCacheVersion(), northDirection ?? 0, level, ladderOn);
    if (telemetryOn) recordPhase('blit', performance.now() - blitStart);
  }

  if (ladder !== null && !latticeUnderContent) strokeLattice();

  // Elements at depth: objects and labels on their home rung per their element
  // band, LIVE after the blit (or the one-shot direct draw) and the lattice, so
  // they sit over the grid lines and stay crisp under the crossing scale-blit.
  // The band decision is made once here; the selection chrome below reuses it.
  const elementFrame: LadderElementFrame = { ctx, offsetX, offsetY, zoom, width, height, northDirection: northDirection ?? 0 };
  const banded: BandedMembers | null = ladder !== null && !showCoordinates ? bandedMembersByRung(ladder, activeLayer, level, zoom) : null;
  if (ladder !== null && banded !== null) {
    // An image export draws every selected layer's elements; live, the active layer's.
    for (const { layer, opacity } of entityLayers(scene)) {
      const layerBanded = layer === activeLayer ? banded : bandedMembersByRung(ladder, layer, level, zoom);
      const faded = opacity !== 1;
      if (faded) { ctx.save(); ctx.globalAlpha = opacity; }
      renderLadderElements(elementFrame, layerBanded, ladder, mapData, layer, geometry, visibility);
      if (faded) ctx.restore();
    }
  }

  // =========================================================================
  // FOG OF WAR RENDERING
  // =========================================================================

  // Fog feature off: stored fog stays in the data, it is just not drawn.
  const fow = isFeatureEnabled('fogOfWar') ? activeLayer.fogOfWar : undefined;
  const effectiveSettings = getEffectiveSettings(mapData.settings);
  const fowBlurEnabled = effectiveSettings.fogOfWarBlurEnabled ?? false;

  // Clear fog canvas if fog not needed
  if (fow?.enabled !== true || fow?.foggedCells == null || fow.foggedCells.length === 0 || !fowBlurEnabled) {
    clearFogCanvas(fogCanvas);
  }

  if (fow != null && fow.enabled === true && fow.foggedCells != null && fow.foggedCells.length > 0) {
    const fogSettings = getFogSettings(effectiveSettings);
    const isHexMap = geometry.type === 'hex';
    const hexGeom = geometry.type === 'hex' ? geometry : null;
    const gridGeom = geometry.type === 'grid' ? geometry : null;

    renderFog(
      fow,
      { ctx, fogCanvas, width, height, offsetX, offsetY, zoom, scaledSize, northDirection: northDirection ?? 0 },
      fogSettings,
      { hexBounds: mapData.hexBounds, dimensions: mapData.dimensions },
      isHexMap,
      hexGeom,
      gridGeom,
      geometry,
      mapData.orientation ?? 'flat',
      getCachedImage,
      renderGridFog,
      renderHexFog,
      offsetToAxial,
      axialToOffset
    );
  }

  // Draw selection indicators onto `sctx`, which carries the frame's rotation.
  const drawSelectionChrome = (sctx: CanvasRenderingContext2D): void => {
    const isHexMapForSelection = geometry.type === 'hex';
    const hexGeomForSelection = geometry.type === 'hex' ? geometry : null;
    const selectionDeps = {
      getFontCss,
      getObjectsInCell,
      getSlotOffset,
      getMultiObjectScale,
    };
    if (ladder !== null) {
      // Under the ladder the chrome follows the live element pass's banded set.
      if (banded !== null) {
        renderLadderSelectionChrome(sctx === ctx ? elementFrame : { ...elementFrame, ctx: sctx }, banded, itemsArray, activeLayer, geometry, scaledSize, visibility, isResizeMode, mapData.orientation ?? 'flat');
      }
    } else {
      renderSelections(
        itemsArray,
        activeLayer.textLabels,
        activeLayer.objects,
        { ctx: sctx, offsetX, offsetY, zoom, scaledSize },
        geometry,
        hexGeomForSelection,
        isHexMapForSelection,
        isResizeMode,
        mapData.orientation ?? 'flat',
        showCoordinates,
        visibility,
        selectionDeps
      );
    }
    if (!showCoordinates) {
      const shapeIds = new Set(itemsArray.filter(item => item.type === 'shapeOverlay').map(item => item.id));
      renderShapeOverlaySelections(sctx, mapData.shapeOverlays, shapeIds, { x: offsetX, y: offsetY, zoom });
    }
  };

  // One-shot canvases (export, hover previews) pass no chrome canvas: the chrome
  // goes on `canvas`, exactly as before. Live frames draw it on the chrome canvas
  // (outside the mood filter), cleared every frame, same rotation and viewport;
  // an explicit null chrome canvas draws none.
  if (chromeCanvas === undefined) drawSelectionChrome(ctx);

  // Restore context
  ctx.restore();

  if (chromeCanvas != null) {
    if (chromeCanvas.width !== width) chromeCanvas.width = width;
    if (chromeCanvas.height !== height) chromeCanvas.height = height;
    const chromeCtx = chromeCanvas.getContext('2d');
    if (chromeCtx) {
      chromeCtx.setTransform(1, 0, 0, 1, 0, 0);
      chromeCtx.clearRect(0, 0, width, height);
      chromeCtx.save();
      applyNorthRotation(chromeCtx, width, height, northDirection ?? 0);
      drawSelectionChrome(chromeCtx);
      chromeCtx.restore();
    }
  }

  if (telemetryOn) recordFrame(performance.now() - frameStart, level, crossing, undefined, canvasIdOf(canvas));
};

export { renderCanvas, ladderTileClipKnob };
