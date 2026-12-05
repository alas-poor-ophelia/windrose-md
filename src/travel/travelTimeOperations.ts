/**
 * travelTimeOperations.ts
 *
 * Pure travel-time math: converts a measured distance (in the map's
 * distance units) into travel time for a pack's travel modes, honoring
 * per-segment terrain multipliers and per-day allowances.
 *
 * Unit sanity is the load-bearing rule here (TM-17): when a mode's
 * distance unit cannot be reconciled with the map's unit, the result is an
 * explicit, actionable message — never a silently wrong number. The only
 * conversions performed are the ones the pack itself defines (custom unit
 * → its base unit). There is no built-in standard-unit conversion table.
 */

// Type-only imports
import type {
  TravelPack,
  TravelMode,
  TravelAllowance,
} from '#types/settings/travelPack.types';

import { getEnabledTravelPacks, resolvePackUnit } from './travelPackOperations';

/**
 * A computed travel time. Day-based modes keep 'days' as their base so a
 * "3 hexes per day" mode reads in days without pretending a day is 24
 * travel hours; minute/hour modes normalize to 'hours'.
 */
export interface TravelTime {
  ok: true;
  amount: number;
  base: 'hours' | 'days';
}

/** An explicit refusal to compute — the message is user-facing guidance */
export interface TravelTimeError {
  ok: false;
  reason: string;
}

export type TravelTimeResult = TravelTime | TravelTimeError;

/** Case/whitespace-insensitive unit-string comparison */
function unitsMatch(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A unit string expressed through the pack: a custom unit by name or abbreviation, else itself */
function unitInBase(pack: TravelPack, unit: string): { base: string; factor: number } {
  const custom = pack.units.find(u =>
    unitsMatch(u.name, unit) || (u.abbreviation !== '' && unitsMatch(u.abbreviation, unit)));
  return custom != null ? { base: custom.baseUnit, factor: custom.factor } : { base: unit, factor: 1 };
}

/**
 * Resolve a mode's speed as distance-in-mapUnit per timeValue timeUnit.
 * Only conversions the pack itself defines are used: the mode's unit and
 * the map's unit are each expressed through the pack's custom units (a
 * custom unit is factor × its base unit), and convert when they land on
 * the same base. A PF2e map measuring in "hex" (12 mi) therefore times
 * the pack's mile-based modes too.
 */
function resolveModeDistanceInMapUnits(
  mode: TravelMode,
  pack: TravelPack,
  mapUnit: string
): { ok: true; distance: number } | TravelTimeError {
  let modeUnitName: string;
  let modeInBase: { base: string; factor: number };
  if (mode.unit.type === 'standard') {
    modeUnitName = mode.unit.unit;
    modeInBase = unitInBase(pack, mode.unit.unit);
  } else {
    const unit = resolvePackUnit(pack, mode.unit.unitId);
    if (unit == null) {
      return {
        ok: false,
        reason: `"${mode.name}" uses a unit that is no longer in the pack. Edit the mode in the travel pack settings.`,
      };
    }
    modeUnitName = unit.name;
    modeInBase = { base: unit.baseUnit, factor: unit.factor };
    // The custom unit itself may be the map's unit (a hex-crawl map measuring in "hex")
    if (unitsMatch(unit.name, mapUnit) || (unit.abbreviation !== '' && unitsMatch(unit.abbreviation, mapUnit))) {
      return { ok: true, distance: mode.distance };
    }
  }
  if (unitsMatch(modeUnitName, mapUnit)) return { ok: true, distance: mode.distance };

  const mapInBase = unitInBase(pack, mapUnit);
  if (unitsMatch(modeInBase.base, mapUnit)) {
    return { ok: true, distance: mode.distance * modeInBase.factor };
  }
  if (unitsMatch(modeInBase.base, mapInBase.base)) {
    return { ok: true, distance: mode.distance * modeInBase.factor / mapInBase.factor };
  }
  return {
    ok: false,
    reason: `"${mode.name}" is in ${modeUnitName} but this map measures in ${mapUnit}. Change the map's distance unit, or add a custom unit to the travel pack that defines ${mapUnit} in ${modeInBase.base}.`,
  };
}

/** A mode's time span expressed in its display base ('hours' or 'days') */
function modeTimeSpan(mode: TravelMode): { span: number; base: 'hours' | 'days' } {
  switch (mode.timeUnit) {
    case 'minutes': return { span: mode.timeValue / 60, base: 'hours' };
    case 'hours': return { span: mode.timeValue, base: 'hours' };
    case 'days': return { span: mode.timeValue, base: 'days' };
  }
}

/**
 * Travel time for a single distance at a mode's plain speed.
 * time = distance ÷ speed, in the mode's time base.
 */
function computeTravelTime(
  distanceInMapUnits: number,
  mapUnit: string,
  mode: TravelMode,
  pack: TravelPack
): TravelTimeResult {
  return computeRouteTravelTime([distanceInMapUnits], [1], mapUnit, mode, pack);
}

/**
 * Terrain-aware route time: each segment's effective speed is the mode
 * speed × its terrain multiplier (unassigned = 1), and the route time is
 * the sum over segments. Multipliers arrive pre-resolved (terrain ids can
 * live in any enabled pack, so resolution is the caller's job via
 * findTerrainById; a stale id degrades to 1 — never wrong numbers).
 */
function computeRouteTravelTime(
  segmentDistancesInMapUnits: number[],
  segmentMultipliers: number[],
  mapUnit: string,
  mode: TravelMode,
  pack: TravelPack
): TravelTimeResult {
  const resolved = resolveModeDistanceInMapUnits(mode, pack, mapUnit);
  if (!resolved.ok) return resolved;

  const { span, base } = modeTimeSpan(mode);
  const speed = resolved.distance / span; // map units per hour-or-day

  let total = 0;
  for (let i = 0; i < segmentDistancesInMapUnits.length; i++) {
    const multiplier = segmentMultipliers[i] ?? 1;
    total += segmentDistancesInMapUnits[i] / (speed * multiplier);
  }

  return { ok: true, amount: total, base };
}

/** Allowance's travel hours per day */
function allowanceHoursPerDay(allowance: TravelAllowance): number {
  return allowance.timeUnit === 'minutes' ? allowance.timeValue / 60 : allowance.timeValue;
}

/** Round to one decimal, dropping a trailing .0 */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Minutes under an hour; a trip shorter than a minute is not "1 min" */
function formatMinutes(minutes: number): string {
  if (minutes <= 0) return '0 min';
  if (minutes < 0.5) return 'under 1 min';
  return `${Math.round(minutes)} min`;
}

/**
 * Format a travel time for display, with sensible precision at all
 * magnitudes. With an allowance, times render as whole days + remainder
 * ("3 days + 2.5 h"); day-based amounts use the allowance to express the
 * fractional day as hours.
 */
function formatTravelTime(time: TravelTime, allowance: TravelAllowance | null): string {
  if (allowance == null) {
    if (time.base === 'days') {
      const days = round1(time.amount);
      return `${days} ${days === 1 ? 'day' : 'days'}`;
    }
    if (time.amount < 1) {
      return formatMinutes(time.amount * 60);
    }
    return `${round1(time.amount)} h`;
  }

  const hoursPerDay = allowanceHoursPerDay(allowance);
  const totalDays = time.base === 'days' ? time.amount : time.amount / hoursPerDay;
  // Round the whole time to the displayed tenth of an hour BEFORE splitting
  // into days, so 15.999 h on an 8 h day reads "2 days", not "1 day + 8 h"
  const totalTenths = Math.round(totalDays * hoursPerDay * 10);
  const dayTenths = hoursPerDay * 10;
  const wholeDays = Math.floor(totalTenths / dayTenths + 1e-9);
  const remainderHours = round1((totalTenths - wholeDays * dayTenths) / 10);

  if (wholeDays === 0) {
    const hours = time.base === 'days' ? time.amount * hoursPerDay : time.amount;
    if (hours < 1) return formatMinutes(hours * 60);
    return `${round1(hours)} h`;
  }
  if (remainderHours === 0) {
    return `${wholeDays} ${wholeDays === 1 ? 'day' : 'days'}`;
  }
  return `${wholeDays} ${wholeDays === 1 ? 'day' : 'days'} + ${remainderHours} h`;
}

/**
 * Modes selected for a map, resolved against enabled packs. Each entry
 * pairs the mode with its owning pack (times need the pack for unit and
 * terrain resolution). Selected ids whose mode or pack has vanished are
 * simply absent — the caller may surface that as guidance.
 */
function resolveSelectedModes(
  enabledPacks: TravelPack[],
  selectedModeIds: string[]
): { mode: TravelMode; pack: TravelPack }[] {
  const result: { mode: TravelMode; pack: TravelPack }[] = [];
  for (const id of selectedModeIds) {
    for (const pack of enabledPacks) {
      const mode = pack.modes.find(m => m.id === id);
      if (mode != null) {
        result.push({ mode, pack });
        break;
      }
    }
  }
  return result;
}

/**
 * A short note for when a map has travel modes selected but none of them
 * resolves: they belong to a disabled pack, or their pack or mode is gone.
 * Null when nothing is selected or any selected mode is available.
 */
function describeUnavailableModes(
  allPacks: TravelPack[] | undefined,
  selectedModeIds: string[]
): string | null {
  if (selectedModeIds.length === 0) return null;
  if (resolveSelectedModes(getEnabledTravelPacks(allPacks), selectedModeIds).length > 0) return null;
  const inDisabledPack = (allPacks ?? []).some(p => !p.enabled && p.modes.some(m => selectedModeIds.includes(m.id)));
  return inDisabledPack
    ? 'Selected travel modes are in a disabled pack'
    : 'Selected travel modes are no longer in any pack';
}

/** The selected allowance resolved against enabled packs, or null */
function resolveSelectedAllowance(
  enabledPacks: TravelPack[],
  allowanceId: string | null | undefined
): TravelAllowance | null {
  if (allowanceId == null || allowanceId === '') return null;
  for (const pack of enabledPacks) {
    const allowance = pack.allowances.find(a => a.id === allowanceId);
    if (allowance != null) return allowance;
  }
  return null;
}

/**
 * All terrains across enabled packs, paired with their pack for id
 * resolution. Used by the terrain picker and segment coloring.
 */
function collectEnabledTerrains(
  enabledPacks: TravelPack[]
): { terrain: TravelPack['terrains'][number]; pack: TravelPack }[] {
  return enabledPacks.flatMap(pack => pack.terrains.map(terrain => ({ terrain, pack })));
}

/** Look up a terrain by id across enabled packs */
function findTerrainById(
  enabledPacks: TravelPack[],
  terrainId: string | null | undefined
): TravelPack['terrains'][number] | null {
  if (terrainId == null) return null;
  for (const pack of enabledPacks) {
    const terrain = pack.terrains.find(t => t.id === terrainId);
    if (terrain != null) return terrain;
  }
  return null;
}

/**
 * Compact per-mode travel label for a single point-to-point distance,
 * e.g. "March 8 min · Wagon 2 h". Incompatible modes are skipped here —
 * surface findTravelMismatch once per surface instead of repeating the
 * guidance on every row. Null when nothing is computable.
 */
function formatTravelTimesLabel(
  distanceInMapUnits: number,
  mapUnit: string,
  selectedModes: { mode: TravelMode; pack: TravelPack }[],
  allowance: TravelAllowance | null
): string | null {
  const parts: string[] = [];
  for (const { mode, pack } of selectedModes) {
    const result = computeTravelTime(distanceInMapUnits, mapUnit, mode, pack);
    if (result.ok) parts.push(`${mode.name} ${formatTravelTime(result, allowance)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * The first selected mode whose units cannot be reconciled with the map's
 * unit, as an actionable guidance string — or null when all modes compute.
 * Distance-independent: unit compatibility does not depend on magnitude.
 */
function findTravelMismatch(
  mapUnit: string,
  selectedModes: { mode: TravelMode; pack: TravelPack }[]
): string | null {
  for (const { mode, pack } of selectedModes) {
    const result = computeTravelTime(1, mapUnit, mode, pack);
    if (!result.ok) return result.reason;
  }
  return null;
}

export {
  unitsMatch,
  computeTravelTime,
  computeRouteTravelTime,
  allowanceHoursPerDay,
  formatTravelTime,
  formatTravelTimesLabel,
  findTravelMismatch,
  resolveSelectedModes,
  describeUnavailableModes,
  resolveSelectedAllowance,
  collectEnabledTerrains,
  findTerrainById,
};
