/**
 * saveCoordinator.ts
 *
 * Module-level registry of every mounted map instance that owns pending edits.
 *
 * Individual map components are Preact trees the plugin can't reach directly,
 * but shutdown paths (app quit, view close, plugin unload, tab hide) all need
 * to act on ALL of them at once: flush what can still be written, journal what
 * can't. Each `useDebouncedSave` registers itself here on mount and drops out
 * on unmount.
 */

import type { MapData } from '#types/core/map.types';
import type { App } from 'obsidian';

import { journalPending, setJournalWriterLive } from './saveJournal';

interface SaveInstance {
  /** The un-saved map data for this instance, or null when everything is saved. */
  getPending: () => { mapId: string; data: MapData; writerId?: string; version?: number } | null;
  /** Cancel the debounce and run the pending save now. Resolves when it lands. */
  flush: () => Promise<void>;
  /**
   * Another view of `mapId` is about to be edited: when this instance holds
   * unsaved (or in-flight) edits of that map, save them now and return the
   * tree being saved plus the write generation it lands at (null when it does
   * not land). Null when there is nothing to hand over.
   */
  handOff?: (mapId: string) => MapHandOff | null;
}

/** An unsaved tree one view hands to another view of the same map. */
interface MapHandOff {
  data: MapData;
  landed: Promise<number | null>;
}

const instances = new Map<string, SaveInstance>();

/**
 * `id` is also the instance's journal writer id: while registered, its live
 * journal slot is never offered to another pane for restore, nor pruned.
 */
function registerSaveInstance(id: string, instance: SaveInstance): void {
  instances.set(id, instance);
  setJournalWriterLive(id, true);
}

function unregisterSaveInstance(id: string): void {
  instances.delete(id);
  setJournalWriterLive(id, false);
}

/**
 * Flush every registered instance. Failures are logged, never rethrown — one
 * broken map must not block the others (or the quit handler).
 */
async function flushAll(): Promise<void> {
  const pending = Array.from(instances.values());
  await Promise.all(pending.map(async (instance) => {
    try {
      await instance.flush();
    } catch (e) {
      console.error('[Windrose] Save flush failed during shutdown:', e);
    }
  }));
}

/**
 * Synchronously journal every registered instance's pending data. Safe to call
 * from teardown paths where nothing async is guaranteed to run again.
 */
function journalAll(app: App): void {
  for (const instance of instances.values()) {
    try {
      const pending = instance.getPending();
      if (pending != null) {
        journalPending(app, pending.mapId, pending.data, { writerId: pending.writerId, version: pending.version });
      }
    } catch (e) {
      console.debug('[Windrose] Journaling an instance failed:', e);
    }
  }
}

/**
 * Journal on the two events that precede an OS-level process kill without any
 * further async turn: the tab/window going hidden (iOS suspend) and pagehide.
 * Returns a disposer — register it with `Plugin.register`.
 */
function installLifecycleJournaling(app: App): () => void {
  // Listeners are attached once per WINDOW: the main window now, plus every
  // popout window as it opens (a map in a popout must journal on THAT
  // window's pagehide, which never fires on the main window).
  const detachers = new Map<Window, () => void>();

  const attach = (win: Window): void => {
    if (detachers.has(win)) return;
    const doc = win.document;
    const onHide = (): void => {
      if (doc.visibilityState === 'hidden') journalAll(app);
    };
    const onPageHide = (): void => { journalAll(app); };
    doc.addEventListener('visibilitychange', onHide);
    win.addEventListener('pagehide', onPageHide);
    detachers.set(win, () => {
      doc.removeEventListener('visibilitychange', onHide);
      win.removeEventListener('pagehide', onPageHide);
    });
  };
  const detach = (win: Window): void => {
    detachers.get(win)?.();
    detachers.delete(win);
  };

  attach(window);
  app.workspace.iterateAllLeaves((leaf) => { attach(leaf.view.containerEl.win); });
  const openRef = app.workspace.on('window-open', (_ws, win) => { attach(win); });
  const closeRef = app.workspace.on('window-close', (_ws, win) => {
    journalAll(app);
    detach(win);
  });

  return () => {
    app.workspace.offref(openRef);
    app.workspace.offref(closeRef);
    for (const off of detachers.values()) off();
    detachers.clear();
  };
}

/**
 * A pane's save landed. Every other mounted view of the same map (another
 * pane, the full-pane tab, the hidden Live Preview/Reading twin of a note)
 * loaded the store BEFORE that write, so its base is now stale; a view with no
 * unsaved edit of its own re-reads the store instead of showing outdated
 * content and being refused on its next edit. Module-level so popout windows
 * share it.
 */
type SaveLandedListener = (mapId: string, writerId: string) => void;
const saveLandedListeners = new Set<SaveLandedListener>();

function onSaveLanded(listener: SaveLandedListener): () => void {
  saveLandedListeners.add(listener);
  return () => { saveLandedListeners.delete(listener); };
}

function notifySaveLanded(mapId: string, writerId: string): void {
  for (const listener of [...saveLandedListeners]) {
    try {
      listener(mapId, writerId);
    } catch (e) {
      console.error('[Windrose] Save-landed listener failed:', e);
    }
  }
}

/**
 * A view of `mapId` is about to be edited (the user pressed in it). Another
 * view of the same map may still hold edits waiting on its save debounce; an
 * edit made here on top of the older store would be refused as stale and
 * lost. Returns that view's unsaved tree, which it now saves immediately, so
 * the caller can continue from it. Null when no other view has unsaved edits,
 * or when more than one has (a real conflict, left to the conflict panel).
 */
function claimLatest(mapId: string, writerId: string): MapHandOff | null {
  const candidates: SaveInstance[] = [];
  for (const [id, instance] of instances) {
    if (id === writerId || instance.handOff == null) continue;
    const pending = instance.getPending();
    if (pending != null && pending.mapId !== mapId) continue;
    candidates.push(instance);
  }
  let found: MapHandOff | null = null;
  for (const instance of candidates) {
    const handOff = instance.handOff?.(mapId) ?? null;
    if (handOff == null) continue;
    if (found != null) return null;
    found = handOff;
  }
  return found;
}

/** Test/diagnostic helper: how many instances are currently registered. */
function registeredInstanceCount(): number {
  return instances.size;
}

export {
  registerSaveInstance,
  unregisterSaveInstance,
  flushAll,
  journalAll,
  installLifecycleJournaling,
  registeredInstanceCount,
  onSaveLanded,
  notifySaveLanded,
  claimLatest,
};
export type { MapHandOff };

