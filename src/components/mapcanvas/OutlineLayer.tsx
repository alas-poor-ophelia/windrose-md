/**
 * OutlineLayer.tsx
 *
 * Interaction layer for drawing and editing polygon outlines on hex maps.
 * Registers handlers with EventHandlerContext and renders:
 * - Overlay canvas for in-progress drawing
 * - Configuration toolbar when the outline tool is active
 * - Context menu via Obsidian Menu API
 */

import type { ToolId } from '#types/tools/tool.types';
import type { VNode } from 'preact';
import type { Outline, StoredViewState } from '#types/core/map.types';

import { useCallback, useEffect, useMemo, useRef } from 'preact/hooks';
import { useMapState } from '../../context/MapContext';
import { useLayerHandlers } from '../../hooks/canvas/useLayerHandlers';
import { useLiveOverlayRedraw } from '../../hooks/canvas/useLiveOverlayRedraw';
import { useOverlayCanvas } from '../../hooks/canvas/useOverlayCanvas';
import { applyNorthRotation, calculateViewportOffset } from '../../geometry/core/viewportMath';
import { assertNever } from '../../utils/assertNever';
import { useOutlineTools } from '../../hooks/interactions/useOutlineTools';
import type { MenuItem } from 'obsidian';
import { Modal, Menu } from 'obsidian';
import { useApp } from '../../context/AppContext';
import type { SelectionContextMenuDetail } from '../../core/windroseEvents';
import { isForeignInstanceEvent } from '../../core/windroseEvents';
import { mintId } from '../../core/ids';
import { tooltipRef } from '../shared/obsidianTooltip';






export interface OutlineLayerProps {
  currentTool: ToolId;
  selectedColor: string;
  onColorChange: (color: string) => void;
  onOutlinesChange: (outlines: Outline[]) => void;
}

interface LiveInputCommit {
  /** `onInput` handler — records the live value, touches no shared state. */
  handleInput: (e: Event) => void;
  /** Ref callback — capture the element and protect an in-flight drag. */
  attachRef: (el: HTMLInputElement | null) => void;
  /** Live value while a drag is in flight, null otherwise. */
  pendingRef: { current: string | null };
}

/**
 * Keeps a continuously-firing <input> off the per-move commit path.
 *
 * `input` fires on every pointer move — for the native colour dialog's
 * hue/saturation square that is hundreds of events per second, and a range
 * slider is no better. Routing each one into updateOutline() replaced the
 * whole mapData object (rebroadcast to every layer) AND pushed a full
 * active-layer snapshot onto the undo stack (addToHistory's dedupe, now the
 * reference-based isSameHistoryState, cannot collapse a changing colour). One
 * drag therefore cost hundreds of whole-map rebroadcasts and buried the
 * user's real undo history under itself.
 *
 * A drag now only records its live value in a ref — optionally repainting the
 * overlay once per animation frame, the useLiveOverlayRedraw gate, so canvas
 * feedback still tracks it — and commits exactly once, on the native `change`
 * event. That event carries the authoritative final value, so no last sample
 * is dropped, and an unchanged value commits nothing. Clicking is unchanged.
 *
 * Two DOM details this leans on:
 * - The commit MUST be a native listener. preact/compat is in this bundle and
 *   its global vnode hook rewrites an `onChange` prop on any non-checkbox
 *   <input> — colour and range included — to `oninput`, which would put the
 *   commit straight back on the per-move path this exists to remove.
 * - Preact force-syncs the `value` prop onto the DOM node whenever it differs
 *   from the live DOM value, so a re-render from anywhere else mid-drag would
 *   snap the control back to the last committed value. Refs are applied after
 *   props are diffed, so restoring the in-flight value there undoes that.
 */
function useLiveInputCommit(
  commit: (value: string) => void,
  onPreviewFrame?: () => void
): LiveInputCommit {
  const elementRef = useRef<HTMLInputElement | null>(null);
  const pendingRef = useRef<string | null>(null);
  const frameRef = useRef<number | null>(null);
  const commitRef = useRef(commit);
  const previewRef = useRef(onPreviewFrame);

  commitRef.current = commit;
  previewRef.current = onPreviewFrame;

  const handleInput = useCallback((e: Event) => {
    pendingRef.current = (e.target as HTMLInputElement).value;
    if (previewRef.current == null || frameRef.current != null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      previewRef.current?.();
    });
  }, []);

  const attachRef = useCallback((el: HTMLInputElement | null) => {
    // Composed ref callbacks are re-invoked with null on every render (see
    // tooltipRef); only a real element is worth recording.
    if (el == null) return;
    elementRef.current = el;
    if (pendingRef.current != null) el.value = pendingRef.current;
  }, []);

  useEffect((): (() => void) | undefined => {
    const el = elementRef.current;
    if (!el) return undefined;

    const handleCommit = (): void => {
      if (frameRef.current != null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      const value = el.value;
      pendingRef.current = null;
      // Repaint from committed data — the last preview frame would otherwise
      // stay on the overlay when the value comes back unchanged.
      previewRef.current?.();
      commitRef.current(value);
    };

    el.addEventListener('change', handleCommit);
    el.addEventListener('blur', handleCommit);
    return () => {
      el.removeEventListener('change', handleCommit);
      el.removeEventListener('blur', handleCommit);
    };
  });

  // Stable identity: this object is a dependency of the overlay draw callback,
  // and a fresh one per render would make that callback (and the effect that
  // repaints from it) churn on every render.
  return useMemo(
    () => ({ handleInput, attachRef, pendingRef }),
    [handleInput, attachRef]
  );
}

const OutlineLayer = ({
  currentTool,
  selectedColor,
  onColorChange,
  onOutlinesChange
}: OutlineLayerProps): VNode | null => {
  const app = useApp();
  const { canvasRef, mapData, geometry, screenToWorld, instanceId, viewController } = useMapState();

  const isOutlineTool = currentTool === 'outline';

  // Repaints the overlay outside a render: rubber-band moves and colour-drag frames.
  const repaintOverlayRef = useRef<() => void>(() => undefined);
  const repaintOverlayFrame = useCallback(() => { repaintOverlayRef.current(); }, []);

  const {
    drawingVertices,
    drawingCursorRef,
    selectedOutlineId,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleDoubleClick,
    cancelDrawing,
    deleteOutline,
    updateOutline,
    deselectOutline,
    outlineSettings,
    setOutlineSettings
  } = useOutlineTools({
    currentTool,
    selectedColor,
    mapData,
    geometry,
    screenToWorld,
    onOutlinesChange,
    onDrawingCursorMove: repaintOverlayFrame
  });

  const showClearAllConfirm = useCallback((count: number) => {
    const modal = new Modal(app);
    modal.titleEl.setText('Delete all outlines');

    const content = modal.contentEl;
    content.createEl('p', {
      text: `Delete ${count} ${count === 1 ? 'outline' : 'outlines'} from this map? You can undo this.`
    });

    const buttonRow = content.createDiv({ cls: 'modal-button-container' });

    const cancelBtn = buttonRow.createEl('button', { text: 'Cancel' });
    cancelBtn.addEventListener('click', () => modal.close());

    const deleteBtn = buttonRow.createEl('button', {
      text: 'Delete all outlines',
      cls: 'mod-warning'
    });
    deleteBtn.addEventListener('click', () => {
      modal.close();
      onOutlinesChange([]);
    });

    modal.open();
  }, [app, onOutlinesChange]);

  useLayerHandlers(
    'outline',
    { handlePointerDown, handlePointerMove, handlePointerUp, handleDoubleClick },
    { enabled: isOutlineTool }
  );

  // ESC to cancel drawing, Delete/Backspace to delete selected
  useEffect(() => {
    if (!isOutlineTool) return undefined;
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelDrawing();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedOutlineId != null && selectedOutlineId !== '') {
        e.preventDefault();
        deleteOutline(selectedOutlineId);
      }
    };
    const doc = canvasRef.current?.ownerDocument ?? activeDocument;
    doc.addEventListener('keydown', handler);
    return () => doc.removeEventListener('keydown', handler);
  }, [isOutlineTool, cancelDrawing, selectedOutlineId, deleteOutline, canvasRef]);

  // Context menu: answers the claimable selection-context-menu event, which
  // the coordinator dispatches before the hex menu, so a hit outline's menu
  // replaces the hex menu instead of opening on top of it.
  useEffect(() => {
    if (!isOutlineTool) return undefined;

    const handler = (e: CustomEvent<SelectionContextMenuDetail>): void => {
      if (isForeignInstanceEvent(e.detail, instanceId)) return;
      if (e.detail.handled) return;
      const { screenX, screenY } = e.detail;
      if (!mapData?.outlines) return;

      const world = screenToWorld(screenX, screenY);
      if (!world) return;

      // Find outline at this point
      let hitOutline: Outline | null = null;
      for (let i = (mapData.outlines.length - 1); i >= 0; i--) {
        const outline = mapData.outlines[i];
        // Hidden outlines are hit too (the tool draws them as ghosts), or
        // their "Show Outline" item could never be reached.
        if (outline.vertices.length < 3) continue;
        for (let j = 0; j < outline.vertices.length; j++) {
          const a = outline.vertices[j];
          const b = outline.vertices[(j + 1) % outline.vertices.length];
          const dx = b.x - a.x, dy = b.y - a.y;
          const lenSq = dx * dx + dy * dy;
          const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((world.worldX - a.x) * dx + (world.worldY - a.y) * dy) / lenSq));
          const dist = Math.sqrt((world.worldX - (a.x + t * dx)) ** 2 + (world.worldY - (a.y + t * dy)) ** 2);
          if (dist < (geometry?.cellSize ?? 30) * 0.5) {
            hitOutline = outline;
            break;
          }
        }
        if (hitOutline) break;
      }

      if (!hitOutline) return;
      e.detail.handled = true;

      const menu = new Menu();
      const outlineRef = hitOutline;

      menu.addItem((item: MenuItem) => {
        item.setTitle(outlineRef.visible ? 'Hide outline' : 'Show outline');
        item.setIcon(outlineRef.visible ? 'lucide-eye-off' : 'lucide-eye');
        item.onClick(() => updateOutline(outlineRef.id, { visible: !outlineRef.visible }));
      });

      menu.addItem((item: MenuItem) => {
        item.setTitle('Duplicate');
        item.setIcon('lucide-copy');
        item.onClick(() => {
          const dup: Outline = {
            ...outlineRef,
            id: mintId('outline', { randomLength: 6 }),
            order: (mapData.outlines ?? []).length
          };
          onOutlinesChange([...(mapData.outlines ?? []), dup]);
        });
      });

      menu.addSeparator();

      menu.addItem((item: MenuItem) => {
        item.setTitle('Delete outline');
        item.setIcon('lucide-trash-2');
        item.setWarning(true);
        item.onClick(() => deleteOutline(outlineRef.id));
      });

      menu.showAtPosition({ x: screenX, y: screenY });
    };

    const doc = canvasRef.current?.ownerDocument ?? activeDocument;
    doc.addEventListener('windrose:selection-context-menu', handler);
    return () => doc.removeEventListener('windrose:selection-context-menu', handler);
  }, [isOutlineTool, mapData?.outlines, geometry, screenToWorld, deleteOutline, updateOutline, onOutlinesChange, instanceId, canvasRef]);

  // ── Live-drag inputs (colour dialog, fill-opacity sliders) ────────
  // See useLiveInputCommit: each of these fires `input` on every pointer move
  // and used to commit — with a history push — on every one of them.
  const selectedOutline = mapData?.outlines?.find(o => o.id === selectedOutlineId) ?? null;

  const commitOutlineColor = useCallback((value: string) => {
    if (!selectedOutline || value === '' || value === selectedOutline.color) return;
    updateOutline(selectedOutline.id, { color: value });
  }, [selectedOutline, updateOutline]);

  const commitOutlineFillOpacity = useCallback((value: string) => {
    const parsed = parseFloat(value);
    if (!selectedOutline || Number.isNaN(parsed) || parsed === selectedOutline.fillOpacity) return;
    updateOutline(selectedOutline.id, { fillOpacity: parsed });
  }, [selectedOutline, updateOutline]);

  const commitSettingsFillOpacity = useCallback((value: string) => {
    const parsed = parseFloat(value);
    if (Number.isNaN(parsed) || parsed === outlineSettings.fillOpacity) return;
    setOutlineSettings({ fillOpacity: parsed });
  }, [outlineSettings.fillOpacity, setOutlineSettings]);

  // Only the colour drag has anything to preview per frame: the overlay draws
  // the selected outline's vertex handles stroked in its colour.
  const outlineColorDrag = useLiveInputCommit(commitOutlineColor, repaintOverlayFrame);
  const outlineFillOpacityDrag = useLiveInputCommit(commitOutlineFillOpacity);
  const settingsFillOpacityDrag = useLiveInputCommit(commitSettingsFillOpacity);

  // ── Overlay canvas for in-progress drawing ────────────────────────
  // Present while the tool is active; resizing clears it, so repaint.
  // Feedback surface: edit handles and previews stay out of the mood filter.
  const { sized: sizedOverlay } = useOverlayCanvas(canvasRef, {
    active: isOutlineTool,
    surface: 'feedback',
    onResize: () => { repaintOverlayRef.current(); },
  });

  // Render drawing vertices and selected outline vertices on overlay.
  // View basis is a parameter so the live-pan subscription below can
  // redraw mid-gesture (same fix as RegionLayer/FreehandLayer).
  const drawOutlineOverlay = useCallback((viewState: StoredViewState) => {
    if (!geometry || geometry.type !== 'hex' || !mapData) return;
    // Resizes only when the main canvas size changed (MEM-18).
    const overlay = sizedOverlay();
    if (!overlay) return;

    const ctx = overlay.getContext('2d');
    if (!ctx) return;
    // The size assignment no longer runs every draw, so reset context state
    // it used to reset implicitly.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    const { offsetX, offsetY } = calculateViewportOffset(
      geometry, viewState.center, { width: overlay.width, height: overlay.height }, viewState.zoom
    );
    const hexGeom = geometry;

    const northDirection = mapData.northDirection ?? 0;
    if (northDirection !== 0) {
      ctx.save();
      applyNorthRotation(ctx, overlay.width, overlay.height, northDirection);
    }

    // Hidden outlines as faint dashed ghosts, so they can be found and
    // right-clicked to show them again. The overlay exists only while the
    // outline tool is active, so ghosts never appear otherwise.
    for (const outline of mapData.outlines ?? []) {
      if (outline.visible || outline.vertices.length < 3) continue;
      const ghost = outline.vertices.map(v => hexGeom.worldToScreen(v.x, v.y, offsetX, offsetY, viewState.zoom));
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = outline.color;
      ctx.lineWidth = Math.max(1, outline.lineWidth * 0.75);
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(ghost[0].screenX, ghost[0].screenY);
      for (let i = 1; i < ghost.length; i++) ctx.lineTo(ghost[i].screenX, ghost[i].screenY);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Draw in-progress outline
    if (drawingVertices.length > 0) {
      const screenVerts = drawingVertices.map(v =>
        hexGeom.worldToScreen(v.x, v.y, offsetX, offsetY, viewState.zoom)
      );

      ctx.strokeStyle = selectedColor;
      ctx.lineWidth = outlineSettings.lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      switch (outlineSettings.lineStyle) {
        case 'dotted': ctx.setLineDash([0.5, 8]); break;
        case 'dashed': ctx.setLineDash([12, 6]); break;
        case 'solid': ctx.setLineDash([]); break;
        default: assertNever(outlineSettings.lineStyle, 'outline line style');
      }
      ctx.beginPath();
      ctx.moveTo(screenVerts[0].screenX, screenVerts[0].screenY);
      for (let i = 1; i < screenVerts.length; i++) {
        ctx.lineTo(screenVerts[i].screenX, screenVerts[i].screenY);
      }
      ctx.stroke();

      // Rubber band from the last vertex to the pointer, fainter than the placed edges.
      const cursor = drawingCursorRef.current;
      if (cursor) {
        const sc = hexGeom.worldToScreen(cursor.x, cursor.y, offsetX, offsetY, viewState.zoom);
        const last = screenVerts[screenVerts.length - 1];
        ctx.globalAlpha = 0.5;
        ctx.beginPath();
        ctx.moveTo(last.screenX, last.screenY);
        ctx.lineTo(sc.screenX, sc.screenY);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.setLineDash([]);

      ctx.fillStyle = selectedColor;
      for (const sv of screenVerts) {
        ctx.beginPath();
        ctx.arc(sv.screenX, sv.screenY, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw vertex handles for selected outline
    if (selectedOutlineId != null && selectedOutlineId !== '' && mapData.outlines) {
      const outline = mapData.outlines.find(o => o.id === selectedOutlineId);
      if (outline && outline.vertices.length >= 3) {
        const screenVerts = outline.vertices.map(v =>
          hexGeom.worldToScreen(v.x, v.y, offsetX, offsetY, viewState.zoom)
        );

        const handleRadius = Math.max(outline.lineWidth * 1.2, 3);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = outlineColorDrag.pendingRef.current ?? outline.color;
        ctx.lineWidth = 1.5;
        for (const sv of screenVerts) {
          ctx.beginPath();
          ctx.arc(sv.screenX, sv.screenY, handleRadius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    if (northDirection !== 0) ctx.restore();
  }, [drawingVertices, drawingCursorRef, selectedOutlineId, sizedOverlay, geometry, mapData, selectedColor, outlineSettings, outlineColorDrag]);

  const repaintOverlay = useCallback(() => {
    const vs = viewController?.getLive() ?? mapData?.viewState;
    if (vs) drawOutlineOverlay(vs);
  }, [drawOutlineOverlay, viewController, mapData?.viewState]);

  // Colour-drag frames repaint through this ref, so a drag never has to
  // re-render the component to get the preview colour onto the overlay.
  repaintOverlayRef.current = repaintOverlay;

  useEffect(() => {
    repaintOverlay();
  }, [repaintOverlay]);

  useLiveOverlayRedraw(viewController, drawOutlineOverlay);

  const btnClass = (active?: boolean): string =>
    `windrose-floating-bar-btn${active === true ? ' is-active' : ''}`;

  // ── JSX ────────────────────────────────────────────────────────────
  return (
    <div className="windrose-outline-ui" style={{ position: 'relative' }}>
      {/* Drawing mode: vertex count */}
      {isOutlineTool && drawingVertices.length > 0 && (
        <div className="windrose-floating-bar">
          <span className="windrose-floating-bar-label">
            {drawingVertices.length} {drawingVertices.length === 1 ? 'point' : 'points'}. Click the first point or double-click to close the outline.
          </span>
          <button onClick={cancelDrawing} className="windrose-floating-bar-btn">
            Cancel
          </button>
        </div>
      )}

      {/* Config toolbar: shown when tool is active and not drawing */}
      {isOutlineTool && drawingVertices.length === 0 && (selectedOutlineId == null || selectedOutlineId === '') && (
        <div className="windrose-floating-bar">
          {/* Line style */}
          <select
            value={outlineSettings.lineStyle}
            onChange={(e: Event) => setOutlineSettings({ lineStyle: (e.target as HTMLSelectElement).value as 'solid' | 'dashed' | 'dotted' })}
            className="windrose-floating-bar-input"
          >
            <option value="solid">Solid</option>
            <option value="dashed">Dashed</option>
            <option value="dotted">Dotted</option>
          </select>

          {/* Color */}
          <input
            type="color"
            value={selectedColor}
            onInput={(e: Event) => onColorChange((e.target as HTMLInputElement).value)}
            ref={tooltipRef('Outline color')}
            className="windrose-color-swatch-btn"
          />

          {/* Fill toggle */}
          <button
            onClick={() => setOutlineSettings({ filled: !outlineSettings.filled })}
            ref={tooltipRef(outlineSettings.filled ? 'Remove fill' : 'Add fill')}
            className={btnClass(outlineSettings.filled)}
          >
            {outlineSettings.filled ? 'Filled' : 'No fill'}
          </button>

          {outlineSettings.filled && (
            <input
              type="range"
              min="0.05" max="1" step="0.05"
              value={outlineSettings.fillOpacity}
              onInput={settingsFillOpacityDrag.handleInput}
              ref={(el: HTMLInputElement | null) => {
                settingsFillOpacityDrag.attachRef(el);
                tooltipRef(`Fill opacity: ${Math.round(outlineSettings.fillOpacity * 100)}%`)(el);
              }}
              style={{ width: '60px', minHeight: '28px' }}
            />
          )}

          {/* Snap mode */}
          <button
            onClick={() => setOutlineSettings({ snapMode: outlineSettings.snapMode === 'straight' ? 'hex' : 'straight' })}
            ref={tooltipRef(outlineSettings.snapMode === 'straight' ? 'Follow hex edges' : 'Use straight lines')}
            className={btnClass(outlineSettings.snapMode === 'hex')}
          >
            {outlineSettings.snapMode === 'straight' ? 'Straight' : 'Hex snap'}
          </button>

          <span className="windrose-floating-bar-label-faint">
            Click to place points
          </span>

          {mapData?.outlines && mapData.outlines.length > 0 && (
            <>
              <span className="windrose-floating-bar-separator">|</span>
              <button
                onClick={() => showClearAllConfirm((mapData.outlines ?? []).length)}
                className="windrose-floating-bar-btn is-danger"
                ref={tooltipRef('Delete all outlines')}
              >
                Delete all ({mapData.outlines.length})
              </button>
            </>
          )}
        </div>
      )}

      {/* Selected outline toolbar */}
      {isOutlineTool && selectedOutlineId != null && selectedOutlineId !== '' && mapData?.outlines && (() => {
        const outline = mapData.outlines.find(o => o.id === selectedOutlineId);
        if (!outline) return null;
        return (
          <div className="windrose-floating-bar">
            {/* Line style */}
            <select
              value={outline.lineStyle}
              onChange={(e: Event) => updateOutline(outline.id, { lineStyle: (e.target as HTMLSelectElement).value as 'solid' | 'dashed' | 'dotted' })}
              className="windrose-floating-bar-input"
            >
              <option value="solid">Solid</option>
              <option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option>
            </select>

            {/* Color */}
            <input
              type="color"
              value={outline.color}
              onInput={outlineColorDrag.handleInput}
              ref={(el: HTMLInputElement | null) => {
                outlineColorDrag.attachRef(el);
                tooltipRef('Outline color')(el);
              }}
              className="windrose-color-swatch-btn"
            />

            {/* Fill toggle */}
            <button
              onClick={() => updateOutline(outline.id, { filled: !outline.filled })}
              ref={tooltipRef(outline.filled ? 'Remove fill' : 'Add fill')}
              className={btnClass(outline.filled)}
            >
              {outline.filled ? 'Filled' : 'No fill'}
            </button>

            {outline.filled && (
              <input
                type="range"
                min="0.05" max="1" step="0.05"
                value={outline.fillOpacity}
                onInput={outlineFillOpacityDrag.handleInput}
                ref={(el: HTMLInputElement | null) => {
                  outlineFillOpacityDrag.attachRef(el);
                  tooltipRef(`Fill opacity: ${Math.round(outline.fillOpacity * 100)}%`)(el);
                }}
                style={{ width: '60px', minHeight: '28px' }}
              />
            )}

            {/* Snap mode */}
            <button
              onClick={() => updateOutline(outline.id, { snapMode: outline.snapMode === 'straight' ? 'hex' : 'straight' })}
              ref={tooltipRef(outline.snapMode === 'straight' ? 'Follow hex edges' : 'Use straight lines')}
              className={btnClass(outline.snapMode === 'hex')}
            >
              {outline.snapMode === 'straight' ? 'Straight' : 'Hex snap'}
            </button>

            <span className="windrose-floating-bar-separator">|</span>

            <button onClick={() => deleteOutline(outline.id)} className="windrose-floating-bar-btn is-danger">
              Delete
            </button>
            <button onClick={deselectOutline} className="windrose-floating-bar-btn">
              Done
            </button>
          </div>
        );
      })()}
    </div>
  );
};

export { OutlineLayer };