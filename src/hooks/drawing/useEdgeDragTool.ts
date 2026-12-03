/**
 * useEdgeDragTool.ts
 *
 * Manages edge painting/erasing via drag.
 * Owns its own isDrawing state for edge drag strokes.
 */

import type { MapData } from '#types/core/map.types';
import type { ToolId } from '#types/tools/tool.types';
import type { Edge } from '#types/core/rendering.types';
import type { ExtendedGeometry, MapStateContextValue } from '#types/contexts/context.types';

import { useRef, useState } from 'preact/hooks';
import { addEdge, removeEdge } from '../../drawing/edgeOperations';
import { getActiveLayer } from '../../persistence/layerAccessor';








interface UseEdgeDragToolOptions {
  currentTool: ToolId;
  mapData: MapData | null;
  geometry: ExtendedGeometry | null;
  selectedColor: string;
  selectedOpacity: number;
  /** Per-stroke edge thickness in px; null = automatic (theme-derived). */
  edgeWidth?: number | null;
  screenToWorld: MapStateContextValue['screenToWorld'];
  getClientCoords: MapStateContextValue['getClientCoords'];
  onEdgesChange: (edges: Edge[], skipHistory?: boolean) => void;
}

interface UseEdgeDragToolResult {
  edgeIsDrawing: boolean;
  toggleEdge: (worldX: number, worldY: number, shouldPaint: boolean) => void;
  processEdgeDuringDrag: (e: PointerEvent | MouseEvent | TouchEvent) => void;
  startEdgeDrawing: (e: PointerEvent | MouseEvent | TouchEvent) => void;
  stopEdgeDrawing: () => void;
  cancelEdgeDrawing: () => void;
}

function useEdgeDragTool({
  currentTool, mapData, geometry, selectedColor, selectedOpacity,
  edgeWidth = null, screenToWorld, getClientCoords, onEdgesChange
}: UseEdgeDragToolOptions): UseEdgeDragToolResult {

  const [edgeIsDrawing, setEdgeIsDrawing] = useState<boolean>(false);
  // Per-stroke dedupe set, mutated in place (no re-render per edge; .has()
  // never reads a stale render's copy).
  const processedEdgesRef = useRef<Set<string>>(new Set());
  const strokeInitialEdgesRef = useRef<Edge[] | null>(null);
  // Last pointer position of the stroke; its direction decides corners, so a
  // drag along a grid line never adds a stub of the crossing edge.
  const lastWorldRef = useRef<{ worldX: number; worldY: number } | null>(null);

  const toggleEdge = (worldX: number, worldY: number, shouldPaint: boolean, axis?: 'horizontal' | 'vertical'): void => {
    if (!mapData || !geometry || geometry.type !== 'grid') return;

    const activeLayer = getActiveLayer(mapData);

    const edgeInfo = geometry.screenToEdge(worldX, worldY, 0.15, axis);
    if (!edgeInfo) return;

    const { x, y, side } = edgeInfo;

    const isBatchedStroke = strokeInitialEdgesRef.current !== null;

    if (shouldPaint) {
      const newEdges = addEdge(activeLayer.edges, x, y, side, selectedColor, selectedOpacity, edgeWidth ?? undefined);
      onEdgesChange(newEdges, isBatchedStroke);
    } else {
      const newEdges = removeEdge(activeLayer.edges, x, y, side);
      onEdgesChange(newEdges, isBatchedStroke);
    }
  };

  const processEdgeDuringDrag = (e: PointerEvent | MouseEvent | TouchEvent): void => {
    if (!geometry || geometry.type !== 'grid') return;

    const { clientX, clientY } = getClientCoords(e);
    const worldCoords = screenToWorld(clientX, clientY);
    if (!worldCoords) return;

    const last = lastWorldRef.current;
    let axis: 'horizontal' | 'vertical' | undefined;
    if (last) {
      const dx = Math.abs(worldCoords.worldX - last.worldX);
      const dy = Math.abs(worldCoords.worldY - last.worldY);
      if (dx !== dy) axis = dx > dy ? 'horizontal' : 'vertical';
    }
    lastWorldRef.current = { worldX: worldCoords.worldX, worldY: worldCoords.worldY };

    const edgeInfo = geometry.screenToEdge(worldCoords.worldX, worldCoords.worldY, 0.15, axis);
    if (edgeInfo == null) return;

    const edgeKey = `${edgeInfo.x},${edgeInfo.y},${edgeInfo.side}`;

    if (processedEdgesRef.current.has(edgeKey)) return;

    processedEdgesRef.current.add(edgeKey);

    const shouldPaint = currentTool === 'edgeDraw';
    toggleEdge(worldCoords.worldX, worldCoords.worldY, shouldPaint, axis);
  };

  const startEdgeDrawing = (e: PointerEvent | MouseEvent | TouchEvent): void => {
    if (!mapData) return;

    const activeLayer = getActiveLayer(mapData);

    setEdgeIsDrawing(true);
    processedEdgesRef.current.clear();
    lastWorldRef.current = null;
    strokeInitialEdgesRef.current = [...(activeLayer.edges ?? [])];
    processEdgeDuringDrag(e);
  };

  const stopEdgeDrawing = (): void => {
    if (!edgeIsDrawing) return;

    setEdgeIsDrawing(false);
    processedEdgesRef.current.clear();

    if (strokeInitialEdgesRef.current !== null && mapData != null) {
      const activeLayer = getActiveLayer(mapData);
      if (JSON.stringify(activeLayer.edges ?? []) !== JSON.stringify(strokeInitialEdgesRef.current)) {
        onEdgesChange(activeLayer.edges ?? [], false);
      }
      strokeInitialEdgesRef.current = null;
    }
  };

  const cancelEdgeDrawing = (): void => {
    if (edgeIsDrawing) {
      setEdgeIsDrawing(false);
      processedEdgesRef.current.clear();
      strokeInitialEdgesRef.current = null;
    }
  };

  return {
    edgeIsDrawing,
    toggleEdge, processEdgeDuringDrag,
    startEdgeDrawing, stopEdgeDrawing, cancelEdgeDrawing
  };
}

export { useEdgeDragTool };