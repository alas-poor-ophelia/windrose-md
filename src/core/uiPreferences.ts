/**
 * uiPreferences.ts
 *
 * Reads a map's Map Settings > Preferences toggles. Absent preferences mean
 * the defaults new maps are created with: remember pan/zoom and sidebar state.
 */

import type { MapData } from '#types/core/map.types';

/** Pane width (px) below which the drawer starts collapsed: an open drawer would cover most of the map. */
const NARROW_PANE_WIDTH = 600;

/** False when the map should open at its recentred view instead of the saved pan and zoom. */
function remembersPanZoom(mapData: MapData): boolean {
  return mapData.uiPreferences?.rememberPanZoom !== false;
}

function remembersSidebarState(mapData: MapData): boolean {
  return mapData.uiPreferences?.rememberSidebarState !== false;
}

/**
 * Whether the drawer starts collapsed when the map opens: the remembered
 * state when the map keeps one, otherwise collapsed only in a narrow pane.
 */
function initialDrawerCollapsed(mapData: MapData, paneWidth: number): boolean {
  if (remembersSidebarState(mapData) && typeof mapData.sidebarCollapsed === 'boolean') {
    return mapData.sidebarCollapsed;
  }
  return paneWidth > 0 && paneWidth < NARROW_PANE_WIDTH;
}

export { remembersPanZoom, remembersSidebarState, initialDrawerCollapsed, NARROW_PANE_WIDTH };
