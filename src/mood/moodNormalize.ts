/**
 * moodNormalize.ts
 *
 * Reading a stored mood. Normalising happens on read, never by migration:
 * invalid data counts as absent, numbers are rounded and clamped, a bad
 * colour becomes #000000, a stored 'night' (dropped preset) or any unknown
 * preset becomes 'custom' with its values kept, and a named preset takes
 * its values from the preset table.
 */

import type { MapMood, MapMoodVignette, MoodPresetId } from '#types/core/mood.types';

import { MOOD_NONE, MOOD_PRESETS } from './moodPresets';
import type { NamedMoodPresetId } from './moodPresets';

interface MoodRange {
  min: number;
  max: number;
}

/** Slider ranges; every value is an integer */
const MOOD_RANGES = {
  saturation: { min: -100, max: 100 },
  warmth: { min: -100, max: 100 },
  hue: { min: -180, max: 180 },
  strength: { min: 0, max: 100 },
  size: { min: 0, max: 100 },
  softness: { min: 0, max: 100 },
} as const satisfies Record<string, MoodRange>;

const COLOR_RE = /^#[0-9a-f]{6}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNamedPreset(id: string): id is NamedMoodPresetId {
  return Object.prototype.hasOwnProperty.call(MOOD_PRESETS, id);
}

function clampInt(raw: unknown, range: MoodRange, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(raw)));
}

function normalizeColor(raw: unknown): string {
  return typeof raw === 'string' && COLOR_RE.test(raw) ? raw.toLowerCase() : '#000000';
}

function cloneMood(m: MapMood): MapMood {
  return { ...m, vignette: { ...m.vignette } };
}

function normalizeValues(preset: MoodPresetId, raw: Record<string, unknown>): MapMood {
  const v = isRecord(raw.vignette) ? raw.vignette : {};
  const fallback = MOOD_NONE.vignette;
  const vignette: MapMoodVignette = {
    strength: clampInt(v.strength, MOOD_RANGES.strength, fallback.strength),
    size: clampInt(v.size, MOOD_RANGES.size, fallback.size),
    softness: clampInt(v.softness, MOOD_RANGES.softness, fallback.softness),
    color: normalizeColor(v.color),
  };
  return {
    preset,
    saturation: clampInt(raw.saturation, MOOD_RANGES.saturation, 0),
    warmth: clampInt(raw.warmth, MOOD_RANGES.warmth, 0),
    hue: clampInt(raw.hue, MOOD_RANGES.hue, 0),
    vignette,
  };
}

/**
 * A stored mood as a valid MapMood, or null when the data is not a mood
 * (not an object). Always returns a fresh object.
 */
function normalizeMood(raw: unknown): MapMood | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.preset === 'string' ? raw.preset : 'custom';
  if (isNamedPreset(id)) return cloneMood(MOOD_PRESETS[id]);
  return normalizeValues('custom', raw);
}

/** True for the None preset */
function isMoodNone(m: MapMood): boolean {
  return m.preset === 'none';
}

/**
 * True when the mood changes nothing on screen: None, or a Custom mood with
 * saturation, warmth and hue at 0 and no vignette strength.
 */
function isMoodNeutral(m: MapMood): boolean {
  return isMoodNone(m) || (m.saturation === 0 && m.warmth === 0 && m.hue === 0 && m.vignette.strength === 0);
}

/** True when a mood that changes the map is switched on */
function isMoodActive(m: MapMood, enabled: boolean): boolean {
  return enabled && !isMoodNeutral(m);
}

/** Same slider values and vignette colour (the preset is not compared) */
function sameMoodValues(a: MapMood, b: MapMood): boolean {
  return a.saturation === b.saturation && a.warmth === b.warmth && a.hue === b.hue
    && a.vignette.strength === b.vignette.strength && a.vignette.size === b.vignette.size
    && a.vignette.softness === b.vignette.softness && a.vignette.color === b.vignette.color;
}

type MoodPatch = Partial<Pick<MapMood, 'saturation' | 'warmth' | 'hue'>> & {
  vignette?: Partial<MapMoodVignette>;
};

/** `m` with `patch` applied, rounded and clamped; the preset becomes Custom */
function editMood(m: MapMood, patch: MoodPatch): MapMood {
  return normalizeValues('custom', {
    ...m,
    ...patch,
    vignette: { ...m.vignette, ...patch.vignette },
  });
}

/** `centre` when `v` is within `within` of it, else `v` (slider detent) */
function snapDetent(v: number, centre: number, within: number): number {
  return Math.abs(v - centre) <= within ? centre : v;
}

export type { MoodPatch };
export { MOOD_RANGES, normalizeMood, isMoodNone, isMoodNeutral, isMoodActive, sameMoodValues, editMood, snapDetent };
