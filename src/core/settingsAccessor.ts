/**
 * settingsAccessor.ts
 * Utility to access plugin settings with fallback defaults.
 * Uses a plugin singleton set via setPlugin() during onload().
 */

// Type-only imports
import type {
  PluginSettings,
  ResolvedTheme,
  BuiltInColor,
  ObjectSettings,
  ResolvedColorEntry,
  MapSpecificSettings,
  ColorOverride,
  PaletteColor
} from '#types/settings/settings.types';
import type { App } from 'obsidian';

import { THEME, DEFAULTS, resolveBackground, resolveGridLineColor } from './dmtConstants';

// ===========================================
// Plugin Singleton
// ===========================================

interface WindrosePluginRef {
  app: App;
  settings: Partial<PluginSettings>;
  dataFilePath: string;
  manifest?: { id: string; dir?: string };
}

let _plugin: WindrosePluginRef | null = null;

function setPlugin(plugin: WindrosePluginRef): void {
  _plugin = plugin;
}

function clearPlugin(): void {
  _plugin = null;
}


// ===========================================
// Constants
// ===========================================

/** Built-in color palette - matches settings plugin */
const BUILT_IN_COLORS: BuiltInColor[] = [
  { id: 'default', color: '#c4a57b', label: 'Tan (default)' },
  { id: 'stone', color: '#808080', label: 'Stone gray' },
  { id: 'dark-stone', color: '#505050', label: 'Dark gray' },
  { id: 'water', color: '#4a9eff', label: 'Water blue' },
  { id: 'forest', color: '#4ade80', label: 'Forest green' },
  { id: 'danger', color: '#ef4444', label: 'Danger red' },
  { id: 'sand', color: '#fbbf24', label: 'Sand yellow' },
  { id: 'magic', color: '#a855f7', label: 'Magic purple' },
  { id: 'fire', color: '#fb923c', label: 'Fire orange' },
  { id: 'ice', color: '#14b8a6', label: 'Ice teal' }
];

/** Smallest map canvas height (px) a setting may ask for; less collapses the map to its header. */
const MIN_CANVAS_HEIGHT = 200;
/** Smallest picture frame height (px): a frame is a finished map shown inline, so it may be smaller. */
const MIN_PICTURE_FRAME_HEIGHT = 100;

/**
 * Settings validator for a height in pixels: a whole number of at least `min`.
 * Returns the inline error message, or undefined when valid.
 */
function heightSettingError(value: unknown, min: number): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min
    ? undefined
    : `Enter a height of at least ${min} pixels`;
}

/**
 * A stored height read for layout: values saved before validation existed
 * (0, negative, non-numeric) fall back to the default instead of collapsing
 * the map; small positive values are raised to the minimum.
 */
function resolveHeight(value: unknown, min: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(min, value);
}

/** Smallest picture frame width (px). Blank (no width) spans the note. */
const MIN_PICTURE_FRAME_WIDTH = 200;

/**
 * Settings validator for a picture frame width: blank clears it (the number
 * control commits a cleared field as 0); anything else must be at least the
 * minimum. Returns the inline error message, or undefined when valid.
 */
function frameWidthSettingError(value: unknown): string | undefined {
  if (value == null || value === 0) return undefined;
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_PICTURE_FRAME_WIDTH
    ? undefined
    : `Enter a width of at least ${MIN_PICTURE_FRAME_WIDTH} pixels, or leave it blank to use the full width of the note`;
}

/**
 * A stored picture frame width read for layout, or null to span the note: 0,
 * negative and non-numeric values (saved before validation existed) count as
 * unset instead of shrinking the map to a sliver. A positive width the user
 * saved before the minimum existed is kept as saved; only new entries must
 * meet the minimum.
 */
function resolveFrameWidth(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Fallback settings based on theme constants */
const FALLBACK_SETTINGS: PluginSettings = {
  version: '1.0.0',
  hexOrientation: DEFAULTS.hexOrientation,
  gridLineColor: THEME.grid.lines,
  gridLineWidth: THEME.grid.lineWidth,
  backgroundColor: THEME.grid.background,
  borderColor: THEME.cells.border,  
  coordinateKeyColor: THEME.coordinateKey.color,
  coordinateTextColor: THEME.coordinateText.color,
  coordinateTextShadow: THEME.coordinateText.shadow,
  coordinateKeyMode: 'hold',
  expandedByDefault: false,
  
  // Canvas dimensions
  canvasHeight: 600,
  canvasHeightMobile: 400,

  // Picture frame mode canvas dimensions (smaller: finished maps shown inline)
  pictureFrameHeight: 400,
  pictureFrameHeightMobile: 300,
  
  // Distance measurement settings
  distancePerCellGrid: DEFAULTS.distance.perCellGrid,
  distancePerCellHex: DEFAULTS.distance.perCellHex,
  distanceUnitGrid: DEFAULTS.distance.unitGrid,
  distanceUnitHex: DEFAULTS.distance.unitHex,
  gridDiagonalRule: DEFAULTS.distance.gridDiagonalRule,
  distanceDisplayFormat: DEFAULTS.distance.displayFormat,
  
  // Fog of War appearance settings
  fogOfWarColor: THEME.fogOfWar.color,
  fogOfWarOpacity: THEME.fogOfWar.opacity,
  fogOfWarImage: null,
  fogOfWarBlurEnabled: THEME.fogOfWar.blurEnabled,
  fogOfWarBlurFactor: THEME.fogOfWar.blurFactor,
  
  // Controls visibility
  alwaysShowControls: false,
  
  // Shape preview settings
  shapePreviewKbm: true,
  shapePreviewTouch: false,

  // Debug/diagnostic command palette entries hidden by default
  developerMode: false,

  // Map-data backups: on, in the plugin's own folder
  autoBackup: true,
  backupFolder: '',

  // Detail levels (zoom-native depth for hex maps): on by default; absent reads as on
  lodLadder: true,
  // Weather travel rules: Windrose's own interpreter
  weatherTravelInterpreter: 'windrose.travel'
};

/** Default object customization settings */
const FALLBACK_OBJECT_SETTINGS: ObjectSettings = {
  objectOverrides: {},
  customObjects: [],
  customCategories: []
};

// ===========================================
// Plugin Access
// ===========================================

function getPluginSettingsRaw(): Partial<PluginSettings> | null {
  return _plugin?.settings ?? null;
}

function getApp(): App {
  if (!_plugin) throw new Error('[Windrose] Plugin not initialized. Call setPlugin() in onload().');
  return _plugin.app;
}

function getDataFilePath(): string {
  return _plugin?.dataFilePath ?? 'windrose-md-data.json';
}

/** The plugin's own folder, vault-relative (e.g. .obsidian/plugins/windrose-md), or null before onload. */
function getPluginDir(): string | null {
  return _plugin?.manifest?.dir ?? null;
}

// ===========================================
// Settings Access Functions
// ===========================================

/**
 * Get settings from the plugin, or return fallback defaults if plugin not available
 */
function getSettings(): PluginSettings {
  const raw = getPluginSettingsRaw();
  if (raw) {
    return { ...FALLBACK_SETTINGS, ...raw };
  }
  return FALLBACK_SETTINGS;
}

/**
 * Get a specific setting value
 */
function getSetting<K extends keyof PluginSettings>(key: K): PluginSettings[K] {
  try {
    const settings = getSettings();
    return settings[key];
  } catch (error) {
    console.warn('[settingsAccessor] Error getting setting:', key, error);
    return FALLBACK_SETTINGS[key];
  }
}

/**
 * Get complete theme object with configurable values from settings
 * and non-configurable values from constants.
 * This is the facade/wrapper that components should use.
 */
function getTheme(): ResolvedTheme {
  return resolveTheme(null);
}

/**
 * Resolve the full theme for a map: global settings with the map's
 * overrides applied (via getEffectiveSettings), plus the non-configurable
 * values from THEME. Pass null/undefined for the global theme.
 */
function resolveTheme(
  mapSettings?: MapSpecificSettings | null,
  globalSettings: PluginSettings | null = null
): ResolvedTheme {
  const settings = getEffectiveSettings(mapSettings, globalSettings);

  return {
    grid: {
      lines: settings.gridLineColor,
      lineWidth: settings.gridLineWidth,
      background: settings.backgroundColor
    },
    cells: {
      fill: THEME.cells.fill,
      border: settings.borderColor,
      borderWidth: THEME.cells.borderWidth
    },
    compass: {
      color: THEME.compass.color,
      size: THEME.compass.size
    },
    // decorativeBorder is not part of THEME constants
    decorativeBorder: {
      color: '#8b7355',
      width: 20,
      dashArray: ''
    },
    coordinateKey: settings.coordinateKeyColor,
    fogOfWar: {
      color: settings.fogOfWarColor,
      opacity: settings.fogOfWarOpacity,
      image: settings.fogOfWarImage,
      blurEnabled: settings.fogOfWarBlurEnabled,
      blurFactor: settings.fogOfWarBlurFactor
    }
  };
}

/**
 * The one settings merge: fallback defaults < global user settings < per-map
 * overrides. Override keys whose value is undefined fall through (JSON never
 * stores undefined, so persisted data merges exactly like a spread).
 * Returns raw stored values; light/dark display resolution is applied by
 * getEffectiveSettings, not here, so editors can seed from this safely.
 */
function mergeSettingsOverrides(
  globals: Partial<PluginSettings>,
  overrides?: Partial<PluginSettings> | null
): PluginSettings {
  const merged: PluginSettings = { ...FALLBACK_SETTINGS, ...globals };
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) (merged as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

/**
 * Whether a sub-map shows the parent-map backdrop: the per-map setting wins,
 * then the global showSubHexBackdrop toggle, defaulting to on.
 */
function resolveShowParentBackdrop(mapSettings: { showParentBackdrop?: boolean } | null | undefined): boolean {
  return mapSettings?.showParentBackdrop ?? getSettings().showSubHexBackdrop ?? true;
}

/**
 * Get effective settings for a map, merging map-specific overrides with global settings
 */
function getEffectiveSettings(
  mapSettings: MapSpecificSettings | null | undefined,
  globalSettings: PluginSettings | null = null
): PluginSettings {
  // Get global settings if not provided
  const globals = globalSettings ?? getSettings();
  
  // If map has no settings or is using global settings, return global settings
  if (!mapSettings || mapSettings.useGlobalSettings) {
    return {
      ...globals,
      gridLineColor: resolveGridLineColor(globals.gridLineColor),
      backgroundColor: resolveBackground(globals.backgroundColor)
    };
  }

  // Merge global settings with map overrides (map overrides take precedence)
  const merged = mergeSettingsOverrides(globals, mapSettings.overrides);
  return {
    ...merged,
    gridLineColor: resolveGridLineColor(merged.gridLineColor),
    backgroundColor: resolveBackground(merged.backgroundColor)
  };
}

/**
 * Get object customization settings from the plugin for a specific map type
 * Returns object overrides, custom objects, and custom categories
 */
function getObjectSettings(mapType: 'hex' | 'grid' = 'grid'): ObjectSettings {
  const raw = getPluginSettingsRaw();
  if (raw) {
    if (mapType === 'hex') {
      return {
        objectOverrides: raw.hexObjectOverrides ?? {},
        customObjects: raw.customHexObjects ?? [],
        customCategories: raw.customHexCategories ?? []
      };
    } else {
      return {
        objectOverrides: raw.gridObjectOverrides ?? {},
        customObjects: raw.customGridObjects ?? [],
        customCategories: raw.customGridCategories ?? []
      };
    }
  }
  return FALLBACK_OBJECT_SETTINGS;
}

/**
 * Get object settings from a specific object set by ID
 * Returns null if the set is not found (caller should fall back to global)
 */
function getObjectSettingsForSet(setId: string, mapType: 'hex' | 'grid' = 'grid'): ObjectSettings | null {
  const raw = getPluginSettingsRaw();
  if (!raw) return null;

  const sets = raw.objectSets ?? [];
  const set = sets.find((s) => s.id === setId);
  if (set == null) return null;

  const sideData = mapType === 'hex'
    ? (set.data?.hex ?? set.data?.grid)
    : (set.data?.grid ?? set.data?.hex);
  if (sideData == null) return FALLBACK_OBJECT_SETTINGS;

  return {
    objectOverrides: sideData.objectOverrides ?? {},
    customObjects: sideData.customObjects ?? [],
    customCategories: sideData.customCategories ?? []
  };
}

/**
 * Get color palette settings from the plugin
 * Returns resolved color palette (built-in with overrides + custom colors)
 */
function getColorPaletteSettings(): ResolvedColorEntry[] {
  const raw = getPluginSettingsRaw();
  if (raw != null) {
    const colorPaletteOverrides: Record<string, ColorOverride> = raw.colorPaletteOverrides ?? {};
    const customPaletteColors: PaletteColor[] = raw.customPaletteColors ?? [];

    const resolvedBuiltIns: ResolvedColorEntry[] = BUILT_IN_COLORS
      .filter(c => colorPaletteOverrides[c.id]?.hidden !== true)
      .map((c, index) => {
        const override = colorPaletteOverrides[c.id];
        if (override != null) {
          const { hidden, ...overrideProps } = override;
          void hidden; // dropped from the copy
          return {
            ...c,
            ...overrideProps,
            order: override.order ?? index,
            isBuiltIn: true,
            isModified: true
          };
        }
        return { ...c, order: index, isBuiltIn: true, isModified: false };
      });

    const resolvedCustom: ResolvedColorEntry[] = customPaletteColors.map((c, index) => ({
      ...c,
      order: c.order ?? (100 + index),
      isCustom: true,
      isBuiltIn: false
    }));

    return [...resolvedBuiltIns, ...resolvedCustom].sort((a, b) => a.order - b.order);
  }

  return BUILT_IN_COLORS.map((c, index) => ({
    ...c,
    order: index,
    isBuiltIn: true,
    isModified: false
  }));
}

// ===========================================
// Exports
// ===========================================

/**
 * Get configured tileset folder paths from the settings plugin
 */
function getTilesetFolders(): string[] {
  try {
    const settings = getSettings();
    return (settings as PluginSettings & { tilesetFolders?: string[] }).tilesetFolders ?? [];
  } catch {
    return [];
  }
}

export { MIN_CANVAS_HEIGHT, MIN_PICTURE_FRAME_HEIGHT, heightSettingError, resolveHeight, frameWidthSettingError, resolveFrameWidth };
export { setPlugin, clearPlugin, getApp, getDataFilePath, getPluginDir, getSettings, getSetting, getTheme, resolveTheme, getEffectiveSettings, resolveShowParentBackdrop, mergeSettingsOverrides, getObjectSettings, getObjectSettingsForSet, getColorPaletteSettings, getTilesetFolders, FALLBACK_SETTINGS, BUILT_IN_COLORS };
export type { WindrosePluginRef };