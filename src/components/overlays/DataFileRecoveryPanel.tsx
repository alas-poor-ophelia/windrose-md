/**
 * DataFileRecoveryPanel.tsx
 *
 * Blocking panel rendered INSTEAD of the canvas when the map data file exists
 * but cannot be read. No canvas means no edits, so nothing can overwrite a file
 * whose contents are in an unknown state.
 *
 * Offers the one safe repair we can perform automatically: restore the newest
 * usable `.bak` slot written by saveMapData's rotation. The unreadable file is
 * always preserved alongside first — this panel never destroys evidence.
 */

import type { VNode } from 'preact';

import { Notice } from 'obsidian';
import { useCallback, useEffect, useState } from 'preact/hooks';

import { useApp } from '../../context/AppContext';
import { createEmptyDataFile, findBestBackup, restoreFromBackup } from '../../persistence/fileOperations';
import type { DataFileBackup } from '../../persistence/fileOperations';
import { ConfirmModal } from '../../settings/modals/ConfirmModal';

interface DataFileRecoveryPanelProps {
  /** Vault path of the unreadable data file. */
  dataPath: string;
  /**
   * 'schema': the map needs a newer or fixed plugin version. The file itself
   * is fine, so no backup restore is offered (it would discard recent edits
   * and not help). 'missing': the configured file does not exist (DATA-08);
   * offers a re-check, a user-confirmed backup restore or empty store, and
   * never auto-creates.
   * Default 'unreadable'.
   */
  kind?: 'unreadable' | 'schema' | 'missing';
  /**
   * kind 'missing' only: where a same-named store was found outside the
   * configured folder (MapDataFileMissingError.foundAt). Shown so the user
   * can move it back instead of starting an empty store.
   */
  foundAt?: string | null;
  /** Reload the map data after a successful restore. Omitted → the user is told to reopen. */
  onRestored?: () => void;
}

type ProbeState = 'probing' | 'found' | 'none';

const DataFileRecoveryPanel = ({ dataPath, kind = 'unreadable', foundAt = null, onRestored }: DataFileRecoveryPanelProps): VNode => {
  const app = useApp();
  const [probe, setProbe] = useState<ProbeState>('probing');
  const [backup, setBackup] = useState<DataFileBackup | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (kind === 'schema') return undefined;
    let cancelled = false;
    void findBestBackup(app).then((found) => {
      if (cancelled) return;
      setBackup(found);
      setProbe(found != null ? 'found' : 'none');
    });
    return () => { cancelled = true; };
  }, [app, kind]);

  const handleRestore = useCallback(async (): Promise<void> => {
    if (backup == null || busy) return;
    setBusy(true);
    try {
      const when = backup.mtime > 0 ? new Date(backup.mtime).toLocaleString() : 'an unknown time';
      const maps = backup.mapCount === 1 ? '1 map' : `${String(backup.mapCount)} maps`;
      const confirmed = await new ConfirmModal(app, {
        message: kind === 'missing'
          ? [
            `Restore the backup from ${when}? It contains ${maps}.`,
            `Windrose writes it to ${dataPath}. Changes made after the backup are not restored.`,
            'If this vault syncs, first make sure your existing data file is not still downloading.',
          ].join('\n')
          : [
            `Restore the backup from ${when}? It contains ${maps}.`,
            'This replaces the data file for every map, so changes made after the backup are not restored.',
            `Windrose first saves the unreadable file as ${dataPath}.corrupt-<timestamp>.`,
          ].join('\n'),
        confirmText: 'Restore backup',
        cancelText: 'Cancel',
      }).openAndGetValue();
      if (!confirmed) return;

      const result = await restoreFromBackup(app, backup);
      if (!result.ok) {
        new Notice('The backup could not be restored. See the developer console for details.', 10_000);
        return;
      }
      if (onRestored != null) {
        new Notice('Backup restored.');
        onRestored();
      } else {
        new Notice('Backup restored. Reopen the map to load it.', 10_000);
      }
    } finally {
      setBusy(false);
    }
  }, [app, backup, busy, dataPath, kind, onRestored]);

  const handleCreate = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const confirmed = await new ConfirmModal(app, {
        message: [
          `Create a new empty data file at ${dataPath}?`,
          'If this vault syncs, first make sure your existing data file is not still downloading. Otherwise the empty file could overwrite it.',
        ].join('\n'),
        confirmText: 'Create',
        cancelText: 'Cancel',
      }).openAndGetValue();
      if (!confirmed) return;
      if (!(await createEmptyDataFile(app))) {
        new Notice('The data file was not created. A file may already exist at that path.', 10_000);
      }
      if (onRestored != null) onRestored();
      else new Notice('Reopen the map to load it.', 10_000);
    } finally {
      setBusy(false);
    }
  }, [app, busy, dataPath, onRestored]);

  if (kind === 'missing') {
    return (
      <div className="windrose-loading">
        <p>The map data file was not found. Editing is disabled so that a new file cannot overwrite your maps.</p>
        <p><code>{dataPath}</code></p>
        {foundAt != null && foundAt !== ''
          ? (
            <p className="windrose-datafile-found-at">
              A data file with this name was found at <code>{foundAt}</code>. Move it back to <code>{dataPath}</code>, or create a new data file here.
            </p>
          )
          : <p>If the file was moved or is still syncing, put it back and check again. If it was deleted, restore the latest backup below. Otherwise create a new empty data file here.</p>}
        {backup != null && (
          <p>Latest backup: {backup.mtime > 0 ? new Date(backup.mtime).toLocaleString() : 'unknown date'}, {backup.mapCount === 1 ? '1 map' : `${String(backup.mapCount)} maps`}.</p>
        )}
        {probe === 'none' && <p>No backup was found.</p>}
        <p>
          <button className="mod-cta" disabled={busy} onClick={() => { onRestored?.(); }}>
            Check again
          </button>
          {' '}
          {backup != null && (
            <>
              <button disabled={busy} onClick={() => { void handleRestore(); }}>
                Restore from backup
              </button>
              {' '}
            </>
          )}
          <button disabled={busy} onClick={() => { void handleCreate(); }}>
            Create a new data file here
          </button>
        </p>
      </div>
    );
  }

  if (kind === 'schema') {
    return (
      <div className="windrose-loading">
        <p>This version of Windrose cannot open this map. The map was saved by a newer version, or this version has a bug. Editing is disabled so that the map is not changed.</p>
        <p>The data file is not damaged. Update Windrose, then reload Obsidian.</p>
      </div>
    );
  }

  return (
    <div className="windrose-loading">
      <p>The map data file could not be read. Editing is disabled so that nothing overwrites it.</p>
      <p><code>{dataPath}</code></p>
      <p>Restore the latest backup below. Or repair the file yourself, then reload Obsidian.</p>
      <p>
        <button
          className="mod-cta"
          disabled={probe !== 'found' || busy}
          onClick={() => { void handleRestore(); }}
        >
          Restore from backup
        </button>
      </p>
      {probe === 'none' && <p>No usable backup found. Repair the file yourself, or replace it with a copy from your own backup or sync history, then reload Obsidian.</p>}
    </div>
  );
};

export { DataFileRecoveryPanel };
