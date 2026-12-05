// WindroseHoverPreview.tsx
// Small static map preview rendered in a hover popover when the user
// hovers a windrose: deep link. Uses the production canvas renderer
// so the preview matches what the full map looks like.

import type { MapData } from '#types/index';

import type { VNode } from 'preact';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { loadMapData } from '../persistence/fileOperations';
import { buildTilesetsFromSettings, applyBuiltTilesets } from '../assets/tilesetOperations';
import { renderCanvas } from '../geometry/renderers/mapRenderer';
import { HexGeometry } from '../geometry/core/HexGeometry';
import { getApp, getSettings, resolveTheme } from '../core/settingsAccessor';
import { resolveHoverPreviewView } from '../core/deepLinkHoverTarget';
import { deepestAuthoredRungOfLayers, isLadderView, ladderParamsFor } from '../core/lodFlags';
import { createGeometryLadder } from '../geometry/core/createGeometryLadder';
import type { GeometryLadder } from '../geometry/core/createGeometryLadder';
import { overrideRungFor } from '../geometry/renderers/elementBands';
import { getActiveLayer } from '../persistence/layerAccessor';

const BASE_WIDTH = 240;
const BASE_HEIGHT = 180;
const DEFAULT_PREVIEW_SCALE = 1.0;
const DEFAULT_PREVIEW_ZOOM = 0.5;

/**
 * Preview canvas size and the "Link preview zoom" slider value. The slider is
 * a multiplier on the link's own zoom (see resolvePreviewZoom).
 */
function getPreviewDimensions(): { width: number; height: number; zoom: number } {
  try {
    const s = getSettings();
    const scale = Math.max(0.5, Math.min(2.0, Number(s.hoverPreviewScale) || DEFAULT_PREVIEW_SCALE));
    const zoom = Math.max(0.1, Math.min(2.0, Number(s.hoverPreviewZoom) || DEFAULT_PREVIEW_ZOOM));
    return { width: Math.round(BASE_WIDTH * scale), height: Math.round(BASE_HEIGHT * scale), zoom };
  } catch {
    return { width: BASE_WIDTH, height: BASE_HEIGHT, zoom: DEFAULT_PREVIEW_ZOOM };
  }
}

interface WindroseHoverPreviewProps {
  mapId: string;
  x: number;
  y: number;
  /** The link's own zoom (multiplied by the slider); absent or <= 0 uses the slider alone. */
  zoom?: number;
  layerId?: string;
  /** '/'-joined sub-hex drill path from the link, when it points inside a sub-hex. */
  subHexPath?: string;
  notePath?: string;
}

function noteBasename(notePath?: string): string {
  if (notePath == null || notePath === '') return '';
  const slash = Math.max(notePath.lastIndexOf('/'), notePath.lastIndexOf('\\'));
  const base = slash >= 0 ? notePath.slice(slash + 1) : notePath;
  return base.replace(/\.md$/i, '');
}

function WindroseHoverPreview({ mapId, x, y, zoom: linkZoom, layerId, subHexPath, notePath }: WindroseHoverPreviewProps): VNode {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [mapName, setMapName] = useState<string>('');

  const preview = getPreviewDimensions();
  const sliderZoom = preview.zoom;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loadMapData(getApp(), mapId);
        if (cancelled) return;

        if (loaded == null || !loaded.mapType) {
          setStatus('missing');
          return;
        }

        // Folder tilesets are not persisted on the map; rebuild them as a
        // mounted map does. Zero folders -> []; a failed scan keeps the map's own.
        const settings = getSettings();
        const built = await buildTilesetsFromSettings(getApp(), settings);
        if (cancelled) return;
        const mapData = (built.tilesets.length === 0 && built.scanFailed)
          ? loaded
          : applyBuiltTilesets(loaded, built.tilesets, settings);

        setMapName((mapData.name) ?? mapId);

        // Same centre/level resolution as the click navigation (hex q,r ->
        // world px, sub-hex path -> that level's map), plus the linked item.
        const view = resolveHoverPreviewView(
          mapData,
          { x, y, zoom: linkZoom ?? 0, layerId: layerId ?? '', subHexPath },
          sliderZoom
        );

        const focused: MapData = {
          ...view.levelMap,
          // Sub-maps store no tilesets of their own: they draw with the root's.
          tilesets: view.levelMap.tilesets ?? mapData.tilesets,
          viewState: { zoom: view.zoom, center: view.center },
          activeLayerId: view.layerId ?? view.levelMap.activeLayerId,
          northDirection: 0,
        };

        // Per-map theme: global settings with this map's overrides applied
        // (a sub-map without its own settings inherits the root's).
        const theme = resolveTheme(view.levelMap.settings ?? mapData.settings);

        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = preview.width;
        canvas.height = preview.height;

        // A deep-authored map previews its deepest rung on the focused layer
        // (design 06 s19 item 3), but never a rung finer than the preview zoom
        // activates (kgc.20): at that zoom the finer cells are sub-pixel, and
        // enumerating them costs seconds. The ladder is built locally and the
        // render bypasses the surface cache: a preview never takes a per-level
        // surface, a budget slot or the active-canvas claim (s3.5). No rung, no
        // ladder: classic previews stay byte-identical.
        // Rung cells or elements homed on a rung, like the export (PX-03).
        const deepestAuthored = deepestAuthoredRungOfLayers([getActiveLayer(focused)]);
        let previewLadder: GeometryLadder | null = null;
        let previewLevel = 0;
        // isLadderView already includes the quarantine gate.
        if (deepestAuthored > 0 && view.geometry instanceof HexGeometry && isLadderView(view.levelMap)) {
          const { m, minCellPx, maxLevel } = ladderParamsFor(view.levelMap);
          const ladder = createGeometryLadder(view.geometry, { m, minCellPx, maxLevel });
          previewLevel = overrideRungFor(ladder, deepestAuthored, view.zoom);
          if (previewLevel > 0) previewLadder = ladder;
        }

        renderCanvas(canvas, null, focused, view.geometry, view.highlight != null ? [view.highlight] : [], {
          theme,
          layerVisibility: { grid: true, objects: true, textLabels: true, hexCoordinates: false, regions: false, outlines: false },
          ...(previewLadder !== null ? { ladder: previewLadder, level: previewLevel, bypassSurfaceCache: true } : {})
        });

        // Corner brackets framing the target (viewState.center). Spread wide
        // enough to surround the zoomed object rather than sit on top of it.
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const cx = preview.width / 2;
          const cy = preview.height / 2;
          const offset = 34; // distance from center to each bracket corner
          const arm = 14;    // length of each bracket arm
          const drawBrackets = (): void => {
            ctx.beginPath();
            // Top-left
            ctx.moveTo(cx - offset + arm, cy - offset); ctx.lineTo(cx - offset, cy - offset); ctx.lineTo(cx - offset, cy - offset + arm);
            // Top-right
            ctx.moveTo(cx + offset - arm, cy - offset); ctx.lineTo(cx + offset, cy - offset); ctx.lineTo(cx + offset, cy - offset + arm);
            // Bottom-left
            ctx.moveTo(cx - offset, cy + offset - arm); ctx.lineTo(cx - offset, cy + offset); ctx.lineTo(cx - offset + arm, cy + offset);
            // Bottom-right
            ctx.moveTo(cx + offset, cy + offset - arm); ctx.lineTo(cx + offset, cy + offset); ctx.lineTo(cx + offset - arm, cy + offset);
            ctx.stroke();
          };
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          // Halo stroke for drama/contrast against any background.
          ctx.lineWidth = 5;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
          drawBrackets();
          // Main stroke.
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = '#ff3b3b';
          drawBrackets();
          // Center pin dot.
          ctx.fillStyle = '#ff3b3b';
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(cx, cy, 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        setStatus('ready');
      } catch (err) {
        console.error('[WindroseHoverPreview] render failed', err);
        if (!cancelled) setStatus('error');
      }
    })();
    return () => { cancelled = true; };
  }, [mapId, x, y, linkZoom, sliderZoom, layerId, subHexPath, preview.width, preview.height]);

  const noteLabel = noteBasename(notePath);
  const headerMapName = mapName || mapId;
  const showHeader = status === 'ready' && (headerMapName !== '' || noteLabel !== '');

  return (
    <div className="windrose-hover-preview" style={{ width: `${preview.width}px` }}>
      {showHeader && (
        <div className="windrose-hover-preview-header">
          {headerMapName && <div className="windrose-hover-preview-header-map">{headerMapName}</div>}
          {noteLabel && <div className="windrose-hover-preview-header-note">{noteLabel}</div>}
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={preview.width}
        height={preview.height}
        style={{ display: status === 'ready' ? 'block' : 'none', width: `${preview.width}px`, height: `${preview.height}px` }}
      />
      {status === 'loading' && <div className="windrose-hover-preview-state">Loading…</div>}
      {status === 'missing' && <div className="windrose-hover-preview-state">Map not found</div>}
      {status === 'error' && <div className="windrose-hover-preview-state">Could not draw the preview</div>}
    </div>
  );
}

function renderHoverPreview(el: HTMLElement, params: WindroseHoverPreviewProps): void {
  try {
    render(<WindroseHoverPreview {...params} />, el);
  } catch (err) {
    console.error('[WindroseHoverPreview] renderPreview failed', err);
  }
}

function unmountHoverPreview(el: HTMLElement): void {
  try { render(null, el); } catch { /* ignore */ }
}

export { renderHoverPreview, unmountHoverPreview, getPreviewDimensions };
