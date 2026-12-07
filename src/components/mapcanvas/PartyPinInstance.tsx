/**
 * PartyPinInstance.tsx
 *
 * Everything that belongs to ONE beacon: its range query, related notes,
 * travel labels, debounced beacon-note writer, range ring overlay and — when
 * it is the selected beacon — its controls card. PartyPinLayer renders one
 * instance per pin, so every beacon answers "what is in range?" for itself,
 * and a beacon whose own inputs did not change reuses its memoized query
 * while other beacons move or change.
 */

import type { VNode } from 'preact';
import type { PartyPin } from '#types/core/map.types';
import type { PartyPinOverrideResult } from '../../objects/partyNoteOverrides';
import type { Point } from '#types/core/geometry.types';

import { Notice, TFile } from 'obsidian';
import { useCallback, useEffect, useMemo, useRef } from 'preact/hooks';
import type { ResolvedDistanceSettings } from '../../drawing/distanceOperations';
import { rangeUnitsToCells } from '../../drawing/rangeOperations';
import { getPartyPinIconPlacement, removePartyPin, upsertPartyPin } from '../../objects/partyPinOperations';
import { queryPartyBeacons, queryPartyRange } from '../../objects/partyRangeQuery';
import type { NoteMetadataAccessor } from '../../objects/partyRangeQuery';
import type { PartyRangeResults } from '#types/objects/partyRange.types';
import type { RelatedNotes, RelatedNotesSource } from '../../objects/partyRelatedNotes';
import { extractCacheTags, getRelatedByBacklinks, getRelatedByTags } from '../../objects/partyRelatedNotes';
import type { PartyNoteContext, PartyNoteTravelLabels } from '../../persistence/partyNoteOperations';
import {
  addPartyNoteProperty,
  buildPartyNoteContent,
  buildPartyNotePath,
  deletePartyNote,
  upsertPartyNote,
  findPartyNoteByMarker,
  onPartyNoteRenamed
} from '../../persistence/partyNoteOperations';
import { openNoteInNewTab } from '../../persistence/noteOperations';
import { ConfirmModal } from '../../settings/modals/ConfirmModal';
import { PartyPinOverlay } from '../overlays/PartyPinOverlay';
import { PartyPinControls } from '../overlays/PartyPinControls';
import { useApp } from '../../context/AppContext';
import { useMapState } from '../../context/MapContext';

const EMPTY_RESULTS: PartyRangeResults = { linked: [], unlinked: [], beacons: [] };

/** Note writes coalesce bursts of edits into one file operation */
const PARTY_NOTE_SAVE_DELAY_MS = 2000;
/** Related notes shown per result before the "+N more" overflow */
const PARTY_RELATED_CAP = 5;

interface PartyPinInstanceProps {
  /** The STORED pin. Every write (map data, note repoint, removal) starts from this one */
  pin: PartyPin;
  /** The pin as drawn: stored values with the note's property overrides applied. Read-only */
  effectivePin: PartyPin;
  /** Every beacon's effective pin, for beacon-to-beacon queries and icon slots */
  effectivePins: PartyPin[];
  /** This pin's resolved note properties; undefined when it has none */
  overrides: PartyPinOverrideResult | undefined;
  /** Show this beacon's controls card (it is the selected beacon) */
  showControls: boolean;
  /** Delete/Backspace removes it: the user picked this beacon, not only the lone one the tool shows */
  keyDeletes: boolean;
  /** Map distance rules, memoized by the layer so per-pin queries stay cached */
  distanceSettings: ResolvedDistanceSettings;
  /** Tags/frontmatter accessor for the pin's note filters */
  noteMetadata: NoteMetadataAccessor;
  /** Map-level context block for generated beacon notes */
  noteContext: PartyNoteContext;
  /** True when at least one travel mode is active for the map */
  hasTravelModes: boolean;
  /** Compact per-mode travel label for a result distance; null = none */
  travelLabelFor: (distanceInCells: number) => string | null;
  /** One explicit unit-guidance line when a selected travel mode cannot compute */
  travelHint: string | null;
  /** Cell to pulse-highlight, set only for the beacon that requested it */
  flashMarker: Point | null;
  /** Navigate/flash a result's source marker on the map */
  onShowOnMap: (position: Point) => void;
  /** Change handler for the map's party pins (history-aware) */
  onPartyPinsChange: (partyPins: PartyPin[], suppressHistory?: boolean) => void;
  /** Close this beacon's controls card */
  onDismissControls?: () => void;
}

const PartyPinInstance = ({
  pin,
  effectivePin,
  effectivePins,
  overrides,
  showControls,
  keyDeletes,
  distanceSettings,
  noteMetadata,
  noteContext,
  hasTravelModes,
  travelLabelFor,
  travelHint,
  flashMarker,
  onShowOnMap,
  onPartyPinsChange,
  onDismissControls
}: PartyPinInstanceProps): VNode | null => {
  const app = useApp();
  const { mapData, geometry, canvasRef, viewController } = useMapState();

  // Latest pins for commits that resume after an await (note creation, the
  // removal confirm dialog): another beacon may have moved meanwhile, and a
  // captured array would write its old position back.
  const pinsRef = useRef<PartyPin[]>([]);
  pinsRef.current = mapData?.partyPins ?? [];

  // Reads below use the EFFECTIVE pin (note overrides applied); `pin` is the
  // stored one and is used only by write paths further down.
  const rangeInCells = rangeUnitsToCells(effectivePin.range, distanceSettings.distancePerCell);
  // The marker scan only reads layers; depending on that alone keeps this
  // beacon's results cached while other beacons churn the map object. The
  // pin list changes on every drag tick of any beacon, so the cheap
  // beacon-to-beacon check is a separate memo and the two merge below.
  const layers = mapData?.layers ?? null;
  const partyPins = effectivePins;

  const markerResults = useMemo((): PartyRangeResults => {
    if (!layers || !geometry) return EMPTY_RESULTS;
    return queryPartyRange({ layers }, geometry, effectivePin, {
      rangeInCells,
      distancePerCell: distanceSettings.distancePerCell,
      distanceUnit: distanceSettings.distanceUnit,
      diagonalRule: distanceSettings.gridDiagonalRule,
      displayFormat: distanceSettings.displayFormat,
      noteMetadata
    });
  }, [layers, geometry, effectivePin, rangeInCells, distanceSettings, noteMetadata]);

  const beaconResults = useMemo(() => {
    if (!geometry) return EMPTY_RESULTS.beacons;
    return queryPartyBeacons(partyPins, geometry, effectivePin, {
      rangeInCells,
      distancePerCell: distanceSettings.distancePerCell,
      distanceUnit: distanceSettings.distanceUnit,
      diagonalRule: distanceSettings.gridDiagonalRule,
      displayFormat: distanceSettings.displayFormat
    });
  }, [partyPins, geometry, effectivePin, rangeInCells, distanceSettings]);

  const results = useMemo(
    (): PartyRangeResults => ({ linked: markerResults.linked, unlinked: markerResults.unlinked, beacons: beaconResults }),
    [markerResults, beaconResults]
  );

  // Where this beacon's icon sits when it shares its cell with others
  const iconPlacement = useMemo(
    () => geometry ? getPartyPinIconPlacement(partyPins, effectivePin, geometry) : undefined,
    [partyPins, effectivePin, geometry]
  );

  /** Per-result travel labels for the beacon note's Travel column */
  const travelLabels = useMemo((): PartyNoteTravelLabels | undefined => {
    if (!hasTravelModes) return undefined;
    const linked = new Map<string, string>();
    for (const result of results.linked) {
      const label = travelLabelFor(result.distanceInCells);
      if (label != null) linked.set(result.notePath, label);
    }
    const unlinked = new Map<string, string>();
    for (const result of results.unlinked) {
      const label = travelLabelFor(result.distanceInCells);
      if (label != null) unlinked.set(result.objectId, label);
    }
    const beacons = new Map<string, string>();
    for (const result of results.beacons) {
      const label = travelLabelFor(result.distanceInCells);
      if (label != null) beacons.set(result.pinId, label);
    }
    return { linked, unlinked, beacons };
  }, [hasTravelModes, results, travelLabelFor]);

  // Related notes per result (tags or backlinks), for the beacon note table.
  // Keyed on the marker scan, not the merged results: beacon churn must
  // never re-run the vault-wide tag table below.
  const linkedResults = markerResults.linked;
  const relatedMap = useMemo((): Map<string, RelatedNotes> | undefined => {
    const mode = effectivePin.relatedMode ?? 'off';
    if (mode === 'off' || linkedResults.length === 0) return undefined;
    // Materialize the vault-wide tag table ONCE per recompute: getRelatedByTags
    // iterates noteTags() fully per result, so a per-call generator would
    // rescan every markdown file for every in-range note (O(results × vault)).
    const noteTagsTable: Array<[string, string[]]> = mode === 'tags'
      ? app.vault.getMarkdownFiles().map(file =>
        [file.path, extractCacheTags(app.metadataCache.getFileCache(file))])
      : [];
    const source: RelatedNotesSource = {
      noteTags: () => noteTagsTable,
      resolvedLinks: () => app.metadataCache.resolvedLinks
    };
    const excludePaths = effectivePin.partyNote?.path != null && effectivePin.partyNote.path !== '' ? [effectivePin.partyNote.path] : [];
    const map = new Map<string, RelatedNotes>();
    for (const result of linkedResults) {
      map.set(result.notePath, mode === 'tags'
        ? getRelatedByTags(source, result.notePath, { cap: PARTY_RELATED_CAP, excludeTags: effectivePin.filters?.tags, excludePaths })
        : getRelatedByBacklinks(source, result.notePath, { cap: PARTY_RELATED_CAP, excludePaths }));
    }
    return map;
  }, [effectivePin, linkedResults, app]);

  // No glow on the pin's own cell: it would wash over the other beacons
  // sharing that cell (each pin draws its glows above earlier pins)
  const inRangeMarkers = useMemo(
    () => [...results.linked, ...results.unlinked, ...results.beacons]
      .map(r => r.position)
      .filter(p => p.x !== pin.position.x || p.y !== pin.position.y),
    [results, pin.position.x, pin.position.y]
  );

  // Note content doubles as the change signal: the debounced write below
  // only re-arms when the rendered content actually differs. It is built
  // from the effective pin, so the note's own range shows in the body.
  const noteContent = useMemo(() => {
    if (pin.partyNote?.enabled !== true) return null;
    return buildPartyNoteContent(effectivePin, results, noteContext, relatedMap, travelLabels);
  }, [pin.partyNote?.enabled, effectivePin, results, noteContext, relatedMap, travelLabels]);

  // Pin removal must not race the debounced writer: a timer firing between
  // the note's trashing and the removal commit would resurrect the file via
  // upsert's recreate-on-manual-delete path. The flag suppresses in-flight
  // writes during removal and resets whenever a live pin re-arms the writer
  // (undo of a removal included).
  const suppressNoteWritesRef = useRef(false);
  // Guards the reset below: while a removal awaits its confirm dialog
  // (unbounded), dep changes (another in-range marker moving, say) re-run the
  // writer effect — without this flag that re-run would clear the suppression
  // and a timer firing between deletePartyNote and the removal commit would
  // resurrect the just-trashed note.
  const removalInFlightRef = useRef(false);

  useEffect(() => {
    if (noteContent == null || pin.partyNote == null) return undefined;
    if (!removalInFlightRef.current) suppressNoteWritesRef.current = false;
    const pinForWrite = pin;
    const timer = window.setTimeout(() => {
      if (suppressNoteWritesRef.current) return;
      upsertPartyNote(app, pinForWrite, noteContent).catch((error: unknown) => {
        console.error('[Windrose] Beacon note write failed:', error);
      });
    }, PARTY_NOTE_SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [noteContent, pin, app]);

  // Follow the note when it is renamed or moved: a live rename is broadcast
  // from main.ts; a rename that happened while this map was closed is found
  // again by the note's ownership marker.
  const notePath = pin.partyNote?.path ?? '';
  useEffect(() => {
    if (notePath === '') return undefined;
    const repoint = (newPath: string): void => {
      const current = pinsRef.current.find(p => p.id === pin.id);
      if (current?.partyNote == null || current.partyNote.path === newPath) return;
      onPartyPinsChange(upsertPartyPin(pinsRef.current, { ...current, partyNote: { ...current.partyNote, path: newPath } }));
    };
    if (app.vault.getAbstractFileByPath(notePath) == null) {
      const moved = findPartyNoteByMarker(app, pin.id);
      if (moved != null) repoint(moved.path);
    }
    return onPartyNoteRenamed((oldPath, newPath) => {
      if (oldPath === notePath) repoint(newPath);
    });
  }, [notePath, pin.id, app, onPartyPinsChange]);

  const handleCreatePartyNote = useCallback(async (folder: string): Promise<void> => {
    const path = buildPartyNotePath(folder, pin.label);
    const updatedPin: PartyPin = { ...pin, partyNote: { enabled: true, path } };
    const outcome = await upsertPartyNote(app, updatedPin, buildPartyNoteContent(updatedPin, results, noteContext, relatedMap, travelLabels));
    if (outcome === 'blocked') {
      new Notice(`A note already exists at "${path}". Choose another folder or rename the beacon.`);
      return;
    }
    onPartyPinsChange(upsertPartyPin(pinsRef.current, updatedPin));
  }, [pin, results, noteContext, relatedMap, travelLabels, app, onPartyPinsChange]);

  const handleOpenPartyNote = useCallback(async (): Promise<void> => {
    const path = pin.partyNote?.path;
    if (path == null || path === '') return;
    const existing = app.vault.getAbstractFileByPath(path);
    // A note moved while the map was closed is opened where it lives, and
    // written only with Auto-update on, like any other note
    const moved = existing == null ? findPartyNoteByMarker(app, pin.id) : null;
    // Obsidian creates an empty file when asked to open a missing one, and
    // that file is not ours to update. So a missing note, or an empty file
    // such an open left behind (2.6.1 did that), is written first, even with
    // Auto-update off: the user asked for the note. With Auto-update on, the
    // pending debounced write is flushed too (upsert is change-detected).
    const missing = (existing == null && moved == null)
      || (existing instanceof TFile && (await app.vault.read(existing)).trim() === '');
    if (missing || pin.partyNote?.enabled === true) {
      try {
        await upsertPartyNote(app, pin, buildPartyNoteContent(effectivePin, results, noteContext, relatedMap, travelLabels));
      } catch (error) {
        console.error('[Windrose] Beacon note write failed:', error);
      }
    }
    // Open whatever exists now; never ask Obsidian to open a missing path
    const target = app.vault.getAbstractFileByPath(path) != null ? path : findPartyNoteByMarker(app, pin.id)?.path;
    if (target == null) {
      new Notice(`Could not create the Beacon note at "${path}".`);
      return;
    }
    await openNoteInNewTab(target);
  }, [pin, effectivePin, results, noteContext, relatedMap, travelLabels, app]);

  const handleRecalculate = useCallback((): void => {
    if (pin.partyNote?.enabled !== true) return;
    void upsertPartyNote(app, pin, buildPartyNoteContent(effectivePin, results, noteContext, relatedMap, travelLabels))
      .then(outcome => {
        if (outcome === 'blocked') new Notice('Could not update the beacon note, because the file at its path is missing the property that marks it as this beacon\'s note. Move or rename that file, and the beacon creates a new note.');
      });
  }, [pin, effectivePin, results, noteContext, relatedMap, travelLabels, app]);

  const handleAddNoteProperty = useCallback(async (key: string, value: string | number | boolean): Promise<void> => {
    let outcome: Awaited<ReturnType<typeof addPartyNoteProperty>>;
    try {
      outcome = await addPartyNoteProperty(app, pin, key, value);
    } catch (error) {
      console.error('[Windrose] Adding a Beacon note property failed:', error);
      new Notice(`Could not add ${key} to the Beacon note.`);
      return;
    }
    if (outcome === 'not-owned') new Notice('The file at the note path is not this beacon\'s note, so nothing was added.');
    else if (outcome === 'not-found') new Notice('Beacon note not found.');
    else if (outcome === 'exists') new Notice(`The Beacon note already has ${key}, so it was left as it is.`);
  }, [pin, app]);

  const handleRemovePin = useCallback(async (): Promise<void> => {
    suppressNoteWritesRef.current = true;
    removalInFlightRef.current = true;
    try {
      if (pin.partyNote?.path != null && pin.partyNote.path !== '') {
        const alsoDeleteNote = await new ConfirmModal(app, {
          message: `Also delete the beacon note at "${pin.partyNote.path}"?\nThe beacon is removed either way.`,
          confirmText: 'Delete note',
          cancelText: 'Keep note',
          isDestructive: true
        }).openAndGetValue();
        if (alsoDeleteNote) {
          const outcome = await deletePartyNote(app, pin);
          if (outcome === 'not-owned') {
            new Notice('The file at the note path is not this beacon\'s note, so it was not deleted.');
          }
        }
      }
      onPartyPinsChange(removePartyPin(pinsRef.current, pin.id));
    } finally {
      // Suppression itself stays armed — the writer effect clears it when a
      // live pin (undo of this removal included) re-arms the writer.
      removalInFlightRef.current = false;
    }
  }, [pin, app, onPartyPinsChange]);

  if (!mapData || !geometry) return null;

  return (
    <>
      <PartyPinOverlay
        pin={effectivePin}
        iconPlacement={iconPlacement}
        labelVisible={iconPlacement?.sharesCell !== true || showControls}
        rangeInCells={rangeInCells}
        diagonalRule={distanceSettings.gridDiagonalRule}
        inRangeMarkers={inRangeMarkers}
        flashMarker={flashMarker}
        geometry={geometry}
        mapData={mapData}
        canvasRef={canvasRef}
        viewController={viewController}
      />
      {showControls && (
        <PartyPinControls
          pin={pin}
          effectivePin={effectivePin}
          overrides={overrides}
          partyPins={mapData.partyPins ?? []}
          distanceUnit={distanceSettings.distanceUnit}
          results={results}
          travelLabelFor={travelLabelFor}
          travelHint={travelHint}
          geometry={geometry}
          mapData={mapData}
          canvasRef={canvasRef}
          viewController={viewController}
          onPartyPinsChange={onPartyPinsChange}
          onShowOnMap={onShowOnMap}
          onCreatePartyNote={handleCreatePartyNote}
          onOpenPartyNote={() => { void handleOpenPartyNote(); }}
          onRecalculate={handleRecalculate}
          onAddNoteProperty={handleAddNoteProperty}
          onRemovePin={() => { void handleRemovePin(); }}
          keyDeletes={keyDeletes}
          onDismiss={onDismissControls}
        />
      )}
    </>
  );
};

export { PartyPinInstance };
