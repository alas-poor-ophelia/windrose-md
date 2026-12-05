/**
 * Mood filter types
 * Path: types/core/mood.types.ts
 *
 * A map's mood: a colour step (saturation, warmth, hue shift) applied to the
 * map content as one 3x3 matrix, plus a screen-space vignette. Stored per
 * map level as `MapData.mood`; absent = inherit (sub-hex) or None (root).
 */

/** Preset ids. 'custom' = the stored values are used as they are. */
export type MoodPresetId = 'none' | 'dusk' | 'grim' | 'faded' | 'frost' | 'ember' | 'custom';

/** Vignette settings; integers, colour as '#rrggbb' */
export interface MapMoodVignette {
  /** 0..100; 0 = no vignette */
  strength: number;
  /** 0..100 */
  size: number;
  /** 0..100 */
  softness: number;
  /** '#rrggbb' */
  color: string;
}

/** The stored mood of one map level; all numbers are integers */
export interface MapMood {
  preset: MoodPresetId;
  /** -100..+100; -100 = grey, +100 = twice the saturation */
  saturation: number;
  /** -100 (cool)..+100 (warm) */
  warmth: number;
  /** -180..+180 degrees */
  hue: number;
  vignette: MapMoodVignette;
}

/** Where a level's resolved mood came from */
type MoodSource = 'own' | 'parent' | 'default';

export interface ResolvedMood {
  mood: MapMood;
  source: MoodSource;
}

/** Row-major 3x3 colour matrix (9 numbers) */
export type MoodMatrix = readonly number[];
