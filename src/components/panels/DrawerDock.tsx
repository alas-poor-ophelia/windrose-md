import type { ComponentChildren, VNode } from 'preact';
import type { TileLayerRole } from '#types/tiles/tile.types';

import { useCallback, useRef, useEffect, useState } from 'preact/hooks';
import { useApp } from '../../context/AppContext';
import { getCachedImage, pinImage, preloadImage, unpinImage } from '../../assets/imageOperations';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
import { DepthRibbon } from './DepthBar';

interface FlyoutTile {
  tilesetId: string;
  tileId: string;
  filename: string;
  vaultPath: string;
}

interface DrawerDockProps {
  open: boolean;
  onCollapse: () => void;
  onExpand: () => void;
  drawerWidth: number;
  onWidthChange?: (width: number) => void;
  minWidth?: number;
  maxWidth?: number;
  ribbonWidth: number;
  fold: boolean;
  compact: boolean;
  depth: TileLayerRole;
  onDepthChange: (depth: TileLayerRole) => void;
  hidden: Set<TileLayerRole>;
  onToggleHide: (depth: TileLayerRole) => void;
  tileCounts?: Record<TileLayerRole, number>;
  selectedTileName?: string | null;
  selectedTileThumb?: HTMLCanvasElement | null;
  flyoutRecent?: FlyoutTile[];
  flyoutStarred?: FlyoutTile[];
  onFlyoutSelect?: (tilesetId: string, tileId: string) => void;
  /** Active drawer pane + switcher — surfaces the Tiles/Objects toggle on the
      collapsed spine (clicking switches pane AND expands the drawer; the
      pane already shown only expands, so the current tool is kept). */
  pane?: 'tiles' | 'objects';
  onPane?: (pane: 'tiles' | 'objects') => void;
  /** Feature gate: when false the spine hides all tile chrome (tiles pane
      button, starred/recent flyouts, depth ribbon, loaded-tile chip). */
  tilesEnabled?: boolean;
  children: ComponentChildren;
}

/**
 * Blob URL for a tile image via the shared image cache (which reads through
 * readTileBytes, so bundled tiles resolve too). The cache entry is pinned
 * while the caller is mounted so its blob URL stays valid; null until loaded.
 */
function useTileImageSrc(vaultPath: string): string | null {
  const app = useApp();
  // The src is stored with the path it belongs to: an unkeyed flyout that
  // switches tiles must not show the previous tile for one render.
  const [loaded, setLoaded] = useState<{ path: string; src: string | null }>(
    () => ({ path: vaultPath, src: getCachedImage(vaultPath)?.src ?? null }));
  useEffect(() => {
    if (!vaultPath) return undefined;
    let live = true;
    pinImage(vaultPath);
    setLoaded({ path: vaultPath, src: getCachedImage(vaultPath)?.src ?? null });
    void preloadImage(app, vaultPath).then((img) => {
      if (live) setLoaded({ path: vaultPath, src: img?.src ?? null });
    });
    return () => {
      live = false;
      unpinImage(vaultPath);
    };
  }, [app, vaultPath]);
  if (loaded.path === vaultPath) return loaded.src;
  return getCachedImage(vaultPath)?.src ?? null;
}

function FlyoutThumb({ vaultPath, className = 'windrose-flyout-img' }: { vaultPath: string; className?: string }): VNode | null {
  const src = useTileImageSrc(vaultPath);
  if (src == null) return null;
  // No loading="lazy": the src is an in-memory image preloadImage already
  // decoded, so deferring the load saves nothing.
  return <img className={className} src={src} draggable={false} />;
}

function FlyoutPreview({ tile }: { tile: FlyoutTile }): VNode {
  return (
    <div className="windrose-flyout-preview">
      <FlyoutThumb vaultPath={tile.vaultPath} className="windrose-flyout-preview-img" />
      <div className="windrose-flyout-preview-label">{tile.filename}</div>
    </div>
  );
}

function FlyoutPanel({ tiles, onSelect, onClose, label }: {
  tiles: FlyoutTile[];
  onSelect: (tilesetId: string, tileId: string) => void;
  onClose: () => void;
  label: string;
}): VNode {
  const panelRef = useRef<HTMLDivElement>(null);
  const [hoveredTile, setHoveredTile] = useState<FlyoutTile | null>(null);

  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const doc = panelRef.current?.ownerDocument ?? activeDocument;
    const id = window.setTimeout(() => doc.addEventListener('mousedown', handler), 0);
    return () => {
      window.clearTimeout(id);
      doc.removeEventListener('mousedown', handler);
    };
  }, [onClose]);

  return (
    <div ref={panelRef} className="windrose-spine-flyout">
      <div className="windrose-spine-flyout-head">
        <span>{label}</span>
        <button className="windrose-spine-flyout-close" onClick={onClose}>
          <Icon icon="lucide-x" size={12} />
        </button>
      </div>
      {tiles.length === 0 ? (
        <div className="windrose-spine-flyout-empty">
          No {label.toLowerCase()} tiles
        </div>
      ) : (
        <div className="windrose-spine-flyout-grid">
          {tiles.map(tile => (
            <div
              key={tile.vaultPath}
              className="windrose-spine-flyout-tile"
              ref={tooltipRef(tile.filename)}
              onClick={() => {
                onSelect(tile.tilesetId, tile.tileId);
                onClose();
              }}
              onMouseEnter={() => setHoveredTile(tile)}
              onMouseLeave={() => setHoveredTile(null)}
            >
              <FlyoutThumb vaultPath={tile.vaultPath} />
            </div>
          ))}
        </div>
      )}
      {hoveredTile && <FlyoutPreview tile={hoveredTile} />}
    </div>
  );
}

function SpineRibbon({ depth, onDepthChange, hidden, onToggleHide, tileCounts, onExpand, selectedTileName, selectedTileThumb, ribbonWidth, spineFlyout, onSpineFlyout, pane, onPane, tilesEnabled = true }: {
  depth: TileLayerRole;
  onDepthChange: (d: TileLayerRole) => void;
  hidden: Set<TileLayerRole>;
  onToggleHide: (d: TileLayerRole) => void;
  tileCounts?: Record<TileLayerRole, number>;
  onExpand: () => void;
  selectedTileName?: string | null;
  selectedTileThumb?: HTMLCanvasElement | null;
  ribbonWidth: number;
  spineFlyout: 'recent' | 'starred' | null;
  onSpineFlyout: (v: 'recent' | 'starred' | null) => void;
  pane?: 'tiles' | 'objects';
  onPane?: (pane: 'tiles' | 'objects') => void;
  tilesEnabled?: boolean;
}): VNode {
  const chipRef = useRef<HTMLDivElement>(null);
  const chipSize = ribbonWidth - 18;

  useEffect(() => {
    const el = chipRef.current;
    if (!el) return;
    el.innerHTML = '';
    if (selectedTileThumb) {
      const canvas = selectedTileThumb.cloneNode(true) as HTMLCanvasElement;
      canvas.setCssStyles({ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '3px' });
      el.appendChild(canvas);
    }
  }, [selectedTileThumb]);

  const toggleFlyout = (which: 'recent' | 'starred'): void => {
    onSpineFlyout(spineFlyout === which ? null : which);
  };

  return (
    <div className="windrose-tile-spine">
      {pane != null && onPane != null && (
        <>
          <div className="windrose-tile-spine-pane">
            {tilesEnabled && (
              <button
                className={`windrose-tile-spine-panebtn ${pane === 'tiles' ? 'active' : ''}`}
                ref={tooltipRef('Open tiles', { placement: 'left' })}
                onClick={() => { if (pane !== 'tiles') onPane('tiles'); onExpand(); }}
              >
                <Icon icon="lucide-layout-dashboard" size={15} />
              </button>
            )}
            <button
              className={`windrose-tile-spine-panebtn ${pane === 'objects' ? 'active' : ''}`}
              ref={tooltipRef('Open objects', { placement: 'left' })}
              onClick={() => { if (pane !== 'objects') onPane('objects'); onExpand(); }}
            >
              <Icon icon="lucide-sofa" size={15} />
            </button>
          </div>
          <div className="windrose-tile-spine-div" />
        </>
      )}
      {tilesEnabled && (
        <>
          <div className="windrose-tile-spine-flyout-btns">
            <button
              className={`windrose-tile-spine-fbtn ${spineFlyout === 'starred' ? 'active' : ''}`}
              ref={tooltipRef('Starred tiles', { placement: 'left' })}
              onClick={() => toggleFlyout('starred')}
            >
              <Icon icon="lucide-star" size={14} />
            </button>
            <button
              className={`windrose-tile-spine-fbtn ${spineFlyout === 'recent' ? 'active' : ''}`}
              ref={tooltipRef('Recent tiles', { placement: 'left' })}
              onClick={() => toggleFlyout('recent')}
            >
              <Icon icon="lucide-clock" size={14} />
            </button>
          </div>
          <div className="windrose-tile-spine-div" />
          <DepthRibbon
            active={depth}
            onPick={onDepthChange}
            hidden={hidden}
            onToggleHide={onToggleHide}
            tileCounts={tileCounts}
          />
        </>
      )}
      {tilesEnabled && selectedTileName != null && selectedTileName !== '' && (
        <div
          className="windrose-tile-spine-loaded"
          ref={tooltipRef(`Selected tile: ${selectedTileName}`, { placement: 'left' })}
        >
          <div
            ref={chipRef}
            className="windrose-tile-spine-chip"
            style={{ width: chipSize, height: chipSize }}
          />
        </div>
      )}
    </div>
  );
}

function DrawerDock({
  open,
  onExpand,
  drawerWidth,
  onWidthChange,
  minWidth = 180,
  maxWidth = 392,
  ribbonWidth,
  fold,
  compact,
  depth,
  onDepthChange,
  hidden,
  onToggleHide,
  tileCounts,
  selectedTileName,
  selectedTileThumb,
  flyoutRecent,
  flyoutStarred,
  onFlyoutSelect,
  pane,
  onPane,
  tilesEnabled = true,
  children,
}: DrawerDockProps): VNode {
  const [resizing, setResizing] = useState(false);
  const [spineFlyout, setSpineFlyout] = useState<'recent' | 'starred' | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number; doc: Document } | null>(null);
  const dockWidth = open ? drawerWidth : ribbonWidth;

  // Close flyout when drawer opens
  useEffect(() => {
    if (open) setSpineFlyout(null);
  }, [open]);

  const closeFlyout = useCallback(() => setSpineFlyout(null), []);

  // An unwired flyout (host didn't supply the tiles/handler) must not arm —
  // the spine button would light up over a layer that never renders.
  const handleSpineFlyout = useCallback((v: 'recent' | 'starred' | null) => {
    if (v === 'recent' && (flyoutRecent == null || onFlyoutSelect == null)) return;
    if (v === 'starred' && (flyoutStarred == null || onFlyoutSelect == null)) return;
    setSpineFlyout(v);
  }, [flyoutRecent, flyoutStarred, onFlyoutSelect]);

  const handleResizeStart = useCallback((e: MouseEvent) => {
    if (!onWidthChange) return;
    e.preventDefault();
    // The resize handle's ownerDocument is the window that owns this map (popout-safe).
    const doc = e.target instanceof Node ? (e.target.ownerDocument ?? activeDocument) : activeDocument;
    dragRef.current = { startX: e.clientX, startWidth: drawerWidth, doc };
    setResizing(true);
  }, [drawerWidth, onWidthChange]);

  useEffect(() => {
    if (!resizing) return;

    const handleMove = (e: MouseEvent): void => {
      if (!dragRef.current || !onWidthChange) return;
      const delta = dragRef.current.startX - e.clientX;
      const newWidth = Math.round(
        Math.min(maxWidth, Math.max(minWidth, dragRef.current.startWidth + delta))
      );
      onWidthChange(newWidth);
    };

    const handleUp = (): void => {
      dragRef.current = null;
      setResizing(false);
    };

    const doc = dragRef.current?.doc ?? activeDocument;
    doc.addEventListener('mousemove', handleMove);
    doc.addEventListener('mouseup', handleUp);
    return () => {
      doc.removeEventListener('mousemove', handleMove);
      doc.removeEventListener('mouseup', handleUp);
    };
  }, [resizing, onWidthChange, minWidth, maxWidth]);

  const cls = [
    'windrose-tile-drawer',
    compact ? 'is-compact' : '',
    open ? 'is-open' : 'is-collapsed',
    resizing ? 'is-resizing' : '',
    spineFlyout != null && !open ? 'has-flyout' : '',
  ].filter(Boolean).join(' ');

  const transition = fold && !resizing
    ? 'width .42s cubic-bezier(.2,.8,.2,1)'
    : 'none';

  const flyoutTiles = spineFlyout === 'recent' ? flyoutRecent
    : spineFlyout === 'starred' ? flyoutStarred
    : undefined;

  return (
    <div
      className={cls}
      style={{ width: dockWidth, transition }}
    >
      {/* Resize handle — left edge, only when open */}
      {open && onWidthChange && (
        <div
          className="windrose-tile-resize-handle"
          onMouseDown={handleResizeStart}
        />
      )}

      {/* Spine — always rendered underneath, right-pinned */}
      <div
        className="windrose-tile-spine-layer"
        style={{ width: ribbonWidth }}
      >
        <SpineRibbon
          depth={depth}
          onDepthChange={onDepthChange}
          hidden={hidden}
          onToggleHide={onToggleHide}
          tileCounts={tileCounts}
          onExpand={onExpand}
          selectedTileName={selectedTileName}
          selectedTileThumb={selectedTileThumb}
          ribbonWidth={ribbonWidth}
          spineFlyout={spineFlyout}
          onSpineFlyout={handleSpineFlyout}
          pane={pane}
          onPane={onPane}
          tilesEnabled={tilesEnabled}
        />
      </div>

      {/* Flyout panel — positioned to left of spine, outside both layers */}
      {spineFlyout != null && flyoutTiles != null && onFlyoutSelect != null && !open && (
        <div
          className="windrose-tile-flyout-layer"
          style={{ right: ribbonWidth }}
        >
          <FlyoutPanel
            tiles={flyoutTiles}
            onSelect={onFlyoutSelect}
            onClose={closeFlyout}
            label={spineFlyout === 'recent' ? 'Recent' : 'Starred'}
          />
        </div>
      )}

      {/* Full panel — right-pinned, clips off left edge as dock narrows.
          When collapsed it goes visibility:hidden (delayed past the fold) so the
          browser stops painting it entirely — an opacity-0 panel still runs its
          contents' CSS animations (thumbnail shimmer) as per-frame main-thread
          paint work, which saturates weaker devices. */}
      <div
        className="windrose-tile-panel-layer"
        style={{
          width: drawerWidth,
          opacity: open ? 1 : 0,
          visibility: open ? 'visible' : 'hidden',
          pointerEvents: open ? 'auto' : 'none',
          transition: fold && !resizing
            ? (open ? 'opacity .26s ease' : 'opacity .26s ease, visibility 0s linear .45s')
            : 'none',
        }}
      >
        {children}
      </div>
    </div>
  );
}

export { DrawerDock };
export type { FlyoutTile };
