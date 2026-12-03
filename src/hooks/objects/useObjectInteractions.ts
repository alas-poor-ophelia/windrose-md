/**
 * useObjectInteractions.ts
 *
 * Orchestrator hook for object interactions. Composes focused sub-hooks:
 * - useEdgeSnapModifiers: keyboard modifier tracking
 * - useObjectHover: hover state management
 * - useObjectPlacement: object placement on click
 * - useObjectResize: corner handle resizing
 * - useObjectDragSelect: selection + drag (coupled by longPressTimerRef)
 * - useObjectModifications: color, rotation, deletion, duplication
 */

// Type-only imports
import type { ToolId } from '#types/tools/tool.types';
import type { UseObjectInteractionsResult } from '#types/hooks/objectInteractions.types';
import { useCallback, useEffect, useRef } from 'preact/hooks';
import { rotateObjectInList } from '../../objects/objectOperations';
import { useEdgeSnapModifiers } from './useEdgeSnapModifiers';
import { useObjectModifications } from './useObjectModifications';
import { useObjectHover } from './useObjectHover';
import { useObjectPlacement } from './useObjectPlacement';
import { useObjectResize } from './useObjectResize';
import { useObjectDragSelect } from './useObjectDragSelect';
import { useMapState } from '../../context/MapContext';
import { useMapOperations } from '../../context/MapContext';
import { useMapSelection } from '../../context/MapSelectionContext';
import { getActiveLayer } from '../../persistence/layerAccessor';
import { isTypingTarget } from '../../utils/keyboardTargets';


const useObjectInteractions = (
  currentTool: ToolId,
  selectedObjectType: string | null,
  freeformPlacementModeRef?: { current: boolean }
): UseObjectInteractionsResult => {
  const { mapData } = useMapState();
  const { removeObject, onObjectsChange } = useMapOperations();
  const { selectedItem, setSelectedItem, setHoveredObject, isResizeMode, setIsResizeMode, isDraggingSelection } = useMapSelection();

  // Sub-hooks
  const {
    altKeyPressedRef, shiftKeyPressedRef, edgeSnapMode, setEdgeSnapMode, freeformDragPreview
  } = useEdgeSnapModifiers();

  const {
    handleObjectWheel, handleNoteSubmit, handleObjectColorSelect, handleObjectColorReset,
    handleObjectRotation, handleObjectDeletion, handleObjectDuplicate
  } = useObjectModifications();

  const { handleHoverUpdate } = useObjectHover();

  const { handleObjectPlacement } = useObjectPlacement(
    currentTool, selectedObjectType,
    altKeyPressedRef, shiftKeyPressedRef, edgeSnapMode, freeformPlacementModeRef
  );

  const {
    isResizing, resizeCorner, getClickedCorner, handleObjectResizing, stopObjectResizing, beginResize
  } = useObjectResize();

  const { handleObjectSelection, handleObjectDragging, stopObjectDragging } = useObjectDragSelect(
    currentTool, selectedObjectType,
    altKeyPressedRef, shiftKeyPressedRef, edgeSnapMode, setEdgeSnapMode,
    beginResize, getClickedCorner
  );

  // Pass-through refs for ObjectLayer
  const objectColorBtnRef = useRef(null);
  const pendingObjectCustomColorRef = useRef(null);

  // Keyboard shortcuts for selected objects
  const handleObjectKeyDown = useCallback((e: KeyboardEvent): boolean => {
    // Defense in depth: the coordinator already filters typing targets, but
    // R/Backspace must never be swallowed from the note editor.
    if (isTypingTarget(e.target)) return false;
    if (selectedItem?.type !== 'object') {
      return false;
    }

    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (!mapData) return false;
      const updatedObjects = rotateObjectInList(getActiveLayer(mapData).objects, selectedItem.id);
      onObjectsChange(updatedObjects);

      return true;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!mapData) return false;
      e.preventDefault();
      const updatedObjects = removeObject(getActiveLayer(mapData).objects, selectedItem.id);
      onObjectsChange(updatedObjects);
      setSelectedItem(null);
      setIsResizeMode(false);
      return true;
    }

    if (e.key === 'Escape' && isResizeMode) {
      e.preventDefault();
      setIsResizeMode(false);
      return true;
    }

    return false;
  }, [selectedItem, isResizeMode, mapData, removeObject, onObjectsChange, setSelectedItem, setIsResizeMode]
  );

  useEffect(() => {
    if (currentTool !== 'select') {
      setIsResizeMode(false);
    }
  }, [currentTool, setIsResizeMode]);

  // Hover is only refreshed by pointer moves the tool does not consume, so a
  // drag, a new selection or a tool switch would leave the last object's
  // label floating where it was. Drop it; the next free move restores it.
  const selectedId = selectedItem?.id;
  useEffect(() => {
    setHoveredObject(null);
  }, [currentTool, selectedId, isDraggingSelection, setHoveredObject]);

  return {
    isResizeMode,
    setIsResizeMode,
    isResizing,
    resizeCorner,
    setHoveredObject,
    objectColorBtnRef,
    pendingObjectCustomColorRef,
    edgeSnapMode,
    setEdgeSnapMode,
    freeformDragPreview,

    handleObjectPlacement,
    handleObjectSelection,
    handleObjectDragging,
    handleObjectResizing,
    handleObjectWheel,
    handleHoverUpdate,
    stopObjectDragging,
    stopObjectResizing,
    handleObjectKeyDown,
    handleObjectRotation,
    handleObjectDeletion,
    handleObjectDuplicate,


    handleNoteSubmit,
    handleObjectColorSelect,
    handleObjectColorReset,

    getClickedCorner
  };
};

export { useObjectInteractions };