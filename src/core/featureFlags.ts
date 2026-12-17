/**
 * featureFlags.ts
 * Feature gating for the onboarding survey and the Features settings section.
 *
 * Semantics: a feature is enabled unless explicitly set to false in
 * settings.features. Absent keys (old data files, fresh FALLBACK settings,
 * test fixtures) always read as enabled — no migration required.
 */

import type { OnboardingState, WindroseFeature } from '#types/settings/settings.types';

import { getSettings } from './settingsAccessor';

// ===========================================
// Feature Definitions
// ===========================================

interface FeatureDefinition {
  id: WindroseFeature;
  label: string;
  desc: string;
}

/**
 * Single source of truth for the gateable features.
 * Consumed by the Features settings section, the onboarding survey's
 * review step, and getFeatureFlags().
 */
const FEATURE_DEFINITIONS: FeatureDefinition[] = [
  { id: 'hexMaps', label: 'Hex maps', desc: 'Create maps on a hex grid, for worlds and regions. Existing hex maps still open when this is off.' },
  { id: 'regions', label: 'Regions', desc: 'Group hexes into named, colored regions and list them in the regions panel.' },
  { id: 'outlines', label: 'Outlines', desc: 'Draw outlines on hex maps, such as borders and territories.' },
  { id: 'subMaps', label: 'Sub-maps', desc: 'Open a hex as its own map and draw it in more detail. Existing sub-maps still open when this is off.' },
  { id: 'fogOfWar', label: 'Fog of war', desc: 'Cover parts of a map with fog, then uncover them as the players explore.' },
  { id: 'dungeonGenerator', label: 'Dungeon generator', desc: 'Generate a random dungeon on a grid map: rooms, corridors, doors, and objects.' },
  { id: 'hexWorldGenerator', label: 'Hex world generator', desc: 'Generate a random hex map of a world: seas, plains, forests, hills, and mountains, optionally covered in fog.' },
  { id: 'tiles', label: 'Image tiles', desc: 'Paint with images from your vault or from Dungeondraft packs.' },
  { id: 'walls', label: 'Walls and paths', desc: 'Draw walls and paths along lines and curves, using tile images. Requires image tiles.' },
  { id: 'notePins', label: 'Note pins', desc: 'Pin a note to a place on the map, and copy links that open the map at a place.' },
  { id: 'partyPin', label: 'Beacon', desc: 'Mark where the party is with a movable marker that can show its range and list what is nearby.' },
  { id: 'shapeOverlays', label: 'Shape overlays', desc: 'Place movable rectangles and circles over the map, for things such as spell areas.' },
  { id: 'measurement', label: 'Distance measurement', desc: 'Measure distance and travel time along a path, and save paths as routes.' },
  { id: 'mood', label: 'Mood', desc: 'Grade a map\'s colors and add a vignette, from presets or your own settings. A mood already set on a map still shows when this is off.' },
];

// ===========================================
// Flag Access
// ===========================================

/** True unless the feature has been explicitly disabled. */
function isFeatureEnabled(feature: WindroseFeature): boolean {
  return getSettings().features?.[feature] ?? true;
}

/** Snapshot of all feature flags (absent keys resolved to true). */
function getFeatureFlags(): Record<WindroseFeature, boolean> {
  const stored = getSettings().features;
  const flags = {} as Record<WindroseFeature, boolean>;
  for (const def of FEATURE_DEFINITIONS) {
    flags[def.id] = stored?.[def.id] ?? true;
  }
  return flags;
}

// ===========================================
// Onboarding State Detection
// ===========================================

/**
 * Decide the initial onboarding state on plugin load.
 * Pure function — called once from main.ts with the raw loadData() result
 * and whether the map data file exists.
 *
 * Fresh install (no settings, no maps) → 'pending' (show survey).
 * Anything else → 'whatsnew' (upgrader; show the one-time notice).
 */
function decideOnboardingState(rawLoaded: unknown, mapDataExists: boolean): OnboardingState {
  const hasSettings = rawLoaded != null
    && typeof rawLoaded === 'object'
    && Object.keys(rawLoaded).length > 0;
  return (hasSettings || mapDataExists) ? 'whatsnew' : 'pending';
}

export { FEATURE_DEFINITIONS, isFeatureEnabled, getFeatureFlags, decideOnboardingState };

