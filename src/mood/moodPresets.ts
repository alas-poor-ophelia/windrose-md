/**
 * moodPresets.ts
 *
 * The mood preset table. A stored named preset always takes its values from
 * this table (moodNormalize.ts), so retuning a preset here also updates
 * saved maps. Presets stay gentle: saturation within -70..+30, hue 0 (hue
 * rotation turns tan floors olive; warm and cold moods use Warmth), and no
 * brightness or contrast term. Night was dropped: without brightness it read
 * the same as Grim or Frost, and a stored 'night' loads as Custom.
 */

import type { MapMood, MoodPresetId } from '#types/core/mood.types';

type NamedMoodPresetId = Exclude<MoodPresetId, 'custom'>;

function preset(
  id: NamedMoodPresetId,
  saturation: number,
  warmth: number,
  strength: number,
  size: number,
  softness: number,
  color: string
): MapMood {
  return { preset: id, saturation, warmth, hue: 0, vignette: { strength, size, softness, color } };
}

const MOOD_PRESETS: Record<NamedMoodPresetId, MapMood> = {
  none: preset('none', 0, 0, 0, 50, 60, '#000000'),
  dusk: preset('dusk', -15, 20, 35, 50, 75, '#2e1a2a'),
  grim: preset('grim', -70, -10, 75, 60, 60, '#000000'),
  faded: preset('faded', -45, 35, 40, 45, 80, '#3b2614'),
  frost: preset('frost', -30, -60, 55, 55, 65, '#0b1630'),
  ember: preset('ember', 30, 55, 60, 55, 60, '#3a0606'),
};

/** Chip order in the panel (rows of 4 and 3) */
const MOOD_PRESET_ORDER: readonly MoodPresetId[] = ['none', 'dusk', 'grim', 'faded', 'frost', 'ember', 'custom'];

/** The None mood (identity colour step, no vignette) */
const MOOD_NONE: MapMood = MOOD_PRESETS.none;

/** Vignette colour swatches: black, sepia, deep blue, blood red, plum (every preset's colour is one) */
const VIGNETTE_SWATCHES: readonly string[] = ['#000000', '#3b2614', '#0b1630', '#3a0606', '#2e1a2a'];

const PRESET_LABELS: Record<MoodPresetId, string> = {
  none: 'None',
  dusk: 'Dusk',
  grim: 'Grim',
  faded: 'Faded',
  frost: 'Frost',
  ember: 'Ember',
  custom: 'Custom',
};

/** User-facing name of a preset */
function presetLabel(id: MoodPresetId): string {
  return PRESET_LABELS[id];
}

export type { NamedMoodPresetId };
export { MOOD_PRESETS, MOOD_PRESET_ORDER, MOOD_NONE, VIGNETTE_SWATCHES, presetLabel };
