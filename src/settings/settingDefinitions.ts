import type { Setting, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { Notice, Platform, Scope } from 'obsidian';
import type { WindroseFeature } from '#types/settings/settings.types';
import type { DungeonStyleName, DungeonStyleColors } from '#types/core/map.types';
import type { InstalledPack } from '#types/content-packs/contentPack.types';
import { THEME, DEFAULTS } from '../core/dmtConstants';
import { MIN_CANVAS_HEIGHT, MIN_PICTURE_FRAME_HEIGHT, heightSettingError, frameWidthSettingError, resolveFrameWidth } from '../core/settingsAccessor';
import { FEATURE_DEFINITIONS, isFeatureEnabled } from '../core/featureFlags';
import { ContentPackBrowserModal } from '../content-packs/ContentPackBrowserModal';
import { getInstalledPacks } from '../content-packs/installedPacksService';
import { fogPackImagePath } from '../content-packs/contentPackConstants';
import { getPackUnitOptions } from '../travel/travelPackOperations';
import { getWadjetApi, listInterpreters } from '../weather/wadjetBridge';
import { TRAVEL_FACET, WINDROSE_TRAVEL_INTERPRETER_ID } from '../weather/travelInterpreter';
import { DUNGEON_STYLE_NAMES, DUNGEON_STYLE_COLOR_DEFAULTS } from '../generation/dungeonStyleColors';
import { buildColorPaletteSections, buildTravelPackSections, buildTilesetSections, infoItem } from './settingDefinitionLists';
import { buildObjectTypesSections, objectsPageDisplayValue } from './settingDefinitionObjects';
import type { SettingsTabThis } from './tabs/settingsTabContext';

// settingDefinitions.ts
// Declarative Settings API (Obsidian 1.13+) definition arrays and control
// value plumbing for WindroseMDSettingsTab: stock-control sections, dungeon
// style pickers, keyboard shortcuts, and the import banner. List sections
// live in settingDefinitionLists.ts / settingDefinitionObjects.ts.

const SETTING_DEFAULTS = {
  DEFAULT_GRID_LINE_COLOR: THEME.grid.lines,
  DEFAULT_BACKGROUND_COLOR: THEME.grid.background,
  DEFAULT_BORDER_COLOR: THEME.cells.border,
  DEFAULT_COORDINATE_KEY_COLOR: THEME.coordinateKey.color,
  DEFAULT_COORDINATE_TEXT_COLOR: THEME.coordinateText.color,
  DEFAULT_COORDINATE_TEXT_SHADOW: THEME.coordinateText.shadow,
};

// Keys read/written 1:1 against plugin.settings. Anything not listed here
// (and not a virtual or features.* key) is ignored by the accessors so a
// stray key can never scribble on arbitrary settings fields.
type DirectSettingKey =
  | 'hexOrientation'
  | 'coordinateKeyMode'
  | 'coordinateTextColor'
  | 'coordinateTextShadow'
  | 'gridLineColor'
  | 'gridLineWidth'
  | 'backgroundColor'
  | 'borderColor'
  | 'coordinateKeyColor'
  | 'fogOfWarBlurEnabled'
  | 'expandedByDefault'
  | 'alwaysShowControls'
  | 'canvasHeight'
  | 'canvasHeightMobile'
  | 'pictureFrameHeight'
  | 'pictureFrameHeightMobile'
  | 'pictureFrameWidth'
  | 'pictureFrameWidthMobile'
  | 'distancePerCellGrid'
  | 'distanceUnitGrid'
  | 'distancePerCellHex'
  | 'distanceUnitHex'
  | 'gridDiagonalRule'
  | 'distanceDisplayFormat'
  | 'showSubHexBackdrop'
  | 'developerMode'
  | 'autoBackup'
  | 'backupFolder'
  | 'lodLadder'
  | 'weatherTravelInterpreter';

const DIRECT_KEYS = new Set<string>([
  'hexOrientation', 'coordinateKeyMode', 'coordinateTextColor', 'coordinateTextShadow',
  'gridLineColor', 'gridLineWidth', 'backgroundColor', 'borderColor', 'coordinateKeyColor',
  'fogOfWarBlurEnabled', 'expandedByDefault', 'alwaysShowControls',
  'canvasHeight', 'canvasHeightMobile', 'pictureFrameHeight', 'pictureFrameHeightMobile',
  'pictureFrameWidth', 'pictureFrameWidthMobile',
  'distancePerCellGrid', 'distanceUnitGrid', 'distancePerCellHex', 'distanceUnitHex',
  'gridDiagonalRule', 'distanceDisplayFormat', 'showSubHexBackdrop', 'developerMode',
  'autoBackup', 'backupFolder',
  'lodLadder',
  'weatherTravelInterpreter',
] satisfies DirectSettingKey[]);

// Sliders present percentages; settings store fractions. These virtual keys
// carry the conversion so the stored shape stays untouched.
type PercentKey = 'fogOfWarBlurPercent' | 'hoverPreviewScalePercent' | 'hoverPreviewZoomPercent';

function getSettingControlValue(tab: SettingsTabThis, key: string): unknown {
  const settings = tab.plugin.settings;
  if (key.startsWith('features.')) {
    const id = key.slice('features.'.length) as WindroseFeature;
    return settings.features?.[id] ?? true;
  }
  switch (key as PercentKey) {
    case 'fogOfWarBlurPercent':
      return Math.round((settings.fogOfWarBlurFactor || THEME.fogOfWar.blurFactor) * 100);
    case 'hoverPreviewScalePercent':
      return Math.round((settings.hoverPreviewScale != null && settings.hoverPreviewScale !== 0 ? settings.hoverPreviewScale : 1.0) * 100);
    case 'hoverPreviewZoomPercent':
      return Math.round((settings.hoverPreviewZoom != null && settings.hoverPreviewZoom !== 0 ? settings.hoverPreviewZoom : 0.5) * 100);
  }
  if (DIRECT_KEYS.has(key)) {
    return (settings as unknown as Record<string, unknown>)[key];
  }
  return undefined;
}

async function setSettingControlValue(tab: SettingsTabThis, key: string, value: unknown): Promise<void> {
  const settings = tab.plugin.settings;

  if (key.startsWith('features.')) {
    const id = key.slice('features.'.length) as WindroseFeature;
    settings.features = {
      ...settings.features,
      [id]: value === true
    };
    // saveSettings() dispatches windrose-settings-changed itself, so open
    // map views slim down live — same semantics as the imperative path.
    await tab.plugin.saveSettings();
    // Feature-gated groups (Hex, Fog of war, Distance measurement) carry
    // visible() predicates; re-evaluate them in place.
    tab.refreshDomState();
    return;
  }

  switch (key as PercentKey) {
    case 'fogOfWarBlurPercent':
      if (typeof value !== 'number') return;
      settings.fogOfWarBlurFactor = value / 100;
      break;
    case 'hoverPreviewScalePercent':
      if (typeof value !== 'number') return;
      settings.hoverPreviewScale = value / 100;
      break;
    case 'hoverPreviewZoomPercent':
      if (typeof value !== 'number') return;
      settings.hoverPreviewZoom = value / 100;
      break;
    default:
      if (!DIRECT_KEYS.has(key)) return;
      if ((key === 'pictureFrameWidth' || key === 'pictureFrameWidthMobile') && resolveFrameWidth(value) === null) {
        // A cleared width field arrives as 0: store nothing, so the frame spans the note.
        delete (settings as unknown as Record<string, unknown>)[key];
        break;
      }
      (settings as unknown as Record<string, unknown>)[key] = value;
  }

  tab.settingsChanged = true;
  await tab.plugin.saveSettings();
  // The blur-intensity slider's visibility tracks the soft-edges toggle.
  tab.refreshDomState();
}

function colorItem(name: string, desc: string, key: DirectSettingKey, defaultValue: string): SettingGroupItem {
  return {
    name,
    desc,
    control: { type: 'color', key, defaultValue }
  };
}

function buildFeaturesGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Features',
    items: [
      infoItem('Turn off a feature to hide its tools and panels. Nothing on your maps is removed, and content made with a hidden feature stays visible.'),
      ...FEATURE_DEFINITIONS.map((def): SettingGroupItem => ({
        name: def.label,
        desc: def.desc,
        control: {
          type: 'toggle',
          key: `features.${def.id}`,
          defaultValue: true
        }
      })),
      // Not in FEATURE_DEFINITIONS: it is stored as the top-level `lodLadder`
      // key (read by lodFlags), not under `features`. Absent reads as on.
      {
        name: 'Detail levels',
        desc: 'Add detail levels to hex maps: finer hexes that appear as you zoom in. When this is off, the controls for adding detail levels are hidden. Maps that already have detail levels keep working.',
        control: { type: 'toggle', key: 'lodLadder', defaultValue: true }
      }
    ]
  };
}

function buildHexGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Hex maps',
    visible: () => isFeatureEnabled('hexMaps'),
    items: [
      {
        name: 'Hex orientation',
        desc: 'Orientation of the hexes on a new hex map. Flat-top hexes have a flat edge at the top. Pointy-top hexes have a corner at the top.',
        control: {
          type: 'dropdown',
          key: 'hexOrientation',
          options: { flat: 'Flat-top', pointy: 'Pointy-top' },
          defaultValue: DEFAULTS.hexOrientation
        }
      },
      {
        name: 'Coordinate key behavior',
        desc: 'How the C key shows coordinates on a hex map: only while you hold it, or on and off with each press.',
        control: {
          type: 'dropdown',
          key: 'coordinateKeyMode',
          options: { hold: 'Show while held', toggle: 'Press to turn on or off' },
          defaultValue: 'hold'
        }
      },
      colorItem('Coordinate text color', 'Color of the coordinate labels on hex maps.',
        'coordinateTextColor', SETTING_DEFAULTS.DEFAULT_COORDINATE_TEXT_COLOR),
      colorItem('Coordinate text shadow', 'Color of the outline around the coordinate labels, which keeps them readable over the map.',
        'coordinateTextShadow', SETTING_DEFAULTS.DEFAULT_COORDINATE_TEXT_SHADOW)
    ]
  };
}

function buildColorGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Default colors',
    items: [
      infoItem('Defaults for every map in this vault. A map can override them in its own settings.'),
      colorItem('Grid line color', 'Color of the lines between cells and between hexes.',
        'gridLineColor', SETTING_DEFAULTS.DEFAULT_GRID_LINE_COLOR),
      {
        name: 'Grid line width',
        desc: 'Thickness of the grid lines, from 1 to 5 pixels, on grid maps and hex maps.',
        control: { type: 'slider', key: 'gridLineWidth', min: 1, max: 5, step: 1, defaultValue: 1 }
      },
      colorItem('Background color', 'Color behind the map, where nothing is drawn.',
        'backgroundColor', SETTING_DEFAULTS.DEFAULT_BACKGROUND_COLOR),
      colorItem('Border color', 'Color of the border drawn around painted cells.',
        'borderColor', SETTING_DEFAULTS.DEFAULT_BORDER_COLOR),
      colorItem('Coordinate key color', 'Background color for coordinate key indicator',
        'coordinateKeyColor', SETTING_DEFAULTS.DEFAULT_COORDINATE_KEY_COLOR)
    ]
  };
}

const DUNGEON_STYLE_LABELS: Record<DungeonStyleName, string> = {
  classic: 'Classic',
  cavern: 'Cavern',
  fortress: 'Fortress',
  crypt: 'Crypt'
};

const DUNGEON_COLOR_CHANNELS: Array<keyof DungeonStyleColors> = ['floor', 'wall', 'water'];

/**
 * Attach the three per-style generation color pickers (floor, wall, water)
 * plus a reset button to a Setting row.
 */
function addDungeonStyleColorPickers(
  tab: SettingsTabThis,
  setting: Setting,
  style: DungeonStyleName,
  onReset: () => void
): void {
  const defaults = DUNGEON_STYLE_COLOR_DEFAULTS[style];
  // Outlines the swatches: dark wall colors vanish against a dark theme.
  setting.settingEl.addClass('windrose-dungeon-colors');
  for (const channel of DUNGEON_COLOR_CHANNELS) {
    setting.addColorPicker(picker => picker
      .setValue(tab.plugin.settings.dungeonStyleColors?.[style]?.[channel] ?? defaults[channel])
      .onChange(async (value: string) => {
        const overrides = tab.plugin.settings.dungeonStyleColors ?? {};
        overrides[style] = { ...overrides[style], [channel]: value };
        tab.plugin.settings.dungeonStyleColors = overrides;
        tab.settingsChanged = true;
        await tab.plugin.saveSettings();
      }));
  }
  setting.addExtraButton(btn => btn
    .setIcon('rotate-ccw')
    .setTooltip('Reset to default colors')
    .onClick(async () => {
      if (tab.plugin.settings.dungeonStyleColors) {
        delete tab.plugin.settings.dungeonStyleColors[style];
      }
      tab.settingsChanged = true;
      await tab.plugin.saveSettings();
      onReset();
    }));
}

function buildDungeonGenerationGroup(tab: SettingsTabThis): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Dungeon generation',
    visible: () => isFeatureEnabled('dungeonGenerator'),
    items: [
      infoItem('Colors the dungeon generator uses for each style. The three pickers set the floor, wall, and water colors, in that order.'),
      ...DUNGEON_STYLE_NAMES.map((style): SettingGroupItem => ({
        name: DUNGEON_STYLE_LABELS[style],
        desc: 'Floor, wall, and water colors',
        render: (setting) => {
          addDungeonStyleColorPickers(tab, setting, style, () => tab.update());
        }
      }))
    ]
  };
}

function fogPackRow(tab: SettingsTabThis, pack: InstalledPack): SettingGroupItem {
  const imagePath = fogPackImagePath(pack);
  const isActive = tab.plugin.settings.fogOfWarImage === imagePath;
  return {
    name: pack.name + (isActive ? ' (in use)' : ''),
    desc: 'v' + pack.version,
    render: (setting) => {
      if (!isActive) {
        setting.addButton(btn => btn
          .setButtonText('Use this texture')
          .onClick(async () => {
            tab.plugin.settings.fogOfWarImage = imagePath;
            tab.settingsChanged = true;
            await tab.plugin.saveSettings();
            tab.update();
          }));
      }
      setting.addExtraButton(btn => btn
        .setIcon('trash-2')
        .setTooltip('Remove texture')
        .onClick(async () => {
          const packs = tab.plugin.settings.installedContentPacks ?? [];
          tab.plugin.settings.installedContentPacks = packs.filter(p => p.id !== pack.id);
          if (isActive) {
            tab.plugin.settings.fogOfWarImage = null;
          }
          await tab.plugin.saveSettings();
          tab.settingsChanged = true;
          tab.update();
        }));
    }
  };
}

function buildFogGroup(tab: SettingsTabThis): SettingDefinitionItem {
  const fogPacks = getInstalledPacks(tab.plugin).filter(p => p.type === 'fog-pack');
  return {
    type: 'group',
    heading: 'Fog of war',
    visible: () => isFeatureEnabled('fogOfWar'),
    items: [
      infoItem('How fog of war looks on every map. A map can override this in its own settings.'),
      {
        name: 'Soft edges',
        desc: 'Blur the edge of the fog instead of drawing a hard line.',
        control: { type: 'toggle', key: 'fogOfWarBlurEnabled' }
      },
      {
        name: 'Blur width',
        desc: 'Width of the blurred edge, as a percentage of one cell.',
        visible: () => tab.plugin.settings.fogOfWarBlurEnabled,
        control: {
          type: 'slider',
          key: 'fogOfWarBlurPercent',
          // Same range and default as the per-map slider (Map Settings > Appearance).
          min: 5, max: 100, step: 1,
          defaultValue: Math.round(THEME.fogOfWar.blurFactor * 100),
          displayFormat: (value: number) => `${value}%`
        }
      },
      ...(fogPacks.length > 0 ? [{ name: 'Installed fog textures' } satisfies SettingGroupItem] : []),
      ...fogPacks.map(pack => fogPackRow(tab, pack)),
      {
        name: 'Browse fog textures',
        desc: 'Download fog textures that repeat without visible seams from the content library.',
        render: (setting) => {
          setting.addButton(btn => btn
            .setButtonText('Browse')
            .onClick(() => {
              new ContentPackBrowserModal(tab.app, tab.plugin, 'fog-pack', () => {
                tab.settingsChanged = true;
                tab.update();
              }).open();
            }));
        }
      }
    ]
  };
}

function buildBehaviorGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Map size and behavior',
    items: [
      {
        name: 'Start maps expanded',
        desc: 'Open embedded maps at the full width of the pane instead of the width of the note text.',
        control: { type: 'toggle', key: 'expandedByDefault' }
      },
      {
        name: 'Always show map controls',
        desc: 'Keep the zoom, layer, and settings buttons on an embedded map visible. When this is off, they appear when you hover or tap the compass.',
        control: { type: 'toggle', key: 'alwaysShowControls' }
      },
      {
        name: 'Show parent map behind sub-maps',
        desc: 'Draw a still image of the parent map behind each sub-map.',
        control: { type: 'toggle', key: 'showSubHexBackdrop', defaultValue: true }
      },
      {
        name: 'Map height (desktop)',
        desc: 'Height of an embedded map on desktop, in pixels.',
        control: {
          type: 'number', key: 'canvasHeight', placeholder: '600', step: 1,
          validate: (value: number) => heightSettingError(value, MIN_CANVAS_HEIGHT)
        }
      },
      {
        name: 'Map height (mobile)',
        desc: 'Height of an embedded map on phones, tablets, and other touch devices, in pixels.',
        control: {
          type: 'number', key: 'canvasHeightMobile', placeholder: '400', step: 1,
          validate: (value: number) => heightSettingError(value, MIN_CANVAS_HEIGHT)
        }
      },
      {
        name: 'Picture frame height (desktop)',
        desc: 'Height of an embedded map in picture frame mode on desktop, in pixels. Picture frame mode shows a map with every control hidden.',
        control: {
          type: 'number', key: 'pictureFrameHeight', placeholder: '400', step: 1,
          validate: (value: number) => heightSettingError(value, MIN_PICTURE_FRAME_HEIGHT)
        }
      },
      {
        name: 'Picture frame height (mobile)',
        desc: 'Height of an embedded map in picture frame mode on touch devices, in pixels.',
        control: {
          type: 'number', key: 'pictureFrameHeightMobile', placeholder: '300', step: 1,
          validate: (value: number) => heightSettingError(value, MIN_PICTURE_FRAME_HEIGHT)
        }
      },
      {
        name: 'Picture frame width (desktop)',
        desc: 'Width of an embedded map in picture frame mode on desktop, in pixels. Leave blank to use the full width of the note.',
        control: {
          type: 'number', key: 'pictureFrameWidth', placeholder: 'Full width', step: 1,
          validate: frameWidthSettingError
        }
      },
      {
        name: 'Picture frame width (mobile)',
        desc: 'Width of an embedded map in picture frame mode on touch devices, in pixels. Leave blank to use the full width of the note.',
        control: {
          type: 'number', key: 'pictureFrameWidthMobile', placeholder: 'Full width', step: 1,
          validate: frameWidthSettingError
        }
      },
      {
        name: 'Link preview size',
        desc: 'Size of the map preview that appears when you hover a link to a map.',
        control: {
          type: 'slider', key: 'hoverPreviewScalePercent',
          min: 50, max: 200, step: 10, defaultValue: 100,
          displayFormat: (value: number) => `${value}%`
        }
      },
      {
        name: 'Link preview zoom',
        desc: 'How far the map is zoomed in inside that preview.',
        control: {
          type: 'slider', key: 'hoverPreviewZoomPercent',
          min: 10, max: 200, step: 10, defaultValue: 50,
          displayFormat: (value: number) => `${value}%`
        }
      }
    ]
  };
}

const GRID_UNITS: [string, string][] = [['ft', 'Feet'], ['m', 'Meters'], ['mi', 'Miles'], ['km', 'Kilometers'], ['yd', 'Yards']];
const HEX_UNITS: [string, string][] = [['mi', 'Miles'], ['km', 'Kilometers'], ['ft', 'Feet'], ['m', 'Meters'], ['yd', 'Yards']];

function buildUnitOptions(
  tab: SettingsTabThis,
  baseUnits: [string, string][],
  unitKey: 'distanceUnitGrid' | 'distanceUnitHex'
): Record<string, string> {
  const options: Record<string, string> = {};
  for (const [value, label] of baseUnits) {
    options[value] = label;
  }
  // Custom units from enabled travel packs (TM-24)
  const packUnits = getPackUnitOptions(
    tab.plugin.settings.travelPacks,
    baseUnits.map(([value]) => value)
  );
  for (const option of packUnits) {
    options[option.value] = option.label;
  }
  // Keep a unit from a since-disabled pack listed so the dropdown never
  // silently switches the setting
  const current = tab.plugin.settings[unitKey];
  if (current !== '' && !(current in options)) {
    options[current] = `${current} (travel pack turned off)`;
  }
  return options;
}

function buildMeasurementGroup(tab: SettingsTabThis): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Distance measurement',
    visible: () => isFeatureEnabled('measurement'),
    items: [
      {
        name: 'Grid maps: distance per cell',
        desc: 'Distance one cell stands for on a grid map. The default is 5, for the 5 ft squares of D&D.',
        control: {
          type: 'number', key: 'distancePerCellGrid', placeholder: '5', step: 'any',
          validate: (value: number) => (value > 0 ? undefined : 'Enter a distance greater than 0')
        }
      },
      {
        name: 'Grid maps: distance unit',
        desc: 'Unit shown with distances on grid maps.',
        control: { type: 'dropdown', key: 'distanceUnitGrid', options: buildUnitOptions(tab, GRID_UNITS, 'distanceUnitGrid') }
      },
      {
        name: 'Hex maps: distance per hex',
        desc: 'Distance one hex stands for on a hex map. The default is 6, for the 6-mile hexes common on world maps.',
        control: {
          type: 'number', key: 'distancePerCellHex', placeholder: '6', step: 'any',
          validate: (value: number) => (value > 0 ? undefined : 'Enter a distance greater than 0')
        }
      },
      {
        name: 'Hex maps: distance unit',
        desc: 'Unit shown with distances on hex maps.',
        control: { type: 'dropdown', key: 'distanceUnitHex', options: buildUnitOptions(tab, HEX_UNITS, 'distanceUnitHex') }
      },
      {
        name: 'Grid maps: diagonal distance',
        desc: 'How far a diagonal step counts on a grid map. Alternating counts every second diagonal as two cells. True distance measures the straight line.',
        control: {
          type: 'dropdown',
          key: 'gridDiagonalRule',
          options: {
            alternating: 'Alternating (5-10-5-10)',
            equal: 'Same as a straight step',
            euclidean: 'True distance'
          }
        }
      },
      {
        name: 'Distance display',
        desc: 'What the measure tool shows for a distance.',
        control: {
          type: 'dropdown',
          key: 'distanceDisplayFormat',
          options: {
            both: 'Cells and units: 3 cells (15 ft)',
            cells: 'Cells only: 3 cells',
            units: 'Units only: 15 ft'
          }
        }
      }
    ]
  };
}

// --- Weather (U+13080 Weather plugin, optional companion) ---

/**
 * Choices for "Weather travel rules": the built-in rules first, then every
 * other "travel" interpreter the weather plugin has registered right now.
 * A saved choice that is no longer registered stays listed, so the
 * dropdown never silently switches it (it falls back to the built-in rules
 * at run time).
 */
function buildWeatherTravelOptions(tab: SettingsTabThis): Record<string, string> {
  const options: Record<string, string> = { [WINDROSE_TRAVEL_INTERPRETER_ID]: 'Built-in rules' };
  for (const interpreter of listInterpreters(tab.app, TRAVEL_FACET)) {
    if (interpreter.id in options) continue;
    options[interpreter.id] = interpreter.label;
  }
  const current = tab.plugin.settings.weatherTravelInterpreter;
  if (typeof current === 'string' && current !== '' && !(current in options)) {
    options[current] = `${current} (not available)`;
  }
  return options;
}

function buildWeatherGroup(tab: SettingsTabThis): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Weather',
    visible: () => getWadjetApi(tab.app) != null,
    items: [
      {
        name: 'Weather travel rules',
        desc: 'The rules that decide how much weather slows travel along a measured route. Other plugins can add their own rules.',
        control: { type: 'dropdown', key: 'weatherTravelInterpreter', options: buildWeatherTravelOptions(tab) }
      }
    ]
  };
}

// --- Import banner (Phase 3) ---

function buildImportBannerItem(tab: SettingsTabThis): SettingDefinitionItem {
  return {
    name: 'Import settings from the previous plugin',
    desc: 'This vault has settings from the older settings plugin. Import its object sets, custom objects, and changes to built-in objects.',
    searchable: false,
    visible: () => tab.cachedHasOldData && tab.plugin.settings.oldImportBannerDismissed !== true,
    render: (setting) => {
      setting.addButton(btn => btn
        .setButtonText('Import')
        .setCta()
        .onClick(async () => {
          const { imported } = await tab.plugin.mergeFromOldPlugin();
          if (imported.length > 0) {
            new Notice(`Windrose: imported ${imported.join(', ')}.`, 10000);
            tab.plugin.settings.oldImportBannerDismissed = true;
            await tab.plugin.saveSettings();
            tab.settingsChanged = true;
            tab.update();
          } else {
            new Notice('Windrose: nothing to import. These settings are already here.', 5000);
          }
        }));
      setting.addButton(btn => btn
        .setButtonText('Dismiss')
        .onClick(async () => {
          tab.plugin.settings.oldImportBannerDismissed = true;
          await tab.plugin.saveSettings();
          tab.refreshDomState();
        }));
    }
  };
}

// --- Keyboard shortcuts (Phase 3) ---

interface ShortcutAction {
  id: string;
  label: string;
  scope: string;
}

const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: 'selectTool', label: 'Select and move', scope: 'Map hover' },
  { id: 'drawTool', label: 'Paint cells', scope: 'Map hover' },
  { id: 'freehandTool', label: 'Freehand draw', scope: 'Map hover' },
  { id: 'eraseTool', label: 'Erase', scope: 'Map hover' },
  { id: 'notePinTool', label: 'Place note pin', scope: 'Map hover' },
  { id: 'measureTool', label: 'Measure distance', scope: 'Map hover' },
  { id: 'panMode', label: 'Pan (hold)', scope: 'Map hover' },
  { id: 'showCoordinates', label: 'Show coordinates', scope: 'Map hover' },
  { id: 'rotate', label: 'Rotate selection', scope: 'Object selected' },
  { id: 'layerPrev', label: 'Previous layer', scope: 'Map hover' },
  { id: 'layerNext', label: 'Next layer', scope: 'Map hover' },
  { id: 'undo', label: 'Undo', scope: 'Map hover' },
  { id: 'redo', label: 'Redo', scope: 'Map hover' },
  { id: 'pictureFrame', label: 'Picture frame mode', scope: 'Map hover (embedded maps)' },
  { id: 'recenter', label: 'Recenter view', scope: 'Map hover' }
];

const DEFAULT_SHORTCUTS: Record<string, string> = {
  selectTool: 's', drawTool: 'd', freehandTool: 'f', eraseTool: 'e',
  notePinTool: 'n', measureTool: 'm', panMode: 'Space', showCoordinates: 'c',
  rotate: 'r', layerPrev: '[', layerNext: ']', undo: 'Mod+Z', redo: 'Mod+Y',
  pictureFrame: 'p', recenter: 'Home'
};

function formatKeyLabel(keyStr: string): string {
  if (!keyStr) return '—';
  const isMac = Platform.isMacOS;
  return keyStr
    .replace(/Mod\+/gi, isMac ? '⌘' : 'Ctrl+')
    .replace(/Shift\+/gi, isMac ? '⇧' : 'Shift+')
    .replace(/Alt\+/gi, isMac ? '⌥' : 'Alt+')
    .replace('Space', '␣');
}

function shortcutRow(tab: SettingsTabThis, action: ShortcutAction): SettingGroupItem {
  return {
    name: action.label,
    desc: action.scope,
    render: (setting) => {
      const shortcuts = tab.plugin.settings.keyboardShortcuts ?? {};
      let currentKey = shortcuts[action.id] || DEFAULT_SHORTCUTS[action.id] || '';

      const kbdEl = setting.controlEl.createDiv({ cls: 'windrose-kbd-container' }).createEl('kbd', {
        text: formatKeyLabel(currentKey),
        cls: 'windrose-kbd-key'
      });
      kbdEl.setCssStyles({
        cursor: 'pointer',
        padding: '2px 8px',
        border: '1px solid var(--background-modifier-border)',
        borderRadius: '4px',
        fontFamily: 'var(--font-monospace)',
        fontSize: '0.85em',
        minWidth: '24px',
        textAlign: 'center',
        display: 'inline-block',
        background: 'var(--background-secondary)'
      });

      // The 1.13 settings window is a popout with its own window object —
      // key capture must listen there, not on the plugin's main window.
      const captureWin = kbdEl.ownerDocument.defaultView ?? window;
      let isCapturing = false;
      let activeHandler: ((e: KeyboardEvent) => void) | null = null;
      // While capturing, this scope owns Escape: Obsidian's keymap handles it
      // before any DOM listener and would leave the settings page.
      let captureScope: Scope | null = null;

      kbdEl.addEventListener('click', () => {
        if (isCapturing) return;
        isCapturing = true;
        kbdEl.textContent = 'Press a key…';
        kbdEl.setCssStyles({ color: 'var(--text-accent)', borderColor: 'var(--text-accent)' });

        const stopCapture = (shownKey: string): void => {
          kbdEl.textContent = formatKeyLabel(shownKey);
          kbdEl.setCssStyles({ color: '', borderColor: 'var(--background-modifier-border)' });
          isCapturing = false;
          captureWin.removeEventListener('keydown', captureHandler, true);
          activeHandler = null;
          if (captureScope != null) tab.app.keymap.popScope(captureScope);
          captureScope = null;
        };

        const captureHandler = (e: KeyboardEvent): void => {
          e.preventDefault();
          e.stopPropagation();

          // Escape is left to captureScope, which must still be pushed when
          // the keymap sees the key.
          if (e.key === 'Escape') return;

          if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;

          let newKey = '';
          if (e.ctrlKey || e.metaKey) newKey += 'Mod+';
          if (e.shiftKey) newKey += 'Shift+';
          if (e.altKey) newKey += 'Alt+';

          if (e.key === ' ') newKey += 'Space';
          else if (e.key.length === 1) newKey += e.key.toLowerCase();
          else newKey += e.key;

          // Map shortcuts all live in one key space; a key bound twice would
          // silently trigger only the first action, so refuse it.
          const bound = tab.plugin.settings.keyboardShortcuts ?? {};
          const clash = SHORTCUT_ACTIONS.find(other => other.id !== action.id &&
            (bound[other.id] || DEFAULT_SHORTCUTS[other.id] || '').toLowerCase() === newKey.toLowerCase());
          if (clash != null) {
            new Notice(`${formatKeyLabel(newKey)} is already used by "${clash.label}". Choose another key.`);
            stopCapture(currentKey);
            return;
          }

          tab.plugin.settings.keyboardShortcuts ??= Object.assign({}, DEFAULT_SHORTCUTS);
          tab.plugin.settings.keyboardShortcuts[action.id] = newKey;
          tab.settingsChanged = true;
          void tab.plugin.saveSettings();
          currentKey = newKey;
          stopCapture(newKey);
        };

        activeHandler = captureHandler;
        captureWin.addEventListener('keydown', captureHandler, true);
        captureScope = new Scope(tab.app.scope);
        captureScope.register(null, 'Escape', () => { stopCapture(currentKey); return false; });
        tab.app.keymap.pushScope(captureScope);
      });

      setting.addExtraButton(btn => btn
        .setIcon('rotate-ccw')
        .setTooltip('Reset to default')
        .onClick(async () => {
          tab.plugin.settings.keyboardShortcuts ??= Object.assign({}, DEFAULT_SHORTCUTS);
          tab.plugin.settings.keyboardShortcuts[action.id] = DEFAULT_SHORTCUTS[action.id];
          tab.settingsChanged = true;
          await tab.plugin.saveSettings();
          tab.update();
        }));

      // Drop a dangling capture listener if the row is torn down mid-capture
      return () => {
        if (activeHandler != null) {
          captureWin.removeEventListener('keydown', activeHandler, true);
        }
        if (captureScope != null) tab.app.keymap.popScope(captureScope);
      };
    }
  };
}

function buildKeyboardShortcutsGroup(tab: SettingsTabThis): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Keyboard shortcuts',
    items: [
      infoItem('Shortcuts work while the pointer is over a map. To change a shortcut, select its key, then press the new key.'),
      ...SHORTCUT_ACTIONS.map(action => shortcutRow(tab, action)),
      {
        name: 'Reset all shortcuts',
        desc: 'Set every shortcut back to its default key.',
        action: () => {
          void (async () => {
            tab.plugin.settings.keyboardShortcuts = Object.assign({}, DEFAULT_SHORTCUTS);
            tab.settingsChanged = true;
            await tab.plugin.saveSettings();
            tab.update();
          })();
        }
      }
    ]
  };
}

function buildBackupsGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Backups',
    items: [
      {
        name: 'Automatic backups',
        desc: 'Keep rolling copies of your map data so a damaged file can be restored.',
        control: { type: 'toggle', key: 'autoBackup' }
      },
      {
        name: 'Backup folder',
        desc: 'Vault folder for the copies. Leave empty to keep them in the plugin folder.',
        control: { type: 'text', key: 'backupFolder', placeholder: 'Plugin folder' }
      }
    ]
  };
}

function buildAdvancedGroup(): SettingDefinitionItem {
  return {
    type: 'group',
    heading: 'Developer',
    items: [
      {
        name: 'Developer mode',
        desc: 'Add diagnostic commands to the command palette.',
        control: { type: 'toggle', key: 'developerMode' }
      }
    ]
  };
}

/**
 * Full declarative definition set. The root page stays short — the import
 * banner, the Features switchboard, and one navigable sub-page
 * (SettingDefinitionPage) per section cluster. Feature gating lives on the
 * page entries; the builders' own group-level visible() predicates remain
 * as redundant-but-harmless gates inside their pages.
 */
function buildSettingDefinitions(tab: SettingsTabThis): SettingDefinitionItem[] {
  return [
    buildImportBannerItem(tab),
    buildFeaturesGroup(),
    {
      type: 'page',
      name: 'Display and behavior',
      desc: 'Map size, map controls, default colors, and hex map options',
      items: [
        buildBehaviorGroup(),
        buildColorGroup(),
        buildHexGroup()
      ]
    },
    {
      type: 'page',
      name: 'Color palette',
      desc: 'Add, edit, or hide the colors you draw with',
      items: buildColorPaletteSections(tab)
    },
    {
      type: 'page',
      name: 'Dungeon generation',
      desc: 'Default colors for each generated dungeon style',
      visible: () => isFeatureEnabled('dungeonGenerator'),
      items: [buildDungeonGenerationGroup(tab)]
    },
    {
      type: 'page',
      name: 'Fog of war',
      desc: 'Default fog appearance and installed fog textures',
      visible: () => isFeatureEnabled('fogOfWar'),
      // displayValue is honored from 1.13.1; older renderers ignore the field
      displayValue: () => {
        const active = tab.plugin.settings.fogOfWarImage;
        if (active == null || active === '') return 'Solid color';
        const pack = getInstalledPacks(tab.plugin)
          .find(p => p.type === 'fog-pack' && fogPackImagePath(p) === active);
        return pack?.name ?? 'Custom image';
      },
      items: [buildFogGroup(tab)]
    },
    {
      type: 'page',
      name: 'Measurement and travel',
      desc: 'Map scale, units, diagonal distance, and travel packs',
      visible: () => isFeatureEnabled('measurement'),
      items: [
        buildMeasurementGroup(tab),
        ...buildTravelPackSections(tab),
        buildWeatherGroup(tab)
      ]
    },
    {
      type: 'page',
      name: 'Tile sets',
      desc: 'Folders in your vault that hold tile images',
      visible: () => isFeatureEnabled('tiles'),
      displayValue: () => {
        const count = (tab.plugin.settings.tilesetFolders ?? []).filter(f => f.trim() !== '').length;
        return count === 1 ? '1 folder' : `${count} folders`;
      },
      items: buildTilesetSections(tab)
    },
    {
      type: 'page',
      name: 'Objects',
      desc: 'Object sets, custom objects, and categories',
      displayValue: () => objectsPageDisplayValue(tab),
      items: buildObjectTypesSections(tab)
    },
    {
      type: 'page',
      name: 'Keyboard shortcuts',
      desc: 'Change the keys for map tools',
      items: [buildKeyboardShortcutsGroup(tab)]
    },
    buildBackupsGroup(),
    buildAdvancedGroup()
  ];
}

export { buildSettingDefinitions, getSettingControlValue, setSettingControlValue };
