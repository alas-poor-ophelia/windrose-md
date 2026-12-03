// useRememberedMapView.ts - Applies a map's Preferences when it opens:
// "Remember pan and zoom" off opens at the recentred view instead of the
// saved one, and "Remember sidebar state" restores the drawer's collapsed
// state (and keeps it saved as the user folds the drawer). Without a
// remembered drawer state the drawer starts collapsed in a narrow pane.

import type { MapData } from '#types/core/map.types';
import type { MapDataUpdater } from '#types/hooks/mapData.types';

import { useEffect, useRef } from 'preact/hooks';
import { initialDrawerCollapsed, remembersPanZoom, remembersSidebarState } from '../../core/uiPreferences';

interface UseRememberedMapViewOptions {
  /** Root map data (preferences and drawer state live on the root map). */
  rootMapData: MapData | null;
  rootUpdateMapData: MapDataUpdater;
  /** False until the geometry exists, so a recentre has something to fit. */
  ready: boolean;
  containerRef: { current: HTMLElement | null };
  /** Picture frame mode reopens at its locked view; leave that alone. */
  pictureFrameActive: boolean;
  handleRecenterView: () => void;
  drawerCollapsed: boolean;
  setDrawerCollapsed: (collapsed: boolean) => void;
}

function useRememberedMapView({
  rootMapData, rootUpdateMapData, ready, containerRef, pictureFrameActive,
  handleRecenterView, drawerCollapsed, setDrawerCollapsed,
}: UseRememberedMapViewOptions): void {
  const latest = useRef({ rootMapData, pictureFrameActive, handleRecenterView });
  latest.current = { rootMapData, pictureFrameActive, handleRecenterView };

  // The drawer state applied on open; only a later change by the user is saved.
  const appliedRef = useRef<boolean | null>(null);
  const openedRef = useRef(false);
  const followUpRef = useRef(0);
  useEffect(() => () => window.cancelAnimationFrame(followUpRef.current), []);

  useEffect(() => {
    if (openedRef.current || !ready || latest.current.rootMapData == null) return undefined;
    // Next frame: the canvas and container have their size by then.
    const frame = window.requestAnimationFrame(() => {
      const { rootMapData: root, pictureFrameActive: framed } = latest.current;
      if (root == null || openedRef.current) return;
      openedRef.current = true;
      const collapsed = initialDrawerCollapsed(root, containerRef.current?.offsetWidth ?? 0);
      appliedRef.current = collapsed;
      setDrawerCollapsed(collapsed);
      // Recentre a frame later, once the drawer state has rendered: the fit
      // reads how much of the canvas the full-pane drawer covers.
      if (!remembersPanZoom(root) && !framed) {
        followUpRef.current = window.requestAnimationFrame(() => latest.current.handleRecenterView());
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ready, rootMapData, containerRef, setDrawerCollapsed]);

  useEffect(() => {
    if (appliedRef.current === null || appliedRef.current === drawerCollapsed) return;
    appliedRef.current = drawerCollapsed;
    const root = latest.current.rootMapData;
    if (root == null || !remembersSidebarState(root) || root.sidebarCollapsed === drawerCollapsed) return;
    rootUpdateMapData(prev => ({ ...prev, sidebarCollapsed: drawerCollapsed }), { cosmetic: true });
  }, [drawerCollapsed, rootUpdateMapData]);
}

export { useRememberedMapView };
