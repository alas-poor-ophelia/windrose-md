/**
 * Map Data Type Definitions
 *
 * Top-level map data structures, layer definitions, and fog of war.
 * Updated during Tier 3 migration (layerAccessor.ts).
 */

import type { Cell } from './cell.types';
import type { MapDistanceOverrides } from '../hooks/distanceMeasurement.types';
import type { CustomColor } from './common.types';
import type { Curve } from './curve.types';
import type { WallPath } from './wallpath.types';
import type { TerrainStroke } from './terrainstroke.types';
import type { Point } from './geometry.types';
import type { HexOrientation, FrameSettings } from '../settings/settings.types';
import type { TilesetDef, TilesetOverrides, TileAssignment, TileLayerRole } from '../tiles/tile.types';
import type { MapObject } from '../objects/object.types';
import type { Edge } from './rendering.types';
import type { MapMood } from './mood.types';

// ===========================================
// Map Types
// ===========================================

export type MapType = 'grid' | 'hex';

// ===========================================
// View State (persisted format)
// ===========================================

export interface StoredViewState {
  zoom: number;
  center: Point;
  offsetX?: number;
  offsetY?: number;
}

// ===========================================
// UI Preferences
// ===========================================

export interface UIPreferences {
  rememberPanZoom: boolean;
  rememberSidebarState: boolean;
  rememberExpandedState: boolean;
}

// ===========================================
// Map-Specific Settings
// ===========================================

export interface MapSettings {
  useGlobalSettings: boolean;
  overrides: Record<string, unknown>;
  frame?: FrameSettings;
  /** Per-map distance measurement overrides */
  distanceSettings?: Record<string, unknown>;
  /** Coordinate display mode for hex maps */
  coordinateDisplayMode?: string;
  /** Object set identifier override */
  objectSetId?: string | null;
  /** Parent map backdrop override for sub-hex maps (absent = inherit global PluginSettings.showSubHexBackdrop) */
  showParentBackdrop?: boolean;
}

// ===========================================
// Background Image (Grid and Hex Maps)
// ===========================================

export type GridDensity = 'sparse' | 'medium' | 'dense' | 'custom';
export type SizingMode = 'density' | 'measurement';
export type MeasurementMethod = 'edge' | 'corner';

export interface BackgroundImage {
  path: string | null;

  // Shared settings (both grid and hex maps)
  opacity?: number;          // Image opacity (0-1, default 1)
  offsetX?: number;          // X offset in pixels for alignment
  offsetY?: number;          // Y offset in pixels for alignment

  // Grid-specific settings (ignored by hex maps)
  imageGridSize?: number;    // Pixel size of grid cells on the background image

  // Hex-specific settings (ignored by grid maps, optional for grid maps)
  lockBounds?: boolean;
  gridDensity?: GridDensity;
  customColumns?: number;
  sizingMode?: SizingMode;
  measurementMethod?: MeasurementMethod;
  measurementSize?: number;
  fineTuneOffset?: number;
}

// ===========================================
// Text Label Settings
// ===========================================

export interface TextLabelSettings {
  fontFace: string;
  fontSize: number;
  color: string;
}

// ===========================================
// Fog of War
// ===========================================

/** A fogged cell in offset coordinates */
export interface FoggedCell {
  col: number;
  row: number;
}

/** Fog of war state for a layer */
export interface FogOfWar {
  enabled: boolean;
  foggedCells: FoggedCell[];
  texture: string | null;
}

/** Fog state summary for UI display */
export interface FogState {
  initialized: boolean;
  enabled: boolean;
  cellCount: number;
}

// ===========================================
// Edge (canonical type in rendering.types.ts)
// ===========================================

export type { Edge };

// ===========================================
// Text Labels & Note Pins (canonical types in objects/note.types.ts)
// ===========================================

import type { TextLabel } from '../objects/note.types';
export type { TextLabel };

// ===========================================
// Outlines (hex map polygon outlines)
// ===========================================

export interface Outline {
  id: string;
  vertices: Point[];
  color: string;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineWidth: number;
  filled: boolean;
  fillOpacity: number;
  snapMode: 'straight' | 'hex';
  visible: boolean;
  order: number;
}

// ===========================================
// Color Opacity Overrides
// ===========================================

export type ColorOpacityOverrides = Record<string, number>;

// ===========================================
// Generation Settings (dungeon generator)
// ===========================================

/** Dungeon generation style identifiers (mirrors DUNGEON_STYLES in dungeonGenerator.js) */
export type DungeonStyleName = 'classic' | 'cavern' | 'fortress' | 'crypt';

/** Color channels a generation style can configure */
export interface DungeonStyleColors {
  /** Cell fill for floors and corridors */
  floor: string;
  /** Wall edge color (room boundaries, wide-opening walls) */
  wall: string;
  /** Water feature cell fill */
  water: string;
}

interface DungeonConfigOverrides {
  objectDensity?: number;
  monsterWeight?: number;
  emptyWeight?: number;
  featureWeight?: number;
  trapWeight?: number;
  useTemplates?: boolean;
  style?: string;
  floorColor?: string;
  wallColor?: string;
  waterColor?: string;
  waterOpacity?: number;
}

interface DungeonStockingMetadata {
  rooms?: unknown[];
  corridorResult?: unknown;
  doorPositions?: Array<{ x: number; y: number }>;
  style?: string;
  entryRoomId?: string;
  exitRoomId?: string;
  waterRoomIds?: string[];
}

interface GenerationSettings {
  preset?: string;
  seed?: number;
  configOverrides?: DungeonConfigOverrides;
  stockingMetadata?: DungeonStockingMetadata;
}

// ===========================================
// Map Objects (forward reference)
// ===========================================

// Full MapObject type is in object.types.ts
// We use a minimal interface here to avoid circular imports
interface MapObjectRef {
  id: string;
  typeId: string;
  type?: string;
  position: Point;
  size?: { width: number; height: number };
  scale?: number;
  rotation?: number;
  color?: string;
  opacity?: number;
  locked?: boolean;
  freeform?: boolean;
  worldPosition?: Point;
  linkedNote?: string | null;
  label?: string;
  customTooltip?: string;
  isPlayer?: boolean;
  layerId?: string;
  linkedObject?: { targetMapId: string; targetObjectId: string } | null;
  slot?: number;
  alignment?: { offset?: Point };
  lightRadius?: number;
  lightColor?: string;
  lightEnabled?: boolean;
}

// ===========================================
// Layer System
// ===========================================

/** Layer identifier */
export type LayerId = string;

/** Board (floor) identifier */
export type BoardId = string;

/**
 * A Board is a "floor" — an independent set of layers. Board → Stratum → Layer
 * is a *projection* over the flat `MapData.layers` array via two grouping keys
 * (`MapLayer.boardId` + `MapLayer.tileRole`); a Board is NOT a nested data entity.
 * Only the active board's layers render.
 */
export interface Board {
  id: BoardId;
  name: string;
  /** Display/switch order among boards (ascending). */
  order: number;
  /** Show the board (floor) below this one at reduced opacity (for alignment) */
  showBoardBelow?: boolean;
  /** Opacity for board below (0.1-0.5, default 0.25) */
  boardBelowOpacity?: number;
}

/** Individual map layer */
export interface MapLayer {
  id: LayerId;
  name: string;
  order: number;
  visible: boolean;
  cells: Cell[];
  curves: Curve[];
  edges: Edge[];
  objects: MapObject[];
  textLabels: TextLabel[];
  fogOfWar: FogOfWar | null;
  /** Show the layer below this one at reduced opacity (for alignment) */
  showLayerBelow?: boolean;
  /** Opacity for layer below (0.1-0.5, default 0.25) */
  layerBelowOpacity?: number;
  /** Optional icon for the layer (RPGAwesome class e.g. 'ra-sword', or Unicode char) */
  icon?: string;
  /** Tile assignments for this layer */
  tiles?: TileAssignment[];
  /** Layer's role in the tile layer stack (grid tile maps only) */
  tileRole?: TileLayerRole;
  /** Wall/path texture strips swept along editable polylines */
  wallPaths?: WallPath[];
  /** Soft-edged terrain brush strokes (world-space region texture painting) */
  terrainStrokes?: TerrainStroke[];
  /**
   * The board (floor) this layer belongs to. Optional for back-compat; the load
   * migration assigns every layer a default board. Stratum = (boardId, tileRole).
   */
  boardId?: BoardId;
  /**
   * Authored cells for ladder rungs >= 1, sparse (`cells` is level 0). JSON
   * keys are strings after a round trip. Read ONLY through `authoredCells` /
   * `allAuthoredCells` and written ONLY through `setLevelCells`
   * (src/persistence/layerAccessor.ts). Never present as an empty container.
   */
  levels?: Record<number, Cell[]>;
}

/**
 * Lattice ladder descriptor. Presence on MapData = ladder mode (see src/geometry/CLAUDE.md, Ladder invariants). Absent = classic map. Stored values are never rewritten on load.
 */
export interface LadderConfig {
  /** Linear subdivision per rung. Allowlist in LADDER_M_ALLOWLIST. Immutable once any rung > 0 has content. */
  m: number;
  /** On-screen cell width (px) at which the ladder steps down a rung. */
  minCellPx: number;
  /** Deepest authorable rung. */
  maxLevel: number;
  /** Per-rung distance overrides; absent = derived from level 0 / m^L. */
  distanceOverrides?: Record<number, MapDistanceOverrides>;
}

// ===========================================
// Map Data Structure
// ===========================================

/**
 * Complete map data structure (v2 schema with layers).
 * Note: Many fields are optional because they're populated by fileOperations
 * during load but may not be present during migration from legacy schemas.
 */
export interface MapData {
  // Schema & identification
  schemaVersion: number;
  mapType: MapType;

  // Map metadata (optional - defaults exist in fileOperations)
  name?: string;
  description?: string;
  northDirection?: number;

  // Layer management
  activeLayerId: LayerId;
  layerPanelVisible: boolean;
  layers: MapLayer[];

  // Board (floor) management — Board→Stratum→Layer projection over the flat layers[].
  // Optional for back-compat; the load migration seeds a default board.
  boards?: Board[];
  activeBoardId?: BoardId;

  /** Lattice ladder descriptor. Absent = classic map (mapType stays 'hex'). */
  lod?: LadderConfig;
  /**
   * Layer rendering mode. 'simple' (default/absent) renders ONLY the active layer
   * (today's behavior — safe for non-tile maps). 'strata' composites the active
   * board's visible layers as stacked strata. Set to 'strata' when a map acquires
   * a real board (addBoard); never auto-promoted, so Simple maps never mass-render.
   */
  layerMode?: 'simple' | 'strata';

  // View state (pan/zoom) - optional, defaults calculated based on map type
  viewState?: StoredViewState;

  // Picture frame mode: locked embed view with all chrome hidden (block mode only)
  pictureFrame?: boolean;

  // Viewport the map reopens to when picture frame mode is active (set via the
  // Lock view button; absent = reopen at last-left viewState as usual)
  lockedViewState?: StoredViewState;

  // Tile drawer view: grid (thumbnail wall) vs list (dense rows). Persisted per map.
  tileViewMode?: 'grid' | 'list';

  // Objects drawer view: grid (square wall) vs list (dense rows). Persisted per map,
  // independent of tileViewMode.
  objectViewMode?: 'grid' | 'list';

  // Map dimensions - optional, defaults from DEFAULTS
  dimensions?: MapDimensions;

  // Grid-specific settings
  gridSize?: number;

  // Hex-specific settings
  hexSize?: number;
  orientation?: HexOrientation;
  hexBounds?: HexBounds;

  // Background image (both grid and hex maps)
  backgroundImage?: BackgroundImage;

  // Per-map settings (optional - defaults to global settings)
  settings?: MapSettings;

  // UI state persistence (optional - defaults exist)
  uiPreferences?: UIPreferences;
  showAdjacentSubMaps?: boolean;
  expandedState?: boolean;
  // Drawer (Objects/Tiles) collapsed when last left; read only while
  // uiPreferences.rememberSidebarState is on.
  sidebarCollapsed?: boolean;

  // Custom colors for this map
  customColors?: CustomColor[];

  // Remembered text label settings
  lastTextLabelSettings?: TextLabelSettings | null;

  // Last selected object opacity
  lastSelectedOpacity?: number;

  // Shape overlays (global, both grid and hex maps)
  shapeOverlays?: ShapeOverlay[];

  // Party pins (global, not per-layer; UI exposes a single pin per map)
  partyPins?: PartyPin[];

  // In-progress measure-tool route (one per map; survives close/reopen).
  // Legacy shape (bare Point[]) is migrated at load.
  measurementRoute?: MeasurementRoute;

  // Saved routes from "save as route" (global, both grid and hex maps)
  savedRoutes?: SavedRoute[];

  // Travel display selection (modes/allowance from enabled travel packs)
  travelSettings?: MapTravelSettings;

  /**
   * Map-level zone in the U+13080 Weather plugin ("whole map" weather):
   * the weather of a grid map, and of every hex no weather-bound region
   * claims on a hex map. Absent on a sub-hex level = inherit the parent
   * hex's weather. May outlive the zone it names — readers treat that as
   * no weather.
   */
  weatherZoneId?: string;

  /** Animated weather (the "Sky") for this map; absent = on */
  weatherAnimate?: boolean;

  /**
   * Mood filter (colour step + vignette) for this map. Absent on a sub-hex
   * level = inherit the parent's; absent at the root = None. Read through
   * normalizeMood (src/mood/moodNormalize.ts), never as stored.
   */
  mood?: MapMood;

  // Regions (hex maps only, global not per-layer)
  regions?: Region[];

  // Sub-hex drill-down maps (hex maps only, keyed by "q,r")
  subHexMaps?: Record<string, SubHexMapData>;

  // Hex tile image sets (hex maps only)
  tilesets?: TilesetDef[];

  // Per-tileset user overrides (keyed by tileset id)
  tilesetOverrides?: Record<string, TilesetOverrides>;

  // Polygon outlines (hex maps)
  outlines?: Outline[];

  // Object set identifier
  objectSetId?: string | null;

  // Per-color opacity overrides for palette
  paletteColorOpacityOverrides?: ColorOpacityOverrides;

  // Dungeon generation settings
  generationSettings?: GenerationSettings;

  // Legacy/convenience flat access (pre-layer schema)
  objects?: MapObjectRef[];
  textLabels?: import('../objects/note.types').TextLabel[];
  edges?: Edge[];

  // Migration metadata
  _migratedAt?: string;
}

/**
 * Legacy map data structure (v1 schema, pre-layers).
 * Used for migration validation.
 */
export interface LegacyMapData {
  cells?: Cell[];
  edges?: Edge[];
  objects?: MapObjectRef[];
  textLabels?: TextLabel[];
  schemaVersion?: number;
  mapType?: MapType;
  cellSize?: number;
  dimensions?: MapDimensions;
  // ... other legacy fields
}

// ===========================================
// Map Dimensions
// ===========================================

/** Map size configuration (grid maps) */
export interface MapDimensions {
  width: number;
  height: number;
}

/** Hex map bounds */
export interface HexBounds {
  maxCol: number;
  maxRow: number;
  maxRing?: number;  // When present, hexagonal boundary used instead of rectangular
}

/** Generic bounds for fog operations */
export interface FogBounds {
  maxCol: number;
  maxRow: number;
}

// ===========================================
// Shape Overlays (geometric shapes, both grid and hex)
// ===========================================

export type ShapeOverlayType = 'square' | 'circle';

export interface ShapeOverlay {
  id: string;
  shape: ShapeOverlayType;
  worldPosition: Point;
  /**
   * Half-extent. Circles use it as the radius; rectangles keep it as the larger
   * of the two half-extents so builds older than 2.4.0 still draw a square.
   */
  size: number;
  /** Rectangle half-width. Absent on pre-2.4.0 saves; load defaults it to `size`. */
  halfWidth?: number;
  /** Rectangle half-height. Absent on pre-2.4.0 saves; load defaults it to `size`. */
  halfHeight?: number;
  /** Rotation in degrees (45-degree steps). Absent or 0 means unrotated; ignored for circles. */
  rotation?: number;
  color: string;
  opacity: number;
  freeform: boolean;
  visible: boolean;
}

// ===========================================
// Party Pins (party location markers, both grid and hex)
// ===========================================

/** How a party pin's range is drawn on the canvas. */
export type PartyRangeStyle = 'circle' | 'cells';

/** Party note generation settings for a pin. */
export interface PartyNoteSettings {
  /** When true, in-range results are written to the note on change */
  enabled: boolean;
  /** Vault path of the generated note, fixed at creation time */
  path: string;
}

/** Which map layers a party pin's range query covers. */
export interface PartyLayerScope {
  mode: 'all' | 'selected';
  /** Layer ids consulted when mode is 'selected' */
  layerIds: LayerId[];
}

/** Optional result filters for a party pin's range query. */
export interface PartyQueryFilters {
  /** A note qualifies if it bears at least one of these tags (no leading #) */
  tags?: string[];
  /** Per property: accepted values; a note must match one value per configured property */
  properties?: Record<string, string[]>;
}

/** Related-notes expansion mode for a party pin. */
export type PartyRelatedMode = 'off' | 'tags' | 'backlinks';

/**
 * Marks the adventuring party's current location. Position is cell-aligned:
 * {x: col, y: row} on grid maps, {x: q, y: r} axial on hex maps.
 * Range is expressed in the map's distance units and converts to cells via
 * the map's distance-per-cell setting, so it follows the same rules as the
 * measure tool.
 */
export interface PartyPin {
  id: string;
  position: Point;
  label: string;
  color: string;
  icon?: string;
  /** Range radius in map distance units; always > 0 */
  range: number;
  rangeStyle: PartyRangeStyle;
  /** Generated note settings; absent means no note was ever created */
  partyNote?: PartyNoteSettings;
  /** Layer scoping for the range query; absent means all layers */
  layerScope?: PartyLayerScope;
  /** Result filters; absent means no filtering */
  filters?: PartyQueryFilters;
  /** Related-notes expansion; absent means off */
  relatedMode?: PartyRelatedMode;
  /** When false, other beacons' range queries skip this beacon; absent means discoverable */
  discoverable?: boolean;
}

// ===========================================
// Measurement Routes
// ===========================================

/**
 * The in-progress measure-tool route: waypoints plus per-segment terrain
 * assignments (index i = points[i] → points[i+1]; null = unassigned,
 * which travel math treats as multiplier 1).
 */
export interface MeasurementRoute {
  points: Point[];
  segmentTerrains: (string | null)[];
  /**
   * Per-segment "this terrain was assigned automatically" flag, parallel to
   * segmentTerrains. True = written by the terrain sampler and safe to
   * overwrite on a re-sample; false/undefined = the user picked (or cleared)
   * it by hand and automatic categorization must leave it alone. Absent
   * array = every segment is manual-or-empty (pre-2.4.0 saves).
   */
  segmentTerrainAuto?: boolean[];
}

/**
 * Per-map travel display selection: which enabled-pack travel modes appear
 * in the measurement readout, and which per-day allowance applies.
 * Ids resolve against enabled travel packs; vanished ids are ignored.
 */
export interface MapTravelSettings {
  modeIds: string[];
  allowanceId?: string | null;
}

/**
 * A permanent, styled route created from a measured path ("save as route").
 * Points are cell-aligned like PartyPin.position: {x: col, y: row} on grid
 * maps, {x: q, y: r} axial on hex maps. Distances follow the map's distance
 * semantics (per-cell distance, unit, diagonal rule / hex distance).
 */
export interface SavedRoute {
  id: string;
  name?: string;
  /** Waypoints in cell coordinates; always >= 2 points */
  points: Point[];
  color: string;
  /** Stroke width in canvas pixels */
  width: number;
  /** Show the route's total distance as a label on the map */
  showLabel: boolean;
  /** Terrain id per segment (index i = points[i] → points[i+1]); reserved for travel packs */
  segmentTerrains?: (string | null)[];
  /**
   * Per-segment "assigned automatically" flag, parallel to segmentTerrains.
   * See MeasurementRoute.segmentTerrainAuto. Absent = all manual.
   */
  segmentTerrainAuto?: boolean[];
}

// ===========================================
// Regions (hex maps only)
// ===========================================

/** Named region spanning multiple hexes */
export interface Region {
  id: string;
  name: string;
  /** Member hex positions in axial coordinates {x: q, y: r} */
  hexes: Point[];
  color: string;
  opacity: number;
  borderColor: string;
  borderWidth: number;
  visible: boolean;
  linkedNote?: string;
  icon?: string;
  /** World-space position for label (if absent, computed from centroid) */
  labelPosition?: Point;
  /** Z-order for rendering (lower = behind) */
  order: number;
  tags?: string[];
  /**
   * Zone id in the U+13080 Weather plugin whose weather applies to this
   * region's hexes. Absent = no weather. May outlive the zone it names
   * (deleted in the weather plugin) — readers treat that as no weather.
   */
  weatherZoneId?: string;
}

// ===========================================
// Sub-Hex Drill-Down
// ===========================================

/** Sub-hex map stored as nested MapData inside a parent hex */
export interface SubHexMapData {
  /** Number of rings in the sub-hex grid (default 7 → 127 cells) */
  subdivisionRings: number;
  /** Full MapData for the sub-hex (recursive) */
  mapData: MapData;
  /** ISO date of last modification */
  lastModified: string;
}

// ===========================================
// Migration Types
// ===========================================

/** Migration validation result */
export interface MigrationValidation {
  valid: boolean;
  errors: string[];
}

// ===========================================
// Layer Updates
// ===========================================

/** `levels` is excluded: rungs >= 1 are written ONLY through `setLevelCells`. */
export type LayerUpdate = Partial<Omit<MapLayer, 'id' | 'levels'>>;