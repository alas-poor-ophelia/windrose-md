/**
 * Map Settings > Preferences: which remembered state a map reopens with.
 */

import { describe, it, expect } from 'vitest';

import { initialDrawerCollapsed, remembersPanZoom, NARROW_PANE_WIDTH } from '../../../src/core/uiPreferences';
import type { MapData } from '../../../types/core/map.types';

function map(extra: Partial<MapData>): MapData {
  return { name: 'm', mapType: 'grid', layers: [], ...extra } as unknown as MapData;
}

const prefs = (rememberPanZoom: boolean, rememberSidebarState: boolean): Partial<MapData> => ({
  uiPreferences: { rememberPanZoom, rememberSidebarState, rememberExpandedState: false },
});

describe('remembersPanZoom', () => {
  it('defaults to remembering when preferences are absent', () => {
    expect(remembersPanZoom(map({}))).toBe(true);
  });

  it('is false only when turned off', () => {
    expect(remembersPanZoom(map(prefs(false, true)))).toBe(false);
    expect(remembersPanZoom(map(prefs(true, true)))).toBe(true);
  });
});

describe('initialDrawerCollapsed', () => {
  const wide = NARROW_PANE_WIDTH + 200;
  const narrow = NARROW_PANE_WIDTH - 200;

  it('restores the saved state when sidebar state is remembered', () => {
    expect(initialDrawerCollapsed(map({ ...prefs(true, true), sidebarCollapsed: true }), wide)).toBe(true);
    expect(initialDrawerCollapsed(map({ ...prefs(true, true), sidebarCollapsed: false }), narrow)).toBe(false);
  });

  it('ignores the saved state when sidebar state is not remembered', () => {
    expect(initialDrawerCollapsed(map({ ...prefs(true, false), sidebarCollapsed: true }), wide)).toBe(false);
  });

  it('starts collapsed in a narrow pane when nothing is remembered', () => {
    expect(initialDrawerCollapsed(map({}), narrow)).toBe(true);
    expect(initialDrawerCollapsed(map({}), wide)).toBe(false);
  });

  it('treats an unmeasured pane (0) as wide', () => {
    expect(initialDrawerCollapsed(map({}), 0)).toBe(false);
  });
});
