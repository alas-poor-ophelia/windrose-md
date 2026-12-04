/**
 * Map Data Hook Type Definitions
 * Path: types/hooks/mapData.types.ts
 *
 * Types for useMapData hook - map loading, saving, and state management.
 */

import type { MapData } from '../core/map.types';

// ===========================================
// Save Status
// ===========================================

export type SaveStatus = 'Saved' | 'Saving...' | 'Unsaved changes' | 'Save failed';

// ===========================================
// Map Data Updater
// ===========================================

/** Options carried alongside a map data update. */
export interface MapDataUpdateOptions {
  /**
   * View-only change (pan/zoom viewState, sidebar collapse). Still saved
   * normally, but when a save is refused as stale (the same map was written
   * by another mount first), a cosmetic-only refusal stays silent instead of
   * blocking the pane — merely panning must never cost the user a reload.
   */
  cosmetic?: boolean;
}

/**
 * Function to update map data.
 * Accepts either a new MapData object or an updater function.
 */
export type MapDataUpdater = (
  updaterOrData: MapData | ((prev: MapData) => MapData),
  options?: MapDataUpdateOptions
) => void;

// ===========================================
// Load Failure
// ===========================================

/**
 * Set when the data file EXISTS but could not be read or parsed.
 *
 * The UI must block editing entirely in this state — a blank map rendered over
 * an unreadable file gets saved back and merges over the real data.
 */
export interface MapDataLoadFailure {
  /** Vault path of the unreadable data file. */
  dataPath: string;
  /** Diagnostic message (not user-facing copy). */
  message: string;
  /**
   * 'unreadable' (default): the data file could not be read or parsed; a
   * backup restore may help. 'schema': the map needs a newer or fixed plugin
   * version (MapSchemaError); the file is fine and NO restore is offered.
   */
  kind?: 'unreadable' | 'schema' | 'missing';
  /**
   * kind 'missing' only: vault path of a same-named store (or one of its
   * backups) found outside the configured folder, or null when none.
   */
  foundAt?: string | null;
}

// ===========================================
// Hook Return Type
// ===========================================

export interface UseMapDataResult {
  /** Current map data (null while loading) */
  mapData: MapData | null;

  /** Whether the map is currently loading */
  isLoading: boolean;

  /** Non-null when the data file could not be read — editing must be disabled */
  loadFailure: MapDataLoadFailure | null;

  /**
   * True when the map was deleted this session (by this or another mount):
   * the load found it tombstoned, or a save came back 'deleted'. The UI must
   * show its "Map deleted" state instead of an editable canvas.
   */
  mapDeleted: boolean;

  /** Re-read the data file from disk, clearing any previous load failure */
  reload: () => void;

  /** Current save status */
  saveStatus: SaveStatus;

  /** Update map data and trigger debounced save */
  updateMapData: MapDataUpdater;

  /** Force immediate save (for unmount or critical saves) */
  forceSave: () => Promise<void>;

  /** Permanently disable all saves for this instance (post-deletion guard) */
  markDeleted: () => void;

  /**
   * True when a save carrying real edits was refused because another mount of
   * the same map saved first (this instance's tree is stale). The UI must
   * block editing behind a reload prompt — further saves from this instance
   * would keep being refused, and force-writing would clobber the other
   * mount's committed work.
   */
  staleConflict: boolean;

  /** Dismiss the stale-conflict state (call together with reload()). */
  acknowledgeStaleConflict: () => void;

  /**
   * Call before the user edits this view: another view of the map holding
   * unsaved edits saves them now and this view continues from them.
   */
  claimLatest: () => void;

  /**
   * Bumped when plugin settings change. Exposed so the caller can drive
   * useImagePreloading against the ACTIVE map (root or sub-hex) — preloading
   * deliberately does not live in this root-scoped hook (windrose-1mc).
   */
  settingsVersion: number;

  /** Get a cached image element by vault path (null if not loaded) */
  getCachedImage: (path: string) => HTMLImageElement | null;
}

// ===========================================
// Hook Parameters
// ===========================================

export type MapId = string;
export type MapName = string;
