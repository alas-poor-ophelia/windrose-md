/**
 * Random hex world generator: a seeded, pure function from map size to a
 * terrain type per hex (see hexTerrainCatalog.ts for the types).
 *
 * - `noise`: elevation and moisture from fractal value noise over the hexes'
 *   world positions, temperature from latitude and elevation, classified
 *   into the built-in types (continents, mountain ranges, deserts...).
 * - `neighbours`: the world grows hex by hex from the centre, each hex
 *   drawing an active type from the neighbour table rows of its placed
 *   neighbours (Worldographer style).
 *
 * No Obsidian imports: the caller saves the map.
 */

import type { HexOrientation } from '#types/settings/settings.types';
import type { TileAssignment } from '#types/tiles/tile.types';
import type { HexCell } from '#types/core/cell.types';
import { axialToOffset, offsetToAxial } from '../geometry/core/offsetCoordinates';
import { resolveTerrainSetup, terrainTypesFor } from './hexTerrainCatalog';
import type { Relief, TerrainSetup, TerrainType } from './hexTerrainCatalog';

// =============================================================================
// TYPES
// =============================================================================

type HexWorldMethod = 'noise' | 'neighbours';

interface HexWorldOptions {
  cols: number;
  rows: number;
  orientation: HexOrientation;
  seed: number;
  /** Share of the map under water, 0..1 (noise method). @default 0.4 */
  seaLevel?: number;
  /** Keep the map edges under water so the land forms a continent. @default true */
  surroundWithSea?: boolean;
  /** Elevation noise, or growth by neighbour weights. @default 'noise' */
  method?: HexWorldMethod;
  /** Types, active types and neighbour table (saved form accepted). @default defaultTerrainSetup() */
  terrains?: TerrainSetup;
}

interface WorldHex {
  q: number;
  r: number;
  /** Terrain type id, a key of `HexWorld.types`. */
  type: string;
}

interface HexWorld {
  hexes: WorldHex[];
  /** A land hex near the map centre, where the party starts. */
  start: { q: number; r: number };
  /** Every known type by id (built-ins and the setup's), so each hex's id resolves. */
  types: Record<string, TerrainType>;
}

const isWater = (relief: Relief): boolean => relief === 'water' || relief === 'shallows';

// =============================================================================
// NOISE
// =============================================================================

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 2D value noise with smoothstep interpolation, deterministic per salt. */
function valueNoise(x: number, y: number, salt: number): number {
  const hash = (ix: number, iy: number): number => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(salt, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const top = hash(x0, y0) + (hash(x0 + 1, y0) - hash(x0, y0)) * sx;
  const bottom = hash(x0, y0 + 1) + (hash(x0 + 1, y0 + 1) - hash(x0, y0 + 1)) * sx;
  return top + (bottom - top) * sy;
}

/** Fractal (fBm) noise in 0..1: four octaves of value noise. */
function fbm(x: number, y: number, salt: number): number {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let o = 0; o < 4; o++) {
    sum += amp * valueNoise(x * freq, y * freq, salt + o * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// =============================================================================
// NOISE CLASSIFICATION
// =============================================================================

/** Hexes per noise period: larger = broader continents. */
const FEATURE_SCALE = 8;

/**
 * Built-in type id from rank-normalised fields (each uniform in 0..1 across
 * the map), so every threshold is a share of the map: `seaLevel` of it is
 * water, the top 18% of land is mountain, the driest 18% of lowland is desert.
 */
function classify(elevation: number, moisture: number, temperature: number, seaLevel: number): string {
  if (elevation < seaLevel * 0.85) return 'ocean';
  if (elevation < seaLevel) return 'shallows';
  const land = (elevation - seaLevel) / (1 - seaLevel);
  if (temperature < 0.2) return land > 0.55 ? 'snowy-mountain' : 'glacier';
  if (land > 0.82) return land < 0.9 && moisture > 0.6 ? 'forested-mountain' : 'mountain';
  if (land > 0.55) return moisture > 0.55 ? 'forested-hills' : 'hills';
  if (moisture < 0.18) return 'desert';
  if (moisture > 0.88 && land < 0.25) return 'swamp';
  return moisture > 0.55 ? 'forest' : 'grassland';
}

/** Replace each value by its rank in 0..1 (ties keep input order). */
function rankNormalise(values: number[]): number[] {
  const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length);
  const last = Math.max(1, values.length - 1);
  order.forEach((idx, rank) => { out[idx] = rank / last; });
  return out;
}

function generateByNoise(cols: number, rows: number, orientation: HexOrientation, rng: () => number, seaLevel: number, surround: boolean): WorldHex[] {
  // Salts from the seed keep elevation and moisture fields independent.
  const elevationSalt = Math.floor(rng() * 1e9);
  const moistureSalt = Math.floor(rng() * 1e9);

  const coords: Array<{ q: number; r: number; dy: number }> = [];
  const rawElevation: number[] = [];
  const rawMoisture: number[] = [];
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const { q, r } = offsetToAxial(col, row, orientation);
      // Axial to a unit-spaced plane, so noise is isotropic across the hexes.
      const x = (q + r / 2) / FEATURE_SCALE;
      const y = (r * Math.sqrt(3) / 2) / FEATURE_SCALE;
      // Normalised distance from the centre in offset space, 0 centre .. 1 edge.
      const dx = (col + 0.5) / cols * 2 - 1;
      const dy = (row + 0.5) / rows * 2 - 1;
      const edge = Math.max(Math.abs(dx), Math.abs(dy));
      rawElevation.push(fbm(x, y, elevationSalt) - (surround ? 0.5 * edge ** 3 : 0));
      rawMoisture.push(fbm(x + 37.1, y + 11.7, moistureSalt));
      coords.push({ q, r, dy });
    }
  }

  const elevation = rankNormalise(rawElevation);
  const moisture = rankNormalise(rawMoisture);
  return coords.map(({ q, r, dy }, i) => {
    const land = Math.max(0, (elevation[i] - seaLevel) / (1 - seaLevel));
    const temperature = 1 - Math.abs(dy) * 0.7 - land ** 2 * 0.5;
    return { q, r, type: classify(elevation[i], moisture[i], temperature, seaLevel) };
  });
}

// =============================================================================
// NEIGHBOUR GROWTH
// =============================================================================

const AXIAL_DIRECTIONS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]] as const;

/**
 * Grow terrain from the centre hex over the active types: the frontier is
 * expanded in random order, each hex picking a type from the average of its
 * placed neighbours' rows (each row scaled to 1 over the active types, so a
 * lone neighbour's row is the exact chance). Inactive types are never drawn.
 * A hex with no usable weight falls back to the active columns' totals.
 * With `surround`, the border hexes take the first active water type (deep
 * before shallow) before growth starts.
 */
function growByNeighbours(cols: number, rows: number, orientation: HexOrientation, rng: () => number, setup: TerrainSetup, surround: boolean): WorldHex[] {
  const byId = new Map(setup.types.map(t => [t.id, t]));
  const active = setup.active.filter(id => byId.has(id));
  if (active.length === 0) throw new Error('No active terrain type');

  const key = (q: number, r: number): string => `${q},${r}`;
  const inBounds = new Set<string>();
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const { q, r } = offsetToAxial(col, row, orientation);
      inBounds.add(key(q, r));
    }
  }

  // Row shares over the active types, indexed like `active`.
  const shares = new Map<string, number[]>();
  for (const placed of active) {
    const row = setup.weights[placed] ?? {};
    const values = active.map(c => row[c] ?? 0);
    const sum = values.reduce((a, b) => a + b, 0);
    shares.set(placed, values.map(v => (sum > 0 ? v / sum : 0)));
  }
  const totals = active.map((_, ci) => active.reduce((acc, p) => acc + (shares.get(p)?.[ci] ?? 0), 0));
  const pick = (scores: readonly number[]): string => {
    let total = scores.reduce((a, b) => a + b, 0);
    if (total <= 0) { scores = totals; total = totals.reduce((a, b) => a + b, 0); }
    if (total <= 0) return active[Math.floor(rng() * active.length)];
    let roll = rng() * total;
    for (let i = 0; i < scores.length; i++) {
      roll -= scores[i];
      if (roll < 0) return active[i];
    }
    return active[active.length - 1];
  };

  const placed = new Map<string, string>();
  const order: Array<{ q: number; r: number }> = [];
  const place = (q: number, r: number, id: string): void => { placed.set(key(q, r), id); order.push({ q, r }); };

  const sea = active.find(id => byId.get(id)?.relief === 'water') ?? active.find(id => byId.get(id)?.relief === 'shallows');
  if (surround && sea !== undefined) {
    for (let col = 0; col < cols; col++) {
      for (let row = 0; row < rows; row++) {
        if (col === 0 || row === 0 || col === cols - 1 || row === rows - 1) {
          const { q, r } = offsetToAxial(col, row, orientation);
          place(q, r, sea);
        }
      }
    }
  }

  const centre = offsetToAxial(Math.floor(cols / 2), Math.floor(rows / 2), orientation);
  const frontier: Array<{ q: number; r: number }> = [];
  const queued = new Set<string>();
  const enqueue = (q: number, r: number): void => {
    const k = key(q, r);
    if (!inBounds.has(k) || placed.has(k) || queued.has(k)) return;
    queued.add(k);
    frontier.push({ q, r });
  };
  enqueue(centre.q, centre.r);
  while (frontier.length > 0) {
    // ponytail: random swap-remove frontier, organic blobs without a priority queue
    const i = Math.floor(rng() * frontier.length);
    const { q, r } = frontier[i];
    frontier[i] = frontier[frontier.length - 1];
    frontier.pop();
    const scores = active.map(() => 0);
    for (const [dq, dr] of AXIAL_DIRECTIONS) {
      const n = placed.get(key(q + dq, r + dr));
      const row = n === undefined ? undefined : shares.get(n);
      if (row !== undefined) row.forEach((share, ci) => { scores[ci] += share; });
    }
    place(q, r, pick(scores));
    for (const [dq, dr] of AXIAL_DIRECTIONS) enqueue(q + dq, r + dr);
  }
  return order.map(({ q, r }) => ({ q, r, type: placed.get(key(q, r)) ?? active[0] }));
}

// =============================================================================
// GENERATION
// =============================================================================

function generateHexWorld(options: HexWorldOptions): HexWorld {
  const { cols, rows, orientation } = options;
  const surround = options.surroundWithSea ?? true;
  const setup = resolveTerrainSetup(options.terrains);
  const rng = mulberry32(options.seed);
  const hexes = options.method === 'neighbours'
    ? growByNeighbours(cols, rows, orientation, rng, setup, surround)
    : generateByNoise(cols, rows, orientation, rng, options.seaLevel ?? 0.4, surround);

  // Built-ins included: the noise method names them whatever the setup holds.
  const types = Object.fromEntries(terrainTypesFor(setup).map(t => [t.id, t]));
  return { hexes, start: pickStart(hexes, types, cols, rows, orientation), types };
}

/** The land hex nearest the map centre (the centre hex itself on an all-water map). */
function pickStart(hexes: readonly WorldHex[], types: Record<string, TerrainType>, cols: number, rows: number, orientation: HexOrientation): { q: number; r: number } {
  const centre = offsetToAxial(Math.floor(cols / 2), Math.floor(rows / 2), orientation);
  let best = centre, bestDist = Infinity;
  for (const h of hexes) {
    if (isWater(types[h.type].relief)) continue;
    const d = hexDistance(h, centre);
    if (d < bestDist) { best = { q: h.q, r: h.r }; bestDist = d; }
  }
  return best;
}

function hexDistance(a: { q: number; r: number }, b: { q: number; r: number }): number {
  const dq = a.q - b.q, dr = a.r - b.r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

// =============================================================================
// MAP OUTPUT
// =============================================================================

/** Painted cells, one per hex: its terrain type's color, and the type's id. */
function worldToCells(world: HexWorld): HexCell[] {
  return world.hexes.map(h => ({ q: h.q, r: h.r, color: world.types[h.type].color, terrain: h.type }));
}

/**
 * Fog over every hex farther than `revealRadius` from the start, in the
 * offset (col, row) coordinates fog of war is stored in.
 */
function worldToFoggedCells(world: HexWorld, orientation: HexOrientation, revealRadius: number): Array<{ col: number; row: number }> {
  return world.hexes
    .filter(h => hexDistance(h, world.start) > revealRadius)
    .map(h => axialToOffset(h.q, h.r, orientation));
}

/** A tile a tag resolves to. */
interface TileChoice {
  tilesetId: string;
  tileId: string;
}

/** Tile tag of each relief, for the ground tier. */
const RELIEF_TAGS: Readonly<Record<Relief, string>> = {
  water: 'water', shallows: 'coast', flat: 'plains', hills: 'hills', mountain: 'mountain',
};

/**
 * Tiles for the world. A type naming a tile (`TerrainType.tile`) that
 * resolves gets that one tile on the ground tier. Otherwise tiles are picked
 * by tag: the relief's tag (`water`, `coast`, `plains`, `hills`, `mountain`)
 * on the ground tier, and the cover's name (`forest`, `sand`, `snow`...; none
 * for bare ground) on the structure tier over it, so the cover stacks over
 * the relief. A name with several tiles picks one per hex (seeded); a name
 * with none places nothing, leaving the painted color to show. Hex tiles
 * store axial q/r in col/row.
 */
function worldToTiles(world: HexWorld, tilesFor: (tag: string) => readonly TileChoice[], seed: number): TileAssignment[] {
  const rng = mulberry32(seed ^ 0x5eed);
  return world.hexes.flatMap(h => terrainTiles(world.types[h.type], h.q, h.r, tilesFor, rng));
}

/** The tiles one hex of `type` gets (see worldToTiles). */
function terrainTiles(type: TerrainType, q: number, r: number, tilesFor: (tag: string) => readonly TileChoice[], rng: () => number = Math.random): TileAssignment[] {
  const pick = (tag: string): TileChoice | null => {
    const choices = tilesFor(tag);
    return choices.length === 0 ? null : choices[Math.floor(rng() * choices.length)];
  };
  const own = type.tile === undefined ? null : pick(type.tile.toLowerCase());
  if (own != null) return [{ col: q, row: r, ...own }];
  const tiles: TileAssignment[] = [];
  const ground = pick(RELIEF_TAGS[type.relief]);
  if (ground != null) tiles.push({ col: q, row: r, ...ground });
  if (type.cover !== 'none') {
    const cover = pick(type.cover);
    if (cover != null) tiles.push({ col: q, row: r, ...cover, depth: 'structure' });
  }
  return tiles;
}

/**
 * The layer's cells and tiles with hex (q, r) set to `type`: the cell takes
 * its id and color, and the snapped ground and structure tiles there are
 * replaced by `tiles` (props, decoration, overlay, freeform and deeper-rung
 * tiles stay).
 */
function withHexTerrain(
  cells: readonly HexCell[], layerTiles: readonly TileAssignment[], q: number, r: number,
  type: TerrainType, tiles: readonly TileAssignment[],
): { cells: HexCell[]; tiles: TileAssignment[] } {
  const cell: HexCell = { ...cells.find(c => c.q === q && c.r === r), q, r, color: type.color, terrain: type.id };
  const isTerrainTile = (t: TileAssignment): boolean => t.col === q && t.row === r && (t.homeLevel ?? 0) === 0
    && t.freeform !== true && t.placement !== 'overlay' && (t.depth ?? 'ground') !== 'props' && t.depth !== 'decoration';
  return {
    cells: [...cells.filter(c => c.q !== q || c.r !== r), cell],
    tiles: [...layerTiles.filter(t => !isTerrainTile(t)), ...tiles],
  };
}

export { generateHexWorld, worldToCells, worldToFoggedCells, worldToTiles, terrainTiles, withHexTerrain, hexDistance };
export type { HexWorldMethod, TileChoice };
