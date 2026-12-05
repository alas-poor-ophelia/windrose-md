/**
 * moodInheritance.ts
 *
 * A level's mood: its own `mood` when set (and valid), else the nearest
 * ancestor's up the sub-hex path, else None. Walks the levels the way
 * resolveWeatherAnimate does (src/weather/weatherAreas.ts).
 */

import type { MapData } from '#types/core/map.types';
import type { MapMood, ResolvedMood } from '#types/core/mood.types';

import { getMapAtSubHexPath } from '../persistence/subHexPath';
import { MOOD_NONE } from './moodPresets';
import { isMoodNone, normalizeMood } from './moodNormalize';

/**
 * Resolve over the levels from the root (index 0) down to the shown level
 * (last index). A missing level or an invalid stored mood counts as absent.
 */
function resolveMoodChain(levels: readonly (MapData | null)[]): ResolvedMood {
  for (let i = levels.length - 1; i >= 0; i--) {
    const mood = normalizeMood(levels[i]?.mood);
    if (mood != null) return { mood, source: i === levels.length - 1 ? 'own' : 'parent' };
  }
  return { mood: { ...MOOD_NONE, vignette: { ...MOOD_NONE.vignette } }, source: 'default' };
}

/** Resolve the mood of the level at `path` under `root` (empty path = root) */
function resolveMoodAtPath(root: MapData | null | undefined, path: readonly string[]): ResolvedMood {
  const levels: (MapData | null)[] = [];
  for (let depth = 0; depth <= path.length; depth++) levels.push(getMapAtSubHexPath(root, path.slice(0, depth)));
  return resolveMoodChain(levels);
}

/**
 * `level` with its own mood set to `m`. null deletes the key (inherit); at
 * the root None is also saved by deleting the key. Returns `level` itself
 * when nothing changes.
 */
function withOwnMood(level: MapData, m: MapMood | null, isRoot: boolean): MapData {
  if (m == null || (isRoot && isMoodNone(m))) {
    if (!('mood' in level)) return level;
    const next = { ...level };
    delete next.mood;
    return next;
  }
  return { ...level, mood: { ...m, vignette: { ...m.vignette } } };
}

export { resolveMoodChain, resolveMoodAtPath, withOwnMood };
