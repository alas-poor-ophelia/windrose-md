/**
 * SelectionActionsOverlay.tsx
 *
 * Unified selection toolbar (replaced the old object, text and multi-select toolbars)
 * Renders a bronze-themed card anchored to the selected item(s)
 * with labeled actions in a 2-column grid.
 */

import type { MapData } from '#types/core/map.types';
import type { VNode } from 'preact';
import type { IGeometry } from '#types/core/geometry.types';
import type { SelectedItem } from '#types/contexts/context.types';
import type { MapObject } from '#types/objects/object.types';
import type { SelectionAction } from './selectionActionBuilders';
import type { CustomColor } from '#types/core/common.types';
import type { MenuItem } from 'obsidian';

import { useEffect, useState } from 'preact/hooks';
import { computeToolbarPosition } from './toolbarPosition';
import { openNoteInNewTab } from '../../persistence/noteOperations';
import { ColorPicker } from '../shared/ColorPicker';
import { CornerBrackets } from '../shared/CornerBrackets';
import { getActiveLayer } from '../../persistence/layerAccessor';
import { getObjectAtPosition } from '../../objects/objectOperations';
import { getSelectionBounds } from '../../objects/selectionBounds';
import { pickLadderObject } from '../../objects/ladderHitTest';
import { classicHitRung } from '../../objects/hexSlotPositioner';
import { Menu } from 'obsidian';
import { SelectionCardFiligree } from './SelectionCardFiligree';
import { Icon } from '../shared/Icon';
import { InternalLink } from '../shared/InternalLink';
import { Z_INDEX } from '../../core/dmtConstants';
import type { SelectionContextMenuDetail } from '../../core/windroseEvents';
import { isForeignInstanceEvent } from '../../core/windroseEvents';
import { useMapState } from '../../context/MapContext';
import { tooltipRef } from '../shared/obsidianTooltip';












interface SelectionActionsOverlayProps {
  selectedItems: SelectedItem[];
  actions: SelectionAction[];
  mapData: MapData;
  canvasRef: { current: HTMLCanvasElement | null };
  containerRef: { current: HTMLElement | null };
  geometry: IGeometry;
  selectionType: 'object' | 'text' | 'multi' | 'shapeOverlay';

  // Resize slider state
  isResizeMode?: boolean;
  onScaleChange?: (scale: number) => void;

  // Color picker state
  showColorPicker?: boolean;
  currentColor?: string;
  onColorSelect?: (color: string) => void;
  onColorPickerClose?: () => void;
  onColorReset?: () => void;
  customColors?: CustomColor[];
  onAddCustomColor?: (color: string) => void;
  onDeleteCustomColor?: (colorId: string) => void;
  pendingCustomColorRef?: { current: string | null };
  colorButtonRef?: { current: HTMLButtonElement | null };

  // Multi-select count
  selectionCount?: number;

  // Player light section
  isPlayer?: boolean;
  lightEnabled?: boolean;
  lightRadius?: number;
  lightColor?: string;
  onLightToggle?: () => void;
  onLightRadiusChange?: (radius: number) => void;
  onLightColorSelect?: (color: string) => void;
  showLightColorPicker?: boolean;
  onLightColorSwatchClick?: () => void;
  onLightColorPickerClose?: () => void;
  lightColorButtonRef?: { current: HTMLButtonElement | null };
  distanceUnit?: string;
}


const SelectionActionsOverlay = ({
  selectedItems,
  actions,
  mapData,
  canvasRef,
  containerRef,
  geometry,
  selectionType,
  isResizeMode,
  onScaleChange,
  showColorPicker,
  currentColor,
  onColorSelect,
  onColorPickerClose,
  onColorReset,
  customColors,
  onAddCustomColor,
  onDeleteCustomColor,
  pendingCustomColorRef,
  colorButtonRef,
  selectionCount,
  isPlayer,
  lightEnabled,
  lightRadius,
  lightColor,
  onLightToggle,
  onLightRadiusChange,
  onLightColorSelect,
  showLightColorPicker,
  onLightColorSwatchClick,
  onLightColorPickerClose,
  lightColorButtonRef,
  distanceUnit
}: SelectionActionsOverlayProps): VNode | null => {
  // Per-mount instance id: this overlay always renders inside the MapCanvas
  // provider tree, and must only claim context-menu events from its own mount.
  const { instanceId, viewController, screenToGrid, screenToWorld, ladder, getActiveLevel } = useMapState();

  // Hide (via CSS, in the JSX below) mid pan/zoom gesture; reanchor on
  // commit. The card's bounds are computed from committed viewState and
  // would detach from the selection mid-gesture (same design as
  // usePartyPinCardPosition + PartyPinControls).
  const [isViewGesturing, setIsViewGesturing] = useState(false);
  useEffect(() => {
    if (!viewController) return undefined;
    return viewController.subscribeLive(() => {
      setIsViewGesturing(viewController.isGesturing());
    });
  }, [viewController]);

  const isNotePin = selectedItems.length === 1 && (selectedItems[0].data as MapObject | undefined)?.type === 'note_pin';
  const [linksExpanded, setLinksExpanded] = useState(isNotePin);

  // Context menu via Obsidian Menu API
  useEffect(() => {
    const handler = (e: CustomEvent<SelectionContextMenuDetail>): void => {
      const detail = e.detail;
      // Foreign mount's event: don't act on it — and don't claim it either.
      if (isForeignInstanceEvent(detail, instanceId)) return;
      if (detail.handled === true) return;
      // Claimant rule (mirrored in ObjectLayer): a right-click that lands on
      // an object NOT in this selection belongs to ObjectLayer, which selects
      // that object and shows its menu. Everything else while this overlay is
      // mounted (on the selection, or on empty map) is ours. Disjoint
      // predicates, so listener registration order cannot pick the winner.
      const objects = getActiveLayer(mapData).objects ?? [];
      let hit: MapObject | null = null;
      if (ladder !== null) {
        const world = screenToWorld(detail.clientX, detail.clientY);
        if (world != null) {
          const zoom = viewController?.getLive().zoom ?? mapData.viewState?.zoom ?? 1;
          hit = pickLadderObject(objects, world.worldX, world.worldY, {
            ladder, level: getActiveLevel(), zoom, orientation: mapData.orientation ?? 'flat'
          });
        }
      } else {
        const coords = screenToGrid(detail.clientX, detail.clientY);
        if (coords != null) hit = getObjectAtPosition(objects, coords.x, coords.y, classicHitRung(mapData));
      }
      if (hit != null && !selectedItems.some(s => s.id === hit.id)) return;
      detail.handled = true;
      const { screenX, screenY } = detail;

      const menu = new Menu();
      const visibleActions = actions.filter(a => a.visible === true && a.disabled !== true);

      let lastGroup: string | null = null;
      for (const action of visibleActions) {
        if (lastGroup != null && lastGroup !== '' && action.group !== lastGroup) {
          menu.addSeparator();
        }
        lastGroup = action.group;

        menu.addItem((item: MenuItem) => {
          item.setTitle(action.label);
          item.setIcon(action.icon);
          if (action.id === 'delete') item.setWarning(true);
          item.onClick(() => action.invoke());
        });
      }

      menu.showAtPosition({ x: screenX, y: screenY });
    };

    const doc = canvasRef.current?.ownerDocument ?? activeDocument;
    doc.addEventListener('windrose:selection-context-menu', handler);
    return () => doc.removeEventListener('windrose:selection-context-menu', handler);
  }, [actions, instanceId, screenToGrid, screenToWorld, ladder, getActiveLevel, viewController, mapData, selectedItems, canvasRef]);

  const hasRequiredRefs = selectedItems.length > 0 && canvasRef.current != null && containerRef.current != null;

  const bounds = hasRequiredRefs
    ? getSelectionBounds(selectedItems as Parameters<typeof getSelectionBounds>[0], mapData, canvasRef, containerRef, geometry, ladder)
    : null;

  const visibleActions = actions.filter(a => a.visible === true);
  const iconOnlyActions = visibleActions.filter(a => a.iconOnly === true);
  const primaryActions = visibleActions.filter(a => a.iconOnly !== true && a.group !== 'links');
  const linkActions = visibleActions.filter(a => a.group === 'links' && a.iconOnly !== true);

  // Layout calculation
  const colWidth = 100;
  const rowHeight = 30;
  const cardPadding = 8;
  const separatorHeight = 1;

  const primaryRows: SelectionAction[][] = [];
  for (let i = 0; i < primaryActions.length; i += 2) {
    primaryRows.push(primaryActions.slice(i, i + 2));
  }

  // Add links row if there are link actions
  const hasLinks = linkActions.length > 0;

  const cardWidth = colWidth * 2 + cardPadding * 2 + 8;
  let cardHeight = cardPadding * 2
    + primaryRows.length * rowHeight
    + (primaryRows.length > 1 ? (primaryRows.length - 1) * 2 : 0);

  // Add separator + links toggle row
  if (hasLinks) {
    cardHeight += separatorHeight + 4 + rowHeight;
  }

  // Expanded links
  if (hasLinks && linksExpanded) {
    cardHeight += linkActions.length * rowHeight + 4;
  }

  // Footer icons row
  if (iconOnlyActions.length > 0) {
    cardHeight += separatorHeight + 4 + 28;
  }

  // Resize slider
  if (isResizeMode === true) {
    cardHeight += separatorHeight + 4 + 32;
  }

  // Player light controls (header row + optional controls row)
  if (isPlayer === true) {
    cardHeight += separatorHeight + 4 + 24;
    if (lightEnabled === true) cardHeight += 4 + 24;
  }

  // Multi-select badge
  const isMulti = selectionType === 'multi';
  if (isMulti) {
    cardHeight += 28 + 4;
  }

  // Linked note display
  const linkedNote = selectionType === 'object' && selectedItems.length === 1
    ? (selectedItems[0].data as MapObject | undefined)?.linkedNote as string | null : null;
  const linkedNoteHeight = linkedNote != null && linkedNote !== '' ? 32 : 0;
  const linkedNoteGap = linkedNote != null && linkedNote !== '' ? 4 : 0;

  const toolbarPos = computeToolbarPosition({
    bounds,
    containerRef,
    toolbarWidth: cardWidth,
    toolbarHeight: cardHeight,
    extraHeight: linkedNoteGap + linkedNoteHeight
  });
  if (!hasRequiredRefs || !bounds || !toolbarPos) return null;

  // Resize slider mode for objects
  const currentScale = selectionType === 'object' && selectedItems.length === 1
    ? (getActiveLayer(mapData).objects?.find(o => o.id === selectedItems[0].id)?.scale ?? 1.0)
    : 1.0;

  // Linked note Y position
  let linkedNoteY: number | undefined;
  if (linkedNote != null && linkedNote !== '') {
    if (toolbarPos.shouldFlipAbove) {
      linkedNoteY = toolbarPos.toolbarY - linkedNoteGap - linkedNoteHeight;
    } else {
      linkedNoteY = toolbarPos.toolbarY + cardHeight + linkedNoteGap;
    }
  }

  const renderActionButton = (action: SelectionAction, fullWidth = false): VNode => {
    if (action.special === 'color') {
      return (
        <div key={action.id} className={`windrose-sel-action ${fullWidth ? 'windrose-sel-action-full' : ''}`}>
          <button
            ref={(el) => { if (el != null && colorButtonRef != null) colorButtonRef.current = el; tooltipRef(action.label)(el); }}
            className="windrose-sel-action-btn windrose-sel-color-btn"
            onClick={(e) => action.invoke(e)}
          >
            <span className="windrose-sel-color-swatch" style={{ backgroundColor: currentColor ?? '#ffffff' }} />
            <span className="windrose-sel-action-label">{action.label}</span>
          </button>
          {showColorPicker === true && (
            <ColorPicker
              isOpen={showColorPicker}
              selectedColor={currentColor ?? '#ffffff'}
              onColorSelect={(color: string) => onColorSelect?.(color)}
              onClose={() => onColorPickerClose?.()}
              onReset={() => onColorReset?.()}
              customColors={customColors ?? []}
              onAddCustomColor={onAddCustomColor}
              onDeleteCustomColor={onDeleteCustomColor}
              pendingCustomColorRef={pendingCustomColorRef}
              title="Object color"
              closeOnSelect
              position="above"
              portalled
              anchorRef={colorButtonRef}
            />
          )}
        </div>
      );
    }

    const classes = [
      'windrose-sel-action-btn',
      action.id === 'delete' && 'windrose-sel-action-delete',
      action.active === true && 'windrose-sel-action-active',
      action.disabled === true && 'windrose-sel-action-disabled'
    ].filter(Boolean).join(' ');

    return (
      <div key={action.id} className={`windrose-sel-action ${fullWidth ? 'windrose-sel-action-full' : ''}`}>
        <button
          className={classes}
          onClick={(e) => action.disabled !== true && action.invoke(e)}
          ref={tooltipRef(action.label)}
          disabled={action.disabled}
        >
          <Icon icon={action.icon} />
          <span className="windrose-sel-action-label">{action.label}</span>
        </button>
      </div>
    );
  };

  return (
    <>
      {/* Linked Note Display */}
      {linkedNote != null && linkedNote !== '' && linkedNoteY !== undefined && (
        <div
          className="windrose-selection-linked-note"
          style={{
            position: 'absolute',
            left: `${bounds.screenX}px`,
            top: `${linkedNoteY}px`,
            transform: 'translateX(-50%)',
            pointerEvents: isViewGesturing ? 'none' : 'auto',
            zIndex: Z_INDEX.TOOLBAR,
            visibility: isViewGesturing ? 'hidden' : 'visible'
          }}
        >
          <div className="windrose-note-display-link">
            <Icon icon="lucide-scroll-text" />
            <InternalLink
              link={linkedNote.replace(/\.md$/, '')}
              onClick={(e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                void openNoteInNewTab(linkedNote);
              }}
            />
            <Icon icon="lucide-external-link" />
          </div>
        </div>
      )}

      {/* Selection Card */}
      <div
        className="windrose-selection-card"
        style={{
          position: 'absolute',
          left: `${toolbarPos.toolbarX}px`,
          top: `${toolbarPos.toolbarY}px`,
          width: `${cardWidth}px`,
          // Hide (never unmount) mid-gesture: unmounting would tear down an
          // open ColorPicker or the resize slider's pointer capture. Matches
          // PartyPinControls' hide-during-gesture mechanism.
          pointerEvents: isViewGesturing ? 'none' : 'auto',
          zIndex: Z_INDEX.TOOLBAR,
          visibility: isViewGesturing ? 'hidden' : 'visible'
        }}
      >
        <CornerBrackets classPrefix="windrose-selection-card-bracket" variant="minimal" filterId="sel-bracket" />
        <SelectionCardFiligree />

        <div className="windrose-selection-card-content">
          {/* Multi-select badge */}
          {isMulti && (
            <div className="windrose-sel-multi-badge">
              <Icon icon="lucide-box-select" size={14} />
              <span>{selectionCount ?? selectedItems.length} selected</span>
            </div>
          )}

          {/* Primary action rows (2-column grid) */}
          <div className="windrose-sel-grid">
            {primaryRows.map((row, rowIdx) => (
              <div key={rowIdx} className="windrose-sel-row">
                {row.map(action => renderActionButton(action, row.length === 1))}
              </div>
            ))}
          </div>

          {/* Links section */}
          {hasLinks && (
            <>
              <div className="windrose-sel-separator" />
              <button
                className={`windrose-sel-links-toggle ${linksExpanded ? 'expanded' : ''}`}
                onClick={() => setLinksExpanded(!linksExpanded)}
              >
                <Icon icon="lucide-link-2" />
                <span>Links</span>
                <Icon icon={linksExpanded ? 'lucide-chevron-up' : 'lucide-chevron-down'} />
              </button>
              {linksExpanded && (
                <div className="windrose-sel-links-panel">
                  {linkActions.map(action => renderActionButton(action, true))}
                </div>
              )}
            </>
          )}

          {/* Resize slider */}
          {isResizeMode === true && (
            <>
              <div className="windrose-sel-separator" />
              <div className="windrose-sel-resize-row">
                <Icon icon="lucide-scaling" size={14} />
                <input
                  type="range"
                  className="windrose-scale-slider"
                  min="25" max="130" step="5"
                  value={Math.round(currentScale * 100)}
                  onInput={(e: Event) => onScaleChange?.(parseInt((e.target as HTMLInputElement).value) / 100)}
                  ref={tooltipRef(`Scale: ${Math.round(currentScale * 100)}%`)}
                />
                <span className="windrose-sel-resize-value">{Math.round(currentScale * 100)}%</span>
              </div>
            </>
          )}

          {/* Player light controls */}
          {isPlayer === true && (
            <>
              <div className="windrose-sel-separator" />
              <div className="windrose-sel-player-section">
                <div className="windrose-sel-player-header" onClick={() => onLightToggle?.()}>
                  <Icon icon="lucide-sun" size={14} />
                  <span>Light</span>
                  <label className="windrose-sel-toggle-switch" onClick={(e: Event) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={lightEnabled === true}
                      onChange={() => onLightToggle?.()}
                    />
                    <span className="windrose-sel-toggle-slider" />
                  </label>
                </div>
                {lightEnabled === true && (
                  <div className="windrose-sel-player-row">
                    <input
                      type="number"
                      className="windrose-sel-radius-input"
                      value={lightRadius ?? 30}
                      min="1"
                      step="5"
                      onInput={(e: Event) => onLightRadiusChange?.(parseInt((e.target as HTMLInputElement).value) || 30)}
                    />
                    <span className="windrose-sel-unit-label">{distanceUnit ?? 'ft'}</span>
                    <button
                      ref={(el) => { if (el != null && lightColorButtonRef != null) lightColorButtonRef.current = el; tooltipRef('Light color')(el); }}
                      className="windrose-sel-light-color-swatch"
                      onClick={() => onLightColorSwatchClick?.()}
                    >
                      <span className="windrose-sel-color-swatch" style={{ backgroundColor: lightColor ?? 'rgba(255, 255, 100, 1)' }} />
                    </button>
                    {showLightColorPicker === true && (
                      <ColorPicker
                        isOpen={showLightColorPicker}
                        selectedColor={lightColor ?? 'rgba(255, 255, 100, 1)'}
                        onColorSelect={(color: string) => onLightColorSelect?.(color)}
                        onClose={() => onLightColorPickerClose?.()}
                        onReset={() => {}}
                        title="Light color"
                        position="above"
                        portalled
                        anchorRef={lightColorButtonRef}
                      />
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Footer icon row (freeform, copy link) */}
          {iconOnlyActions.length > 0 && (
            <>
              <div className="windrose-sel-separator" />
              <div className="windrose-sel-footer-icons">
                {iconOnlyActions.map(action => (
                  <button
                    key={action.id}
                    className={`windrose-sel-icon-btn ${action.active === true ? 'windrose-sel-action-active' : ''}`}
                    onClick={(e) => action.invoke(e)}
                    ref={tooltipRef(action.label)}
                  >
                    <Icon icon={action.icon} />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
};

export { SelectionActionsOverlay };