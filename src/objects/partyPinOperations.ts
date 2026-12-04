/**
 * partyPinOperations.ts
 *
 * Pure operations for party pins: creation, movement, range updates, and
 * removal. All functions return new arrays/objects (immutable updates) so
 * they compose with handlePartyPinsChange and history tracking.
 *
 * A map can hold any number of pins; every pin carries its own range,
 * filters and note, so all lookups here are by id or by cell position.
 *
 * Up to four pins share a cell. They arrange themselves with the same slot
 * table map objects use (hexSlotPositioner); a pin's slot is its order
 * among the pins in its cell, so nothing extra is stored.
 */

// Type-only imports
import { mintId } from '../core/ids';
import type { PartyPin, PartyRangeStyle } from '#types/core/map.types';
import type { IGeometry, Point } from '#types/core/geometry.types';
import type { HexOrientation } from '#types/settings/settings.types';

import { getIconInfo } from '../assets/rpgAwesomeIcons';
import { getMaxObjectsPerCell, getMultiObjectScale, getSlotOffset } from './hexSlotPositioner';

/** Defaults for a freshly placed party pin */
const PARTY_PIN_DEFAULTS = {
  label: 'The Party',
  color: '#c4a57b',
  range: 30,
  rangeStyle: 'circle' as PartyRangeStyle,
};

/**
 * Fixed color cycle for additional pins beyond the first. Starts with the
 * default pin color, then five more readable, mutually distinct hues.
 */
const PARTY_PIN_PALETTE = [
  PARTY_PIN_DEFAULTS.color,
  '#7ba8c4', // blue
  '#8ac47b', // green
  '#c47b9e', // rose
  '#a57bc4', // purple
  '#c4a03b', // amber
];

/**
 * Generate a unique party pin ID
 */
function generatePartyPinId(): string {
  return mintId('party');
}

/**
 * Validate a range value: must be a finite number greater than zero.
 * Used at input time so invalid ranges never reach map data.
 */
function isValidRange(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Find the first pin occupying a cell, or null when the cell is free.
 */
function findPartyPinAt(partyPins: PartyPin[] | undefined, position: Point): PartyPin | null {
  return partyPins?.find(p => p.position.x === position.x && p.position.y === position.y) ?? null;
}

/** Every pin in a cell, in array (draw) order */
function getPartyPinsAt(partyPins: PartyPin[] | undefined, position: Point): PartyPin[] {
  return (partyPins ?? []).filter(p => p.position.x === position.x && p.position.y === position.y);
}

/**
 * Whether a cell can take one more pin. A pin already in the cell never
 * counts against itself, so dragging within a full cell stays legal.
 */
function canAddPartyPinToCell(partyPins: PartyPin[] | undefined, position: Point, excludePinId?: string): boolean {
  const occupants = getPartyPinsAt(partyPins, position).filter(p => p.id !== excludePinId);
  return occupants.length < getMaxObjectsPerCell();
}

/** Where a pin's icon sits relative to its cell centre, and how large */
interface PartyPinIconPlacement {
  /** World-space offset from the cell centre */
  offsetX: number;
  offsetY: number;
  /** Icon scale multiplier; shrinks as the cell fills */
  scale: number;
  /** True when other pins share the cell */
  sharesCell: boolean;
  /** Shared cells: the lowest tip offset in the cell, where the label goes (under the cluster) */
  clusterBottom?: number;
}

/** Half-width and height of the pin silhouette in its native units (tip at the origin) */
const PIN_ICON_NATIVE = { halfWidth: 11, height: 30 };

/** World size of one cell (hex size on hex maps) */
function getCellWorldSize(geometry: IGeometry): number {
  const cellSize = geometry.cellSize ?? geometry.getScaledCellSize(1);
  return Number.isFinite(cellSize) && cellSize > 0 ? cellSize : 1;
}

/** Native-to-world scale of the pin icon before any multi-pin shrink */
function getPartyPinIconScale(geometry: IGeometry): number {
  return (getCellWorldSize(geometry) * 0.9) / PIN_ICON_NATIVE.height;
}

/**
 * How much wider than objects shared-cell pins spread: pins are tall, and at
 * the object spacing their heads overlap.
 */
const SHARED_PIN_SPREAD = 1.3;

/** Quarter-cell centres (in cells) for four pins sharing a grid cell, in slot order */
const GRID_QUAD_SLOTS = [
  { offsetX: -0.25, offsetY: -0.25 },
  { offsetX: 0.25, offsetY: -0.25 },
  { offsetX: -0.25, offsetY: 0.25 },
  { offsetX: 0.25, offsetY: 0.25 }
];

/**
 * A pin's icon placement among the pins sharing its cell: the slot offset
 * table scaled to the cell (full hex width on hex maps, one cell on grids)
 * and widened, plus the multi-object shrink. Each shared pin is centred on
 * its slot (not stood on it), so the cluster stays inside the cell. A pin
 * alone in its cell sits dead centre.
 */
function getPartyPinIconPlacement(partyPins: PartyPin[] | undefined, pin: PartyPin, geometry: IGeometry): PartyPinIconPlacement {
  const cellPins = getPartyPinsAt(partyPins, pin.position);
  const count = cellPins.length;
  if (count <= 1) return { offsetX: 0, offsetY: 0, scale: 1, sharesCell: false };
  const slot = Math.max(0, cellPins.findIndex(p => p.id === pin.id));
  const isHex = geometry.type === 'hex';
  const orientation: HexOrientation = isHex
    ? ((geometry as { orientation?: HexOrientation }).orientation ?? 'flat')
    : 'flat';
  const cellWidth = getCellWorldSize(geometry) * (isHex ? 2 : 1);
  const scale = getMultiObjectScale(count);
  const halfIconHeight = (PIN_ICON_NATIVE.height / 2) * getPartyPinIconScale(geometry) * scale;
  // Tip offset of slot i. Four pins in a square cell take the cell's
  // quarters: the object diamond puts each head on its neighbour's body.
  const tipOffset = (i: number): { x: number; y: number } => {
    if (!isHex && count >= 4) {
      const quarter = GRID_QUAD_SLOTS[Math.min(i, 3)];
      return { x: quarter.offsetX * cellWidth, y: quarter.offsetY * cellWidth + halfIconHeight };
    }
    const { offsetX, offsetY } = getSlotOffset(i, count, orientation);
    return {
      x: offsetX * cellWidth * SHARED_PIN_SPREAD,
      y: offsetY * cellWidth * SHARED_PIN_SPREAD + halfIconHeight
    };
  };
  const own = tipOffset(slot);
  let clusterBottom = -Infinity;
  for (let i = 0; i < Math.min(count, 4); i++) clusterBottom = Math.max(clusterBottom, tipOffset(i).y);
  return { offsetX: own.x, offsetY: own.y, scale, sharesCell: true, clusterBottom };
}

/** The pin head: a circle of the silhouette's half-width, centred above the tip */
const PIN_HEAD_CENTER_Y = -19;

/**
 * Whether a point in the icon's native units (tip at the origin, y up is
 * negative) lies on the pin silhouette: the round head, or the body that
 * tapers from the head's width down to the tip. `pad` widens both.
 */
function isOnPinSilhouette(dx: number, dy: number, pad: number): boolean {
  const r = PIN_ICON_NATIVE.halfWidth + pad;
  const headDx = dx;
  const headDy = dy - PIN_HEAD_CENTER_Y;
  if (headDx * headDx + headDy * headDy <= r * r) return true;
  if (dy > pad || dy < PIN_HEAD_CENTER_Y) return false;
  const bodyHalfWidth = PIN_ICON_NATIVE.halfWidth * (-dy / -PIN_HEAD_CENTER_Y);
  return Math.abs(dx) <= bodyHalfWidth + pad;
}

/**
 * The pin whose icon covers a world point, or null when the point misses
 * every icon. Pins sharing a cell overlap once shrunk, so among the icons
 * under the point the one whose head is nearest wins (a later, topmost
 * pin breaks ties). The test uses the pin silhouette at its placed scale,
 * padded a little for fat fingers.
 */
function findPartyPinAtWorld(partyPins: PartyPin[] | undefined, worldX: number, worldY: number, geometry: IGeometry): PartyPin | null {
  const pins = partyPins ?? [];
  const baseScale = getPartyPinIconScale(geometry);
  const pad = 2;
  let best: PartyPin | null = null;
  let bestDistance = Infinity;
  for (const pin of pins) {
    const placement = getPartyPinIconPlacement(pins, pin, geometry);
    const center = geometry.getCellCenter(pin.position.x, pin.position.y);
    const s = baseScale * placement.scale;
    const dx = (worldX - (center.worldX + placement.offsetX)) / s;
    const dy = (worldY - (center.worldY + placement.offsetY)) / s;
    if (!isOnPinSilhouette(dx, dy, pad)) continue;
    const headDistance = Math.hypot(dx, dy - PIN_HEAD_CENTER_Y);
    if (headDistance <= bestDistance) {
      best = pin;
      bestDistance = headDistance;
    }
  }
  return best;
}

/**
 * Look a pin up by id, or null when the id is absent (removed, undone)
 */
function getPartyPinById(partyPins: PartyPin[] | undefined, pinId: string | null | undefined): PartyPin | null {
  if (pinId == null || pinId === '') return null;
  return partyPins?.find(p => p.id === pinId) ?? null;
}

/**
 * Create a new party pin at a cell position
 * @param position - Cell position in native coordinates (col/row or q/r)
 * @param overrides - Optional field overrides (label, color, range, rangeStyle)
 */
function createPartyPin(position: Point, overrides: Partial<Omit<PartyPin, 'id' | 'position'>> = {}): PartyPin {
  const range = overrides.range !== undefined && isValidRange(overrides.range)
    ? overrides.range
    : PARTY_PIN_DEFAULTS.range;

  return {
    id: generatePartyPinId(),
    position: { ...position },
    label: overrides.label ?? PARTY_PIN_DEFAULTS.label,
    color: overrides.color ?? PARTY_PIN_DEFAULTS.color,
    ...(overrides.icon !== undefined ? { icon: overrides.icon } : {}),
    range,
    rangeStyle: overrides.rangeStyle ?? PARTY_PIN_DEFAULTS.rangeStyle,
  };
}

/**
 * Derive label/color defaults for the next pin to be placed, based on pins
 * already on the map. The first pin on a map keeps "The Party" and the
 * default color. Each additional pin gets "Beacon N" (N counted from the
 * existing pin count, skipping any label already in use so deleting and
 * re-adding a pin never produces a duplicate label) and the first palette
 * color not already used by an existing pin — once the palette is
 * exhausted, colors cycle by pin count.
 *
 * Pure and read-only; callers pass the result as `createPartyPin` overrides.
 */
function nextPartyPinDefaults(existingPins: PartyPin[] | undefined): { label: string; color: string } {
  const pins = existingPins ?? [];
  if (pins.length === 0) {
    return { label: PARTY_PIN_DEFAULTS.label, color: PARTY_PIN_DEFAULTS.color };
  }

  const usedLabels = new Set(pins.map(p => p.label));
  let n = pins.length + 1;
  while (usedLabels.has(`Beacon ${n}`)) {
    n++;
  }

  const usedColors = new Set(pins.map(p => p.color));
  const unusedColor = PARTY_PIN_PALETTE.find(c => !usedColors.has(c));
  const color = unusedColor ?? PARTY_PIN_PALETTE[pins.length % PARTY_PIN_PALETTE.length];

  return { label: `Beacon ${n}`, color };
}

/**
 * Add or replace a pin in the array (matched by id).
 * Returns a new array; the original is not modified.
 */
function upsertPartyPin(partyPins: PartyPin[], pin: PartyPin): PartyPin[] {
  const index = partyPins.findIndex(p => p.id === pin.id);
  if (index === -1) return [...partyPins, pin];
  return partyPins.map(p => (p.id === pin.id ? pin : p));
}

/**
 * Move a pin to a new cell position.
 * Returns a new array; unknown ids leave the array unchanged.
 */
function movePartyPin(partyPins: PartyPin[], pinId: string, position: Point): PartyPin[] {
  return partyPins.map(p => (p.id === pinId ? { ...p, position: { ...position } } : p));
}

/**
 * Update a pin's fields (label, color, icon, range, rangeStyle).
 * Invalid range values are ignored, keeping the current range.
 * Returns a new array; unknown ids leave the array unchanged.
 */
function updatePartyPin(
  partyPins: PartyPin[],
  pinId: string,
  updates: Partial<Omit<PartyPin, 'id' | 'position'>>
): PartyPin[] {
  const safeUpdates = { ...updates };
  if (safeUpdates.range !== undefined && !isValidRange(safeUpdates.range)) {
    delete safeUpdates.range;
  }
  return partyPins.map(p => {
    if (p.id !== pinId) return p;
    const next: PartyPin = { ...p, ...safeUpdates };
    if (safeUpdates.icon !== undefined && safeUpdates.icon === '') {
      delete next.icon;
    }
    return next;
  });
}

/** A pin icon resolved to a renderable glyph */
interface PinIconGlyph {
  /** The character(s) to draw */
  glyph: string;
  /** True when the glyph is an RPGAwesome char (needs the rpgawesome font) */
  isRaIcon: boolean;
}

/**
 * Resolve a pin's stored icon to a renderable glyph. An `ra-*` class maps
 * to its RPGAwesome character (null if the class is unknown — e.g. from a
 * newer plugin version); any other non-empty string is a literal symbol
 * (emoji or unicode) drawn in the interface font.
 */
function resolvePinIconGlyph(icon: string | undefined): PinIconGlyph | null {
  if (icon == null || icon.trim() === '') return null;
  if (icon.startsWith('ra-')) {
    const info = getIconInfo(icon);
    return info != null ? { glyph: info.char, isRaIcon: true } : null;
  }
  return { glyph: icon, isRaIcon: false };
}

/**
 * Remove a pin by id. Returns a new array.
 */
function removePartyPin(partyPins: PartyPin[], pinId: string): PartyPin[] {
  return partyPins.filter(p => p.id !== pinId);
}

/**
 * Parse a comma-separated tag list ("settlement, visited") into filter tags.
 * Leading #s are tolerated; empty entries dropped.
 */
function parseTagFilters(text: string): string[] {
  return text
    .split(',')
    .map(t => t.trim().replace(/^#/, ''))
    .filter(t => t !== '');
}

/** Format filter tags back into the input's comma-separated form */
function formatTagFilters(tags: string[] | undefined): string {
  return (tags ?? []).join(', ');
}

/**
 * Parse property filters from "status: active, rumored; region: north"
 * into a property → accepted-values record. Entries without a name or
 * any values are dropped.
 */
function parsePropertyFilters(text: string): Record<string, string[]> {
  const properties: Record<string, string[]> = {};
  for (const clause of text.split(';')) {
    const colon = clause.indexOf(':');
    if (colon === -1) continue;
    const name = clause.slice(0, colon).trim();
    const values = clause.slice(colon + 1)
      .split(',')
      .map(v => v.trim())
      .filter(v => v !== '');
    if (name !== '' && values.length > 0) properties[name] = values;
  }
  return properties;
}

/** Format property filters back into the input's "name: v1, v2; ..." form */
function formatPropertyFilters(properties: Record<string, string[]> | undefined): string {
  return Object.entries(properties ?? {})
    .map(([name, values]) => `${name}: ${values.join(', ')}`)
    .join('; ');
}

export type { PartyPinIconPlacement };
export {
  PARTY_PIN_DEFAULTS,
  PARTY_PIN_PALETTE,
  isValidRange,
  findPartyPinAt,
  getPartyPinsAt,
  canAddPartyPinToCell,
  getPartyPinIconScale,
  getPartyPinIconPlacement,
  findPartyPinAtWorld,
  getPartyPinById,
  createPartyPin,
  nextPartyPinDefaults,
  upsertPartyPin,
  movePartyPin,
  updatePartyPin,
  removePartyPin,
  resolvePinIconGlyph,
  parseTagFilters,
  formatTagFilters,
  parsePropertyFilters,
  formatPropertyFilters,
};
