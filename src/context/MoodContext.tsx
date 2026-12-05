/**
 * MoodContext.tsx
 *
 * The per-map mood store. DungeonMapTracker mounts one MoodProvider per map
 * instance; the Mood panel, the mood layer, the weather overlay and the
 * export read `useMoodStore()`.
 *
 * - `resolved` is the shown level's mood (own, inherited from a parent
 *   level, or None), kept by identity while its value is unchanged.
 * - `enabled` is session-only (never saved), default on. While the Mood
 *   feature is turned off it reads as on, since the switch is hidden then.
 * - The live mood is held in a ref with a subscriber set: `setLive` never
 *   re-renders the provider's children, so sliders preview without a map
 *   re-render. It follows `resolved` whenever that changes.
 * - `commit` writes the shown level's own mood through the ACTIVE-level
 *   updater (activeUpdateMapData), so it lands on the level being shown.
 *
 * Outside a provider `useMoodStore()` returns an inert store (None, no-op
 * setters, empty filterId), so a component never throws for it.
 */

import type { ComponentChildren, VNode } from 'preact';
import type { MapData } from '#types/core/map.types';
import type { MapMood, ResolvedMood } from '#types/core/mood.types';
import type { MoodStore } from '#types/contexts/mood.types';
import type { MapDataUpdater } from '#types/hooks/mapData.types';

import { createContext } from 'preact';
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parseSubHexPath } from '../persistence/subHexPath';
import { MOOD_NONE } from '../mood/moodPresets';
import { useFeatureFlags } from '../hooks/state/useFeatureFlags';
import { isMoodActive, normalizeMood } from '../mood/moodNormalize';
import { resolveMoodAtPath, withOwnMood } from '../mood/moodInheritance';

const INERT_MOOD_STORE: MoodStore = {
  resolved: { mood: MOOD_NONE, source: 'default' },
  enabled: true,
  setEnabled: () => {},
  isActive: false,
  isSubHex: false,
  setLive: () => {},
  getLive: () => MOOD_NONE,
  subscribeLive: () => () => {},
  commit: () => {},
  override: () => {},
  getLevelKey: () => '',
  filterId: '',
};

const MoodContext = createContext<MoodStore | null>(null);

/** The map's mood store (an inert None store outside a provider) */
function useMoodStore(): MoodStore {
  return useContext(MoodContext) ?? INERT_MOOD_STORE;
}

function sameResolved(a: ResolvedMood, b: ResolvedMood): boolean {
  return a.source === b.source && JSON.stringify(a.mood) === JSON.stringify(b.mood);
}

interface MoodProviderProps {
  /** The ROOT map (sub-hex levels are reached through `subHexPath`) */
  rootMapData: MapData | null;
  /** '/'-joined sub-hex path of the level being shown; null = root */
  subHexPath: string | null;
  /** The ACTIVE-level updater (useSubHexNavigation's activeUpdateMapData) */
  updateMapData: MapDataUpdater;
  /** Per-mount instance id; names the SVG filter */
  instanceId: string;
  children: ComponentChildren;
}

const MoodProvider = ({ rootMapData, subHexPath, updateMapData, instanceId, children }: MoodProviderProps): VNode => {
  const [switchOn, setEnabled] = useState(true);
  const moodFeature = useFeatureFlags().mood;
  const enabled = switchOn || !moodFeature;

  const path = useMemo(() => parseSubHexPath(subHexPath), [subHexPath]);
  const isSubHex = path.length > 0;

  // Resolved mood of the shown level, kept by identity while unchanged so an
  // unrelated edit neither re-renders mood consumers nor resets a preview
  const previousResolvedRef = useRef<ResolvedMood | null>(null);
  const resolved = useMemo(() => {
    const next = resolveMoodAtPath(rootMapData, path);
    const previous = previousResolvedRef.current;
    if (previous != null && sameResolved(previous, next)) return previous;
    previousResolvedRef.current = next;
    return next;
  }, [rootMapData, path]);

  // Live mood: a ref plus subscribers, never Preact state
  const liveRef = useRef<MapMood>(resolved.mood);
  const listenersRef = useRef(new Set<(mood: MapMood) => void>());

  // Latest inputs for the stable methods
  const latestRef = useRef({ updateMapData, path, resolved, rootMapData, subHexPath });
  latestRef.current = { updateMapData, path, resolved, rootMapData, subHexPath };

  const methods = useMemo(() => {
    const setLive = (mood: MapMood): void => {
      liveRef.current = mood;
      for (const fn of [...listenersRef.current]) fn(mood);
    };
    const commit = (mood: MapMood | null): void => {
      const { updateMapData: update, path: levelPath, rootMapData: root } = latestRef.current;
      const isRoot = levelPath.length === 0;
      const own = mood != null ? normalizeMood(mood) : null;
      update(prev => withOwnMood(prev, own, isRoot));
      // Live follows the committed value at once (the resolved mood catches
      // up when the new map data arrives)
      setLive(own ?? (isRoot ? MOOD_NONE : resolveMoodAtPath(root, levelPath.slice(0, -1)).mood));
    };
    return {
      setLive,
      getLive: (): MapMood => liveRef.current,
      subscribeLive: (fn: (mood: MapMood) => void): (() => void) => {
        listenersRef.current.add(fn);
        return () => { listenersRef.current.delete(fn); };
      },
      commit,
      override: (): void => commit(latestRef.current.resolved.mood),
      getLevelKey: (): string => latestRef.current.subHexPath ?? '',
    };
  }, []);

  // A new resolved mood (level change, commit landing, external write)
  // replaces the live one
  useLayoutEffect(() => {
    methods.setLive(resolved.mood);
  }, [resolved, methods]);

  const filterId = useMemo(() => `windrose-mood-${instanceId.replace(/[^A-Za-z0-9_-]/g, '_')}`, [instanceId]);

  const store = useMemo((): MoodStore => ({
    resolved,
    enabled,
    setEnabled,
    isActive: isMoodActive(resolved.mood, enabled),
    isSubHex,
    setLive: methods.setLive,
    getLive: methods.getLive,
    subscribeLive: methods.subscribeLive,
    commit: methods.commit,
    override: methods.override,
    getLevelKey: methods.getLevelKey,
    filterId,
  }), [resolved, enabled, isSubHex, methods, filterId]);

  return <MoodContext.Provider value={store}>{children}</MoodContext.Provider>;
};

export { MoodProvider, useMoodStore };
