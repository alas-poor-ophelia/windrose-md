/**
 * Mood store type
 * Path: types/contexts/mood.types.ts
 *
 * The per-map mood store provided by src/context/MoodContext.tsx.
 */

import type { MapMood, ResolvedMood } from '../core/mood.types';

export interface MoodStore {
  /** The shown level's mood: its own, inherited from a parent level, or None */
  resolved: ResolvedMood;
  /** Session-only on/off switch (bypass keeps the values); default true */
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  /** isMoodActive(resolved.mood, enabled): a mood other than None, switched on */
  isActive: boolean;
  /** True while a sub-hex level is shown */
  isSubHex: boolean;
  /** Preview a mood while editing: no map re-render, notifies live subscribers */
  setLive: (mood: MapMood) => void;
  /** The live (previewed or committed) mood */
  getLive: () => MapMood;
  /** Subscribe to live changes; returns the unsubscribe function */
  subscribeLive: (fn: (mood: MapMood) => void) => () => void;
  /** Save a mood on the shown level; null = inherit (delete the key) */
  commit: (mood: MapMood | null) => void;
  /** Give the shown level its own copy of the inherited mood */
  override: () => void;
  /** Key of the level being shown ('' = root), read at call time; an edit started on one level is dropped once it changes */
  getLevelKey: () => string;
  /** Id of the SVG filter element (`windrose-mood-<instanceId>`); '' outside a provider */
  filterId: string;
}
