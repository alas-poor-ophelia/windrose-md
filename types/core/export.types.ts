/**
 * Export Type Definitions
 *
 * Types for map export functionality - image generation, rendering parameters,
 * and file operations.
 */

import type { BoundingBox } from './geometry.types';
import type { LayerId, MapData, MapLayer } from './map.types';
import type { MapMood } from './mood.types';
import type { ExtendedGeometry, LayerVisibility } from '../contexts/context.types';

// ===========================================
// Render Parameters
// ===========================================

/** Render parameters for canvas export */
export interface RenderParams {
  mapData: MapData;
  geometry: ExtendedGeometry;
  bounds: BoundingBox;
  width: number;
  height: number;
}

// ===========================================
// Export Result
// ===========================================

export interface ExportResult {
  success: boolean;
  path?: string;
  error?: string;
}

// ===========================================
// Image Export Options
// ===========================================

/** A map layer chosen for image export, with the opacity it composites at */
export interface ExportLayerOption {
  id: LayerId;
  /** 0-1 multiplier applied to everything the layer draws: cells, curves, walls, tiles, objects and labels */
  opacity: number;
}

/** A layer an export draws faded under the selected layers, with the opacity it is drawn at */
export interface ExportGhostLayer {
  layer: MapLayer;
  /** 0-1 */
  opacity: number;
}

/** Everything the image export dialog collects */
export interface ExportImageOptions {
  /** Layers to composite; resolved and drawn bottom-to-top by layer order */
  layers: ExportLayerOption[];
  /** Content categories the canvas renderer gates */
  visibility: LayerVisibility;
  /** Padding in world units added around the content bounds */
  buffer?: number;
  /** Draw the active layer's fog of war (a player-view image). Absent: no fog. */
  fog?: boolean;
  /**
   * Detail level (ladder rung) to paint on a detail-levels map, capped at the
   * deepest rung holding content. Absent: that deepest rung. Ignored on
   * classic maps.
   */
  level?: number;
  /**
   * Draw the alignment ghosts (floor below, layer below) the exported layers
   * have switched on, faded under the image. Absent: none.
   */
  ghosts?: boolean;
  /** Mood to bake into the image (colour matrix, then vignette). Absent or None: the image is unchanged. */
  mood?: MapMood;
}
