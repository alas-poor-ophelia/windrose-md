/**
 * PartyPinControls.tsx
 *
 * Floating controls card for the party pin, shown while the party pin tool
 * is active. Anchors near the pin via usePartyPinCardPosition (flip
 * above/below, edge clamping, gesture-hide) and the selection-card visual
 * language. The collapsible sections (filters & related, beacon note,
 * nearby results) live in PartyPinControlsSections.
 *
 * Range input validates at commit time: zero, negative, or non-numeric
 * values are rejected with visible feedback and never reach map data.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject, VNode } from 'preact';
import type { IGeometry, Point } from '#types/core/geometry.types';
import type { MapData, PartyPin, PartyRangeStyle } from '#types/core/map.types';
import type { ViewController } from '#types/hooks/viewController.types';

import type { PartyRangeResults } from '#types/objects/partyRange.types';

import {
  isValidRange,
  removePartyPin,
  updatePartyPin,
  resolvePinIconGlyph,
  PARTY_PIN_DEFAULTS
} from '../../objects/partyPinOperations';
import { usePartyPinCardPosition, CARD_WIDTH } from '../../hooks/interactions/usePartyPinCardPosition';
import type { PartyPinOverrideResult } from '../../objects/partyNoteOverrides';
import { PartyPinLockedHint, PartyPinNoteProperties, partyPinHintId } from './PartyPinNoteProperties';
import { ColorPicker } from '../shared/ColorPicker';
import { IconPickerPopup } from '../shared/IconPickerPopup';
import { CornerBrackets } from '../shared/CornerBrackets';
import { Icon } from '../shared/Icon';
import { Z_INDEX } from '../../core/dmtConstants';
import { tooltipRef } from '../shared/obsidianTooltip';
import { shouldHandleMapKey } from '../../utils/keyboardTargets';
import {
  PartyPinControlsFilters,
  PartyPinControlsNote,
  PartyPinControlsNearby,
  commitOnEnter
} from './PartyPinControlsSections';

interface PartyPinControlsProps {
  /** The STORED pin: every edit is applied to it, by id, in `partyPins` */
  pin: PartyPin;
  /** The pin as drawn (Beacon note properties applied); display only, never written */
  effectivePin: PartyPin;
  /** Resolved note properties; a key whose source is 'note' is locked */
  overrides?: PartyPinOverrideResult;
  /** Write one property into the Beacon note (Note properties panel, on click) */
  onAddNoteProperty?: (key: string, value: string | number | boolean) => Promise<void> | void;
  /** The map's STORED pins */
  partyPins: PartyPin[];
  /** Display unit for the range input (e.g. 'ft', 'mi') */
  distanceUnit: string;
  /** Markers currently within range, from the party range query */
  results: PartyRangeResults;
  /** Compact per-mode travel label for a result distance (PP-35); null = none */
  travelLabelFor?: (distanceInCells: number) => string | null;
  /** One explicit unit-guidance line when a selected travel mode cannot compute */
  travelHint?: string | null;
  geometry: IGeometry | null;
  mapData: MapData | null;
  canvasRef: RefObject<HTMLCanvasElement> | null;
  /** Live pan/zoom controller — the card hides mid-gesture and reanchors on commit */
  viewController?: ViewController;
  onPartyPinsChange: (partyPins: PartyPin[], suppressHistory?: boolean) => void;
  /** Navigate/flash a result's source marker on the map */
  onShowOnMap?: (position: Point) => void;
  /** Create the pin's party note in the given vault folder */
  onCreatePartyNote?: (folder: string) => Promise<void> | void;
  /** Open the pin's party note (flushes any pending note write first) */
  onOpenPartyNote?: () => void;
  /** Force an immediate recalculation/note flush */
  onRecalculate?: () => void;
  /** Remove the pin (offers party-note deletion when one exists) */
  onRemovePin?: () => void;
  /** Delete/Backspace removes the pin. False for a beacon the card shows without the user picking it */
  keyDeletes?: boolean;
  /** Close the card (Escape) */
  onDismiss?: () => void;
}

const PartyPinControls = ({
  pin,
  effectivePin,
  overrides,
  onAddNoteProperty,
  partyPins,
  distanceUnit,
  results,
  travelLabelFor,
  travelHint,
  geometry,
  mapData,
  canvasRef,
  viewController,
  onPartyPinsChange,
  onShowOnMap,
  onCreatePartyNote,
  onOpenPartyNote,
  onRecalculate,
  onRemovePin,
  keyDeletes = true,
  onDismiss
}: PartyPinControlsProps): VNode | null => {
  // `view` is what the card shows; `pin` is what it edits
  const view = effectivePin;
  const isLocked = (key: string): boolean => overrides?.fields[key]?.source === 'note';
  /** aria-describedby for a locked control: its hint */
  const describedBy = (key: string): string | undefined => isLocked(key) ? partyPinHintId(pin.id, key) : undefined;
  const [labelDraft, setLabelDraft] = useState(pin.label);
  const [rangeDraft, setRangeDraft] = useState(String(view.range));
  const [rangeInvalid, setRangeInvalid] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const colorButtonRef = useRef<HTMLButtonElement | null>(null);
  const [showIconPicker, setShowIconPicker] = useState(false);
  const iconButtonRef = useRef<HTMLButtonElement | null>(null);

  // A picker closes when its field becomes locked, so it does not reopen by
  // itself when the note's key is removed
  const iconLocked = isLocked('beacon-icon');
  const colorLocked = isLocked('beacon-color');
  useEffect(() => { if (iconLocked) setShowIconPicker(false); }, [iconLocked]);
  useEffect(() => { if (colorLocked) setShowColorPicker(false); }, [colorLocked]);

  // Re-seed drafts when the pin itself changes (placement, undo/redo)
  useEffect(() => {
    setLabelDraft(pin.label);
    setRangeDraft(String(view.range));
    setRangeInvalid(false);
  }, [pin.id, pin.label, view.range]);

  // The card's uncapped height (content scroll height plus chrome), so
  // placement works from the real size rather than the estimate. The
  // sections grow when expanded or as results arrive; each is observed.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);

  // Map keys while the card is up: Escape closes it, Delete/Backspace removes
  // the beacon the user picked. Typing in the card's own fields is left alone.
  useEffect(() => {
    const canvas = canvasRef?.current ?? null;
    const handler = (e: KeyboardEvent): void => {
      if (!shouldHandleMapKey(e, canvas)) return;
      if (e.key === 'Escape' && onDismiss) {
        e.preventDefault();
        onDismiss();
      } else if (keyDeletes && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        if (onRemovePin) onRemovePin();
        else onPartyPinsChange(removePartyPin(partyPins, pin.id));
      }
    };
    const doc = canvas?.ownerDocument ?? activeDocument;
    doc.addEventListener('keydown', handler);
    return () => doc.removeEventListener('keydown', handler);
  }, [canvasRef, keyDeletes, onDismiss, onRemovePin, onPartyPinsChange, partyPins, pin.id]);

  const resultCount = results.linked.length + results.unlinked.length + results.beacons.length;
  const { toolbarPos, isViewGesturing } = usePartyPinCardPosition({
    pin: view, geometry, mapData, canvasRef, viewController, resultCount, measuredHeight
  });
  const hasCard = toolbarPos != null;
  useLayoutEffect(() => {
    const card = cardRef.current;
    const content = card?.querySelector<HTMLElement>('.windrose-selection-card-content');
    if (card == null || content == null) return undefined;
    const measure = (): void => {
      const natural = card.offsetHeight - content.clientHeight + content.scrollHeight;
      setMeasuredHeight(prev => (prev != null && Math.abs(natural - prev) <= 1 ? prev : natural));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    for (const child of Array.from(content.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [hasCard]);

  if (!toolbarPos) return null;

  const updatePin = (updates: Partial<PartyPin>): void => {
    onPartyPinsChange(updatePartyPin(partyPins, pin.id, updates));
  };

  const commitLabel = (): void => {
    if (labelDraft === pin.label) return;
    updatePin({ label: labelDraft });
  };

  const commitRange = (): void => {
    const parsed = Number(rangeDraft);
    if (!isValidRange(parsed)) {
      setRangeInvalid(true);
      return;
    }
    setRangeInvalid(false);
    if (parsed === pin.range) return;
    updatePin({ range: parsed });
  };

  const setRangeStyle = (rangeStyle: PartyRangeStyle): void => {
    if (rangeStyle === pin.rangeStyle) return;
    updatePin({ rangeStyle });
  };

  const handleRemove = (): void => {
    if (onRemovePin) {
      onRemovePin();
      return;
    }
    onPartyPinsChange(removePartyPin(partyPins, pin.id));
  };

  return (
    <div
      ref={cardRef}
      className="windrose-selection-card windrose-party-controls is-capped"
      style={{
        position: 'absolute',
        left: `${toolbarPos.toolbarX}px`,
        // Bottom-anchored above the pin when set: the card grows upward and
        // clips at the container top — it can never bleed down over the pin
        ...(toolbarPos.anchorBottom != null
          ? { bottom: `${toolbarPos.anchorBottom}px` }
          : { top: `${toolbarPos.toolbarY}px` }),
        width: `${CARD_WIDTH}px`,
        // Capped to the room on its side of the pin; the body scrolls
        ...(toolbarPos.maxHeight != null
          ? { maxHeight: `${toolbarPos.maxHeight}px`, display: 'flex', flexDirection: 'column' }
          : {}),
        pointerEvents: 'auto',
        zIndex: Z_INDEX.TOOLBAR,
        visibility: isViewGesturing ? 'hidden' : 'visible'
      }}
    >
      <CornerBrackets classPrefix="windrose-selection-card-bracket" variant="minimal" filterId="party-pin-bracket" />

      <div className="windrose-selection-card-content">
        <div className="windrose-party-controls-header">
          <Icon icon="lucide-users" size={14} />
          <span>Beacon</span>
          <button
            ref={(el) => { if (el != null) iconButtonRef.current = el; tooltipRef('Beacon icon')(el); }}
            className="windrose-party-controls-icon"
            aria-label="Beacon icon"
            disabled={isLocked('beacon-icon')}
            aria-describedby={describedBy('beacon-icon')}
            onClick={() => setShowIconPicker(open => !open)}
          >
            {(() => {
              const glyph = resolvePinIconGlyph(view.icon);
              return glyph != null
                ? <span className={`windrose-party-controls-icon-glyph${glyph.isRaIcon ? ' is-ra' : ''}`}>{glyph.glyph}</span>
                : <Icon icon="lucide-shapes" size={14} />;
            })()}
          </button>
          <button
            ref={(el) => { if (el != null) colorButtonRef.current = el; tooltipRef('Beacon color')(el); }}
            className="windrose-party-controls-color"
            aria-label="Beacon color"
            disabled={isLocked('beacon-color')}
            aria-describedby={describedBy('beacon-color')}
            onClick={() => setShowColorPicker(open => !open)}
          >
            <span className="windrose-party-controls-color-swatch" style={{ backgroundColor: view.color }} />
          </button>
          <button
            className="windrose-party-controls-remove"
            ref={tooltipRef('Remove beacon (Delete)')}
            aria-label="Remove beacon"
            onClick={handleRemove}
          >
            <Icon icon="lucide-trash-2" size={14} />
          </button>
        </div>
        {isLocked('beacon-icon') && <PartyPinLockedHint field="Icon" id={partyPinHintId(pin.id, 'beacon-icon')} onOpenNote={onOpenPartyNote} />}
        {isLocked('beacon-color') && <PartyPinLockedHint field="Color" id={partyPinHintId(pin.id, 'beacon-color')} onOpenNote={onOpenPartyNote} />}
        {showIconPicker && !isLocked('beacon-icon') && (
          <IconPickerPopup
            isOpen={showIconPicker}
            selectedIcon={pin.icon ?? null}
            onIconSelect={(icon: string) => {
              updatePin({ icon });
              setShowIconPicker(false);
            }}
            onClear={() => {
              updatePin({ icon: '' });
              setShowIconPicker(false);
            }}
            onClose={() => setShowIconPicker(false)}
            title="Beacon icon"
            position="above"
            portalled
            anchorRef={iconButtonRef}
          />
        )}
        {showColorPicker && !isLocked('beacon-color') && (
          <ColorPicker
            isOpen={showColorPicker}
            selectedColor={pin.color}
            onColorSelect={(color: string) => {
              updatePin({ color });
            }}
            onClose={() => setShowColorPicker(false)}
            onReset={() => {
              updatePin({ color: PARTY_PIN_DEFAULTS.color });
            }}
            title="Beacon color"
            position="above"
            portalled
            anchorRef={colorButtonRef}
          />
        )}

        <label className="windrose-party-controls-field">
          <span>Label</span>
          <input
            type="text"
            value={labelDraft}
            onInput={(e) => setLabelDraft((e.target as HTMLInputElement).value)}
            onBlur={commitLabel}
            onKeyDown={(e) => commitOnEnter(e, commitLabel)}
          />
        </label>

        <label className={`windrose-party-controls-field ${rangeInvalid ? 'is-invalid' : ''}`}>
          <span>Range</span>
          <div className="windrose-party-controls-range">
            <input
              type="number"
              min="0"
              step="any"
              value={rangeDraft}
              onInput={(e) => {
                setRangeDraft((e.target as HTMLInputElement).value);
                setRangeInvalid(false);
              }}
              onBlur={commitRange}
              onKeyDown={(e) => commitOnEnter(e, commitRange)}
              disabled={isLocked('beacon-range')}
              aria-describedby={describedBy('beacon-range')}
            />
            <span className="windrose-party-controls-unit">{distanceUnit}</span>
          </div>
        </label>
        {isLocked('beacon-range') && <PartyPinLockedHint field="Range" id={partyPinHintId(pin.id, 'beacon-range')} onOpenNote={onOpenPartyNote} />}
        {rangeInvalid && (
          <div className="windrose-party-controls-error">Enter a range greater than zero.</div>
        )}

        <div className="windrose-party-controls-styles">
          <button
            className={view.rangeStyle === 'circle' ? 'is-active' : ''}
            disabled={isLocked('beacon-range-style')}
            aria-describedby={describedBy('beacon-range-style')}
            ref={tooltipRef('Draw the range as a circle')}
            aria-label="Draw the range as a circle"
            onClick={() => setRangeStyle('circle')}
          >
            <Icon icon="lucide-circle-dashed" size={14} />
            <span>Circle</span>
          </button>
          <button
            className={view.rangeStyle === 'cells' ? 'is-active' : ''}
            disabled={isLocked('beacon-range-style')}
            aria-describedby={describedBy('beacon-range-style')}
            ref={tooltipRef('Highlight every cell or hex in range')}
            aria-label="Highlight every cell or hex in range"
            onClick={() => setRangeStyle('cells')}
          >
            <Icon icon="lucide-layout-grid" size={14} />
            <span>Cells</span>
          </button>
        </div>

        {isLocked('beacon-range-style') && <PartyPinLockedHint field="Range style" id={partyPinHintId(pin.id, 'beacon-range-style')} onOpenNote={onOpenPartyNote} />}

        <PartyPinControlsFilters
          pin={pin}
          effectivePin={view}
          lockedRelated={isLocked('beacon-related')}
          lockedDiscoverable={isLocked('beacon-discoverable')}
          onOpenNote={onOpenPartyNote}
          layers={mapData?.layers}
          updatePin={updatePin}
        />

        <PartyPinControlsNote
          pin={pin}
          updatePin={updatePin}
          onOpenPartyNote={onOpenPartyNote}
          onCreatePartyNote={onCreatePartyNote}
        />

        <PartyPinNoteProperties
          pin={pin}
          overrides={overrides}
          onOpenNote={onOpenPartyNote}
          onAddNoteProperty={onAddNoteProperty}
        />

        <PartyPinControlsNearby
          results={results}
          travelLabelFor={travelLabelFor}
          travelHint={travelHint}
          onShowOnMap={onShowOnMap}
          onRecalculate={onRecalculate}
        />
      </div>
    </div>
  );
};

export { PartyPinControls };
