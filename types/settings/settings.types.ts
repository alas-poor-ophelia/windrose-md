/**
 * Settings Type Definitions
 *
 * Settings state shape and configuration types.
 * Updated during Tier 3 migration (settingsAccessor.ts).
 */

import type { HexColor } from '../core/common.types';
import type { DungeonStyleName, DungeonStyleColors, MapTravelSettings } from '../core/map.types';
import type { InstalledPack } from '../content-packs/contentPack.types';
import type { TravelPack } from './travelPack.types';

/** Hex orientation options */
export type HexOrientation = 'flat' | 'pointy';

/** Grid diagonal measurement rules */
export type DiagonalRule = 'alternating' | 'equal' | 'euclidean';

/** Distance display format options */
export type DistanceDisplayFormat = 'cells' | 'units' | 'both';

/** Coordinate key interaction mode */
type CoordinateKeyMode = 'hold' | 'toggle';

// ===========================================
// Settings Tab IDs
// ===========================================

/** Settings modal tab identifiers */
export type SettingsTabId =
  | 'appearance'
  | 'grid'
  | 'hexgrid'
  | 'gridbackground'
  | 'measurement'
  | 'weather'
  | 'preferences';

// ===========================================
// Display Preferences
// ===========================================

/** Coordinate display format */
export type CoordinateFormat = 'xy' | 'axial' | 'offset' | 'none';

/** Grid line style */
export type GridLineStyle = 'solid' | 'dashed' | 'dotted';

// ===========================================
// Image and Grid Sizing
// ===========================================

/** Image dimensions for background image calculations */
export interface ImageDimensions {
  width: number;
  height: number;
}

/** Grid calculation result from image sizing */
export interface GridCalculation {
  columns: number;
  rows: number;
  hexSize: number;
  hexWidth?: number;  // Optional - only used in some contexts
}

/** Grid density preset for hex maps */
export interface GridDensityPreset {
  columns: number;
  label: string;
  description: string;
}

// ===========================================
// Feature Gating & Onboarding
// ===========================================

/** Individually toggleable feature groups (absence = enabled) */
export type WindroseFeature =
  | 'hexMaps'
  | 'regions'
  | 'outlines'
  | 'subMaps'
  | 'fogOfWar'
  | 'dungeonGenerator'
  | 'hexWorldGenerator'
  | 'tiles'
  | 'walls'
  | 'notePins'
  | 'partyPin'
  | 'shapeOverlays'
  | 'measurement'
  | 'mood';

/**
 * First-run onboarding state.
 * Absent = not yet resolved (detection runs at plugin load).
 * 'pending'  = fresh install; show survey on first map view.
 * 'whatsnew' = upgrader; show one-time What's-New notice.
 * 'done'     = nothing left to show.
 */
export type OnboardingState = 'pending' | 'whatsnew' | 'done';

// ===========================================
// Plugin Settings (Global)
// ===========================================

/**
 * Complete plugin settings structure.
 * These are the global settings stored in the settings plugin.
 */
export interface PluginSettings {
  // Version
  version: string;
  
  // Hex orientation
  hexOrientation: HexOrientation;

  /**
   * Terrain setup of the hex world generator (types, active types, neighbour
   * table), saved by its dialog; absent = defaults. Also names hex terrains in
   * the hex menu. Validated on read by resolveTerrainSetup
   * (src/generation/hexTerrainCatalog.ts).
   */
  hexWorldTerrains?: unknown;
  
  // Grid appearance
  gridLineColor: HexColor;
  gridLineWidth: number;
  backgroundColor: HexColor;
  borderColor: HexColor;
  
  // Coordinate display
  coordinateKeyColor: HexColor;
  coordinateTextColor: HexColor;
  coordinateTextShadow: HexColor;
  coordinateKeyMode: CoordinateKeyMode;
  
  // UI preferences
  expandedByDefault: boolean;
  alwaysShowControls: boolean;
  
  // Canvas dimensions
  canvasHeight: number;
  canvasHeightMobile: number;

  // Canvas dimensions in picture frame mode (locked embed view).
  // Width is optional: absent means the frame spans the note's content column.
  pictureFrameHeight?: number;
  pictureFrameHeightMobile?: number;
  pictureFrameWidth?: number;
  pictureFrameWidthMobile?: number;

  // Distance measurement settings
  distancePerCellGrid: number;
  distancePerCellHex: number;
  distanceUnitGrid: string;
  distanceUnitHex: string;
  gridDiagonalRule: DiagonalRule;
  distanceDisplayFormat: DistanceDisplayFormat;
  
  // Fog of War appearance
  fogOfWarColor: HexColor;
  fogOfWarOpacity: number;
  fogOfWarImage: string | null;
  fogOfWarBlurEnabled: boolean;
  fogOfWarBlurFactor: number;
  
  // Shape preview settings
  shapePreviewKbm: boolean;
  shapePreviewTouch: boolean;
  
  // Object customization (grid maps)
  gridObjectOverrides?: Record<string, ObjectOverride>;
  customGridObjects?: CustomObject[];
  customGridCategories?: CustomCategory[];
  
  // Object customization (hex maps)
  hexObjectOverrides?: Record<string, ObjectOverride>;
  customHexObjects?: CustomObject[];
  customHexCategories?: CustomCategory[];
  
  // Color palette customization
  colorPaletteOverrides?: Record<string, ColorOverride>;
  customPaletteColors?: PaletteColor[];

  // Object sets
  objectSets?: ObjectSet[];
  activeObjectSetId?: string | null;
  objectSetsAutoLoadFolder?: string;

  // Hover preview settings
  hoverPreviewScale?: number;  // Panel size multiplier (0.5–2.0, default 1.0)
  hoverPreviewZoom?: number;   // Map zoom level (0.1–2.0, default 0.5)

  // Sub-map display
  showAdjacentSubMaps?: boolean;

  // Sub-hex parent map backdrop (a still of the parent map behind the
  // sub-map grid). Absent = enabled. Per-map MapSettings.showParentBackdrop
  // overrides this when set.
  showSubHexBackdrop?: boolean;

  // Tileset folders (vault paths scanned for tile images)
  tilesetFolders?: string[];

  /** Per-tileset vertical art nudge in world px (tileset id → offset,
   *  positive raises the art). GLOBAL: applies to the tileset on every map —
   *  tileset ids are deterministic hashes of the folder path, so the key is
   *  stable across maps and remounts. */
  tilesetArtOffsets?: Record<string, number>;

  /** Per-tileset art scale multiplier (tileset id → scale, 1 = auto/absent).
   *  GLOBAL like tilesetArtOffsets: grows cell-filling art about its face
   *  center on every map so neighboring tiles' borders overlap. */
  tilesetArtScales?: Record<string, number>;

  // Keyboard shortcuts (action ID → key string)
  keyboardShortcuts?: Record<string, string>;

  // Content packs (downloaded supplementary content)
  installedContentPacks?: InstalledPack[];

  // Travel packs (rule bundles: units, terrains, modes, allowances)
  travelPacks?: TravelPack[];

  // Default travel display selection new/unset maps inherit (per-map
  // travelSettings override it). Absent or empty modeIds = no default,
  // so unset maps start empty exactly as before.
  defaultTravelSettings?: MapTravelSettings;

  // Interpreter (registered on the U+13080 Weather plugin, facet "travel")
  // whose result costs weather on routes. Absent = 'windrose.travel', the
  // built-in rules; an id no longer registered falls back to them too.
  weatherTravelInterpreter?: string;

  // Dungeon generation default colors per style
  // (absent style or channel = built-in style default)
  dungeonStyleColors?: Partial<Record<DungeonStyleName, Partial<DungeonStyleColors>>>;

  // Feature gating (absent key or absent record = feature enabled)
  features?: Partial<Record<WindroseFeature, boolean>>;

  // First-run onboarding state (absent = not yet resolved)
  onboardingState?: OnboardingState;

  // Settings-tab "import from previous installation" banner dismissed
  // (set on dismiss or after a successful import; absent = show while
  // the old plugin's data file exists)
  oldImportBannerDismissed?: boolean;

  // Show debug/diagnostic commands (perf telemetry, input event probe, zoom
  // trace, canvas capability report) in the command palette. Absent = off;
  // does not affect the vault-root WINDROSE-DEBUG.json mechanism.
  developerMode?: boolean;

  // Automatic map-data backups. Absent = on (FALLBACK_SETTINGS).
  autoBackup?: boolean;

  // Vault-relative folder for those backups. Empty or absent = the plugin's own
  // `backups` folder under the config directory.
  backupFolder?: string;

  // Capability flag for detail levels (internally the lattice ladder:
  // zoom-native depth for hex maps). Absent = on (FALLBACK_SETTINGS). Whether a given map IS a ladder map is a property of
  // the map (mapData.lod), not of this flag; the flag only gates whether the
  // ladder machinery may be used at all. Off keeps every path byte-identical.
  lodLadder?: boolean;
}

// ===========================================
// Theme Types
// ===========================================

/** Grid theme (lines, background) */
interface GridThemeSettings {
  lines: HexColor;
  lineWidth: number;
  background: HexColor;
}

/** Cell theme (fill, border) */
interface CellThemeSettings {
  fill: HexColor;
  border: HexColor;
  borderWidth: number;
}

interface CompassThemeSettings {
  color: HexColor;
  size: number;
}

interface FogOfWarThemeSettings {
  color: HexColor;
  opacity: number;
  image: string | null;
  blurEnabled: boolean;
  blurFactor: number;
}

/** Decorative border theme */
interface DecorativeBorderTheme {
  color: HexColor;
  width: number;
  dashArray: string;
}

/** Frame settings for map decoration */
export interface FrameSettings {
  enabled: boolean;
  style?: string;
  color?: HexColor;
  width?: number;
}

/**
 * Complete resolved theme object.
 * Returned by getTheme() - merges settings with constants.
 */
export interface ResolvedTheme {
  grid: GridThemeSettings;
  cells: CellThemeSettings;
  compass: CompassThemeSettings;
  decorativeBorder: DecorativeBorderTheme;
  coordinateKey: HexColor;
  fogOfWar: FogOfWarThemeSettings;
}

// ===========================================
// Color Palette Types
// ===========================================

export interface BuiltInColor {
  id: string;
  color: HexColor;
  label: string;
}

export interface ColorOverride {
  color?: HexColor;
  label?: string;
  order?: number;
  hidden?: boolean;
}

export interface PaletteColor {
  id: string;
  color: HexColor;
  label: string;
  order?: number;
}

/** Resolved color palette entry (after applying overrides) */
export interface ResolvedColorEntry {
  id: string;
  color: HexColor;
  label: string;
  order: number;
  isBuiltIn: boolean;
  isCustom?: boolean;
  isModified?: boolean;
}

// ===========================================
// Object Customization Types
// ===========================================

/**
 * Override settings for built-in objects.
 * Used to customize appearance or hide built-in objects.
 */
export interface ObjectOverride {
  hidden?: boolean;           // Hide this object from the palette
  symbol?: string;            // Override Unicode symbol
  iconClass?: string;         // Override RPGAwesome icon class
  imagePath?: string;         // Override vault image path
  label?: string;             // Override display name
  category?: string;          // Move to different category
  order?: number;             // Custom sort order
}

/**
 * Custom object definition (user-created objects).
 * Stored in plugin settings.
 */
export interface CustomObject {
  id: string;
  symbol?: string;            // Unicode symbol (optional if iconClass or imagePath set)
  iconClass?: string;         // RPGAwesome icon class (optional if symbol or imagePath set)
  imagePath?: string;         // Vault image path (optional if symbol or iconClass set)
  label: string;              // Display name
  category: string;           // Category ID
  order?: number;             // Sort order
}

/**
 * Custom category definition (user-created categories).
 * Stored in plugin settings.
 */
export interface CustomCategory {
  id: string;
  label: string;              // Display name
  order?: number;             // Sort order
}

/**
 * Object settings structure returned by getObjectSettings().
 * Normalized view of grid/hex object customizations.
 */
export interface ObjectSettings {
  objectOverrides: Record<string, ObjectOverride>;
  customObjects: CustomObject[];
  customCategories: CustomCategory[];
}

// ===========================================
// Object Set Types
// ===========================================

/**
 * Hex and/or grid object data stored in an object set.
 * Each side is optional — a set may contain only hex, only grid, or both.
 */
export interface ObjectSetData {
  hex?: {
    objectOverrides?: Record<string, ObjectOverride>;
    customObjects?: CustomObject[];
    customCategories?: CustomCategory[];
  };
  grid?: {
    objectOverrides?: Record<string, ObjectOverride>;
    customObjects?: CustomObject[];
    customCategories?: CustomCategory[];
  };
}

/**
 * A named, saveable collection of object customizations.
 */
export interface ObjectSet {
  id: string;
  name: string;
  source: 'manual' | 'folder';
  folderPath?: string;
  data: ObjectSetData;
}

// ===========================================
// Map-Specific Settings
// ===========================================

export interface MapSpecificSettings {
  useGlobalSettings: boolean;
  overrides?: Partial<PluginSettings>;
}

