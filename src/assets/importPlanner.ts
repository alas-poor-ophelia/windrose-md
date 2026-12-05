/**
 * importPlanner.ts
 *
 * Pure engines behind the "Add tiles" import wizard:
 *   - step ② "Map folders → tiers": aggregate per-tile depth predictions into
 *     one confident-or-check tier vote per subfolder.
 *   - step ③ "Tags": mine candidate tags from filenames with counts, matched
 *     paths, and a sample filename for the highlight row.
 *
 * Both are pure functions over TileEntry[] so the wizard modal stays a thin
 * shell and the logic is unit-testable.
 */

import type { TileEntry, TileLayerRole } from '#types/tiles/tile.types';
import { predictDepthTier, extractTokens } from './depthPredictor';
import { NOISE } from './categoryMerge';

/** Winning tier's mean confidence must reach this for the 'auto' badge. */
const TIER_AUTO_THRESHOLD = 0.3;
/** A mined tag must match at least this many tiles to be suggested. */
const TAG_MIN_COUNT = 2;
/** Cap on suggestions so a 3000-file pack doesn't produce a wall of rows. */
export const TAG_MAX_SUGGESTIONS = 30;
/** Tokens shorter than this are variant letters/particles, not tags. */
const TAG_MIN_LENGTH = 3;

export interface FolderTierRow {
  /** Unique row key: the category, or category + tier for a share of a mixed folder. */
  key: string;
  /** Raw category path as scanned ('' for files at the folder root). */
  category: string;
  /** Human display path: 'Floors / Stone' ('(root)' for loose files). */
  displayPath: string;
  tileCount: number;
  /** Confidence-weighted majority vote across the folder's tiles. */
  tier: TileLayerRole;
  /** True when the vote is confident; false renders the 'check' badge. */
  auto: boolean;
  /** Vault paths in this row — Finish applies the chosen tier to these. */
  paths: string[];
  /**
   * Set when the folder is mixed and this row is the share of it whose
   * tiles were each guessed `tier` from their own name (splitMixedFolders).
   */
  mixed?: { folderTileCount: number; sample: string };
}

/** A mixed folder is split only when it has at least this many tiles. */
const MIXED_MIN_TILES = 8;
/** A folder whose largest per-tile tier share is below this is mixed. */
const MIXED_MAX_MAJORITY = 0.6;

/** Overlays drawn over a whole cell: river, road, coastline, edge pieces. */
const OVERLAY_WORDS = new Set([
  'river', 'rivers', 'stream', 'road', 'roads', 'path', 'paths', 'trail', 'trails',
  'coast', 'coastline', 'shore', 'beach', 'ford',
]);
/** Edge direction suffixes ("River 11 SE"): the piece runs to that edge. */
const DIRECTION_WORDS = new Set(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
/** Markers drawn on top of everything: banners, pins, labels, map icons. */
const MARKER_WORDS = new Set([
  'banner', 'banners', 'pin', 'pins', 'flag', 'flags', 'title', 'label', 'labels',
  'marker', 'markers', 'icon', 'icons', 'cloud', 'clouds',
]);
/** Words naming whole-cell art ("Hex - Base (lush)"). */
const WHOLE_CELL_WORDS = new Set(['hex', 'hexes', 'base']);

/** Lower-case letter-only words of a name: "Hex - River 11 SE" -> hex, river, se. */
function nameWords(name: string): string[] {
  return name.replace(/\.[^.]*$/, '').toLowerCase().split(/[^a-z]+/).filter(w => w !== '');
}

/**
 * One tile's tier guessed from its filename and pack tags, for a folder that
 * mixes tiers (a pack that keeps everything in one folder). Overlays outrank
 * the whole-cell word ("Hex - River 11 SE" is a river over a base hex, so it
 * must not share the base's tier), markers sit on top, whole-cell art is
 * terrain; anything else falls back to predictDepthTier on the filename.
 * With `wholeCellNamed` (the folder names its whole-cell art, "Hex - ..."),
 * Terrain is kept for that art: another tile the filename calls ground
 * ("Lake", a stamp) becomes Props so it stacks instead of replacing.
 */
export function suggestTileTier(
  tile: TileEntry,
  wholeCellNamed = false,
): { tier: TileLayerRole; confidence: number } {
  const words = nameWords(tile.filename);
  const tagWords = (tile.tags ?? []).flatMap(nameWords);
  const last = words[words.length - 1];
  if (words.some(w => OVERLAY_WORDS.has(w)) || (words.length > 1 && last != null && DIRECTION_WORDS.has(last))) {
    return { tier: 'structure', confidence: 0.6 };
  }
  if (words.some(w => MARKER_WORDS.has(w)) || tagWords.some(w => MARKER_WORDS.has(w))) {
    return { tier: 'decoration', confidence: 0.6 };
  }
  if (words.some(w => WHOLE_CELL_WORDS.has(w))) {
    return { tier: 'ground', confidence: 0.6 };
  }
  // Filename only: pack-wide tags ("World Map Hex Tiles") say nothing about one tile.
  const byName = predictDepthTier({ ...tile, tags: undefined, category: undefined }, undefined);
  if (byName.confidence === 0 || (wholeCellNamed && byName.tier === 'ground')) {
    return { tier: 'props', confidence: byName.confidence };
  }
  return byName;
}

function namesWholeCell(tile: TileEntry): boolean {
  return nameWords(tile.filename).some(w => WHOLE_CELL_WORDS.has(w));
}

/**
 * Group tiles by subfolder category and vote a depth tier per folder.
 * Rows come back in scan order (stable for the wizard's table). A mixed
 * folder (the only folder, or one with no clear majority tier) is split
 * into one row per tier guessed tile by tile (suggestTileTier), so a pack
 * that keeps base tiles, overlays and markers in one folder still lands
 * them on different tiers; each row stays overridable.
 */
export function aggregateFolderTiers(tiles: TileEntry[]): FolderTierRow[] {
  const groups = new Map<string, TileEntry[]>();
  for (const tile of tiles) {
    const key = tile.category ?? '';
    const group = groups.get(key);
    if (group != null) group.push(tile);
    else groups.set(key, [tile]);
  }

  const rows: FolderTierRow[] = [];
  for (const [category, group] of groups) {
    const split = splitMixedFolder(category, group, groups.size === 1);
    if (split != null) {
      rows.push(...split);
      continue;
    }
    const scores: Record<TileLayerRole, number> = {
      ground: 0, structure: 0, props: 0, decoration: 0,
    };
    for (const tile of group) {
      const { tier, confidence } = predictDepthTier(tile, undefined);
      scores[tier] += confidence;
    }
    let winner: TileLayerRole = 'props';
    let best = 0;
    for (const tier of Object.keys(scores) as TileLayerRole[]) {
      if (scores[tier] > best) {
        best = scores[tier];
        winner = tier;
      }
    }
    rows.push({
      key: category,
      category,
      displayPath: displayPathOf(category),
      tileCount: group.length,
      tier: winner,
      auto: best / group.length >= TIER_AUTO_THRESHOLD,
      paths: group.map(t => t.vaultPath),
    });
  }
  return rows;
}

function displayPathOf(category: string): string {
  return category === '' ? '(root)' : category.split('/').join(' / ');
}

/** Rows for a mixed folder, one per guessed tier (tier order), or null when it is not mixed. */
function splitMixedFolder(category: string, group: TileEntry[], onlyFolder: boolean): FolderTierRow[] | null {
  if (group.length < MIXED_MIN_TILES) return null;
  const byTier = new Map<TileLayerRole, { tiles: TileEntry[]; confidence: number }>();
  const wholeCellNamed = group.some(namesWholeCell);
  for (const tile of group) {
    const { tier, confidence } = suggestTileTier(tile, wholeCellNamed);
    const share = byTier.get(tier);
    if (share != null) { share.tiles.push(tile); share.confidence += confidence; }
    else byTier.set(tier, { tiles: [tile], confidence });
  }
  if (byTier.size < 2) return null;
  const majority = Math.max(...Array.from(byTier.values(), s => s.tiles.length)) / group.length;
  if (!onlyFolder && majority >= MIXED_MAX_MAJORITY) return null;
  const order: TileLayerRole[] = ['ground', 'structure', 'props', 'decoration'];
  return order.flatMap(tier => {
    const share = byTier.get(tier);
    if (share == null) return [];
    return [{
      key: category + '\u0000' + tier,
      category,
      displayPath: displayPathOf(category),
      tileCount: share.tiles.length,
      tier,
      auto: share.confidence / share.tiles.length >= TIER_AUTO_THRESHOLD,
      paths: share.tiles.map(t => t.vaultPath),
      mixed: { folderTileCount: group.length, sample: share.tiles[0].filename },
    }];
  });
}

export interface TagSuggestion {
  tag: string;
  /** Number of distinct tiles whose filename contains the token. */
  count: number;
  /** Vault paths of the matching tiles — apply writes the tag to these. */
  paths: string[];
  /** First matching filename, with the matched span for highlighting. */
  sample: { filename: string; start: number; length: number };
}

/**
 * Mine candidate tags from filenames: tokenize, drop noise/short/numeric
 * tokens and tokens the tile's own subfolder already supplies as folder
 * tags, then count distinct tiles per token.
 */
export function mineFilenameTags(tiles: TileEntry[]): TagSuggestion[] {
  const byTag = new Map<string, { paths: string[]; sample: TagSuggestion['sample'] }>();

  for (const tile of tiles) {
    // Tokens the tile already owns — via its subfolder (folderTags) or its
    // existing tags (pack tags for DD imports) — are redundant as mined
    // suggestions for THIS tile, but still countable from other tiles.
    const ownedTokens = new Set<string>();
    for (const segment of (tile.category ?? '').split('/')) {
      for (const tok of extractTokens(segment)) ownedTokens.add(tok);
    }
    for (const tag of tile.tags ?? []) {
      for (const tok of extractTokens(tag)) ownedTokens.add(tok);
    }

    const seen = new Set<string>();
    for (const tok of extractTokens(tile.filename)) {
      if (tok.length < TAG_MIN_LENGTH || NOISE.has(tok) || ownedTokens.has(tok)) continue;
      if (seen.has(tok)) continue;
      seen.add(tok);

      let entry = byTag.get(tok);
      if (entry == null) {
        const lower = tile.filename.toLowerCase();
        const start = lower.indexOf(tok);
        entry = { paths: [], sample: { filename: tile.filename, start, length: tok.length } };
        byTag.set(tok, entry);
      }
      entry.paths.push(tile.vaultPath);
    }
  }

  return Array.from(byTag.entries())
    .filter(([, e]) => e.paths.length >= TAG_MIN_COUNT)
    .sort((a, b) => b[1].paths.length - a[1].paths.length || a[0].localeCompare(b[0]))
    .slice(0, TAG_MAX_SUGGESTIONS)
    .map(([tag, e]) => ({ tag, count: e.paths.length, paths: e.paths, sample: e.sample }));
}
