/**
 * settingsReducer.ts
 * 
 * Pure state management for MapSettingsModal.
 * Contains action types, reducer function, and state initialization logic.
 * No React dependencies - can be unit tested independently.
 */

// Type-only imports
import type { MapType, HexBounds, MeasurementMethod, SizingMode, LadderConfig } from '#types/core/map.types';
import type {
  HexOrientation,
  DiagonalRule,
  DistanceDisplayFormat,
  SettingsTabId,
  ImageDimensions,
  GridCalculation,
  GridDensityPreset,
  PluginSettings,
} from '#types/settings/settings.types';
import type { HexColor } from '#types/core/common.types';
import type { Cell } from '#types/core/cell.types';
import { isHexCell } from '#types/core/cell.types';
import type { MapObject } from '#types/objects/object.types';

import { isAxialInHexBounds } from '../../geometry/core/offsetCoordinates';
import { calculateGridFromColumns, calculateGridFromMeasurement, calculateGridFromHexSize, measurementToHexSize, validateMeasurementSize, MEASUREMENT_CORNER } from '../../geometry/core/hexMeasurements';
import { mergeSettingsOverrides } from '../../core/settingsAccessor';
import { getEffectiveDistanceSettings } from '../../drawing/distanceOperations';
import { getDisplayNameFromPath } from '../../assets/imageOperations';
import { LADDER_DEFAULTS } from '../../geometry/core/lattice';


// ===========================================
// Type Definitions
// ===========================================

/** Grid density preset key */
export type GridDensityKey = 'sparse' | 'medium' | 'dense' | 'custom';

export type { SizingMode };

/** Coordinate display mode */
export type CoordinateDisplayMode = 'rectangular' | 'radial' | 'axial' | 'none';

/** Color picker identifier */
export type ColorPickerId =
  | 'gridLineColor'
  | 'backgroundColor'
  | 'borderColor'
  | 'coordinateKeyColor'
  | 'coordinateTextColor'
  | 'coordinateTextShadow'
  | 'fogOfWarColor'
  | null;

/** Preference keys */
export type PreferenceKey = 'rememberPanZoom' | 'rememberSidebarState' | 'rememberExpandedState';

/** Override settings */
export interface SettingsOverrides {
  gridLineColor: HexColor;
  gridLineWidth: number;
  backgroundColor: HexColor;
  borderColor: HexColor;
  coordinateKeyColor: HexColor;
  coordinateTextColor: HexColor;
  coordinateTextShadow: HexColor;
  canvasHeight?: number;
  canvasHeightMobile?: number;
  pictureFrameHeight?: number;
  pictureFrameHeightMobile?: number;
  pictureFrameWidth?: number;
  pictureFrameWidthMobile?: number;
  fogOfWarColor: HexColor;
  fogOfWarOpacity: number;
  fogOfWarImage: string | null;
  fogOfWarBlurEnabled: boolean;
  fogOfWarBlurFactor: number;
  alwaysShowControls: boolean;
}

/** User preferences */
export interface SettingsPreferences {
  rememberPanZoom: boolean;
  rememberSidebarState: boolean;
  rememberExpandedState: boolean;
}

/** Distance settings */
interface DistanceSettings {
  useGlobalDistance: boolean;
  distancePerCell: number;
  distanceUnit: string;
  gridDiagonalRule: DiagonalRule;
  displayFormat: DistanceDisplayFormat;
}

/** Orphan info for resize confirmation */
export interface OrphanInfo {
  cells: number;
  objects: number;
}

/** Pending bounds change */
export interface PendingBoundsChange {
  newBounds: HexBounds;
  oldBounds: HexBounds;
}

/** Image search result (currently just display name strings from imageOperations) */
export type ImageSearchResult = string;

// ===========================================
// Settings Modal State
// ===========================================

/** Bounds shape mode */
export type BoundsShape = 'rectangular' | 'radial';

/** Complete settings modal state */
export interface SettingsModalState {
  activeTab: SettingsTabId;

  // Global settings toggle
  useGlobalSettings: boolean;
  overrides: SettingsOverrides;

  // Preferences
  preferences: SettingsPreferences;

  // Distance settings
  distanceSettings: DistanceSettings;

  // Hex bounds
  boundsShape: BoundsShape;
  hexBounds: HexBounds;
  
  // Coordinate display
  coordinateDisplayMode: CoordinateDisplayMode;

  // Sub-hex parent map backdrop override (undefined = inherit global)
  showParentBackdrop?: boolean;

  // Lattice ladder settings (hex). `ladderEnabled` is the explicit opt-in
  // (initially: the map stores a lod). `lod` is the pending config; null = no
  // stored lod and no edit (enabling seeds it from LADDER_DEFAULTS).
  ladderEnabled: boolean;
  lod: LadderConfig | null;
  // Weather (U+13080 Weather plugin): map-level zone ('' = none / inherit)
  // and the per-map "Animate weather" switch
  weather: SettingsWeather;

  // Background image
  backgroundImagePath: string | null;
  backgroundImageDisplayName: string;
  imageDimensions: ImageDimensions | null;
  imageSearchResults: ImageSearchResult[];
  
  // Fog image picker
  fogImageDisplayName: string;
  fogImageSearchResults: ImageSearchResult[];
  
  // Grid density
  gridDensity: GridDensityKey;
  customColumns: number;
  boundsLocked: boolean;
  
  // Image positioning (shared)
  imageOpacity: number;
  imageOffsetX: number;
  imageOffsetY: number;

  // Grid-specific background image settings
  imageGridSize: number;
  
  // Sizing mode
  sizingMode: SizingMode;
  measurementMethod: MeasurementMethod;
  measurementSize: number;
  fineTuneOffset: number;
  
  // UI state
  activeColorPicker: ColorPickerId;

  // Resize confirmation
  showResizeConfirm: boolean;
  pendingBoundsChange: PendingBoundsChange | null;
  orphanInfo: OrphanInfo;

  // Per-map object set
  objectSetId: string | null;
}

// ===========================================
// Props Interface
// ===========================================

/** Current settings from map (accepts persistence-layer shapes) */
export interface CurrentSettings {
  useGlobalSettings?: boolean;
  overrides?: Record<string, unknown>;
  coordinateDisplayMode?: string;
  showParentBackdrop?: boolean;
}

/** Current background image settings */
export interface CurrentBackgroundImage {
  path?: string | null;
  opacity?: number;
  offsetX?: number;
  offsetY?: number;
  // Grid-specific
  imageGridSize?: number;
  // Hex-specific
  gridDensity?: GridDensityKey;
  customColumns?: number;
  lockBounds?: boolean;
  sizingMode?: SizingMode;
  measurementMethod?: MeasurementMethod;
  measurementSize?: number;
  fineTuneOffset?: number;
}

/** Current distance settings */
export interface CurrentDistanceSettings {
  useGlobalDistance?: boolean;
  distancePerCell?: number;
  distanceUnit?: string;
  gridDiagonalRule?: DiagonalRule;
  displayFormat?: DistanceDisplayFormat;
}

/** Props for buildInitialState */
export interface BuildInitialStateProps {
  initialTab?: SettingsTabId;
  mapType: MapType;
  currentSettings?: CurrentSettings;
  currentPreferences?: SettingsPreferences;
  currentHexBounds?: HexBounds;
  currentBackgroundImage?: CurrentBackgroundImage;
  currentDistanceSettings?: CurrentDistanceSettings;
  currentObjectSetId?: string | null;
  /** Stored `mapData.lod` (top-level MapData field, not part of settings). */
  currentLod?: LadderConfig | null;
  currentWeather?: Partial<SettingsWeather>;
}

/** Map-level weather fields edited in the Weather tab */
export interface SettingsWeather {
  /** '' = no map-level zone (sub-hex levels then inherit the parent hex) */
  weatherZoneId: string;
  /**
   * The level's own "Animate weather" value; null = none stored. A root map
   * reads null as on; a sub-hex level reads it as "same as the parent hex".
   */
  weatherAnimate: boolean | null;
}

/**
 * The map's weather fields to save from the Weather tab: absent keys are
 * removed from the map. A root map stores animation only when it is off (on
 * is the default); a sub-hex level stores on and off explicitly so it can
 * override its parent either way, and stores nothing to inherit.
 */
export function buildWeatherSave(weather: SettingsWeather, isInSubHex: boolean): { weatherZoneId?: string; weatherAnimate?: boolean } {
  const animate = isInSubHex
    ? weather.weatherAnimate
    : (weather.weatherAnimate === false ? false : null);
  return {
    ...(weather.weatherZoneId !== '' ? { weatherZoneId: weather.weatherZoneId } : {}),
    ...(animate != null ? { weatherAnimate: animate } : {}),
  };
}

// ===========================================
// Action Types
// ===========================================

/** Action type string literals */
const Actions = {
  INITIALIZE: 'INITIALIZE',
  SET_TAB: 'SET_TAB',
  TOGGLE_USE_GLOBAL: 'TOGGLE_USE_GLOBAL',
  SET_OVERRIDE: 'SET_OVERRIDE',
  SET_LINE_WIDTH: 'SET_LINE_WIDTH',
  TOGGLE_PREFERENCE: 'TOGGLE_PREFERENCE',
  SET_DISTANCE_SETTING: 'SET_DISTANCE_SETTING',
  SET_HEX_BOUNDS: 'SET_HEX_BOUNDS',
  SET_HEX_BOUND_AXIS: 'SET_HEX_BOUND_AXIS',
  SET_COORDINATE_MODE: 'SET_COORDINATE_MODE',
  SET_IMAGE_SEARCH_RESULTS: 'SET_IMAGE_SEARCH_RESULTS',
  SET_IMAGE_DISPLAY_NAME: 'SET_IMAGE_DISPLAY_NAME',
  IMAGE_SELECTED: 'IMAGE_SELECTED',
  CLEAR_IMAGE: 'CLEAR_IMAGE',
  SET_DENSITY: 'SET_DENSITY',
  SET_CUSTOM_COLUMNS: 'SET_CUSTOM_COLUMNS',
  SET_SIZING_MODE: 'SET_SIZING_MODE',
  SET_MEASUREMENT_METHOD: 'SET_MEASUREMENT_METHOD',
  SET_MEASUREMENT_SIZE: 'SET_MEASUREMENT_SIZE',
  SET_FINE_TUNE: 'SET_FINE_TUNE',
  RESET_FINE_TUNE: 'RESET_FINE_TUNE',
  TOGGLE_BOUNDS_LOCK: 'TOGGLE_BOUNDS_LOCK',
  SET_IMAGE_OPACITY: 'SET_IMAGE_OPACITY',
  SET_IMAGE_OFFSET_X: 'SET_IMAGE_OFFSET_X',
  SET_IMAGE_OFFSET_Y: 'SET_IMAGE_OFFSET_Y',
  SET_IMAGE_GRID_SIZE: 'SET_IMAGE_GRID_SIZE',
  SET_ACTIVE_COLOR_PICKER: 'SET_ACTIVE_COLOR_PICKER',
  SHOW_RESIZE_CONFIRM: 'SHOW_RESIZE_CONFIRM',
  CANCEL_RESIZE: 'CANCEL_RESIZE',
  SET_FOG_IMAGE_DISPLAY_NAME: 'SET_FOG_IMAGE_DISPLAY_NAME',
  SET_FOG_IMAGE_SEARCH_RESULTS: 'SET_FOG_IMAGE_SEARCH_RESULTS',
  FOG_IMAGE_SELECTED: 'FOG_IMAGE_SELECTED',
  CLEAR_FOG_IMAGE: 'CLEAR_FOG_IMAGE',
  SET_OBJECT_SET_ID: 'SET_OBJECT_SET_ID',
  SET_BOUNDS_SHAPE: 'SET_BOUNDS_SHAPE',
  SET_PARENT_BACKDROP: 'SET_PARENT_BACKDROP',
  SET_LADDER_CONFIG: 'SET_LADDER_CONFIG',
  SET_LADDER_ENABLED: 'SET_LADDER_ENABLED',
  SET_WEATHER: 'SET_WEATHER'
} as const;

/** Action type union */

// ===========================================
// Action Interfaces
// ===========================================

interface InitializeAction {
  type: typeof Actions.INITIALIZE;
  payload: { props: BuildInitialStateProps; globalSettings: PluginSettings };
}

interface SetTabAction {
  type: typeof Actions.SET_TAB;
  payload: SettingsTabId;
}

interface ToggleUseGlobalAction {
  type: typeof Actions.TOGGLE_USE_GLOBAL;
}

interface SetOverrideAction {
  type: typeof Actions.SET_OVERRIDE;
  payload: { key: keyof SettingsOverrides; value: SettingsOverrides[keyof SettingsOverrides] };
}

interface SetLineWidthAction {
  type: typeof Actions.SET_LINE_WIDTH;
  payload: string | number;
}

interface TogglePreferenceAction {
  type: typeof Actions.TOGGLE_PREFERENCE;
  payload: PreferenceKey;
}

interface SetDistanceSettingAction {
  type: typeof Actions.SET_DISTANCE_SETTING;
  payload: Partial<DistanceSettings>;
}

interface SetHexBoundsAction {
  type: typeof Actions.SET_HEX_BOUNDS;
  payload: HexBounds;
}

/** Set one rectangular bound axis against the CURRENT bounds (keeps handlers state-free) */
interface SetHexBoundAxisAction {
  type: typeof Actions.SET_HEX_BOUND_AXIS;
  payload: { axis: 'maxCol' | 'maxRow'; value: number };
}

interface SetCoordinateModeAction {
  type: typeof Actions.SET_COORDINATE_MODE;
  payload: CoordinateDisplayMode;
}

interface SetImageSearchResultsAction {
  type: typeof Actions.SET_IMAGE_SEARCH_RESULTS;
  payload: ImageSearchResult[];
}

interface SetImageDisplayNameAction {
  type: typeof Actions.SET_IMAGE_DISPLAY_NAME;
  payload: string;
}

interface ImageSelectedAction {
  type: typeof Actions.IMAGE_SELECTED;
  payload: { path: string; displayName: string; dimensions: ImageDimensions; bounds: HexBounds | null };
}

interface ClearImageAction {
  type: typeof Actions.CLEAR_IMAGE;
}

interface SetDensityAction {
  type: typeof Actions.SET_DENSITY;
  payload: { density: GridDensityKey; orientation: HexOrientation };
}

interface SetCustomColumnsAction {
  type: typeof Actions.SET_CUSTOM_COLUMNS;
  payload: { columns: string | number; orientation: HexOrientation };
}

interface SetSizingModeAction {
  type: typeof Actions.SET_SIZING_MODE;
  payload: SizingMode;
}

interface SetMeasurementMethodAction {
  type: typeof Actions.SET_MEASUREMENT_METHOD;
  payload: { method: MeasurementMethod; orientation: HexOrientation };
}

interface SetMeasurementSizeAction {
  type: typeof Actions.SET_MEASUREMENT_SIZE;
  payload: { size: string | number; orientation: HexOrientation };
}

interface SetFineTuneAction {
  type: typeof Actions.SET_FINE_TUNE;
  payload: { adjustedHexSize: number; orientation: HexOrientation };
}

interface ResetFineTuneAction {
  type: typeof Actions.RESET_FINE_TUNE;
  payload: { orientation: HexOrientation };
}

interface ToggleBoundsLockAction {
  type: typeof Actions.TOGGLE_BOUNDS_LOCK;
}

interface SetImageOpacityAction {
  type: typeof Actions.SET_IMAGE_OPACITY;
  payload: number;
}

interface SetImageOffsetXAction {
  type: typeof Actions.SET_IMAGE_OFFSET_X;
  payload: number;
}

interface SetImageOffsetYAction {
  type: typeof Actions.SET_IMAGE_OFFSET_Y;
  payload: number;
}

interface SetImageGridSizeAction {
  type: typeof Actions.SET_IMAGE_GRID_SIZE;
  payload: number;
}

interface SetActiveColorPickerAction {
  type: typeof Actions.SET_ACTIVE_COLOR_PICKER;
  payload: ColorPickerId;
}

interface ShowResizeConfirmAction {
  type: typeof Actions.SHOW_RESIZE_CONFIRM;
  payload: { pendingBoundsChange: PendingBoundsChange; orphanInfo: OrphanInfo };
}

interface CancelResizeAction {
  type: typeof Actions.CANCEL_RESIZE;
}

interface SetFogImageDisplayNameAction {
  type: typeof Actions.SET_FOG_IMAGE_DISPLAY_NAME;
  payload: string;
}

interface SetFogImageSearchResultsAction {
  type: typeof Actions.SET_FOG_IMAGE_SEARCH_RESULTS;
  payload: ImageSearchResult[];
}

interface FogImageSelectedAction {
  type: typeof Actions.FOG_IMAGE_SELECTED;
  payload: { path: string; displayName: string };
}

interface ClearFogImageAction {
  type: typeof Actions.CLEAR_FOG_IMAGE;
}

interface SetObjectSetIdAction {
  type: typeof Actions.SET_OBJECT_SET_ID;
  payload: string | null;
}

interface SetBoundsShapeAction {
  type: typeof Actions.SET_BOUNDS_SHAPE;
  payload: BoundsShape;
}

interface SetParentBackdropAction {
  type: typeof Actions.SET_PARENT_BACKDROP;
  payload: boolean | undefined;
}

interface SetLadderConfigAction {
  type: typeof Actions.SET_LADDER_CONFIG;
  /** Fields to change; merged over the current lod, or over LADDER_DEFAULTS when there is none. */
  payload: Partial<Pick<LadderConfig, 'm' | 'minCellPx' | 'maxLevel'>>;
}

interface SetLadderEnabledAction {
  type: typeof Actions.SET_LADDER_ENABLED;
  /** Opt the map in or out of the detail ladder; enabling with no config seeds LADDER_DEFAULTS. */
  payload: boolean;
}

interface SetWeatherAction {
  type: typeof Actions.SET_WEATHER;
  payload: Partial<SettingsWeather>;
}

/** Discriminated union of all actions */
type SettingsAction =
  | InitializeAction
  | SetTabAction
  | ToggleUseGlobalAction
  | SetOverrideAction
  | SetLineWidthAction
  | TogglePreferenceAction
  | SetDistanceSettingAction
  | SetHexBoundsAction
  | SetHexBoundAxisAction
  | SetCoordinateModeAction
  | SetImageSearchResultsAction
  | SetImageDisplayNameAction
  | ImageSelectedAction
  | ClearImageAction
  | SetDensityAction
  | SetCustomColumnsAction
  | SetSizingModeAction
  | SetMeasurementMethodAction
  | SetMeasurementSizeAction
  | SetFineTuneAction
  | ResetFineTuneAction
  | ToggleBoundsLockAction
  | SetImageOpacityAction
  | SetImageOffsetXAction
  | SetImageOffsetYAction
  | SetImageGridSizeAction
  | SetActiveColorPickerAction
  | ShowResizeConfirmAction
  | CancelResizeAction
  | SetFogImageDisplayNameAction
  | SetFogImageSearchResultsAction
  | FogImageSelectedAction
  | ClearFogImageAction
  | SetObjectSetIdAction
  | SetBoundsShapeAction
  | SetParentBackdropAction
  | SetLadderConfigAction
  | SetLadderEnabledAction
  | SetWeatherAction;

// ===========================================
// Constants
// ===========================================

const GRID_DENSITY_PRESETS: Record<Exclude<GridDensityKey, 'custom'>, GridDensityPreset> = {
  sparse: { columns: 12, label: 'Sparse (about 12 columns)', description: 'Largest hexes' },
  medium: { columns: 24, label: 'Medium (about 24 columns)', description: 'Medium hexes' },
  dense:  { columns: 48, label: 'Dense (about 48 columns)', description: 'Smallest hexes' }
};

// ===========================================
// Pure Helper Functions
// ===========================================

/**
 * Radial bounds for a given max ring: a ring-N hex spans a (2N+1)-hex square
 */
function deriveBoundsFromRing(maxRing: number): HexBounds {
  const span = 2 * maxRing + 1;
  return { maxCol: span, maxRow: span, maxRing };
}

function getOrphanedContentInfo(
  newBounds: HexBounds,
  mapType: MapType,
  currentCells: Cell[] | null | undefined,
  currentObjects: MapObject[] | null | undefined,
  orientation: HexOrientation,
  levelOrphans: number = 0
): OrphanInfo {
  if (mapType !== 'hex') return { cells: 0, objects: 0 };

  // Same predicate usePanelState's delete path uses, so the count matches the deletion
  const isOutOfBounds = (q: number, r: number): boolean =>
    !isAxialInHexBounds(q, r, newBounds, orientation);

  // Rung (>= 1) cells that would be removed are counted by the caller (they need
  // the map's ladder) and folded into the painted-cell total.
  let orphanedCells = levelOrphans;
  let orphanedObjects = 0;

  if (currentCells && currentCells.length > 0) {
    currentCells.forEach(cell => {
      if (isHexCell(cell)) {
        if (isOutOfBounds(cell.q, cell.r)) {
          orphanedCells++;
        }
      }
    });
  }

  if (currentObjects && currentObjects.length > 0) {
    currentObjects.forEach(obj => {
      // Homed (rung) objects carry rung coordinates; their orphans arrive via
      // levelOrphans (countLevelOrphansForBounds), never through this root test.
      if ((obj.homeLevel ?? 0) > 0) return;
      if (isOutOfBounds(obj.position.x, obj.position.y)) {
        orphanedObjects++;
      }
    });
  }

  return { cells: orphanedCells, objects: orphanedObjects };
}

/** Column count for a density preset ('custom' uses the user's column count). */
function columnsForDensity(gridDensity: GridDensityKey, customColumns: number): number {
  return gridDensity === 'custom'
    ? customColumns
    : GRID_DENSITY_PRESETS[gridDensity]?.columns ?? 24;
}

/**
 * Calculate new bounds based on sizing mode and settings
 */
function calculateBoundsFromSettings(
  imageDimensions: ImageDimensions | null,
  sizingMode: SizingMode,
  gridDensity: GridDensityKey,
  customColumns: number,
  measurementSize: number,
  measurementMethod: MeasurementMethod,
  orientation: HexOrientation
): HexBounds | null {
  if (!imageDimensions) return null;
  
  if (sizingMode === 'density') {
    const calc = calculateGridFromColumns(imageDimensions.width, imageDimensions.height, columnsForDensity(gridDensity, customColumns), orientation);
    return { maxCol: calc.columns, maxRow: calc.rows };
  } else {
    const calc = calculateGridFromMeasurement(imageDimensions.width, imageDimensions.height, measurementSize, measurementMethod, orientation);
    return { maxCol: calc.columns, maxRow: calc.rows };
  }
}

/**
 * Build initial state from props and global settings
 */
function buildInitialState(props: BuildInitialStateProps, globalSettings: PluginSettings): SettingsModalState {
  const {
    initialTab,
    mapType,
    currentSettings,
    currentPreferences,
    currentHexBounds,
    currentBackgroundImage,
    currentDistanceSettings
  } = props;
  
  const o = (currentSettings?.overrides ?? {}) as Partial<PluginSettings>;
  // One merge (fallback defaults < global < this map's stored overrides). The
  // overrides are seeded even while useGlobalSettings is on, so unticking it
  // starts from the map's previous values.
  const seed = mergeSettingsOverrides(globalSettings, o);
  const distance = getEffectiveDistanceSettings(mapType, globalSettings, currentDistanceSettings);

  return {
    activeTab: initialTab ?? 'appearance',

    useGlobalSettings: currentSettings?.useGlobalSettings ?? true,
    overrides: {
      gridLineColor: seed.gridLineColor,
      gridLineWidth: seed.gridLineWidth,
      backgroundColor: seed.backgroundColor,
      borderColor: seed.borderColor,
      coordinateKeyColor: seed.coordinateKeyColor,
      coordinateTextColor: seed.coordinateTextColor,
      coordinateTextShadow: seed.coordinateTextShadow,
      canvasHeight: seed.canvasHeight,
      canvasHeightMobile: seed.canvasHeightMobile,
      pictureFrameHeight: seed.pictureFrameHeight,
      pictureFrameHeightMobile: seed.pictureFrameHeightMobile,
      // No numeric fallback: undefined means the frame spans the note column
      pictureFrameWidth: seed.pictureFrameWidth,
      pictureFrameWidthMobile: seed.pictureFrameWidthMobile,
      fogOfWarColor: seed.fogOfWarColor,
      fogOfWarOpacity: seed.fogOfWarOpacity,
      fogOfWarImage: seed.fogOfWarImage ?? null,
      fogOfWarBlurEnabled: seed.fogOfWarBlurEnabled,
      fogOfWarBlurFactor: seed.fogOfWarBlurFactor,
      alwaysShowControls: seed.alwaysShowControls
    },
    
    preferences: {
      rememberPanZoom: currentPreferences?.rememberPanZoom ?? true,
      rememberSidebarState: currentPreferences?.rememberSidebarState ?? true,
      rememberExpandedState: currentPreferences?.rememberExpandedState ?? false
    },
    
    distanceSettings: {
      useGlobalDistance: currentDistanceSettings?.useGlobalDistance ?? true,
      distancePerCell: distance.distancePerCell,
      distanceUnit: distance.distanceUnit,
      gridDiagonalRule: distance.gridDiagonalRule,
      displayFormat: distance.displayFormat
    },
    
    boundsShape: currentHexBounds?.maxRing !== undefined ? 'radial' : 'rectangular',
    hexBounds: {
      maxCol: currentHexBounds?.maxCol ?? 26,
      maxRow: currentHexBounds?.maxRow ?? 20,
      ...(currentHexBounds?.maxRing !== undefined ? { maxRing: currentHexBounds.maxRing } : {})
    },
    
    coordinateDisplayMode: (currentSettings?.coordinateDisplayMode ?? 'rectangular') as CoordinateDisplayMode,

    showParentBackdrop: currentSettings?.showParentBackdrop,
    weather: {
      weatherZoneId: props.currentWeather?.weatherZoneId ?? '',
      weatherAnimate: props.currentWeather?.weatherAnimate ?? null
    },

    ladderEnabled: props.currentLod != null,
    lod: props.currentLod ?? null,

    backgroundImagePath: currentBackgroundImage?.path ?? null,
    backgroundImageDisplayName: currentBackgroundImage?.path != null && currentBackgroundImage.path !== ''
      ? getDisplayNameFromPath(currentBackgroundImage.path)
      : '',
    imageDimensions: null,
    imageSearchResults: [],
    
    fogImageDisplayName: o.fogOfWarImage != null && o.fogOfWarImage !== ''
      ? getDisplayNameFromPath(o.fogOfWarImage)
      : '',
    fogImageSearchResults: [],
    
    gridDensity: currentBackgroundImage?.gridDensity ?? 'medium',
    customColumns: currentBackgroundImage?.customColumns ?? 24,
    boundsLocked: currentBackgroundImage?.path != null && currentBackgroundImage.path !== '' ? (currentBackgroundImage.lockBounds ?? true) : false,
    
    imageOpacity: currentBackgroundImage?.opacity ?? 1,
    imageOffsetX: currentBackgroundImage?.offsetX ?? 0,
    imageOffsetY: currentBackgroundImage?.offsetY ?? 0,
    imageGridSize: currentBackgroundImage?.imageGridSize ?? 32,
    
    sizingMode: currentBackgroundImage?.sizingMode ?? 'density',
    measurementMethod: currentBackgroundImage?.measurementMethod ?? MEASUREMENT_CORNER,
    measurementSize: currentBackgroundImage?.measurementSize ?? 86,
    fineTuneOffset: currentBackgroundImage?.fineTuneOffset ?? 0,
    
    activeColorPicker: null,

    showResizeConfirm: false,
    pendingBoundsChange: null,
    orphanInfo: { cells: 0, objects: 0 },

    objectSetId: props.currentObjectSetId ?? null
  };
}

// ===========================================
// Helpers
// ===========================================

/**
 * Replacement bounds that keep boundsShape and hexBounds.maxRing consistent:
 * while the shape is radial, the current maxRing is carried over so the
 * modal never shows radial controls over rectangular bounds (and saves the
 * shape the user picked).
 */
function keepBoundsShape(state: SettingsModalState, bounds: HexBounds): HexBounds {
  if (state.boundsShape !== 'radial' || bounds.maxRing !== undefined) return bounds;
  const maxRing = state.hexBounds.maxRing;
  return maxRing !== undefined ? { ...bounds, maxRing } : bounds;
}

/** Apply grid bounds from a calculation result, mutating newState.hexBounds in place. */
function applyBoundsCalc(newState: SettingsModalState, calc: GridCalculation): SettingsModalState {
  newState.hexBounds = keepBoundsShape(newState, { maxCol: calc.columns, maxRow: calc.rows });
  return newState;
}

/** Recalculate bounds using column-based sizing if image is loaded and bounds are locked. */
function recalcFromColumns(
  state: SettingsModalState,
  newState: SettingsModalState,
  columns: number,
  orientation: HexOrientation
): SettingsModalState {
  if (!state.imageDimensions || !state.boundsLocked) return newState;
  return applyBoundsCalc(newState, calculateGridFromColumns(
    state.imageDimensions.width, state.imageDimensions.height, columns, orientation
  ));
}

/** Recalculate bounds using measurement-based sizing if image is loaded and bounds are locked. */
function recalcFromMeasurement(
  state: SettingsModalState,
  newState: SettingsModalState,
  size: number,
  method: MeasurementMethod,
  orientation: HexOrientation
): SettingsModalState {
  if (!state.imageDimensions || !state.boundsLocked) return newState;
  return applyBoundsCalc(newState, calculateGridFromMeasurement(
    state.imageDimensions.width, state.imageDimensions.height, size, method, orientation
  ));
}

// ===========================================
// Image Selection Helpers
// ===========================================

/** Apply background image selection — updates path, display name, dimensions, and optionally bounds. */
function applyImageSelected(
  state: SettingsModalState,
  payload: { path: string; displayName: string; dimensions: ImageDimensions; bounds?: HexBounds | null }
): SettingsModalState {
  const { path, displayName, dimensions, bounds } = payload;
  return {
    ...state,
    backgroundImagePath: path,
    backgroundImageDisplayName: displayName,
    imageDimensions: dimensions,
    imageSearchResults: [],
    ...(bounds ? { hexBounds: keepBoundsShape(state, bounds), boundsLocked: true } : {})
  };
}

/** Clear background image and reset related state. */
function applyClearImage(state: SettingsModalState): SettingsModalState {
  return {
    ...state,
    backgroundImagePath: null,
    backgroundImageDisplayName: '',
    imageDimensions: null,
    boundsLocked: false,
    imageSearchResults: []
  };
}

/** Apply fog image selection — updates display name and fog override. */
function applyFogImageSelected(
  state: SettingsModalState,
  payload: { path: string; displayName: string }
): SettingsModalState {
  return {
    ...state,
    fogImageDisplayName: payload.displayName,
    fogImageSearchResults: [],
    overrides: { ...state.overrides, fogOfWarImage: payload.path }
  };
}

/** Clear fog image and reset related state. */
function applyClearFogImage(state: SettingsModalState): SettingsModalState {
  return {
    ...state,
    fogImageDisplayName: '',
    fogImageSearchResults: [],
    overrides: { ...state.overrides, fogOfWarImage: null }
  };
}

// ===========================================
// Reducer
// ===========================================

function settingsReducer(state: SettingsModalState, action: SettingsAction): SettingsModalState {
  switch (action.type) {
    
    case Actions.INITIALIZE:
      return buildInitialState(action.payload.props, action.payload.globalSettings);
    
    case Actions.SET_TAB:
      return { ...state, activeTab: action.payload };
    
    case Actions.TOGGLE_USE_GLOBAL:
      return { ...state, useGlobalSettings: !state.useGlobalSettings };
    
    case Actions.SET_OVERRIDE:
      return {
        ...state,
        overrides: { ...state.overrides, [action.payload.key]: action.payload.value }
      };
    
    case Actions.SET_LINE_WIDTH: {
      const numValue = parseInt(String(action.payload), 10);
      if (isNaN(numValue) || numValue < 1 || numValue > 5) return state;
      return {
        ...state,
        overrides: { ...state.overrides, gridLineWidth: numValue }
      };
    }
    
    case Actions.TOGGLE_PREFERENCE:
      return {
        ...state,
        preferences: {
          ...state.preferences,
          [action.payload]: !state.preferences[action.payload]
        }
      };
    
    case Actions.SET_DISTANCE_SETTING:
      return {
        ...state,
        distanceSettings: { ...state.distanceSettings, ...action.payload }
      };
    
    case Actions.SET_HEX_BOUNDS: {
      const newBounds = action.payload;
      // When radial, auto-compute maxCol/maxRow from maxRing
      if (state.boundsShape === 'radial' && newBounds.maxRing !== undefined) {
        return { ...state, hexBounds: { ...newBounds, ...deriveBoundsFromRing(newBounds.maxRing) } };
      }
      return { ...state, hexBounds: newBounds };
    }

    case Actions.SET_HEX_BOUND_AXIS: {
      const { axis, value } = action.payload;
      // Same semantics as SET_HEX_BOUNDS with { ...state.hexBounds, [axis]: value }
      return settingsReducer(state, { type: Actions.SET_HEX_BOUNDS, payload: { ...state.hexBounds, [axis]: value } });
    }
    
    case Actions.SET_COORDINATE_MODE:
      return { ...state, coordinateDisplayMode: action.payload };

    case Actions.SET_PARENT_BACKDROP:
      return { ...state, showParentBackdrop: action.payload };

    case Actions.SET_LADDER_CONFIG:
      return { ...state, lod: { ...(state.lod ?? LADDER_DEFAULTS), ...action.payload } };

    case Actions.SET_LADDER_ENABLED:
      // Disabling keeps the pending config, so toggling back restores the edits.
      if (!action.payload) return { ...state, ladderEnabled: false };
      return {
        ...state,
        ladderEnabled: true,
        lod: state.lod ?? { m: LADDER_DEFAULTS.m, minCellPx: LADDER_DEFAULTS.minCellPx, maxLevel: LADDER_DEFAULTS.maxLevel }
      };

    case Actions.SET_WEATHER:
      return { ...state, weather: { ...state.weather, ...action.payload } };

    case Actions.SET_IMAGE_SEARCH_RESULTS:
      return { ...state, imageSearchResults: action.payload };

    case Actions.SET_IMAGE_DISPLAY_NAME:
      return { ...state, backgroundImageDisplayName: action.payload };

    case Actions.IMAGE_SELECTED:
      return applyImageSelected(state, action.payload);

    case Actions.CLEAR_IMAGE:
      return applyClearImage(state);
    
    case Actions.SET_DENSITY: {
      const { density, orientation } = action.payload;
      return recalcFromColumns(state, { ...state, gridDensity: density }, columnsForDensity(density, state.customColumns), orientation);
    }

    case Actions.SET_CUSTOM_COLUMNS: {
      const { columns, orientation } = action.payload;
      const numValue = parseInt(String(columns), 10);
      if (isNaN(numValue) || numValue <= 0) return state;
      const newState: SettingsModalState = { ...state, customColumns: numValue };
      if (state.gridDensity === 'custom') {
        return recalcFromColumns(state, newState, numValue, orientation);
      }
      return newState;
    }
    
    case Actions.SET_SIZING_MODE:
      return { ...state, sizingMode: action.payload };
    
    case Actions.SET_MEASUREMENT_METHOD: {
      const { method, orientation } = action.payload;
      const newState: SettingsModalState = { ...state, measurementMethod: method };
      return state.sizingMode === 'measurement'
        ? recalcFromMeasurement(state, newState, state.measurementSize, method, orientation)
        : newState;
    }

    case Actions.SET_MEASUREMENT_SIZE: {
      const { size, orientation } = action.payload;
      const numValue = parseFloat(String(size));
      if (isNaN(numValue) || !validateMeasurementSize(numValue).valid) return state;
      const newState: SettingsModalState = { ...state, measurementSize: numValue };
      return state.sizingMode === 'measurement'
        ? recalcFromMeasurement(state, newState, numValue, state.measurementMethod, orientation)
        : newState;
    }
    
    case Actions.SET_FINE_TUNE: {
      const { adjustedHexSize, orientation } = action.payload;
      if (!state.imageDimensions || !state.boundsLocked || state.sizingMode !== 'measurement') {
        return state;
      }
      
      const baseHexSize = measurementToHexSize(state.measurementSize, state.measurementMethod, orientation);
      const offset = adjustedHexSize - baseHexSize;
      
      const calc = calculateGridFromHexSize(state.imageDimensions.width, state.imageDimensions.height, adjustedHexSize, orientation);
      
      return {
        ...state,
        fineTuneOffset: offset,
        hexBounds: keepBoundsShape(state, { maxCol: calc.columns, maxRow: calc.rows })
      };
    }
    
    case Actions.RESET_FINE_TUNE: {
      const { orientation } = action.payload;
      const newState: SettingsModalState = { ...state, fineTuneOffset: 0 };
      return state.sizingMode === 'measurement'
        ? recalcFromMeasurement(state, newState, state.measurementSize, state.measurementMethod, orientation)
        : newState;
    }
    
    case Actions.TOGGLE_BOUNDS_LOCK:
      return { ...state, boundsLocked: !state.boundsLocked };
    
    case Actions.SET_IMAGE_OPACITY:
    case Actions.SET_IMAGE_OFFSET_X:
    case Actions.SET_IMAGE_OFFSET_Y:
    case Actions.SET_IMAGE_GRID_SIZE: {
      const IMAGE_PROP_FIELD: Record<string, string> = {
        [Actions.SET_IMAGE_OPACITY]: 'imageOpacity',
        [Actions.SET_IMAGE_OFFSET_X]: 'imageOffsetX',
        [Actions.SET_IMAGE_OFFSET_Y]: 'imageOffsetY',
        [Actions.SET_IMAGE_GRID_SIZE]: 'imageGridSize',
      };
      return { ...state, [IMAGE_PROP_FIELD[action.type]]: action.payload };
    }

    case Actions.SET_ACTIVE_COLOR_PICKER:
      return { ...state, activeColorPicker: action.payload };
    
    case Actions.SHOW_RESIZE_CONFIRM:
      return {
        ...state,
        showResizeConfirm: true,
        pendingBoundsChange: action.payload.pendingBoundsChange,
        orphanInfo: action.payload.orphanInfo
      };
    
    case Actions.CANCEL_RESIZE:
      return {
        ...state,
        showResizeConfirm: false,
        pendingBoundsChange: null
      };
    
    // Fog of War image picker actions
    case Actions.SET_FOG_IMAGE_DISPLAY_NAME:
      return { ...state, fogImageDisplayName: action.payload };

    case Actions.SET_FOG_IMAGE_SEARCH_RESULTS:
      return { ...state, fogImageSearchResults: action.payload };

    case Actions.FOG_IMAGE_SELECTED:
      return applyFogImageSelected(state, action.payload);

    case Actions.CLEAR_FOG_IMAGE:
      return applyClearFogImage(state);
    
    case Actions.SET_OBJECT_SET_ID:
      return { ...state, objectSetId: action.payload };

    case Actions.SET_BOUNDS_SHAPE: {
      const shape = action.payload;
      if (shape === 'radial') {
        // Derive maxRing from current rectangular bounds
        const maxRing = state.hexBounds.maxRing ?? Math.floor(Math.min(state.hexBounds.maxCol, state.hexBounds.maxRow) / 2);
        return {
          ...state,
          boundsShape: 'radial',
          hexBounds: deriveBoundsFromRing(maxRing),
          coordinateDisplayMode: 'radial'
        };
      } else {
        // Remove maxRing, keep maxCol/maxRow
        const { maxRing, ...rectBounds } = state.hexBounds;
        void maxRing; // dropped from the copy
        return {
          ...state,
          boundsShape: 'rectangular',
          hexBounds: rectBounds,
          coordinateDisplayMode: 'rectangular'
        };
      }
    }

    default: {
      // Compile-time exhaustiveness guard without binding an unused variable.
      action satisfies never;
      return state;
    }
  }
}

// ===========================================
// Exports
// ===========================================

export { Actions, GRID_DENSITY_PRESETS, settingsReducer, buildInitialState, calculateBoundsFromSettings, columnsForDensity, getOrphanedContentInfo, deriveBoundsFromRing };