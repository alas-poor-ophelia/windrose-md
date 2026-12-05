/**
 * ShapeOverlayLayer.tsx
 *
 * Interaction layer for placing shape overlays (rectangle/circle).
 * Registers handlers with EventHandlerContext and renders
 * a preview overlay canvas during 2-click placement.
 */

import type { ToolId } from '#types/tools/tool.types';
import type { VNode } from 'preact';
import type { ShapeOverlay } from '#types/core/map.types';

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useMapState } from '../../context/MapContext';
import { getSettings } from '../../core/settingsAccessor';
import { getEffectiveDistanceSettings } from '../../drawing/distanceOperations';
import { useMapSelection } from '../../context/MapSelectionContext';
import { useLayerHandlers } from '../../hooks/canvas/useLayerHandlers';
import { useShapeOverlayTools } from '../../hooks/interactions/useShapeOverlayTools';
import { snapShapeOverlayToGrid } from '../../objects/shapeOverlayOperations';
import { getNextRotation } from '../../drawing/rotationOperations';
import { buildShapeOverlayActions } from '../toolbars/selectionActionBuilders';
import { SelectionActionsOverlay } from '../toolbars/SelectionActionsOverlay';
import { ShapePreviewOverlay } from './ShapePreviewOverlay';
import { Icon } from '../shared/Icon';
import { Z_INDEX } from '../../core/dmtConstants';
import { tooltipRef } from '../shared/obsidianTooltip';
import { shouldHandleMapKey } from '../../utils/keyboardTargets';


export interface ShapeOverlayLayerProps {
  currentTool: ToolId;
  selectedColor: string;
  selectedOpacity: number;
  onShapeOverlaysChange: (shapeOverlays: ShapeOverlay[]) => void;
  /** Sidebar freeform toggle: placement skips the grid snap when on */
  freeformPlacementMode?: boolean;
}

const ShapeOverlayLayer = ({
  currentTool,
  selectedColor,
  selectedOpacity,
  onShapeOverlaysChange,
  freeformPlacementMode = false
}: ShapeOverlayLayerProps): VNode | null => {
  const { canvasRef, containerRef, mapData, geometry, screenToWorld, distanceOverrides } = useMapState();
  const { selectedItem, setSelectedItem, isDraggingSelection } = useMapSelection();

  const isShapeTool = currentTool === 'shape';
  const isShapeSelected = selectedItem?.type === 'shapeOverlay' && !isDraggingSelection;

  const {
    preview,
    handlePointerDown,
    handlePointerMove,
    cancelPlacement,
    handleShapeSelection,
    handleShapeDragging,
    stopShapeDragging,
    deleteShapeOverlay,
    updateShapeOverlay,
    activeShape,
    setActiveShape,
    isFreeformPlacement
  } = useShapeOverlayTools({
    currentTool,
    selectedColor,
    selectedOpacity,
    mapData,
    geometry,
    screenToWorld,
    onShapeOverlaysChange,
    freeformPlacementMode
  });

  // Always expose handleShapeSelection so the select tool can hit shapes
  useLayerHandlers('shapeOverlay', {
    handleShapeSelection, handleShapeDragging, stopShapeDragging,
    handlePointerDown: isShapeTool ? handlePointerDown : undefined,
    handlePointerMove: isShapeTool ? handlePointerMove : undefined
  });

  // ESC to cancel placement
  useEffect(() => {
    if (!isShapeTool) return undefined;
    const handler = (e: KeyboardEvent): void => {
      // Escape in the note editor (or another map) is not ours to swallow.
      if (!shouldHandleMapKey(e, canvasRef.current)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelPlacement();
      }
    };
    const doc = canvasRef.current?.ownerDocument ?? activeDocument;
    doc.addEventListener('keydown', handler);
    return () => doc.removeEventListener('keydown', handler);
  }, [isShapeTool, cancelPlacement, canvasRef]);

  // Delete/Backspace removes the selected shape, as for objects
  const selectedShapeId = isShapeSelected ? selectedItem.id : null;
  useEffect(() => {
    if (selectedShapeId == null) return undefined;
    const handler = (e: KeyboardEvent): void => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (!shouldHandleMapKey(e, canvasRef.current)) return;
      e.preventDefault();
      deleteShapeOverlay(selectedShapeId);
      setSelectedItem(null);
    };
    const doc = canvasRef.current?.ownerDocument ?? activeDocument;
    doc.addEventListener('keydown', handler);
    return () => doc.removeEventListener('keydown', handler);
  }, [selectedShapeId, deleteShapeOverlay, setSelectedItem, canvasRef]);

  const distanceSettings = useMemo(() => {
    if (!mapData) return null;
    return getEffectiveDistanceSettings(mapData.mapType, getSettings(), distanceOverrides ?? null);
  }, [mapData, distanceOverrides]);

  const [showShapeColorPicker, setShowShapeColorPicker] = useState(false);
  const shapeColorBtnRef = useRef<HTMLButtonElement>(null);

  const handleShapeColorClick = useCallback(() => {
    setShowShapeColorPicker(prev => !prev);
  }, []);

  const handleShapeColorSelect = useCallback((color: string) => {
    if (selectedItem?.type === 'shapeOverlay') {
      updateShapeOverlay(selectedItem.id, { color });
    }
  }, [selectedItem, updateShapeOverlay]);

  const handleShapeColorPickerClose = useCallback(() => {
    setShowShapeColorPicker(false);
  }, []);

  const handleShapeDelete = useCallback(() => {
    if (selectedItem?.type === 'shapeOverlay') {
      deleteShapeOverlay(selectedItem.id);
    }
  }, [selectedItem, deleteShapeOverlay]);

  // Snapping quantises the stored world geometry (cell center + whole-cell
  // extent); going freeform keeps the geometry and only clears the flag.
  const handleShapeFreeformToggle = useCallback(() => {
    if (selectedItem?.type !== 'shapeOverlay') return;
    const shape = mapData?.shapeOverlays?.find(s => s.id === selectedItem.id);
    if (!shape) return;

    if (shape.freeform === true) {
      // Snapping back onto the grid needs geometry; without it, leave the
      // shape freeform rather than writing a no-op update.
      if (!geometry) return;
      const snapped = snapShapeOverlayToGrid(
        { worldPosition: shape.worldPosition, size: shape.size, halfWidth: shape.halfWidth, halfHeight: shape.halfHeight },
        geometry
      );
      updateShapeOverlay(selectedItem.id, {
        worldPosition: snapped.worldPosition,
        size: snapped.size,
        halfWidth: snapped.halfWidth,
        halfHeight: snapped.halfHeight,
        freeform: false
      });
      return;
    }

    updateShapeOverlay(selectedItem.id, { freeform: true });
  }, [selectedItem, mapData, geometry, updateShapeOverlay]);

  // Rotation cycles the shared 45-degree steps; circles never expose the action
  const handleShapeRotate = useCallback(() => {
    if (selectedItem?.type !== 'shapeOverlay') return;
    const shape = mapData?.shapeOverlays?.find(s => s.id === selectedItem.id);
    if (!shape) return;
    updateShapeOverlay(selectedItem.id, { rotation: getNextRotation(shape.rotation ?? 0) });
  }, [selectedItem, mapData, updateShapeOverlay]);

  // Shape tool options bar (follows region toolbar pattern) + preview overlay
  if (isShapeTool) {
    return (
      <>
      {preview && preview.shape === 'square' && preview.corner1 && preview.corner2 && (
        <ShapePreviewOverlay
          shapeType="shapeSquare"
          startPoint={preview.corner1}
          endPoint={preview.corner2}
          geometry={geometry}
          mapData={mapData}
          canvasRef={canvasRef}
          containerRef={containerRef}
          distanceSettings={distanceSettings}
        />
      )}
      {preview && preview.shape === 'circle' && (
        <ShapePreviewOverlay
          shapeType="shapeCircle"
          startPoint={preview.circleEdge ?? preview.center}
          endPoint={preview.circleCenter ?? preview.center}
          geometry={geometry}
          mapData={mapData}
          canvasRef={canvasRef}
          containerRef={containerRef}
          distanceSettings={distanceSettings}
        />
      )}
      <div style={{
        position: 'fixed',
        bottom: '100px',
        left: '50%',
        transform: 'translateX(-50%)',
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: '10px',
        background: 'var(--background-secondary)',
        border: '1px solid var(--background-modifier-border)',
        borderRadius: '8px',
        padding: '8px 16px',
        zIndex: Z_INDEX.INTERACTIVE_LAYER,
        boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
        whiteSpace: 'nowrap'
      }}>
        <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>Shape:</span>
        <button
          onClick={() => setActiveShape('square')}
          ref={tooltipRef('Rectangle')}
          style={{
            padding: '4px 12px',
            background: activeShape === 'square' ? 'var(--interactive-accent)' : 'transparent',
            color: activeShape === 'square' ? 'var(--text-on-accent)' : 'var(--text-accent)',
            borderRadius: '4px',
            border: '1px solid var(--background-modifier-border)',
            cursor: 'pointer',
            fontSize: '12px',
            minHeight: '32px',
            display: 'flex',
            alignItems: 'center',
            gap: '4px'
          }}
        >
          <Icon icon="lucide-rectangle-horizontal" />
        </button>
        <button
          onClick={() => setActiveShape('circle')}
          ref={tooltipRef('Circle')}
          style={{
            padding: '4px 12px',
            background: activeShape === 'circle' ? 'var(--interactive-accent)' : 'transparent',
            color: activeShape === 'circle' ? 'var(--text-on-accent)' : 'var(--text-accent)',
            borderRadius: '4px',
            border: '1px solid var(--background-modifier-border)',
            cursor: 'pointer',
            fontSize: '12px',
            minHeight: '32px',
            display: 'flex',
            alignItems: 'center',
            gap: '4px'
          }}
        >
          <Icon icon="lucide-circle" />
        </button>
        <span style={{ color: 'var(--text-faint)', fontSize: '11px', margin: '0 4px' }}>|</span>
        <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
          {activeShape === 'square' ? 'Click two corners' : 'Click the center, then the edge'}
        </span>
        <span style={{ color: 'var(--text-faint)', fontSize: '11px' }}>
          {isFreeformPlacement ? 'Freeform placement (not snapped to the grid)' : 'Snaps to the grid. Hold Alt+Shift to place freely.'}
        </span>
      </div>
      </>
    );
  }

  // Selection overlay when a shape is selected
  if (!isShapeSelected || selectedItem == null || selectedItem.type !== 'shapeOverlay' || !mapData || !geometry) return null;

  const shapeActions = buildShapeOverlayActions(selectedItem, {
    onColorClick: handleShapeColorClick,
    onDelete: handleShapeDelete,
    onFreeformToggle: handleShapeFreeformToggle,
    onRotate: handleShapeRotate
  });

  const selectedShape = mapData?.shapeOverlays?.find(s => s.id === selectedItem.id);

  return (
    <SelectionActionsOverlay
      selectedItems={[selectedItem]}
      actions={shapeActions}
      mapData={mapData}
      canvasRef={canvasRef}
      containerRef={containerRef}
      geometry={geometry}
      selectionType="shapeOverlay"
      showColorPicker={showShapeColorPicker}
      currentColor={selectedShape?.color}
      onColorSelect={handleShapeColorSelect}
      onColorPickerClose={handleShapeColorPickerClose}
      colorButtonRef={shapeColorBtnRef}
    />
  );
};

export { ShapeOverlayLayer };