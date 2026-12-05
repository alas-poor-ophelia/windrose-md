/**
 * moodSummary.ts
 *
 * One-line summary for the collapsed Mood dock header, e.g.
 * "Frost · vignette 55"; "Off · " in front while the mood is switched off,
 * " · from parent" after it while the level inherits its mood.
 */

import type { MapMood } from '#types/core/mood.types';

import { presetLabel } from './moodPresets';
import { isMoodNone } from './moodNormalize';

interface MoodSummaryOptions {
  enabled: boolean;
  inherited: boolean;
}

function moodSummary(m: MapMood, { enabled, inherited }: MoodSummaryOptions): string {
  const parts = [presetLabel(m.preset)];
  if (!isMoodNone(m) && m.vignette.strength > 0) parts.push(`vignette ${m.vignette.strength}`);
  if (inherited) parts.push('from parent');
  const text = parts.join(' · ');
  return !enabled && !isMoodNone(m) ? `Off · ${text}` : text;
}

export { moodSummary };
