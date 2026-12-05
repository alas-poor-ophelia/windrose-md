/**
 * EdgeRail.tsx
 *
 * Block-mode left dock: a 42px icon rail (Layers / Colors / View [+ Regions])
 * whose active icon folds open a ~198px panel beside it — a left drawer that
 * mirrors the right tile drawer's fold-to-ribbon. One panel at a time, picked
 * by the rail icon. Default folded (rail only) so a 600x400 map stays usable.
 * Folds as a left-anchored overlay (does NOT push the canvas) — deliberately,
 * to avoid the per-frame canvas resize-storm a width-pushing sibling causes.
 */

import type { ComponentChildren, VNode } from 'preact';

import { useRef } from 'preact/hooks';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';

/** Folded-open panel width (px). Inner content is pinned to this in the SCSS. */
const DRAWER_WIDTH = 198;

interface EdgeRailPanel {
  id: string;
  icon: string;
  title: string;
  content: ComponentChildren;
  /** Folded-open width for this panel (px); default DRAWER_WIDTH */
  width?: number;
  /** Shows a small bronze dot on the rail icon (e.g. a mood is on) */
  indicator?: boolean;
}

/** Rail icon that fires an action directly instead of folding open a drawer panel. */
interface EdgeRailAction {
  id: string;
  icon: string;
  title: string;
  onClick: () => void;
}

interface EdgeRailProps {
  panels: EdgeRailPanel[];
  /** Action icons rendered below the panel icons, separated by a divider. */
  actions?: EdgeRailAction[];
  /** Controlled open panel id (null = folded to rail). Lets canvas controls drive the rail too. */
  openId: string | null;
  onOpenChange: (id: string | null) => void;
}

const EdgeRail = ({ panels, actions, openId, onOpenChange }: EdgeRailProps): VNode => {
  const toggle = (id: string): void => {
    onOpenChange(openId === id ? null : id);
  };

  const openPanel = panels.find(p => p.id === openId);

  // Keep the last-open panel's content mounted through the fold-out animation so
  // the drawer collapses with its content still painted (mirrors DrawerDock).
  const lastPanelRef = useRef<EdgeRailPanel | undefined>(openPanel);
  if (openPanel != null) lastPanelRef.current = openPanel;
  const shown = openPanel ?? lastPanelRef.current;
  const isOpen = openPanel != null;
  const drawerWidth = shown?.width ?? DRAWER_WIDTH;

  return (
    <div className={`windrose-edge-rail-root${isOpen ? ' is-open' : ''}`}>
      <div className="windrose-edge-rail">
        {panels.map(panel => (
          <button
            key={panel.id}
            className={`windrose-edge-rail-btn interactive-child ${openId === panel.id ? 'on' : ''}`}
            onClick={() => toggle(panel.id)}
            ref={tooltipRef(panel.indicator === true ? `${panel.title} (on)` : panel.title, { placement: 'right' })}
          >
            <Icon icon={panel.icon} size={18} />
            {panel.indicator === true && <span className="windrose-edge-rail-dot" aria-hidden="true" />}
          </button>
        ))}
        {actions != null && actions.length > 0 && (
          <>
            <div className="windrose-edge-rail-divider" />
            {actions.map(action => (
              <button
                key={action.id}
                className="windrose-edge-rail-btn interactive-child"
                onClick={action.onClick}
                ref={tooltipRef(action.title, { placement: 'right' })}
              >
                <Icon icon={action.icon} size={18} />
              </button>
            ))}
          </>
        )}
      </div>

      <div
        className={`windrose-edge-rail-drawer ${isOpen ? 'is-open' : 'is-collapsed'}`}
        style={{
          // Drive the fold via inline style (same proven pattern as DrawerDock).
          // Class-driven width transitions don't commit reliably for this overlay
          // in Obsidian's live-preview embed, so animate the values directly.
          width: isOpen ? drawerWidth : 0,
          opacity: isOpen ? 1 : 0,
          visibility: isOpen ? 'visible' : 'hidden',
          pointerEvents: isOpen ? 'auto' : 'none',
          transition: isOpen
            ? 'width .42s cubic-bezier(.2,.8,.2,1), opacity .26s ease'
            : 'width .42s cubic-bezier(.2,.8,.2,1), opacity .26s ease, visibility 0s linear .45s',
        }}
      >
        {shown != null && (
          // Per-page header ("Layers"/"Colors"/…) removed by request — the rail
          // icon toggles the drawer closed, so no collapse button is needed here.
          <div className="windrose-edge-rail-drawer-body" style={drawerWidth !== DRAWER_WIDTH ? { width: drawerWidth } : undefined}>
            {shown.content}
          </div>
        )}
      </div>
    </div>
  );
};

export { EdgeRail };
