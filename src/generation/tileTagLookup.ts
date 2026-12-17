import type { App } from 'obsidian';
import type { PluginSettings } from '#types/settings/settings.types';
import { buildTilesetsFromSettings } from '../assets/tilesetOperations';
import { ensureTileMetadataLoaded, getAllTags } from '../persistence/tileMetadata';
import type { TileChoice } from './hexWorldGenerator';

/**
 * Tag or tile file name (lower case, no extension) to the tiles it names,
 * across the registered tilesets.
 */
async function buildTileTagLookup(app: App, settings: PluginSettings): Promise<(tag: string) => readonly TileChoice[]> {
  const [{ tilesets }, metadata] = await Promise.all([
    buildTilesetsFromSettings(app, settings),
    ensureTileMetadataLoaded(app),
  ]);
  const byTag = new Map<string, TileChoice[]>();
  for (const tileset of tilesets) {
    for (const entry of tileset.tiles) {
      const fileName = entry.filename.replace(/\.[^.]+$/, '');
      for (const name of new Set([...getAllTags(entry, metadata), fileName].map(n => n.trim().toLowerCase()))) {
        let list = byTag.get(name);
        if (list == null) byTag.set(name, list = []);
        list.push({ tilesetId: tileset.id, tileId: entry.id });
      }
    }
  }
  return (tag) => byTag.get(tag) ?? [];
}

export { buildTileTagLookup };
