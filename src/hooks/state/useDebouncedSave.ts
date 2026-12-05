import type { MapData } from '#types/core/map.types';
import type { SaveStatus, MapDataUpdater, MapId } from '#types/hooks/mapData.types';
import type { App } from 'obsidian';
import type { SaveMapResult } from '../../persistence/fileOperations';

import { Notice } from 'obsidian';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { isStaleBase, saveMapData } from '../../persistence/fileOperations';
import { claimLatest, notifySaveLanded, onSaveLanded, registerSaveInstance, unregisterSaveInstance } from '../../persistence/saveCoordinator';
import { clearJournal, dropRestoredSlot, journalPending, moveJournalToConflict } from '../../persistence/saveJournal';
import { mintId } from '../../core/ids';
import { carryLiveTileLists } from '../../assets/tilesetOperations';

type MapDataSetter = (value: MapData | null | ((prev: MapData | null) => MapData | null)) => void;

/** Re-reads this map from the store (tree + write generation); null when it cannot. */
type StoreReader = () => Promise<{ data: MapData; generation: number } | null>;

/**
 * Minted once per plugin load (module evaluation). Writer ids embed it so an
 * id is unique ACROSS loads: the counter below restarts at every load, and a
 * crash slot left by `<nonce-A>-15` must never match a pane `<nonce-B>-15` of
 * the next load in the journal's live-writer registry (live check N6: such a
 * collision hid the restore prompt after a crash or restart).
 */
const WRITER_BOOT_NONCE = mintId('w');

/** Per-load mount counter; only unique within one load (see WRITER_BOOT_NONCE). */
let instanceCounter = 0;

/**
 * A fresh writer id, unique per mounted hook instance and across plugin loads:
 * `<bootNonce>-<n>`. It keys the coordinator registry, the journal live slot
 * (`<mapId>@@<writerId>`) and the write-generation guard; it never contains
 * the `@@` slot separator.
 */
function nextWriterId(): string {
  return `${WRITER_BOOT_NONCE}-${++instanceCounter}`;
}

/** Debounce between the last edit and its save. */
const SAVE_DEBOUNCE_MS = 2000;

/** Retry delay after a failed save: 2 s, 4 s, then 8 s per attempt (capped). */
function retryDelayMs(attempt: number): number {
  return Math.min(2000 * 2 ** attempt, 8000);
}

/**
 * Consecutive failed attempts after which the automatic retry stops (2 + 4 +
 * 8 x 4 s, about 40 s). Each attempt re-reads and re-parses the whole data
 * file, so a persistent failure must not loop forever. The edits stay pending
 * and journaled; the next edit or forceSave (quit, close) tries again.
 */
const MAX_SAVE_RETRIES = 6;

function notifySaveRetriesStopped(): void {
  new Notice(
    'Windrose: this map could not be saved after several attempts, so automatic retries have stopped. ' +
    'Your changes are still in the open map, and in a crash-recovery copy when one can be stored. ' +
    'Keep the map open. The next edit tries to save again. See the developer console for details.',
    10_000
  );
}

/** A save currently being written (MEM-15: never write the same version twice). */
interface InFlightSave {
  version: number;
  data: MapData;
  promise: Promise<SaveMapResult>;
}

interface UseDebouncedSaveResult {
  saveStatus: SaveStatus;
  updateMapData: MapDataUpdater;
  forceSave: () => Promise<void>;
  markDeleted: () => void;
  /** True once a save was refused because another mount deleted the map. */
  mapDeleted: boolean;
  /** True after a real-edit save was refused as stale (see UseMapDataResult). */
  staleConflict: boolean;
  /** Dismiss the stale-conflict state (pair with a reload). */
  acknowledgeStaleConflict: () => void;
  /** This mount's save-writer id (also its journal slot owner). */
  writerId: string;
  /**
   * Apply a tree restored from the crash journal into this writer's slot.
   * Like updateMapData(data), and it also lets the landed save of that tree
   * (or any later one) drop the restored slot even if journaling it was
   * skipped (parallax wave-7 finding 4).
   */
  applyRestored: (data: MapData) => void;
  /**
   * Call before the user edits this view (pointer down on the map): another
   * view of this map holding unsaved edits saves them now and this view
   * continues from them, so its own edit is not refused as stale.
   */
  claimLatest: () => void;
}

/**
 * Tell the user what actually happened to edits refused as stale after their
 * pane closed (DATA-13). Only claims a recovery copy when one was stored.
 */
function notifyStaleUnmountConflict(kept: boolean): void {
  new Notice(
    'Windrose: your last changes to this map were not saved, because the map was changed in another pane or window first. ' +
    (kept
      ? 'A copy was kept. Windrose offers to restore it the next time you open this map.'
      : 'No recovery copy could be kept (the map is too large or storage is full), so those changes are lost.'),
    10_000
  );
}

function useDebouncedSave(
  app: App,
  mapId: MapId,
  setMapData: MapDataSetter,
  /**
   * Write generation this instance's tree is based on — set by useMapData at
   * load, advanced here on every successful save. Passed to saveMapData so a
   * tree that another mount has since overwritten is refused, not written.
   */
  baseGenRef: { current: number },
  /**
   * Re-read the store. Used to silently adopt the store when this mount's
   * base went stale without any real edit of its own (a sibling pane
   * restored a crash copy, or a cosmetic write was refused).
   */
  readStore?: StoreReader,
  /** Ask the tileset builder to rescan (an installed tree had folder tilesets the live map could not fill). */
  requestTilesetRebuild?: () => void
): UseDebouncedSaveResult {
  // Unsaved data: set by every edit, cleared ONLY when a save of that exact
  // version lands (or is refused as stale). A failed save keeps it, so the
  // retry, forceSave, the unmount flush and the shutdown registry all still
  // see it as pending (DATA-03).
  const [pendingData, setPendingData] = useState<MapData | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('Saved');
  const [staleConflict, setStaleConflict] = useState(false);
  // Raised when a save of this mount came back 'deleted': another mount
  // deleted the map this session (DATA-02).
  const [mapDeleted, setMapDeleted] = useState(false);
  const saveTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  // True once MAX_SAVE_RETRIES was hit and the user was told (reset by a landed save).
  const retriesStoppedRef = useRef(false);
  // The tree/version last written to this writer's journal slot, so a retry
  // (or a failure right after the pre-save journal) does not re-serialize an
  // unchanged payload (MEM-22). Reset whenever the slot is cleared.
  const lastJournalRef = useRef<{ data: MapData; version: number; ok: boolean } | null>(null);
  /** The tree of the last save that landed (identity), so it is never re-journaled. */
  const lastLandedRef = useRef<MapData | null>(null);
  // Bumped synchronously by every edit (and by delete/acknowledge to
  // invalidate in-flight bookkeeping). A save result only settles state when
  // its version is still the latest.
  const saveVersionRef = useRef<number>(0);
  const inFlightRef = useRef<InFlightSave | null>(null);
  const unmountedRef = useRef(false);
  // True while the pending data contains anything beyond cosmetic view-state
  // changes. Decides the UX of a stale refusal: real edits block behind the
  // conflict panel; a refused pan/zoom write is dropped silently.
  const hasRealEditRef = useRef(false);
  // A journal-restored tree handed to applyRestored, until its edit lands in
  // updateMapData; then the edit version it got. A landed save of that
  // version or later contains the restored edits, so it may drop the
  // restored slot (whose sentinel version no landed save ever clears).
  const restoredTreeRef = useRef<MapData | null>(null);
  const restoreVersionRef = useRef<number | null>(null);
  // Resurrection guard: once the map is deleted, no save may ever fire again for
  // this instance. A trailing autosave (debounce timer, unmount flush, or
  // forceSave) would otherwise rewrite the deleted entry. Every save path
  // checks this ref before writing; saveMapData also refuses tombstoned ids.
  const deletedRef = useRef(false);
  // Set by claimLatest until the handed-over tree's save settles: saves of
  // this view wait for it, then use the generation it landed at.
  const awaitBaseRef = useRef<Promise<void> | null>(null);

  // Per-instance id: keys the shutdown registry below AND identifies this
  // mount as the writer in saveMapData's generation registry, so an instance
  // is never refused as stale against its own previous write.
  const instanceIdRef = useRef<string>('');
  if (instanceIdRef.current === '') instanceIdRef.current = nextWriterId();

  // Latest values for callbacks that must stay stable (unmount flush,
  // shutdown registry, retry timer).
  const flushRef = useRef({ app, mapId, pendingData });
  flushRef.current = { app, mapId, pendingData };
  const readStoreRef = useRef(readStore);
  readStoreRef.current = readStore;
  const requestTilesetRebuildRef = useRef(requestTilesetRebuild);
  requestTilesetRebuildRef.current = requestTilesetRebuild;

  /**
   * Adopt the store's tree and generation, but only while this mount has
   * nothing of its own to lose: no real edit, no pending tree (unless the
   * caller is dropping it: a stale refusal), and no edit made while the read
   * was in flight. A pending cosmetic tree is left to save; its refusal
   * adopts then. `keepView` keeps this mount's own pan/zoom: following a
   * sibling's save must not move a view the user is looking at.
   */
  const adoptStore = (droppingPending: boolean, keepView = false): void => {
    const read = readStoreRef.current;
    if (read == null || deletedRef.current || unmountedRef.current || hasRealEditRef.current) return;
    if (!droppingPending && flushRef.current.pendingData != null) return;
    const since = saveVersionRef.current;
    void read().then((loaded) => {
      if (loaded == null || deletedRef.current || unmountedRef.current) return;
      if (hasRealEditRef.current || saveVersionRef.current !== since) return;
      baseGenRef.current = loaded.generation;
      // The store tree's folder tile lists are stripped: carry the live ones.
      setMapData((prev) => {
        const { data: carried, needsRebuild } = carryLiveTileLists(loaded.data, prev);
        if (needsRebuild) requestTilesetRebuildRef.current?.();
        const data = keepView && prev?.viewState != null ? { ...carried, viewState: prev.viewState } : carried;
        lastLandedRef.current = data;
        return data;
      });
    });
  };
  const adoptStoreRef = useRef(adoptStore);
  adoptStoreRef.current = adoptStore;

  /** Journal `data` into this writer's live slot, skipping an unchanged re-write. */
  const journalNow = (data: MapData, version: number): boolean => {
    // The exact tree already landed on disk: nothing to protect, and the
    // stringify/deflate cost is skipped (wave-5 finding 11).
    if (data === lastLandedRef.current) return true;
    const last = lastJournalRef.current;
    if (last != null && last.ok && last.data === data && last.version === version) return true;
    const ok = journalPending(flushRef.current.app, flushRef.current.mapId, data, { writerId: instanceIdRef.current, version });
    lastJournalRef.current = { data, version, ok };
    return ok;
  };

  /** Drop this writer's live journal slot (conditioned on `upToVersion` when given). */
  const clearOwnJournal = (upToVersion?: number, keepRestored = false): void => {
    clearJournal(flushRef.current.app, flushRef.current.mapId, { writerId: instanceIdRef.current, upToVersion, keepRestored });
    lastJournalRef.current = null;
  };

  const clearTimers = (): void => {
    if (saveTimerRef.current != null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (retryTimerRef.current != null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  };

  /**
   * The one save path shared by the debounce timer, the failure retry and
   * forceSave (DUP-16). Owns the result state machine: saved / stale / failed,
   * and the version-race check.
   */
  const commitSaveRef = useRef<(data: MapData, version: number) => Promise<void>>(async () => {});
  commitSaveRef.current = async (data: MapData, version: number): Promise<void> => {
    if (deletedRef.current) return;

    // MEM-15: this exact version is already being written — wait for that
    // write instead of queueing a second copy of the same tree.
    const inflight = inFlightRef.current;
    if (inflight != null && inflight.version === version) {
      try {
        await inflight.promise;
      } catch {
        /* the owner of that write settles it */
      }
      return;
    }

    // DATA-05: journal synchronously BEFORE every save, so a crash, kill or
    // power loss during the async write leaves a recoverable copy. Cleared
    // by settleResult once this version lands.
    journalNow(data, version);

    // This view continued from another view's unsaved tree (claimLatest):
    // write against the generation that tree lands at, not the older base.
    if (awaitBaseRef.current != null) await awaitBaseRef.current;
    if (deletedRef.current) return;

    if (!unmountedRef.current) setSaveStatus('Saving...');
    const promise = saveMapData(app, mapId, data, baseGenRef.current, instanceIdRef.current);
    inFlightRef.current = { version, data, promise };
    let result: SaveMapResult;
    try {
      result = await promise;
    } catch (e) {
      // saveMapData resolves 'failed' rather than rejecting today; a future
      // rejection must still go through the retry/journal path.
      console.error('[Windrose] Save rejected unexpectedly:', e);
      result = { status: 'failed' };
    } finally {
      if (inFlightRef.current?.promise === promise) inFlightRef.current = null;
    }
    settleResult(result, version, data);
  };

  /**
   * Shut every save path for this instance (map deleted). Shared by the
   * deleting instance (markDeleted) and by any other mount whose save comes
   * back 'deleted'. The journal goes too: an entry for a deleted map would
   * offer to resurrect it on the next load (after a restart the tombstone is
   * gone) — including a "keep for later" entry.
   */
  const shutForDeletion = (): void => {
    deletedRef.current = true;
    clearJournal(flushRef.current.app, flushRef.current.mapId, { includeKept: true });
    lastJournalRef.current = null;
    clearTimers();
    // Invalidate any in-flight save's completion bookkeeping and drop pending
    // data so nothing re-enqueues after the delete.
    saveVersionRef.current++;
    retryAttemptRef.current = 0;
    hasRealEditRef.current = false;
    if (unmountedRef.current) return;
    setPendingData(null);
    setStaleConflict(false);
  };
  const shutForDeletionRef = useRef(shutForDeletion);
  shutForDeletionRef.current = shutForDeletion;

  /** Apply one save result to refs, journal and UI state. */
  const settleResult = (result: SaveMapResult, version: number, data: MapData): void => {
    const a = flushRef.current.app;
    const m = flushRef.current.mapId;
    const writerId = instanceIdRef.current;

    if (result.status === 'deleted') {
      // DATA-02: terminal. Nothing was written and nothing ever will be: no
      // retry, no "Saved". Surface the deletion so the UI swaps the canvas for
      // its "Map deleted" panel (this mount did not run the delete).
      const wasDeleted = deletedRef.current;
      shutForDeletion();
      if (!wasDeleted && !unmountedRef.current) {
        setSaveStatus('Save failed');
        setMapDeleted(true);
      }
      return;
    }

    if (result.status === 'saved') {
      baseGenRef.current = result.generation;
      lastLandedRef.current = data;
      // Only this writer's slot, and only if no newer edit was journaled
      // since (an unmount flush may have journaled a newer tree).
      clearOwnJournal(version);
      // The restored tree (or a descendant) is on disk now: a restored copy
      // still sitting in the slot (its journalNow was skipped) is obsolete.
      if (restoreVersionRef.current != null && version >= restoreVersionRef.current) {
        dropRestoredSlot(a, m, writerId);
        restoreVersionRef.current = null;
      }
      // Other mounted views of this map loaded the store before this write:
      // the ones without edits of their own follow it.
      notifySaveLanded(m, writerId);
    } else if (result.status === 'stale') {
      if (unmountedRef.current && hasRealEditRef.current) {
        // DATA-13: nobody is left to show the conflict panel. Set the
        // journal entry aside instead of deleting real edits silently.
        // Only move what was just written: if journaling was skipped
        // (oversized, quota) the live slot may hold an OLDER tree, which
        // must not be set aside as if it were these edits.
        if (journalNow(data, version)) {
          notifyStaleUnmountConflict(moveJournalToConflict(a, m, writerId) === 'moved');
          lastJournalRef.current = null;
        } else {
          clearOwnJournal(undefined, true);
          notifyStaleUnmountConflict(false);
        }
      } else {
        // NEVER leave a refused stale tree in the journal — restoring it on
        // next load would be a user-consented whole-entry clobber. A copy
        // restored into this slot after the refused save was dispatched is
        // not that tree: it stays (parallax wave-6 finding 3).
        clearOwnJournal(undefined, true);
      }
    } else {
      // DATA-03: the edits now exist only in memory. Make sure the journal
      // holds the newest unsaved tree (a later edit may have superseded the
      // one journaled before this save; an unchanged tree is not rewritten).
      const newest = flushRef.current.pendingData;
      if (newest != null && newest !== data) journalNow(newest, saveVersionRef.current);
      else journalNow(data, version);
    }

    if (deletedRef.current || unmountedRef.current) return;
    const isLatest = saveVersionRef.current === version;

    if (result.status === 'stale') {
      // Retrying is pointless (every retry is based on the same stale
      // tree); drop the pending write. Real edits escalate to the
      // conflict panel; a cosmetic-only refusal stays silent.
      clearTimers();
      retryAttemptRef.current = 0;
      setPendingData(null);
      if (hasRealEditRef.current) {
        setSaveStatus('Save failed');
        setStaleConflict(true);
      } else {
        // Nothing of the user's was refused (a cosmetic write, or a sibling
        // pane restored a crash copy): no conflict panel, follow the store.
        setSaveStatus('Saved');
        adoptStoreRef.current(true);
      }
      return;
    }

    if (result.status === 'failed') {
      if (isLatest) {
        // Keep pendingData and retry with backoff, up to MAX_SAVE_RETRIES.
        setSaveStatus('Save failed');
        if (retryAttemptRef.current < MAX_SAVE_RETRIES) {
          scheduleRetry(version);
        } else if (!retriesStoppedRef.current) {
          retriesStoppedRef.current = true;
          notifySaveRetriesStopped();
        }
      }
      return;
    }

    retryAttemptRef.current = 0;
    retriesStoppedRef.current = false;
    if (isLatest) {
      setSaveStatus('Saved');
      setPendingData(null);
      hasRealEditRef.current = false;
    } else {
      setSaveStatus('Unsaved changes');
    }
  };

  const scheduleRetry = (version: number): void => {
    if (retryTimerRef.current != null) window.clearTimeout(retryTimerRef.current);
    const delay = retryDelayMs(retryAttemptRef.current);
    retryAttemptRef.current++;
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      if (deletedRef.current || unmountedRef.current) return;
      if (saveVersionRef.current !== version) return; // a newer edit owns the next save
      const data = flushRef.current.pendingData;
      if (data == null) return;
      void commitSaveRef.current(data, version);
    }, delay);
  };

  useEffect(() => {
    if (!pendingData || deletedRef.current) return undefined;

    if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
    // A new edit supersedes any pending failure retry; the debounced save
    // below carries it, with a fresh retry budget (wave-5 finding 7: after
    // the cap, a later edit's failed save otherwise got no retry at all).
    if (retryTimerRef.current != null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retryAttemptRef.current = 0;
    retriesStoppedRef.current = false;

    const currentVersion = saveVersionRef.current;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void commitSaveRef.current(pendingData, currentVersion);
    }, SAVE_DEBOUNCE_MS);

    return () => {
      if (saveTimerRef.current != null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [pendingData]);

  // Flush any pending save when the component unmounts. This MUST be an
  // unmount-only effect (empty deps, latest values via refs): with pendingData
  // in the dependency array the cleanup ran on EVERY pendingData change,
  // firing an immediate un-debounced full-file save per pan/draw event —
  // measured at up to ~47 one-megabyte saves per second during a drag-pan,
  // each one also a sync upload every other device had to ingest.
  //
  // Unmount flush body, refreshed every render so the unmount-only effect
  // below always runs the latest closure.
  const flushOnUnmountRef = useRef<() => void>(() => undefined);
  flushOnUnmountRef.current = (): void => {
    const { app: a, mapId: m, pendingData: pd } = flushRef.current;
    clearTimers();
    // pendingData is non-null exactly while edits are unconfirmed: waiting
    // on the debounce, in flight, or after a failed save (DATA-03).
    if (pd == null || deletedRef.current) return;

    // Journal FIRST and synchronously: the unmount flush is unawaited by
    // construction (cleanup functions can't be async), so if the event loop
    // dies before the vault write finishes, the journal is the only record.
    journalNow(pd, saveVersionRef.current);

    // MEM-15: the same tree is already being written; its completion
    // (settleResult) clears or sets aside the journal entry above.
    const inflight = inFlightRef.current;
    if (inflight != null && inflight.data === pd) return;

    const version = saveVersionRef.current;
    void saveMapData(a, m, pd, baseGenRef.current, instanceIdRef.current).then(
      (res) => settleResult(res, version, pd),
      () => undefined
    );
  };

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      flushOnUnmountRef.current();
    };
  }, []);

  const updateMapData: MapDataUpdater = useCallback((updaterOrData, options) => {
    setMapData((prev) => {
      if (!prev) return prev;
      const newData = typeof updaterOrData === 'function'
        ? updaterOrData(prev)
        : updaterOrData;
      // A no-op (e.g. a write aimed at a sub-hex level that vanished returns
      // the same root) is not an edit: no real-edit flag, no version bump, no
      // save, so it can never raise a stale-conflict panel (parallax wave-6 #6).
      if (newData === prev) return prev;
      if (options?.cosmetic !== true) hasRealEditRef.current = true;
      // Version bumps synchronously with the edit, so a save that completes
      // before the debounce effect re-runs can never mistake itself for the
      // latest and drop this edit.
      saveVersionRef.current++;
      if (newData === restoredTreeRef.current) {
        restoredTreeRef.current = null;
        restoreVersionRef.current = saveVersionRef.current;
      }
      setPendingData(newData);
      setSaveStatus('Unsaved changes');
      return newData;
    });
  }, [setMapData]);

  // The deleting instance: the caller shows its own deleted state (in-note
  // panel, or the full-pane picker), so mapDeleted is not raised here.
  const markDeleted = useCallback((): void => {
    shutForDeletionRef.current();
    // Settle the status too — an in-flight save would otherwise leave it
    // frozen at 'Saving...' (its completion is a no-op once deleted).
    setSaveStatus('Saved');
  }, []);

  // Dismiss the stale-conflict block (the caller reloads alongside). Pending
  // stale data is dropped — it is exactly what must not be written.
  const acknowledgeStaleConflict = useCallback((): void => {
    setStaleConflict(false);
    hasRealEditRef.current = false;
    saveVersionRef.current++;
    clearTimers();
    retryAttemptRef.current = 0;
    setPendingData(null);
    setSaveStatus('Saved');
  }, []);

  const forceSave = useCallback(async (): Promise<void> => {
    if (deletedRef.current) return;
    const pd = flushRef.current.pendingData;
    if (pd == null) {
      // Nothing unsaved, but a write may still be landing: let callers (quit
      // hold) wait for it rather than return early.
      const inflight = inFlightRef.current;
      if (inflight != null) await inflight.promise;
      return;
    }
    clearTimers();
    await commitSaveRef.current(pd, saveVersionRef.current);
  }, []);

  // Shutdown registry: quit, view close and plugin unload all need to reach
  // every mounted map's pending edits. The refs keep the registration stable
  // (register once on mount) while still exposing the latest closure.
  const forceSaveRef = useRef(forceSave);
  forceSaveRef.current = forceSave;

  useEffect(() => {
    const id = instanceIdRef.current;
    registerSaveInstance(id, {
      getPending: () => {
        const { mapId: m, pendingData: pd } = flushRef.current;
        if (!pd || deletedRef.current) return null;
        return { mapId: m, data: pd, writerId: id, version: saveVersionRef.current };
      },
      flush: async () => { await forceSaveRef.current(); },
      handOff: (m) => handOffRef.current(m),
    });
    return () => unregisterSaveInstance(id);
  }, []);

  // Hand this view's unsaved tree to another view of the map that is about to
  // be edited, saving it now instead of after the debounce.
  const handOffRef = useRef<(m: string) => { data: MapData; landed: Promise<number | null> } | null>(() => null);
  handOffRef.current = (m: string) => {
    // Only real edits are worth handing over, and only ones whose save would
    // land: a tree built on an older store than the latest write would undo
    // that write in the claiming view. Refused here, it raises the conflict
    // panel in this view instead.
    if (m !== flushRef.current.mapId || deletedRef.current || !hasRealEditRef.current) return null;
    if (isStaleBase(m, baseGenRef.current, instanceIdRef.current)) return null;
    const data = flushRef.current.pendingData ?? inFlightRef.current?.data ?? null;
    if (data == null) return null;
    const landed = forceSaveRef.current().then(
      () => (lastLandedRef.current === data ? baseGenRef.current : null),
      () => null
    );
    return { data, landed };
  };

  const claimLatestView = useCallback((): void => {
    // Edits of this view's own, or a write of it still landing: continuing
    // from another tree would drop or race them; the conflict panel decides.
    if (deletedRef.current || unmountedRef.current || hasRealEditRef.current || inFlightRef.current != null) return;
    const handOff = claimLatest(flushRef.current.mapId, instanceIdRef.current);
    if (handOff == null) return;
    // A pending pan/zoom of this view belongs to the older tree: drop it (the
    // view itself is kept below and saves with the next edit).
    if (flushRef.current.pendingData != null) {
      clearTimers();
      setPendingData(null);
      setSaveStatus('Saved');
    }
    // Invalidates an adoptStore read in flight (it would install the older store).
    saveVersionRef.current++;
    setMapData((prev) => (prev?.viewState != null ? { ...handOff.data, viewState: prev.viewState } : handOff.data));
    const wait = handOff.landed.then((generation) => {
      if (generation != null && generation > baseGenRef.current) baseGenRef.current = generation;
    }).finally(() => {
      if (awaitBaseRef.current === wait) awaitBaseRef.current = null;
    });
    awaitBaseRef.current = wait;
  }, [setMapData, baseGenRef]);

  // Another view's save of this map landed: this mount's base predates it.
  // Follow the store unless the user edited here.
  useEffect(() => onSaveLanded((landedMapId, landedWriterId) => {
    if (landedWriterId === instanceIdRef.current || landedMapId !== flushRef.current.mapId) return;
    adoptStoreRef.current(false, true);
  }), []);

  const applyRestored = useCallback((data: MapData): void => {
    // A journal copy is in store form (folder tile lists stripped): carry the
    // live lists, or ask the builder to rescan when nothing live matches.
    updateMapData((prev) => {
      const { data: carried, needsRebuild } = carryLiveTileLists(data, prev);
      if (needsRebuild) requestTilesetRebuildRef.current?.();
      restoredTreeRef.current = carried;
      return carried;
    });
  }, [updateMapData]);

  return { saveStatus, updateMapData, forceSave, markDeleted, mapDeleted, staleConflict, acknowledgeStaleConflict, writerId: instanceIdRef.current, applyRestored, claimLatest: claimLatestView };
}

export { useDebouncedSave, retryDelayMs, MAX_SAVE_RETRIES, nextWriterId, WRITER_BOOT_NONCE };
