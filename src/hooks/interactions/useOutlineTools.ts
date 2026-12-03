/**
 * useOutlineTools.ts
 *
 * Hook for drawing and editing polygon outlines on hex maps.
 * Handles vertex placement, closure (a click on the first vertex or a
 * double-click), selection, and editing.
 */

import type { ToolId } from '#types/tools/tool.types';
import type { Point } from '#types/core/geometry.types';
import type { MapData, Outline } from '#types/core/map.types';
import type { ExtendedGeometry } from '#types/contexts/context.types';

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { updateById, removeById } from '../../objects/entityList';
import { mintId } from '../../core/ids';

interface OutlineToolsOptions {
  currentTool: ToolId;
  selectedColor: string;
  mapData: MapData | null;
  geometry: ExtendedGeometry | null;
  screenToWorld: (clientX: number, clientY: number) => { worldX: number; worldY: number } | null;
  onOutlinesChange: (outlines: Outline[]) => void;
  /** Called when the drawing cursor moves, so the overlay can repaint its rubber band. */
  onDrawingCursorMove?: () => void;
}

interface UseOutlineToolsResult {
  drawingVertices: Point[];
  /** World position of the pointer while drawing (rubber-band end), null otherwise. */
  drawingCursorRef: { current: Point | null };
  selectedOutlineId: string | null;
  isActive: boolean;
  handlePointerDown: (e: PointerEvent) => void;
  handlePointerMove: (e: PointerEvent) => void;
  handlePointerUp: (e: PointerEvent) => void;
  handleDoubleClick: (e: MouseEvent) => void;
  handleContextMenu: (e: MouseEvent) => void;
  cancelDrawing: () => void;
  deleteOutline: (outlineId: string) => void;
  updateOutline: (outlineId: string, updates: Partial<Outline>) => void;
  deselectOutline: () => void;
  outlineSettings: OutlineSettings;
  setOutlineSettings: (settings: Partial<OutlineSettings>) => void;
}

interface OutlineSettings {
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineWidth: number;
  filled: boolean;
  fillOpacity: number;
  snapMode: 'straight' | 'hex';
}

const DEFAULT_SETTINGS: OutlineSettings = {
  lineStyle: 'solid',
  lineWidth: 3,
  filled: false,
  fillOpacity: 0.25,
  snapMode: 'straight'
};

function generateOutlineId(): string {
  return mintId('outline', { randomLength: 6 });
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.sqrt((px - ax) * (px - ax) + (py - ay) * (py - ay));
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.sqrt((px - projX) * (px - projX) + (py - projY) * (py - projY));
}

/** Screen pixels within which a click on the first vertex closes the outline. */
const CLOSE_RADIUS_PX = 12;
/** Screen pixels within which two consecutive vertices count as one. */
const DUPLICATE_RADIUS_PX = 3;

/**
 * The vertices an outline is saved with: consecutive near-duplicates collapse
 * (the presses of a double-click land on the same spot) and a closing vertex
 * that repeats the first is dropped (the polygon closes itself). `epsilon` is
 * in world units.
 */
function finalizeOutlineVertices(vertices: Point[], epsilon: number): Point[] {
  const near = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= epsilon;
  const out: Point[] = [];
  for (const v of vertices) {
    if (out.length > 0 && near(out[out.length - 1], v)) continue;
    out.push(v);
  }
  while (out.length > 1 && near(out[out.length - 1], out[0])) out.pop();
  return out;
}

function useOutlineTools(options: OutlineToolsOptions): UseOutlineToolsResult {
  const {
    currentTool,
    selectedColor,
    mapData,
    geometry,
    screenToWorld,
    onOutlinesChange,
    onDrawingCursorMove
  } = options;

  const isActive = currentTool === 'outline';

  const [drawingVertices, setDrawingVertices] = useState<Point[]>([]);
  const [selectedOutlineId, setSelectedOutlineId] = useState<string | null>(null);
  const [outlineSettings, setOutlineSettingsState] = useState<OutlineSettings>(DEFAULT_SETTINGS);
  const [draggingVertexIndex, setDraggingVertexIndex] = useState<number>(-1);
  const dragStartRef = useRef<{ worldX: number; worldY: number } | null>(null);
  const drawingCursorRef = useRef<Point | null>(null);

  useEffect(() => {
    if (!isActive) {
      drawingCursorRef.current = null;
      setDrawingVertices([]);
      setSelectedOutlineId(null);
      setDraggingVertexIndex(-1);
    }
  }, [isActive]);

  const setOutlineSettings = useCallback((updates: Partial<OutlineSettings>) => {
    setOutlineSettingsState((prev: OutlineSettings) => {
      const next = { ...prev, ...updates };
      // Apply changes to selected outline immediately
      if (selectedOutlineId != null && selectedOutlineId !== '' && mapData?.outlines != null) {
        const outlines = updateById<Outline>(mapData.outlines, selectedOutlineId, updates);
        onOutlinesChange(outlines);
      }
      return next;
    });
  }, [selectedOutlineId, mapData, onOutlinesChange]);

  const getWorldCoords = useCallback((e: PointerEvent | MouseEvent): { worldX: number; worldY: number } | null => {
    return screenToWorld(e.clientX, e.clientY);
  }, [screenToWorld]);

  // Hit-test: find outline nearest to a world-space point
  const findOutlineAtPoint = useCallback((worldX: number, worldY: number): Outline | null => {
    if (!mapData?.outlines || !geometry || geometry.type !== 'hex') return null;
    const hexGeom = geometry;
    const hitRadius = hexGeom.hexSize * 0.5;

    for (let i = (mapData.outlines.length - 1); i >= 0; i--) {
      const outline = mapData.outlines[i];
      if (!outline.visible || outline.vertices.length < 3) continue;

      for (let j = 0; j < outline.vertices.length; j++) {
        const a = outline.vertices[j];
        const b = outline.vertices[(j + 1) % outline.vertices.length];
        const dist = distanceToSegment(worldX, worldY, a.x, a.y, b.x, b.y);
        if (dist < hitRadius) return outline;
      }
    }
    return null;
  }, [mapData?.outlines, geometry]);

  // Find vertex near a world-space point (for editing)
  const findVertexAtPoint = useCallback((worldX: number, worldY: number, outline: Outline): number => {
    if (!geometry || geometry.type !== 'hex') return -1;
    const hexGeom = geometry;
    const hitRadius = hexGeom.hexSize * 0.4;

    for (let i = 0; i < outline.vertices.length; i++) {
      const v = outline.vertices[i];
      const dx = worldX - v.x;
      const dy = worldY - v.y;
      if (dx * dx + dy * dy < hitRadius * hitRadius) return i;
    }
    return -1;
  }, [geometry]);

  /** World units per screen pixel at the current zoom. */
  const worldPerPixel = useCallback((): number => 1 / (mapData?.viewState?.zoom ?? 1), [mapData?.viewState?.zoom]);

  /**
   * Save the outline being drawn. Fewer than three distinct vertices cannot
   * close, so the drawing stays open (minus any duplicate vertices).
   */
  const finishDrawing = useCallback((): void => {
    if (!mapData) return;
    const vertices = finalizeOutlineVertices(drawingVertices, DUPLICATE_RADIUS_PX * worldPerPixel());
    if (vertices.length < 3) {
      if (vertices.length !== drawingVertices.length) setDrawingVertices(vertices);
      return;
    }

    const newOutline: Outline = {
      id: generateOutlineId(),
      vertices,
      color: selectedColor,
      lineStyle: outlineSettings.lineStyle,
      lineWidth: outlineSettings.lineWidth,
      filled: outlineSettings.filled,
      fillOpacity: outlineSettings.fillOpacity,
      snapMode: outlineSettings.snapMode,
      visible: true,
      order: (mapData.outlines ?? []).length
    };

    onOutlinesChange([...(mapData.outlines ?? []), newOutline]);
    drawingCursorRef.current = null;
    setDrawingVertices([]);
  }, [drawingVertices, mapData, selectedColor, outlineSettings, onOutlinesChange, worldPerPixel]);

  const handlePointerDown = useCallback((e: PointerEvent) => {
    const world = getWorldCoords(e);
    if (!world) return;

    // If editing a selected outline, check for vertex drag
    if (selectedOutlineId != null && selectedOutlineId !== '' && mapData?.outlines != null) {
      const outline = mapData.outlines.find(o => o.id === selectedOutlineId);
      if (outline) {
        const vertexIdx = findVertexAtPoint(world.worldX, world.worldY, outline);
        if (vertexIdx >= 0) {
          setDraggingVertexIndex(vertexIdx);
          dragStartRef.current = { worldX: world.worldX, worldY: world.worldY };
          e.preventDefault();
          return;
        }
      }
    }

    // The second press of a double-click: the dblclick that follows closes
    // the outline, so this press must not add a vertex or start a new outline.
    if (e.detail > 1) return;

    if (drawingVertices.length > 0) {
      // A click on the first vertex closes the outline; any other click adds a vertex.
      const first = drawingVertices[0];
      const closeRadius = CLOSE_RADIUS_PX * worldPerPixel();
      if (drawingVertices.length >= 3 && Math.hypot(world.worldX - first.x, world.worldY - first.y) <= closeRadius) {
        finishDrawing();
        return;
      }
      setDrawingVertices(prev => [...prev, { x: world.worldX, y: world.worldY }]);
      return;
    }

    // Check if clicking an existing outline
    const hitOutline = findOutlineAtPoint(world.worldX, world.worldY);
    if (hitOutline) {
      setSelectedOutlineId(hitOutline.id);
      setOutlineSettingsState({
        lineStyle: hitOutline.lineStyle,
        lineWidth: hitOutline.lineWidth,
        filled: hitOutline.filled,
        fillOpacity: hitOutline.fillOpacity,
        snapMode: hitOutline.snapMode
      });
      return;
    }

    // Deselect if clicking empty space with an outline selected
    if (selectedOutlineId != null) {
      setSelectedOutlineId(null);
      return;
    }

    // Start new outline drawing
    setDrawingVertices([{ x: world.worldX, y: world.worldY }]);
  }, [getWorldCoords, drawingVertices, selectedOutlineId, mapData, findOutlineAtPoint, findVertexAtPoint, worldPerPixel, finishDrawing]);

  const handlePointerMove = useCallback((e: PointerEvent) => {
    if (drawingVertices.length > 0) {
      const cursor = getWorldCoords(e);
      drawingCursorRef.current = cursor ? { x: cursor.worldX, y: cursor.worldY } : null;
      onDrawingCursorMove?.();
      return;
    }
    if (draggingVertexIndex < 0 || !dragStartRef.current || selectedOutlineId == null || mapData?.outlines == null) return;
    const world = getWorldCoords(e);
    if (!world) return;

    const deltaX = world.worldX - dragStartRef.current.worldX;
    const deltaY = world.worldY - dragStartRef.current.worldY;
    dragStartRef.current = { worldX: world.worldX, worldY: world.worldY };

    const outlines = mapData.outlines.map(o => {
      if (o.id !== selectedOutlineId) return o;
      const newVertices = [...o.vertices];
      const v = newVertices[draggingVertexIndex];
      newVertices[draggingVertexIndex] = { x: v.x + deltaX, y: v.y + deltaY };
      return { ...o, vertices: newVertices };
    });
    onOutlinesChange(outlines);
  }, [drawingVertices.length, draggingVertexIndex, selectedOutlineId, mapData, getWorldCoords, onOutlinesChange, onDrawingCursorMove]);

  const handlePointerUp = useCallback((_e: PointerEvent) => {
    if (draggingVertexIndex >= 0) {
      setDraggingVertexIndex(-1);
      dragStartRef.current = null;
    }
  }, [draggingVertexIndex]);

  const handleDoubleClick = useCallback((_e: MouseEvent) => {
    finishDrawing();
  }, [finishDrawing]);

  const handleContextMenu = useCallback((_e: MouseEvent) => {
    // Context menu handled by OutlineLayer via windrose:hex-context-menu
  }, []);

  const cancelDrawing = useCallback(() => {
    drawingCursorRef.current = null;
    setDrawingVertices([]);
    setSelectedOutlineId(null);
    setDraggingVertexIndex(-1);
  }, []);

  const deleteOutline = useCallback((outlineId: string) => {
    if (!mapData) return;
    const outlines = removeById<Outline>(mapData.outlines, outlineId);
    onOutlinesChange(outlines);
    if (selectedOutlineId === outlineId) setSelectedOutlineId(null);
  }, [mapData, onOutlinesChange, selectedOutlineId]);

  const updateOutline = useCallback((outlineId: string, updates: Partial<Outline>) => {
    if (!mapData) return;
    const outlines = updateById<Outline>(mapData.outlines, outlineId, updates);
    onOutlinesChange(outlines);
  }, [mapData, onOutlinesChange]);

  const deselectOutline = useCallback(() => {
    setSelectedOutlineId(null);
  }, []);

  return {
    drawingVertices,
    drawingCursorRef,
    selectedOutlineId,
    isActive,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleDoubleClick,
    handleContextMenu,
    cancelDrawing,
    deleteOutline,
    updateOutline,
    deselectOutline,
    outlineSettings,
    setOutlineSettings
  };
}

export { useOutlineTools, finalizeOutlineVertices };