import type { App } from 'obsidian';
import { Notice } from 'obsidian';
import { scanTilesetFolder } from '../../assets/tilesetOperations';
import { runImportDetectionPass } from '../../assets/importDetectionPass';
import {
  ensureTileMetadataLoaded,
  isTileMetadataCorrupt,
  commitTileMetadataDelta,
} from '../../persistence/tileMetadata';

// folderDetection.ts
// Auto-detection for folder-added tilesets, used by the declarative tile
// set definitions (settingDefinitionLists.ts).

/** Debounce before a committed folder path triggers auto-detection. */
const FOLDER_DETECT_DEBOUNCE_MS = 1200;

const detectionInFlight = new Set<string>();

/**
 * Auto-detection for folder-added tilesets — the folder path's "import
 * moment", mirroring what the Dungeondraft import does for packs. Without
 * this, folder sets only ever get signals from the tile browser's idle scan
 * and never get render-mode/footprint predictions at all.
 */
async function runFolderDetection(app: App, rawPath: string): Promise<void> {
  const folder = rawPath.trim().replace(/\/+$/, '');
  if (folder === '' || detectionInFlight.has(folder)) return;
  detectionInFlight.add(folder);
  try {
    const tiles = await scanTilesetFolder(app, folder);
    if (tiles.length === 0) return;

    // Snapshot of the shared store; only the scan's delta is merged back.
    const metadata = await ensureTileMetadataLoaded(app);
    if (isTileMetadataCorrupt()) return;
    // Import-moment guard (2026-06-09 RCA): prior metadata for any tile in
    // the folder means this set was known before — and may have placements —
    // so render-mode predictions are withheld; signals/depth/span are safe.
    const hasPrior = tiles.some(t => metadata[t.vaultPath] != null);
    const scanCount = tiles.filter(t => {
      const e = metadata[t.vaultPath];
      return e?.alphaCoverage == null || e?.srcW == null;
    }).length;

    const progress = scanCount > 0
      ? new Notice(`Windrose: scanning ${scanCount} ${scanCount === 1 ? 'tile' : 'tiles'} in "${folder}"…`, 0)
      : null;
    try {
      const { metadata: next, stats } = await runImportDetectionPass(app, tiles, metadata, {
        applyRenderMode: !hasPrior,
        onScanProgress: (done, total) => {
          progress?.setMessage(`Windrose: scanning tiles, ${done} of ${total}…`);
        },
      });
      if (stats.scanned + stats.depth + stats.region + stats.spans === 0) return;
      if (!await commitTileMetadataDelta(app, metadata, next)) return;
      new Notice(
        `Tile set "${folder}" scanned. Images read: ${stats.scanned}. Tiles given a stratum: ${stats.depth}. ` +
        `Tiles set to draw as a seamless texture: ${stats.region}. Tiles given a size in cells: ${stats.spans}.`,
      );
    } finally {
      progress?.hide();
    }
  } catch (e) {
    console.error('[Windrose] Folder tile detection failed:', folder, e);
  } finally {
    detectionInFlight.delete(folder);
  }
}

export { runFolderDetection, FOLDER_DETECT_DEBOUNCE_MS };
