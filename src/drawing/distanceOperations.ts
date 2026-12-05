/**
 * distanceOperations.ts
 * 
 * Utilities for distance measurement formatting and settings resolution.
 * Used by the distance measurement tool to format display output and
 * resolve effective settings from global defaults and per-map overrides.
 */

// Type-only imports
import type { MapType } from '#types/core/map.types';
import type { MapDistanceOverrides } from '#types/hooks/distanceMeasurement.types';
import type { 
  DiagonalRule, 
  DistanceDisplayFormat,
  PluginSettings
} from '#types/settings/settings.types';

import { DEFAULTS } from '../core/dmtConstants';

// ===========================================
// Type Definitions
// ===========================================


/** Resolved distance settings */
export interface ResolvedDistanceSettings {
  distancePerCell: number;
  distanceUnit: string;
  gridDiagonalRule: DiagonalRule;
  displayFormat: DistanceDisplayFormat;
}

// ===========================================
// Distance Formatting
// ===========================================

/**
 * Format a distance measurement for display
 * @param cellDistance - Distance in cells
 * @param distancePerCell - Real-world units per cell
 * @param unit - Unit string (e.g., 'ft', 'mi', 'm', 'km')
 * @param displayFormat - 'cells' | 'units' | 'both'
 * @param mapType - names the cell: 'hex' maps count hexes, grid maps cells
 * @returns Formatted distance string
 */
function formatDistance(
  cellDistance: number,
  distancePerCell: number,
  unit: string,
  displayFormat: DistanceDisplayFormat,
  mapType: MapType = 'grid'
): string {
  const totalDistance = cellDistance * distancePerCell;
  
  // Round for cleaner display (1 decimal if needed, no trailing zeros)
  const roundedCells = Number.isInteger(cellDistance) 
    ? cellDistance 
    : Math.round(cellDistance * 10) / 10;
  const roundedDistance = Number.isInteger(totalDistance) 
    ? totalDistance 
    : Math.round(totalDistance * 10) / 10;
  
  const isHex = mapType === 'hex';
  const cellLabel = roundedCells === 1 ? (isHex ? 'hex' : 'cell') : (isHex ? 'hexes' : 'cells');
  const unitDisplay = unit || '';
  // A map whose unit IS the cell ("hex", 1 per hex) would read "5 hexes (5 hex)"
  const unitIsTheCell = distancePerCell === 1 &&
    ['hex', 'hexes', 'cell', 'cells', 'square', 'squares'].includes(unitDisplay.trim().toLowerCase());
  
  switch (displayFormat) {
    case 'cells':
      return `${roundedCells} ${cellLabel}`;
    case 'units':
      return `${roundedDistance} ${unitDisplay}`.trim();
    case 'both':
    default:
      if (unitIsTheCell) return `${roundedCells} ${cellLabel}`;
      // Deliberately not assertNever: a stale or hand-edited persisted
      // displayFormat must fall back to 'both' rather than throw in the UI.
      if (unitDisplay) {
        return `${roundedCells} ${cellLabel} (${roundedDistance} ${unitDisplay})`;
      }
      return `${roundedCells} ${cellLabel}`;
  }
}

/**
 * Format a true Euclidean ("as the crow flies") path length for display,
 * converting a world-pixel length into the same real-world units as
 * formatDistance's 'units'/'both' output.
 *
 * @param pixelLength - World-pixel Euclidean length (computeEuclideanPathLength)
 * @param cellPitchPixels - World-pixel distance for one cell step (getCellPitchPixels)
 * @param distancePerCell - Real-world units per cell (same resolved value formatDistance uses)
 * @param unit - Unit string (e.g., 'ft', 'mi', 'm', 'km')
 * @param displayFormat - 'cells' | 'units' | 'both'; 'cells' opts out of unit display entirely
 * @returns Formatted distance string, or null when there is nothing to show
 */
function formatEuclideanDistance(
  pixelLength: number,
  cellPitchPixels: number,
  distancePerCell: number,
  unit: string,
  displayFormat: DistanceDisplayFormat
): string | null {
  if (displayFormat === 'cells' || cellPitchPixels <= 0) return null;

  const realDistance = (pixelLength / cellPitchPixels) * distancePerCell;
  const roundedDistance = Number.isInteger(realDistance)
    ? realDistance
    : Math.round(realDistance * 10) / 10;
  const unitDisplay = unit || '';

  return `${roundedDistance} ${unitDisplay}`.trim();
}

// ===========================================
// Settings Resolution
// ===========================================

/**
 * Get effective distance settings for a map
 * Merges global defaults with per-map overrides
 * @param mapType - 'grid' or 'hex'
 * @param globalSettings - Settings from plugin or fallbacks
 * @param mapOverrides - Per-map distance settings (or null)
 * @returns Resolved distance settings
 */
function getEffectiveDistanceSettings(
  mapType: MapType,
  globalSettings: Partial<PluginSettings> | null | undefined,
  mapOverrides: MapDistanceOverrides | null | undefined
): ResolvedDistanceSettings {
  const isHex = mapType === 'hex';
  
  // Get appropriate defaults based on map type
  const defaultPerCell = isHex 
    ? (globalSettings?.distancePerCellHex ?? DEFAULTS.distance.perCellHex)
    : (globalSettings?.distancePerCellGrid ?? DEFAULTS.distance.perCellGrid);
  const defaultUnit = isHex
    ? (globalSettings?.distanceUnitHex ?? DEFAULTS.distance.unitHex)
    : (globalSettings?.distanceUnitGrid ?? DEFAULTS.distance.unitGrid);
  
  return {
    distancePerCell: mapOverrides?.distancePerCell ?? defaultPerCell,
    distanceUnit: mapOverrides?.distanceUnit ?? defaultUnit,
    gridDiagonalRule: mapOverrides?.gridDiagonalRule ?? globalSettings?.gridDiagonalRule ?? DEFAULTS.distance.gridDiagonalRule,
    displayFormat: mapOverrides?.displayFormat ?? globalSettings?.distanceDisplayFormat ?? DEFAULTS.distance.displayFormat
  };
}

// ===========================================
// Sub-hex Scale Resolution
// ===========================================

/** One level of a sub-hex nesting chain, ordered root first */
export interface SubHexDistanceLevel {
  /** Explicit distance settings stored on this map (null = inherit) */
  overrides: MapDistanceOverrides | null;
  /**
   * Cell count spanning the parent hex this map subdivides
   * (subdivisionRings * 2 + 1). Null for the root level.
   */
  cellsAcross: number | null;
}

/**
 * Resolve distance settings for a map nested inside sub-hexes.
 *
 * Walks the chain root→active. Each sub-hex level derives its
 * distance-per-cell by dividing the parent's effective value by the
 * sub-hex grid's cells-across (one parent hex spans the whole sub-map),
 * unless that level carries an explicit per-map override, which becomes
 * the new baseline. Units and display settings inherit unless overridden.
 */
function resolveSubHexDistanceSettings(
  mapType: MapType,
  globalSettings: Partial<PluginSettings> | null | undefined,
  levels: SubHexDistanceLevel[]
): ResolvedDistanceSettings {
  const [root, ...nested] = levels;
  let resolved = getEffectiveDistanceSettings(mapType, globalSettings, root?.overrides ?? null);

  for (const level of nested) {
    const cellsAcross = level.cellsAcross != null && level.cellsAcross > 0 ? level.cellsAcross : 1;
    const derivedPerCell = resolved.distancePerCell / cellsAcross;
    resolved = {
      distancePerCell: level.overrides?.distancePerCell ?? derivedPerCell,
      distanceUnit: level.overrides?.distanceUnit ?? resolved.distanceUnit,
      gridDiagonalRule: level.overrides?.gridDiagonalRule ?? resolved.gridDiagonalRule,
      displayFormat: level.overrides?.displayFormat ?? resolved.displayFormat
    };
  }

  return resolved;
}

// ===========================================
// Exports
// ===========================================

export { formatDistance, formatEuclideanDistance, getEffectiveDistanceSettings, resolveSubHexDistanceSettings };