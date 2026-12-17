/**
 * Terrain types of the hex world generator: a catalogue of concrete types
 * (forested hills, snowcapped mountains...) each described by a relief, a
 * cover and a paint color, plus which types are active and the neighbour
 * table between them. Pure data and validation, no Obsidian imports.
 *
 * Relief and cover only describe a type: they pick its tiles and its
 * default weights. The neighbour table is between concrete types, so it can
 * say that snow likes mountains and swamps refuse hills.
 */

// =============================================================================
// TYPES
// =============================================================================

const RELIEFS = ['water', 'shallows', 'flat', 'hills', 'mountain'] as const;
type Relief = typeof RELIEFS[number];

const COVERS = ['none', 'grass', 'farm', 'forest', 'evergreen', 'jungle', 'marsh', 'sand', 'snow'] as const;
type Cover = typeof COVERS[number];

interface TerrainType {
  id: string;
  label: string;
  relief: Relief;
  cover: Cover;
  color: string;
  /**
   * The tile drawn for this type: a tile tag, or a tile file name without
   * its extension (case ignored). Absent or unmatched: the relief and cover
   * tiles are stacked instead.
   */
  tile?: string;
}

/**
 * The generator's terrain setup, as saved in the plugin settings.
 * `weights[placed][candidate]`: the chance, in percent, that a hex next to a
 * placed `placed` hex becomes `candidate`. Only active types are drawn; a row
 * is read in proportion over the active types.
 */
interface TerrainSetup {
  types: TerrainType[];
  active: string[];
  weights: Record<string, Record<string, number>>;
}

// =============================================================================
// DEFAULT CATALOGUE
// =============================================================================

function terrain(id: string, label: string, relief: Relief, cover: Cover, color: string, tile?: string): TerrainType {
  return tile === undefined ? { id, label, relief, cover, color } : { id, label, relief, cover, color, tile };
}

const DEFAULT_TERRAIN_TYPES: readonly TerrainType[] = [
  terrain('ocean', 'Ocean', 'water', 'none', '#2f6db5'),
  terrain('shallows', 'Shallow water', 'shallows', 'none', '#6fa8dc'),
  terrain('grassland', 'Grassland', 'flat', 'grass', '#a8c66c', 'grassland'),
  terrain('farmland', 'Farmland', 'flat', 'farm', '#c9d77a', 'cultivatedfarmland'),
  terrain('forest', 'Forest', 'flat', 'forest', '#3f7d3a', 'heavyforest'),
  terrain('evergreen', 'Evergreen forest', 'flat', 'evergreen', '#2f5f46', 'heavyevergreen'),
  terrain('jungle', 'Jungle', 'flat', 'jungle', '#2e8b3e', 'jungle'),
  terrain('swamp', 'Swamp', 'flat', 'marsh', '#6b7f4e', 'swamp'),
  terrain('desert', 'Desert', 'flat', 'sand', '#e6cf8b', 'dunes'),
  terrain('glacier', 'Glacier', 'flat', 'snow', '#eef2f5', 'glacier'),
  terrain('grassy-hills', 'Grassy hills', 'hills', 'grass', '#b8b46e', 'grassyhills'),
  terrain('hills', 'Hills', 'hills', 'none', '#b39b6b', 'hills'),
  terrain('forested-hills', 'Forested hills', 'hills', 'forest', '#4f6f3a', 'forestedhills'),
  terrain('jungle-hills', 'Jungle hills', 'hills', 'jungle', '#3d7a3a', 'junglehills'),
  terrain('badlands', 'Badlands', 'hills', 'sand', '#c08a5a', 'badlands'),
  terrain('mountain', 'Mountains', 'mountain', 'none', '#8a8178', 'mountains'),
  terrain('forested-mountain', 'Forested mountains', 'mountain', 'forest', '#4a5e48', 'forestedmountains'),
  terrain('snowy-mountain', 'Snowcapped mountains', 'mountain', 'snow', '#d8dde3', 'snowcappedmountains'),
  terrain('jungle-mountain', 'Jungle mountains', 'mountain', 'jungle', '#3f6b45', 'junglemountains'),
  terrain('volcano', 'Volcano', 'mountain', 'none', '#6b3a2e', 'volcano'),
];

const DEFAULT_ACTIVE: readonly string[] = [
  'ocean', 'shallows', 'grassland', 'forest', 'swamp', 'desert', 'glacier',
  'hills', 'forested-hills', 'mountain', 'forested-mountain', 'snowy-mountain',
];

// =============================================================================
// DEFAULT WEIGHTS
// =============================================================================

/** Chance multiplier by relief step: neighbours rarely jump more than one step. */
const RELIEF_STEP = [1, 0.45, 0.08, 0.01, 0] as const;

const COVER_KIN: ReadonlyArray<readonly [Cover, Cover, number]> = [
  ['grass', 'farm', 0.7], ['grass', 'forest', 0.6], ['grass', 'evergreen', 0.4], ['farm', 'forest', 0.4],
  ['forest', 'evergreen', 0.6], ['forest', 'jungle', 0.4], ['marsh', 'grass', 0.4], ['marsh', 'forest', 0.4],
  ['marsh', 'jungle', 0.4], ['sand', 'grass', 0.25], ['evergreen', 'snow', 0.4],
];

function coverAffinity(a: Cover, b: Cover): number {
  if (a === b) return 1;
  const hot = (c: Cover): boolean => c === 'sand' || c === 'jungle';
  if ((a === 'snow' && hot(b)) || (b === 'snow' && hot(a))) return 0;
  if (a === 'none' || b === 'none') return 0.3;
  for (const [x, y, v] of COVER_KIN) if ((x === a && y === b) || (x === b && y === a)) return v;
  return 0.1;
}

/** Unscaled default weight: strong for the same type, fading with relief and cover distance. */
function rawWeight(placed: TerrainType, candidate: TerrainType): number {
  if (placed.id === candidate.id) return 200;
  const step = Math.abs(RELIEFS.indexOf(placed.relief) - RELIEFS.indexOf(candidate.relief));
  return 40 * RELIEF_STEP[step] * coverAffinity(placed.cover, candidate.cover);
}

/**
 * A type's default row, scaled so the active types total 100 (one decimal).
 * Inactive types keep the same scale, so activating one makes its row
 * total a little over 100, which the dialog shows.
 */
function defaultRow(placed: TerrainType, types: readonly TerrainType[], active: ReadonlySet<string>): Record<string, number> {
  const raw = types.map(c => rawWeight(placed, c));
  const activeSum = types.reduce((acc, c, i) => acc + (active.has(c.id) ? raw[i] : 0), 0);
  const scale = activeSum > 0 ? 100 / activeSum : 0;
  const row: Record<string, number> = {};
  types.forEach((c, i) => { row[c.id] = Math.round(raw[i] * scale * 10) / 10; });
  return row;
}

// =============================================================================
// SETUP AND LOOKUP
// =============================================================================

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseType(v: unknown): TerrainType | null {
  if (!isRecord(v)) return null;
  const { id, label, relief, cover, color, tile } = v;
  if (typeof id !== 'string' || id === '' || typeof label !== 'string' || typeof color !== 'string') return null;
  if (!(RELIEFS as readonly unknown[]).includes(relief) || !(COVERS as readonly unknown[]).includes(cover)) return null;
  const type: TerrainType = { id, label, relief: relief as Relief, cover: cover as Cover, color };
  if (typeof tile === 'string' && tile.trim() !== '') type.tile = tile.trim();
  return type;
}

/**
 * A full, valid setup from saved data. Invalid types are dropped (the
 * defaults stand in for a missing or empty list), active ids that name no
 * type are dropped, and every weight not saved as a finite number >= 0 takes
 * its default.
 */
function resolveTerrainSetup(saved: unknown): TerrainSetup {
  const src = isRecord(saved) ? saved : {};
  const parsed: TerrainType[] = [];
  for (const raw of Array.isArray(src.types) ? src.types : []) {
    const t = parseType(raw);
    if (t !== null && !parsed.some(p => p.id === t.id)) parsed.push(t);
  }
  const types = parsed.length > 0 ? parsed : DEFAULT_TERRAIN_TYPES.map(t => ({ ...t }));
  const ids = new Set(types.map(t => t.id));
  const active = Array.isArray(src.active)
    ? [...new Set(src.active.filter((id): id is string => typeof id === 'string' && ids.has(id)))]
    : DEFAULT_ACTIVE.filter(id => ids.has(id));
  const activeSet = new Set(active);
  const savedWeights = isRecord(src.weights) ? src.weights : {};
  const weights: Record<string, Record<string, number>> = {};
  for (const placed of types) {
    const savedRow = isRecord(savedWeights[placed.id]) ? savedWeights[placed.id] as Record<string, unknown> : {};
    const row = defaultRow(placed, types, activeSet);
    for (const c of types) {
      const v = savedRow[c.id];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) row[c.id] = v;
    }
    weights[placed.id] = row;
  }
  return { types, active, weights };
}

/** The default setup: the built-in catalogue, its default active types and table. */
function defaultTerrainSetup(): TerrainSetup {
  return resolveTerrainSetup(undefined);
}

/** The row's entries for `ids`, scaled to total 100 (one decimal); other entries kept. An all-zero row is kept. */
function scaleRowTo100(row: Readonly<Record<string, number>>, ids: readonly string[]): Record<string, number> {
  const sum = ids.reduce((acc, id) => acc + (row[id] ?? 0), 0);
  if (sum <= 0) return { ...row };
  const out = { ...row };
  for (const id of ids) out[id] = Math.round((row[id] ?? 0) / sum * 1000) / 10;
  return out;
}

/** Every known terrain type, active ones first: the built-ins, overridden or added to by the saved setup's types. */
function terrainTypesFor(saved: unknown): TerrainType[] {
  const setup = resolveTerrainSetup(saved);
  const types = new Map<string, TerrainType>();
  for (const t of [...DEFAULT_TERRAIN_TYPES, ...setup.types]) types.set(t.id, t);
  const all = [...types.values()];
  return [...all.filter(t => setup.active.includes(t.id)), ...all.filter(t => !setup.active.includes(t.id))];
}

/**
 * The terrain type of a hex: its stored type id, else the type whose color
 * it is painted in (a hex with no stored type). Active types win a color
 * tie. Null when nothing matches.
 */
function terrainTypeFor(cell: { color: string; terrain?: string }, saved: unknown): TerrainType | null {
  const types = terrainTypesFor(saved);
  if (cell.terrain != null) return types.find(t => t.id === cell.terrain) ?? null;
  const color = cell.color.toLowerCase();
  return types.find(t => t.color.toLowerCase() === color) ?? null;
}

/** Name of a hex's terrain (see terrainTypeFor); an unknown stored id shows as is. */
function terrainLabelFor(cell: { color: string; terrain?: string }, saved: unknown): string | null {
  return terrainTypeFor(cell, saved)?.label ?? cell.terrain ?? null;
}

export {
  RELIEFS, COVERS, DEFAULT_TERRAIN_TYPES, DEFAULT_ACTIVE,
  resolveTerrainSetup, defaultTerrainSetup, terrainTypesFor, scaleRowTo100, terrainLabelFor,
};
export type { Relief, Cover, TerrainType, TerrainSetup };
